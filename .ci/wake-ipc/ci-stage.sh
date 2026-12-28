#!/usr/bin/env bash
set -Eeuo pipefail
STAGE="${1:?stage is required}"
WAKE_STAGE="$STAGE"
WAKE_DIR="${WAKE_DIR:-${RUNNER_TEMP:-/tmp}/wake-ipc-ci}"
BASELINE_SHA="${BASELINE_SHA:-6bd2c624abb30316cad751362abb8ba86b2e0a7c}"
BASELINE_ROOT="${GITHUB_WORKSPACE:?}/baseline"
APP_ROOT="$BASELINE_ROOT/jarvis-studio-gui/src-tauri/gen/android/app"
mkdir -p "$WAKE_DIR"
exec > >(tee -a "$WAKE_DIR/ci.log") 2>&1
PS4='+ ${BASH_SOURCE[0]}:${LINENO}: '
set -x
on_error() {
  local rc=$? cmd="$BASH_COMMAND" source="${BASH_SOURCE[1]:-${BASH_SOURCE[0]}}" line="${BASH_LINENO[0]:-${LINENO}}" stage="${WAKE_STAGE:-unknown}"
  trap - ERR
  local msg="stage=$stage exit_code=$rc source=$source line=$line command=$cmd"
  printf '::error title=Wake IPC CI failure::%s\n' "$msg"
  printf '\n### CI failure\n\n- Stage: `%s`\n- Exit code: `%s`\n- Source: `%s:%s`\n- Exact command: `%s`\n' "$stage" "$rc" "$source" "$line" "$cmd" >> "$GITHUB_STEP_SUMMARY"
  printf '%s\n' "$msg" | tee -a "$WAKE_DIR/failure.txt"
  exit "$rc"
}
trap on_error ERR

case "$STAGE" in
  preflight)
    command -v node; node --version
    command -v npm; npm --version
    command -v java; java -version
    command -v cargo; cargo --version
    command -v rustc; rustc --version
    command -v python3; python3 --version
    test -f "$ANDROID_HOME/platforms/android-34/android.jar"
    test -n "${ANDROID_NDK_LATEST_HOME:-${ANDROID_NDK_HOME:-}}"
    printf 'baseline_sha=%s\nharness_sha=%s\n' "$BASELINE_SHA" "${HARNESS_SHA:-unknown}"
    ;;
  overlay)
    test "$(git -C "$BASELINE_ROOT" rev-parse HEAD)" = "$BASELINE_SHA"
    mkdir -p "$BASELINE_ROOT/.ci/wake-ipc" "$BASELINE_ROOT/jarvis-studio-gui/src/__ci_wake_ipc" "$APP_ROOT/src/androidTest/java/com/arvo/app"
    cp "$GITHUB_WORKSPACE/.ci/wake-ipc/driver.js" "$BASELINE_ROOT/jarvis-studio-gui/src/__ci_wake_ipc/driver.js"
    cp "$GITHUB_WORKSPACE/.ci/wake-ipc/WakeIpcInstrumentation.kt" "$APP_ROOT/src/androidTest/java/com/arvo/app/WakeIpcInstrumentation.kt"
    cp "$GITHUB_WORKSPACE/.ci/wake-ipc/driver.js" "$BASELINE_ROOT/.ci/wake-ipc/driver.js"
    python3 - <<'PY'
from pathlib import Path
p=Path('baseline/jarvis-studio-gui/src/main.jsx')
s=p.read_text()
anchor='import App from "./App";'
assert s.count(anchor)==1
p.write_text(s.replace(anchor, anchor+'\nimport "./__ci_wake_ipc/driver.js";', 1))
g=Path('baseline/jarvis-studio-gui/src-tauri/gen/android/app/build.gradle.kts')
text=g.read_text()
text=text.replace('applicationId = "com.arvo.app"', 'applicationId = "com.arvo.app"\n        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"', 1)
text=text.replace('dependencies {', 'dependencies {\n    androidTestImplementation("androidx.test:runner:1.6.2")\n    androidTestImplementation("androidx.test:rules:1.6.1")\n    androidTestImplementation("androidx.test.ext:junit:1.2.1")\n    androidTestImplementation("junit:junit:4.13.2")', 1)
g.write_text(text)
PY
    test -f "$APP_ROOT/src/androidTest/java/com/arvo/app/WakeIpcInstrumentation.kt"
    ;;
  kvm)
    echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
    sudo udevadm control --reload-rules
    sudo udevadm trigger --name-match=kvm
    ;;
  dependencies)
    cd "$BASELINE_ROOT"
    python3 scripts/prepare-persian-wake.py 2>&1 | tee -a "$WAKE_DIR/dependency-output.log"
    cd "$BASELINE_ROOT/jarvis-studio-gui"
    npm ci 2>&1 | tee -a "$WAKE_DIR/dependency-output.log"
    ;;
  build)
    cd "$BASELINE_ROOT/jarvis-studio-gui"
    npx tauri android build --debug --apk --target x86_64 2>&1 | tee -a "$WAKE_DIR/gradle-output.log"
    cd src-tauri/gen/android
    ./gradlew :app:assembleDebugAndroidTest 2>&1 | tee -a "$WAKE_DIR/gradle-output.log"
    find app/build/outputs/apk -type f -name '*.apk' -print | tee -a "$WAKE_DIR/apk-paths.txt"
    ;;
  install)
    app_apk=$(find "$APP_ROOT/build/outputs/apk" -type f -name '*.apk' ! -path '*/androidTest/*' | sort | head -n 1)
    test_apk=$(find "$APP_ROOT/build/outputs/apk" -type f -path '*/androidTest/*' -name '*.apk' | sort | head -n 1)
    test -s "$app_apk"
    test -s "$test_apk"
    adb install -r "$app_apk" 2>&1 | tee -a "$WAKE_DIR/install-output.log"
    adb install -r "$test_apk" 2>&1 | tee -a "$WAKE_DIR/install-output.log"
    ;;
  launch)
    app_apk=$(find "$APP_ROOT/build/outputs/apk" -type f -name '*.apk' ! -path '*/androidTest/*' | sort | head -n 1)
    test_apk=$(find "$APP_ROOT/build/outputs/apk" -type f -path '*/androidTest/*' -name '*.apk' | sort | head -n 1)
    test -s "$app_apk"
    test -s "$test_apk"
    adb install -r "$app_apk" 2>&1 | tee -a "$WAKE_DIR/instrumentation-output.log"
    adb install -r "$test_apk" 2>&1 | tee -a "$WAKE_DIR/instrumentation-output.log"
    adb shell am instrument -w -r -e class com.arvo.app.WakeIpcInstrumentation#realWebViewTauriPollAndWakeListenerHandoff com.arvo.app.test/androidx.test.runner.AndroidJUnitRunner 2>&1 | tee -a "$WAKE_DIR/instrumentation-output.log"
    ;;
  collect)
    mkdir -p "$WAKE_DIR/results"
    find "$WAKE_DIR" -maxdepth 3 -type f -print | sort | tee "$WAKE_DIR/results/file-list.txt"
    ;;
  *) echo "Unknown stage: $STAGE" >&2; exit 64 ;;
esac
