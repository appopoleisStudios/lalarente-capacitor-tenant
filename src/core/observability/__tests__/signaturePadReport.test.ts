/**
 * CT7-077: when the signature pad gives back no usable image, Sentry must get
 * the pad's sizes and WebView version (reportApiError would replace the
 * message with "API error") — and never any image data.
 */
import { reportSignaturePadFailure } from '../sentry';

const mockCapture = jest.fn();
jest.mock('@sentry/react-native', () => ({
  addBreadcrumb: jest.fn(),
  captureException: jest.fn(),
  captureMessage: (...a: unknown[]) => mockCapture(...a),
}));
jest.mock('@/src/core/config/env', () => ({
  env: { sentry: { dsn: 'https://x@sentry.example/1' } },
}));

beforeEach(() => mockCapture.mockClear());

describe('reportSignaturePadFailure (CT7-077)', () => {
  it('sends the pad sizes and WebView version', () => {
    reportSignaturePadFailure('data:,', {
      canvasW: 0,
      canvasH: 0,
      clientW: 360,
      clientH: 0,
      innerW: 412,
      innerH: 0,
      dpr: 2.625,
      ua: 'Mozilla/5.0 (Linux; Android 13; SM-A135F; wv) Chrome/119.0.6045.163 Mobile',
    });
    const [message, ctx] = mockCapture.mock.calls[0];
    expect(message).toBe('Signature pad returned no usable image');
    expect(ctx.tags.webview).toBe('119.0.6045.163');
    expect(ctx.extra).toMatchObject({
      dataLength: 6,
      dataPrefix: 'data:',
      canvasH: 0,
      clientH: 0,
      dpr: 2.625,
    });
  });

  it('never sends image data or free text', () => {
    const payload = 'iVBORw0KGgoAAAANSUhEUgAA'.repeat(10);
    reportSignaturePadFailure(`data:image/png;base64,${payload}`, {
      canvasW: 'tenant@example.com',
    });
    const sent = JSON.stringify(mockCapture.mock.calls[0]);
    expect(sent).not.toContain('iVBORw0KGgo');
    expect(sent).not.toContain('tenant@example.com');
    expect(mockCapture.mock.calls[0][1].extra.dataPrefix).toBe('data:image/png;base64');
  });
});
