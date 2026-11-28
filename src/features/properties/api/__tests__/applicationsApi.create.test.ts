// CT7-076: when the database refuses a second open application for the same
// property, the tenant sees a plain message — never the raw constraint text.
import { applicationsApi } from '../applicationsApi';
import { DUPLICATE_APPLICATION_MESSAGE } from '../../../tenant/utils/openApplication';

let mockInsertResult: unknown;
jest.mock('../../../../lib/supabase', () => {
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get: (_, key) =>
          key === 'then'
            ? (ok: (v: unknown) => unknown) => Promise.resolve(mockInsertResult).then(ok)
            : () => chain(),
      }
    );
  return { supabase: { from: () => chain() } };
});

const INPUT = { property_id: 'prop-96', tenant_id: 'tenant-1' } as never;

it('duplicate open application → plain message', async () => {
  mockInsertResult = {
    data: null,
    error: {
      code: '23505',
      message:
        'duplicate key value violates unique constraint "idx_rental_applications_unique_active"',
    },
  };
  await expect(applicationsApi.createApplication(INPUT)).rejects.toThrow(
    DUPLICATE_APPLICATION_MESSAGE
  );
});

it('other errors keep their message', async () => {
  mockInsertResult = { data: null, error: { code: '42501', message: 'permission denied' } };
  await expect(applicationsApi.createApplication(INPUT)).rejects.toThrow(
    'Failed to create application: permission denied'
  );
});
