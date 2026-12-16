#!/usr/bin/env bash
# CI-only; captures the emulator's own output even if adb never connects.
set -euo pipefail
mode="$1"
out=audio-lab/artifacts
mkdir -p "$out"
emu="$ANDROID_HOME/emulator/emulator"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
export ANDROID_AVD_HOME="$RUNNER_TEMP/arvo-avd" ANDROID_USER_HOME="$RUNNER_TEMP/arvo-user"
mkdir -p "$ANDROID_AVD_HOME" "$ANDROID_USER_HOME"
cleanup() {
  rc=$?
  set +e
  if [ -n "${pid:-}" ]; then kill "$pid" 2>/dev/null || true; fi
  timeout 10 adb logcat -d > "$out/logcat-full.txt" 2>/dev/null || true
  timeout 10 adb logcat -b crash -d > "$out/logcat-crash.txt" 2>/dev/null || true
  timeout 10 adb shell dumpsys activity exit-info org.arvo.audiolab > "$out/exit-info.txt" 2>/dev/null || true
  if [ "$rc" -ne 0 ] && [ -f "$out/emulator.log" ]; then
    echo "::notice::EMULATOR_LOG_BASE64_$(echo "$mode" | tr '[:lower:]' '[:upper:]')=$(grep -Ev "^DEBUG" "$out/emulator.log" | tail -25 | head -c 4000 | base64 -w0)"
  fi
  echo "::notice::EMULATOR $mode final_status=$rc"
  if [ "$rc" -ne 0 ]; then
    for file in environment.txt avdmanager.log emulator.log instrumentation-smoke.txt; do
      if [ -f "$out/$file" ]; then tail -60 "$out/$file" | while IFS= read -r line; do echo "::notice::EMULATOR $mode $file ${line//%/%25}"; done; fi
    done
  fi
  exit "$rc"
}
trap cleanup EXIT
{
  uname -a; lscpu; free -m; df -h "$ANDROID_HOME"; ls -l /dev/kvm || true
  "$emu" -version; "$emu" -accel-check || true
  python3 - <<'PY'
import fcntl,os
try:
    f=os.open('/dev/kvm',os.O_RDWR)
    print('KVM API version:',fcntl.ioctl(f,0xAE00,0))
    vm=fcntl.ioctl(f,0xAE01,0); print('KVM_CREATE_VM fd:',vm); os.close(vm); os.close(f)
except OSError as e: print('KVM ioctl error:',repr(e))
PY
} > "$out/environment.txt" 2>&1
while IFS= read -r line; do case "$line" in *KVM*|*kvm*|*accel*) echo "::notice::EMULATOR $mode ${line//%/%25}";; esac; done < "$out/environment.txt"
image="${LAB_SYSTEM_IMAGE:-system-images;android-29;default;x86_64}"
if ! timeout 120 avdmanager create avd --force -n arvo-ci -k "$image" > "$out/avdmanager.log" 2>&1 <<< 'no'; then
  echo "::error::AVD creation failed; exact log base64=$(base64 -w0 "$out/avdmanager.log")"
  exit 1
fi
# Document the requested size. Emulator 37 may raise this to its 6 GiB
# minimum; the CI job separately frees space on its disposable runner.
sed -i '/^disk.dataPartition.size=/d' "$ANDROID_AVD_HOME/arvo-ci.avd/config.ini"
echo 'disk.dataPartition.size=2048M' >> "$ANDROID_AVD_HOME/arvo-ci.avd/config.ini"
cat "$ANDROID_AVD_HOME/arvo-ci.avd/config.ini" > "$out/avd-config.txt"
accel=on
if [ "$mode" = tcg ]; then export ANDROID_I_WANT_MY_TCG=yes; accel=off; fi
start=$(date +%s)
"$emu" -verbose -no-metrics -avd arvo-ci -no-window -noaudio -no-snapshot -no-boot-anim -gpu swiftshader_indirect -memory 2048 -cores 2 -accel "$accel" > "$out/emulator.log" 2>&1 &
pid=$!
ready=false
deadline=$((start+480))
while [ "$(date +%s)" -lt "$deadline" ]; do
  if ! kill -0 "$pid" 2>/dev/null; then
    set +e; wait "$pid"; process_status=$?; set -e
    echo "::error::EMULATOR $mode process exited before boot: status=$process_status"
    exit 1
  fi
  state=$(timeout 4 adb -s emulator-5554 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)
  if [ "$state" = 1 ]; then ready=true; break; fi
  sleep 5
