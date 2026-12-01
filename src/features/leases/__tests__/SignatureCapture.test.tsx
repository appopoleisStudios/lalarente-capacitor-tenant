/**
 * CT7-077 (Navin, Samsung, build 15): "Signing Failed — Invalid base64
 * signature data". The signature canvas sizes its bitmap once, when its page
 * loads; while the pop-up was still opening the pad was 0 high, so the export
 * was "data:," however much he drew. The pad must not load before it has its
 * real size, and an unreadable image must never be uploaded.
 */
import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import SignatureCapture from '../components/SignatureCapture';
import SignatureModal from '../components/SignatureModal';
import { SIGNATURE_UNREADABLE_MESSAGE } from '../utils/signatureImage';
import { signaturePadHtml } from '../components/signaturePadPage';

const mockMounts: any[] = [];
jest.mock('react-native-signature-canvas/h5/html', () => ({
  __esModule: true,
  default: (s: string) => s,
}));
jest.mock('react-native-signature-canvas', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { forwardRef, useEffect } = require('react');
  const Canvas = forwardRef(function MockCanvas(props: any, _ref: any) {
    useEffect(() => {
      mockMounts.push(props); // once per mount
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <View testID="signature-canvas" />;
  });
  return { __esModule: true, default: Canvas };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/src/core/observability/sentry', () => ({
  reportApiError: jest.fn(),
  reportSignaturePadFailure: jest.fn(),
}));

const PNG = 'data:image/png;base64,' + 'iVBORw0KGgo'.padEnd(400, 'A');
const layout = (width: number, height: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width, height } },
});
const lastCanvas = () => mockMounts[mockMounts.length - 1];

beforeEach(() => {
  mockMounts.length = 0;
  jest.clearAllMocks();
});

describe('SignatureCapture (CT7-077)', () => {
  it('does not load the canvas before the pad has its real size', () => {
    const { getByTestId, queryByTestId } = render(<SignatureCapture />);
    expect(queryByTestId('signature-canvas')).toBeNull();

    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 0)); // still opening
    expect(queryByTestId('signature-canvas')).toBeNull();

    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 420));
    expect(queryByTestId('signature-canvas')).not.toBeNull();
    expect(mockMounts).toHaveLength(1);
    // the pad page re-sizes its canvas whenever it has none (signaturePadPage)
    expect(lastCanvas().customHtml).toBe(signaturePadHtml);
  });

  it('reloads the canvas when the pad is resized before anything is drawn', () => {
    const { getByTestId } = render(<SignatureCapture />);
    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 150));
    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 420));
    expect(mockMounts).toHaveLength(2);
  });

  it('keeps what was drawn when the pad is resized after drawing', () => {
    const { getByTestId } = render(<SignatureCapture />);
    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 420));
    act(() => lastCanvas().onBegin());
    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 380));
    expect(mockMounts).toHaveLength(1);
  });

  it('never hands an empty export on to be saved; resets the pad instead', () => {
    const onSave = jest.fn();
    const onUnreadable = jest.fn();
    const { getByTestId } = render(
      <SignatureCapture onSave={onSave} onUnreadable={onUnreadable} />
    );
    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 420));
    act(() => lastCanvas().onBegin());
    act(() => lastCanvas().onGetData(JSON.stringify({ padDiag: { canvasW: 0, clientH: 0 } })));
    act(() => lastCanvas().onOK('data:,'));
    expect(onSave).not.toHaveBeenCalled();
    expect(onUnreadable).toHaveBeenCalledWith('data:,', { canvasW: 0, clientH: 0 });
    expect(mockMounts).toHaveLength(2); // fresh canvas

    act(() => lastCanvas().onOK(PNG));
    expect(onSave).toHaveBeenCalledWith(PNG);
  });
});

describe('SignatureModal (CT7-077)', () => {
  it('asks to sign again on an unreadable image, saves nothing, reports the pad sizes', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const onSave = jest.fn();
    const { getByTestId } = render(<SignatureModal visible onClose={jest.fn()} onSave={onSave} />);
    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 420));
    act(() => lastCanvas().onBegin());
    act(() => lastCanvas().onGetData(JSON.stringify({ padDiag: { canvasW: 0, clientH: 0 } })));
    act(() => lastCanvas().onOK('data:,'));
    expect(onSave).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Please sign again', SIGNATURE_UNREADABLE_MESSAGE);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { reportSignaturePadFailure } = require('@/src/core/observability/sentry');
    expect(reportSignaturePadFailure).toHaveBeenCalledWith('data:,', { canvasW: 0, clientH: 0 });
  });

  it('asks to sign again when the pad reset strokes drawn on a 0 px canvas', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { getByTestId } = render(
      <SignatureModal visible onClose={jest.fn()} onSave={jest.fn()} />
    );
    fireEvent(getByTestId('signature-capture'), 'layout', layout(360, 420));
    act(() => lastCanvas().onBegin());
    expect(getByTestId('signature-modal-confirm').props.accessibilityState?.disabled).toBeFalsy();
    act(() => lastCanvas().onGetData(JSON.stringify({ padReset: true })));
    expect(alert).toHaveBeenCalledWith('Please sign again', SIGNATURE_UNREADABLE_MESSAGE);
    expect(getByTestId('signature-modal-confirm').props.accessibilityState?.disabled).toBe(true);
  });

  it('keeps the pad from collapsing (it only loads once it has a size)', () => {
    const { getByTestId } = render(
      <SignatureModal visible onClose={jest.fn()} onSave={jest.fn()} />
    );
    const style = StyleSheet.flatten(getByTestId('signature-canvas-container').props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(100);
    // header + description + Clear/Confirm must still fit a 480 pt screen
    expect(style.minHeight).toBeLessThanOrEqual(120);
  });
});
