import { authenticateGateLnurl, enterGateScanPrompt } from '../helpers/gate-actions';
import { swipeAndExpect, waitAndExpect } from '../helpers/outcome';
import { openManualRecipient, rejectedRecipient } from '../helpers/send-validation';
import LNURL from 'lnurl';

import { completeOnboarding, sleep } from '../helpers/actions';
import initElectrum from '../helpers/electrum';
import { lndConfig } from '../helpers/constants';
import { reinstallApp } from '../helpers/setup';
import { ciIt } from '../helpers/suite';
import { ensureLocalFunds } from '../helpers/regtest';

// Only its format matters: the app refuses the connection before it dials the node.
const nodeUri =
  '028a8910b0048630d4eb17af25668cdd7ea6f2d8ae20956e7a06e2ae46ebcb69fc@34.65.86.104:9400';

describe('@lnurl @ios_gate - LNURL', () => {
  let electrum: Awaited<ReturnType<typeof initElectrum>> | undefined;
  let lnurlServer: any;

  before(async () => {
    await ensureLocalFunds();
    electrum = await initElectrum();

    // The LNURL server reads the node of its channel requests from LND, which needs BACKEND=local
    lnurlServer = LNURL.createServer({
      host: 'localhost',
      port: 30001,
      lightning: {
        backend: 'lnd',
        config: {
          hostname: `${lndConfig.restHost}:${lndConfig.restPort}`,
          macaroon: lndConfig.macaroonPath,
          cert: lndConfig.tls,
        },
      },
      store: { config: { noWarning: true } },
    });
  });

  after(async () => {
    await electrum?.stop();
    try {
      lnurlServer?.app?.webServer?.close?.();
    } catch {
      console.warn('Failed to close LNURL server');
    }
    await sleep(1000);
  });

  beforeEach(async () => {
    await reinstallApp();
    await completeOnboarding();
    await electrum?.waitForSync();
  });

  ciIt('@lnurl_1 - Refuses connections to other nodes and signs in with lnurl-auth', async () => {
    const refused = 'ConnectionUnsupportedToast';

    const channelRequest = await lnurlServer.generateNewUrl('channelRequest', {
      localAmt: 100_001,
      pushAmt: 20_001,
      private: 1,
    });
    await enterGateScanPrompt(channelRequest.encoded, { outcome: { appeared: [{ id: refused }] } });
    await waitAndExpect({
      all: [{ hidden: { id: refused } }, { visible: { id: 'TotalBalance-primary' } }],
    });

    await openManualRecipient();
    await rejectedRecipient(nodeUri, refused);
    await rejectedRecipient(channelRequest.encoded, refused);
    await swipeAndExpect('down', {
      all: [{ visible: { id: 'Send' } }, { hidden: { id: 'RecipientInput' } }],
    });

    const loginRequest = await lnurlServer.generateNewUrl('login');
    const loginEvent = new Promise<void>((resolve) => lnurlServer.once('login', resolve));
    await enterGateScanPrompt(loginRequest.encoded, { acceptCameraPermission: false });
    await authenticateGateLnurl();
    await loginEvent;
  });
});
