import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Alert,
  Linking,
  Modal,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../../lib/supabase';
import { notificationsApi } from '../../notifications/api/notificationsApi';
import SignatureModal from '../../leases/components/SignatureModal';
import LeaseSignatureRow from '../../leases/components/LeaseSignatureRow';
import { uploadSignature, getLeaseDocumentUrl } from '../../leases/api/storageService';
import { regenerateLeasePDF } from '../../leases/api/regenerateLeasePDF';
import { generateLeaseHTML } from '../../leases/api/leasePdfService';
import { evaluateSignLeaseGate } from '../utils/leaseSignGate';
import { reportApiError } from '@/src/core/observability/sentry';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { toLocalIsoDate } from '@/src/features/leases/utils/leaseDateMath';
import { warmUpPrinter } from '@/src/shared/utils/printToPdf';
import { colors } from '@/src/shared/theme/colors';

import { formatDate } from '../../../shared/utils/format';
const RSA = { green: '#007A4D', gold: '#FFB81C' }; // Tenant colors

function unpackRelation<T>(value: T | T[] | null | undefined): T | undefined {
  if (value == null) return undefined;
  return Array.isArray(value) ? value[0] : value;
}

interface Lease {
  id: string;
  property_id: string;
  owner_id: string;
  start_date: string;
  end_date: string;
  monthly_rent: number;
  deposit_amount: number | null;
  payment_due_day: number | null;
  status: string | null;
  lease_type: string | null;
  lease_document_url: string | null;
  owner_signed_at: string | null;
  tenant_signed_at: string | null;
  owner_signature_url: string | null;
  tenant_signature_url: string | null;
  rent_escalation_type: string | null;
  rent_escalation_value: number | null;
  rent_escalation_frequency_months: number | null;
  lease_custom_clauses: string | null;
  executed_at: string | null;
  terminated_at: string | null;
  property?: {
    title: string;
    address: string;
    city: string;
  };
  owner?: {
    full_name: string;
    email: string | null;
    phone: string | null;
  };
}

