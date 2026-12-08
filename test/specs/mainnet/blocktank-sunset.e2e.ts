import {
  completeOnboarding,
  doNavigationClose,
  elementById,
  getReceiveAddress,
  getUriFromQRCode,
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

async function openSparkReceive(): Promise<void> {
  await tap('Receive');
  await tap('Tab-spending');
  const invoice = await getUriFromQRCode();
  if (!/^lnbc(?:\d+[munp]?)?1[02-9ac-hj-np-z]+$/i.test(invoice)) {
    throw new Error('Expected a mainnet Lightning invoice from Spark');
  }
}

async function closeReceive(): Promise<void> {
  await swipeFullScreen('down');
  await elementById('ReceiveScreen').waitForDisplayed({ reverse: true });
  await elementById('Receive').waitForDisplayed();
}

describe('@blocktank_sunset_mainnet - Blocktank sunset', () => {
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
    await openSparkReceive();
    await closeReceive();
    await openSparkReceive();
    await closeReceive();
  });

  ciIt(
    '@blocktank_sunset_3 - On-chain receiving remains available without a Lightning channel',
    async () => {
      await waitForSunsetWallet();
      const address = await getReceiveAddress();
      if (!address.startsWith('bc1')) {
        throw new Error('Expected a mainnet native SegWit receiving address');
      }
      await closeReceive();
    }
  );
});
