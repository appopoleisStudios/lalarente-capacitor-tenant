import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../../lib/supabase';
import { applicationsApi, ApplicationWithRelations } from '../../properties/api/applicationsApi';
import type { Database } from '../../../types/database.types';

import { formatDate } from '../../../shared/utils/format';
type ApplicationStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'withdrawn';

const ACTIVE_STATUSES = ['submitted', 'under_review', 'shortlisted', 'backup'];

interface PropertyGroup {
  propertyId: string;
  propertyTitle: string;
  propertyAddress: string;
  applications: ApplicationWithRelations[];
  activeCount: number;
}

export default function OwnerApplicationsScreen() {
  const router = useRouter();
  const { propertyId } = useLocalSearchParams<{ propertyId?: string }>();
  const [applications, setApplications] = useState<ApplicationWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedProperty, setSelectedProperty] = useState<string | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadApplications();
  }, []);

  useEffect(() => {
    // Auto-filter by property if propertyId is provided in route params
    if (propertyId) {
      setSelectedProperty(propertyId);
    }
  }, [propertyId]);

  const loadApplications = async () => {
    try {
      setError(null);
      // Get current user
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const data = await applicationsApi.getOwnerApplications(user.id);
      setApplications(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load applications');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const onRefresh = () => {
    setRefreshing(true);
    loadApplications();
  };

  const getFilteredApplications = () => {
    let filtered = applications;

    if (selectedProperty) {
      filtered = filtered.filter((app) => app.property_id === selectedProperty);
    }

    if (selectedStatus) {
      filtered = filtered.filter((app) => app.status === selectedStatus);
    }

    return filtered;
  };

  const getPropertyGroups = (filtered: ApplicationWithRelations[]): PropertyGroup[] => {
    const map = new Map<string, PropertyGroup>();
    for (const app of filtered) {
      const pid = app.property_id;
      if (!map.has(pid)) {
        map.set(pid, {
          propertyId: pid,
          propertyTitle: (app.property as any)?.title || 'Property',
          propertyAddress: (app.property as any)?.address || '',
          applications: [],
          activeCount: 0,
        });
      }
      const group = map.get(pid)!;
      group.applications.push(app);
      if (ACTIVE_STATUSES.includes(app.status)) group.activeCount++;
    }
    return Array.from(map.values());
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'draft':
        return '#9E9E9E';
      case 'submitted':
      case 'under_review':
        return '#FFA500';
      case 'approved':
      case 'lease_offered': // CT7-081: lease stages were grey with a "?" icon
      case 'lease_signed':
        return '#4CAF50';
      case 'rejected':
        return '#F44336';
      case 'withdrawn':
        return '#757575';
      default:
        return '#757575';
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'draft':
        return 'document-outline';
      case 'submitted':
      case 'under_review':
        return 'time-outline';
      case 'approved':
        return 'checkmark-circle';
      case 'lease_offered':
        return 'document-text';
      case 'lease_signed':
        return 'checkmark-done-circle';
      case 'rejected':
        return 'close-circle';
      case 'withdrawn':
        return 'remove-circle-outline';
      default:
        return 'help-circle-outline';
    }
  };

  const renderFilters = () => {
    const statuses = ['draft', 'submitted', 'under_review', 'approved', 'rejected', 'withdrawn'];
    const uniqueProperties = Array.from(new Set(applications.map((app) => app.property_id))).map(
      (id) => applications.find((app) => app.property_id === id)?.property
    );

    return (
      <View style={styles.filtersContainer}>
        <Text style={styles.filterLabel}>Filter by Status:</Text>
        <View style={styles.filterButtons}>
          <TouchableOpacity
            testID="owner-applications-filter-all"
            style={[styles.filterButton, !selectedStatus && styles.filterButtonActive]}
            onPress={() => setSelectedStatus(null)}
          >
            <Text
              style={[styles.filterButtonText, !selectedStatus && styles.filterButtonTextActive]}
            >
              All
            </Text>
          </TouchableOpacity>
          {statuses.map((status) => (
            <TouchableOpacity
              testID={`owner-applications-filter-${status}`}
              key={status}
              style={[styles.filterButton, selectedStatus === status && styles.filterButtonActive]}
              onPress={() => setSelectedStatus(status)}
            >
              <Text
                style={[
                  styles.filterButtonText,
                  selectedStatus === status && styles.filterButtonTextActive,
                ]}
              >
                {status}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {uniqueProperties.length > 1 && (
          <>
            <Text style={styles.filterLabel}>Filter by Property:</Text>
            <View style={styles.filterButtons}>
              <TouchableOpacity
                testID="owner-applications-property-all"
                style={[styles.filterButton, !selectedProperty && styles.filterButtonActive]}
                onPress={() => setSelectedProperty(null)}
              >
                <Text
                  style={[
                    styles.filterButtonText,
                    !selectedProperty && styles.filterButtonTextActive,
                  ]}
                >
                  All Properties
                </Text>
              </TouchableOpacity>
              {uniqueProperties.map(
                (property) =>
                  property && (
                    <TouchableOpacity
                      testID="owner-applications-property-chip"
                      key={property.id}
                      style={[
                        styles.filterButton,
                        selectedProperty === property.id && styles.filterButtonActive,
                      ]}
                      onPress={() => setSelectedProperty(property.id)}
                    >
                      <Text
                        style={[
                          styles.filterButtonText,
                          selectedProperty === property.id && styles.filterButtonTextActive,
                        ]}
                        numberOfLines={1}
                      >
                        {property.title}
                      </Text>
                    </TouchableOpacity>
                  )
              )}
            </View>
          </>
        )}
      </View>
    );
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#002395" />
          <Text style={styles.loadingText}>Loading applications...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <View style={styles.centerContainer}>
          <Ionicons name="alert-circle-outline" size={64} color="#F44336" />
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity
            testID="owner-applications-retry"
            style={styles.retryButton}
            onPress={loadApplications}
          >
            <Text style={styles.retryButtonText}>Retry</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const filteredApplications = getFilteredApplications();
  const propertyGroups = getPropertyGroups(filteredApplications);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <TouchableOpacity
              testID="owner-applications-back"
              onPress={() => router.back()}
              style={styles.backButton}
            >
              <Text style={styles.backIcon}>←</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Applications</Text>
          </View>
        </View>

        {renderFilters()}

        {filteredApplications.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Ionicons name="document-text-outline" size={64} color="#CCC" />
            <Text style={styles.emptyText}>No applications found</Text>
            <Text style={styles.emptySubtext}>
              {selectedProperty || selectedStatus
                ? 'Try adjusting your filters'
                : 'Applications will appear here when tenants apply'}
            </Text>
          </View>
        ) : (
          <FlatList
            data={propertyGroups}
            keyExtractor={(group) => group.propertyId}
            contentContainerStyle={styles.listContent}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            renderItem={({ item: group }) => (
              <View style={styles.groupSection}>
                {/* Property Group Header */}
                <View style={styles.groupHeader}>
                  <View style={styles.groupHeaderLeft}>
                    <Text style={styles.groupPropertyTitle} numberOfLines={1}>
                      {group.propertyTitle}
                    </Text>
                    <Text style={styles.groupPropertyAddress} numberOfLines={1}>
                      {group.propertyAddress}
                    </Text>
                  </View>
                  <View style={styles.groupHeaderRight}>
                    <Text style={styles.groupCount}>
                      {group.applications.length} applicant
                      {group.applications.length !== 1 ? 's' : ''}
                    </Text>
                    {group.activeCount >= 2 && (
                      <TouchableOpacity
                        testID="owner-applications-compare"
                        style={styles.compareButton}
                        onPress={() =>
                          router.push(
                            `/(owner)/application-competition?propertyId=${group.propertyId}&propertyTitle=${encodeURIComponent(group.propertyTitle)}` as any
                          )
                        }
                      >
                        <Ionicons name="podium" size={14} color="#FFF" />
                        <Text style={styles.compareButtonText}>Compare</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                {/* Application Cards */}
                {group.applications.map((item) => (
                  <TouchableOpacity
                    testID="owner-application-card"
                    key={item.id}
                    style={styles.card}
                    onPress={() => router.push(`/(owner)/applications/${item.id}` as any)}
                  >
                    <View style={styles.cardHeader}>
                      <View style={styles.propertyInfo}>
                        <Text style={styles.propertyTitle} numberOfLines={1}>
                          {item.tenant?.full_name || 'Unknown Tenant'}
                        </Text>
                        <Text style={styles.propertyAddress} numberOfLines={1}>
                          {item.tenant?.email || ''}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.statusBadge,
                          { backgroundColor: getStatusColor(item.status) },
                        ]}
                      >
                        <Ionicons name={getStatusIcon(item.status)} size={16} color="#FFF" />
                        <Text style={styles.statusText}>{item.status.replace(/_/g, ' ')}</Text>
                      </View>
                    </View>

                    <View style={styles.cardBody}>
                      <View style={styles.infoRow}>
                        <Ionicons name="calendar-outline" size={18} color="#666" />
                        <Text style={styles.infoText}>Applied: {formatDate(item.created_at!)}</Text>
                      </View>
                      {item.affordability_ratio && (
                        <View style={styles.infoRow}>
                          <Ionicons name="cash-outline" size={18} color="#666" />
                          <Text style={styles.infoText}>
                            Affordability: {(item.affordability_ratio * 100).toFixed(1)}%
                          </Text>
                        </View>
                      )}
                    </View>

                    <View style={styles.cardFooter}>
                      <Ionicons name="chevron-forward" size={20} color="#002395" />
                    </View>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          />
        )}
      </View>
    </SafeAreaView>
  );
}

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
  filtersContainer: {
    backgroundColor: '#FFF',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
  },
  filterLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#333',
    marginBottom: 8,
    marginTop: 8,
  },
  filterButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  filterButton: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: '#F5F5F5',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#E0E0E0',
  },
  filterButtonActive: {
    backgroundColor: '#002395',
    borderColor: '#002395',
  },
  filterButtonText: {
    fontSize: 14,
    color: '#666',
    textTransform: 'capitalize',
  },
  filterButtonTextActive: {
    color: '#FFF',
    fontWeight: '600',
  },
  listContent: {
    padding: 16,
  },
  card: {
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  propertyInfo: {
    flex: 1,
    marginRight: 12,
  },
  propertyTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#333',
    marginBottom: 4,
  },
  propertyAddress: {
    fontSize: 14,
    color: '#666',
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    gap: 4,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#FFF',
    textTransform: 'capitalize',
  },
  cardBody: {
    gap: 8,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  infoText: {
    fontSize: 14,
    color: '#666',
    flex: 1,
  },
  cardFooter: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F0F0F0',
    alignItems: 'flex-end',
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  emptyText: {
    marginTop: 16,
    fontSize: 18,
    fontWeight: '600',
    color: '#666',
  },
  emptySubtext: {
    marginTop: 8,
    fontSize: 14,
    color: '#999',
    textAlign: 'center',
  },
  groupSection: {
    marginBottom: 20,
  },
  groupHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingHorizontal: 4,
    marginBottom: 8,
  },
  groupHeaderLeft: {
    flex: 1,
    marginRight: 12,
  },
  groupPropertyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#333',
  },
  groupPropertyAddress: {
    fontSize: 12,
    color: '#999',
    marginTop: 1,
  },
  groupHeaderRight: {
    alignItems: 'flex-end',
    gap: 6,
  },
  groupCount: {
    fontSize: 12,
    color: '#999',
    fontWeight: '500',
  },
  compareButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#002395',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  compareButtonText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFF',
  },
});
