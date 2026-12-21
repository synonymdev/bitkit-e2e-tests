#!/usr/bin/env bash
# A native migration requires PREVIOUS_NATIVE_APP_PATH. Treat the entire session
# as private unless the wrapper received exactly one known, isolated job.
# A failed restore can leave recovery words on screen across test boundaries.
unset MIGRATION_DIAGNOSTICS
if [[ -n "${PREVIOUS_NATIVE_APP_PATH:-}" || "$*" == *migration-pubky* || "$*" == *migration_native_pubky* ]]; then
  export MIGRATION_DIAGNOSTICS=private
  if [[ $# -eq 2 && "$1" == "--mochaOpts.grep" ]]; then
    case "$2" in
      @migration_native_upgrade|@migration_native_restore|@migration_native_pubky_upgrade)
        export MIGRATION_DIAGNOSTICS=isolated ;;
    esac
  fi
fi
