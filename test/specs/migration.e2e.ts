import fs from 'node:fs';
import path from 'node:path';
import {
  acknowledgeReceivedPayment,
  confirmInputOnKeyboard,
  dismissBackupTimedSheet,
  dismissBackgroundPaymentsTimedSheet,
  tryDismissQuickPayIntroIfVisible,
  doNavigationClose,
  dragOnElement,
  elementById,
  elementByIdWithin,
  elementByText,
  expectText,
  expectTextWithin,
  getAccessibleText,
  getReceiveAddress,
  handleAndroidAlert,
  pasteIOSText,
  restoreWallet,
  sleep,
  swipeFullScreen,
  tap,
  typeText,
  waitForSetupWalletScreenFinish,
  waitForWalletHome,
  waitForWalletHomeCondition,
} from '../helpers/actions';
import {
  expectMigrationBalances,
  installNativeMigrationTarget,
  prepareNativeMigrationWallet,
  verifyNativeMigration,
} from '../helpers/native-migration';
import { ciIt } from '../helpers/suite';
import {
  getNativeAppPath,
  getRnAppPath,
  grantIOSCameraPermission,
  reinstallAppFromPath,
  resetBootedIOSKeychain,
} from '../helpers/setup';
import { getAppId } from '../helpers/constants';
import initElectrum, { ElectrumClient } from '../helpers/electrum';
import { deposit, ensureLocalFunds, getExternalAddress, mineBlocks } from '../helpers/regtest';

// Module-level electrum client (set in before hook)
let electrumClient: ElectrumClient;

// ============================================================================
// MIGRATION TEST CONFIGURATION
// ============================================================================

// Tags used for testing migration
const TAG_RECEIVED = 'received';
const TAG_SENT = 'sent';

// Amounts for testing
const INITIAL_FUND_SATS = 500_000; // 500k sats initial funding
const ONCHAIN_SEND_SATS = 50_000; // 50k sats for on-chain send test
// const CJIT_INVOICE_SATS = 3000; // Unused - Blocktank regtest doesn't support CJIT

// Passphrase for passphrase-protected wallet tests
const TEST_PASSPHRASE = 'supersecret';

