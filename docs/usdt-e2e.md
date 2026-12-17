# USDT E2E setup

Use the existing staging Bitcoin/Paykit build, with USDT execution on the isolated Arbitrum fork. VSS, LNURL auth, Pubky and rate services remain on their existing staging configuration. No real USDT is needed.

## Start the shared fixture

The launcher consumes the exact `bitkit-docker` commit in `USDT_INFRA_REVISION`. Its shared services and test controls live there; this repository owns the Appium journeys and SDK peer.

```bash
./scripts/usdt-fixture build
# Private env file with ARBITRUM_RPC_URL=https://... (archive access to the pinned fork block).
export USDT_TEST_ENV_FILE=/absolute/path/to/private.env
./scripts/usdt-fixture up
```

Keep this Docker stack running through the journey. Build tools and services run inside containers; the host needs Docker Compose, Git access to the pinned Core/service repositories, jq and tar. Use `./scripts/usdt-fixture ps` or `logs` to inspect it, and `down` after testing to remove its containers, disposable wallets and fork-read cache. CI must use a Docker-capable runner.

An Alchemy Free Arbitrum endpoint is sufficient within its monthly quota. The fixture paces and caches archive-state reads and skips mainnet logs from before the fork; it does not use paid Debug/Trace APIs. Local receives, sends, activity and seed recovery still use real logs created on this fork. Historical mainnet wallet recovery is outside this setup. Use `./scripts/usdt-fixture status` to inspect upstream read counts.

Alto and the deployed payment contracts execute locally. A local signer with fixed pricing replaces Pimlico's hosted quote/authorization API; Orchestra and LayerZero responses simulate external bridge delivery. Local fees are test values, not production estimates.

In the same shell:

```bash
eval "$(./scripts/usdt-fixture env)"
BACKEND=regtest ANDROID_ROOT=/path/to/bitkit-android ./scripts/build-android-apk.sh
BACKEND=regtest IOS_ROOT=/path/to/bitkit-ios ./scripts/build-ios-sim.sh
```

