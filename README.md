## 📱 Bitkit E2E Tests

End-to-end tests for the [Bitkit-android](https://github.com/synonymdev/bitkit-android) and [Bitkit-ios](https://github.com/synonymdev/bitkit-ios) mobile app using [WebdriverIO](https://webdriver.io/) and [Appium](https://appium.io/). Supports both **Android** and **iOS** platforms.

For pre-release sanity planning, use the shared [release QA method](docs/release-qa.md) or [/release-sanity](.agents/commands/release-sanity.md). See [3.1.0](docs/release-qa/3.1.0-example.md) for a worked example of reusing coverage and selecting remaining checks.

---

### 📦 Requirements

| Platform             | Tools                                                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Android**          | - **Android SDK** (API 33 – 35)<br>- **Emulator or real device**                                                                                          |
| **iOS (macOS only)** | - **Xcode** (with Command Line Tools)<br>- **FFmpeg** – used for video recordings and screenshots<br>  → Install via Homebrew:<br>  `brew install ffmpeg` |

**General requirements**

- **Node.js** (≥ 22)
- **Appium server** (installed locally or started via WebdriverIO)

---

### 🛠️ Setup

```bash
# Clone the repo
git clone https://github.com/synonymdev/bitkit-e2e-tests.git
cd bitkit-e2e-tests

# Install dependencies
npm install
```

---

### 📂 Directory structure

```
artifacts/              # screenshots and (optionally) videos of failed tests
aut/                    # Place your .apk / .app files here (default: bitkit_e2e.apk, Bitkit.app)
docker/                 # docker compose regtest based backend for Bitkit wallet
test/
  ├── specs/            # Test suites (e.g., onboarding.e2e.ts)
  ├── qa-fixtures/      # Local QA device setup (not CI)
  ├── helpers/          # Test helpers: selectors, setup, actions
tools/                  # QA utilities and small manual test tools
```

> ℹ️ Screenshots and (optionally) videos of **failed tests** will be saved to `artifacts/`. To enable video recording, set the `RECORD_VIDEO=true` environment variable.

---

### 🧱 Build apps locally (Android/iOS)

If you have `bitkit-e2e-tests`, `bitkit-android`, and `bitkit-ios` checked out in the same parent directory, you can use the helper scripts to build local artifacts (local Electrum by default). The outputs land in `./aut` and are ready to be tested.

```bash
# Android (builds ../bitkit-android and copies APK to ./aut/bitkit_e2e.apk)
./scripts/build-android-apk.sh

# Legacy RN Android (builds ../bitkit and copies APK to ./aut/bitkit_rn_regtest.apk)
./scripts/build-rn-android-apk.sh

# Legacy RN iOS simulator (builds ../bitkit and copies app to ./aut/bitkit_rn_regtest_ios.app)
./scripts/build-rn-ios-sim.sh

# iOS (builds ../bitkit-ios and copies IPA to ./aut/bitkit_e2e.ipa)
./scripts/build-ios-sim.sh
```

The Android helper defaults to R8 and copies the matching `.mapping.txt` alongside the APK in `aut/`.
Use `E2E_MINIFY=false ./scripts/build-android-apk.sh` for unminified diagnostics or older Android branches.
The legacy RN build and downloaded migration baselines are unchanged.

Optional backend selection (`BACKEND=local` is default and can be omitted):

```bash
# Android
BACKEND=local ./scripts/build-android-apk.sh
BACKEND=regtest ./scripts/build-android-apk.sh

# Legacy RN Android
BACKEND=regtest ./scripts/build-rn-android-apk.sh

# Legacy RN iOS simulator
BACKEND=regtest ./scripts/build-rn-ios-sim.sh

# iOS
BACKEND=local ./scripts/build-ios-sim.sh
BACKEND=regtest ./scripts/build-ios-sim.sh
```

Optional Trezor Bridge support is disabled by default and can be enabled per build:

```bash
# Android emulator, local backend
TREZOR_BRIDGE=true ./scripts/build-android-apk.sh

# Android physical device, local backend
TREZOR_BRIDGE=true TREZOR_BRIDGE_URL=http://127.0.0.1:21325 ./scripts/build-android-apk.sh

# Android emulator, staging regtest backend
BACKEND=regtest TREZOR_BRIDGE=true ./scripts/build-android-apk.sh

# iOS simulator, local backend
TREZOR_BRIDGE=true TREZOR_ELECTRUM_URL=tcp://127.0.0.1:60001 ./scripts/build-ios-sim.sh

# iOS simulator, staging regtest backend
BACKEND=regtest TREZOR_BRIDGE=true ./scripts/build-ios-sim.sh
```

To build from a worktree instead of `../bitkit-android` / `../bitkit-ios` (dirty or `release-*` checkout), set `ANDROID_ROOT` / `IOS_ROOT`.

---

### Spark tests on local regtest

The Spark spec uses the operators, Lightning node, and Bitcoin miner from `BITKIT_DOCKER_REVISION`. It covers receiving Lightning into Spark (`@spark_1`), sending Lightning from Spark (`@spark_2`), confirming an on-chain deposit (`@spark_3`), transfers in both directions (`@spark_4`, `@spark_5`), notes, tags and history after a restore (`@spark_6`), unified and QuickPay payments (`@spark_7`), and paying from Savings instead (`@spark_8`). No other local spec pays over Lightning: the apps have no screen that opens a channel. Start the fixture before building either app so both builds embed its Spark settings.

```bash
./scripts/local-backend spark-up
spark_settings=$(./scripts/local-backend spark-env)
while IFS= read -r setting; do export "$setting"; done <<< "$spark_settings"

BACKEND=local ./scripts/build-android-apk.sh
BACKEND=local ./scripts/build-ios-sim.sh

./scripts/run-spark-e2e.sh android
./scripts/run-spark-e2e.sh ios
```

Use a dedicated emulator and simulator because each case reinstalls Bitkit and creates a new wallet. Set `SIMULATOR_NAME` to the dedicated simulator's unique name and `SIMULATOR_OS_VERSION` to its installed runtime so Appium requests the matching capability. The Docker images build from source on the first start. Run `./scripts/local-backend spark-down` to stop the Spark services when done.

The **Local E2E Nightly** workflows run the Spark spec on Android and iOS at 05:35 UTC against E2E `main`. To run it on demand, dispatch the workflow in the app repository. Set `e2e_branch` if the spec is on another ref. The job makes up to three attempts and uploads logs and diagnostics by attempt.
CI caches the Spark images by Docker pin and runner architecture. The iOS workflow prepares ARM64 images and wallet settings on hosted Linux, then builds the app on hosted macOS. The self-hosted Mac reuses matching Docker images when available, starts a fresh fixture, and verifies its wallet settings before running the tests.

### USDT local execution

[USDT E2E setup](docs/usdt-e2e.md) starts a pinned fixture from `bitkit-docker`,
passes local USDT endpoints into both app builds, and supplies funding/pending
controls plus a real Paykit SDK peer. Keep `BACKEND=regtest` for Paykit journeys;
VSS, Pubky, Bitcoin and rates retain their existing staging configuration.

```sh
./scripts/usdt-fixture build
export USDT_TEST_ENV_FILE=/absolute/path/to/private.env
./scripts/usdt-fixture up
eval "$(./scripts/usdt-fixture env)"
./scripts/usdt-fixture check
./scripts/usdt-fixture smoke
./scripts/usdt-fixture max-smoke
./scripts/usdt-fixture bridge-smoke
```

### 🔐 Manual Trezor Emulator Setup

The local docker setup includes an opt-in Trezor User Env fixture for manual hardware-wallet checks. It starts the official Trezor emulator and Bridge, but it is not part of the default `docker compose up -d` stack.

Default emulator state:

- Model: `T2T1`
- Firmware: `2-main`
- Bridge: `node-bridge`
- Mnemonic: random 12-word BIP39 phrase generated on each `start`
- PIN: empty
- Passphrase protection: off
- Label: `Bitkit Test Trezor`

Start the emulator:

```bash
./scripts/trezor-emulator start
./scripts/trezor-emulator status
```

`start` prints the generated mnemonic and the first native regtest receive address (`m/84h/1h/0h/0/0`) so it can be funded during manual checks.
The bundled helper’s `start` refuses to wipe or reseed an already-running emulator. Use `stop` before starting a new one.

For CI or scripts, use JSON output:

```bash
./scripts/trezor-emulator start --json > artifacts/trezor-emulator.json
./scripts/trezor-emulator status --json
```

`status --json` returns the current receive address metadata, but not the mnemonic.

Use the deterministic seed when you want to reuse known history/funds:

```bash
TREZOR_RANDOM_MNEMONIC=false ./scripts/trezor-emulator start
```

Or provide an explicit seed:

```bash
TREZOR_MNEMONIC="all all all all all all all all all all all all" ./scripts/trezor-emulator start
```

Override the printed address coin/path when needed:

```bash
TREZOR_ADDRESS_COIN=Testnet TREZOR_ADDRESS_PATH="m/84h/1h/0h/0/0" ./scripts/trezor-emulator start
```

Useful URLs:

- User Env dashboard: `http://localhost:23902` for the pinned Android fixture, `http://localhost:9002` for the bundled fixture.
- Trezor Bridge: `http://localhost:21325`

Android uses the Trezor User Env image pinned by the selected `bitkit-docker` revision. The iOS setup uses the pin in `docker/docker-compose.yml`. Both use the Bridge message format expected by the apps.

#### Android Emulator

```bash
# Local backend on pinned bitkit-docker
./scripts/local-backend up
BACKEND=local TREZOR_BRIDGE=true ./scripts/build-android-apk.sh
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@hardware_wallet"

# Staging regtest backend with pinned Trezor
./scripts/local-backend prepare
BACKEND=regtest TREZOR_BRIDGE=true ./scripts/build-android-apk.sh
BITKIT_LOCAL_BACKEND_ROOT="$(./scripts/local-backend path)" \
  BACKEND=regtest ./ci_run_android.sh --mochaOpts.grep "@hardware_wallet"
```

For manual checks, open Bitkit and use the app's developer Trezor screen to scan and connect to `Bitkit Test Trezor`.

#### Android Physical Device

This recipe uses staging regtest. If the pinned Trezor emulator is already running, use `./scripts/local-backend run ./scripts/trezor-emulator status` to reuse it.

```bash
./scripts/local-backend prepare
./scripts/local-backend run ./scripts/trezor-emulator start
./scripts/local-backend run ./scripts/trezor-emulator adb
BACKEND=regtest TREZOR_BRIDGE=true TREZOR_BRIDGE_URL=http://127.0.0.1:21325 ./scripts/build-android-apk.sh
```

#### iOS Simulator

```bash
# Local backend
cd docker
docker compose up -d
cd ..
./scripts/trezor-emulator start
TREZOR_BRIDGE=true TREZOR_ELECTRUM_URL=tcp://127.0.0.1:60001 ./scripts/build-ios-sim.sh
npm run e2e:ios

# Staging regtest backend
./scripts/trezor-emulator start
BACKEND=regtest TREZOR_BRIDGE=true ./scripts/build-ios-sim.sh
BACKEND=regtest npm run e2e:ios
```

Stop the emulator when finished:

```bash
# Android pinned fixture
./scripts/local-backend run ./scripts/trezor-emulator stop

# iOS bundled fixture
./scripts/trezor-emulator stop
```

Backend and Trezor are independent. `BACKEND=local` uses local Bitcoin/Electrum, while `BACKEND=regtest` uses remote staging regtest services. The Trezor emulator always provides only the device and Bridge. Fund or mine against the same backend the app was built for.

### 🧪 Running tests

**Important:** The `BACKEND` environment variable controls which infrastructure the tests use for blockchain operations (deposits, mining blocks):

| Backend                   | Infrastructure                                                                   | When to use                       |
| ------------------------- | -------------------------------------------------------------------------------- | --------------------------------- |
| `BACKEND=local` (default) | Local Docker stack (Bitcoin RPC on localhost:43782, Electrum on localhost:60001) | Apps built with `BACKEND=local`   |
| `BACKEND=regtest`         | Blocktank staging's regtest tools over the internet (deposit, mine, pay)         | Apps built with `BACKEND=regtest` |

> ⚠️ **The `BACKEND` must match how the app was built.** If the app connects to remote electrum, use `BACKEND=regtest`. If it connects to localhost, use `BACKEND=local`.

**App override:** By default tests use `aut/bitkit_e2e.apk` (Android) and `aut/Bitkit.app` (iOS). Set `AUT_FILENAME` to use a different file in `aut/` (e.g. `AUT_FILENAME=bitkit_rn_regtest.apk`)

```bash
# Start the pinned local Android backend and build its APK
./scripts/local-backend up
BACKEND=local ./scripts/build-android-apk.sh

# Run the on-chain smoke test
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@onchain_1"

# Run all tests on Android (regtest backend)
BACKEND=regtest npm run e2e:android

# Run all tests on iOS
npm run e2e:ios
BACKEND=regtest npm run e2e:ios
```

To run a **specific test file**:

```bash
./scripts/local-backend run ./ci_run_android.sh --spec ./test/specs/onboarding.e2e.ts

# With regtest backend
BACKEND=regtest npm run e2e:android -- --spec ./test/specs/migration.e2e.ts
```

To run a **specific test case**:

```bash
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "Can pass onboarding correctly"
```

To run against a **different app** in `aut/`:

```bash
BACKEND=regtest AUT_FILENAME=bitkit_rn_regtest.apk npm run e2e:android
```

---

### 🏷️ Tags

Test suites (and some individual tests) are tagged using a simple `@tag` convention in the `describe` / `ciIt` titles:

```typescript
describe('@backup - Backup', () => {
  ciIt('@backup_1 - Can backup metadata, widget, settings and restore them', async () => {
    // ...
  });
});
```

> 💡 Note: Use `ciIt` instead of `it` in specs. Locally it behaves the same, but on CI it records passing tests in `/tmp/lock` so retries skip already-green tests and only re-run failures.

You can use Mocha’s `--grep` option to run only the tests that match a given tag (regex supported). For example:

```bash
# Run only backup tests
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@backup"

# Run backup OR onboarding OR onchain tests
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@onchain|@backup|@onboarding"

# Run everything except backup tests
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@backup" --mochaOpts.invert
```

**Local vs staging (CI):** the app merge gate uses `BACKEND=local`. Android greps capability tags (`@settings`, `@send`, `@boost`, …). iOS Mini greps `@ios_gate`. Staging shards grep dedicated `*_staging` tags, plus iOS-only `@ios_nightly` for UI that Android still runs on local:

| Staging grep             | Specs                                                                                                                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `@pubky_staging`         | Public-payments + pubky-profile (`@pubky` / `@paykit` / `@pubky_profile` kept for other greps)                                           |
| `@ios_nightly`           | iOS-only shard for everything off Mini (`@settings`, `@onboarding`, `@backup`, `@receive`, `@onchain_1`/`_2`, `@send_1`, `@multi_address_1`, …). Does not queue the Mini. Local-LND specs (`@send_2`, `@lnurl_1`) stay on `@ios_gate`. |
| `@hardware_wallet`       | Android staging only — do not add `@hardware_wallet_staging` (iOS Mini greps `@ios_gate` on this describe)                                |

Bare `@staging` may still be present next to the `*_staging` tags. Migration (`@migration_*`) is a separate nightly / dispatch / `release-*` PR workflow. See AGENTS.md for the full matrix.

---

### QA device fixtures (not CI)

Appium setup for a probe: wipe, onboard, then leave a known wallet on the device. Lives in `test/qa-fixtures/` so a normal `npm run e2e:*` / CI run does not pick it up.

```bash
# BACKEND must match the AUT
BACKEND=regtest ./scripts/qa-fixture.sh android empty
BACKEND=regtest ./scripts/qa-fixture.sh ios full
```

| Kind | Wallet |
| --- | --- |
| `empty` | onboard only — no funds, no profile |
| `onchain` | savings |
| `spending` | savings + spending |
| `pubky` | Paykit UI + profile, no funds, no contacts |
| `full` | savings + spending + Paykit UI + profile |

Optional: `QA_FIXTURE_ONCHAIN_SATS`, `QA_FIXTURE_SPENDING_SATS`, `QA_FIXTURE_PROFILE_NAME`.

Writes `artifacts/qa-fixture.json` and, with a profile, `artifacts/qa-fixture.pubky`. After it finishes, overlay the PR build (`adb install -r` / sim install — do not uninstall) and start from `TotalBalance-primary`.

For fixed-price Paykit requests that the app Request UI cannot create, use
[the standalone fixture sender](tools/paykit-fixture-sender/README.md). It links
a separate issuer to either fixture and supports custom assets, amounts, and
conversion rates without rebuilding the apps.

iOS: the script pins `SIMULATOR_UDID` to the booted simulator (`SIMULATOR_NAME`, default iPhone 17). Appium `auto` can attach to a physical device; do not leave that unset.

---

### 🤖 CI Helper Scripts

These helper scripts wrap the regular `npm run e2e:*` commands and add CI-friendly extras such as log capture and artifact collection. You can also run them locally when debugging.

#### Android (`ci_run_android.sh`)

The Android script will:

- Clear and capture `adb logcat` output into `./artifacts/logcat.txt`.
- Reverse the regtest port (`60001`) for local backend.
- Run the Android E2E tests.
- Forward any arguments directly to Mocha/WebdriverIO.

**Usage examples:**

```bash
# Run Android tests against the pinned local backend
./scripts/local-backend run ./ci_run_android.sh

# Run all Android tests with regtest backend (for apps built with BACKEND=regtest)
BACKEND=regtest ./ci_run_android.sh

# Run only @backup tests
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@backup"

# Run migration tests (typically need regtest backend for RN app)
BACKEND=regtest ./ci_run_android.sh --mochaOpts.grep "@migration"

# Run backup OR onboarding OR onchain tests
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@backup|@onboarding|@onchain"

# Run everything except @backup
./scripts/local-backend run ./ci_run_android.sh --mochaOpts.grep "@backup" --mochaOpts.invert

# Run a specific spec file
./scripts/local-backend run ./ci_run_android.sh --spec ./test/specs/onboarding.e2e.ts
```

#### iOS (`ci_run_ios.sh`)

The iOS helper mirrors the Android workflow but tailors it for the Apple Simulator:

- Ensures a simulator is booted (boots an `iPhone 17*` fallback if none is running).
- Captures Bitkit-specific `log stream` output to `./artifacts/simulator.log`, restarting automatically if the simulator restarts or the keychain is reset.
- Cleans up the background log task when the script exits.
- Passes any extra flags straight through to WebdriverIO/Mocha.

**Usage examples:**

```bash
# Run all iOS tests with local backend (default)
./ci_run_ios.sh

# Run all iOS tests with regtest backend
BACKEND=regtest ./ci_run_ios.sh

# Run only @onboarding-tagged tests
./ci_run_ios.sh --mochaOpts.grep "@onboarding"

# Run a specific spec file
./ci_run_ios.sh --spec ./test/specs/onboarding.e2e.ts
```

---

### 💡 Tips

- Use `elementById()` and `tap()` helpers to write cross-platform tests.
- Use `confirmInputOnKeyboard()` to handle keyboard actions across Android/iOS.
- Tests are designed to work identically on both platforms where possible.
- To debug, add `console.info()` or enable `wdio` debug logs.
- Use `ciIt()` instead of `it()` on CI to skip already-passing tests in retries.
- In app-repo CI, E2E typically runs in three attempts with `continue-on-error: true`. If attempt 3 fails, it implies the same tests failed in attempts 1 and 2 (only failures are re-run), so check step logs/artifacts even if the job is green.


Bridge scenarios are included in the USDT fixture. Run
`./scripts/usdt-fixture bridge-smoke` before authoring UI tests. After the app
creates a deposit address, `./scripts/usdt-fixture orchestra deposit ADDRESS
polygon 3.5` creates a held external deposit; `orchestra advance ID completed`
credits the local Arbitrum wallet. Outgoing scenarios use the app's real source
transaction. See [bridge controls](docs/usdt-e2e.md#bridge-journeys) for helpers,
refunds, errors and the simulation boundary.
