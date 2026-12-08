import {
  completeOnboarding,
  doNavigationClose,
  elementById,
  elementsById,
  getAccessibleText,
  swipeFullScreen,
  tap,
} from '../../helpers/actions';
import { getBackend } from '../../helpers/constants';
import { waitForMainnetWalletReady } from '../../helpers/mainnet';
import { openSettings } from '../../helpers/navigation';
import { reinstallApp } from '../../helpers/setup';
import { ciIt } from '../../helpers/suite';

function waitForSunsetWallet(checkSpark = false): Promise<void> {
  return waitForMainnetWalletReady({
    logPrefix: 'Sunset',
    includeLightningStatus: checkSpark,
    lightningConnection: 'Using Spark',
  });
}

async function waitForReceiveQr(
  accepts: (payload: string) => boolean,
  timeoutMsg: string
): Promise<string> {
  let payload = '';
  await browser.waitUntil(
    async () => {
      const codes = elementsById('QRCode');
      const count = await codes.length;
      for (let index = 0; index < count; index++) {
        const code = codes[index];
        if (!(await code.isDisplayed().catch(() => false))) continue;
        const candidate = await getAccessibleText(code);
        if (accepts(candidate)) {
          payload = candidate;
          return true;
        }
      }
      return false;
    },
    { timeout: 30_000, interval: 500, timeoutMsg }
  );
  return payload;
}

async function openSparkReceive(previousInvoice?: string): Promise<string> {
  await tap('Receive');
  await tap('Tab-spending');
  return waitForReceiveQr(
    (payload) =>
      payload !== previousInvoice && /^lnbc(?:\d+[munp]?)?1[02-9ac-hj-np-z]+$/i.test(payload),
    'Expected a fresh mainnet Lightning invoice from Spark'
  );
}

async function closeReceive(): Promise<void> {
  await swipeFullScreen('down');
  await elementById('ReceiveScreen').waitForDisplayed({ reverse: true });
  await elementById('Receive').waitForDisplayed();
}

describe('@blocktank_sunset_mainnet @blocktank_sunset_spark_mainnet - Blocktank sunset', () => {
  before(() => {
    if (!driver.isAndroid || getBackend() !== 'mainnet') {
      throw new Error('Blocktank sunset smoke requires an Android mainnet release with Spark');
    }
  });

  beforeEach(async () => {
    await reinstallApp();
    await completeOnboarding();
  });

  ciIt('@blocktank_sunset_1 - Spark funding and manual setup remain available', async () => {
    await waitForSunsetWallet(true);
    await openSettings('advanced');
    await tap('Channels');
    await tap('add_connection_button');

    await expect(elementById('FundReceive')).toBeEnabled();
    await tap('FundManual');
    for (const id of ['NodeIdInput', 'HostInput', 'PortInput']) {
      await elementById(id).waitForDisplayed();
    }
    await doNavigationClose();
    await elementById('TotalBalance-primary').waitForDisplayed();
  });

  ciIt('@blocktank_sunset_2 - Spark Lightning receive can be reopened', async () => {
    await waitForSunsetWallet(true);
    const firstInvoice = await openSparkReceive();
    await closeReceive();
    await openSparkReceive(firstInvoice);
    await closeReceive();
  });

  ciIt(
    '@blocktank_sunset_3 - On-chain receiving remains available without a Lightning channel',
    async () => {
      await waitForSunsetWallet();
      await tap('Receive');
      await tap('Tab-savings');
      await waitForReceiveQr((payload) => {
        const [address, query] = payload.split('?', 2);
        return (
          /^(?:bitcoin:)?bc1[02-9ac-hj-np-z]+$/i.test(address) &&
          !new URLSearchParams(query).has('lightning')
        );
      }, 'Expected a mainnet Savings address');
      await closeReceive();
    }
  );
});
