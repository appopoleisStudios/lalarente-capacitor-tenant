#!/usr/bin/env node
/**
 * E2E only (CT7-086): after lifecycle-05 both parties have signed the lease on
 * LC_PROPERTY_ID; its application must now be 'lease_signed'. Without the
 * database trigger it stayed 'lease_offered', and the tenant was told to sign
 * a lease they had already signed. Read as the owner, through RLS.
 */
import { login, get } from './fixture-api.mjs';

const PROPERTY = process.env.LC_PROPERTY_ID;
if (!PROPERTY) throw new Error('LC_PROPERTY_ID is required');

const owner = await login('OWNER');
const [lease] = await get(
  owner,
  `leases?select=id,application_id,owner_signed_at,tenant_signed_at&property_id=eq.${PROPERTY}` +
    '&order=created_at.desc&limit=1'
);
if (!lease?.owner_signed_at || !lease?.tenant_signed_at) {
  throw new Error('the newest lease on the property is not signed by both parties');
}
if (!lease.application_id) throw new Error('the newest lease has no application');
const [app] = await get(owner, `rental_applications?select=status&id=eq.${lease.application_id}`);
if (app?.status !== 'lease_signed') {
  console.error(`✗ CT7-086 application after both signatures: ${app?.status} (expected lease_signed)`);
  process.exit(1);
}
console.log('✓ CT7-086 application after both signatures: lease_signed');
