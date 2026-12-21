# Migration tests

The routine migration suite runs six independent cases per platform with the current baseline.

| Source                  | Restore into a clean installation | Install current app on top  |
| ----------------------- | --------------------------------- | --------------------------- |
| React Native 1.1.6      | `@migration_rn_restore`           | `@migration_rn_upgrade`     |
| Previous native release | `@migration_native_restore`       | `@migration_native_upgrade` |
| Previous native release with Pubky | `@migration_native_pubky_restore` | `@migration_native_pubky_upgrade` |

All apps and tests use remote **regtest**. The native baseline is pinned per platform in [migration-baselines.json](../config/migration-baselines.json). The app workflows retain nightly, manual, and release-PR triggers. Manual `previous_native_version` overrides the pinned tag. Routine runs do not prepare or run passphrase/legacy-address wallets.

The Pubky cases run from 3.2.0 onward. Older source overrides retain the original four cases. Each Pubky attempt creates a fresh, unfunded profile on the source app, saves both staging contacts and waits for backup. On the target, it opens the authenticated edit form and checks the original public key, display name and both contact keys. It repeats these checks after relaunch. This requires staging Pubky signup and the two public contact fixtures. These checks cover profile continuity independently of the wallet balance jobs. They do not prove private payment list delivery or withdrawal.

Archived 2.5.0 and 3.0.0 remain available as explicit `previous_native_version` overrides; advancing the default does not remove their artifacts or recorded checksums. Run different source versions sequentially on the same target branch to avoid workflow concurrency cancellation.

## Run locally

Use a dedicated emulator or simulator, with source and target apps built for regtest. Keep the current target in `aut/bitkit_e2e.apk` or `aut/Bitkit.app`.

```sh
python3 scripts/migration-matrix.py android
python3 scripts/download-migration-app.py android native 2.5.0
BACKEND=regtest PREVIOUS_NATIVE_VERSION=2.5.0 \
  PREVIOUS_NATIVE_APP_PATH="$PWD/aut/previous-native/bitkit_e2e.apk" \
  ANDROID_UDID="$MIGRATION_ANDROID_SERIAL" ANDROID_SERIAL="$MIGRATION_ANDROID_SERIAL" \
  APPIUM_PORT=4725 ANDROID_SYSTEM_PORT=8205 \
  npm run e2e:android -- --mochaOpts.grep '@migration_native_restore'
```

Set `MIGRATION_ANDROID_SERIAL` to the newly created emulator's serial. WDIO starts Appium on the selected `APPIUM_PORT`; choose free ports distinct from other active test runs. Both Android variables are required: the WDIO session uses `ANDROID_UDID`, while shell-based helpers use `ANDROID_SERIAL`.

For iOS, download with `ios native 2.5.0`, then run directly against the newly created simulator:

```sh
BACKEND=regtest PREVIOUS_NATIVE_VERSION=2.5.0 \
  PREVIOUS_NATIVE_APP_PATH="$PWD/aut/previous-native/Bitkit.app" \
  SIMULATOR_UDID="$MIGRATION_SIMULATOR_UDID" SIMULATOR_NAME="$MIGRATION_SIMULATOR_NAME" \
  SIMULATOR_OS_VERSION="$MIGRATION_IOS_VERSION" APPIUM_PORT=4727 IOS_WDA_LOCAL_PORT=8105 \
  npm run e2e:ios -- --mochaOpts.grep '@migration_native_restore'
```

Set the three `MIGRATION_*` simulator variables to that dedicated device's values. Prefer direct npm commands for isolated local runs: `ci_run_ios.sh` resolves a device by name, and `ci_run_android.sh` calls adb, so a WDIO UDID alone does not isolate those wrappers. Use `@migration_native_upgrade` for install-on-top. Native iOS creates wallets directly on iOS and never depends on Android preparation.

Download RN sources with `python3 scripts/download-migration-app.py android rn v1.1.6` (or `ios rn v1.1.6`). Android RN cases prepare their own wallets. RN iOS still needs wallets created on Android because RN iOS cannot reliably be driven through the creation flow with Appium. The reusable `migration-wallet-setup.yml` handles that in CI. The RN iOS restore case skips downloading the unused RN iOS app; its Android source provenance remains in the matching `migration-setup-logs` artifact. It verifies balances and activity but does not assert Android tag metadata because cross-platform mnemonic restore does not currently recover those tags. RN iOS install-on-top and both Android RN cases continue to verify tags.