done
if [ "$ready" != true ]; then echo "::error::EMULATOR $mode timed out before Android boot"; exit 1; fi
echo "::notice::EMULATOR $mode boot_seconds=$(($(date +%s)-start))"
timeout 20 adb -s emulator-5554 shell getprop > "$out/android-properties.txt"
timeout 20 adb -s emulator-5554 shell getprop ro.product.cpu.abilist > "$out/system-abilist.txt"
timeout 120 adb -s emulator-5554 install -r "${LAB_APP_APK:-audio-lab/app/build/outputs/apk/debug/app-debug.apk}"
timeout 120 adb -s emulator-5554 install -r "${LAB_TEST_APK:-audio-lab/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk}"
timeout 20 adb -s emulator-5554 shell dumpsys package org.arvo.audiolab > "$out/installed-package.txt"
timeout 15 adb -s emulator-5554 logcat -c
pkg=org.arvo.audiolab.NativeWhisperDeviceTest
classes="${pkg}#test01Persian,${pkg}#test02English,${pkg}#test05CancelledBeforeDecode,${pkg}#test07MissingModelIsReported,${pkg}#test08CancelDuringNativeDecode,${pkg}#test09InstalledModelAndNativeInitialization"
expected=6
if [ "${LAB_SMOKE_ONLY:-0}" = 1 ]; then
  classes="${pkg}#test01Persian,${pkg}#test02English,${pkg}#test09InstalledModelAndNativeInitialization"
  expected=3
fi
set +e
timeout 900 adb -s emulator-5554 shell am instrument -w -e class "$classes" org.arvo.audiolab.test/android.test.InstrumentationTestRunner > "$out/instrumentation-smoke.txt" 2>&1
smoke=$?
set -e
timeout 15 adb -s emulator-5554 logcat -d -s ARVO_DEVICE_TEST:I '*:S' > "$out/smoke-logcat.txt" || true
echo "::notice::SMOKE_INSTRUMENTATION_BASE64=$(head -c 5000 "$out/instrumentation-smoke.txt" | base64 -w0)"
echo "::notice::SMOKE_DEVICE_LOG_BASE64=$(head -c 5000 "$out/smoke-logcat.txt" | base64 -w0)"
while IFS= read -r line; do echo "::notice::ANDROID $mode ${line//%/%25}"; done < "$out/instrumentation-smoke.txt"
while IFS= read -r line; do echo "::notice::ANDROID $mode ${line//%/%25}"; done < "$out/smoke-logcat.txt"
if [ "$smoke" -ne 0 ] || ! grep -q "^OK ($expected tests)" "$out/instrumentation-smoke.txt"; then echo "::error::ANDROID $mode smoke tests failed or timed out ($smoke)"; exit 1; fi
if [ "${LAB_SMOKE_ONLY:-0}" = 1 ]; then exit 0; fi
timeout 15 adb -s emulator-5554 logcat -c
set +e
timeout 7800 adb -s emulator-5554 shell am instrument -w -e class "${pkg}#test06Sequential" org.arvo.audiolab.test/android.test.InstrumentationTestRunner > "$out/instrumentation-stress.txt" 2>&1
stress=$?
set -e
timeout 15 adb -s emulator-5554 logcat -d -s ARVO_DEVICE_TEST:I '*:S' > "$out/stress-logcat.txt" || true
echo "::notice::STRESS_INSTRUMENTATION_BASE64=$(head -c 3000 "$out/instrumentation-stress.txt" | base64 -w0)"
echo "::notice::STRESS_PROGRESS_BASE64=$(grep -E 'sequential_completed=|sequential=100' "$out/stress-logcat.txt" | tail -3 | base64 -w0 || true)"
while IFS= read -r line; do echo "::notice::ANDROID $mode ${line//%/%25}"; done < "$out/instrumentation-stress.txt"
while IFS= read -r line; do echo "::notice::ANDROID $mode ${line//%/%25}"; done < "$out/stress-logcat.txt"
progress=$(grep -oE 'sequential_completed=[0-9]+' "$out/stress-logcat.txt" | tail -1 || true)
if [ -z "$progress" ]; then progress="sequential_completed=unknown_no_progress_log"; fi
if [ "$stress" -ne 0 ] || ! grep -q '^OK (1 test)' "$out/instrumentation-stress.txt"; then echo "::error::ANDROID $mode stress failed or timed out ($stress); $progress"; exit 1; fi
echo "::notice::ANDROID $mode stress passed; $progress"
