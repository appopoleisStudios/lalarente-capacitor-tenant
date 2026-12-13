import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Image,
  Dimensions,
  Alert,
  Share,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../../lib/supabase';
import { propertiesApi } from '../../properties/api/propertiesApi';
import type { PropertyWithRelations } from '../../properties/api/propertiesApi';
import { optionLabel } from '@/src/shared/utils/optionLabel';
import { PROPERTY_TYPE_OPTIONS } from '@/src/features/properties/utils/propertyTypes';
import { viewingGate, OPEN_VIEWING_STATUSES, type OpenViewing } from '../utils/viewingGate';
import { isOpenApplication, DUPLICATE_APPLICATION_MESSAGE } from '../utils/openApplication';

import { formatDate } from '../../../shared/utils/format';
const { width: SCREEN_WIDTH } = Dimensions.get('window');
const RSA = { green: '#007A4D', blue: '#002395' };

const getStatusBadgeStyle = (status: string) => {
  switch (status) {
    case 'available':
      return { backgroundColor: '#E8F5E9' };
    case 'rented':
      return { backgroundColor: '#FFEBEE' };
    case 'maintenance':
      return { backgroundColor: '#FFF3E0' };
    default:
      return { backgroundColor: '#F5F5F5' };
  }
};

const getStatusTextColor = (status: string) => {
  switch (status) {
    case 'available':
      return '#4CAF50';
    case 'rented':
      return '#F44336';
    case 'maintenance':
      return '#FF9800';
    default:
      return '#666';
  }
};

