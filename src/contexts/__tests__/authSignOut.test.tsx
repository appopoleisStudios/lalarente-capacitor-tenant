/**
 * Signing out must end only this device's session. The default ('global')
 * revoked the user's sessions on every device.
 */
import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react-native';
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import { AuthProvider, useAuth } from '../AuthContext';

const mockSignOut = jest.fn().mockResolvedValue({ error: null });
const mockClearLocal = jest.fn().mockResolvedValue(undefined);
jest.mock('@/src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({ data: { session: null }, error: null }),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      signOut: (...args: unknown[]) => mockSignOut(...args),
    },
    from: jest.fn(),
  },
  clearLocalSession: () => mockClearLocal(),
}));

beforeEach(() => {
  mockSignOut.mockClear();
  mockClearLocal.mockClear();
});
// the console spies below must not hide diagnostics in later tests
afterEach(() => {
  (console.warn as jest.Mock & { mockRestore?: () => void }).mockRestore?.();
  (console.error as jest.Mock & { mockRestore?: () => void }).mockRestore?.();
});

function renderAuth() {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <AuthProvider>{children}</AuthProvider>
  );
  return renderHook(() => useAuth(), { wrapper });
}
jest.mock('@/src/features/maintenance/api/vendors/pendingVendorSelection', () => ({
  clearPendingVendorSelection: jest.fn(),
}));
const mockClearCaches = jest.fn().mockResolvedValue(undefined);
jest.mock('@/src/shared/utils/dashboardCache', () => ({
  clearDashboardCaches: () => mockClearCaches(),
}));

const mockUnregister = jest.fn().mockResolvedValue(undefined);
jest.mock('@/src/features/notifications/registerPush', () => ({
  unregisterDevicePush: () => mockUnregister(),
}));

it('signs out of this device only and clears cached dashboards', async () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <AuthProvider>{children}</AuthProvider>
  );
  const { result } = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(result.current).toBeTruthy());
  await act(async () => {
    await result.current.signOut();
  });
  expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
  // push token removed while the session still existed
  expect(mockUnregister).toHaveBeenCalled();
  expect(mockUnregister.mock.invocationCallOrder[0]).toBeLessThan(
    mockSignOut.mock.invocationCallOrder[0]
  );
  expect(mockClearCaches).toHaveBeenCalled();
});

// CT7-078: Logout said "Could not sign out" when the server's reply stalled.
// supabase-js returns the error and keeps the session; the app must still end
// it on this device.
it.each([
  ['no connection / stalled reply', new AuthRetryableFetchError('Failed to fetch', 0)],
  ['gateway timeout', new AuthRetryableFetchError('Gateway Timeout', 504)],
])('signs out on this device when the server is not reached (%s)', async (_, error) => {
  mockSignOut.mockResolvedValueOnce({ error });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { result } = renderAuth();
  await waitFor(() => expect(result.current).toBeTruthy());
  await act(async () => {
    await expect(result.current.signOut()).resolves.toBeUndefined();
  });
  expect(mockClearLocal).toHaveBeenCalledTimes(1);
});

it('still reports a refusal from the server itself', async () => {
  mockSignOut.mockResolvedValueOnce({
    error: new AuthApiError('Unexpected failure', 500, 'unexpected_failure'),
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const { result } = renderAuth();
  await waitFor(() => expect(result.current).toBeTruthy());
  await act(async () => {
    await expect(result.current.signOut()).rejects.toThrow('Unexpected failure');
  });
  expect(mockClearLocal).not.toHaveBeenCalled();
});
