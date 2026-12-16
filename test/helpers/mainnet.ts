import { doNavigationClose, elementById, expectTextWithin, sleep, tap } from './actions';

const WALLET_SYNC_TIMEOUT_MS = 90_000;
const APP_STATUS_ROW_TIMEOUT_MS = 90_000;

type WaitForMainnetWalletReadyOptions = { logPrefix: string } & (
  | { readiness: 'spark' }
  | {
      readiness?: 'standard';
      includeLightningStatus?: boolean;
      lightningConnection?: 'Open' | 'Using Spark';
      electrumTimeoutMs?: number;
    }
);

export async function waitForMainnetWalletReady(
  options: WaitForMainnetWalletReadyOptions
): Promise<void> {
  const { logPrefix } = options;
  console.info(`→ [${logPrefix}] Waiting for wallet home screen...`);
  await elementById('TotalBalance-primary').waitForDisplayed({ timeout: WALLET_SYNC_TIMEOUT_MS });

  const stabilizeMs = resolveLnStabilizeDelayMs();
  console.info(
    `→ [${logPrefix}] Home screen ready, letting wallet services stabilize (${stabilizeMs / 1000}s)...`
  );
  await sleep(stabilizeMs);

  console.info(`→ [${logPrefix}] Verify app status is ready`);
  await tap('HeaderMenu');
  await tap('DrawerAppStatus');

  await expectTextWithin('Status-internet', 'Connected', { timeout: APP_STATUS_ROW_TIMEOUT_MS });
  if (options.readiness === 'spark') {
    await expectTextWithin('Status-spark', 'Connected', {
      timeout: APP_STATUS_ROW_TIMEOUT_MS,
      strategy: 'exact',
    });
    await expectTextWithin('Status-lightning_connection', 'Using Spark', {
      timeout: APP_STATUS_ROW_TIMEOUT_MS,
    });
  } else {
    const {
      includeLightningStatus = true,
      lightningConnection = 'Open',
      electrumTimeoutMs = APP_STATUS_ROW_TIMEOUT_MS,
    } = options;
    await expectTextWithin('Status-electrum', 'Connected', { timeout: electrumTimeoutMs });

    if (includeLightningStatus) {
      await expectTextWithin('Status-lightning_node', ['Running', 'Synced'], {
        // iOS can expose the row title and status together in its accessibility label.
        strategy: driver.isAndroid ? 'exact' : 'contains',
        timeout: APP_STATUS_ROW_TIMEOUT_MS,
      });
      await expectTextWithin('Status-lightning_connection', lightningConnection, {
        timeout: APP_STATUS_ROW_TIMEOUT_MS,
      });
    }
  }

  await doNavigationClose();
  console.info(`→ [${logPrefix}] App status verified`);
}

function resolveLnStabilizeDelayMs(): number {
  const fromEnv = process.env.LN_STABILIZE_DELAY_MS;
  if (fromEnv) {
    const parsed = Number.parseInt(fromEnv, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return process.env.CI ? 45_000 : 10_000;
}
