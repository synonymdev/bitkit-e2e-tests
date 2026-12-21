#!/usr/bin/env bash
set -euo pipefail

# npm runs WDIO from the package root. Resolve .env there before collecting logs.
CDPATH= cd -- "$(dirname "$0")"

# Similar to ci_run_android.sh but for iOS Simulator
# - Captures iOS Simulator logs to artifacts
# - Runs e2e iOS specs via npm run e2e:ios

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

SIMULATOR_NAME="${SIMULATOR_NAME:-iPhone 17}"
SIMULATOR_OS_VERSION="${SIMULATOR_OS_VERSION:-26.0.1}"
export SIMULATOR_NAME
export SIMULATOR_OS_VERSION

ensure_booted_simulator() {
  # Check for already booted simulator
  local booted_udid
  booted_udid=$(xcrun simctl list devices booted 2>/dev/null | awk -F '[()]' -v name="$SIMULATOR_NAME" '$0 ~ name" \\("{print $2; exit}')
  if [[ -n "$booted_udid" ]]; then
    echo "$booted_udid"
    return
  fi

  # Otherwise, boot simulator
  local fallback_udid
  fallback_udid=$(xcrun simctl list devices available | awk -F '[()]' -v name="$SIMULATOR_NAME" '$0 ~ name" \\(" {print $2; exit}')
  if [[ -z "$fallback_udid" ]]; then
    echo "No booted iOS simulator and unable to locate fallback device (${SIMULATOR_NAME}*)" >&2
    exit 1
  fi

  echo "[ci_run_ios] Booting simulator ${fallback_udid}" >&2
  xcrun simctl boot "${fallback_udid}" >/dev/null 2>&1 || true
  xcrun simctl bootstatus "${fallback_udid}" -b >/dev/null 2>&1 || true

  for _ in {1..30}; do
    booted_udid=$(xcrun simctl list devices booted 2>/dev/null | awk -F '[()]' -v name="$SIMULATOR_NAME" '$0 ~ name" \\(" {print $2; exit}')
    if [[ -n "$booted_udid" ]]; then
      echo "$booted_udid"
      return
    fi
    sleep 1
  done

  echo "Simulator ${fallback_udid} did not reach Booted state" >&2
  exit 1
}

SIMULATOR_UDID="$(ensure_booted_simulator)"
export SIMULATOR_UDID
echo "[ci_run_ios] Using iOS Simulator UDID: ${SIMULATOR_UDID}" >&2
echo "[ci_run_ios] Booted device info:" >&2
xcrun simctl list devices available | awk -v id="$SIMULATOR_UDID" 'index($0, id) { print; exit }' >&2

# The restore case records its own non-sensitive stage markers.
source ./scripts/migration-diagnostics.sh
if [[ "${MIGRATION_DIAGNOSTICS:-}" == private ]]; then
  exec npm run e2e:ios -- "$@"
fi

# iOS Simulator logs
LOGFILE_SYS="$ARTIFACTS_DIR/simulator.log"
: > "$LOGFILE_SYS"

stream_ios_logs() {
  echo "[ci_run_ios] Starting iOS simulator log stream for ${SIMULATOR_UDID}" >&2
  while true; do
    local exit_code
    if xcrun simctl spawn "${SIMULATOR_UDID}" log stream --predicate 'process == "Bitkit"' --style compact --type log >> "$LOGFILE_SYS" 2>&1; then
      exit_code=0
    else
      exit_code=$?
    fi
    if [[ $exit_code -eq 0 ]]; then
      break
    fi
    echo "[ci_run_ios] log stream exited with status ${exit_code}; retrying in 1s..." >&2
    sleep 1
  done
}

stream_ios_logs &
SIM_LOG_PID=$!

cleanup() {
  local status=$?
  python3 scripts/collect-ios-diagnostics.py --output "$ARTIFACTS_DIR/attempt-end" \
    --udid "$SIMULATOR_UDID" --app-id "${APP_ID_IOS:-to.bitkit}" || true
  if ps -p "$SIM_LOG_PID" >/dev/null 2>&1; then
    kill "$SIM_LOG_PID" 2>/dev/null || true
    wait "$SIM_LOG_PID" 2>/dev/null || true
  fi
  return "$status"
}
trap cleanup EXIT INT TERM

# A cold hosted staging runner can spend the entire session deadline compiling WDA.
# Appium's downloader selects the release and architecture for the installed driver.
if [[ "${GITHUB_WORKFLOW_REF:-}" == */.github/workflows/e2e-staging.yml@* &&
  "${RUNNER_ENVIRONMENT:-}" == "github-hosted" && -n "${RUNNER_TEMP:-}" &&
  -z "${IOS_PREBUILT_WDA_PATH:-}" ]]; then
  WDA_APP="$RUNNER_TEMP/WebDriverAgentRunner-Runner.app"
  if [[ ! -x "$WDA_APP/WebDriverAgentRunner-Runner" ]]; then
    WDA_DOWNLOAD_DIR="$(mktemp -d "$RUNNER_TEMP/bitkit-wda.XXXXXX")/build"
    DOWNLOADED_WDA_APP="$WDA_DOWNLOAD_DIR/WebDriverAgentRunner-Runner.app"
    if ./node_modules/.bin/appium driver run xcuitest download-wda -- \
      --outdir="$WDA_DOWNLOAD_DIR" --kind=sim --platform=ios && \
      [[ -x "$DOWNLOADED_WDA_APP/WebDriverAgentRunner-Runner" ]]; then
      mv "$DOWNLOADED_WDA_APP" "$WDA_APP"
    fi
  fi
  if [[ -x "$WDA_APP/WebDriverAgentRunner-Runner" ]]; then
    echo "[ci_run_ios] Using prebuilt WDA at $WDA_APP"
    export IOS_PREBUILT_WDA_PATH="$WDA_APP"
  else
    echo "[ci_run_ios] Prebuilt WDA unavailable, letting Appium build it from source" >&2
  fi
fi

# Pass everything through to WDIO/Mocha for iOS
npm run e2e:ios -- "$@"