For RN iOS local runs, prepare each wallet on the dedicated Android emulator with `BACKEND=regtest MIGRATION_SETUP_WALLET=1 ANDROID_UDID="$MIGRATION_ANDROID_SERIAL" ANDROID_SERIAL="$MIGRATION_ANDROID_SERIAL" APPIUM_PORT=4725 ANDROID_SYSTEM_PORT=8205 npm run e2e:android -- --mochaOpts.grep '@migration_setup_standard'`. Load the resulting `artifacts/migration_setup_standard.env` into the environment before running the chosen RN iOS case. Treat these files as secrets and never print the seed in diagnostics. Use a fresh setup wallet for each case and retry.

To run either Pubky case locally, use the native commands above with the corresponding Pubky tag and a supported source version in both the download and `PREVIOUS_NATIVE_VERSION`. Use a separate device for each simultaneous run. The Pubky upgrade never reveals the recovery phrase. Native migration sessions omit verbose driver logs because requests can contain recovery words.

Pubky restore and mixed native migration runs keep stage markers and omit video, screenshots, page source and raw device logs for the whole run. This also protects the screen after a failed restore. Direct native WDIO runs use the same defaults. The CI wrappers retain device diagnostics for an isolated Pubky upgrade or either isolated funded wallet job.

Funded native verification checks savings, zero spending balance, recovered activity and tags, and state after relaunch.

Source preparation verifies backup completion after funding and metadata changes. Native builds expose `AllSynced`; RN release builds require successful `Latest Backup` statuses for every expected category, including Tags and Connections when spending exists. RN checks these before exporting a wallet or installing the target.

## Retries and extended coverage

Native and Android RN cases create new wallets inside every test attempt. iOS RN has two Android preparation jobs in routine runs, one for restore and one for upgrade. Each prepares **three independent wallets**, one per possible consumer attempt, with up to three setup attempts per wallet. This costs extra setup time but prevents a partial migration from modifying the backup used by its *in-run* mocha retry. Setup completion markers include the wallet number.

The `migration-env_${version}_${scenario}` artifact name is stable across workflow run attempts (`overwrite: true` on upload). That lets **Re-run failed jobs** reuse wallets from a prepare job that already passed, instead of looking for a missing `_2` / `_3` suffix. Trade-off: a failed consumer may already have written those seeds back to the backup server, so a re-run can see leftover backup state. Prefer **Re-run all jobs** when you need freshly prepared wallets and a clean backup. Within one run, each mocha attempt still loads only its own `wallet-attempt-N` env. Wallet artifacts have one-day retention.

Set manual dispatch input `extended_rn=true` to add RN 1.1.6 passphrase (`@migration_3`) and legacy-address (`@migration_4`) cases. Locally set `MIGRATION_EXTENDED=true` and select the corresponding tag. These are excluded from routine runs.

The first two test failures allow retries; the third failure fails its job. The `migration-result` job requires every expected job to succeed, including setup and plan resolution. Skipped required jobs count as failure. Slack's overall migration result uses this gate. Source metadata and test diagnostics are uploaded even on success to preserve retry evidence.

## Advance the baseline

1. Archive the released regtest builds using `/archive-release` after validating that release.
2. Verify the archived APK and simulator zip install on CI devices, including Android package/signing compatibility and iOS simulator architecture/runtime compatibility.
3. Update the relevant platform in `config/migration-baselines.json` to its exact release tag. Do not advance automatically when an archive is uploaded.
4. Record the release asset SHA-256 digests in `config/migration-checksums.json`; the downloader verifies known checksums before installing/extracting. Overrides without a recorded checksum still log the calculated checksum.
5. Run all cases selected by the matrix on that platform and review failures before merging the baseline update.

The downloader fails on missing/empty/malformed assets or checksum mismatches. Previous native apps live under `aut/previous-native/`, so the target cannot be overwritten. `artifacts/migration-source.json` records source URL/tag/checksum, target revision, and E2E revision. It contains no wallet seed.

## Coordinated rollout and known failures

Land the E2E changes (including the reusable setup workflow) before enabling the new app workflows. GitHub reusable workflow references use `@main`; companion branches select the E2E scripts/tests but do not change which reusable workflow definition GitHub executes. Before rollout, validation of that definition requires an explicit temporary reference to the companion branch. Keep matching companion branch names across repositories for test-code resolution.

Android restore may expose [bitkit-android #1342](https://github.com/synonymdev/bitkit-android/issues/1342). Preserve failing restore assertions and report the issue separately from infrastructure failures; do not skip the case or accept missing funds to get a passing run.

Static helper checks:

```sh
python3 -m unittest discover -s scripts -p 'test_migration_tools.py'
bash -n scripts/prepare-migration-wallets.sh
```

Device passes and hosted workflow passes are separate evidence. Local runs cannot prove GitHub artifact transfer or job dependency execution.
