/**
 * CT7-012: a tenant with an incomplete profile could open the signature modal.
 * Rendered with the real screen and the real sign gate; only the profile
 * lookup is stubbed. Incomplete → an alert naming the missing fields with a
 * "Go to Profile" button, and the signature modal stays closed.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import TenantLeaseScreen from '../TenantLeaseScreen';
import { supabase } from '@/src/lib/supabase';
import { checkTenantProfileCompleteness } from '../../utils/profileCompleteness';
import { uploadSignature } from '../../../leases/api/storageService';
import { notificationsApi } from '../../../notifications/api/notificationsApi';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() };
// useFocusEffect runs like a mount effect; mockRefocus() replays it the way
// expo-router does when the (still mounted) tab screen is shown again.
// mockBlur() runs the effect's cleanup, as when the tenant leaves the screen.
let mockFocusCallback: (() => (() => void) | void) | null = null;
let mockBlurCleanup: (() => void) | void;
// shown again = the previous focus's cleanup (blur) runs, then the effect
const mockRefocus = () => {
  mockBlurCleanup?.();
  mockBlurCleanup = mockFocusCallback?.();
};
const mockBlur = () => mockBlurCleanup?.();
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => (() => void) | void) => {
    mockFocusCallback = cb;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(() => {
      mockBlurCleanup = cb();
      return mockBlurCleanup;
    }, [cb]);
  },
}));
jest.mock('../../utils/profileCompleteness', () => ({
  checkTenantProfileCompleteness: jest.fn(),
}));
// The latest onSave the screen handed the signature pad (CT7-075 tests).
let mockSignatureOnSave: ((sig: string) => Promise<void>) | null = null;
let mockSignatureOnClose: (() => void) | null = null;
// what the real SignatureModal does on Confirm: await onSave, then onClose
let mockModalConfirm: ((sig: string) => Promise<void>) | null = null;
jest.mock('../../../leases/components/SignatureModal', () => ({
  __esModule: true,
  default: ({
    visible,
    onSave,
    onClose,
  }: {
    visible: boolean;
    onSave: (s: string) => Promise<void>;
    onClose: () => void;
  }) => {
    mockSignatureOnSave = onSave;
    mockSignatureOnClose = onClose;
    mockModalConfirm = async (sig: string) => {
      await onSave(sig);
      onClose();
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Text: MockText } = require('react-native');
    return visible ? <MockText testID="signature-modal">signature</MockText> : null;
  },
}));
jest.mock('../../../leases/components/LeaseSignatureRow', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('@/src/shared/utils/printToPdf', () => ({ warmUpPrinter: jest.fn() }));
jest.mock('../../../leases/api/storageService', () => ({
  uploadSignature: jest.fn(),
  getLeaseDocumentUrl: jest.fn(),
}));
jest.mock('../../../leases/api/regenerateLeasePDF', () => ({ regenerateLeasePDF: jest.fn() }));
jest.mock('../../../leases/api/leasePdfService', () => ({
  generateLeaseHTML: jest.fn(() => '<html>lease wording</html>'),
}));
jest.mock('../../../notifications/api/notificationsApi', () => ({ notificationsApi: {} }));
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

const LEASE = {
  id: 'lease-1',
  property_id: 'prop-1',
  owner_id: 'owner-1',
  start_date: '2030-01-01',
  end_date: '2030-12-31',
  monthly_rent: 8500,
  deposit_amount: 17000,
  payment_due_day: 1,
  status: 'pending_tenant_signature',
  lease_type: 'fixed',
  property: { title: 'Sea View', address: '2 Datura Street', city: 'Verulam' },
  owner: { full_name: 'Owner', email: null, phone: null },
};

const fromMock = () => supabase.from as jest.Mock;
const gateMock = () => checkTenantProfileCompleteness as jest.Mock;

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

async function pressSign() {
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign');
  return screen;
}

// ── shared helpers ──
type Screen = ReturnType<typeof render>;
const press = (screen: Screen, testID: string) =>
  act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
/** Resolve a pending answer and let the screen react to it. */
const settle = <T,>(d: { resolve: (v: T) => void; promise: Promise<T> }, value: T) =>
  act(async () => {
    d.resolve(value);
    await d.promise;
  });
const refocus = () =>
  act(async () => {
    mockRefocus();
  });
