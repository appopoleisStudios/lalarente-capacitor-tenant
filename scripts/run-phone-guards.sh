#!/usr/bin/env bash
# Release-gate Android guards on a REAL phone over USB (first used for build 16
# on a Samsung Galaxy F42, SM-E426B, Android 13).
#   DEVICE=<adb serial> scripts/run-phone-guards.sh [guard ...]
# Before: phone unlocked, USB debugging allowed. While it runs, it switches off
# autofill (Google's "Save password?" sheet covered the login screen), sets the
# display density to 420 (the emulator's usable height; the flows were written
# for it) and keeps the screen on — and restores all three on exit, Ctrl-C or
# failure. Real hardware, Samsung's Android and its WebView stay as they are.
# The full lifecycle chain isn't portable to phones yet (scroll overshoot on
# Samsung, system photo picker); it runs on the emulator.
set -u
DEVICE="${DEVICE:?set DEVICE to the phone serial (adb devices)}"
case "$DEVICE" in emulator-*) echo "✗ this is for a real phone; use run-android-guards.sh on the emulator" >&2; exit 2;; esac
cd "$(dirname "$0")/.." || exit 1
a() { adb -s "$DEVICE" shell "$@" | tr -d '\r'; }
[ "$(adb -s "$DEVICE" get-state 2>/dev/null)" = device ] || { echo "✗ $DEVICE not connected/authorised" >&2; exit 1; }
AF="$(a settings get secure autofill_service)" || exit 1
DEN="$(a wm density | awk -F': ' '/Override/{print $2}')"
SO="$(a settings get global stay_on_while_plugged_in)" || exit 1
restore() {
  if [ -n "$AF" ] && [ "$AF" != null ]; then a settings put secure autofill_service "$AF"; else a settings delete secure autofill_service >/dev/null; fi
  if [ -n "$DEN" ]; then a wm density "$DEN"; else a wm density reset; fi
  a settings put global stay_on_while_plugged_in "${SO:-0}"
  echo "restored: autofill=$(a settings get secure autofill_service | cut -c1-30) $(a wm density | tr '\n' ' ')"
}
trap restore EXIT
trap 'exit 130' INT TERM
a settings put secure autofill_service null
a wm density 420
a svc power stayon usb
DEVICE="$DEVICE" scripts/run-android-guards.sh "$@"
