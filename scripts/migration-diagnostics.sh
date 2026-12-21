#!/usr/bin/env bash
# A native migration requires PREVIOUS_NATIVE_APP_PATH. Treat the entire session
# as private unless the wrapper received exactly one known, isolated job.
# A failed restore can leave recovery words on screen across test boundaries.
unset MIGRATION_DIAGNOSTICS
# WDIO loads dotenv/config before the test config. Check the same effective
# environment before collectors start. Never source .env as shell code.
native_source=present
if [[ -z "${PREVIOUS_NATIVE_APP_PATH:-}" ]]; then
  if node "$(dirname "${BASH_SOURCE[0]}")/migration-source.mjs" "$@" >/dev/null; then
    native_source=absent
  elif [[ $? -ne 42 ]]; then
    echo "Could not determine whether native migration diagnostics are safe" >&2
    return 1
  fi
fi
if [[ "$native_source" != absent || "$*" == *migration-pubky* || "$*" == *migration_native_pubky* ]]; then
  export MIGRATION_DIAGNOSTICS=private
  if [[ $# -eq 2 && "$1" == "--mochaOpts.grep" ]]; then
    case "$2" in
      @migration_native_upgrade|@migration_native_restore|@migration_native_pubky_upgrade)
        export MIGRATION_DIAGNOSTICS=isolated ;;
    esac
  fi
fi
unset native_source
