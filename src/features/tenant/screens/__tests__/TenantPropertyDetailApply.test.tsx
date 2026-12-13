/**
 * CT7-076 (client, build 15, 96 De Waal): with an application in
 * 'lease_offered', the screen still offered "Apply Now"; the 4-step form then
 * failed with the raw database error. An open application (the database's
 * rule) must block Apply on the property screen and explain why.
 */
import React from 'react';
import { Alert, StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import TenantPropertyDetailScreen from '../TenantPropertyDetailScreen';
import { supabase } from '@/src/lib/supabase';
import { propertiesApi } from '../../../properties/api/propertiesApi';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ id: 'prop-96' }),
  useFocusEffect: () => {},
}));
jest.mock('../../../properties/api/propertiesApi', () => ({
  propertiesApi: { getProperty: jest.fn() },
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

const PROPERTY = {
  id: 'prop-96',
  title: '96 De Waal',
  address: '96 De Waal Street',
  city: 'Brackendowns',
  rent_amount: 7500,
  status: 'available',
  property_type: 'house',
  images: [],
  amenities: [],
};

function withApplication(status: string | null) {
  (supabase.from as jest.Mock).mockImplementation((table: string) => {
    if (table === 'rental_applications')
      return query({
        data: status
          ? { id: 'app-1', status, rejected_at: null, created_at: '2026-11-07T05:59:47Z' }
          : null,
        error: null,
      });
    return query({ data: null, error: null });
  });
}

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (propertiesApi.getProperty as jest.Mock).mockResolvedValue(PROPERTY);
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({ data: { user: { id: 'tenant-1' } } });
  (supabase.auth as unknown as { getSession: jest.Mock }).getSession = jest
    .fn()
    .mockResolvedValue({ data: { session: { user: { id: 'tenant-1' } } } });
});

it('lease_offered: Apply shows "Lease Offered" and explains, with a way to My Applications — no form', async () => {
  withApplication('lease_offered');
  const screen = render(<TenantPropertyDetailScreen />);
  // the first render in a cold test run can take over the 1 s default (4 Dec)
  await waitFor(() => expect(screen.getByText('Lease Offered')).toBeTruthy(), { timeout: 5000 });

  await act(async () => {
    fireEvent.press(screen.getByTestId('tenant-property-apply'));
  });
  expect(alertSpy).toHaveBeenCalledTimes(1);
  const [title, message, buttons] = alertSpy.mock.calls[0];
  expect(title).toBe('Application in progress');
  expect(message).toMatch(/already have an application in progress/);
  buttons.find((b: { text: string }) => b.text === 'View Applications').onPress();
  expect(mockRouter.push).toHaveBeenCalledWith('/(tenant)/application-status');
  expect(mockRouter.push).not.toHaveBeenCalledWith(
    expect.stringContaining('apply'),
    expect.anything()
  );
});

// CT7-086: a signed lease moves the application to 'lease_signed'
it('lease_signed: Apply shows "Lease Signed", not "Application Pending"', async () => {
  withApplication('lease_signed');
  const screen = render(<TenantPropertyDetailScreen />);
  await waitFor(() => expect(screen.getByText('Lease Signed')).toBeTruthy(), { timeout: 5000 });
  expect(screen.queryByText('Application Pending')).toBeNull();
});

it.each(['withdrawn', 'expired', 'cancelled'])(
  '%s application: Apply is offered again',
  async (status) => {
    withApplication(status);
    const screen = render(<TenantPropertyDetailScreen />);
    await waitFor(() => expect(screen.getByTestId('tenant-property-apply')).toBeTruthy());
    expect(screen.getByText('Apply Now')).toBeTruthy();
  }
);

// "Request Viewing" touched the button's right edge on a Samsung at its own
// display density (4 Dec): the label could not shrink next to the icon and
// the button had no side padding. Both labels must stay inside their border.
it('Request Viewing / Apply labels can shrink and keep clear of the border', async () => {
  withApplication(null);
  const screen = render(<TenantPropertyDetailScreen />);
  await waitFor(() => expect(screen.getByText('Request Viewing')).toBeTruthy());
  const flat = (el: { props: { style: unknown } }) =>
    StyleSheet.flatten(el.props.style as StyleProp<ViewStyle & TextStyle>);
  for (const [id, label] of [
    ['tenant-property-request-viewing', 'Request Viewing'],
    ['tenant-property-apply', 'Apply Now'],
  ]) {
    const text = screen.getByText(label);
    expect(text.props.numberOfLines).toBe(1);
    expect(text.props.adjustsFontSizeToFit).toBe(true);
    expect(flat(screen.getByTestId(id)).paddingHorizontal).toBeGreaterThan(0);
  }
  // beside the icon the label must be allowed to shrink, or it never fits
  expect(flat(screen.getByText('Request Viewing')).flexShrink).toBe(1);
});
