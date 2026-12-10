#!/usr/bin/env bash
# Android regression guards — release gate step 4 (CLAUDE.md).
# Runs every client-reported-bug guard flow on the Android emulator against the
# INSTALLED release APK. Each flow starts from a cleared app (signed out).
# Usage: scripts/run-android-guards.sh            (DEVICE defaults to emulator-5554)
# Add new guards to GUARDS below; a guard needing fixture data gets a setup
# step in run_guard().
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
set -a; source .maestro/.env; set +a
DEVICE="${DEVICE:-emulator-5554}"
# Fixture property (same default as run-lifecycle-e2e.sh); the owner sheets
# guard opens its Property Taxes screen.
: "${LC_PROPERTY_ID:=c0e92ae5-da5e-4222-b8d3-ba623247cd1c}"
OUT=".maestro/android-guards-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"
# 3-button navigation: the tallest nav bar, so anything drawn under it fails.
adb -s "$DEVICE" shell cmd overlay enable com.android.internal.systemui.navbar.threebutton >/dev/null 2>&1
sleep 2
if [[ "$(adb -s "$DEVICE" shell settings get secure navigation_mode | tr -d '\r')" != 0 ]]; then
  echo "✗ could not switch $DEVICE to 3-button navigation — guards would not catch nav-bar overlap" >&2
  exit 1
fi
echo "⚠ clears the app and resets the lifecycle fixture — don't run during a lifecycle run"

