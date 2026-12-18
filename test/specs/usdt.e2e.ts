import { randomBytes } from 'node:crypto';

import {
  completeOnboarding,
  dragOnElement,
  elementById,
  elementByText,
  enterAmount,
  getTextUnder,
  typeText,
} from '../helpers/actions';
import { tapAndExpect, tapStationaryAndExpect } from '../helpers/outcome';
import { launchFreshApp, reinstallApp } from '../helpers/setup';
import { ciIt } from '../helpers/suite';
import {
  fundUsdt,
  prepareUsdtFixture,
  settledUsdtFee,
  usdtBalance,
  usdtForkBlock,
} from '../helpers/usdt';

const describeUsdt = process.env.BITKIT_LOCAL_USDT === '1' ? describe : describe.skip;

async function openUsdtWallet() {
  await tapAndExpect({ id: 'UsdtWallet' }, { anyVisible: [{ id: 'UsdtBalance' }] });
}

async function dismissUsdtReceipt() {
  const close = elementById(driver.isAndroid ? 'Close' : 'ReceivedTransactionButton');
  if (await close.isDisplayed()) await close.click();
}

async function expectUsdtBalance(atomicBalance: bigint) {
  // The wallet rounds to cents for display. Chain assertions use the full six decimals.
  const cents = (atomicBalance + 5_000n) / 10_000n;
  const amount = `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
  await browser.waitUntil(
    async () => {
      await dismissUsdtReceipt();
      if (!(await elementById('UsdtBalance').isDisplayed())) return false;
      const displayed = await getTextUnder('UsdtBalance');
      return displayed.replace(/\s/g, '').replace(/^\$/, '') === amount;
    },
    { timeout: 90_000, interval: 1_000, timeoutMsg: `Expected USDT wallet balance ${amount}` }
  );
}

async function fundWallet(amount: string, atomicAmount: bigint) {
  await tapAndExpect(
    { id: driver.isAndroid ? 'Receive' : 'UsdtReceive' },
    { anyVisible: [{ id: 'UsdtReceiveDetails' }] }
  );
  const addressId = driver.isAndroid ? 'UsdtReceiveAddress' : 'ReceiveOnchainAddress';
  await tapStationaryAndExpect({ id: 'UsdtReceiveDetails' }, { anyVisible: [{ id: addressId }] });
  const address = (await elementById(addressId).getText()).trim();
  expect(address).toMatch(/^0x[0-9a-f]{40}$/i);
  expect(await usdtBalance(address)).toBe(0n);

  // Return to the wallet so its balance can refresh after funding.
  await launchFreshApp();
  await openUsdtWallet();

  const txid = await fundUsdt(address, amount);
  expect(txid).toMatch(/^0x[0-9a-f]{64}$/i);
  expect(await usdtBalance(address)).toBe(atomicAmount);
  await expectUsdtBalance(atomicAmount);
  return address;
}

describeUsdt('USDT on the local Arbitrum fork', () => {
  before(async () => {
    await prepareUsdtFixture();
  });

  beforeEach(async () => {
    await reinstallApp();
    await completeOnboarding({ enableUsdt: true });
    await openUsdtWallet();
    await expectUsdtBalance(0n);
  });

  ciIt('@usdt_1 - Receive USDT on Arbitrum', async () => {
    await fundWallet('3.25', 3_250_000n);
  });

  ciIt('@usdt_2 - Send USDT on Arbitrum', async () => {
    const startingBalance = 100_000_000n;
    // Leave room for first-send account deployment fees on the fork.
    const sendAmount = 25;
    const sendAtomicAmount = BigInt(sendAmount) * 1_000_000n;
    const sender = await fundWallet('100', startingBalance);
    const recipient = `0x${randomBytes(20).toString('hex')}`;
    const recipientBefore = await usdtBalance(recipient);

    await dismissUsdtReceipt();

    await tapAndExpect(
      { id: driver.isAndroid ? 'Send' : 'UsdtSend' },
      { anyVisible: [{ id: 'UsdtManual' }] }
    );
    await tapAndExpect({ id: 'UsdtManual' }, { anyVisible: [{ id: 'UsdtRecipient' }] });
    await typeText('UsdtRecipient', recipient);
    await tapAndExpect(
      { id: 'UsdtRecipientContinue' },
      { anyVisible: [{ id: 'UsdtAmount' }, { id: 'UsdtReview' }] }
    );
    await enterAmount(sendAmount);
    await tapAndExpect(
      { id: 'UsdtReview' },
      { anyVisible: [{ id: 'UsdtConfirm' }], timeout: 90_000 }
    );
    const fromBlock = await usdtForkBlock();
    await dragOnElement('GRAB', 'right', 0.95);
    await elementById('UsdtSendSuccess').waitForDisplayed({ timeout: 120_000 });

    expect((await usdtBalance(recipient)) - recipientBefore).toBe(sendAtomicAmount);
    const fee = await settledUsdtFee(sender, recipient, sendAtomicAmount, fromBlock);
    expect(fee).toBeGreaterThan(0n);
    const expectedSenderBalance = startingBalance - sendAtomicAmount - fee;
    expect(await usdtBalance(sender)).toBe(expectedSenderBalance);
    await elementByText('Close', 'exact').click();
    await expectUsdtBalance(expectedSenderBalance);
  });
});
