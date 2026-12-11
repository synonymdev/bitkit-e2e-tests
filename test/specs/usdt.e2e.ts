import { randomBytes } from 'node:crypto';

import {
  completeOnboarding,
  dragOnElement,
  elementById,
  elementByIdPrefix,
  elementByText,
  enterAmount,
  expectTextWithin,
  tap,
  typeText,
} from '../helpers/actions';
import { tapAndExpect } from '../helpers/outcome';
import { launchFreshApp, reinstallApp } from '../helpers/setup';
import { ciIt } from '../helpers/suite';
import { fundUsdt, mineUsdtBlocks, prepareUsdtFixture, usdtBalance } from '../helpers/usdt';

const describeUsdt = process.env.BITKIT_LOCAL_USDT === '1' ? describe : describe.skip;

async function openUsdtWallet() {
  await tapAndExpect({ id: 'UsdtWallet' }, { anyVisible: [{ id: 'UsdtBalance' }] });
}

async function expectUsdtBalance(atomicBalance: bigint) {
  // The wallet rounds to cents for display. Chain assertions use the full six decimals.
  const cents = (atomicBalance + 5_000n) / 10_000n;
  const amount = `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
  await expectTextWithin('UsdtBalance', [amount, `$ ${amount}`, `$${amount}`], {
    strategy: 'exact',
    timeout: 90_000,
  });
}

async function fundWallet(amount: string, atomicAmount: bigint) {
  await tapAndExpect(
    { id: driver.isAndroid ? 'Receive' : 'UsdtReceive' },
    { anyVisible: [{ id: 'UsdtReceiveDetails' }] }
  );
  const addressId = driver.isAndroid ? 'UsdtReceiveAddress' : 'ReceiveOnchainAddress';
  await tapAndExpect({ id: 'UsdtReceiveDetails' }, { anyVisible: [{ id: addressId }] });
  const address = (await elementById(addressId).getText()).trim();
  expect(address).toMatch(/^0x[0-9a-f]{40}$/i);
  expect(await usdtBalance(address)).toBe(0n);

  // Return to the wallet before funding so the receipt can be presented.
  await launchFreshApp();
  await openUsdtWallet();

  const txid = await fundUsdt(address, amount);
  // Advance the fork so wallet history can observe the confirmed transfer.
  await mineUsdtBlocks();
  expect(await usdtBalance(address)).toBe(atomicAmount);

  const closeReceipt = driver.isAndroid ? 'Close' : 'ReceivedTransactionButton';
  await tap(closeReceipt, { timeout: 120_000 });
  await expectUsdtBalance(atomicAmount);
  return { address, txid };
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
    const { txid } = await fundWallet('3.25', 3_250_000n);
    expect(txid).toMatch(/^0x[0-9a-f]{64}$/i);

    const activity = elementByIdPrefix('UsdtActivity-');
    await activity.waitForDisplayed({ timeout: 90_000 });
    await activity.click();
    await elementByText('Confirmed', 'exact').waitForDisplayed();
    await tap('UsdtActivityDetails');
    await expectTextWithin('UsdtActivityTxId', txid);
  });

  ciIt('@usdt_2 - Send USDT on Arbitrum', async () => {
    const startingBalance = 100_000_000n;
    // Leave room for first-send account deployment fees on the fork.
    const sendAmount = 25;
    const sendAtomicAmount = BigInt(sendAmount) * 1_000_000n;
    const { address: sender } = await fundWallet('100', startingBalance);
    const recipient = `0x${randomBytes(20).toString('hex')}`;
    const recipientBefore = await usdtBalance(recipient);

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
    await dragOnElement('GRAB', 'right', 0.95);
    await elementById('UsdtSendSuccess').waitForDisplayed({ timeout: 120_000 });

    expect((await usdtBalance(recipient)) - recipientBefore).toBe(sendAtomicAmount);
    const senderAfter = await usdtBalance(sender);
    expect(startingBalance - senderAfter).toBeGreaterThan(sendAtomicAmount);
    await elementByText('Close', 'exact').click();
    await expectUsdtBalance(senderAfter);
  });
});