// iOS: Read mnemonic and balance from env vars (prepared by Android run)
// This is needed because RN app on iOS has poor Appium support
// Strip quotes if present (GITHUB_ENV format shouldn't have them, but be defensive)
const stripQuotes = (s: string | undefined): string | undefined => s?.replace(/^["']|["']$/g, '');
const IOS_RN_MNEMONIC = stripQuotes(process.env.RN_MNEMONIC);
const IOS_RN_BALANCE = process.env.RN_BALANCE
  ? parseInt(stripQuotes(process.env.RN_BALANCE)!, 10)
  : undefined;

// ============================================================================
// TEST SUITE
// ============================================================================

describe('Wallet migration', () => {
  before(async () => {
    await ensureLocalFunds();
    electrumClient = await initElectrum();
  });

  after(async () => {
    await electrumClient?.stop();
  });

  for (const method of ['restore', 'upgrade'] as const) {
    ciIt(
      `@migration_native_${method} - Native ${process.env.PREVIOUS_NATIVE_VERSION ?? 'source'} ${method}`,
      async () => {
        const wallet = await prepareNativeMigrationWallet(electrumClient, method);
        await installNativeMigrationTarget(method, wallet.seed);
        await verifyNativeMigration(wallet.balances, method);
      }
    );
  }

  // --------------------------------------------------------------------------
  // Migration Setup: Prepare legacy RN wallets on Android for iOS runs
  // --------------------------------------------------------------------------
  if (process.env.MIGRATION_SETUP_WALLET) {
    ciIt(
      `@migration_setup_standard - Prepare legacy RN wallet ${process.env.MIGRATION_SETUP_WALLET ?? '1'} (Android only)`,
      async () => {
        if (driver.isIOS) {
          throw new Error('Migration setup should run on Android only.');
        }

        const { mnemonic, balance } = await setupLegacyWallet({ returnSeed: true });
        writeMigrationEnvFile({
          fileName: 'migration_setup_standard.env',
          mnemonicVar: 'RN_MNEMONIC',
          balanceVar: 'RN_BALANCE',
          mnemonic,
          balance,
        });
      }
    );

    ciIt(
      `@migration_setup_passphrase - Prepare legacy wallet ${process.env.MIGRATION_SETUP_WALLET ?? '1'} with passphrase (Android only)`,
      async () => {
        if (driver.isIOS) {
          throw new Error('Migration setup should run on Android only.');
        }

        const { mnemonic, balance } = await setupLegacyWallet({
          returnSeed: true,
          passphrase: TEST_PASSPHRASE,
        });
        writeMigrationEnvFile({
          fileName: 'migration_setup_passphrase.env',
          mnemonicVar: 'RN_MNEMONIC',
          balanceVar: 'RN_BALANCE',
          mnemonic,
          balance,
        });
      }
    );

    ciIt(
      `@migration_setup_sweep - Prepare legacy sweep wallet ${process.env.MIGRATION_SETUP_WALLET ?? '1'} (Android only)`,
      async () => {
        if (driver.isIOS) {
          throw new Error('Migration setup should run on Android only.');
        }

        const { mnemonic, balance } = await setupWalletWithLegacyFunds({ returnSeed: true });
        writeMigrationEnvFile({
          fileName: 'migration_setup_sweep.env',
          mnemonicVar: 'RN_MNEMONIC',
          balanceVar: 'RN_BALANCE',
          mnemonic,
          balance,
        });
      }
    );
  }

  // --------------------------------------------------------------------------
  // Migration Scenario 1: Uninstall RN, install Native, restore mnemonic
  // --------------------------------------------------------------------------
  ciIt('@migration_rn_restore - Uninstall RN, install Native, restore mnemonic', async () => {
    let mnemonic: string | undefined;
    let balance: number;
    if (driver.isIOS) {
      if (
        !IOS_RN_MNEMONIC ||
        ![12, 24].includes(IOS_RN_MNEMONIC.trim().split(/\s+/).length) ||
        !Number.isFinite(IOS_RN_BALANCE) ||
        IOS_RN_BALANCE! <= 0
      ) {
        throw new Error(
          'iOS RN restore requires a 12/24-word RN_MNEMONIC and positive RN_BALANCE from a fresh Android setup wallet.'
        );
      }
      mnemonic = IOS_RN_MNEMONIC;
      balance = IOS_RN_BALANCE!;
    } else {
      ({ mnemonic, balance } = await setupLegacyWallet({ returnSeed: true }));
    }

    // Uninstall RN app
    console.info('→ Removing legacy RN app...');
    await driver.removeApp(getAppId());
    resetBootedIOSKeychain({ strict: true });

    // Install native app
    console.info(`→ Installing native app from: ${getNativeAppPath()}`);
    await driver.installApp(getNativeAppPath());
    grantIOSCameraPermission();
    await driver.activateApp(getAppId());

    // Restore wallet with mnemonic (uses custom flow to handle backup sheet)
    await restoreWallet(mnemonic!, {
      reinstall: false,
      expectBackupSheet: false,
      expectQuickPayTimedSheet: false,
      expectBackGroundPaymentsSheet: true,
    });

    // Balance syncs from Electrum first; tag metadata can lag behind on restore.
    console.info('→ Waiting briefly for metadata restore before tag checks...');
    await sleep(15_000);

    // Verify migration and state persisted by the target.
    await verifyMigration(balance, { verifyTags: !driver.isIOS });
    await driver.terminateApp(getAppId());
    await driver.activateApp(getAppId());
    // RN migration can schedule this intro for the next launch.
    await dismissBackgroundPaymentsTimedSheet();
    await tryDismissQuickPayIntroIfVisible();
    await verifyMigration(balance, { verifyTags: !driver.isIOS });
  });

  // --------------------------------------------------------------------------
  // Migration Scenario 2: Install native on top of RN (upgrade)
  // --------------------------------------------------------------------------
  ciIt('@migration_rn_upgrade - Install native on top of RN (upgrade)', async () => {
    // Setup wallet in RN app
    const { balance } = await setupLegacyWallet();

    // Install native app ON TOP of RN (upgrade)
    console.info(`→ Installing native app on top of RN: ${getNativeAppPath()}`);
    await driver.terminateApp(getAppId());
    await driver.installApp(getNativeAppPath());
    grantIOSCameraPermission();
    await driver.activateApp(getAppId());

    await waitForMigrationStart();

    // Verify migration and state persisted by the target.
    await verifyMigration(balance, { deferBackup: true });
    await driver.terminateApp(getAppId());
    await driver.activateApp(getAppId());
    // RN migration can schedule this intro for the next launch.
    await dismissBackgroundPaymentsTimedSheet();
    await verifyMigration(balance, { deferBackup: true });
  });

  // --------------------------------------------------------------------------
  // Migration Scenario 3: Install native on top of RN with passphrase (upgrade)
  // --------------------------------------------------------------------------
  if (process.env.MIGRATION_EXTENDED === 'true') {
    ciIt('@migration_3 - Install native on top of RN with passphrase (upgrade)', async () => {
      // Setup wallet in RN app WITH passphrase
      const { balance } = await setupLegacyWallet({ passphrase: TEST_PASSPHRASE });

      // Install native app ON TOP of RN (upgrade)
      console.info(`→ Installing native app on top of RN: ${getNativeAppPath()}`);
      await driver.installApp(getNativeAppPath());
      grantIOSCameraPermission();
      await driver.activateApp(getAppId());

      // Handle migration flow
      await handleMigrationFlow({ withSweep: false });

      // Verify migration and state persisted by the target.
      await verifyMigration(balance, { deferBackup: driver.isAndroid });
      await driver.terminateApp(getAppId());
      await driver.activateApp(getAppId());
      if (driver.isAndroid) await dismissBackgroundPaymentsTimedSheet();
      await verifyMigration(balance, { deferBackup: driver.isAndroid });
    });

    // --------------------------------------------------------------------------
    // Migration Scenario 4: Migration with sweep (legacy p2pkh addresses)
    // This scenario tests migration when wallet has funds on legacy addresses,
    // which triggers a sweep flow during migration.
    // --------------------------------------------------------------------------
    ciIt('@migration_4 - Migration (legacy p2pkh addresses)', async () => {
      // Setup wallet with funds on legacy addresses (triggers sweep on migration)
      const { balance } = await setupWalletWithLegacyFunds();

      // Install native app ON TOP of RN (upgrade)
      console.info(`→ Installing native app on top of RN: ${getNativeAppPath()}`);
      await driver.installApp(getNativeAppPath());
      grantIOSCameraPermission();
      await driver.activateApp(getAppId());

      // Handle migration flow
      await handleMigrationFlow({ withSweep: false });

      // Verify migration completed (balance should be preserved after sweep, minus fees)
      await verifyMigrationWithSweep(balance);
    });
  }
});

// ============================================================================
// WALLET SETUP HELPERS (RN App)
// ============================================================================

type LegacyWalletSetupResult = {
  mnemonic?: string;
  balance: number;
};

/**
 * Get the total balance from the RN app's home screen.
 * Uses MoneyText within TotalBalance, same pattern as RN e2e tests.
 */
async function getRnTotalBalance(): Promise<number> {
  const balanceEl = await elementByIdWithin('TotalBalance', 'MoneyText');
  await balanceEl.waitForDisplayed();
  const balanceText = await balanceEl.getText();
  // Balance is formatted with spaces as thousand separators (e.g., "449 502")
  const balance = parseInt(balanceText.replace(/\s/g, ''), 10);
  console.info(`→ RN total balance: ${balance} sats (${balanceText})`);
  return balance;
}

/**
 * Complete wallet setup in legacy RN app:
 *
 * On Android:
 * 1. Create new wallet (optionally with passphrase)
 * 2. Fund with on-chain tx (add tag to latest tx)
 * 3. Send on-chain tx (add tag to latest tx)
 *
 * No spending balance: Blocktank staging no longer creates orders (synonymdev/blocktank-lsp-http#168).
 *
 * On iOS: RN app has poor Appium support for wallet creation, so we restore
 * from mnemonic/balance provided via env vars (RN_MNEMONIC, RN_BALANCE).
 *
 * @param options.passphrase - Optional passphrase for the wallet
 * @param options.returnSeed - If true, returns the mnemonic seed
 * @returns Object with mnemonic (if returnSeed) and final balance
 */
async function setupLegacyWallet(
  options: {
    passphrase?: string;
    returnSeed?: boolean;
    setLegacyAddress?: boolean;
  } = {}
): Promise<LegacyWalletSetupResult> {
  const { passphrase, returnSeed, setLegacyAddress } = options;

  // iOS: Restore wallet from env vars (prepared by Android run)
  if (driver.isIOS) {
    if (!IOS_RN_MNEMONIC || !IOS_RN_BALANCE) {
      throw new Error(
        'iOS migration tests require RN_MNEMONIC and RN_BALANCE env vars. ' +
          'Run Android tests first to prepare the wallet.'
      );
    }
    console.info(
      `=== iOS: Restoring RN wallet from mnemonic (prepared by Android)${passphrase ? ' with passphrase' : ''} ===`
    );
    console.info(`→ Expected balance: ${IOS_RN_BALANCE} sats`);

    // Install RN app and restore wallet
    await installLegacyRnApp();
    if (passphrase) {
      await restoreRnWallet(IOS_RN_MNEMONIC, { passphrase });
    } else {
      await restoreRnWallet(IOS_RN_MNEMONIC);
    }

    console.info('=== iOS: RN wallet restored ===');
    return { mnemonic: IOS_RN_MNEMONIC, balance: IOS_RN_BALANCE };
  }

  // Android: Full RN wallet setup
  console.info(
    `=== Setting up legacy RN wallet${passphrase ? ' (with passphrase)' : ''}${setLegacyAddress ? ' (legacy address)' : ''} ===`
  );

  // Install and create wallet
  await installLegacyRnApp();
  await createLegacyRnWallet({ passphrase });

  // Get mnemonic early (mnemonic is constant; does not change after channel/backup)
  let mnemonic: string | undefined;
  if (returnSeed) {
    mnemonic = await getRnMnemonic();
  }

  // Set legacy address type if requested (before funding)
  if (setLegacyAddress) {
    console.info('→ Setting legacy (p2pkh) address type...');
    await setRnAddressType('p2pkh');
  }

  // 1. Fund wallet (receive on-chain)
  console.info('→ Step 1: Funding wallet on-chain...');
  await fundRnWallet(INITIAL_FUND_SATS);
  await tagLatestTransaction(TAG_RECEIVED);

  // 2. Send on-chain tx with tag
  console.info('→ Step 2: Sending on-chain tx...');
  await sendRnOnchain(ONCHAIN_SEND_SATS);
  await tagLatestTransaction(TAG_SENT);

  // Get final balance before migration
  const balance = await getRnTotalBalance();

  await waitForRnBackup(false);
  console.info('=== Legacy wallet setup complete ===');

  // Output for iOS CI to capture
  console.info(`export RN_BALANCE="${balance}"\n`);

  return { mnemonic, balance };
}

type MigrationEnvFileArgs = {
  fileName: string;
  mnemonicVar: string;
  balanceVar: string;
  mnemonic?: string;
  balance: number;
};

function writeMigrationEnvFile({
  fileName,
  mnemonicVar,
  balanceVar,
  mnemonic,
  balance,
}: MigrationEnvFileArgs): void {
  if (!mnemonic) {
    throw new Error(`Missing mnemonic for ${fileName}`);
  }

  const filePath = path.join(process.cwd(), 'artifacts', fileName);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const contents = `${mnemonicVar}="${mnemonic}"\n${balanceVar}="${balance}"\n`;
  fs.writeFileSync(filePath, contents, 'utf8');

  console.info(`→ Wrote migration env file: ${filePath}`);
  console.info(`export ${balanceVar}="${balance}"\n`);
}

// Amount constants for sweep scenario
const SWEEP_INITIAL_FUND_SATS = 200_000;
const SWEEP_SEND_TO_SELF_SATS = 50_000;

/**
 * Setup wallet with funds on legacy addresses (for sweep migration scenario)
 *
 * Flow:
 * 1. Create wallet (default native segwit)
 * 2. Fund wallet on native segwit (works with Blocktank)
 * 3. Switch to legacy (p2pkh) address type
 * 4. Send to self (to a new legacy address)
 * 5. Send out from wallet
 *
 * Result: Wallet has funds on legacy address, migration will trigger sweep
 */
async function setupWalletWithLegacyFunds(
  options: { returnSeed?: boolean } = {}
): Promise<LegacyWalletSetupResult> {
  const { returnSeed } = options;
  if (driver.isIOS) {
    if (!IOS_RN_MNEMONIC || !IOS_RN_BALANCE) {
      throw new Error(
        'iOS migration tests require RN_MNEMONIC and RN_BALANCE env vars. ' +
          'Run Android setup first to prepare the wallet.'
      );
    }
    console.info('=== iOS: Restoring RN sweep wallet from mnemonic (prepared by Android) ===');
    console.info(`→ Expected balance: ${IOS_RN_BALANCE} sats`);

    await installLegacyRnApp();
    await restoreRnWallet(IOS_RN_MNEMONIC);

    console.info('=== iOS: RN sweep wallet restored ===');
    return { mnemonic: IOS_RN_MNEMONIC, balance: IOS_RN_BALANCE };
  }

  console.info('=== Setting up wallet with legacy funds (sweep scenario) ===');

  // Install and create wallet
  await installLegacyRnApp();
  await createLegacyRnWallet();

  // Get mnemonic early (mnemonic is constant; does not change after operations)
  let mnemonic: string | undefined;
  if (returnSeed) {
    mnemonic = await getRnMnemonic();
  }

  // 1. Fund wallet on native segwit (works with Blocktank)
  console.info('→ Step 1: Funding wallet on native segwit...');
  await fundRnWallet(SWEEP_INITIAL_FUND_SATS);

  // 2. Switch to legacy address type
  console.info('→ Step 2: Switching to legacy (p2pkh) address type...');
  await setRnAddressType('p2pkh');

  // 3. Send to self (to new legacy address)
  console.info('→ Step 3: Sending to self (new legacy address)...');
  await sendRnToSelf(SWEEP_SEND_TO_SELF_SATS);

  // Get final balance before migration
  const balance = await getRnTotalBalance();

  await waitForRnBackup(false);
  console.info('=== Legacy funds setup complete ===');

  return { balance, mnemonic };
}

/**
 * Send BTC to wallet's own new address (self-transfer)
 */
async function sendRnToSelf(amountSats: number): Promise<void> {
  // Get a new receive address (will be legacy since we switched)
  const receiveAddress = await getRnReceiveAddress();
  await sendRnOnchain(amountSats, { optionalAddress: receiveAddress });
}

async function waitForMigrationStart(): Promise<void> {
  console.info('→ Handling migration flow...');
  await expectText('MIGRATING', { strategy: 'contains' });
  await handleAndroidAlert();
}

async function handleMigrationFlow({ withSweep = false }): Promise<void> {
  await waitForMigrationStart();
  if (withSweep) {
    await handleSweepFlow();
  }
  // Android defers the reminder while checking Home, including after relaunch.
  if (driver.isAndroid) return;
  try {
    await dismissBackupTimedSheet();
  } catch {
    console.info('→ Could not dismiss backup timed sheet, trying again...');
    try {
      await dismissBackupTimedSheet({ triggerTimedSheet: true });
    } catch {
      console.info('→ No backup timed sheet to dismiss, continuing...');
    }
  }
}

/**
 * Handle the sweep flow during migration
 * Sweep is triggered when wallet has funds on unsupported address types (legacy)
 */
async function handleSweepFlow(): Promise<void> {
  console.info('→ Handling sweep flow...');

  await elementById('SweepButton').waitForDisplayed();
  await sleep(1000);

  try {
    await tap('SweepButton');
    console.info('→ Clicked Sweep button by ID');
  } catch {
    await tap('SweepButton');
    console.info('→ Clicked Sweep button by ID again');
  }

  try {
    await tap('SweepToWalletButton');
    console.info('→ Clicked Sweep To Wallet button by ID');
  } catch {
    await tap('SweepToWalletButton');
    console.info('→ Clicked Sweep To Wallet button by ID again');
  }

  // Wait for sweep confirmation screen with swipe slider
  await sleep(2000);
  await elementById('GRAB').waitForDisplayed();
  await sleep(2000);
  await dragOnElement('GRAB');
  await acknowledgeReceivedPayment();

  // Mine blocks to confirm sweep transaction
  await mineBlocks(1);
  await sleep(2000);

  await doNavigationClose();

  console.info('→ Sweep flow complete');
}

/**
 * Verify migration completed after sweep
 * Balance should be preserved (minus fees from sweep transaction)
 * @param expectedBalance - The balance from the RN app before migration
 */
async function verifyMigrationWithSweep(expectedBalance: number): Promise<void> {
  console.info('=== Verifying migration with sweep ===');

  // After sweep, we should have balance (original minus fees from sweep tx)
  if (driver.isAndroid) {
    await waitForWalletHomeCondition(() => elementById('TotalBalance').isDisplayed(), {
      deferBackup: true,
      timeout: 180_000,
    });
  } else {
    await elementById('TotalBalance').waitForDisplayed({ timeout: 30_000 });
  }

  // Get actual balance
  const totalBalanceEl = await elementByIdWithin('TotalBalance-primary', 'MoneyText');
  const balanceText = await totalBalanceEl.getText();
  const actualBalance = parseInt(balanceText.replace(/\s/g, ''), 10);
  if (driver.isAndroid && (!Number.isFinite(actualBalance) || !Number.isFinite(expectedBalance))) {
    throw new Error('Could not read the balance before or after sweep');
  }
  console.info(`→ Balance after sweep: ${actualBalance} sats (pre-sweep: ${expectedBalance})`);

  // Verify balance is close to expected (allow up to 10k sats for sweep fees)
  const maxFeeLoss = 10_000;
  if (actualBalance < expectedBalance - maxFeeLoss) {
    throw new Error(
      `Balance too low after sweep! Expected ~${expectedBalance} (minus fees), got ${actualBalance}`
    );
  }
  if (actualBalance > expectedBalance) {
    throw new Error(
      `Balance increased after sweep? Expected ~${expectedBalance}, got ${actualBalance}`
    );
  }
  console.info(`→ Balance preserved after sweep (fee: ${expectedBalance - actualBalance} sats)`);

  // Verify wallet is functional by checking main screen elements
  await elementById('ActivitySavings').waitForDisplayed();
  await elementById('Send').waitForDisplayed();
  await elementById('Receive').waitForDisplayed();

  console.info('=== Migration with sweep verified ===');
}

async function installLegacyRnApp(): Promise<void> {
  console.info(`→ Installing legacy RN app from: ${getRnAppPath()}`);
  await reinstallAppFromPath(getRnAppPath(), getAppId(), { strictKeychainReset: true });
}

async function createLegacyRnWallet(options: { passphrase?: string } = {}): Promise<void> {
  const { passphrase } = options;
  console.info(
    `→ Creating new wallet in legacy RN app${passphrase ? ' (with passphrase)' : ''}...`
  );

  await elementById('Continue').waitForDisplayed();
  await tap('Check1');
  await tap('Check2');
  await tap('Continue');
  await tap('SkipIntro');

  // Set passphrase if provided (before creating wallet)
  if (passphrase) {
    console.info('→ Setting passphrase...');
    await tap('Passphrase');
    await typeText('PassphraseInput', passphrase);
    await confirmInputOnKeyboard();
    await tap('CreateNewWallet');
  } else {
    // Create new wallet
    await tap('NewWallet');
  }
  await waitForSetupWalletScreenFinish();

  // Wait for wallet to be created
  for (let i = 1; i <= 3; i++) {
    try {
      await tap('WalletOnboardingClose');
      break;
    } catch {
      if (i === 3) throw new Error('Tapping "WalletOnboardingClose" timeout');
    }
  }
  console.info('→ Legacy RN wallet created');
}

/**
 * Restore wallet in legacy RN app from mnemonic.
 * Used on iOS where we can't create wallet due to Appium issues.
 */
async function restoreRnWallet(
  mnemonic: string,
  { passphrase }: { passphrase?: string } = {}
): Promise<void> {
  console.info('→ Restoring wallet in legacy RN app...');

  // Terms of service
  await elementById('Continue').waitForDisplayed();
  await tap('Check1');
  await tap('Check2');
  await tap('Continue');

  // Skip intro and go to restore
  await tap('SkipIntro');
  await tap('RestoreWallet');
  await tap('MultipleDevices-button');

  // Enter seed
  if (driver.isIOS) {
    await pasteIOSText('Word-0', mnemonic);
  } else {
    await typeText('Word-0', mnemonic);
  }
  await sleep(1500);

  // Passphrase if provided
  if (passphrase) {
    await tap('AdvancedButton');
    await typeText('PassphraseInput', passphrase);
    await confirmInputOnKeyboard();
  }

  // Restore wallet (wait explicitly — empty/failed paste leaves RestoreButton hidden)
  const restoreBtn = await elementById('RestoreButton');
  await restoreBtn.waitForDisplayed({ timeout: 60_000 });
  await sleep(150);
  await restoreBtn.click();
  await waitForSetupWalletScreenFinish();

  // Wait for Get Started
  const getStarted = await elementById('GetStartedButton');
  await getStarted.waitForDisplayed({ timeout: 120000 });
  await tap('GetStartedButton');
  await sleep(1000);

  // Dismiss wallet onboarding if shown
  try {
    await tap('WalletOnboardingClose');
  } catch {
    // May not appear after restore
  }

  console.info('→ Legacy RN wallet restored');
}

// A late payment can cover Home, the open drawer or Settings in the historical Android app.
async function openAndroidRnSettings(): Promise<void> {
  const receipt = 'ReceivedTransactionButton';
  const screens = ['AdvancedSettings', 'DrawerSettings', 'HeaderMenu'];
  let dismissed = false;
  const taps = new Map<string, number>();
  while (true) {
    let next = '';
    let stablePolls = 0;
    await browser.waitUntil(
      async () => {
        for (const id of [receipt, ...screens]) {
          if (await elementById(id).isDisplayed()) {
            // Home controls can be visible while the closing receipt still intercepts taps.
            stablePolls = next === id ? stablePolls + 1 : 1;
            next = id;
            // A tap can close the receipt instead of opening the drawer. Confirm the
            // destination first and only retry a control still visible after two seconds.
            return id === receipt || stablePolls >= (taps.has(id) ? 5 : 2);
          }
        }
        next = '';
        return false;
      },
      { timeout: 30_000, interval: 500, timeoutMsg: 'RN wallet did not advance to Settings' }
    );
    if (next === 'AdvancedSettings') return;
    if (next === receipt) {
      if (dismissed) throw new Error('RN receipt reappeared while opening Settings');
      dismissed = true;
      await dismissVisibleRnReceipt();
      continue;
    }

    const count = taps.get(next) ?? 0;
    if (count >= 2) throw new Error(`RN wallet did not advance after tapping ${next}`);
    taps.set(next, count + 1);
    try {
      await elementById(next).click();
    } catch (error) {
      // A receipt can replace the selected control between the poll and click.
      if (dismissed || !(await dismissVisibleRnReceipt())) throw error;
      dismissed = true;
    }
  }
}

/**
 * Change Bitcoin address type in RN app settings
 * @param addressType - 'p2pkh' (legacy), 'p2sh' (nested segwit), or 'p2wpkh' (native segwit)
 */
async function setRnAddressType(addressType: 'p2pkh' | 'p2sh' | 'p2wpkh'): Promise<void> {
  // Navigate to Settings > Advanced > Address Type
  if (driver.isAndroid) {
    await openAndroidRnSettings();
  } else {
    await tap('HeaderMenu');
    await sleep(500);
    await elementById('DrawerSettings').waitForDisplayed();
    await tap('DrawerSettings');
    await elementById('AdvancedSettings').waitForDisplayed();
  }
  await tap('AdvancedSettings');

  await elementById('AddressTypePreference').waitForDisplayed();
  await tap('AddressTypePreference');

  // Select the address type
  await elementById(addressType).waitForDisplayed();
  await tap(addressType);

  // Navigate back to main screen via drawer
  await driver.back(); // AddressType -> Advanced
  await sleep(300);
  await driver.back(); // Advanced -> Settings
  await sleep(300);
  // Close settings by going to wallet via drawer
  await tap('HeaderMenu');
  await sleep(500);
  await elementById('DrawerWallet').waitForDisplayed();
  await tap('DrawerWallet');
  await sleep(500);

  console.info(`→ Address type set to: ${addressType}`);
}

// ============================================================================
// RN APP INTERACTION HELPERS
// ============================================================================

/**
 * Get receive address from RN app (uses existing helper)
 */
async function getRnReceiveAddress(): Promise<string> {
  const address = await getReceiveAddress('bitcoin');
  console.info(`→ RN receive address: ${address}`);
  // Use Android back button to dismiss RN sheet - more reliable than swipe
  await dismissSheetRN();
  return address;
}

/**
 * Fund RN wallet with on-chain tx
 */
async function fundRnWallet(sats: number): Promise<void> {
  const address = await getRnReceiveAddress();

  // Deposit and mine
  await deposit(address, sats);
  await mineBlocks(1);
  await electrumClient?.waitForSync();

  // Wait for balance to appear
  await sleep(3000);
  const expectedBalance = sats.toLocaleString('en').replace(/,/g, ' ');
  await expectText(expectedBalance, { strategy: 'contains' });
  console.info(`→ Received ${sats} sats`);

  await dismissRnPaymentIfShown();
}

// A receipt can cover the activity list, but Back on an unobstructed RN home screen
// backgrounds the Android wallet. Only dismiss the receipt that owns this button.
async function dismissRnPaymentIfShown(): Promise<void> {
  if (!driver.isAndroid) return dismissSheetRN();

  await sleep(500);
  await dismissVisibleRnReceipt();
  await elementById('TotalBalance').waitForDisplayed();
}

async function dismissVisibleRnReceipt(): Promise<boolean> {
  const button = elementById('ReceivedTransactionButton');
  if (!(await button.isDisplayed())) return false;
  await button.click();
  await button.waitForDisplayed({ reverse: true });
  return true;
}

/**
 * Send on-chain tx from RN wallet and add a tag.
 * Note: This uses a custom flow for RN since camera permission is already granted from receive.
 */
async function sendRnOnchain(
  sats: number,
  { optionalAddress }: { optionalAddress?: string } = {}
): Promise<void> {
  const externalAddress = optionalAddress ?? (await getExternalAddress());

  // RN-specific send flow (camera permission already granted during receive)
  await tap('Send');
  await sleep(1000);

  // Tap manual address entry (skip camera since permission already granted)
  await elementById('RecipientManual').waitForDisplayed();
  await tap('RecipientManual');

  // Enter address
  await elementById('RecipientInput').waitForDisplayed();
  await typeText('RecipientInput', externalAddress);
  await confirmInputOnKeyboard();
  await sleep(500);
  await tap('AddressContinue');

  // Enter amount
  await sleep(500);
  const satsStr = String(sats);
  for (const digit of satsStr) {
    await tap(`N${digit}`);
  }
  await tap('ContinueAmount');

  // Send using swipe gesture (RN GRAB often needs a retry on CI emulators)
  console.info(`→ About to send ${sats} sats...`);
  await sleep(1000);
  let sendSucceeded = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await dragOnElement('GRAB', 'right', 0.95);
    try {
      await elementById('SendSuccess').waitForDisplayed({ timeout: 20_000 });
      sendSucceeded = true;
      break;
    } catch (error) {
      console.info(
        `→ SendSuccess not shown after GRAB (attempt ${attempt}/3); retrying swipe...`,
        error
      );
      await sleep(1000);
    }
  }
  if (!sendSucceeded) {
    await elementById('SendSuccess').waitForDisplayed({ timeout: 30_000 });
  }
  await tap('Close');
  await sleep(2000);

  // Mine and sync
  await mineBlocks(1);
  await electrumClient?.waitForSync();
  await sleep(1000);
  await dismissRnPaymentIfShown();
  console.info(`→ Sent ${sats} sats`);
}

/**
 * Tag the latest (most recent) transaction in the activity list.
 *
 * Improved version with:
 * 1. Wait for balance element to stabilize (confirms home screen is ready)
 * 2. Retry loop with scroll recovery for ActivityShort-1
 * 3. Fallback to full activity list (ActivityShowAll) if short list doesn't show item
 * 4. Robust ActivityTag wait with retry/back-and-reopen recovery
 */
async function tagLatestTransaction(tag: string): Promise<void> {
  // Wait for home screen to be ready - TotalBalance confirms we're on the right screen
  console.info('→ Waiting for home screen to settle before tagging...');
  await sleep(1_500);
  try {
    await elementById('TotalBalance').waitForDisplayed({ timeout: 10_000 });
  } catch {
    console.info('→ TotalBalance not immediately visible, reopening the RN home screen...');
    // A downward full-screen gesture can open Android's notification shade and
    // poison every subsequent retry. Relaunching returns the wallet to Home.
    await driver.terminateApp(getAppId());
    await driver.activateApp(getAppId());
    await elementById('TotalBalance').waitForDisplayed({ timeout: 30_000 });
  }

  // Try to find ActivityShort-1, scroll if needed
  let foundShort = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await elementById('ActivityShort-1').waitForDisplayed({ timeout: 5_000 });
      foundShort = true;
      break;
    } catch {
      // The historical Android wallet can show the receipt after Home is already visible.
      if (driver.isAndroid && (await dismissVisibleRnReceipt())) continue;
      console.info(`→ Scrolling to find latest transaction... (attempt ${attempt + 1})`);
      await swipeFullScreenRN('up');
      await swipeFullScreenRN('up');
      await sleep(500);
    }
  }
  if (!foundShort) {
    // Final longer wait — balance already confirmed, activity row is often just delayed
    console.info('→ ActivityShort-1 still hidden after scrolls; waiting longer...');
    await elementById('ActivityShort-1').waitForDisplayed({ timeout: 45_000 });
  }

  // Tap activity item and wait for ActivityTag with retry/recovery
  await tapActivityAndWaitForTag('ActivityShort-1');

  // Add tag
  await tap('ActivityTag');
  await elementById('TagInput').waitForDisplayed();
  let tagInput = await elementById('TagInput');
  await tagInput.click(); // Focus the input
  await sleep(300);
  // Use addValue to type (triggers RN onChangeText properly)
  if (driver.isAndroid) {
    // The emulator keyboard can request contacts on first focus, covering the RN input.
    const prompt = elementByText('Allow Android Keyboard (AOSP) to access your contacts?', 'exact');
    const shown = await prompt.waitForDisplayed({ timeout: 3_000 }).catch(() => false);
    if (shown) {
      await elementById('com.android.permissioncontroller:id/permission_deny_button').click();
      await prompt.waitForDisplayed({ reverse: true });
      await elementById('TagInput').waitForDisplayed();
      tagInput = await elementById('TagInput');
      await tagInput.click();
    }
  }
  await tagInput.addValue(tag);
  await sleep(300);
  // Press Enter key to submit (keycode 66 = KEYCODE_ENTER)
  await driver.pressKeyCode(66);
  // Wait for tag sheet to close and return to Review screen
  await sleep(1_000);

  // Go back to main screen
  await driver.back();
  await sleep(500);
  // Scroll back up to show balance area
  await swipeFullScreenRN('down');
  await swipeFullScreenRN('down');
  console.info(`→ Tagged latest transaction with "${tag}"`);
}

