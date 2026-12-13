// CT7-086: once both parties sign a lease, its application must move to
// 'lease_signed'; nothing did, so the tenant was told to sign a lease they had
// already signed. Guards the migration that adds the database trigger.
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';

const dir = resolve(__dirname, '../../../../supabase/migrations');
const FN = 'public.sync_application_lease_signed';

// the last migration that (re)defines the function is the live definition
const latest = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => ({ f, code: readFileSync(resolve(dir, f), 'utf8').replace(/--.*$/gm, '') }))
  .filter(({ code }) => code.toLowerCase().includes(`create or replace function ${FN}`))
  .pop();

describe('application moves to lease_signed when the lease is signed (CT7-086)', () => {
  it('is defined by a migration', () => {
    expect(latest).toBeDefined();
  });

  const code = (latest?.code ?? '').toLowerCase().replace(/\s+/g, ' ');

  it('fires on leases when a signature is recorded', () => {
    expect(code).toMatch(
      /create trigger \w+ after update of owner_signed_at, tenant_signed_at on public\.leases for each row execute function public\.sync_application_lease_signed\(\)/
    );
  });

  it('acts only once both parties have signed', () => {
    expect(code).toContain('new.owner_signed_at is not null');
    expect(code).toContain('new.tenant_signed_at is not null');
  });

  it('moves only approved / lease_offered applications to lease_signed', () => {
    expect(code).toMatch(
      /update public\.rental_applications set status = 'lease_signed' where id = new\.application_id and status in \('approved', 'lease_offered'\)/
    );
  });

  it('runs with its own rights and a fixed search path, not callable by clients', () => {
    expect(code).toContain('security definer');
    expect(code).toContain("set search_path = ''");
    expect(code).toContain(`revoke all on function ${FN}() from public, anon, authenticated`);
  });

  it('corrects leases already signed before the fix', () => {
    expect(code).toMatch(
      /update public\.rental_applications a set status = 'lease_signed' from public\.leases l where l\.application_id = a\.id and l\.owner_signed_at is not null and l\.tenant_signed_at is not null/
    );
  });
});
