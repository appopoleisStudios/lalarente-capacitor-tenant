#!/usr/bin/env bash
# Release-gate Android guards on a REAL phone over USB (first used for build 16
# on a Samsung Galaxy F42, SM-E426B, Android 13).
#   DEVICE=<adb serial> scripts/run-phone-guards.sh [guard ...]
# Before: phone unlocked, USB debugging allowed. While it runs, it switches off
# autofill (Google's "Save password?" sheet covered the login screen), sets the
# display density to 420 (the emulator's usable height; the flows were written
# for it), keeps the screen on, and run-android-guards.sh switches to 3-button
# navigation. All four are read first (nothing is changed unless every read
# works) and put back on exit, Ctrl-C or failure; a failed restore is reported
# and makes the script fail. Real hardware, Samsung's Android and its WebView
# stay as they are. The full lifecycle chain isn't portable to phones yet
# (scroll overshoot on Samsung, system photo picker); it runs on the emulator.
set -u
DEVICE="${DEVICE:?set DEVICE to the phone serial (adb devices)}"
case "$DEVICE" in emulator-*) echo "✗ this is for a real phone; use run-android-guards.sh on the emulator" >&2; exit 2;; esac
cd "$(dirname "$0")/.." || exit 1
# adb shell with its exit status kept (a pipe through tr would hide a failure)
a() { local out; out="$(adb -s "$DEVICE" shell "$@")" || return 1; printf '%s' "${out//$'\r'/}"; }
[ "$(adb -s "$DEVICE" get-state 2>/dev/null)" = device ] || { echo "✗ $DEVICE not connected/authorised" >&2; exit 1; }
# an emulator reached another way (e.g. adb connect localhost:5555) has another
# name; fail closed if the properties can't be read
QEMU1="$(a getprop ro.kernel.qemu)" && QEMU2="$(a getprop ro.boot.qemu)" && HW="$(a getprop ro.hardware)" \
  || { echo "✗ could not read $DEVICE's properties" >&2; exit 1; }
if [ "$QEMU1" = 1 ] || [ "$QEMU2" = 1 ] || [ "$HW" = ranchu ] || [ "$HW" = goldfish ]; then
  echo "✗ $DEVICE is an emulator; use run-android-guards.sh" >&2; exit 2
fi

# Snapshot. "null" = not set (restored by deleting it).
fail_read() { echo "✗ could not read $1 on $DEVICE — nothing changed" >&2; exit 1; }
AF="$(a settings get secure autofill_service)" && [ -n "$AF" ] || fail_read autofill
DENOUT="$(a wm density)" && [ -n "$DENOUT" ] || fail_read density
DEN="$(awk -F': ' '/Override/{print $2}' <<<"$DENOUT")" # empty = no override
SO="$(a settings get global stay_on_while_plugged_in)" && [ -n "$SO" ] || fail_read stay-awake
NAV="$(a settings get secure navigation_mode)" && [[ "$NAV" =~ ^[012]$ ]] || fail_read "navigation mode"
# the exact navigation-bar overlays that are on (the mode number alone can't
# tell apart overlays that share it, e.g. two gesture overlays)
nav_overlays() { local out; out="$(a cmd overlay list)" || return 1; awk '/^\[x\] .*navbar/{print $2}' <<<"$out" | sort; }
NAVSET="$(nav_overlays)" || fail_read "navigation overlays"

restore() {
  local bad=0
  if [ "$AF" = null ]; then a settings delete secure autofill_service >/dev/null || bad=1
  else a settings put secure autofill_service "$AF" || bad=1; fi
  if [ -n "$DEN" ]; then a wm density "$DEN" || bad=1; else a wm density reset || bad=1; fi
  # A density change rebuilds a running app's screen, after which Select
  # Photos opens nothing until the app restarts (CT7-087): don't leave the
  # phone's owner with the app in that state.
  a am force-stop com.lalarente.app || bad=1
  if [ "$SO" = null ]; then a settings delete global stay_on_while_plugged_in >/dev/null || bad=1
  else a settings put global stay_on_while_plugged_in "$SO" || bad=1; fi
  local cur p i navok=1
  if cur="$(nav_overlays)"; then
    for p in $NAVSET; do grep -qx "$p" <<<"$cur" || a cmd overlay enable "$p" >/dev/null || bad=1; done
    for p in $cur; do grep -qx "$p" <<<"$NAVSET" || a cmd overlay disable "$p" >/dev/null || bad=1; done
  else
    bad=1
  fi
  for i in 1 2 3 4 5 6 7 8 9 10; do # the switch takes a few seconds
    [ "$(nav_overlays)" = "$NAVSET" ] && [ "$(a settings get secure navigation_mode)" = "$NAV" ] \
      && { navok=0; break; }
    sleep 1
  done
  [ $navok = 0 ] || bad=1
  if [ $bad = 0 ]; then
    echo "restored: autofill, density ${DEN:-default}, stay-awake $SO, navigation mode $NAV (${NAVSET//$'\n'/ })"
  else
    echo "⚠ could not restore every setting on $DEVICE (autofill=$AF density=${DEN:-default} stay-awake=$SO navigation=$NAV) — set them back by hand" >&2
  fi
  return $bad
}
on_exit() { local st=$?; restore || st=1; exit $st; }
trap on_exit EXIT
trap 'exit 130' INT TERM
a settings put secure autofill_service null || exit 1
a wm density 420 || exit 1
a am force-stop com.lalarente.app || exit 1 # CT7-087, see restore()
a svc power stayon usb || exit 1
DEVICE="$DEVICE" scripts/run-android-guards.sh "$@"
