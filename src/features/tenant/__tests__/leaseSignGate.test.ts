// Unit tests for the lease-signing gate (CT7-012).
// SA #194 round 1 required all four outcomes covered:
//   - complete → sign
//   - incomplete → alert with CTA, NOT sign
//   - lookup error → alert, NOT sign (fail-closed)
//   - unauthenticated → alert, NOT sign

import { evaluateSignLeaseGate } from '../utils/leaseSignGate';

const mockGetUser = jest.fn();
const mockCheckTenantProfileCompleteness = jest.fn();

jest.mock('@/src/lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: (...args: unknown[]) => mockGetUser(...args),
    },
  },
}));

jest.mock('../utils/profileCompleteness', () => ({
  checkTenantProfileCompleteness: (...args: unknown[]) =>
    mockCheckTenantProfileCompleteness(...args),
}));

beforeEach(() => {
  mockGetUser.mockReset();
  mockCheckTenantProfileCompleteness.mockReset();
});

describe('evaluateSignLeaseGate', () => {
  it('opens the signature modal when the profile is complete', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    mockCheckTenantProfileCompleteness.mockResolvedValue({
      status: 'ok',
      complete: true,
      missing: [],
    });

    const decision = await evaluateSignLeaseGate();

    expect(decision).toEqual({ action: 'sign' });
    expect(mockCheckTenantProfileCompleteness).toHaveBeenCalledWith('u1');
  });

  it('blocks and offers a Go to Profile CTA when fields are missing', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    mockCheckTenantProfileCompleteness.mockResolvedValue({
      status: 'ok',
      complete: false,
      missing: ['SA ID number', 'Monthly income'],
    });

    const decision = await evaluateSignLeaseGate();

    expect(decision.action).toBe('alert');
    if (decision.action === 'alert') {
      expect(decision.title).toMatch(/complete your profile/i);
      expect(decision.message).toContain('SA ID number');
      expect(decision.message).toContain('Monthly income');
      expect(decision.cta).toEqual({ label: 'Go to Profile', href: '/(tenant)/profile' });
    }
  });

  it('fails CLOSED on lookup error — no signing, no CTA to profile', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    mockCheckTenantProfileCompleteness.mockResolvedValue({
      status: 'error',
      message: 'connection reset',
    });

    const decision = await evaluateSignLeaseGate();

    expect(decision.action).toBe('alert');
    if (decision.action === 'alert') {
      expect(decision.title).toMatch(/couldn't verify/i);
      // No raw backend message is surfaced to the user — retry copy only.
      // (Security note from PR #194: avoid leaking internal error strings.)
      expect(decision.message).not.toContain('connection reset');
      expect(decision.message).toMatch(/try again/i);
      // No Go-to-Profile CTA on lookup error — the user is being asked to retry,
      // not redirected away.
      expect(decision.cta).toBeUndefined();
    }
  });

  it('blocks with sign-in prompt when there is no authenticated user', async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });

    const decision = await evaluateSignLeaseGate();

    expect(decision).toEqual({
      action: 'alert',
      title: 'Not signed in',
      message: 'Please sign in again to continue.',
    });
    expect(mockCheckTenantProfileCompleteness).not.toHaveBeenCalled();
  });

  // Added in response to SA #194 round 2 — a rejected promise from the
  // auth read or the completeness read was not caught, so the React
  // onPress handler rejected silently and the user got no feedback.

  it('fails CLOSED when supabase.auth.getUser() rejects', async () => {
    mockGetUser.mockRejectedValue(new Error('network down'));

    const decision = await evaluateSignLeaseGate();

    expect(decision.action).toBe('alert');
    if (decision.action === 'alert') {
      expect(decision.title).toMatch(/couldn't verify/i);
      expect(decision.cta).toBeUndefined();
    }
    expect(mockCheckTenantProfileCompleteness).not.toHaveBeenCalled();
  });

  it('fails CLOSED when the completeness lookup rejects', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    mockCheckTenantProfileCompleteness.mockRejectedValue(new Error('boom'));

    const decision = await evaluateSignLeaseGate();

    expect(decision.action).toBe('alert');
    if (decision.action === 'alert') {
      expect(decision.title).toMatch(/couldn't verify/i);
      expect(decision.cta).toBeUndefined();
    }
  });
});

// CT7-012: a tenant with an incomplete profile could open the signature modal.
// The gate above is only useful if the Sign button goes through it.
describe('TenantLeaseScreen signs only through the gate (CT7-012)', () => {
  const fs = jest.requireActual('fs') as typeof import('fs');
  const path = jest.requireActual('path') as typeof import('path');
  const src = fs
    .readFileSync(path.resolve(__dirname, '..', 'screens', 'TenantLeaseScreen.tsx'), 'utf8')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  // Behaviour per gate outcome (incomplete → no pad, complete → pad, pad
  // closed until the gate answers) is tested in TenantLeaseScreen.test.tsx;
  // this only pins the order, independent of how the handler is written.
  it('handleSignLease awaits the gate before the "sign" branch, and opens the modal after it', () => {
    const body = src.slice(
      src.indexOf('const handleSignLease'),
      src.indexOf('const handleSignatureSave')
    );
    const gate = body.indexOf('await evaluateSignLeaseGate()');
    const branch = body.indexOf("if (decision.action === 'sign') {");
    const open = body.indexOf('setShowSignatureModal(true)');
    expect(gate).toBeGreaterThan(-1);
    expect(branch).toBeGreaterThan(gate);
    expect(open).toBeGreaterThan(branch);
  });

  it('nothing else opens the signature modal', () => {
    expect(src.match(/setShowSignatureModal\(true\)/g)).toHaveLength(1);
  });

  it('the Sign Lease button calls handleSignLease', () => {
    expect(src).toMatch(/testID="tenant-lease-sign"[^>]*?onPress=\{handleSignLease\}/);
  });
});