export default function TenantPropertyDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [property, setProperty] = useState<PropertyWithRelations | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [isFavorite, setIsFavorite] = useState(false);
  const [hasActiveApplication, setHasActiveApplication] = useState(false);
  const [openViewing, setOpenViewing] = useState<OpenViewing | null>(null);
  const [isCurrentProperty, setIsCurrentProperty] = useState(false);
  const gate = viewingGate(openViewing);
  const viewingBlocked = isCurrentProperty || !gate.canRequestViewing;
  const applyBlocked = isCurrentProperty || hasActiveApplication || !gate.canApply;
  const [applicationStatus, setApplicationStatus] = useState<string | null>(null);
  const [applicationId, setApplicationId] = useState<string | null>(null);

  useEffect(() => {
    if (id) {
      loadPropertyDetails();
    }
  }, [id]);

  // Reload when screen comes into focus (to show updated application status)
  useFocusEffect(
    useCallback(() => {
      if (id) {
        loadPropertyDetails();
      }
    }, [id])
  );

  const loadPropertyDetails = async () => {
    try {
      setError(null);
      const data = await propertiesApi.getProperty(id);

      // A tenant who rents or has a live application/deposit on this property
      // must still be able to open it once it leaves the listing — they used to
      // hit "This property is no longer available" for their own home.
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const uid = session?.user?.id;
      let isRelated = false;
      if (uid) {
        const [{ data: myLease }, { data: myApp }] = await Promise.all([
          supabase
            .from('leases')
            .select('id')
            .eq('property_id', id)
            .eq('tenant_id', uid)
            .in('status', [
              'active',
              'month_to_month',
              'pending_tenant_signature',
              'pending_owner_signature',
            ])
            .limit(1)
            .maybeSingle(),
          supabase
            .from('rental_applications')
            .select('id')
            .eq('property_id', id)
            .eq('tenant_id', uid)
            .not('status', 'in', '(withdrawn,rejected)')
            .limit(1)
            .maybeSingle(),
        ]);
        isRelated = !!myLease || !!myApp;
      }

      // Business Logic: Check if property is actually available
      if (data.status !== 'available' && !isRelated) {
        setError('This property is no longer available');
        setProperty(data);
        setLoading(false);
        return;
      }

      // Check for active leases (double verification)
      const { data: activeLeases } = await supabase
        .from('leases')
        .select('id, status, end_date')
        .eq('property_id', id)
        .eq('status', 'active')
        .single();

      if (activeLeases && !isRelated) {
        // Property has an active lease - should not be available
        setError('This property is currently occupied');
        setProperty(data);
        setLoading(false);
        return;
      }

      setProperty(data);

      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        // Check if tenant already has an active lease on this property
        const { data: tenantLease, error: leaseError } = await supabase
          .from('leases')
          .select('id')
          .eq('property_id', id)
          .eq('tenant_id', user.id)
          .eq('status', 'active')
          .maybeSingle();

        if (tenantLease) {
          setIsCurrentProperty(true);
        }

        // Check if tenant already has a pending application for this property
        const { data: existingApp, error: appError } = await supabase
          .from('rental_applications')
          .select('id, status, rejected_at, created_at')
          .eq('property_id', id)
          .eq('tenant_id', user.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (existingApp) {
          // Store the application for status display
          setApplicationStatus(existingApp.status);
          setApplicationId(existingApp.id);

          // CT7-076: any still-open application (same rule as the database's
          // one-open-application-per-property index) blocks a new one
          if (isOpenApplication(existingApp.status)) {
            setHasActiveApplication(true);
          }
          // Check for rejected applications within 3 months
          else if (existingApp.status === 'rejected' && existingApp.rejected_at) {
            const rejectedDate = new Date(existingApp.rejected_at);
            const threeMonthsAgo = new Date();
            threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

            if (rejectedDate > threeMonthsAgo) {
              setHasActiveApplication(true);
            } else {
              setHasActiveApplication(false);
            }
          } else {
            setHasActiveApplication(false);
          }
        } else {
          setHasActiveApplication(false);
        }

        // CT7-030 / CT7-032: the tenant's open viewing for this property
        const { data: viewing } = await supabase
          .from('viewing_requests')
          .select('status, requested_date, confirmed_date')
          .eq('property_id', id)
          .eq('tenant_id', user.id)
          .in('status', [...OPEN_VIEWING_STATUSES])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        setOpenViewing((viewing as OpenViewing | null) ?? null);

        // TODO: Check favorites table when implemented
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load property');
    } finally {
      setLoading(false);
    }
  };

  const handleRequestViewing = () => {
    if (isCurrentProperty) {
      Alert.alert('Notice', 'This is your current property. You are already living here.');
      return;
    }
    if (!property) {
      Alert.alert('Error', 'Property information not available');
      return;
    }
    const openRequestScreen = () =>
      router.push({
        pathname: '/(tenant)/viewings/request',
        params: {
          propertyId: property.id,
          propertyTitle: property.title,
          ownerId: property.owner_id,
        },
      });
    if (!gate.canRequestViewing) {
      // The request screen shows the existing request and lets the tenant
      // cancel it — offer that instead of a dead end.
      Alert.alert(
        'Viewing already requested',
        'You already have a viewing for this property. You can request another one if the owner declines it or it is cancelled.',
        [
          { text: 'OK', style: 'cancel' },
          { text: 'Manage Viewing', onPress: openRequestScreen },
        ]
      );
      return;
    }
    router.push({
      pathname: '/(tenant)/viewings/request',
      params: {
        propertyId: property.id,
        propertyTitle: property.title,
        ownerId: property.owner_id,
      },
    });
  };

  const handleApply = async () => {
    if (isCurrentProperty) {
      Alert.alert('Notice', 'This is your current property. You are already living here.');
      return;
    }
    if (hasActiveApplication) {
      if (applicationStatus === 'rejected') {
        Alert.alert('Notice', 'You can apply for this property again 3 months after a rejection.');
      } else {
        Alert.alert('Application in progress', DUPLICATE_APPLICATION_MESSAGE, [
          { text: 'Not now', style: 'cancel' },
          {
            text: 'View Applications',
            onPress: () => router.push('/(tenant)/application-status' as any),
          },
        ]);
      }
      return;
    }
    if (!gate.canApply) {
      Alert.alert(
        'View the property first',
        'You can apply once your scheduled viewing has taken place, or if it is cancelled.'
      );
      return;
    }

    // Profile completion gate
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;

      const { data: profile } = await supabase
        .from('profiles')
        .select('id_number, email, phone, proof_of_address_url')
        .eq('id', user.id)
        .single();

      const missing: string[] = [];
      if (!(profile as any)?.id_number) missing.push('SA ID Number');
      if (!(profile as any)?.email) missing.push('Email Address');
      if (!(profile as any)?.phone) missing.push('Phone Number');
      if (!(profile as any)?.proof_of_address_url) missing.push('Proof of Address');

      if (missing.length > 0) {
        Alert.alert(
          'Complete Your Profile',
          `Before you can apply, please provide:\n\n${missing.map((m) => `\u2022 ${m}`).join('\n')}`,
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Go to Profile', onPress: () => router.push('/(tenant)/profile' as any) },
          ]
        );
        return;
      }
    } catch (err) {
      // If profile check fails, allow to proceed rather than block
      console.error('Profile check error:', err);
    }

    router.push(`/(tenant)/apply/${id}` as any);
  };

  const handleToggleFavorite = () => {
    setIsFavorite(!isFavorite);
    // TODO: Save to favorites table
  };

  const handleShare = async () => {
    if (!property) return;
    try {
      await Share.share({
        message: `Check out ${property.title} — R${(property.rent_amount || 0).toLocaleString()}/mo\n${property.address}, ${property.city}`,
      });
    } catch {
      // User cancelled share
    }
  };

  const handleContactOwner = () => {
    if (property?.owner) {
      Alert.alert(
        'Contact Owner',
        `${property.owner.full_name}\n${property.owner.phone || ''}\n${property.owner.email || ''}`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Call',
            onPress: () => property.owner?.phone && Linking.openURL(`tel:${property.owner.phone}`),
          },
          { text: 'Message', onPress: () => router.push('/(tenant)/messages' as any) },
        ]
      );
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={RSA.green} />
          <Text style={styles.loadingText}>Loading property...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error || !property) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centerContainer}>
          <Ionicons name="alert-circle-outline" size={64} color="#F44336" />
          <Text style={styles.errorText}>{error || 'Property not found'}</Text>
          <TouchableOpacity
            testID="tenant-property-retry"
            style={styles.retryButton}
            onPress={loadPropertyDetails}
          >
            <Text style={styles.retryButtonText}>Retry</Text>
          </TouchableOpacity>
          <TouchableOpacity
            testID="tenant-property-error-back"
            style={[styles.retryButton, { marginTop: 12, backgroundColor: '#E5E7EB' }]}
            onPress={() => router.back()}
          >
            <Text style={[styles.retryButtonText, { color: '#333' }]}>Go Back</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const images = property.images && property.images.length > 0 ? property.images : [];

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity
            testID="tenant-property-back"
            onPress={() => router.back()}
            style={styles.headerButton}
          >
            <Ionicons name="arrow-back" size={24} color="#333" />
          </TouchableOpacity>
          <View style={styles.headerActions}>
            <TouchableOpacity
              testID="tenant-property-share"
              onPress={handleShare}
              style={styles.headerButton}
            >
              <Ionicons name="share-outline" size={24} color="#333" />
            </TouchableOpacity>
            <TouchableOpacity
              testID="tenant-property-favorite"
              onPress={handleToggleFavorite}
              style={styles.headerButton}
            >
              <Ionicons
                name={isFavorite ? 'heart' : 'heart-outline'}
                size={24}
                color={isFavorite ? '#F44336' : '#333'}
              />
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView style={styles.scrollView} showsVerticalScrollIndicator={false}>
          {/* Image Gallery */}
          {images.length > 0 ? (
            <View style={styles.imageContainer}>
              <ScrollView
                horizontal
                pagingEnabled
                showsHorizontalScrollIndicator={false}
                onScroll={(e) => {
                  const index = Math.round(e.nativeEvent.contentOffset.x / SCREEN_WIDTH);
                  setCurrentImageIndex(index);
                }}
                scrollEventThrottle={16}
              >
                {images.map((image, index) => (
                  <Image
                    key={index}
                    testID="tenant-property-photo"
                    accessible
                    accessibilityLabel="Property photo"
                    source={{ uri: image }}
                    style={styles.propertyImage}
                  />
                ))}
              </ScrollView>
              <View style={styles.imageCounter}>
                <Text style={styles.imageCounterText}>
                  {currentImageIndex + 1} / {images.length}
                </Text>
              </View>
            </View>
          ) : (
            <View style={[styles.propertyImage, styles.noImage]}>
              <Ionicons name="home-outline" size={64} color="#CCC" />
            </View>
          )}

          {/* View in 3D CTA (Plane #92 Phase 1) — no tour attached shows "coming soon" */}
          <TouchableOpacity
            style={styles.view3dButton}
            activeOpacity={0.85}
            onPress={() => {
              if (!property.media_3d_url) {
                Alert.alert('Feature coming soon', '3D tours for this property are coming soon.');
                return;
              }
              // backTo = role property tab root: lets the viewer close land on
              // the detail (hidden-tab stack), never the Dashboard (#74/#143).
              router.push({
                pathname: '/(tenant)/properties/[id]/view3d',
                params: { id, backTo: '/(tenant)/properties' },
              } as never);
            }}
            testID="tenant-view-3d"
            accessibilityRole="button"
            accessibilityLabel="View this property in 3D"
          >
            <Ionicons name="cube-outline" size={22} color="#FFF" />
            <View style={styles.view3dTextWrap}>
              <Text style={styles.view3dTitle}>View in 3D</Text>
              <Text style={styles.view3dSub}>Walk the property before you visit</Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color="rgba(255,255,255,0.75)" />
          </TouchableOpacity>

          {/* Property Info */}
          <View style={styles.content}>
            {/* Title and Price */}
            <View style={styles.titleSection}>
              <View style={styles.titleRow}>
                <Text style={styles.title}>{property.title}</Text>
                <View
                  style={[styles.statusBadge, getStatusBadgeStyle(property.status || 'available')]}
                >
                  <Text style={styles.statusBadgeText}>{property.status || 'available'}</Text>
                </View>
              </View>
              <View style={styles.priceRow}>
                <Text style={styles.price}>R {(property.rent_amount || 0).toLocaleString()}</Text>
                <Text style={styles.priceLabel}>/month</Text>
              </View>
            </View>

            {/* Location */}
            <View style={styles.locationRow}>
              <Ionicons name="location" size={20} color={RSA.green} />
              <Text style={styles.locationText}>
                {property.address}, {property.city}, {property.province}
              </Text>
            </View>

            {/* Owner Name */}
            {property.owner && (
              <View style={styles.ownerRow}>
                <Ionicons name="person-outline" size={18} color="#666" />
                <Text style={styles.ownerText}>Listed by {property.owner.full_name}</Text>
              </View>
            )}

            {/* Quick Stats */}
            <View style={styles.statsRow}>
              <View style={styles.statItem}>
                <Ionicons name="bed-outline" size={24} color="#666" />
                <Text style={styles.statText}>{property.bedrooms || 0} Beds</Text>
              </View>
              <View style={styles.statItem}>
                <Ionicons name="water-outline" size={24} color="#666" />
                <Text style={styles.statText}>{property.bathrooms || 0} Baths</Text>
              </View>
              <View style={styles.statItem}>
                <Ionicons name="car-outline" size={24} color="#666" />
                <Text style={styles.statText}>{property.parking_spaces || 0} Parking</Text>
              </View>
              {property.size_sqm && (
                <View style={styles.statItem}>
                  <Ionicons name="resize-outline" size={24} color="#666" />
                  <Text style={styles.statText}>{property.size_sqm} sqm</Text>
                </View>
              )}
            </View>

            {/* Description */}
            {property.description && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Description</Text>
                <Text style={styles.description}>{property.description}</Text>
              </View>
            )}

            {/* Property Details */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Property Details</Text>
              <View style={styles.detailsGrid}>
                <DetailRow
                  label="Type"
                  value={optionLabel(property.property_type, PROPERTY_TYPE_OPTIONS)}
                />
                {property.deposit_amount && (
                  <DetailRow
                    label="Deposit"
                    value={`R ${property.deposit_amount.toLocaleString()}`}
                  />
                )}
                {property.available_from && (
                  <DetailRow label="Available From" value={formatDate(property.available_from)} />
                )}
                {property.minimum_lease_months && (
                  <DetailRow label="Min. Lease" value={`${property.minimum_lease_months} months`} />
                )}
              </View>
            </View>

            {/* Lease Terms */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>Lease Terms</Text>
              <View style={styles.termsGrid}>
                <TermItem
                  icon="paw"
                  label="Pets"
                  value={property.pets_allowed ? 'Allowed' : 'Not Allowed'}
                  allowed={property.pets_allowed}
                />
                <TermItem
                  icon="ban"
                  label="Smoking"
                  value={property.smoking_allowed ? 'Allowed' : 'Not Allowed'}
                  allowed={property.smoking_allowed}
                />
              </View>
            </View>

            {/* Amenities */}
            {property.amenities && property.amenities.length > 0 && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Amenities</Text>
                <View style={styles.amenitiesGrid}>
                  {property.amenities.map((amenity, index) => (
                    <View key={index} style={styles.amenityChip}>
                      <Ionicons name="checkmark-circle" size={16} color={RSA.green} />
                      <Text style={styles.amenityText}>{amenity}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {/* Owner Info */}
            {property.owner && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Property Owner</Text>
                <View style={styles.ownerCard}>
                  <View style={styles.ownerAvatar}>
                    <Ionicons name="person" size={32} color="#FFF" />
                  </View>
                  <View style={styles.ownerInfo}>
                    <Text style={styles.ownerName}>{property.owner.full_name}</Text>
                    <Text style={styles.ownerLabel}>Property Owner</Text>
                  </View>
                  <TouchableOpacity
                    testID="tenant-property-contact-owner"
                    style={styles.contactButton}
                    onPress={handleContactOwner}
                  >
                    <Ionicons name="chatbubble-outline" size={20} color={RSA.green} />
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        </ScrollView>

        {/* Application Status Banner */}
        {applicationStatus && (
          <View style={[styles.statusBanner, getStatusBannerStyle(applicationStatus)]}>
            <Ionicons name={getStatusIcon(applicationStatus)} size={20} color="#FFF" />
            <View style={styles.statusBannerContent}>
              <Text style={styles.statusBannerTitle}>{getStatusTitle(applicationStatus)}</Text>
              <Text style={styles.statusBannerText}>{getStatusMessage(applicationStatus)}</Text>
            </View>
            {applicationId && (
              <TouchableOpacity
                testID="tenant-property-view-application"
                onPress={() => router.push(`/(tenant)/applications/${applicationId}` as any)}
                style={styles.viewApplicationButton}
              >
                <Text style={styles.viewApplicationButtonText}>View</Text>
                <Ionicons name="chevron-forward" size={16} color="#FFF" />
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Action Buttons - Only show if property is available */}
        {property.status === 'available' && !error && (
          <View style={styles.actionBar}>
            <TouchableOpacity
              testID="tenant-property-request-viewing"
              style={[styles.viewingButton, viewingBlocked && styles.disabledButton]}
              onPress={handleRequestViewing}
              // greyed but tappable: the handler explains why it's blocked
              // accessibilityState.disabled would make TouchableOpacity ignore taps
              accessibilityHint={
                viewingBlocked ? 'Unavailable: explains why when tapped' : undefined
              }
            >
              <Ionicons
                name="calendar-outline"
                size={20}
                color={viewingBlocked ? '#999' : RSA.green}
              />
              <Text
                style={[styles.viewingButtonText, viewingBlocked && styles.disabledButtonText]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {gate.requestLabel}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="tenant-property-apply"
              style={[styles.applyButton, applyBlocked && styles.disabledButton]}
              onPress={handleApply}
              // greyed but tappable: the handler explains why it's blocked
              accessibilityHint={applyBlocked ? 'Unavailable: explains why when tapped' : undefined}
            >
              <Text
                style={[styles.applyButtonText, applyBlocked && styles.disabledButtonText]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {isCurrentProperty
                  ? 'Current Property'
                  : hasActiveApplication
                    ? applicationStatus === 'rejected'
                      ? 'Cannot Reapply Yet'
                      : applicationStatus === 'approved'
                        ? 'Already Approved'
                        : applicationStatus === 'lease_offered'
                          ? 'Lease Offered'
                          : applicationStatus === 'lease_signed'
                            ? 'Lease Signed'
                            : 'Application Pending'
                    : !gate.canApply
                      ? 'Apply After Viewing'
                      : 'Apply Now'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Show unavailable message if property is not available */}
        {(property.status !== 'available' || error) && (
          <View style={styles.unavailableBar}>
            <Ionicons name="information-circle" size={20} color="#F44336" />
            <Text style={styles.unavailableText}>
              {error ||
                (isCurrentProperty
                  ? 'You are renting this property'
                  : 'This property is not available for rent')}
            </Text>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const DetailRow = ({ label, value }: { label: string; value: string }) => (
  <View style={styles.detailRow}>
    <Text style={styles.detailLabel}>{label}</Text>
    <Text style={styles.detailValue}>{value}</Text>
  </View>
);

const TermItem = ({
  icon,
  label,
  value,
  allowed,
}: {
  icon: any;
  label: string;
  value: string;
  allowed: boolean | null;
}) => (
  <View style={styles.termItem}>
    <Ionicons name={icon} size={20} color={allowed ? RSA.green : '#F44336'} />
    <View style={styles.termContent}>
      <Text style={styles.termLabel}>{label}</Text>
      <Text style={[styles.termValue, { color: allowed ? RSA.green : '#F44336' }]}>{value}</Text>
    </View>
  </View>
);

// Helper functions for application status
const getStatusBannerStyle = (status: string) => {
  switch (status) {
    case 'submitted':
      return { backgroundColor: '#2196F3' };
    case 'under_review':
      return { backgroundColor: '#FF9800' };
    case 'approved':
      return { backgroundColor: '#4CAF50' };
    case 'rejected':
      return { backgroundColor: '#F44336' };
    case 'withdrawn':
      return { backgroundColor: '#9E9E9E' };
    default:
      return { backgroundColor: '#757575' };
  }
};

const getStatusIcon = (status: string) => {
  switch (status) {
    case 'submitted':
      return 'paper-plane';
    case 'under_review':
      return 'eye';
    case 'approved':
      return 'checkmark-circle';
    case 'rejected':
      return 'close-circle';
    case 'withdrawn':
      return 'remove-circle';
    default:
      return 'document-text';
  }
};

const getStatusTitle = (status: string) => {
  switch (status) {
    case 'submitted':
      return 'Application Submitted';
    case 'under_review':
      return 'Under Review';
    case 'approved':
      return 'Application Approved!';
    case 'rejected':
      return 'Application Rejected';
    case 'withdrawn':
      return 'Application Withdrawn';
    default:
      return 'Application Status';
  }
};

const getStatusMessage = (status: string) => {
  switch (status) {
    case 'submitted':
      return 'Your application is waiting for the owner to review';
    case 'under_review':
      return 'The owner is currently reviewing your application';
    case 'approved':
      return 'Congratulations! The owner will contact you to proceed with the lease';
    case 'rejected':
      return 'Unfortunately, your application was not accepted';
    case 'withdrawn':
      return 'You withdrew this application';
    default:
      return '';
  }
};

const styles = StyleSheet.create({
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
    backgroundColor: RSA.green,
    borderRadius: 8,
  },
  retryButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '600',
  },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    zIndex: 10,
  },
  headerButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  headerActions: {
    flexDirection: 'row',
    gap: 12,
  },
  scrollView: {
    flex: 1,
  },
  imageContainer: {
    position: 'relative',
  },
  propertyImage: {
    width: SCREEN_WIDTH,
    height: 300,
    backgroundColor: '#F5F5F5',
  },
  noImage: {
    alignItems: 'center',
    justifyContent: 'center',
  },

  // View in 3D CTA (Plane #92 Phase 1)
  view3dButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0B0B0F',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginHorizontal: 16,
    marginTop: 14,
  },
  view3dTextWrap: {
    flex: 1,
    marginLeft: 12,
  },
  view3dTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFF',
  },
  view3dSub: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.65)',
    marginTop: 2,
  },
  imageCounter: {
    position: 'absolute',
    bottom: 16,
    right: 16,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  imageCounterText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '600',
  },
  content: {
    padding: 16,
  },
  titleSection: {
    marginBottom: 16,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  title: {
    flex: 1,
    fontSize: 24,
    fontWeight: '700',
    color: '#333',
    marginRight: 12,
  },
  statusBadge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#4CAF50',
    textTransform: 'capitalize',
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
  },
  price: {
    fontSize: 28,
    fontWeight: '700',
    color: RSA.green,
  },
  priceLabel: {
    fontSize: 16,
    color: '#666',
    marginLeft: 4,
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  locationText: {
    fontSize: 16,
    color: '#666',
    flex: 1,
  },
  ownerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 20,
  },
  ownerText: {
    fontSize: 14,
    color: '#999',
    fontStyle: 'italic',
  },
  statsRow: {
    flexDirection: 'row',
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 20,
    justifyContent: 'space-around',
  },
  statItem: {
    alignItems: 'center',
    gap: 8,
  },
  statText: {
    fontSize: 14,
    color: '#666',
    fontWeight: '600',
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#333',
    marginBottom: 12,
  },
  description: {
    fontSize: 16,
    color: '#666',
    lineHeight: 24,
  },
  detailsGrid: {
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F0F0',
  },
  detailLabel: {
    fontSize: 16,
    color: '#666',
  },
  detailValue: {
    fontSize: 16,
    fontWeight: '600',
    color: '#333',
    textTransform: 'capitalize',
  },
  termsGrid: {
    flexDirection: 'row',
    gap: 12,
  },
  termItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
    gap: 12,
  },
  termContent: {
    flex: 1,
  },
  termLabel: {
    fontSize: 14,
    color: '#666',
    marginBottom: 4,
  },
  termValue: {
    fontSize: 14,
    fontWeight: '600',
  },
  amenitiesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  amenityChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    gap: 6,
  },
  amenityText: {
    fontSize: 14,
    color: '#666',
  },
  ownerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
  },
  ownerAvatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: RSA.green,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 16,
  },
  ownerInfo: {
    flex: 1,
  },
  ownerName: {
    fontSize: 16,
    fontWeight: '600',
    color: '#333',
    marginBottom: 4,
  },
  ownerLabel: {
    fontSize: 14,
    color: '#666',
  },
  contactButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#E8F5E9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBar: {
    flexDirection: 'row',
    padding: 16,
    backgroundColor: '#FFF',
    borderTopWidth: 1,
    borderTopColor: '#E0E0E0',
    gap: 12,
  },
  viewingButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: RSA.green,
    gap: 8,
    // the label must stay inside the border on large font / display sizes
    // (it touched the edge on a Samsung at its own density, 4 Dec)
    paddingHorizontal: 12,
  },
  viewingButtonText: {
    color: RSA.green,
    fontSize: 16,
    fontWeight: '600',
    // lets adjustsFontSizeToFit shrink the text next to the icon
    flexShrink: 1,
  },
  applyButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: RSA.green,
  },
  applyButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '600',
  },
  unavailableBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    backgroundColor: '#FFEBEE',
    borderTopWidth: 1,
    borderTopColor: '#FFCDD2',
    gap: 8,
  },
  unavailableText: {
    color: '#F44336',
    fontSize: 14,
    fontWeight: '600',
  },
  disabledButton: {
    opacity: 0.5,
    backgroundColor: '#E0E0E0',
    borderColor: '#E0E0E0',
  },
  disabledButtonText: {
    color: '#999',
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 12,
  },
  statusBannerContent: {
    flex: 1,
  },
  statusBannerTitle: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 4,
  },
  statusBannerText: {
    color: '#FFF',
    fontSize: 14,
    opacity: 0.9,
  },
  viewApplicationButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderRadius: 16,
    gap: 4,
  },
  viewApplicationButtonText: {
    color: '#FFF',
    fontSize: 14,
    fontWeight: '600',
  },
});