/**
 * Tap an activity item and wait for ActivityTag to be displayed.
 * Retries with back-and-reopen if the tag button doesn't appear.
 */
async function tapActivityAndWaitForTag(activityId: string): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await tap(activityId);
    await sleep(500);

    try {
      await elementById('ActivityTag').waitForDisplayed({ timeout: 10_000 });
      console.info(`→ ActivityTag displayed on attempt ${attempt}`);
      return;
    } catch {
      console.info(`→ ActivityTag not visible after tap (attempt ${attempt}/3), retrying...`);
      // Go back and retry tap
      try {
        await driver.back();
        await sleep(500);
      } catch {
        // May already be on home screen
      }
    }
  }

  // Final attempt: try full activity list as fallback
  console.info('→ ActivityTag still not visible, trying full activity list fallback...');
  try {
    await swipeFullScreenRN('down');
    await elementById('ActivityShowAll').waitForDisplayed({ timeout: 5_000 });
    await tap('ActivityShowAll');
    await sleep(1_500);
    await elementById('Activity-1').waitForDisplayed({ timeout: 10_000 });
    await tap('Activity-1');
    await sleep(500);
    await elementById('ActivityTag').waitForDisplayed({ timeout: 15_000 });
    console.info('→ ActivityTag displayed via full activity list fallback');
  } catch {
    // Last resort: one more tap on original activity with longer timeout
    console.info('→ Fallback failed, final attempt with longer timeout...');
    await driver.back();
    await sleep(500);
    await tap(activityId);
    await sleep(1_000);
    await elementById('ActivityTag').waitForDisplayed({ timeout: 30_000 });
  }
}

