/**
 * CT7-077: an empty canvas export ("data:,") reached the upload and showed
 * "Invalid base64 signature data". Unusable data must be rejected with a
 * "please sign again" message and never uploaded; real images still pass.
 */
import {
  isUsableSignatureImage,
  isPadLaidOut,
  SIGNATURE_UNREADABLE_MESSAGE,
} from '../utils/signatureImage';
import { uploadSignature } from '../api/storageService';

const mockUpload = jest.fn();
jest.mock('../../../lib/supabase', () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: (...a: any[]) => mockUpload(...a),
        getPublicUrl: () => ({ data: { publicUrl: 'u' } }),
      }),
    },
  },
}));
jest.mock('@/src/core/observability/sentry', () => ({ reportApiError: jest.fn() }));

const B64 = 'iVBORw0KGgo'.padEnd(400, 'A');

describe('signature image data (CT7-077)', () => {
  it.each([
    ['empty canvas export', 'data:,'],
    ['empty string', ''],
    ['no image type', 'data:text/plain;base64,' + B64],
    ['not base64', 'data:image/png;base64,' + B64 + '%%'],
    ['too small', 'data:image/png;base64,iVBORw0KGgo='],
  ])('rejects %s', (_label, data) => {
    expect(isUsableSignatureImage(data)).toBe(false);
  });

  it.each([
    ['png data URL', 'data:image/png;base64,' + B64],
    ['jpeg data URL', 'data:image/jpeg;base64,' + B64],
    ['bare base64', B64],
    ['base64 with line breaks', 'data:image/png;base64,' + B64.replace(/(.{76})/g, '$1\n')],
  ])('accepts %s', (_label, data) => {
    expect(isUsableSignatureImage(data)).toBe(true);
  });

  it('treats a pad still opening as not laid out', () => {
    expect(isPadLaidOut(360, 0)).toBe(false);
    expect(isPadLaidOut(0, 400)).toBe(false);
    // a small pad still loads (it must never be left unusable)
    expect(isPadLaidOut(300, 60)).toBe(true);
    expect(isPadLaidOut(360, 420)).toBe(true);
  });

  it('uploadSignature refuses an empty export with "please sign again", uploads nothing', async () => {
    await expect(uploadSignature('lease-1', 'tenant', 'data:,')).rejects.toMatchObject({
      name: 'ValidationError',
      message: SIGNATURE_UNREADABLE_MESSAGE,
    });
    expect(mockUpload).not.toHaveBeenCalled();
  });
});
