/**
 * CT7-086: both signatures now move the application to 'lease_signed'. The
 * owner's Application Details must still offer "View Lease" for it (lifecycle
 * 05 and 06 open the lease from there); it was shown only for 'approved' and
 * 'lease_offered'.
 */
import React from 'react';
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

function withApplication(status: string) {
  (supabase.from as jest.Mock).mockImplementation((table: string) =>
    query(
      table === 'leases' ? { data: { id: 'lease-1' }, error: null } : { data: null, error: null }
    )
  );
  (applicationsApi.getApplication as jest.Mock).mockResolvedValue({
    id: 'app-1',
    status,
    tenant_id: 'tenant-1',
    property_id: 'prop-1',
    created_at: '2026-12-04T09:00:00Z',
    property: { id: 'prop-1', title: '2B Datura', address: '2 Datura Street', rent_amount: 5500 },
    tenant: { id: 'tenant-1', full_name: 'Test Tenant', email: 't@example.com' },
  });
}

beforeEach(() => jest.clearAllMocks());

it.each(['lease_offered', 'lease_signed'])(
  '%s with a lease: View Lease is offered',
  async (status) => {
    withApplication(status);
    const screen = render(<OwnerApplicationDetailScreen />);
    await waitFor(() => expect(screen.getByTestId('owner-application-view-lease')).toBeTruthy(), {
      timeout: 5000,
    });
  }
);