/** Verify the final metadata and channel backups before exporting or migrating a source wallet. */
async function waitForRnBackup(requireConnections = true): Promise<void> {
  await tap('HeaderMenu');
  await tap('DrawerSettings');
  await tap('BackupSettings');
  const categories = [
    ...(requireConnections ? ['Connections'] : []),
    'Connection Receipts',
    'Transaction Log',
    'Boosts & Transfers',
    'Settings',
    'Widgets',
    'Tags',
    'Contacts',
  ];
  const statuses: Record<string, string> = {};
  // RN release builds omit the E2E-only AllSynced badge. Each visible row uses
  // Latest Backup only when it is not running and synced >= required.
  try {
    await driver.waitUntil(
      async () => {
        for (const category of categories) {
          const status = $(
            `//android.widget.TextView[@text="${category}"]/following-sibling::android.widget.TextView[1]`
          );
          statuses[category] = (await status.isExisting()) ? await status.getText() : 'missing';
        }
        return categories.every((category) => statuses[category].startsWith('Latest Backup: '));
      },
      { timeout: 90_000, interval: 2_000, timeoutMsg: 'RN source backups did not finish syncing' }
    );
  } catch (error) {
    throw new Error(`RN backup statuses: ${JSON.stringify(statuses)}`, { cause: error });
  }
  await driver.back();
  await driver.back();
  await elementById('TotalBalance').waitForDisplayed();
  console.info('→ RN source backups confirmed:', statuses);
}

