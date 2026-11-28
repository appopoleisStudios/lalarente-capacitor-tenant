/**
 * CT7-076 (client, build 15): the property screen offered "Apply Now" for a
 * property where the tenant's application was 'lease_offered', and the
 * database then refused with a raw "duplicate key value violates unique
 * constraint idx_rental_applications_unique_active". The app must use the
 * database's own rule for "open application".
 */
import fs from 'fs';
import path from 'path';
import {
  CLOSED_APPLICATION_STATUSES,
  isOpenApplication,
  isDuplicateOpenApplicationError,
  DUPLICATE_APPLICATION_MESSAGE,
} from '../utils/openApplication';

const MIGRATIONS = path.resolve(__dirname, '../../../../supabase/migrations');

/** The NOT IN (...) list of the latest migration that (re)creates the index. */
function closedStatusesInDatabase(): string[] {
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let latest: string[] | null = null;
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
    const m = sql.match(
      /CREATE UNIQUE INDEX[^;]*idx_rental_applications_unique_active[^;]*status NOT IN \(([^)]*)\)/i
    );
    if (m) latest = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  }
  if (!latest)
    throw new Error('index idx_rental_applications_unique_active not found in migrations');
  return latest;
}

it('uses exactly the closed statuses of the database index', () => {
  expect([...CLOSED_APPLICATION_STATUSES].sort()).toEqual(closedStatusesInDatabase().sort());
});

it.each([
  'lease_offered',
  'approved',
  'submitted',
  'under_review',
  'draft',
  'holding_deposit_paid',
])('%s is open — blocks a new application', (status) =>
  expect(isOpenApplication(status)).toBe(true)
);

it.each(['withdrawn', 'rejected', 'expired', 'cancelled'])(
  '%s is closed — allows a new application',
  (status) => expect(isOpenApplication(status)).toBe(false)
);

it('no application → not open', () => {
  expect(isOpenApplication(null)).toBe(false);
  expect(isOpenApplication(undefined)).toBe(false);
});

it("recognises the database's refusal and never shows its raw text", () => {
  const raw = {
    code: '23505',
    message:
      'duplicate key value violates unique constraint "idx_rental_applications_unique_active"',
  };
  expect(isDuplicateOpenApplicationError(raw)).toBe(true);
  expect(isDuplicateOpenApplicationError({ code: '23505', message: 'other_index' })).toBe(false);
  expect(isDuplicateOpenApplicationError(null)).toBe(false);
  expect(DUPLICATE_APPLICATION_MESSAGE).not.toMatch(/duplicate key|constraint|idx_/);
});
