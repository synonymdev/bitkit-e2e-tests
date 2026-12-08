# Nightly integration contract

`bitkit-e2e-tests` is the public source of test code.
It should stay environment-agnostic and orchestration-agnostic.

The private companion repository (`bitkit-nightly`) is responsible for running these tests on schedules and with private configuration.

## Repository responsibilities

`bitkit-e2e-tests` owns:

- test specs and helper utilities
- test tags used for selective execution
- generic runtime contracts (required env vars, backend mode expectations, app artifact location)

`bitkit-nightly` owns:

- workflows, schedules, retry policy, and runner setup
- secrets, private receiver endpoints, and seed material
- logs, screenshots, videos, and diagnostics retention

## Execution model

- tests are selected by tags (for example via `--mochaOpts.grep`)
- orchestration repo maps tags to matrix shards
- each shard should run independently and be safe to retry
- tests should not hardcode CI-only assumptions; those belong in workflow env config

## WOS Spark smoke

The nightly runs the WOS Spark send (`@wos_spark_mainnet`) on the current Android mainnet release. It restores `WOS_SEED`, waits for the Lightning connection to show **Using Spark**, and sends 5 sats to `WOS_LN_ADDR`. The wallet needs enough Spark Spending balance for the payment and its fee. The test checks both the success screen and a new Spark SDK send in the dedicated emulator's log.

## Runtime interface between repos

To execute native E2E tests from an external orchestrator:

- set platform/backend env vars expected by WDIO and helpers
- provide app artifact in `aut/` — default `bitkit_e2e.apk` (Android) / `Bitkit.app` (iOS). Override with `AUT_FILENAME` (e.g. `bitkit_rn_regtest.apk`)
- provide all secrets required by the selected tag(s)
- pass grep/tag filters via CLI args, not by editing spec files

## Suite-specific docs

- `docs/mainnet-probe.md` — Lightning probe suite (`@probe_mainnet`): `PROBE_*` env var reference, artifacts, and local-run instructions.

## Wallet setup and receive smoke

The Wallet setup and receive shard (`@wallet_setup_receive_mainnet`) uses a fresh, empty wallet for each case. It verifies that Spark funding and manual Lightning setup are accessible, that mainnet Spark invoices can be opened and reopened, and that on-chain receiving remains available. It submits no payment, order, or channel request.

To run the sunset shard locally with the current release APK in `aut/bitkit_e2e.apk`:

```sh
BACKEND=mainnet APP_ID_ANDROID=to.bitkit \
  npm run e2e:android -- --mochaOpts.grep '@wallet_setup_receive_mainnet'
```

The nightly orchestrator selects this tag in its own shard. Land these specs before changing the nightly matrix. The suite does not cover funded Savings/Spending transfer-button entry points, hardware devices, or iOS; those need their own fixtures and validation. Existing-channel payment/probe coverage remains separate.

## Adding or changing nightly coverage

1. Add/update spec(s) and tags in `bitkit-e2e-tests`.
2. Keep secret names and environment contract explicit in spec validation.
3. Update `bitkit-nightly` matrix/env wiring to include the new tags.
4. Run a manual dispatch in `bitkit-nightly` before relying on schedule.
