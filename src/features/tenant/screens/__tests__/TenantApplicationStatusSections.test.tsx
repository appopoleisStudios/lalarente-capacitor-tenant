/**
 * CT7-081 (found 4 Dec, Samsung + emulator): once the owner offered or signed
 * the lease, the application matched no section on My Applications and
 * vanished — the header said "2 total" and one card showed. Every status must
 * land in a section.
 */
import React from 'react';
import { render, waitFor, within } from '@testing-library/react-native';
import TenantApplicationStatusScreen from '../TenantApplicationStatusScreen';
import { supabase } from '@/src/lib/supabase';

jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useEffect } = require('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
    useFocusEffect: (cb: () => void) => useEffect(cb, [cb]),
  };
});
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

const app = (id: string, status: string, title: string) => ({
  id,
  property_id: `p-${id}`,
  status,
  backup_rank: null,
  shortlisted: false,
  affordability_ratio: 0.2,
  credit_check_status: null,
  created_at: '2026-12-04T09:00:00Z',
  property: { id: `p-${id}`, title, address: 'Street', rent_amount: 5500 },
});

function withApplications(apps: unknown[]) {
  (supabase.from as jest.Mock).mockImplementation((table: string) =>
    query(table === 'rental_applications' ? { data: apps, error: null } : { data: [], error: null })
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({ data: { user: { id: 'tenant-1' } } });
});

it('shows lease offered / lease signed applications instead of dropping them', async () => {
  withApplications([
    app('a1', 'lease_offered', '2B Datura'),
    app('a2', 'lease_signed', 'Dolphin'),
    app('a3', 'withdrawn', '2A Datura'),
  ]);
  const screen = render(<TenantApplicationStatusScreen />);
  await waitFor(() => expect(screen.getByText('Lease Offered')).toBeTruthy(), { timeout: 5000 });

  const offered = screen.getByTestId('tenant-application-card-lease_offered');
  expect(within(offered).getByText('2B Datura')).toBeTruthy();
  const signed = screen.getByTestId('tenant-application-card-lease_signed');
  expect(within(signed).getByText('Lease Signed')).toBeTruthy();
  expect(screen.getByTestId('tenant-application-card-withdrawn')).toBeTruthy();
  // in the Approved section, not withdrawable
  expect(screen.getByText('Approved')).toBeTruthy();
  expect(within(offered).queryByTestId('tenant-applications-withdraw')).toBeNull();
});

// every status the database allows (rental_applications status check) is drawn exactly once
const ALL_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'shortlisted',
  'approved',
  'rejected',
  'withdrawn',
  'backup',
  'lease_offered',
  'lease_signed',
];
it('draws every database status exactly once', async () => {
  withApplications(ALL_STATUSES.map((st, i) => app(`a${i}`, st, `Home ${i}`)));
  const screen = render(<TenantApplicationStatusScreen />);
  await waitFor(() => expect(screen.getByText('Home 0')).toBeTruthy(), { timeout: 5000 });
  for (const st of ALL_STATUSES) {
    expect(screen.getAllByTestId(`tenant-application-card-${st}`)).toHaveLength(1);
  }
});

it('an unknown status still shows (as active), never vanishes', async () => {
  withApplications([app('a9', 'some_new_status', 'Dolphin')]);
  const screen = render(<TenantApplicationStatusScreen />);
  await waitFor(
    () => expect(screen.getByTestId('tenant-application-card-some_new_status')).toBeTruthy(),
    { timeout: 5000 }
  );
  expect(screen.getByText('Active Applications')).toBeTruthy();
});
