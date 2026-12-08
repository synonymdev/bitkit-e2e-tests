import { execFileSync } from 'node:child_process';
import {
  dragOnElement,
  elementById,
  enterAmount,
  enterAddress,
  restoreWallet,
  tap,
  sleep,
} from '../../helpers/actions';
import { waitForMainnetWalletReady } from '../../helpers/mainnet';
import { ciIt } from '../../helpers/suite';

const PAYMENT_TIMEOUT_MS = 90_000;
const SCREEN_TRANSITION_TIMEOUT_MS = 30_000;

const ERROR_TOASTS = ['PaymentFailedToast', 'ExpiredLightningToast', 'InsufficientSpendingToast'];

type MainnetLnSuiteConfig = {
  suiteTag: string;
  testTag: string;
  receiverName: string;
  seedEnv: string;
  addressEnv: string;
  amountEnv: string;
  defaultAmountSats: number;
  useSpark?: boolean;
};

type MainnetLnReceiver = {
  seed: string;
  lnAddress: string;
  amountSats: number;
};

function resolveEnvValue(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing ${name} env var`);
  }
  return value;
}

function resolveAmountSats(name: string, defaultAmountSats: number): number {
  const amountRaw = process.env[name] ?? `${defaultAmountSats}`;
  const amountSats = Number.parseInt(amountRaw, 10);

  if (!Number.isInteger(amountSats) || amountSats <= 0) {
    throw new Error(`Invalid ${name} value: ${process.env[name]}`);
  }

  return amountSats;
}

function resolveMainnetLnReceiver(config: MainnetLnSuiteConfig): MainnetLnReceiver {
  return {
    seed: resolveEnvValue(config.seedEnv),
    lnAddress: resolveEnvValue(config.addressEnv),
    amountSats: resolveAmountSats(config.amountEnv, config.defaultAmountSats),
  };
}

async function waitForAmountScreen(): Promise<void> {
  console.info('→ [LN] Waiting for amount entry screen...');
  await elementById('N0').waitForDisplayed({ timeout: SCREEN_TRANSITION_TIMEOUT_MS });
}

async function waitForConfirmScreen(): Promise<void> {
  console.info('→ [LN] Waiting for send confirmation screen...');
  await elementById('GRAB').waitForDisplayed({ timeout: SCREEN_TRANSITION_TIMEOUT_MS });
  await sleep(500);
}

async function waitForPaymentResult(): Promise<void> {
  console.info(`→ [LN] Waiting for payment result (timeout: ${PAYMENT_TIMEOUT_MS / 1000}s)...`);
  await browser.waitUntil(
    async () => {
      const success = await elementById('SendSuccess')
        .isDisplayed()
        .catch(() => false);
      if (success) {
        console.info('→ [LN] Payment succeeded');
        return true;
      }

      for (const toastId of ERROR_TOASTS) {
        const visible = await elementById(toastId)
          .isDisplayed()
          .catch(() => false);
        if (visible) {
          throw new Error(`Payment failed with error toast: ${toastId}`);
        }
      }

      return false;
    },
    {
      timeout: PAYMENT_TIMEOUT_MS,
      interval: 3_000,
      timeoutMsg: `Payment did not complete within ${PAYMENT_TIMEOUT_MS / 1000}s`,
    }
  );
}

function sparkPaymentIds(): string[] {
  const capabilities = driver.capabilities as Record<string, unknown>;
  const serial =
    process.env.ANDROID_SERIAL ??
    process.env.ANDROID_UDID ??
    capabilities['appium:udid'] ??
    capabilities.udid ??
    capabilities.deviceUDID;
  if (!driver.isAndroid || typeof serial !== 'string' || !serial || serial === 'auto') {
    throw new Error('WOS Spark smoke requires a dedicated Android emulator');
  }
  const logs = execFileSync('adb', ['-s', serial, 'logcat', '-d', '-s', 'APP:I'], {
    encoding: 'utf8',
    timeout: 10_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return Array.from(logs.matchAll(/Sent Spark payment '([^']+)'/g), (match) => match[1]);
}

async function sendPaymentToLnAddress(
  receiver: MainnetLnReceiver,
  useSpark = false
): Promise<void> {
  console.info('→ [LN] Restoring wallet...');
  await restoreWallet(receiver.seed, {
    expectBackupSheet: false,
    reinstall: false,
  });

  await waitForMainnetWalletReady({
    logPrefix: 'LN',
    lightningConnection: useSpark ? 'Using Spark' : 'Open',
  });

  console.info(`→ [LN] Entering address: ${receiver.lnAddress}`);
  await enterAddress(receiver.lnAddress, { acceptCameraPermission: false, addressTimeout: 60_000 });
  await waitForAmountScreen();

  console.info(`→ [LN] Entering amount: ${receiver.amountSats} sats`);
  await enterAmount(receiver.amountSats);
  await tap('ContinueAmount');

  await waitForConfirmScreen();
  const previousSparkPayments = useSpark ? new Set(sparkPaymentIds()) : undefined;
  console.info('→ [LN] Swiping to send...');
  await dragOnElement('GRAB', 'right', 0.95);

  await waitForPaymentResult();
  if (previousSparkPayments) {
    await browser.waitUntil(
      async () => sparkPaymentIds().some((id) => !previousSparkPayments.has(id)),
      {
        timeout: SCREEN_TRANSITION_TIMEOUT_MS,
        interval: 1_000,
        timeoutMsg: 'No Spark SDK send was recorded for the successful payment',
      }
    );
    console.info('→ [LN] Spark SDK send verified');
  }
  await tap('Close');
  console.info('→ [LN] Test complete');
}

function defineMainnetLnSuite(config: MainnetLnSuiteConfig): void {
  describe(`${config.suiteTag} - ${config.receiverName} smoke`, () => {
    let receiver: MainnetLnReceiver;

    before(() => {
      receiver = resolveMainnetLnReceiver(config);
    });

    const paymentRail = config.useSpark ? ' via Spark' : '';
    ciIt(
      `${config.testTag} - Can pay ${config.receiverName} LN address${paymentRail}`,
      async () => {
        await sendPaymentToLnAddress(receiver, config.useSpark);
      }
    );
  });
}

defineMainnetLnSuite({
  suiteTag: '@strike_mainnet',
  testTag: '@strike_1',
  receiverName: 'Strike',
  seedEnv: 'STRIKE_SEED',
  addressEnv: 'STRIKE_LN_ADDR',
  amountEnv: 'STRIKE_AMOUNT_SATS',
  defaultAmountSats: 5,
});

defineMainnetLnSuite({
  suiteTag: '@wos_mainnet @wos_spark_mainnet',
  testTag: '@wos_1',
  receiverName: 'Wallet of Satoshi',
  seedEnv: 'WOS_SEED',
  addressEnv: 'WOS_LN_ADDR',
  amountEnv: 'WOS_AMOUNT_SATS',
  defaultAmountSats: 5,
  useSpark: true,
});