const blur = () =>
  act(async () => {
    mockBlur();
  });
const save = () =>
  act(async () => {
    await mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
const waitForId = (screen: Screen, testID: string) =>
  waitFor(() => expect(screen.getByTestId(testID)).toBeTruthy());
const LOST = { data: null, error: { message: 'Network request failed' } }; // answer lost
/** Complete profile, upload and notify succeed; the signature pad is open. */
async function openPad() {
  gateMock().mockResolvedValue(COMPLETE);
  (uploadSignature as jest.Mock).mockResolvedValue('signatures/lease-1.png');
  const notify = jest.fn().mockResolvedValue(undefined);
  (notificationsApi as unknown as { sendNotification: jest.Mock }).sendNotification = notify;
  const screen = await pressSign();
  await waitForId(screen, 'signature-modal');
  return { screen, notify };
}

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  fromMock().mockReset();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({ data: { user: { id: 'tenant-1' } } });
  fromMock().mockReturnValue(query({ data: LEASE, error: null }));
});

it('incomplete profile: alert lists the missing fields, signature modal stays closed', async () => {
  gateMock().mockResolvedValue({
    status: 'ok',
    complete: false,
    missing: ['SA ID number', 'Monthly income'],
  });
  const screen = await pressSign();

  expect(checkTenantProfileCompleteness).toHaveBeenCalledWith('tenant-1');
  expect(alertSpy).toHaveBeenCalledTimes(1);
  const [title, message, buttons] = alertSpy.mock.calls[0];
  expect(title).toMatch(/complete your profile/i);
  expect(message).toContain('SA ID number');
  expect(message).toContain('Monthly income');
  expect(screen.queryByTestId('signature-modal')).toBeNull();

  const goToProfile = buttons.find((b: { text: string }) => b.text === 'Go to Profile');
  goToProfile.onPress();
  expect(mockRouter.push).toHaveBeenCalledWith('/(tenant)/profile');
});

it('complete profile: the signature modal opens with no alert', async () => {
  gateMock().mockResolvedValue({
    status: 'ok',
    complete: true,
    missing: [],
  });
  const screen = await pressSign();
  expect(alertSpy).not.toHaveBeenCalled();
  // done quietly; now the new lease can be signed
  await press(screen, 'tenant-lease-sign');
  await waitForId(screen, 'signature-modal');
});

// CT7-075 (client, build 15): the tenant opened My Lease while their old lease
// was the newest; the owner then sent a new lease. The dashboard said "Sign
// Lease Now", but My Lease — a tab screen that stays mounted — still showed
// the old, signed lease with no Sign button, because it loaded only on mount.
it('CT7-075: shown again after the owner sends a new lease → shows it with the Sign button', async () => {
  const oldSigned = {
    ...LEASE,
    id: 'lease-old',
    status: 'active',
    property: { ...LEASE.property, title: '2B Datura' },
  };
  const newPending = {
    ...LEASE,
    id: 'lease-new',
    property: { ...LEASE.property, title: '2A Datura' },
  };
  fromMock().mockReturnValue(query({ data: oldSigned, error: null }));
  const screen = render(<TenantLeaseScreen />);
  await waitFor(() => expect(screen.getByText('2B Datura')).toBeTruthy());
  expect(screen.queryByTestId('tenant-lease-sign')).toBeNull();

  fromMock().mockReturnValue(query({ data: newPending, error: null }));
  await refocus();

  await waitForId(screen, 'tenant-lease-sign');
  expect(screen.getByText('2A Datura')).toBeTruthy();
  expect(screen.queryByText('2B Datura')).toBeNull();
});

it('CT7-075: shown again after the lease is gone → no stale lease left on screen', async () => {
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');

  fromMock().mockReturnValue(
    query({ data: null, error: { code: 'PGRST116', message: 'no rows' } })
  );
  await refocus();

  await waitFor(() => expect(screen.getByText('No Active Lease')).toBeTruthy());
  expect(screen.queryByTestId('tenant-lease-sign')).toBeNull();
  expect(screen.queryByText('Sea View')).toBeNull();

  // shown again once the owner sends a lease → straight to it, no error flash
  fromMock().mockReturnValue(query({ data: LEASE, error: null }));
  await refocus();
  await waitForId(screen, 'tenant-lease-sign');
  expect(screen.queryByText(/Failed to load lease/)).toBeNull();
});

