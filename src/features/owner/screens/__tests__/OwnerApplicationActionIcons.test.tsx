/**
 * CT7-080 (hand check, build 16, Samsung at its own display density): on the
 * owner's Application Details, "Request Deposit" and "Approve (deposit
 * required)" wrapped onto 2–3 lines and their icons were pushed off the
 * buttons' left edge (only a white sliver showed). The labels could not
 * shrink beside the icon, so the centred row overflowed. Every action label
 * must be allowed to shrink.
 */
import React from 'react';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';
import { render, waitFor } from '@testing-library/react-native';
import OwnerApplicationDetailScreen from '../OwnerApplicationDetailScreen';
import { supabase } from '@/src/lib/supabase';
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
  applicationsApi: { getApplication: jest.fn(), updateApplication: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

/** A supabase query builder whose every call chains and which resolves to `result`. */
function query(result: unknown) {
  const q: unknown = new Proxy(
    {},
    {
      get: (_, key) =>
        key === 'then'
          ? (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
              Promise.resolve(result).then(ok, fail)
          : () => q,
    }
  );
  return q;
}

beforeEach(() => {
  jest.clearAllMocks();
  (supabase.from as jest.Mock).mockImplementation(() => query({ data: null, error: null }));
  (applicationsApi.getApplication as jest.Mock).mockResolvedValue({
    id: 'app-1',
    status: 'under_review',
    tenant_id: 'tenant-1',
    property_id: 'prop-1',
    created_at: '2026-12-04T09:00:00Z',
    property: { id: 'prop-1', title: '2B Datura', address: '2 Datura Street', rent_amount: 5500 },
    tenant: { id: 'tenant-1', full_name: 'Test Tenant', email: 't@example.com' },
  });
});

it('owner action labels can shrink beside their icons (no deposit yet)', async () => {
  const screen = render(<OwnerApplicationDetailScreen />);
  await waitFor(() => expect(screen.getByText('Approve (deposit required)')).toBeTruthy(), {
    timeout: 5000,
  });
  for (const label of [
    'Reject',
    'Request Deposit',
    'Approve (deposit required)',
    'Request Holding Deposit',
  ]) {
    const style = StyleSheet.flatten(screen.getByText(label).props.style as StyleProp<TextStyle>);
    expect(style.flexShrink).toBe(1);
  }
});
