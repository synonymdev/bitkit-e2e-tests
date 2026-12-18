#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  android|ios) ;;
  *)
    echo 'Usage: ./scripts/run-usdt-e2e.sh {android|ios}' >&2
    exit 2
    ;;
esac

cd "$(dirname "$0")/.."
eval "$(./scripts/usdt-fixture env)"
curl --fail --silent --show-error --max-time 5 "${USDT_RPC_URL%/v1/usdt/*}/healthz" >/dev/null

# Start fresh wallets on every attempt, including on a reused runner.
exec env -u CI BITKIT_LOCAL_USDT=1 BACKEND="${BACKEND:-regtest}" "./ci_run_$1.sh" \
  --spec ./test/specs/usdt.e2e.ts --mochaOpts.grep '@usdt_[12]'