/**
 * Get mnemonic from RN wallet settings
 */
async function getRnMnemonic(): Promise<string> {
  // Navigate to backup settings
  try {
    await tap('HeaderMenu');
    await sleep(500);
    await elementById('DrawerSettings').waitForDisplayed({ timeout: 5000 });
  } catch {
    console.info('→ Drawer did not open, trying again...');
    await tap('HeaderMenu');
    await sleep(500);
    await elementById('DrawerSettings').waitForDisplayed({ timeout: 5000 });
  }

  await tap('DrawerSettings');
  await elementById('BackupSettings').waitForDisplayed();
  await tap('BackupSettings');

  // Tap "Backup Wallet" to show mnemonic screen
  await elementById('BackupWallet').waitForDisplayed();
  await tap('BackupWallet');

  // Show seed (note: typo in RN code is "SeedContaider")
  await elementById('SeedContaider').waitForDisplayed();
  const seedElement = await elementById('SeedContaider');
  const seed = await getAccessibleText(seedElement);

  if (!seed) throw new Error('Could not read seed from "SeedContaider"');
  // Close mnemonic sheet using back button - more reliable than swipe for RN
  await dismissSheetRN();
  // Wait for backup to be performed
  await sleep(10_000);

  // Navigate back to main screen using Android back button
  // ShowMnemonic -> BackupSettings -> Settings -> Main
  await driver.back();
  await sleep(300);
  await driver.back();
  await sleep(500);

  return seed;
}