it('CT7-075: overlapping reloads — a slow older answer never brings back the old lease', async () => {
  const oldSigned = {
    ...LEASE,
    id: 'lease-old',
    status: 'active',
    property: { ...LEASE.property, title: '2B Datura' },
  };
  const newPending = {
    ...LEASE,
    id: 'lease-new',
    property: { ...LEASE.property, title: '2A Datura' },
  };
  let releaseSlow: (v: unknown) => void = () => {};
  const slow = new Promise((resolve) => {
    releaseSlow = resolve;
  });
  // first load (mount) is slow and answers with the old lease; the reload is fast
  fromMock()
    .mockReturnValueOnce(query(slow))
    .mockReturnValue(query({ data: newPending, error: null }));
  const screen = render(<TenantLeaseScreen />);
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());

  await act(async () => {
    releaseSlow({ data: oldSigned, error: null });
    await slow;
  });
  expect(screen.getByText('2A Datura')).toBeTruthy();
  expect(screen.queryByText('2B Datura')).toBeNull();
  expect(screen.getByTestId('tenant-lease-sign')).toBeTruthy();
});

it('CT7-075: a reload that brings another lease closes the signature pad and never signs it', async () => {
  gateMock().mockResolvedValue({
    status: 'ok',
    complete: true,
    missing: [],
  });
  const screen = await pressSign();
  await waitForId(screen, 'signature-modal');

  const other = { ...LEASE, id: 'lease-2', property: { ...LEASE.property, title: '2A Datura' } };
  fromMock().mockReturnValue(query({ data: other, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());
  expect(screen.queryByTestId('signature-modal')).toBeNull();

  // the pad's save handler as of now (the screen re-rendered with lease-2)
  // must not put the signature on a lease the tenant never opened the pad for
  await save();
  expect(uploadSignature).not.toHaveBeenCalled();
});

// ── CT7-075 SA round 2: nothing acts on a lease while a reload is pending ──

/** A promise the test resolves (or rejects) later. */
function deferred<T = unknown>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const OLD = { ...LEASE, id: 'lease-old', property: { ...LEASE.property, title: '2B Datura' } };
const NEW = { ...LEASE, id: 'lease-new', property: { ...LEASE.property, title: '2A Datura' } };
const COMPLETE = { status: 'ok', complete: true, missing: [] };

it('CT7-075: while a reload is pending, Sign does nothing (no gate, no pad)', async () => {
  gateMock().mockResolvedValue(COMPLETE);
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');

  const pending = deferred();
  fromMock().mockReturnValue(query(pending.promise));
  await refocus();
  await press(screen, 'tenant-lease-sign');
  expect(checkTenantProfileCompleteness).not.toHaveBeenCalled();
  expect(screen.queryByTestId('signature-modal')).toBeNull();

  // once the reload answers, signing works again
  await settle(pending, { data: LEASE, error: null });
  await press(screen, 'tenant-lease-sign');
  await waitForId(screen, 'signature-modal');
});

it('CT7-075: a profile check that finishes after the lease was replaced opens no pad', async () => {
  const gate = deferred();
  gateMock().mockReturnValue(gate.promise);
  fromMock().mockReturnValue(query({ data: OLD, error: null }));
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign');

  fromMock().mockReturnValue(query({ data: NEW, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());

  await settle(gate, COMPLETE);
  expect(screen.queryByTestId('signature-modal')).toBeNull();
});

it('CT7-075: a slow older reload that fails shows no error over the newer lease', async () => {
  const slow = deferred();
  fromMock()
    .mockReturnValueOnce(query(slow.promise))
    .mockReturnValue(query({ data: NEW, error: null }));
  const screen = render(<TenantLeaseScreen />);
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());

  await act(async () => {
    slow.reject(new Error('Network request failed'));
    await slow.promise.catch(() => {});
  });
  expect(screen.getByText('2A Datura')).toBeTruthy();
  expect(screen.queryByText(/Network request failed|Failed to load lease/)).toBeNull();
  expect(screen.getByTestId('tenant-lease-sign')).toBeTruthy();
});

it('CT7-075: the old lease wording failing after a reload raises no alert and shows nothing', async () => {
  fromMock().mockReturnValue(query({ data: OLD, error: null }));
  const screen = render(<TenantLeaseScreen />);
  await waitFor(() => expect(screen.getByTestId('tenant-lease-read-full')).toBeTruthy());

  const wording = deferred();
  fromMock().mockReturnValue(query(wording.promise));
  await press(screen, 'tenant-lease-read-full');

  fromMock().mockReturnValue(query({ data: NEW, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());

  await settle(wording, { data: null, error: { message: 'boom' } });
  expect(alertSpy).not.toHaveBeenCalled();
  expect(screen.queryByTestId('tenant-lease-full-close')).toBeNull();
});

it('CT7-075: reloading from "No Active Lease" keeps that screen until the answer — no error flash', async () => {
  fromMock().mockReturnValue(
    query({ data: null, error: { code: 'PGRST116', message: 'no rows' } })
  );
  const screen = render(<TenantLeaseScreen />);
  await waitFor(() => expect(screen.getByText('No Active Lease')).toBeTruthy());

  const pending = deferred();
  fromMock().mockReturnValue(query(pending.promise));
  await refocus();
  expect(screen.getByText('No Active Lease')).toBeTruthy();
  expect(screen.queryByText(/Failed to load lease/)).toBeNull();

  await settle(pending, { data: NEW, error: null });
  await waitForId(screen, 'tenant-lease-sign');
});

it('CT7-075: the "signed" alert reload and a focus reload overlap — the latest answer wins', async () => {
  const { screen } = await openPad();
  await save();
  const okButton = alertSpy.mock.calls
    .flatMap((c) => (c[2] as { text: string; onPress?: () => void }[] | undefined) ?? [])
    .find((b) => b.text === 'OK' && b.onPress);
  expect(okButton).toBeTruthy();

  // the alert's reload first (slow, answers with the stale row), then a focus reload (fast)
  const slow = deferred();
  const signed = {
    ...LEASE,
    status: 'pending_owner_signature',
    property: { ...LEASE.property, title: 'Signed Lease' },
  };
  fromMock()
    .mockReturnValueOnce(query(slow.promise))
    .mockReturnValue(query({ data: signed, error: null }));
  await act(async () => {
    okButton!.onPress!();
  });
  await refocus();
  await waitFor(() => expect(screen.getByText('Signed Lease')).toBeTruthy());

  await settle(slow, { data: LEASE, error: null });
  expect(screen.getByText('Signed Lease')).toBeTruthy();
  expect(screen.queryByTestId('tenant-lease-sign')).toBeNull();
});

// ── CT7-075 SA round 3: same lease id, changed lease — pending work is dropped ──

const SIGNED_SAME = {
  ...LEASE,
  status: 'pending_owner_signature',
  property: { ...LEASE.property, title: 'Already Signed' },
};

it('CT7-075: same lease reloaded as signed during the profile check → no pad', async () => {
  const gate = deferred();
  gateMock().mockReturnValue(gate.promise);
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign');

  fromMock().mockReturnValue(query({ data: SIGNED_SAME, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('Already Signed')).toBeTruthy());

  await settle(gate, COMPLETE);
  expect(screen.queryByTestId('signature-modal')).toBeNull();
});

it('CT7-075: same lease reloaded while its wording loads → the old wording is not shown', async () => {
  const screen = render(<TenantLeaseScreen />);
  await waitFor(() => expect(screen.getByTestId('tenant-lease-read-full')).toBeTruthy());

  const wording = deferred();
  fromMock().mockReturnValue(query(wording.promise));
  await press(screen, 'tenant-lease-read-full');
  fromMock().mockReturnValue(query({ data: LEASE, error: null }));
  await refocus();
  await waitForId(screen, 'tenant-lease-sign');

  await settle(wording, { data: LEASE, error: null });
  expect(screen.queryByTestId('tenant-lease-full-close')).toBeNull();
  expect(alertSpy).not.toHaveBeenCalled();
});

it('CT7-075: same lease reloaded as signed while the pad is open → pad closes, nothing is signed', async () => {
  gateMock().mockResolvedValue(COMPLETE);
  const screen = await pressSign();
  await waitForId(screen, 'signature-modal');

  fromMock().mockReturnValue(query({ data: SIGNED_SAME, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('Already Signed')).toBeTruthy());
  expect(screen.queryByTestId('signature-modal')).toBeNull();

  await save();
  expect(uploadSignature).not.toHaveBeenCalled();
});

it('CT7-075: an older reload finishing while a newer one is pending leaves Sign blocked', async () => {
  gateMock().mockResolvedValue(COMPLETE);
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');

  const older = deferred();
  const newer = deferred();
  fromMock().mockReturnValueOnce(query(older.promise)).mockReturnValueOnce(query(newer.promise));
  await refocus();
  await refocus();
  await settle(older, { data: LEASE, error: null });
  await press(screen, 'tenant-lease-sign');
  expect(checkTenantProfileCompleteness).not.toHaveBeenCalled();
  expect(screen.queryByTestId('signature-modal')).toBeNull();

  await settle(newer, { data: LEASE, error: null });
  await press(screen, 'tenant-lease-sign');
  await waitForId(screen, 'signature-modal');
});

// ── CT7-075 SA round 4: the signature write itself ──

/** Like query(), but records every .update(...) and .eq(...) call. */
function recordingQuery(result: unknown, calls: { update: unknown[]; eq: unknown[][] }) {
  const q: unknown = new Proxy(
    {},
    {
      get: (_, key) => {
        if (key === 'then')
          return (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
            Promise.resolve(result).then(ok, fail);
        if (key === 'update')
          return (v: unknown) => {
            calls.update.push(v);
            return q;
          };
        if (key === 'eq')
          return (...a: unknown[]) => {
            calls.eq.push(a);
            return q;
          };
        return () => q;
      },
    }
  );
  return q;
}

it('CT7-075: a reload answering while the signature uploads → the lease is not updated', async () => {
  gateMock().mockResolvedValue(COMPLETE);
  const upload = deferred<string>();
  (uploadSignature as jest.Mock).mockReturnValue(upload.promise);
  const screen = await pressSign();
  await waitForId(screen, 'signature-modal');

  const calls = { update: [] as unknown[], eq: [] as unknown[][] };
  fromMock().mockReturnValue(recordingQuery({ data: SIGNED_SAME, error: null }, calls));
  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  await refocus();
  await waitFor(() => expect(screen.getByText('Already Signed')).toBeTruthy());

  await act(async () => {
    upload.resolve('signatures/lease-1.png');
    await saving;
  });
  expect(calls.update).toHaveLength(0);
  // superseded, not a conflict: dropped silently
  expect(alertSpy).not.toHaveBeenCalledWith('Lease changed', expect.any(String));
});

it('CT7-075: the old lease wording still loading does not block reading the new lease', async () => {
  fromMock().mockReturnValue(query({ data: OLD, error: null }));
  const screen = render(<TenantLeaseScreen />);
  await waitFor(() => expect(screen.getByTestId('tenant-lease-read-full')).toBeTruthy());

  const hung = deferred(); // the old wording request never answers in time
  fromMock().mockReturnValueOnce(query(hung.promise));
  await press(screen, 'tenant-lease-read-full');

  fromMock().mockReturnValue(query({ data: NEW, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());

  await press(screen, 'tenant-lease-read-full');
  await waitFor(() => expect(screen.getByTestId('tenant-lease-full-close')).toBeTruthy());

  // the old request answering late neither closes nor replaces it
  await settle(hung, { data: OLD, error: null });
  expect(screen.getByTestId('tenant-lease-full-close')).toBeTruthy();
});

it('CT7-075: signature uploading → a reload starts and FAILS → upload finishes → the lease is not updated', async () => {
  gateMock().mockResolvedValue(COMPLETE);
  const upload = deferred<string>();
  (uploadSignature as jest.Mock).mockReturnValue(upload.promise);
  const screen = await pressSign();
  await waitForId(screen, 'signature-modal');

  const calls = { update: [] as unknown[], eq: [] as unknown[][] };
  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  // the reload fails: nothing new is shown, the old lease stays on screen
  fromMock().mockReturnValue(recordingQuery(LOST, calls));
  await refocus();
  await waitFor(() => expect(screen.getByText(/Failed to load lease/)).toBeTruthy());

  await act(async () => {
    upload.resolve('signatures/lease-1.png');
    await saving;
  });
  expect(calls.update).toHaveLength(0);
});

// ── CT7-075 GitHub SA on e21bfc4: reconciling the signature write ──

it('CT7-075: leaving the screen during the profile check → coming back opens no pad', async () => {
  const gate = deferred();
  gateMock().mockReturnValue(gate.promise);
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign');
  await blur();
  await settle(gate, COMPLETE);
  expect(screen.queryByTestId('signature-modal')).toBeNull();
});

it('CT7-075: leaving the screen while the signature uploads → no update, no alert, no reload', async () => {
  gateMock().mockResolvedValue(COMPLETE);
  const upload = deferred<string>();
  (uploadSignature as jest.Mock).mockReturnValue(upload.promise);
  const screen = await pressSign();
  await waitForId(screen, 'signature-modal');

  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  await blur();
  fromMock().mockClear();
  await act(async () => {
    upload.resolve('signatures/lease-1.png');
    await saving;
  });
  expect(supabase.from).not.toHaveBeenCalled(); // no update, no reload
  expect(alertSpy).not.toHaveBeenCalled();
});

it('CT7-075: leaving the screen while a reload is in flight → its late answer changes nothing', async () => {
  const screen = render(<TenantLeaseScreen />);
  await waitFor(() => expect(screen.getByText('Sea View')).toBeTruthy());

  const late = deferred();
  fromMock().mockReturnValue(query(late.promise));
  await refocus();
  await blur();
  await settle(late, { data: NEW, error: null });
  expect(screen.queryByText('2A Datura')).toBeNull();
});

it('CT7-075: the signature pad stays closed until the profile check says "sign"', async () => {
  const gate = deferred();
  gateMock().mockReturnValue(gate.promise);
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign');
  expect(screen.queryByTestId('signature-modal')).toBeNull();
  await settle(gate, COMPLETE);
  await waitForId(screen, 'signature-modal');
});

// ── CT7-075 GitHub SA on b2945f1: a superseded save never touches the screen ──

async function staleSaveScenario() {
  const { screen } = await openPad();

  const pending = deferred();
  const from = supabase.from as jest.Mock;
  from
    .mockReturnValueOnce(query(pending.promise)) // the update, still pending
    .mockReturnValueOnce(query({ data: NEW, error: null })); // the reload
  from.mockReturnValue(query({ data: NEW, error: null }));

  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  // the screen moves on to the new lease; while the old save runs, no new one starts
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());
  await press(screen, 'tenant-lease-sign');
  expect(screen.queryByTestId('signature-modal')).toBeNull();
  alertSpy.mockClear();
  from.mockClear();

  await act(async () => {
    pending.resolve({ data: null, error: null });
    await saving;
  });
  return { screen, from };
}

it('CT7-075: screen moves on while the old save UPDATE is pending → once it lands: no alert, one reload of the screen in view, then the new lease can be signed', async () => {
  const { screen, from } = await staleSaveScenario();
  expect(alertSpy).not.toHaveBeenCalled();
  // the old write landed while My Lease is in view: exactly one reload
  expect(from).toHaveBeenCalledTimes(1);
  // done quietly; now the new lease can be signed
  await press(screen, 'tenant-lease-sign');
  await waitForId(screen, 'signature-modal');
});

it('CT7-075: "signed" alert OK tapped after the screen moved on → no reload', async () => {
  const { screen } = await openPad();
  await save();
  const ok = alertSpy.mock.calls
    .filter((c) => c[0] === 'Success')
    .flatMap((c) => (c[2] as { text: string; onPress?: () => void }[]) ?? [])
    .find((b) => b.text === 'OK');
  expect(ok?.onPress).toBeTruthy();

  await blur();
  fromMock().mockClear();
  await act(async () => {
    ok!.onPress!();
  });
  expect(supabase.from).not.toHaveBeenCalled();
});

it('CT7-075: an old pad’s save callback, run after another lease’s pad opened, signs nothing', async () => {
  const { screen } = await openPad();
  const oldPadSave = mockSignatureOnSave!; // the pad opened for lease-1

  fromMock().mockReturnValue(query({ data: NEW, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());
  await press(screen, 'tenant-lease-sign');
  await waitForId(screen, 'signature-modal'); // the pad for lease-new is open

  await act(async () => {
    await oldPadSave('data:image/png;base64,AAAA');
  });
  expect(uploadSignature).not.toHaveBeenCalled();
  expect(screen.getByTestId('signature-modal')).toBeTruthy();
});

it('CT7-075: same lease reloaded with new terms and its pad reopened → the old pad’s callback signs nothing', async () => {
  const { screen } = await openPad();
  const oldPadSave = mockSignatureOnSave!; // pad for lease-1 at R8 500

  const newTerms = { ...LEASE, monthly_rent: 9000 }; // same id, changed terms
  fromMock().mockReturnValue(query({ data: newTerms, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText(/9[\s,.]?000/)).toBeTruthy());
  await press(screen, 'tenant-lease-sign');
  await waitForId(screen, 'signature-modal'); // a new pad for the same lease id

  await act(async () => {
    await oldPadSave('data:image/png;base64,AAAA');
  });
  expect(uploadSignature).not.toHaveBeenCalled();
  expect(screen.getByTestId('signature-modal')).toBeTruthy();

  // the new pad's own callback still signs
  await save();
  expect(uploadSignature).toHaveBeenCalledWith('lease-1', 'tenant', expect.any(String));
});

it('CT7-075: pad closed (X / back), then its retained save callback runs → nothing uploaded or saved', async () => {
  const { screen } = await openPad();
  const closedPadSave = mockSignatureOnSave!;
  await act(async () => {
    mockSignatureOnClose!();
  });
  expect(screen.queryByTestId('signature-modal')).toBeNull();
  fromMock().mockClear();
  await act(async () => {
    await closedPadSave('data:image/png;base64,AAAA');
  });
  expect(uploadSignature).not.toHaveBeenCalled();
  expect(supabase.from).not.toHaveBeenCalled();
});

it('CT7-075: pad closed while its signature uploads → the lease is not updated', async () => {
  await openPad();
  const upload = deferred<string>();
  (uploadSignature as jest.Mock).mockReturnValue(upload.promise);
  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  await act(async () => {
    mockSignatureOnClose!(); // the tenant cancels during the upload
  });
  fromMock().mockClear();
  await settle(upload, 'signatures/lease-1.png');
  await act(async () => {
    await saving;
  });
  expect(supabase.from).not.toHaveBeenCalled();
  expect(alertSpy).not.toHaveBeenCalled();
});

it('CT7-075: a finished save’s callback run again → no second upload or write (success and failure)', async () => {
  await openPad();
  const sameSave = mockSignatureOnSave!;
  fromMock().mockReturnValue(query({ data: null, error: null }));
  await save(); // completes
  expect(uploadSignature).toHaveBeenCalledTimes(1);
  fromMock().mockClear();
  await act(async () => {
    await sameSave('data:image/png;base64,AAAA');
  });
  expect(uploadSignature).toHaveBeenCalledTimes(1);
  expect(supabase.from).not.toHaveBeenCalled();

  // a failed save ends its session too
  (uploadSignature as jest.Mock).mockReset().mockRejectedValue(new Error('upload failed'));
  fromMock().mockReturnValue(query({ data: LEASE, error: null }));
  const { screen } = await openPad();
  (uploadSignature as jest.Mock).mockReset().mockRejectedValue(new Error('upload failed'));
  const failedSave = mockSignatureOnSave!;
  await save();
  await act(async () => {
    await failedSave('data:image/png;base64,AAAA');
  });
  expect(uploadSignature).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('signature-modal')).toBeNull();
});

it('CT7-075: a reload lands before a superseded save’s write → once the write lands, My Lease reloads (no stale "unsigned")', async () => {
  const { screen } = await openPad();
  const write = deferred();
  fromMock()
    .mockReturnValueOnce(query(write.promise)) // the signature write, in flight
    .mockReturnValueOnce(query({ data: LEASE, error: null })); // reload: read before the write
  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  await refocus(); // the save is now superseded; the screen still shows "awaiting your signature"
  fromMock().mockReturnValue(query({ data: SIGNED_SAME, error: null }));
  alertSpy.mockClear();
  fromMock().mockClear();
  await settle(write, { data: null, error: null });
  await act(async () => {
    await saving;
  });
  expect(alertSpy).not.toHaveBeenCalled();
  expect(fromMock()).toHaveBeenCalled(); // reloaded after the write landed
  await waitFor(() => expect(screen.getByText('Already Signed')).toBeTruthy());
});

it('CT7-075: two quick Sign taps run one profile check; the save then completes', async () => {
  const gate = deferred();
  gateMock().mockReturnValue(gate.promise);
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign'); // second tap while the first check runs
  expect(gateMock()).toHaveBeenCalledTimes(1);
  await settle(gate, COMPLETE);
  await waitForId(screen, 'signature-modal');

  // save A uploads and writes — no second check exists to replace its pad
  const upload = deferred<string>();
  (uploadSignature as jest.Mock).mockReturnValue(upload.promise);
  const calls = { update: [] as unknown[], eq: [] as unknown[][] };
  fromMock().mockReturnValue(recordingQuery({ data: null, error: null }, calls));
  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  await settle(upload, 'signatures/lease-1.png');
  await act(async () => {
    await saving;
  });
  expect(gateMock()).toHaveBeenCalledTimes(1); // the second tap never started a check
  expect(calls.update).toHaveLength(1); // save A still wrote its signature
});

it('CT7-075: an old modal’s Confirm (save, then close) after a newer pad opened → nothing signed, the newer pad stays open', async () => {
  const { screen } = await openPad();
  const oldConfirm = mockModalConfirm!; // pad for lease-1

  fromMock().mockReturnValue(query({ data: NEW, error: null }));
  await refocus();
  await waitFor(() => expect(screen.getByText('2A Datura')).toBeTruthy());
  await press(screen, 'tenant-lease-sign');
  await waitForId(screen, 'signature-modal'); // pad for lease-new

  await act(async () => {
    await oldConfirm('data:image/png;base64,AAAA');
  });
  expect(uploadSignature).not.toHaveBeenCalled();
  expect(screen.getByTestId('signature-modal')).toBeTruthy();
  await save(); // the newer pad's own save still works
  expect(uploadSignature).toHaveBeenCalledTimes(1);
});

it('CT7-075: a profile check still hanging from before a reload doesn’t block signing after it', async () => {
  const hung = deferred();
  gateMock().mockReturnValueOnce(hung.promise).mockResolvedValue(COMPLETE);
  const screen = render(<TenantLeaseScreen />);
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign'); // check 1 never answers
  await refocus();
  await waitForId(screen, 'tenant-lease-sign');
  await press(screen, 'tenant-lease-sign'); // check 2 on the new view
  await waitForId(screen, 'signature-modal');
  expect(gateMock()).toHaveBeenCalledTimes(2);
  await settle(hung, COMPLETE); // the old check answering late changes nothing
  expect(screen.getByTestId('signature-modal')).toBeTruthy();
});

it('CT7-075: the tenant leaves during the retry pause → no further write', async () => {
  await openPad();
  const calls = { update: [] as unknown[], eq: [] as unknown[][] };
  fromMock().mockReturnValue(recordingQuery(LOST, calls)); // every try: answer lost
  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  await waitFor(() => expect(calls.update).toHaveLength(1)); // try 1 sent, now pausing
  await blur();
  await act(async () => {
    await saving;
  });
  expect(calls.update).toHaveLength(1);
}, 10000);

it('CT7-075: the last try lands but its answer is lost, after a reload read the unsigned row → My Lease reloads', async () => {
  await openPad();
  const lastTry = deferred();
  fromMock()
    .mockReturnValueOnce(query(LOST)) // try 1: answer lost
    .mockReturnValueOnce(query(LOST)) // try 2: answer lost
    .mockReturnValueOnce(query(lastTry.promise)) // try 3 (last): in flight
    .mockReturnValueOnce(query({ data: LEASE, error: null })); // reload: read before it landed
  fromMock().mockClear(); // count only the save's tries from here
  let saving: Promise<void> = Promise.resolve();
  await act(async () => {
    saving = mockSignatureOnSave!('data:image/png;base64,AAAA');
  });
  await waitFor(() => expect(fromMock()).toHaveBeenCalledTimes(3), { timeout: 5000 });
  await refocus(); // reads the unsigned row; the save is superseded
  fromMock().mockReturnValue(query({ data: SIGNED_SAME, error: null }));
  fromMock().mockClear();
  await settle(lastTry, LOST); // it landed, but the answer is lost
  await act(async () => {
    await saving;
  });
  expect(fromMock()).toHaveBeenCalledTimes(1); // reloaded
  expect(alertSpy).not.toHaveBeenCalled();
}, 15000);