Both app revisions must include USDT support (iOS #884 / Android #1432 or their descendants). Android embeds `USDT_*` through existing Gradle settings; iOS embeds them through the build helper, preserving them on reinstall and relaunch. The normal default branches need not expose USDT yet. Build and run with the same endpoints and `BACKEND=regtest`.

For Android, set `ANDROID_SERIAL` to a dedicated test emulator. `prepareUsdtFixture()` installs its gateway port reverse. iOS uses host loopback directly. Do not reuse a funded mainnet app or reset another test suite's device.

## Run direct on-chain send and receive

After starting the fixture and building the apps with its endpoint settings, run the opt-in spec on a dedicated simulator or emulator:

```bash
BACKEND=regtest BITKIT_LOCAL_USDT=1 npm run e2e:ios -- --spec ./test/specs/usdt.e2e.ts
BACKEND=regtest BITKIT_LOCAL_USDT=1 npm run e2e:android -- --spec ./test/specs/usdt.e2e.ts
```

Each case creates a new wallet. The fixture stays up between cases, and the spec checks exact token balances on the Arbitrum fork.

## Run in the local nightly workflows

Dispatch `e2e-local-nightly.yml` in each app repository from its matching feature branch. The workflows select the same-named branch in `bitkit-e2e-tests` when it exists. Set `e2e_branch` to an explicit branch to require that branch.

Android runs the USDT and Spark shards in parallel on separate runners. iOS reuses the Spark simulator build and runs the suites in sequence on the same Mac mini. The fixture uses the public Tenderly archive RPC by default. Set the optional `ARBITRUM_RPC_URL` Actions secret to use a dedicated archive endpoint. Both app repositories need access to a read-only `USDT_SERVICE_READ_TOKEN` Actions secret for the pinned private gateway source. The gateway image stays on the runner that builds and uses it.

## Helpers for journeys

`test/helpers/usdt.ts` provides:

- `prepareUsdtFixture()` checks the live fixture and selected endpoints.
- `fundUsdt(address, '10')` executes a real incoming token transfer.
- `usdtBalance(address)` returns exact atomic units; one USDT is 1,000,000 units.
- `setUsdtBundling('manual')` holds new operations pending; use the `bundle` command to include them.
- `setUsdtProvider(...)` controls unavailable, expired and invalid-signature failures. Restore `healthy` in cleanup.
- `mineUsdtBlocks()` advances history scanning after a transfer.

Keep using `ciIt`, onboarding, backup, polling and navigation helpers. Use exact on-chain deltas for payment assertions; the displayed fiat value uses the existing live rate feed. For backup tests, use the existing real VSS upload/restore helpers and preserve fixture state across the reinstall. `./scripts/usdt-fixture reset` is only for independent scenarios with matching app/peer resets; it also clears the bundler's pending operations.

Record passing journeys with `RECORD_VIDEO=true SAVE_DIAGNOSTICS=true`. USDT specs should be opt-in and require the fixture; do not add them to existing staging tags until their matching app builds and infrastructure startup are configured in CI. CI must inspect the final attempts/artifacts, not only a job with `continue-on-error`.

## Coverage handoff

1. Direct receive/send: zero-ETH first operation, subsequent sends, MAX, exact recipient/fee deltas, activity and details. Reuse an unchanged, unexpired quote on review; edits or expiry must obtain a fresh quote.
2. Contact payments and requests: USDT-only/mixed endpoints, quoted BTC/USD conversion, endpoint restrictions, same-asset and rail rates, underpayment and late payment display.
3. Subscriptions: Bitkit's single-currency-family creation and external billing-period proofs.
4. Failure/recovery: quote expiry, invalid signatures, held inclusion, lost response, restart and VSS restore without double payment.
5. Purchases: use the compatible Paykit Server/Locks mixed profile in `bitkit-docker`; both verifier and app must use this fork.
6. Bridges: use local provider/relay scenarios and label their simulation boundary. Production operator delivery/refunds remain live acceptance.

Most request cases can use one app plus the real SDK peer. Use a smaller iOS/Android pairing for interoperability. Avoid replicating every arithmetic/proof validation unit case through the UI.

## Controlled Paykit peer

The existing [fixture sender](../tools/paykit-fixture-sender/README.md#usdt-and-recurring-journeys)
now supports USDT-only/mixed endpoints, fixed or per-period recurring quotes,
payment deadlines, accepting incoming requests, submitting existing proofs and
exporting authenticated received evidence for Core verification. Build it with
`cargo build --locked --manifest-path tools/paykit-fixture-sender/Cargo.toml`.
Use only dedicated peers connected to this fork; an unrelated staging wallet or
server will query a different chain and cannot verify these payments.

The infrastructure smoke suite verifies local execution, MAX quote submission and fees, proof cryptography, incoming history and recovery into an empty database.
The local gateway relaxes total and preparation rate limits for shared automated runs. Production limits are tested separately by the service.
It does not run the full mobile, VSS, Shop or bridge journeys. Those are the tests
Piotr should add using the matrix above. The shared fixture docs record the
Anvil/Alto validation limits and Shop container routing requirements. Bridge
operator/relay fixtures run with the shared stack; their controls drive normal
gateway/Core behavior without bypassing app verification.

USDT is opt-in. Start dedicated USDT journeys with
`await completeOnboarding({ enableUsdt: true })`; this explicitly accepts the introductory
sheet. Ordinary onboarding and restore helpers decline the intro when it appears,
preserving existing Bitcoin-only tests and restored preferences. A USDT test restoring
a wallet that was previously enabled should assert that its USDT account remains available.

For an initial manual device check, enable USDT during onboarding and open the USDT wallet:
`UsdtBalance`, `UsdtReceiveDetails` and `UsdtReceiveAddress` identify the receive
view on both platforms. Fund that address through `fundUsdt`, then use the
existing `UsdtAmount`, `UsdtReview`, `UsdtConfirm` and `UsdtSendSuccess` selectors.
Assert the recipient's chain balance and recorded fee as well as the UI. Preserve
the same fork and peer through app relaunch/VSS restore scenarios.


## Bridge journeys

The same fixture starts local Orchestra and LayerZero providers. Rebuild apps
with its latest `env` output to enable the USDT0 network selector too. All
provider traffic stays local; no real Orchestra API key is needed.

- Incoming: open a bridge receive address in the app, then call
  `createUsdtDeposit(owner, 'polygon', '3.5')`. Advance its returned ID with
  `setUsdtBridgeStatus(id, 'processing')` and then `'completed'`. Completion
  makes an actual token transfer to the app's Arbitrum address. Repeating it
  does not credit funds twice.
- Outgoing Orchestra: send to BSC/Base/Tron/Solana, or select the cheaper quote
  on a shared network. Find the funded quote in `usdtBridgeScenarios()` by owner
  and recipient, then advance its ID. Before funding, advancing is rejected.
- Refunds: advance an outgoing quote to `'refunded'` to produce a real Arbitrum
  refund receipt. For incoming deposits, request the refund through the app
  before advancing it; its external-chain refund remains simulated.
- USDT0: use `setUsdtBridgeFee('100')` before a small Polygon send so Orchestra
  cannot supply that quote. The deployed USDT0 contracts execute on the fork.
  Pass the resulting source transaction to `setLayerZeroStatus` to test
  `BLOCKED`, `DELIVERED`, or terminal `APPLICATION_BURNED` states.
- Errors: `setUsdtBridgeProvider` controls outages, throttling and invalid
  responses separately for both providers. `setUsdtBridgeQuoteLifetime` sets
  future Orchestra quote expiry; existing quotes stay immutable.

Use `try/finally` to restore both provider modes to `healthy`, the fee to
`0.01` and quote lifetime to `120` seconds. Keep the fixture running through
app restart/reinstall. Core retains normal polling delays (30-60 seconds), so
use polling assertions rather than fixed short sleeps. A completed/refunded
Orchestra scenario cannot be switched to another outcome; create a fresh
payment for each terminal case. Reset clears provider scenarios and the chain
together, never just the app's funded payment.

Run `./scripts/usdt-fixture bridge-smoke` to check the gateway/Core integration
before UI work. External deposit observation, off-Arbitrum delivery/refunds and
LayerZero relaying are simulated. Only actual local Arbitrum receipts establish
Arbitrum balance changes; do not assert destination-chain balances from a
simulated provider status.
