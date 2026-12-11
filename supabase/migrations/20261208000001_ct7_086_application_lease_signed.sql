-- CT7-086: once both parties have signed a lease, its application moves to
-- 'lease_signed'. Nothing ever set that status: signing (leasesApi.signLease,
-- leaseExecutionService.executeLease) activates the lease and rents the
-- property but leaves the application at 'lease_offered', so since CT7-081
-- the tenant's My Applications kept saying "Your landlord has sent you a
-- lease to sign" for a lease they had already signed (Samsung, 8 Dec).
--
-- A trigger on leases covers every path that records the second signature
-- (both app code paths, edge functions, support fixes). It only moves an
-- application forward from 'approved' or 'lease_offered'; withdrawn,
-- rejected and other states are left alone. The guard trigger on
-- rental_applications only checks moves to 'approved', so this passes.
--
-- Not covered: a lease INSERTed already signed by both parties (no app path
-- does this; every path signs by UPDATE). The backfill below catches any
-- such row present at apply time.
--
-- Dry run on production (9 Dec, rolled back): live status CHECK already
-- allows 'lease_signed'; backfill moved the Dolphin application to
-- 'lease_signed'; a real tenant second-signature UPDATE (role authenticated,
-- RLS + signature guards active) moved it from 'lease_offered' to
-- 'lease_signed'.
--
-- Rollback: drop trigger trg_sync_application_lease_signed on public.leases;
--           drop function public.sync_application_lease_signed();
-- (the backfill below only moves rows forward; it is not undone)

create or replace function public.sync_application_lease_signed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.application_id is not null
     and new.owner_signed_at is not null
     and new.tenant_signed_at is not null
     and (old.owner_signed_at is null or old.tenant_signed_at is null) then
    update public.rental_applications
       set status = 'lease_signed'
     where id = new.application_id
       and status in ('approved', 'lease_offered');
  end if;
  return new;
end $$;

revoke all on function public.sync_application_lease_signed() from public, anon, authenticated;

drop trigger if exists trg_sync_application_lease_signed on public.leases;
create trigger trg_sync_application_lease_signed
  after update of owner_signed_at, tenant_signed_at on public.leases
  for each row
  execute function public.sync_application_lease_signed();

-- Existing leases signed by both parties before this migration
update public.rental_applications a
   set status = 'lease_signed'
  from public.leases l
 where l.application_id = a.id
   and l.owner_signed_at is not null
   and l.tenant_signed_at is not null
   and a.status in ('approved', 'lease_offered');
