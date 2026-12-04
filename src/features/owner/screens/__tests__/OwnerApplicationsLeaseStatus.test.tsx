/**
 * CT7-081 (owner side): applications at the lease stages showed a grey badge
 * with a "?" icon in the owner's Applications list. They are green like an
 * approved application (icons are mocked out in Jest; checked on the device).
 */
import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { render, waitFor } from '@testing-library/react-native';
import OwnerApplicationsScreen from '../OwnerApplicationsScreen';
import { supabase } from '@/src/lib/supabase';
import { applicationsApi } from '../../../properties/api/applicationsApi';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('../../../properties/api/applicationsApi', () => ({
  applicationsApi: { getOwnerApplications: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

const app = (id: string, status: string) => ({
  id,
  status,
  property_id: 'p1',
  tenant_id: 't1',
  created_at: '2026-12-04T09:00:00Z',
  property: { id: 'p1', title: '2B Datura', address: '2 Datura Street' },
  tenant: { full_name: `Tenant ${id}`, email: `${id}@example.com` },
});

it.each([
  ['lease_offered', 'lease offered'],
  ['lease_signed', 'lease signed'],
])('%s shows the approved green badge', async (status, label) => {
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({ data: { user: { id: 'owner-1' } } });
  (applicationsApi.getOwnerApplications as jest.Mock).mockResolvedValue([
    app('a1', status),
    app('a2', 'approved'),
  ]);
  const screen = render(<OwnerApplicationsScreen />);
  await waitFor(() => expect(screen.getByText(label)).toBeTruthy(), { timeout: 5000 });
  // the badge is the nearest ancestor with a background colour
  type Node = { props: { style?: unknown }; parent: Node | null } | null;
  let node = screen.getByText(label) as unknown as Node;
  let bg: unknown;
  while (node && !bg) {
    bg = StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>)?.backgroundColor;
    node = node.parent;
  }
  // the screen's own approved green (a literal in OwnerApplicationsScreen)
  // eslint-disable-next-line no-restricted-syntax
  expect(bg).toBe('#4CAF50');
});
