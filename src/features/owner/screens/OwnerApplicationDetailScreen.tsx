import React, { useState, useCallback } from 'react';
import {
  Platform,
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Alert,
  Linking,
  TextInput,
  Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../../lib/supabase';
import { applicationsApi, ApplicationWithRelations } from '../../properties/api/applicationsApi';
import {
  holdingDepositApi,
  HoldingDeposit,
  isPaymentClaimed,
} from '../../applications/api/holdingDeposit.api';
import { KeyboardAvoidingView } from '@/src/shared/components/layouts/KeyboardAvoidingView';
import { ReasonPromptModal } from '@/src/shared/components/ui/ReasonPromptModal';
import { KeyboardAwareScrollView } from '@/src/shared/components/layouts/KeyboardAwareScrollView';

import { formatDate } from '../../../shared/utils/format';
export default function OwnerApplicationDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [application, setApplication] = useState<ApplicationWithRelations | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasLease, setHasLease] = useState(false);
  const [holdingDeposit, setHoldingDeposit] = useState<HoldingDeposit | null>(null);
  const [showDepositModal, setShowDepositModal] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [depositAmount, setDepositAmount] = useState('');
  const [screeningRunning, setScreeningRunning] = useState(false);
  const [screeningSummary, setScreeningSummary] = useState<string | null>(null);

  // Reload on every focus: tab screens stay mounted, so returning to the
  // same record must not show its old status.
  useFocusEffect(
    useCallback(() => {
      if (id) loadApplication();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id])
  );

  const loadApplication = async () => {
    try {
      setError(null);
      const data = await applicationsApi.getApplication(id);
      setApplication(data);

      // Check if a lease already exists for this application
      const { data: existingLease } = await supabase
        .from('leases')
        .select('id')
        .eq('application_id', id)
        .single();

      setHasLease(!!existingLease);

      // Load holding deposit for this application
      const { data: deposit } = await supabase
        .from('holding_deposits')
        .select('*')
        .eq('application_id', id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      setHoldingDeposit(deposit as HoldingDeposit | null);

      // Auto-transition from 'submitted' to 'under_review' when owner views it
      if (data.status === 'submitted') {
        console.log('📋 Auto-transitioning application to under_review');
        await applicationsApi.updateApplication(id, { status: 'under_review' } as any);
        // Reload to get updated status
        const updatedData = await applicationsApi.getApplication(id);
        setApplication(updatedData);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load application');
    } finally {
      setLoading(false);
    }
  };

  // CT7-019 — holding-deposit gate. The owner can't approve until the
  // tenant's deposit lifecycle has landed (paid / applied / refunded).
  // Enforced AUTHORITATIVELY in applicationsApi.approveApplication —
  // this screen-side check only shapes the UX so the owner sees a
  // friendly explanation instead of a raw API error.
  // (No waiver column exists in the schema today; a future PR can add
  // one if the client wants a per-property opt-out.)
  const depositStatus = holdingDeposit?.status;
  const depositGateCleared =
    depositStatus === 'paid' || depositStatus === 'applied' || depositStatus === 'refunded';

  const remindTenantAboutDeposit = async () => {
    if (!application) return;
    try {
      const { notificationsApi } =
        await import('@/src/features/notifications/api/notificationsApi');
      // Use payment_due — closest existing NotificationType to a pending
      // holding deposit. Future PR can add a dedicated
      // 'holding_deposit_reminder' type + template; for now this routes
      // through the same notification pipeline as other payment nudges.
      await notificationsApi.sendNotification({
        user_id: application.tenant_id,
        type: 'payment_due',
        data: {
          application_id: application.id,
          context: 'holding_deposit',
          amount: holdingDeposit?.amount,
        },
      });
      Alert.alert('Reminder sent', 'The tenant has been notified about the pending deposit.');
    } catch (err) {
      Alert.alert(
        'Could not send reminder',
        err instanceof Error ? err.message : 'Please try again.'
      );
    }
  };

  const handleApprove = async () => {
    if (!depositGateCleared) {
      const label = holdingDeposit
        ? `The holding deposit is "${depositStatus}" — the tenant hasn't paid yet.`
        : 'No holding deposit has been requested for this application yet.';
      Alert.alert(
        'Holding deposit required',
        `${label}\n\nRequest + collect a holding deposit before approving. This protects you from an approve-then-disappear scenario.`,
        holdingDeposit
          ? [
              { text: 'OK', style: 'cancel' },
              { text: 'Remind tenant', onPress: remindTenantAboutDeposit },
            ]
          : [
              { text: 'OK', style: 'cancel' },
              { text: 'Request deposit', onPress: openDepositModal },
            ]
      );
      return;
    }

    Alert.alert(
      'Approve Application',
      'Are you sure you want to approve this application? This will allow you to create a lease.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Approve',
          style: 'default',
          onPress: async () => {
            try {
              setProcessing(true);
              await applicationsApi.approveApplication(id);
              Alert.alert('Success', 'Application approved successfully', [
                {
                  text: 'Create Lease',
                  onPress: () => router.push(`/(owner)/leases/create?applicationId=${id}` as any),
                },
                { text: 'OK', onPress: loadApplication },
              ]);
            } catch (err) {
              Alert.alert(
                'Error',
                err instanceof Error ? err.message : 'Failed to approve application'
              );
            } finally {
              setProcessing(false);
            }
          },
        },
      ]
    );
  };

  const handleReject = async (reason: string) => {
    try {
      setProcessing(true);
      console.log('❌ Rejecting with reason:', reason);
      await applicationsApi.rejectApplication(id, reason || undefined);
      setShowRejectModal(false);
      Alert.alert('Success', 'Application rejected', [
        { text: 'OK', onPress: () => router.back() },
      ]);
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Failed to reject application');
    } finally {
      setProcessing(false);
    }
  };

  const handleRequestDeposit = async () => {
    const amount = parseFloat(depositAmount);
    if (isNaN(amount) || amount <= 0) {
      Alert.alert('Invalid Amount', 'Please enter a valid deposit amount.');
      return;
    }
    if (!application) return;

    try {
      setProcessing(true);
      const deposit = await holdingDepositApi.createDeposit(application.tenant_id, {
        propertyId: application.property_id,
        applicationId: application.id,
        amount,
      });
      setHoldingDeposit(deposit);
      setShowDepositModal(false);
      setDepositAmount('');
      Alert.alert(
        'Deposit Requested',
        `A holding deposit of R ${amount.toLocaleString('en-ZA')} has been requested. The tenant has 48 hours to pay.`
      );
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to create deposit request');
    } finally {
      setProcessing(false);
    }
  };

  const openDepositModal = () => {
    // Pre-fill with 1 month's rent as default
    const rent = application?.property?.rent_amount;
    if (rent) setDepositAmount(rent.toString());
    setShowDepositModal(true);
  };

  const openDocument = (url: string) => {
    Linking.openURL(url).catch(() => {
      Alert.alert('Error', 'Could not open document');
    });
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#002395" />
          <Text style={styles.loadingText}>Loading application...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error || !application) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centerContainer}>
          <Ionicons name="alert-circle-outline" size={64} color="#F44336" />
          <Text style={styles.errorText}>{error || 'Application not found'}</Text>
          <TouchableOpacity
            testID="owner-application-retry"
            style={styles.retryButton}
            onPress={loadApplication}
          >
            <Text style={styles.retryButtonText}>Retry</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const affordabilityPercentage = application.affordability_ratio
    ? (application.affordability_ratio * 100).toFixed(1)
    : null;
  const isAffordable = application.affordability_ratio
    ? application.affordability_ratio <= 0.3
    : null;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <KeyboardAvoidingView>
        <View style={styles.container}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <TouchableOpacity
                testID="owner-application-back"
                onPress={() => router.back()}
                style={styles.backButton}
              >
                <Text style={styles.backIcon}>←</Text>
              </TouchableOpacity>
              <Text style={styles.headerTitle}>Application Details</Text>
            </View>
          </View>

          <KeyboardAwareScrollView
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
          >
            {/* Property Info */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Property</Text>
              <View style={styles.card}>
                <Text style={styles.propertyTitle}>{application.property?.title}</Text>
                <Text style={styles.propertyAddress}>{application.property?.address}</Text>
                <Text style={styles.propertyRent}>
                  R {application.property?.rent_amount?.toLocaleString()}/month
                </Text>
              </View>
            </View>

            {/* Applicant Info */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Applicant Information</Text>
              <View style={styles.card}>
                <InfoRow icon="person" label="Full Name" value={application.full_name} />
                <InfoRow icon="mail" label="Email" value={application.email} />
                <InfoRow icon="call" label="Phone" value={application.phone} />
                <InfoRow icon="card" label="ID Number" value={application.id_number} />
                <InfoRow
                  icon="calendar"
                  label="Date of Birth"
                  value={application.date_of_birth ? formatDate(application.date_of_birth) : 'N/A'}
                />
              </View>
            </View>

            {/* Employment Info */}
            {application.employer && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Employment Information</Text>
                <View style={styles.card}>
                  <InfoRow icon="business" label="Employer" value={application.employer} />
                  {application.position && (
                    <InfoRow icon="briefcase" label="Position" value={application.position} />
                  )}
                  {application.monthly_income && (
                    <InfoRow
                      icon="cash"
                      label="Monthly Income"
                      value={`R ${application.monthly_income.toLocaleString()}`}
                    />
                  )}
                  {application.employment_start_date && (
                    <InfoRow
                      icon="calendar"
                      label="Employment Start"
                      value={formatDate(application.employment_start_date)}
                    />
                  )}
                  {application.employer_contact && (
                    <InfoRow
                      icon="call"
                      label="Employer Contact"
                      value={application.employer_contact}
                    />
                  )}
                </View>
              </View>
            )}

            {/* Affordability */}
            {affordabilityPercentage && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Affordability Assessment</Text>
                <View style={[styles.card, styles.affordabilityCard]}>
                  <View style={styles.affordabilityHeader}>
                    <Ionicons
                      name={isAffordable ? 'checkmark-circle' : 'warning'}
                      size={32}
                      color={isAffordable ? '#4CAF50' : '#FFA500'}
                    />
                    <View style={styles.affordabilityInfo}>
                      <Text style={styles.affordabilityPercentage}>{affordabilityPercentage}%</Text>
                      <Text style={styles.affordabilityLabel}>Rent-to-Income Ratio</Text>
                    </View>
                  </View>
                  <Text style={styles.affordabilityNote}>
                    {isAffordable
                      ? '✓ Within recommended 30% threshold'
                      : '⚠ Exceeds recommended 30% threshold'}
                  </Text>
                </View>
              </View>
            )}

            {/* Screening Status */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Screening Status</Text>
              <View style={styles.infoBannerSmall}>
                <Ionicons name="information-circle-outline" size={14} color="#1E40AF" />
                <Text style={styles.infoBannerSmallText} testID="screening-honest-copy">
                  Run screening checks RSA ID checksum, ID document, rent vs 30% of declared income,
                  and references. Onfido runs only when an Onfido API token is configured. You can
                  still override a row after reading the documents.
                </Text>
              </View>
              <TouchableOpacity
                testID="screening-run-button"
                style={styles.runScreeningButton}
                disabled={screeningRunning}
                onPress={async () => {
                  if (!id) return;
                  setScreeningRunning(true);
                  try {
                    const result = await applicationsApi.runApplicationScreening(id);
                    setScreeningSummary(result.summary);
                    await loadApplication();
                    Alert.alert('Screening complete', result.summary);
                  } catch (err: any) {
                    Alert.alert('Screening failed', err?.message || 'Try again.');
                  } finally {
                    setScreeningRunning(false);
                  }
                }}
              >
                <Text style={styles.runScreeningButtonText}>
                  {screeningRunning ? 'Running…' : 'Run screening'}
                </Text>
              </TouchableOpacity>
              {screeningSummary ? (
                <Text style={styles.screeningSummary} testID="screening-run-result">
                  {screeningSummary}
                </Text>
              ) : null}
              <View style={styles.card}>
                <ScreeningRow
                  testID="screening-row-background"
                  label="Background Check"
                  status={application.background_check_status || 'pending'}
                  applicationId={id!}
                  field="background_check_status"
                  onComplete={loadApplication}
                />
                <ScreeningRow
                  testID="screening-row-credit"
                  label="Credit Check"
                  status={application.credit_check_status || 'pending'}
                  applicationId={id!}
                  field="credit_check_status"
                  onComplete={loadApplication}
                />
                <ScreeningRow
                  testID="screening-row-identity"
                  label="Identity Verification"
                  status={application.identity_verification_status || 'pending'}
                  applicationId={id!}
                  field="identity_verification_status"
                  onComplete={loadApplication}
                />
              </View>
            </View>

            {/* Documents */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Documents</Text>
              <View style={styles.card}>
                {application.id_document_url && (
                  <DocumentRow
                    label="ID Document"
                    onPress={() => openDocument(application.id_document_url!)}
                  />
                )}
                {application.proof_of_income_urls &&
                  application.proof_of_income_urls.length > 0 && (
                    <>
                      {application.proof_of_income_urls.map((url, index) => (
                        <DocumentRow
                          key={index}
                          label={`Proof of Income ${index + 1}`}
                          onPress={() => openDocument(url)}
                        />
                      ))}
                    </>
                  )}
                {application.reference_urls && application.reference_urls.length > 0 && (
                  <>
                    {application.reference_urls.map((url, index) => (
                      <DocumentRow
                        key={index}
                        label={`Reference ${index + 1}`}
                        onPress={() => openDocument(url)}
                      />
                    ))}
                  </>
                )}
                {!application.id_document_url &&
                  (!application.proof_of_income_urls ||
                    application.proof_of_income_urls.length === 0) &&
                  (!application.reference_urls || application.reference_urls.length === 0) && (
                    <Text style={styles.noDocuments}>No documents uploaded</Text>
                  )}
              </View>
            </View>

            {/* Holding Deposit */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Holding Deposit</Text>
              {holdingDeposit ? (
                <View style={[styles.card, styles.depositCard]}>
                  <View style={styles.depositRow}>
                    <Text style={styles.depositLabel}>Amount</Text>
                    <Text style={styles.depositAmount}>
                      R{' '}
                      {holdingDeposit.amount.toLocaleString('en-ZA', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </Text>
                  </View>
                  <View style={styles.depositRow}>
                    <Text style={styles.depositLabel}>Status</Text>
                    <View
                      style={[
                        styles.depositStatusBadge,
                        {
                          backgroundColor:
                            holdingDeposit.status === 'paid'
                              ? '#E6F7F0'
                              : holdingDeposit.status === 'applied'
                                ? '#E6EBF5'
                                : holdingDeposit.status === 'refunded'
                                  ? '#F3F4F6'
                                  : '#FEF3C7',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.depositStatusText,
                          {
                            color:
                              holdingDeposit.status === 'paid'
                                ? '#007A4D'
                                : holdingDeposit.status === 'applied'
                                  ? '#002395'
                                  : holdingDeposit.status === 'refunded'
                                    ? '#6B7280'
                                    : '#D97706',
                          },
                        ]}
                      >
                        {holdingDeposit.status === 'pending'
                          ? 'Awaiting Payment'
                          : holdingDeposit.status === 'paid'
                            ? 'Paid — Property Secured'
                            : holdingDeposit.status === 'applied'
                              ? 'Applied to Lease'
                              : holdingDeposit.status === 'refunded'
                                ? 'Refunded'
                                : holdingDeposit.status}
                      </Text>
                    </View>
                  </View>
                  {/* CT7-018 — bank-statement reference, same string the
                      tenant is asked to put on their EFT. Owner uses it to
                      reconcile a line on the bank statement back to this row. */}
                  {holdingDeposit.reference && (
                    <View style={styles.depositRow}>
                      <Text style={styles.depositLabel}>Bank Reference</Text>
                      <Text
                        style={[styles.depositValue, { fontFamily: 'Courier', fontWeight: '700' }]}
                      >
                        {holdingDeposit.reference}
                      </Text>
                    </View>
                  )}
                  {holdingDeposit.payment_deadline && holdingDeposit.status === 'pending' && (
                    <View style={styles.depositRow}>
                      <Text style={styles.depositLabel}>Pay Deadline</Text>
                      <Text style={styles.depositDeadline}>
                        {formatDate(holdingDeposit.payment_deadline)}
                      </Text>
                    </View>
                  )}
                  {isPaymentClaimed(holdingDeposit) && (
                    <TouchableOpacity
                      style={styles.depositRow}
                      onPress={() => router.push('/(owner)/holding-deposit' as any)}
                      testID="owner-application-deposit-claimed"
                    >
                      <Text style={styles.depositLabel}>Tenant reports payment made</Text>
                      <Text style={styles.depositDeadline}>Confirm receipt</Text>
                    </TouchableOpacity>
                  )}
                  {holdingDeposit.paid_at && (
                    <View style={styles.depositRow}>
                      <Text style={styles.depositLabel}>Paid On</Text>
                      <Text style={styles.depositValue}>{formatDate(holdingDeposit.paid_at)}</Text>
                    </View>
                  )}
                  {holdingDeposit.status === 'paid' && (
                    <TouchableOpacity
                      testID="owner-application-deposit-apply-to-lease"
                      style={styles.applyLeaseButton}
                      onPress={() => {
                        Alert.alert(
                          'Apply to Lease',
                          "Apply this holding deposit to the tenant's first month / security deposit?",
                          [
                            { text: 'Cancel', style: 'cancel' },
                            {
                              text: 'Apply',
                              onPress: async () => {
                                try {
                                  const updated = await holdingDepositApi.applyToLease(
                                    holdingDeposit.id
                                  );
                                  setHoldingDeposit(updated);
                                } catch (err: any) {
                                  Alert.alert('Error', err.message);
                                }
                              },
                            },
                          ]
                        );
                      }}
                    >
                      <Text style={styles.applyLeaseButtonText}>Apply to Lease</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ) : (
                <View style={[styles.card, styles.noDepositCard]}>
                  <Ionicons name="lock-open-outline" size={24} color="#999" />
                  <Text style={styles.noDepositText}>No holding deposit requested yet</Text>
                  {['under_review', 'shortlisted'].includes(application?.status || '') && (
                    <TouchableOpacity
                      testID="owner-application-request-holding-deposit"
                      style={styles.requestDepositButton}
                      onPress={openDepositModal}
                    >
                      <Ionicons name="add-circle" size={16} color="#002395" />
                      <Text style={styles.requestDepositButtonText}>Request Holding Deposit</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </View>

            {/* Application Timeline */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Timeline</Text>
              <View style={styles.card}>
                <InfoRow
                  icon="calendar"
                  label="Submitted"
                  value={formatDate(
                    application.submitted_at || application.created_at!,
                    'datetime'
                  )}
                />
                {application.reviewed_at && (
                  <InfoRow
                    icon="checkmark-circle"
                    label="Reviewed"
                    value={formatDate(application.reviewed_at, 'datetime')}
                  />
                )}
                {application.approved_at && (
                  <InfoRow
                    icon="checkmark-done"
                    label="Approved"
                    value={formatDate(application.approved_at, 'datetime')}
                  />
                )}
              </View>
            </View>
          </KeyboardAwareScrollView>

          {/* Action Buttons */}
          {application.status === 'submitted' || application.status === 'under_review' ? (
            <View style={styles.actionBar}>
              <TouchableOpacity
                testID="owner-application-reject"
                style={[styles.actionButton, styles.rejectButton]}
                onPress={() => setShowRejectModal(true)}
                disabled={processing}
              >
                <Ionicons name="close-circle" size={20} color="#FFF" />
                <Text style={styles.actionButtonText}>Reject</Text>
              </TouchableOpacity>
              {!holdingDeposit && (
                <TouchableOpacity
                  testID="owner-application-request-deposit"
                  style={[styles.actionButton, styles.depositButton]}
                  onPress={openDepositModal}
                  disabled={processing}
                >
                  <Ionicons name="lock-closed" size={20} color="#FFF" />
                  {/* CT7-085: with the side padding, "Deposit" must shrink, not break */}
                  <Text
                    style={styles.actionButtonText}
                    numberOfLines={2}
                    adjustsFontSizeToFit
                    minimumFontScale={0.7}
                  >
                    Request Deposit
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                testID="owner-application-approve"
                style={[
                  styles.actionButton,
                  styles.approveButton,
                  !depositGateCleared && styles.approveButtonLocked,
                ]}
                onPress={handleApprove}
                disabled={processing}
              >
                {processing ? (
                  <ActivityIndicator color="#FFF" />
                ) : (
                  <>
                    <Ionicons
                      name={depositGateCleared ? 'checkmark-circle' : 'lock-closed'}
                      size={20}
                      color="#FFF"
                    />
                    {/* CT7-085: shrink to fit three lines rather than touch the edge */}
                    <Text
                      style={styles.actionButtonText}
                      numberOfLines={3}
                      adjustsFontSizeToFit
                      minimumFontScale={0.7}
                    >
                      {depositGateCleared ? 'Approve' : 'Approve (deposit required)'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          ) : application.status === 'approved' && !hasLease ? (
            <View style={styles.actionBar}>
              <TouchableOpacity
                testID="owner-application-create-lease"
                style={[styles.actionButton, styles.createLeaseButton]}
                onPress={() => router.push(`/(owner)/leases/create?applicationId=${id}` as any)}
              >
                <Ionicons name="document-text" size={20} color="#FFF" />
                <Text style={styles.actionButtonText}>Create Lease</Text>
              </TouchableOpacity>
            </View>
          ) : hasLease &&
            ['approved', 'lease_offered', 'lease_signed'].includes(application.status) ? (
            <View style={styles.actionBar}>
              <TouchableOpacity
                testID="owner-application-view-lease"
                style={[styles.actionButton, styles.viewLeaseButton]}
                onPress={async () => {
                  // Get the lease ID and navigate to it
                  const { data: lease } = await supabase
                    .from('leases')
                    .select('id')
                    .eq('application_id', id)
                    .single();
                  if (lease) {
                    router.push(`/(owner)/leases/${lease.id}` as any);
                  }
                }}
              >
                <Ionicons name="eye" size={20} color="#FFF" />
                <Text style={styles.actionButtonText}>View Lease</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {/* Request Holding Deposit Modal */}
          <Modal visible={showDepositModal} transparent animationType="fade">
            <KeyboardAvoidingView
              behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
              style={styles.modalOverlay}
            >
              <View style={styles.modalBox}>
                <Text style={styles.modalTitle}>Request Holding Deposit</Text>
                <Text style={styles.modalSubtitle}>
                  The tenant will have 48 hours to pay. The property will be held for 7 days after
                  payment.
                </Text>
                <Text style={styles.modalLabel}>Amount (ZAR)</Text>
                <TextInput
                  testID="owner-application-deposit-amount"
                  style={styles.modalInput}
                  value={depositAmount}
                  onChangeText={setDepositAmount}
                  keyboardType="numeric"
                  placeholder="e.g. 8500"
                />
                <Text style={styles.modalHint}>
                  Typically 1 month's rent · Must be refunded if application is rejected (RHA s5A)
                </Text>
                <View style={styles.modalActions}>
                  <TouchableOpacity
                    testID="owner-application-deposit-cancel"
                    style={styles.modalCancel}
                    onPress={() => {
                      setShowDepositModal(false);
                      setDepositAmount('');
                    }}
                  >
                    <Text style={styles.modalCancelText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    testID="owner-application-deposit-send"
                    style={[styles.modalConfirm, processing && { opacity: 0.7 }]}
                    onPress={handleRequestDeposit}
                    disabled={processing}
                  >
                    {processing ? (
                      <ActivityIndicator color="#FFF" size="small" />
                    ) : (
                      <Text style={styles.modalConfirmText}>Send Request</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            </KeyboardAvoidingView>
          </Modal>

          {/* Reject Application Modal */}
          <ReasonPromptModal
            visible={showRejectModal}
            title="Reject Application"
            message="Please provide a reason for rejection (optional). The tenant will be notified."
            placeholder="Reason for rejection (optional)..."
            confirmLabel="Reject"
            cancelLabel="Cancel"
            destructive
            required={false}
            submitting={processing}
            onCancel={() => setShowRejectModal(false)}
            onConfirm={handleReject}
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const InfoRow = ({ icon, label, value }: { icon: any; label: string; value: string }) => (
  <View style={styles.infoRow}>
    <Ionicons name={icon} size={20} color="#666" />
    <View style={styles.infoContent}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  </View>
);

const ScreeningRow = ({
  label,
  status,
  testID,
  applicationId,
  field,
  onComplete,
}: {
  label: string;
  status: string;
  testID?: string;
  applicationId?: string;
  field?: string;
  onComplete?: () => void;
}) => {
  const [updating, setUpdating] = useState(false);
  const isDone = status === 'completed' || status === 'verified';
  const isFailed = status === 'failed';

  const getStatusColor = () => {
    switch (status) {
      case 'completed':
      case 'verified':
        return '#4CAF50';
      case 'failed':
        return '#F44336';
      default:
        return '#FFA500';
    }
  };

  const handleTap = () => {
    // A failed row can still be overridden after the owner reads the documents.
    if (!applicationId || !field || isDone) return;
    Alert.alert(
      `${label}`,
      `Review the applicant's ${label.toLowerCase()} documents, then confirm.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Mark Complete',
          onPress: async () => {
            setUpdating(true);
            try {
              const newStatus = field === 'identity_verification_status' ? 'verified' : 'completed';
              await applicationsApi.updateApplication(applicationId, { [field]: newStatus } as any);
              onComplete?.();
            } catch (err: any) {
              Alert.alert('Error', err.message || 'Failed to update');
            } finally {
              setUpdating(false);
            }
          },
        },
        {
          text: 'Mark Failed',
          style: 'destructive',
          onPress: async () => {
            setUpdating(true);
            try {
              await applicationsApi.updateApplication(applicationId, { [field]: 'failed' } as any);
              onComplete?.();
            } catch (err: any) {
              Alert.alert('Error', err.message || 'Failed to update');
            } finally {
              setUpdating(false);
            }
          },
        },
      ]
    );
  };

  return (
    <TouchableOpacity
      style={styles.screeningRow}
      testID={testID}
      onPress={handleTap}
      disabled={updating || isDone}
    >
      <Text style={styles.screeningLabel}>{label}</Text>
      <View style={[styles.screeningBadge, { backgroundColor: getStatusColor() }]}>
        {updating ? (
          <ActivityIndicator size="small" color="#FFF" />
        ) : (
          <Text style={styles.screeningStatus}>
            {isDone ? 'Complete' : isFailed ? 'Failed' : 'Tap to verify'}
          </Text>
        )}
      </View>
    </TouchableOpacity>
  );
};

const DocumentRow = ({ label, onPress }: { label: string; onPress: () => void }) => (
  <TouchableOpacity
    testID="owner-application-document-row"
    style={styles.documentRow}
    onPress={onPress}
  >
    <Ionicons name="document-text" size={20} color="#002395" />
    <Text style={styles.documentLabel}>{label}</Text>
    <Ionicons name="open-outline" size={20} color="#002395" />
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#FFF',
  },
  container: {
    flex: 1,
    backgroundColor: '#F5F5F5',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
    backgroundColor: '#FFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#F5F5F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backIcon: {
    fontSize: 24,
    color: '#333',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#333',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 16,
    color: '#666',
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
    backgroundColor: '#002395',
    borderRadius: 8,
  },
  retryButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '600',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  section: {
    marginBottom: 20,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '600',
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
    marginBottom: 4,
  },
  propertyAddress: {
    fontSize: 14,
    color: '#666',
    marginBottom: 8,
  },
  propertyRent: {
    fontSize: 20,
    fontWeight: '700',
    color: '#002395',
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 12,
    gap: 12,
  },
  infoContent: {
    flex: 1,
  },
  infoLabel: {
    fontSize: 12,
    color: '#999',
    marginBottom: 2,
  },
  infoValue: {
    fontSize: 16,
    color: '#333',
  },
  affordabilityCard: {
    backgroundColor: '#F8F9FA',
  },
  affordabilityHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
    gap: 16,
  },
  affordabilityInfo: {
    flex: 1,
  },
  affordabilityPercentage: {
    fontSize: 28,
    fontWeight: '700',
    color: '#333',
  },
  affordabilityLabel: {
    fontSize: 14,
    color: '#666',
  },
  affordabilityNote: {
    fontSize: 14,
    color: '#666',
    fontStyle: 'italic',
  },
  infoBannerSmall: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#EBF5FF',
    padding: 10,
    borderRadius: 8,
    marginBottom: 12,
  },
  infoBannerSmallText: {
    flex: 1,
    fontSize: 12,
    color: '#1E40AF',
    lineHeight: 16,
  },
  screeningRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  screeningLabel: {
    fontSize: 16,
    color: '#333',
  },
  screeningBadge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
  },
  screeningStatus: {
    fontSize: 12,
    fontWeight: '600',
    color: '#FFF',
    textTransform: 'capitalize',
  },
  runScreeningButton: {
    backgroundColor: '#002395',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginBottom: 12,
  },
  runScreeningButtonText: {
    color: '#FFF',
    fontWeight: '700',
    fontSize: 15,
  },
  screeningSummary: {
    fontSize: 12,
    color: '#1E40AF',
    marginBottom: 12,
    lineHeight: 18,
  },
  documentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  documentLabel: {
    flex: 1,
    fontSize: 16,
    color: '#002395',
  },
  noDocuments: {
    fontSize: 14,
    color: '#999',
    fontStyle: 'italic',
    textAlign: 'center',
    paddingVertical: 20,
  },
  actionBar: {
    flexDirection: 'row',
    padding: 16,
    backgroundColor: '#FFF',
    borderTopWidth: 1,
    borderTopColor: '#E0E0E0',
    gap: 12,
  },
  actionButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    // CT7-085: a wrapped label ran right up to the edge (Samsung, its own
    // density, 7 Dec); three buttons share the row, so keep it small
    paddingHorizontal: 8,
    borderRadius: 8,
    gap: 8,
  },
  approveButton: {
    backgroundColor: '#4CAF50',
  },
  // CT7-019 — muted when the holding-deposit gate hasn't cleared. Still
  // tappable (shows the Alert explaining why); communicates the state
  // visually without hiding the control entirely.
  approveButtonLocked: {
    backgroundColor: '#9CA3AF',
  },
  rejectButton: {
    backgroundColor: '#F44336',
  },
  createLeaseButton: {
    backgroundColor: '#002395',
  },
  viewLeaseButton: {
    backgroundColor: '#4CAF50',
  },
  depositButton: {
    backgroundColor: '#002395',
  },
  actionButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '600',
    // CT7-080: a label that wraps ("Approve (deposit required)") must shrink
    // beside its icon; without it the centred row overflowed and pushed the
    // icon off the button's left edge (Samsung, its own density, 4 Dec)
    flexShrink: 1,
  },
  // Holding deposit section
  depositCard: {
    gap: 10,
  },
  depositRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  depositLabel: {
    fontSize: 14,
    color: '#666',
  },
  depositAmount: {
    fontSize: 18,
    fontWeight: '700',
    color: '#002395',
  },
  depositStatusBadge: {
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  depositStatusText: {
    fontSize: 12,
    fontWeight: '700',
  },
  depositDeadline: {
    fontSize: 14,
    fontWeight: '600',
    color: '#D97706',
  },
  depositValue: {
    fontSize: 14,
    fontWeight: '600',
    color: '#333',
  },
  applyLeaseButton: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#007A4D',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  applyLeaseButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#007A4D',
  },
  noDepositCard: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 20,
  },
  noDepositText: {
    fontSize: 14,
    color: '#999',
  },
  requestDepositButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: '#002395',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginTop: 4,
  },
  requestDepositButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#002395',
    flexShrink: 1, // CT7-080: keeps the icon on the button if the label wraps
  },
  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalBox: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 24,
    width: '100%',
    gap: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#333',
  },
  modalSubtitle: {
    fontSize: 13,
    color: '#666',
    lineHeight: 18,
  },
  modalLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#333',
    marginTop: 4,
  },
  modalInput: {
    borderWidth: 1,
    borderColor: '#E0E0E0',
    borderRadius: 8,
    padding: 12,
    fontSize: 16,
    color: '#333',
  },
  modalHint: {
    fontSize: 12,
    color: '#999',
    fontStyle: 'italic',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  modalCancel: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  modalCancelText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#666',
  },
  modalConfirm: {
    flex: 2,
    backgroundColor: '#002395',
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  modalConfirmText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFF',
  },
});