GUARDS=(
  tenant-tabbar-guard        # 5 canonical tenant tabs, no Vendor Payments tab
  vendor-tabbar-guard        # 6 canonical vendor tabs, no Contracts tab
  android-lease-sign-guard   # CT7-043: tenant + owner can sign on Android
  android-keyboard-forms-guard  # CT7-047: keyboard never covers pop-up form fields/buttons
  android-sheets-owner       # CT7-046: owner bottom sheets clear of the nav bar
  android-sheets-tenant      # CT7-046: tenant bottom sheets clear of the nav bar
  android-sheets-vendor      # CT7-046: vendor bottom sheets clear of the nav bar
  slow:android-lease-sign-guard  # CT7-077: signing on a slow phone (pad opens late)
  ct7-027-add-property-address-search  # CT7-027: Google address search fills the address
  gate-smoke                 # release gate step 4: every role's dashboard; sign-out → sign-in
  ct7-067-role-switch        # CT7-067: tenant after vendor sign-out sees their own dashboard (6×)
)
# Run only the named guards: scripts/run-android-guards.sh android-lease-sign-guard
[[ $# -gt 0 ]] && GUARDS=("$@")

# CT7-077: a "slow:" guard runs with every animation 10x slower, so pop-ups are
# still opening when their content loads — as on a slower phone (Navin's
# Samsung). The emulator alone finishes first and hid the bug.
ANIM_KEYS=(window_animation_scale transition_animation_scale animator_duration_scale)
ANIM_SAVED=()
set_animation_scale() {
  local k
  for k in "${ANIM_KEYS[@]}"; do
    adb -s "$DEVICE" shell settings put global "$k" "$1" >/dev/null 2>&1 || return 1
  done
}
# Reads all three first; nothing is saved (and the caller must not slow the
# device) unless every read succeeded. "null" = not set: restored by deleting.
save_animation_scales() {
  local k v snapshot=()
  # an earlier snapshot not yet restored is the device's real setting: keep it
  [[ ${#ANIM_SAVED[@]} -gt 0 ]] && return 1
  for k in "${ANIM_KEYS[@]}"; do
    v="$(adb -s "$DEVICE" shell settings get global "$k" 2>/dev/null)" || return 1
    v="${v//$'\r'/}"
    [[ -z "$v" ]] && return 1
    snapshot+=("$v")
  done
  ANIM_SAVED=("${snapshot[@]}")
}
# Puts back the values saved before slowing down — also after a failure or Ctrl-C.
restore_animation_scales() {
  local i ok=0
  [[ ${#ANIM_SAVED[@]} -eq ${#ANIM_KEYS[@]} ]] || return 0
  for i in "${!ANIM_KEYS[@]}"; do
    if [[ "${ANIM_SAVED[$i]}" == null ]]; then
      adb -s "$DEVICE" shell settings delete global "${ANIM_KEYS[$i]}" >/dev/null 2>&1 || ok=1
    else
      adb -s "$DEVICE" shell settings put global "${ANIM_KEYS[$i]}" "${ANIM_SAVED[$i]}" >/dev/null 2>&1 || ok=1
    fi
  done
  [[ $ok == 0 ]] && ANIM_SAVED=()
  return $ok
}
trap 'restore_animation_scales || echo "⚠ could not restore animation speed on $DEVICE" >&2' EXIT
trap 'exit 130' INT TERM

run_guard() {
  local name="$1" extra=() status=0
  # Clean start: a failed clear would test a stale session, so fail the guard.
  adb -s "$DEVICE" shell pm clear com.lalarente.app 2>&1 | grep -q Success \
    || { echo "✗ $name: could not clear app data" >&2; return 1; }
  # Setup failures still go through the fixture reset below (a half-done setup
  # can leave a lease, application or deposit behind for the next guard).
  if [[ "$name" == android-lease-sign-guard ]]; then
    local lease_id
    if node scripts/reset-lifecycle-fixture.mjs --apply >/dev/null \
      && lease_id="$(node scripts/seed-sign-guard-lease.mjs)"; then
      extra=(--env LEASE_ID="$lease_id")
    else
      echo "✗ $name: setup (seed lease) failed" >&2; status=1
    fi
  fi
  if [[ "$name" == android-keyboard-forms-guard ]]; then
    # Its owner part needs a SUBMITTED application with no holding deposit
    # yet (Reject prompt + deposit dialog); without one the guard tested
    # nothing (build 14 gate). lifecycle-03a would also request the deposit.
    if ! { node scripts/reset-lifecycle-fixture.mjs --apply >/dev/null \
      && scripts/run-lifecycle-e2e.sh lifecycle-01-search-property lifecycle-02a-viewing-approve \
        script:scripts/e2e/viewing-happened.mjs lifecycle-02d-viewing-complete \
        setup-application-submitted > "$OUT/$name-setup.log" 2>&1; }; then
      echo "✗ $name: setup (lifecycle 01 → 02d + submit) failed — see $OUT/$name-setup.log" >&2
      status=1
    fi
    adb -s "$DEVICE" shell pm clear com.lalarente.app >/dev/null 2>&1
  fi
  if [[ "$name" == gate-smoke || "$name" == ct7-067-role-switch ]]; then
    # Each dashboard must show its account's name (only the loaded dashboard
    # has it), so the flows get the names from the database.
    local rows n
    # SQL string literal: a ' inside is doubled
    sql_str() { local q="'"; printf "'%s'" "${1//$q/$q$q}"; }
    if rows="$(scripts/e2e-db.sh "select email, full_name from profiles where email in ($(sql_str "$OWNER_EMAIL"),$(sql_str "$TENANT_EMAIL"),$(sql_str "${VENDOR_EMAIL:-}"))")"; then
      for n in OWNER TENANT VENDOR; do
        local em="${n}_EMAIL" v
        v="$(jq -r --arg e "${!em:-}" '.[]? | select(.email == $e) | .full_name // empty' <<<"$rows" 2>/dev/null)"
        [[ -n "$v" ]] || { echo "✗ $name: no profile name for the $n account" >&2; status=1; }
        extra+=(--env "${n}_NAME=$v")
      done
    else
      echo "✗ $name: could not read the account names" >&2; status=1
    fi
  fi
  if [[ $status == 0 ]]; then
    ( cd "$OUT" && maestro --device "$DEVICE" test "$ROOT/.maestro/flows/$name.yaml" \
        --env TENANT_EMAIL="$TENANT_EMAIL" --env TENANT_PASSWORD="$TENANT_PASSWORD" \
        --env OWNER_EMAIL="$OWNER_EMAIL" --env OWNER_PASSWORD="$OWNER_PASSWORD" \
        --env VENDOR_EMAIL="${VENDOR_EMAIL:-}" --env VENDOR_PASSWORD="${VENDOR_PASSWORD:-}" \
        --env LC_PROPERTY_ID="$LC_PROPERTY_ID" \
        ${extra[@]+"${extra[@]}"} > "$name.log" 2>&1 )
    status=$?
  fi
  if [[ "$name" == android-lease-sign-guard || "$name" == android-keyboard-forms-guard ]]; then
    # A failed cleanup leaves fixture data behind: that fails the guard.
    if ! node scripts/reset-lifecycle-fixture.mjs --apply > "$OUT/$name-reset.log" 2>&1; then
      echo "✗ $name: fixture reset failed — see $OUT/$name-reset.log" >&2
      return 1
    fi
  fi
  return $status
}

PASS=(); FAIL=()
for g in "${GUARDS[@]}"; do
  if [[ "$g" == slow:* ]]; then
    if ! save_animation_scales; then
      echo "✗ $g: could not read the animation settings (or an earlier slow guard's are not restored yet) — not slowing the device" >&2
      FAIL+=("$g"); continue
    fi
    if ! set_animation_scale 10; then
      echo "✗ $g: could not slow the animations" >&2; FAIL+=("$g")
      restore_animation_scales || echo "⚠ could not restore animation speed on $DEVICE" >&2
      continue
    fi
    if run_guard "${g#slow:}"; then PASS+=("$g"); else FAIL+=("$g"); fi
    restore_animation_scales || echo "⚠ could not restore animation speed on $DEVICE" >&2
    continue
  fi
  if run_guard "$g"; then PASS+=("$g"); else FAIL+=("$g"); fi
done
echo "Passed (${#PASS[@]}): ${PASS[*]:-}"
echo "Failed (${#FAIL[@]}): ${FAIL[*]:-}"
echo "Logs: $OUT"
exit ${#FAIL[@]}
