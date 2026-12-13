/**
 * CT7-086: the tenant's Application Details showed lease stages as the raw
 * status ("LEASE_OFFERED") with an empty message box; with the application now
 * moving to 'lease_signed' after both signatures, each stage gets a readable
 * label and says what happens next.
 */
import React from 'react';
import { render, waitFor } from '@testing-library/react-native';
import TenantApplicationDetailScreen from '../TenantApplicationDetailScreen';
import { applicationsApi } from '../../../properties/api/applicationsApi';

jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useEffect } = require('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
    useLocalSearchParams: () => ({ id: 'app-1' }),
    useFocusEffect: (cb: () => void) => useEffect(cb, [cb]),
  };
});
jest.mock('../../../properties/api/applicationsApi', () => ({
  applicationsApi: { getApplication: jest.fn(), withdrawApplication: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

function withApplication(status: string) {
  (applicationsApi.getApplication as jest.Mock).mockResolvedValue({
    id: 'app-1',
    status,
    tenant_id: 'tenant-1',
    property_id: 'prop-1',
    created_at: '2026-12-04T09:00:00Z',
    property: { id: 'prop-1', title: '2B Datura', address: '2 Datura Street', rent_amount: 5500 },
  });
}

beforeEach(() => jest.clearAllMocks());

it.each([
  ['lease_offered', 'LEASE OFFERED', /sent you a lease to sign/],
  ['lease_signed', 'LEASE SIGNED', /both signed the lease/],
])('%s: readable label and a next step', async (status, label, message) => {
  withApplication(status);
  const screen = render(<TenantApplicationDetailScreen />);
  await waitFor(() => expect(screen.getByText(label)).toBeTruthy(), { timeout: 5000 });
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.queryByText(status.toUpperCase())).toBeNull();
});