/**
 * Open the activity tag filter and wait for a specific tag chip.
 * Retries because migration_1 mnemonic restore syncs balance before tag metadata.
 */
async function openTagFilter(tag: string): Promise<void> {
  const tagId = `Tag-${tag}`;
  for (let attempt = 1; attempt <= 5; attempt++) {
    await tap('TagsPrompt');
    await sleep(500);
    try {
      await elementById(tagId).waitForDisplayed({ timeout: 12_000 });
      return;
    } catch (error) {
      console.info(
        `→ ${tagId} not ready in TagsPrompt (attempt ${attempt}/5); waiting for metadata sync...`,
        error
      );
      if (driver.isIOS) {
        await swipeFullScreen('down');
      } else {
        await driver.back();
      }
      const retryWaitStarted = Date.now();
      await elementById('TagsPrompt').waitForDisplayed({
        timeout: 5_000,
        timeoutMsg: 'Tag selector did not close before metadata retry',
      });
      await sleep(Math.max(0, 5_000 - (Date.now() - retryWaitStarted)));
    }
  }
  await tap('TagsPrompt');
  await sleep(500);
  await elementById(tagId).waitForDisplayed({
    timeout: 30_000,
    timeoutMsg: `Migrated tag ${tagId} did not restore after metadata retries`,
  });
}

