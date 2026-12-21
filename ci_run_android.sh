#!/usr/bin/env bash
set -euo pipefail

# npm runs WDIO from the package root. Resolve .env there before collecting logs.
CDPATH= cd -- "$(dirname "$0")"

ATTEMPT_DIR=""
if [[ -n "${ATTEMPT:-}" && "${ATTEMPT}" != "" ]]; then
  ATTEMPT_DIR="attempt-${ATTEMPT}"
fi

ARTIFACTS_ROOT="./artifacts"
if [[ -n "$ATTEMPT_DIR" ]]; then
  ARTIFACTS_DIR="${ARTIFACTS_ROOT}/${ATTEMPT_DIR}"
else
  ARTIFACTS_DIR="${ARTIFACTS_ROOT}"
fi

mkdir -p "${ARTIFACTS_DIR}"

# Recovery fields can appear in UiAutomator logcat and screen recordings.
source ./scripts/migration-diagnostics.sh

forward_android_fixture_ports() {
  adb reverse tcp:60001 "tcp:${ELECTRUM_PORT:-60001}"
  adb reverse "tcp:${LND_P2P_PORT:-9735}" "tcp:${LND_P2P_PORT:-9735}"
  adb reverse tcp:30001 tcp:30001
  adb reverse tcp:6288 tcp:6288
  adb reverse tcp:21325 tcp:21325
}

if [[ "${MIGRATION_DIAGNOSTICS:-}" == private ]]; then
  # A leftover migration source in .env must not disconnect local fixtures.
  if [[ "${BACKEND:-local}" == local ]]; then
    forward_android_fixture_ports
  fi
  exec npm run e2e:android -- "$@"
fi

APP_ID="${APP_ID_ANDROID:-to.bitkit.dev}"
APP_LOGS_DIR="$ARTIFACTS_DIR/app-logs"

adb logcat -c
LOGFILE="$ARTIFACTS_DIR/logcat.txt"

adb logcat -v threadtime -T 1 -b all > "$LOGFILE" &
LOGCAT_PID=$!

clear_app_logs() {
  set +e
  adb shell "run-as $APP_ID sh -c 'rm -rf files/logs && mkdir -p files/logs'"
  local status=$?
  set -e

  if [[ "$status" -ne 0 ]]; then
    echo "Could not clear app logs for $APP_ID" >&2
  fi
}

collect_app_logs() {
  rm -rf "$APP_LOGS_DIR"
  mkdir -p "$APP_LOGS_DIR"
  set +e
  adb exec-out run-as "$APP_ID" tar -cf - -C "/data/data/$APP_ID/files" logs \
    | tar -xf - -C "$APP_LOGS_DIR" 2>/dev/null
  local status=$?
  set -e

  if [[ "$status" -eq 0 ]]; then
    echo "Saved app logs to $APP_LOGS_DIR"
  else
    echo "Could not collect app logs for $APP_ID" >&2
  fi
}

cleanup() {
  kill "$LOGCAT_PID" 2>/dev/null || true
  wait "$LOGCAT_PID" 2>/dev/null || true
  collect_app_logs
}
trap cleanup EXIT INT TERM

clear_app_logs

if [[ "${BACKEND:-local}" != mainnet ]]; then
  forward_android_fixture_ports
fi
# show touches
adb shell settings put system show_touches 1

# Pass everything through to WDIO/Mocha
npm run e2e:android -- "$@"
