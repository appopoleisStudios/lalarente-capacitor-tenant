// CT7-075: a tenant save writes its own file, so a later save can't replace
// the image of a signature already recorded on the lease — and a lost answer
// to that upload must not make the retry fail.
import { signatureFilePath, uploadSignature } from '../storageService';

const mockUpload = jest.fn();
jest.mock('../../../../lib/supabase', () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: (...a: unknown[]) => mockUpload(...a),
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn/${path}` } }),
      }),
    },
  },
}));
jest.mock('base64-arraybuffer', () => ({ decode: () => new ArrayBuffer(8) }));

const SIG = 'data:image/png;base64,' + 'A'.repeat(120);
const EXISTS = { data: null, error: { message: 'The resource already exists', statusCode: '409' } };
const LOST = { data: null, error: { message: 'Network request failed' } };

beforeEach(() => mockUpload.mockReset());

it('untagged (owner, inspections): the shared per-party file, as before', () => {
  expect(signatureFilePath('lease-1', 'owner')).toBe('lease-1/owner.png');
});

it('tagged: one file per save, same folder (storage rules check the folder)', () => {
  expect(signatureFilePath('lease-1', 'tenant', '1795870000123')).toBe(
    'lease-1/tenant-1795870000123.png'
  );
});

it('tagged upload landed, answer lost → the retry finds its own file and succeeds', async () => {
  mockUpload.mockResolvedValueOnce(LOST).mockResolvedValueOnce(EXISTS);
  await expect(uploadSignature('lease-1', 'tenant', SIG, '123')).resolves.toBe(
    'https://cdn/lease-1/tenant-123.png'
  );
  expect(mockUpload).toHaveBeenCalledTimes(2);
  expect(mockUpload.mock.calls[0][2]).toEqual(expect.objectContaining({ upsert: false }));
}, 10000);

it('tagged file already there on the FIRST try (not ours) → error, nothing overwritten', async () => {
  mockUpload.mockResolvedValueOnce(EXISTS);
  await expect(uploadSignature('lease-1', 'tenant', SIG, '123')).rejects.toThrow(/already exists/);
  expect(mockUpload).toHaveBeenCalledTimes(1);
});