// ============================================================================
// MIGRATION VERIFICATION
// ============================================================================

/**
 * Verify migration was successful
 * @param expectedBalance - The balance from the RN app before migration
 */
async function verifyMigration(
  expectedBalance: number,
  { verifyTags = true, deferBackup = false }: { verifyTags?: boolean; deferBackup?: boolean } = {}
): Promise<void> {
  console.info('=== Verifying migration ===');

  if (!deferBackup) {
    await waitForWalletHome({ timeout: 180_000 });
  }

  await expectMigrationBalances(
    { total: expectedBalance, spending: 0, savings: expectedBalance },
    { deferBackup }
  );

  // Go to activity list to verify transactions exist
  await tap('ActivityShowAll');

  // All transactions (Sent, Received = 2 items)
  await expectTextWithin('Activity-1', '-'); // Sent
  await expectTextWithin('Activity-2', '+'); // Received
  await elementById('Activity-3').waitForDisplayed({ reverse: true });

  // Sent tab: should show Sent tx only
  await tap('Tab-sent');
  await expectTextWithin('Activity-1', '-');
  await elementById('Activity-2').waitForDisplayed({ reverse: true });

  // Received tab: should show Received tx only
  await tap('Tab-received');
  await expectTextWithin('Activity-1', '+');
  await elementById('Activity-2').waitForDisplayed({ reverse: true });

  // Other tab: no transfers without a spending balance
  await tap('Tab-other');
  await elementById('Activity-1').waitForDisplayed({ reverse: true });

  if (verifyTags) {
    // filter by receive tag (metadata restore can lag Electrum balance after mnemonic restore)
    await tap('Tab-all');
    await openTagFilter(TAG_RECEIVED);
    await tap(`Tag-${TAG_RECEIVED}`);
    await expectTextWithin('Activity-1', '+'); // Only received tx has this tag
    await elementById('Activity-2').waitForDisplayed({ reverse: true });
    await tap(`Tag-${TAG_RECEIVED}-delete`);

    // filter by send tag
    await openTagFilter(TAG_SENT);
    await tap(`Tag-${TAG_SENT}`);
    await expectTextWithin('Activity-1', '-'); // Only sent tx has this tag
    await elementById('Activity-2').waitForDisplayed({ reverse: true });
    await tap(`Tag-${TAG_SENT}-delete`);

    console.info('→ Activity tags migrated successfully');
  }
  console.info('→ Transaction history migrated successfully');

  await doNavigationClose();

  console.info('=== Migration verified successfully ===');
}

