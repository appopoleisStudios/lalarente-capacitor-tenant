// CT7-075: a tenant save writes its own file, so a later save can't replace
// the image of a signature already recorded on the lease.
import { signatureFilePath } from '../storageService';

it('untagged (owner, inspections): the shared per-party file, as before', () => {
  expect(signatureFilePath('lease-1', 'owner')).toBe('lease-1/owner.png');
});

it('tagged: one file per save, same folder (storage rules check the folder)', () => {
  expect(signatureFilePath('lease-1', 'tenant', '1795870000123')).toBe(
    'lease-1/tenant-1795870000123.png'
  );
});
