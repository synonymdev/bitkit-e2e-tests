import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { waitForMainnetWalletReady } from '../helpers/mainnet.ts';

const sparkRows = {
  'Status-internet': 'Connected',
  'Status-spark': 'Connected',
  'Status-lightning_connection': 'Using Spark',
};

function showAppStatus(t: TestContext, rows: Record<string, string>, { walletHome = true } = {}) {
  const previous = { browser: globalThis.browser, driver: globalThis.driver, $: globalThis.$ };
  const statusChecks: { id: string; timeout: number }[] = [];
  const clicks: string[] = [];
  Object.assign(globalThis, {
    driver: { isAndroid: true, isIOS: false },
    browser: {
      pause: async () => {},
      waitUntil: async (
        predicate: () => Promise<boolean>,
        { timeoutMsg }: { timeoutMsg: string }
      ) => {
        if (!(await predicate())) throw new Error(timeoutMsg);
      },
    },
    $: (selector: string) => {
      const id = selector.split('"')[1];
      return {
        isDisplayed: async () => id !== 'UsdtIntroDecline',
        waitForDisplayed: async ({ timeout }: { timeout: number }) => {
          if (id === 'TotalBalance-primary' && !walletHome)
            throw new Error('Wallet home unavailable');
          if (id.startsWith('Status-')) statusChecks.push({ id, timeout });
        },
        click: async () => void clicks.push(id),
        $: (xpath: string) => ({
          isDisplayed: async () => {
            const label = rows[id] ?? '';
            return Array.from(xpath.matchAll(/contains\(@text,'([^']+)'\)|@text='([^']+)'/g)).some(
              ([, contained, exact]) => (contained ? label.includes(contained) : label === exact)
            );
          },
        }),
      };
    },
  });
  t.after(() => Object.assign(globalThis, previous));
  return { statusChecks, clicks };
}

test('Spark readiness proceeds when Electrum and the local node are unavailable', async (t) => {
  const { statusChecks, clicks } = showAppStatus(t, {
    ...sparkRows,
    'Status-electrum': 'Could not connect to Electrum',
    'Status-lightning_node': 'Could not initiate',
  });
  await waitForMainnetWalletReady({ logPrefix: 'Test', readiness: 'spark' });
  assert.deepEqual(
    statusChecks.map(({ id }) => id),
    Object.keys(sparkRows)
  );
  assert.equal(clicks.at(-1), 'DrawerWallet');
});

for (const [status, value] of [
  ['internet', 'Offline'],
  ['spark', 'Connecting'],
  ['spark', 'Not Connected'],
  ['lightning_connection', 'Open'],
]) {
  test(`Spark readiness stops when ${status} is ${value}`, async (t) => {
    const id = `Status-${status}`;
    const { clicks } = showAppStatus(t, { ...sparkRows, [id]: value });
    await assert.rejects(waitForMainnetWalletReady({ logPrefix: 'Test', readiness: 'spark' }), {
      message: new RegExp(id),
    });
    assert.ok(!clicks.includes('DrawerWallet'));
  });
}

test('Spark readiness starts only after the restored wallet home is visible', async (t) => {
  const { clicks } = showAppStatus(t, sparkRows, { walletHome: false });
  await assert.rejects(
    waitForMainnetWalletReady({ logPrefix: 'Test', readiness: 'spark' }),
    /Wallet home unavailable/
  );
  assert.deepEqual(clicks, []);
});

test('wallet setup still requires Electrum with optional Lightning checks disabled', async (t) => {
  const { statusChecks, clicks } = showAppStatus(t, { 'Status-internet': 'Connected' });
  await assert.rejects(
    waitForMainnetWalletReady({
      logPrefix: 'Test',
      includeLightningStatus: false,
      electrumTimeoutMs: 180_000,
    }),
    /Status-electrum/
  );
  assert.deepEqual(statusChecks.at(-1), { id: 'Status-electrum', timeout: 180_000 });
  assert.ok(!clicks.includes('DrawerWallet'));
});

test('standard readiness can still require the local node and the Using Spark label', async (t) => {
  const { statusChecks } = showAppStatus(t, {
    ...sparkRows,
    'Status-electrum': 'Connected',
    'Status-lightning_node': 'Running',
  });
  await waitForMainnetWalletReady({ logPrefix: 'Test', lightningConnection: 'Using Spark' });
  assert.deepEqual(
    statusChecks.map(({ id }) => id),
    ['Status-internet', 'Status-electrum', 'Status-lightning_node', 'Status-lightning_connection']
  );
});