// ============================================================================
// RN-SPECIFIC GESTURE HELPERS
// ============================================================================

/**
 * Swipe gesture optimized for React Native apps.
 * Uses slower gesture timing and longer pause to work better with RN's gesture system.
 */
async function swipeFullScreenRN(direction: 'up' | 'down') {
  // RN apps need slower, more deliberate swipes with longer hold time
  // This helps RN's gesture recognizers properly detect the swipe intent
  const params = {
    durationMs: 400, // Slower swipe for RN
    pauseMs: 150, // Longer hold before moving
  };

  if (direction === 'up') {
    // For scrolling content up (revealing bottom content)
    await swipeFullScreen('up', {
      upStartYPercent: 0.75,
      upEndYPercent: 0.25,
      ...params,
    });
  } else {
    // For dismissing sheets or scrolling content down
    await swipeFullScreen('down', {
      downStartYPercent: 0.35,
      downEndYPercent: 0.85,
      ...params,
    });
  }
  await sleep(300); // Extra settle time for RN animations
}

/**
 * Dismiss a bottom sheet in RN app.
 * Uses Android back button which is more reliable than swipe gestures in RN.
 */
async function dismissSheetRN() {
  await sleep(500); // Wait for sheet to fully render
  if (driver.isAndroid) {
    // Android back button is the most reliable way to dismiss sheets in RN
    await driver.back();
  } else {
    // iOS: use swipe down gesture
    await swipeFullScreenRN('down');
  }
  await sleep(500); // Wait for dismiss animation
}
