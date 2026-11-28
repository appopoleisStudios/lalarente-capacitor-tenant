/**
 * CT7-076: which rental applications are still "open" — the same rule as the
 * database's unique index idx_rental_applications_unique_active
 * (supabase/migrations/20261113000004_rental_applications_unique_active_fix.sql):
 * a tenant can have only one open application per property, and every status
 * except these closed ones counts as open (incl. approved, lease_offered,
 * holding-deposit states). The app must use this same rule, or it offers
 * "Apply Now" and the database then refuses the application.
 */
export const CLOSED_APPLICATION_STATUSES = [
  'withdrawn',
  'rejected',
  'expired',
  'cancelled',
] as const;

export function isOpenApplication(status: string | null | undefined): boolean {
  return !!status && !(CLOSED_APPLICATION_STATUSES as readonly string[]).includes(status);
}

/** Postgres unique_violation on that index: the tenant already has an open application. */
export function isDuplicateOpenApplicationError(error: { code?: string; message?: string } | null) {
  return (
    !!error &&
    (error.code === '23505' || /unique constraint/i.test(error.message ?? '')) &&
    /idx_rental_applications_unique_active/.test(error.message ?? '')
  );
}

export const DUPLICATE_APPLICATION_MESSAGE =
  'You already have an application in progress for this property. Check its status under My Applications.';