export default function TenantLeaseScreen() {
  const router = useRouter();
  const [lease, setLease] = useState<Lease | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const insets = useSafeAreaInsets();
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  // CT7-075: reloads can overlap (focus, alerts); only the latest one may
  // change the screen, so a slow earlier answer can't bring back an old lease.
  const loadSeq = useRef(0);
  // Bumped every time a reload puts a lease (or no lease) on screen. An action
  // (profile check, wording fetch, signature) remembers the view it started
  // from and only acts if that view is still the one shown and no reload is
  // pending — so it never acts on a lease that was replaced or changed (e.g.
  // already signed) meanwhile, even when the id is the same.
  const shownView = useRef(0);
  const reloadPending = useRef(false);
  const [reloading, setReloading] = useState(false);
  // Ends every pending action for good: an earlier profile check, wording
  // fetch or signature can never act after this (moves the view on).
  const invalidatePendingWork = () => {
    shownView.current += 1;
    signingView.current = null;
    setShowSignatureModal(false);
    setOpeningFullLease(false);
    setActionLoading(false);
  };
  const isCurrentView = (view: number) => !reloadPending.current && shownView.current === view;
  // the view the signature pad was opened from
  const signingView = useRef<number | null>(null);
  // Full lease wording (same render as the signed PDF) so the tenant reads
  // every clause — including ones the owner edited or removed — before signing.
  const [fullLeaseHtml, setFullLeaseHtml] = useState<string | null>(null);
  const [openingFullLease, setOpeningFullLease] = useState(false);

  const openFullLease = async () => {
    const view = shownView.current;
    if (!lease || !isCurrentView(view)) return;
    setOpeningFullLease(true);
    try {
      const { data, error: fullError } = await supabase
        .from('leases')
        .select(
          `
          *,
          property:properties!property_id(title, address, city, province, postal_code),
          owner:profiles!owner_id(full_name, email, phone, id_number),
          tenant:profiles!tenant_id(full_name, email, phone, id_number, date_of_birth)
        `
        )
        .eq('id', lease.id)
        .single();
      if (fullError || !data) throw fullError ?? new Error('Lease not found');
      // CT7-075: a reload switched leases meanwhile — don't show old wording
      if (!isCurrentView(view)) return;
      const row = data as any;
      setFullLeaseHtml(
        generateLeaseHTML({
          ...row,
          property: unpackRelation(row.property),
          owner: unpackRelation(row.owner) ?? { full_name: 'Landlord' },
          tenant: unpackRelation(row.tenant) ?? { full_name: 'Tenant' },
        })
      );
    } catch (err) {
      reportApiError(err, 'leases', 'select');
      // an error for a lease that is no longer on screen is not the tenant's concern
      if (isCurrentView(view)) Alert.alert('Could not open the lease', 'Please try again.');
    } finally {
      // only the request of the view on screen may clear the busy state
      if (shownView.current === view) setOpeningFullLease(false);
    }
  };
  const [actionLoading, setActionLoading] = useState(false);

  // CT7-075: this is a tab screen and stays mounted, so load the lease every
  // time it is shown. Loading only on mount kept the lease from the first
  // visit: a tenant who opened My Lease before the owner sent a new lease
  // never saw it, and "Sign Lease Now" opened the old, already-signed one.
  // Leaving the screen ends whatever was pending on it, like a reload does.
  useFocusEffect(
    useCallback(() => {
      loadActiveLease();
      return () => {
        invalidatePendingWork();
        loadSeq.current += 1; // a reload still in flight can no longer land
      };
    }, [])
  );

  // CT7-072: "Generate PDF" prints the lease; the first print in a fresh app
  // process often hangs (CT7-069), so it must not be the lease's
  useEffect(() => {
    warmUpPrinter();
  }, []);

  const loadActiveLease = async () => {
    const seq = ++loadSeq.current;
    const superseded = () => seq !== loadSeq.current;
    // A reload invalidates every action started before it, for good — even
    // if the reload then fails.
    invalidatePendingWork();
    reloadPending.current = true;
    setReloading(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      // Get active or pending lease for tenant
      const { data, error: leaseError } = await supabase
        .from('leases')
        .select(
          `
          *,
          property:properties!property_id(title, address, city),
          owner:profiles!owner_id(full_name, email, phone)
        `
        )
        .eq('tenant_id', user.id)
        .in('status', ['active', 'pending_tenant_signature', 'pending_owner_signature'])
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
      if (superseded()) return;

      if (leaseError) {
        if (leaseError.code === 'PGRST116') {
          // No active lease found
          showLease(null);
          setError('no_lease');
        } else {
          throw leaseError;
        }
      } else {
        const row = data as unknown as Lease & {
          property: Lease['property'] | Lease['property'][];
          owner: Lease['owner'] | Lease['owner'][];
        };
        setError(null);
        showLease({
          ...(row as unknown as Lease),
          property: unpackRelation(row.property as Lease['property']),
          owner: unpackRelation(row.owner as Lease['owner']),
        });
      }
    } catch (err) {
      if (superseded()) return;
      console.error('Error loading lease:', err);
      setError(err instanceof Error ? err.message : 'Failed to load lease');
    } finally {
      if (!superseded()) {
        reloadPending.current = false;
        setReloading(false);
        setLoading(false);
      }
    }
  };

  // A reload answered: drop the previous lease's wording with it.
  const showLease = (next: Lease | null) => {
    setFullLeaseHtml(null);
    setLease(next);
  };

  const handleViewDocument = () => {
    if (lease?.lease_document_url) {
      getLeaseDocumentUrl(lease.lease_document_url)
        .then((url) => Linking.openURL(url))
        .catch(() => {
          Alert.alert('Error', 'Could not open lease document');
        });
    } else if (lease?.status === 'active') {
      handleGeneratePDF();
    } else {
      Alert.alert('Notice', 'Lease document will be available after both parties have signed.');
    }
  };

  const handleGeneratePDF = async () => {
    if (!lease) return;
    try {
      setActionLoading(true);
      await regenerateLeasePDF(lease.id);
      Alert.alert('Success', 'Lease PDF generated!', [
        { text: 'OK', onPress: () => loadActiveLease() },
      ]);
    } catch (err: any) {
      console.error('Error generating lease PDF:', err);
      Alert.alert('Error', err?.message || 'Failed to generate lease PDF. Please try again.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDownloadDocument = async () => {
    if (!lease?.lease_document_url) {
      Alert.alert('Notice', 'Lease document is not available yet');
      return;
    }

    try {
      setActionLoading(true);

      // Check if sharing is available
      const isAvailable = await Sharing.isAvailableAsync();
      if (!isAvailable) {
        Alert.alert('Error', 'Sharing is not available on this device');
        return;
      }

      const propertyTitle = (lease.property?.title || 'Lease').replace(/[^A-Za-z0-9-]+/g, '_');
      const filename = `Lease_${propertyTitle}_${toLocalIsoDate(new Date())}.pdf`;
      const docDir = FileSystem.documentDirectory;
      if (!docDir) {
        throw new Error('Document directory unavailable');
      }
      const localUri = `${docDir}${filename}`;

      const signedUrl = await getLeaseDocumentUrl(lease.lease_document_url);
      const download = await FileSystem.downloadAsync(signedUrl, localUri);
      if (download.status !== 200) throw new Error(`Download failed (${download.status})`);
      await Sharing.shareAsync(download.uri, {
        mimeType: 'application/pdf',
        dialogTitle: 'Download Lease Agreement',
        UTI: 'com.adobe.pdf',
      });
    } catch (error) {
      console.error('Error downloading lease document:', error);
      Alert.alert('Error', 'Failed to download lease document. Please try again.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleContactOwner = () => {
    if (lease?.owner) {
      Alert.alert(
        'Contact Owner',
        `${lease.owner.full_name}\n${lease.owner.phone || ''}\n${lease.owner.email || ''}`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Call',
            onPress: () => lease.owner?.phone && Linking.openURL(`tel:${lease.owner.phone}`),
          },
          { text: 'Message', onPress: () => router.push('/(tenant)/messages' as any) },
        ]
      );
    }
  };

  const handleSignLease = async () => {
    // Profile-completeness gate (CT7-012). Field requirements live in
    // the shared evaluateSignLeaseGate() / checkTenantProfileCompleteness()
    // pair — same rules as the dashboard banner (CT7-013), so field lists
    // can't drift across surfaces even though the two reads happen at
    // different moments. Fails CLOSED on lookup errors: a retryable alert
    // rather than opening the signature modal on unknown state.
    const view = shownView.current;
    if (!lease || !isCurrentView(view)) return;
    const decision = await evaluateSignLeaseGate();
    // CT7-075: the lease may have been reloaded or changed during the check
    if (!isCurrentView(view)) return;
    if (decision.action === 'sign') {
      signingView.current = view;
      setShowSignatureModal(true);
      return;
    }

    const buttons = decision.cta
      ? [
          { text: 'Not now', style: 'cancel' as const },
          {
            text: decision.cta.label,
            onPress: () => router.push(decision.cta!.href as any),
          },
        ]
      : [{ text: 'OK', style: 'default' as const }];

    Alert.alert(decision.title, decision.message, buttons);
  };

  const handleSignatureSave = async (signatureBase64: string) => {
    if (!lease) return;
    const view = signingView.current;
    // Once superseded (a reload or leaving the screen), this save never
    // touches the screen again: no alert, reload, pad or busy-state change.
    const stale = () => view === null || !isCurrentView(view);
    const leaseChanged = () => {
      if (stale()) return;
      setShowSignatureModal(false);
      Alert.alert('Lease changed', 'This lease was updated. Please review it and sign again.');
      // show the lease as it is now, so the out-of-date one can't be signed again
      loadActiveLease();
    };
    // Superseded (a reload or leaving the screen ended it): drop it silently.
    if (view === null || !isCurrentView(view)) {
      setShowSignatureModal(false);
      return;
    }
    // The lease on screen no longer awaits the tenant: a real conflict.
    if (lease.status !== 'pending_tenant_signature') {
      leaseChanged();
      return;
    }

    try {
      setActionLoading(true);

      // Upload signature to storage (with automatic retry logic)
      const signatureUrl = await uploadSignature(lease.id, 'tenant', signatureBase64);
      // CT7-075: superseded while the signature uploaded — drop it silently
      if (!isCurrentView(view)) return;

      // Update lease with signature (with retry logic for network errors)
      let updateSuccess = false;
      // set when a lost answer is recovered and the owner has signed since
      let ownerAlreadySigned = false;
      let lastError: any;
      const maxRetries = 3;
      // Identifies THIS save: written by every try, and the only proof after a
      // lost answer that the signature on the lease is ours (the signature
      // file path is the same for every save, so its URL proves nothing).
      const signedAt = new Date().toISOString();
      const isThisSave = (at: string | null | undefined) =>
        !!at && Date.parse(at) === Date.parse(signedAt);

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        // No view check here: once a write may have been sent, finish
        // confirming it (and tell the owner) even if the tenant left the
        // screen — only the screen updates below are skipped when superseded.
        try {
          // CT7-075: only a lease still waiting for the tenant's signature
          // takes it; if it has left that status meanwhile, no row matches
          const { data: signedRows, error: updateError } = await supabase
            .from('leases')
            .update({
              tenant_signature_url: signatureUrl,
              tenant_signed_at: signedAt,
              status: 'pending_owner_signature',
            })
            .eq('id', lease.id)
            .eq('status', 'pending_tenant_signature')
            .select('id');
          if (!updateError && Array.isArray(signedRows) && signedRows.length === 0) {
            // No row matched. Either the lease changed, or an earlier try was
            // saved but its answer was lost — then our signature is on it.
            const { data: persisted, error: checkError } = await supabase
              .from('leases')
              .select('status, tenant_signature_url, tenant_signed_at')
              .eq('id', lease.id)
              .maybeSingle();
            // can't tell yet whether our signature landed: retry, don't guess
            if (checkError) throw checkError;
            const row = Array.isArray(persisted) ? persisted[0] : persisted;
            // this save's signature, and the lease went on from it (waiting for the
            // owner, or the owner has signed since) → signed; anything else
            // (e.g. cancelled since) is reported as changed
            if (
              isThisSave(row?.tenant_signed_at) &&
              row?.tenant_signature_url === signatureUrl &&
              (row?.status === 'pending_owner_signature' || row?.status === 'active')
            ) {
              ownerAlreadySigned = row.status === 'active';
              updateSuccess = true;
              break;
            }
            leaseChanged(); // does nothing if superseded meanwhile
            return;
          }

          if (updateError) {
            // Check if it's a network error
            const errorMessage = updateError.message?.toLowerCase() || '';
            const isNetworkError =
              errorMessage.includes('network') ||
              errorMessage.includes('timeout') ||
              errorMessage.includes('fetch failed') ||
              errorMessage.includes('connection');

            if (isNetworkError && attempt < maxRetries - 1) {
              console.warn(`Database update attempt ${attempt + 1} failed, retrying...`);
              lastError = updateError;
              await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
              continue;
            }
            throw updateError;
          }

          updateSuccess = true;
          break;
        } catch (error) {
          lastError = error;
          if (attempt === maxRetries - 1) {
            throw error;
          }
        }
      }

      if (!updateSuccess) {
        throw lastError || new Error('Failed to update lease after multiple attempts');
      }

      // Notify owner that tenant has signed (not if the owner already signed)
      if (!ownerAlreadySigned)
        await notificationsApi
          .sendNotification({
            user_id: lease.owner_id,
            type: 'lease_signed' as any,
            data: { lease_id: lease.id, property_id: lease.property_id },
          })
          .catch(() => {}); // Non-blocking

      // the signature landed and the owner is told; a superseded screen shows nothing
      if (stale()) return;
      Alert.alert(
        'Success',
        ownerAlreadySigned
          ? 'Lease agreement signed! The lease is now active.'
          : 'Lease agreement signed! Waiting for owner to sign.',
        // the OK may be tapped after the screen moved on: reload only if still current
        [{ text: 'OK', onPress: () => !stale() && loadActiveLease() }]
      );
    } catch (err: any) {
      console.error('Error signing lease:', err);
      if (stale()) return;

      // Provide user-friendly error messages based on error type
      let errorTitle = 'Signing Failed';
      let errorMessage = 'Failed to sign lease agreement. Please try again.';

      // Check for network errors
      const errorString = err?.message?.toLowerCase() || '';
      if (
        errorString.includes('network') ||
        errorString.includes('timeout') ||
        errorString.includes('fetch failed') ||
        errorString.includes('connection') ||
        err?.name === 'NetworkError'
      ) {
        errorTitle = 'Connection Error';
        errorMessage =
          'Network connection failed. Please check your internet connection and try again.';
      } else if (err?.message) {
        errorMessage = err.message;
      }

      Alert.alert(errorTitle, errorMessage, [{ text: 'OK', style: 'default' }]);
    } finally {
      if (!stale()) {
        setActionLoading(false);
        setShowSignatureModal(false);
      }
    }
  };

  const getDaysRemaining = () => {
    if (!lease) return 0;
    const endDate = new Date(lease.end_date);
    const today = new Date();
    const diffTime = endDate.getTime() - today.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    return diffDays;
  };

  const getLeaseProgress = () => {
    if (!lease) return 0;
    const startDate = new Date(lease.start_date);
    const endDate = new Date(lease.end_date);
    const today = new Date();
    const total = endDate.getTime() - startDate.getTime();
    const elapsed = today.getTime() - startDate.getTime();
    return Math.min(Math.max((elapsed / total) * 100, 0), 100);
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={RSA.green} />
        </View>
      </SafeAreaView>
    );
  }

  if (error === 'no_lease') {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centerContainer}>
          <Ionicons name="document-text-outline" size={64} color="#CCC" />
          <Text style={styles.noLeaseTitle}>No Active Lease</Text>
          <Text style={styles.noLeaseText}>
            You don't have an active lease yet. Apply for a property to get started.
          </Text>
          <TouchableOpacity
            testID="tenant-lease-search-properties"
            style={styles.searchButton}
            onPress={() => router.push('/(tenant)/search')}
          >
            <Text style={styles.searchButtonText}>Search Properties</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (error || !lease) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centerContainer}>
          <Ionicons name="alert-circle-outline" size={64} color="#F44336" />
          <Text style={styles.errorText}>{error || 'Failed to load lease'}</Text>
          <TouchableOpacity
            testID="tenant-lease-retry"
            style={styles.retryButton}
            onPress={loadActiveLease}
          >
            <Text style={styles.retryButtonText}>Retry</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const daysRemaining = getDaysRemaining();
  const progress = getLeaseProgress();
  const isExpiringSoon = daysRemaining <= 60 && daysRemaining > 0;
  const isExpired = daysRemaining <= 0;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>My Lease</Text>
        </View>

        <ScrollView style={styles.scrollView}>
          {/* Expiry Warning */}
          {isExpiringSoon && (
            <View style={styles.warningBanner}>
              <Ionicons name="warning" size={20} color="#FF9800" />
              <Text style={styles.warningText}>Your lease expires in {daysRemaining} days</Text>
            </View>
          )}

          {isExpired && (
            <View style={[styles.warningBanner, { backgroundColor: '#FFEBEE' }]}>
              <Ionicons name="alert-circle" size={20} color="#F44336" />
              <Text style={[styles.warningText, { color: '#F44336' }]}>Your lease has expired</Text>
            </View>
          )}

          {/* Lease status */}
          <View style={styles.statusRow} testID="tenant-lease-status">
            <Text style={styles.statusLabel}>Status</Text>
            <Text
              style={[
                styles.statusValue,
                lease.status === 'active' || lease.status === 'month_to_month'
                  ? { color: '#2E7D32', backgroundColor: '#E8F5E9' }
                  : { color: '#B26A00', backgroundColor: '#FFF4E5' },
              ]}
            >
              {LEASE_STATUS_LABEL[lease.status ?? ''] ?? lease.status}
            </Text>
          </View>

          {/* Property Info */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Property</Text>
            <View style={styles.card}>
              <Text style={styles.propertyTitle}>{lease.property?.title}</Text>
              <View style={styles.locationRow}>
                <Ionicons name="location" size={16} color="#666" />
                <Text style={styles.locationText}>
                  {lease.property?.address}, {lease.property?.city}
                </Text>
              </View>
              {lease.owner?.full_name && (
                <View style={styles.ownerRow}>
                  <Ionicons name="person" size={16} color="#666" />
                  <Text style={styles.ownerText}>Owner: {lease.owner.full_name}</Text>
                </View>
              )}
            </View>
          </View>

          {/* Lease Timeline */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Lease Period</Text>
            <View style={styles.card}>
              <View style={styles.dateRow}>
                <View style={styles.dateItem}>
                  <Text style={styles.dateLabel}>Start Date</Text>
                  <Text style={styles.dateValue}>{formatDate(lease.start_date)}</Text>
                </View>
                <Ionicons name="arrow-forward" size={20} color="#CCC" />
                <View style={styles.dateItem}>
                  <Text style={styles.dateLabel}>End Date</Text>
                  <Text style={styles.dateValue}>{formatDate(lease.end_date)}</Text>
                </View>
              </View>

              {/* Progress Bar */}
              <View style={styles.progressContainer}>
                <View style={styles.progressBar}>
                  <View style={[styles.progressFill, { width: `${progress}%` }]} />
                </View>
                <Text style={styles.progressText}>
                  {daysRemaining > 0 ? `${daysRemaining} days remaining` : 'Expired'}
                </Text>
              </View>
            </View>
          </View>

          {/* Financial Details */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Financial Details</Text>
            <View style={styles.card}>
              <DetailRow
                icon="cash"
                label="Monthly Rent"
                value={`R ${lease.monthly_rent.toLocaleString()}`}
              />
              {lease.deposit_amount && (
                <DetailRow
                  icon="wallet"
                  label="Deposit Paid"
                  value={`R ${lease.deposit_amount.toLocaleString()}`}
                />
              )}
              {lease.payment_due_day && (
                <DetailRow
                  icon="calendar"
                  label="Payment Due Day"
                  value={`${lease.payment_due_day}${getDaySuffix(lease.payment_due_day)} of each month`}
                />
              )}
            </View>
          </View>

          {/* Lease Terms */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Lease Terms</Text>
            <View style={styles.card}>
              {lease.lease_type && (
                <DetailRow
                  icon="document-text"
                  label="Lease Type"
                  value={lease.lease_type
                    .replace(/_/g, ' ')
                    .replace(/\b\w/g, (l) => l.toUpperCase())}
                />
              )}
              {lease.executed_at && (
                <DetailRow
                  icon="checkmark-circle"
                  label="Lease Executed"
                  value={formatDate(lease.executed_at)}
                />
              )}
              {lease.rent_escalation_type && lease.rent_escalation_value && (
                <DetailRow
                  icon="trending-up"
                  label="Rent Escalation"
                  value={`${
                    lease.rent_escalation_type === 'percentage' ||
                    lease.rent_escalation_type === 'fixed_percentage'
                      ? `${lease.rent_escalation_value}%`
                      : `R ${lease.rent_escalation_value}`
                  }${
                    lease.rent_escalation_frequency_months
                      ? ` every ${lease.rent_escalation_frequency_months} months`
                      : ''
                  }`}
                />
              )}
            </View>
          </View>

          {/* Additional terms the owner added on the review screen — the tenant
              must be able to read them before signing. */}
          {lease.lease_custom_clauses ? (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Additional Terms</Text>
              <View style={styles.card} testID="tenant-lease-custom-clauses">
                <Text style={styles.customClausesText}>{lease.lease_custom_clauses}</Text>
              </View>
            </View>
          ) : null}

          {/* Lease Document */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Lease Document</Text>
            {lease.lease_document_url ? (
              <View>
                <TouchableOpacity
                  testID="tenant-lease-view-document"
                  style={styles.documentCard}
                  onPress={handleViewDocument}
                >
                  <View style={styles.documentIcon}>
                    <Ionicons name="document-text" size={32} color={RSA.green} />
                  </View>
                  <View style={styles.documentInfo}>
                    <Text style={styles.documentTitle}>Lease Agreement</Text>
                    <Text style={styles.documentSubtitle}>Tap to view in browser</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color="#CCC" />
                </TouchableOpacity>

                {/* Download Button */}
                <TouchableOpacity
                  testID="tenant-lease-download-pdf"
                  style={[styles.downloadButton, actionLoading && styles.buttonDisabled]}
                  onPress={handleDownloadDocument}
                  disabled={actionLoading}
                >
                  {actionLoading ? (
                    <ActivityIndicator color={RSA.green} size="small" />
                  ) : (
                    <>
                      <Ionicons name="download-outline" size={20} color={RSA.green} />
                      <Text style={styles.downloadButtonText}>Download PDF</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              <View>
                <TouchableOpacity
                  style={[styles.documentCard, actionLoading && styles.buttonDisabled]}
                  disabled={actionLoading}
                >
                  <View style={styles.documentIcon}>
                    <Ionicons name="document-text" size={32} color="#CCC" />
                  </View>
                  <View style={styles.documentInfo}>
                    <Text style={[styles.documentTitle, { color: '#999' }]}>Lease Agreement</Text>
                    <Text style={styles.documentSubtitle}>
                      {lease.status === 'active'
                        ? 'PDF not yet generated'
                        : 'Available after both parties sign'}
                    </Text>
                  </View>
                </TouchableOpacity>

                {/* Generate PDF button — shown when lease is active but document URL is null */}
                {lease.status === 'active' && (
                  <TouchableOpacity
                    testID="tenant-lease-generate-pdf"
                    style={[styles.downloadButton, actionLoading && styles.buttonDisabled]}
                    onPress={handleGeneratePDF}
                    disabled={actionLoading}
                  >
                    {actionLoading ? (
                      <ActivityIndicator color={RSA.green} size="small" />
                    ) : (
                      <>
                        <Ionicons name="document-outline" size={20} color={RSA.green} />
                        <Text style={styles.downloadButtonText}>Generate PDF</Text>
                      </>
                    )}
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>

          {/* Signatures */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Signatures</Text>
            <View style={styles.card}>
              <LeaseSignatureRow
                label="Owner"
                name={lease.owner?.full_name || 'Owner'}
                signedAt={lease.owner_signed_at}
                signatureUrl={lease.owner_signature_url}
                accentColor={RSA.green}
              />
              <LeaseSignatureRow
                label="Tenant"
                name="You"
                signedAt={lease.tenant_signed_at}
                signatureUrl={lease.tenant_signature_url}
                accentColor={RSA.green}
              />
            </View>
          </View>

          {/* Action Buttons */}
          {lease.status === 'pending_tenant_signature' && (
            <View style={styles.section}>
              <View style={styles.infoBox}>
                <Ionicons name="information-circle" size={20} color={RSA.green} />
                <Text style={styles.infoText}>
                  Your lease agreement is ready. Please review and sign below.
                </Text>
              </View>
              <TouchableOpacity
                testID="tenant-lease-read-full"
                style={styles.readFullButton}
                onPress={openFullLease}
                disabled={openingFullLease || reloading}
              >
                {openingFullLease ? (
                  <ActivityIndicator color={RSA.green} />
                ) : (
                  <>
                    <Ionicons name="document-text-outline" size={20} color={RSA.green} />
                    <Text style={styles.readFullButtonText}>Read Full Lease Agreement</Text>
                  </>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                testID="tenant-lease-sign"
                style={[
                  styles.primaryButton,
                  (actionLoading || reloading) && styles.buttonDisabled,
                ]}
                onPress={handleSignLease}
                disabled={actionLoading || reloading}
              >
                {actionLoading ? (
                  <ActivityIndicator color="#FFF" />
                ) : (
                  <>
                    <Ionicons name="create" size={20} color="#FFF" />
                    <Text style={styles.primaryButtonText}>Sign Lease Agreement</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}

          {lease.status === 'pending_owner_signature' && (
            <View style={styles.section}>
              <View style={styles.infoBox}>
                <Ionicons name="checkmark-circle" size={20} color={RSA.green} />
                <Text style={styles.infoText}>
                  You've signed the lease! Waiting for owner to sign.
                </Text>
              </View>
            </View>
          )}

          {/* Early Termination — CPA s14(2)(b)(i) right */}
          {(lease.status === 'active' || lease.status === 'month_to_month') && (
            <View style={styles.section}>
              <TouchableOpacity
                testID="tenant-lease-early-termination"
                style={styles.terminationButton}
                onPress={() =>
                  router.push({
                    pathname: '/(tenant)/early-termination',
                    params: { leaseId: lease.id },
                  })
                }
              >
                <Ionicons name="exit-outline" size={20} color="#DC2626" />
                <Text style={styles.terminationButtonText}>Request Early Termination</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Contact Owner */}
          <View style={styles.section}>
            <TouchableOpacity
              testID="tenant-lease-contact-owner"
              style={styles.contactButton}
              onPress={handleContactOwner}
            >
              <Ionicons name="chatbubble-outline" size={20} color={RSA.green} />
              <Text style={styles.contactButtonText}>Contact Owner</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>

        <Modal
          visible={fullLeaseHtml !== null}
          animationType="slide"
          onRequestClose={() => setFullLeaseHtml(null)}
        >
          {/* SafeAreaView reports no insets inside a Modal on iOS: pad explicitly. */}
          <View
            style={[
              styles.fullLeaseContainer,
              { paddingTop: insets.top, paddingBottom: insets.bottom },
            ]}
          >
            <View style={styles.fullLeaseHeader}>
              <Text style={styles.fullLeaseTitle}>Lease Agreement</Text>
              <TouchableOpacity
                testID="tenant-lease-full-close"
                onPress={() => setFullLeaseHtml(null)}
                accessibilityLabel="Close lease"
              >
                <Ionicons name="close" size={26} color={colors.text.primary} />
              </TouchableOpacity>
            </View>
            {fullLeaseHtml ? (
              <WebView
                testID="tenant-lease-full-doc"
                source={{ html: fullLeaseHtml }}
                originWhitelist={['about:blank']}
                javaScriptEnabled={false}
                style={styles.fullLeaseWeb}
              />
            ) : null}
          </View>
        </Modal>

        {/* Signature Modal */}
        <SignatureModal
          visible={showSignatureModal}
          onClose={() => setShowSignatureModal(false)}
          onSave={handleSignatureSave}
          title="Sign Lease Agreement"
          description="By signing below, you confirm that you agree to all terms and conditions of this lease agreement."
          primaryColor={RSA.green}
        />
      </View>
    </SafeAreaView>
  );
}

const DetailRow = ({ icon, label, value }: { icon: any; label: string; value: string }) => (
  <View style={styles.detailRow}>
    <View style={styles.detailLeft}>
      <Ionicons name={icon} size={20} color="#666" />
      <Text style={styles.detailLabel}>{label}</Text>
    </View>
    <Text style={styles.detailValue}>{value}</Text>
  </View>
);

const getDaySuffix = (day: number) => {
  if (day >= 11 && day <= 13) return 'th';
  switch (day % 10) {
    case 1:
      return 'st';
    case 2:
      return 'nd';
    case 3:
      return 'rd';
    default:
      return 'th';
  }
};

const LEASE_STATUS_LABEL: Record<string, string> = {
  pending_tenant_signature: 'Awaiting your signature',
  pending_owner_signature: 'Awaiting owner signature',
  active: 'Active',
  month_to_month: 'Active (month-to-month)',
};

const styles = StyleSheet.create({
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: 16,
    marginTop: 16,
  },
  statusLabel: { fontSize: 14, color: '#666', fontWeight: '600' },
  statusValue: {
    fontSize: 13,
    fontWeight: '700',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    overflow: 'hidden',
  },
  customClausesText: {
    fontSize: 14,
    lineHeight: 21,
    color: '#333',
  },
  safeArea: {
    flex: 1,
    backgroundColor: '#FFF',
  },
  container: {
    flex: 1,
    backgroundColor: '#F5F5F5',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  header: {
    padding: 16,
    backgroundColor: '#FFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#333',
  },
  scrollView: {
    flex: 1,
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF3E0',
    padding: 16,
    gap: 12,
  },
  warningText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: '#FF9800',
  },
  section: {
    padding: 16,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#333',
    marginBottom: 12,
  },
  card: {
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  propertyTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: '#333',
    marginBottom: 8,
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  locationText: {
    fontSize: 14,
    color: '#666',
  },
  ownerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#F0F0F0',
  },
  ownerText: {
    fontSize: 14,
    color: '#666',
    fontWeight: '500',
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 20,
  },
  dateItem: {
    flex: 1,
  },
  dateLabel: {
    fontSize: 12,
    color: '#999',
    marginBottom: 4,
  },
  dateValue: {
    fontSize: 16,
    fontWeight: '600',
    color: '#333',
  },
  progressContainer: {
    gap: 8,
  },
  progressBar: {
    height: 8,
    backgroundColor: '#E0E0E0',
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: RSA.green,
  },
  progressText: {
    fontSize: 14,
    color: '#666',
    textAlign: 'center',
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  detailLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  detailLabel: {
    fontSize: 16,
    color: '#666',
  },
  detailValue: {
    fontSize: 16,
    fontWeight: '600',
    color: '#333',
  },
  documentCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
    gap: 16,
  },
  documentIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#E8F5E9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  documentInfo: {
    flex: 1,
  },
  documentTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#333',
    marginBottom: 4,
  },
  documentSubtitle: {
    fontSize: 14,
    color: '#666',
  },
  terminationButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFF',
    borderRadius: 8,
    padding: 14,
    borderWidth: 1,
    borderColor: '#DC2626',
    gap: 8,
  },
  terminationButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#DC2626',
  },
  contactButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFF',
    borderRadius: 8,
    padding: 16,
    borderWidth: 2,
    borderColor: RSA.green,
    gap: 8,
  },
  contactButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: RSA.green,
  },
  downloadButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFF',
    borderRadius: 8,
    padding: 14,
    marginTop: 12,
    borderWidth: 1,
    borderColor: RSA.green,
    gap: 8,
  },
  downloadButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: RSA.green,
  },
  noLeaseTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#333',
    marginTop: 16,
    marginBottom: 8,
  },
  noLeaseText: {
    fontSize: 16,
    color: '#666',
    textAlign: 'center',
    marginBottom: 24,
  },
  searchButton: {
    paddingHorizontal: 24,
    paddingVertical: 12,
    backgroundColor: RSA.green,
    borderRadius: 8,
  },
  searchButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '600',
  },
  errorText: {
    marginTop: 12,
    fontSize: 16,
    color: '#F44336',
    textAlign: 'center',
  },
  retryButton: {
    marginTop: 16,
    paddingHorizontal: 24,
    paddingVertical: 12,
    backgroundColor: RSA.green,
    borderRadius: 8,
  },
  retryButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '600',
  },
  readFullButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: RSA.green,
    marginBottom: 12,
  },
  readFullButtonText: { color: RSA.green, fontSize: 16, fontWeight: '600' },
  fullLeaseContainer: { flex: 1, backgroundColor: colors.background.default },
  fullLeaseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border.default,
  },
  fullLeaseTitle: { fontSize: 18, fontWeight: '700', color: colors.text.primary },
  fullLeaseWeb: { flex: 1 },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: RSA.green,
    borderRadius: 8,
    padding: 16,
    gap: 8,
  },
  primaryButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#FFF',
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#E8F5E9',
    borderRadius: 8,
    padding: 16,
    gap: 12,
    marginBottom: 16,
  },
  infoText: {
    flex: 1,
    fontSize: 14,
    color: '#2E7D32',
    lineHeight: 20,
  },
});
