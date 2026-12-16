#!/usr/bin/env bash
# Retry only transient dependency-download failures. Keep Gradle/Rust outputs and
# downloaded artifacts between attempts; never clean caches or refresh dependencies.
# Usage: bash retry-gradle-network.sh /path/to/build.log command [arguments...]
set -euo pipefail
if (( $# < 2 )); then
  echo 'Usage: retry-gradle-network.sh LOG COMMAND [ARGUMENTS...]' >&2
  exit 2
fi
log=$1
shift
mkdir -p "$(dirname "$log")"
: > "$log"
for attempt in 1 2 3; do
  attempt_log="${log%.log}-attempt-${attempt}.log"
  echo "Build/download attempt $attempt of 3"
  if "$@" > "$attempt_log" 2>&1; then
    cat "$attempt_log" >> "$log"
    tail -n 30 "$attempt_log"
    exit 0
  else
    status=$?
  fi
  printf '\n--- Attempt %s failed (exit %s) ---\n' "$attempt" "$status" >> "$log"
  cat "$attempt_log" >> "$log"
  tail -n 80 "$attempt_log"
  # Match transport errors rather than generic 'Could not resolve', which also
  # covers missing versions and bad repository configuration (not transient).
  if (( status == 130 || status == 143 )); then exit "$status"; fi
  if (( attempt == 3 )) || ! grep -Eiq \
    '(status code|HTTP(/[0-9.]+)?|response code)[ :]+(429|502|503|504)([^0-9]|$)|Too Many Requests|Read timed out|Connect timed out|Connection timed out|Connection reset|Temporary failure in name resolution|Remote host terminated the handshake|repo\.(maven\.apache\.org|maven\.org).*timed out' \
    "$attempt_log"; then
    exit "$status"
  fi
  delay=$((30 * 3 ** (attempt - 1)))
  echo "Transient repository/network failure; retrying in ${delay}s with existing caches."
  sleep "$delay"
done
