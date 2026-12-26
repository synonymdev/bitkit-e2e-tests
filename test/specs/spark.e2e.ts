import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { encode } from 'bip21';
import {
  acknowledgeReceivedPayment,
  addSendTag,
  completeOnboarding,
  confirmInputOnKeyboard,
  dragOnElement,
  elementById,
  elementByText,
  enterAmount,
  expectSavingsBalance,
  expectSpendingBalance,
  expectTextWithin,
  formatSats,
  getAddressFromQRCode,
  getAmountUnder,
  getClipboardPlaintext,
  getReceiveAddress,
  getSavingsBalance,
  getSeed,
  getSpendingBalance,
  handleOver50PercentAlert,
  restoreWallet,
  selectSendFundingSource,
  swipeFullScreen,
  tap,
  tryDismissQuickPayIntroIfVisible,
  waitForBackup,
  waitForWalletHomeCondition,
} from '../helpers/actions';
import { confirmGateAction, enterGateAddress } from '../helpers/gate-actions';
import { doNavigationClose, openSettings } from '../helpers/navigation';
import {
  tapAndExpect,
  tapStationaryAndExpect,
  typeAndExpect,
  waitAndExpect,
} from '../helpers/outcome';
import { editGateLightningInvoice } from '../helpers/receive-invoice';
import { getExternalAddress } from '../helpers/regtest';
import { launchFreshApp, reinstallApp } from '../helpers/setup';
import { ciIt } from '../helpers/suite';

const runCommand = promisify(execFile);
const describeSpark = process.env.BITKIT_LOCAL_SPARK === '1' ? describe : describe.skip;
const lightningFundingSats = 10_000;
// The pinned provider charges 2 sats plus 4,000 ppm and does not support wallet leaf swaps.
// Fund the exact total so paying Alice does not require breaking a leaf to make change.
const sendSats = 1_000;
const sendFeeSats = 6;
const sendFundingSats = sendSats + sendFeeSats;
const sparkChainUrl = process.env.SPARK_LOCAL_CHAIN_URL ?? 'http://127.0.0.1:23090/api';

type SparkTransaction = {
  txid: string;
  fee: number;
  vin: { txid: string }[];
  vout: { scriptpubkey_address?: string; value: number }[];
  status: { confirmed: boolean };
};

async function sparkFixture(...args: string[]): Promise<string> {
  const { stdout } = await runCommand(resolve(__dirname, '../../scripts/local-backend'), args, {
    timeout: 120_000,
  });
  return stdout.trim();
}

async function sparkChain<T>(path: string): Promise<T> {
  const response = await fetch(`${sparkChainUrl}${path}`, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`Spark chain GET ${path} returned ${response.status}`);
  return response.json() as Promise<T>;
}

async function waitForSparkChainTransaction(
  readTransactions: () => Promise<SparkTransaction[]>,
  description: string
): Promise<SparkTransaction> {
  let matches: SparkTransaction[] = [];
  await browser.waitUntil(
    async () => {
      matches = await readTransactions();
      expect(matches.length).toBeLessThanOrEqual(1);
      return matches.length === 1;
    },
    { timeout: 120_000, interval: 2_000, timeoutMsg: `Spark chain did not see ${description}` }
  );
  return matches[0];
}

async function openSparkConnection() {
  await openSettings('advanced');
  await tapAndExpect({ id: 'Channels' }, { anyVisible: [{ id: 'SparkConnection' }] });
  await tapAndExpect(
    { id: 'SparkConnection' },
    { anyVisible: [{ id: 'SparkBalance' }, { id: 'SparkDepositAddress' }] }
  );
  // Android can expose a clipped balance row before its amount is on screen.
  const balance = driver.isAndroid
    ? $('//*[@resource-id="SparkBalance"]//*[@resource-id="MoneyText"]')
    : elementById('SparkBalance');
  if (!(await balance.isDisplayed())) {
    await swipeFullScreen('up', { upStartYPercent: 0.68, upEndYPercent: 0.34 });
    await balance.waitForDisplayed();
  }
}

async function receiveSparkLightning(
  amount = lightningFundingSats,
  { note, tag }: { note?: string; tag?: string } = {}
) {
  const originalInvoice = await getReceiveAddress('lightning');
  await editGateLightningInvoice();
  await tapAndExpect({ id: 'ReceiveNumberPadTextField' }, { anyVisible: [{ id: 'N1' }] });
  await enterAmount(amount);
  await tapAndExpect({ id: 'ReceiveNumberPadSubmit' }, { anyVisible: [{ id: 'ShowQrReceive' }] });
  if (note) {
    await typeAndExpect('ReceiveNote', note, {}, { verifyClear: true });
    await confirmInputOnKeyboard();
  }
  if (tag) {
    await tapAndExpect({ id: 'TagsAdd' }, { anyVisible: [{ id: 'TagInputReceive' }] });
    await typeAndExpect('TagInputReceive', tag, {}, { verifyClear: true });
    await tapAndExpect({ id: 'ReceiveTagsSubmit' }, { anyVisible: [{ id: 'ShowQrReceive' }] });
  }
  await tapAndExpect({ id: 'ShowQrReceive' }, { anyVisible: [{ id: 'QRCode' }] });
  const invoice = await getAddressFromQRCode('lightning');
  expect(invoice).not.toBe(originalInvoice);
  await swipeFullScreen('down');

  await sparkFixture('spark-pay', invoice);
  await acknowledgeReceivedPayment({ timeout: 90_000 });
  await expectFundedSparkWallet(amount);
}

async function createFixtureInvoice(
  sats = sendSats
): Promise<{ invoice: string; paymentHash: string }> {
  const { invoice, payment_hash: paymentHash } = JSON.parse(
    await sparkFixture('spark-invoice', String(sats))
  );
  return { invoice, paymentHash };
}

async function confirmSparkSend(paymentHash: string) {
  await dragOnElement('GRAB', 'right', 0.95);
  await handleOver50PercentAlert();
  await expectSparkSendSettled(paymentHash);
}

async function expectSparkSendSettled(paymentHash: string) {
  await waitAndExpect({
    anyVisible: [{ id: 'SendSuccess' }, { id: 'SendFailure' }],
    timeout: 90_000,
  });
  await expect(elementById('SendSuccess')).toBeDisplayed();
  await tapAndExpect({ id: 'Close' }, { anyVisible: [{ id: 'TotalBalance-primary' }] });

  await browser.waitUntil(
    async () => {
      const payment = JSON.parse(await sparkFixture('spark-payment-details', paymentHash));
      return (
        payment.status === 'SUCCEEDED' &&
        payment.direction === 'INBOUND' &&
        Number(payment.amount_msat) === sendSats * 1_000
      );
    },
    {
      timeout: 60_000,
      interval: 2_000,
      timeoutMsg: 'The fixture recipient did not settle the Spark payment',
    }
  );
}

async function enableQuickPay() {
  await openSettings();
  // The intro opens first when its timed sheet has not shown on home yet.
  await tapAndExpect(
    { id: 'QuickpaySettings' },
    { anyVisible: [{ id: 'QuickpayToggle' }, { id: 'QuickpayIntro-button' }] }
  );
  if (await elementById('QuickpayIntro-button').isDisplayed()) {
    await tapAndExpect({ id: 'QuickpayIntro-button' }, { anyVisible: [{ id: 'QuickpayToggle' }] });
  }
  await tap('QuickpayToggle');
  await doNavigationClose();
}

/**
 * The history @spark_6 leaves: a tagged send above a received payment with a note.
 * The row of a sent payment includes its fee, so both rows show the same amount.
 */
async function expectNotedHistory(note: string) {
  await expectTextWithin('ActivityShort-0', '-');
  await expectTextWithin('ActivityShort-0', formatSats(sendSats + sendFeeSats));
  await expectTextWithin('ActivityShort-1', '+');
  await expectTextWithin('ActivityShort-1', formatSats(sendFundingSats));
  await tapAndExpect(
    { id: 'ActivityShort-1' },
    { all: [{ textWithin: { id: 'InvoiceNote', text: note, strategy: 'contains' } }] }
  );
  await doNavigationClose();
}

/** Sends a confirmed deposit to Savings and returns its txid. Starts and ends on home. */
async function fundSavings(sats: number): Promise<string> {
  const savingsAddress = await getReceiveAddress('bitcoin');
  await swipeFullScreen('down');
  const txid = await sparkFixture('spark-fund', savingsAddress, String(sats));
  await waitForSparkTransaction(txid, /^in the mempool$/);
  await sparkFixture('spark-mine');
  await waitForSparkTransaction(txid, /^confirmed at /);
  await acknowledgeReceivedPayment({ timeout: 90_000 });
  return txid;
}

/** Moves a payment under review from Spending to Savings: a menu on Android, a toggle on iOS. */
async function switchReviewToSavings() {
  await tapAndExpect(
    { id: 'SendConfirmToggleDetails' },
    { anyVisible: [{ id: 'SendConfirmAssetButton' }] }
  );
  await expectTextWithin('SendConfirmAssetButton', 'SPENDING');
  if (driver.isAndroid) await selectSendFundingSource('Savings');
  else await tap('SendConfirmAssetButton');
  await expectTextWithin('SendConfirmAssetButton', 'SAVINGS');
}

/** Both apps drop a swipe while the mining fee loads. Wait until the fee row shows a settled fee. */
async function waitForReviewMiningFee() {
  const fee = driver.isAndroid
    ? $('android=new UiSelector().textMatches(".+[(]₿.*[1-9].*[)]")')
    : $(
        '-ios predicate string:type == "XCUIElementTypeButton" AND label BEGINSWITH[c] "Speed and fee" AND label MATCHES ".*[1-9].*"'
      );
  let previous: string | undefined;
  await browser.waitUntil(
    async () => {
      const current = (await fee.isDisplayed())
        ? await (driver.isAndroid ? fee.getText() : fee.getAttribute('label'))
        : undefined;
      const settled = current !== undefined && current === previous;
      previous = current;
      return settled;
    },
    { timeout: 60_000, interval: 2_000, timeoutMsg: 'The mining fee did not load on the review' }
  );
}

async function copySparkDepositAddress() {
  const readClipboard = () =>
    driver.isIOS
      ? driver.execute<string, [{ encoding: string }]>('mobile: getPasteboard', {
          encoding: 'utf8',
        })
      : getClipboardPlaintext();
  if (driver.isIOS) {
    await driver.execute('mobile: setPasteboard', { content: '', encoding: 'utf8' });
  }
  const oldClipboard = (await readClipboard()).trim();
  await tap('SparkDepositAddress');
  let address = '';
  await browser.waitUntil(
    async () => {
      address = (await readClipboard()).trim();
      return address !== oldClipboard && /^bcrt1[qp][02-9ac-hj-np-z]+$/.test(address);
    },
    {
      timeout: 15_000,
      interval: 500,
      timeoutMsg: 'Spark did not copy a fresh regtest deposit address',
    }
  );
  return address;
}

async function scrollToEndOfSparkDetails() {
  const elementId = await elementById('SparkScrollView').elementId;
  await browser.waitUntil(
    async () =>
      (await driver.execute('mobile: scrollGesture', {
        elementId,
        direction: 'down',
        percent: 1,
      })) === false,
    { timeout: 15_000, timeoutMsg: 'Could not reach the end of the Spark details' }
  );
}

async function getSparkDepositClaimFee(txid: string) {
  const deposit = elementById('SparkDeposit');
  const claimFee = elementByText('Claim fee', 'exact');
  await browser.waitUntil(
    async () => {
      if ((await deposit.isDisplayed()) && (await claimFee.isDisplayed())) return true;
      // On iOS the fixed transfer buttons sit below the details scroll view.
      await swipeFullScreen('up', { upStartYPercent: 0.65, upEndYPercent: 0.35 });
      return false;
    },
    { timeout: 90_000, interval: 1_500, timeoutMsg: 'Spark did not display the claimed deposit' }
  );
  if (driver.isAndroid) {
    await scrollToEndOfSparkDetails();
    // On a fresh wallet the history starts below the balance and ends at the bottom of this view.
    // Seeing both boundaries makes the row count include the entire history on Android.
    await expect(elementById('SparkBalance')).toBeDisplayed();
  }
  const depositRows = $$(
    '//*[@resource-id="SparkDeposit"] | //XCUIElementTypeButton[@name="SparkDeposit"]'
  );
  expect(await depositRows.length).toBe(1);
  await expectTextWithin('SparkDeposit', txid.slice(0, 8));

  const feeAmount = $(
    driver.isIOS
      ? '//XCUIElementTypeStaticText[@label="Claim fee"]/following-sibling::XCUIElementTypeStaticText[1]'
      : '//*[@text="Claim fee"]/following-sibling::*[@resource-id="MoneyText"][1]'
  );
  const digits = (await feeAmount.getText()).replace(/[^\d]/g, '');
  if (!digits) throw new Error('The Spark deposit claim fee was not displayed in sats');
  return Number(digits);
}

async function waitForSparkTransaction(txid: string, status: RegExp) {
  await browser.waitUntil(
    async () => {
      try {
        const transaction = JSON.parse(await sparkFixture('spark-tx', txid));
        return status.test(transaction.status);
      } catch (error) {
        if (String(error).includes('did not answer')) return false;
        throw error;
      }
    },
    {
      timeout: 30_000,
      interval: 1_000,
      timeoutMsg: `Spark transaction ${txid} did not reach ${status}`,
    }
  );
}

async function waitForSparkWalletHome(condition: () => Promise<boolean>) {
  const backupLater = elementById('BackupIntroViewCancel');
  const quickPay = elementById(
    driver.isAndroid ? 'QuickpayIntro-button' : 'QuickpayIntroDescription'
  );
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    let backupVisible = false;
    let quickPayVisible = false;
    let readySince: number | undefined;
    await waitForWalletHomeCondition(
      async () => {
        backupVisible = await backupLater.isDisplayed();
        quickPayVisible = !backupVisible && (await quickPay.isDisplayed());
        if (backupVisible || quickPayVisible) return true;
        if (!(await condition())) {
          readySince = undefined;
          return false;
        }
        // Funded-wallet reminders can appear two seconds after Home appears.
        readySince ??= Date.now();
        return Date.now() - readySince >= 2_500;
      },
      { timeout: Math.max(1, deadline - Date.now()) }
    );
    if (backupVisible) {
      if (await backupLater.isDisplayed()) await backupLater.click();
    } else if (quickPayVisible) {
      await tryDismissQuickPayIntroIfVisible();
    } else {
      return;
    }
  }
  throw new Error('Spark wallet home did not settle');
}

async function expectFundedSparkWallet(amount: number) {
  await expectSparkWalletBalances(0, amount);
}

async function expectSparkWalletBalances(savingsSats: number, spendingSats: number) {
  await waitForSparkWalletHome(async () => {
    return (
      (await elementById('ActivitySpending').isDisplayed()) &&
      (await elementById('ActivitySavings').isDisplayed()) &&
      (await getSpendingBalance()) === spendingSats &&
      (await getSavingsBalance()) === savingsSats
    );
  });
}

describeSpark('Spark on local regtest', () => {
  beforeEach(async () => {
    await reinstallApp();
    await completeOnboarding();
    await openSparkConnection();
    expect(await getAmountUnder('SparkBalance')).toBe(0);
  });

  ciIt('@spark_1 - Receive a Lightning payment into Spark', async () => {
    await doNavigationClose();
    await receiveSparkLightning();
    await expectTextWithin('ActivityShort-0', '+');
    await expectTextWithin('ActivityShort-0', formatSats(lightningFundingSats));

    await openSparkConnection();
    expect(await getAmountUnder('SparkBalance')).toBe(lightningFundingSats);
  });

  ciIt('@spark_2 - Send a Lightning payment from Spark', async () => {
    await doNavigationClose();
    await receiveSparkLightning(sendFundingSats);

    const { invoice, paymentHash } = await createFixtureInvoice();
    await waitForSparkWalletHome(() => elementById('Send').isDisplayed());
    await enterGateAddress(invoice);
    await expectTextWithin('ReviewAmount-primary', formatSats(sendSats));
    await confirmSparkSend(paymentHash);

    await expectTextWithin('ActivityShort-0', '-');
    await expectTextWithin('ActivityShort-0', 'Sent');
    await expectTextWithin('ActivityShort-1', '+');
    await expectTextWithin('ActivityShort-1', formatSats(sendFundingSats));
    await expect(elementById('ActivityShort-2')).not.toExist();
    await tapAndExpect({ id: 'ActivityShort-0' }, { anyVisible: [{ id: 'ActivityAmount' }] });
    expect(await getAmountUnder('ActivityAmount')).toBe(sendSats);
    expect(await getAmountUnder('ActivityFee')).toBe(sendFeeSats);
    await tapAndExpect({ id: 'NavigationBack' }, { anyVisible: [{ id: 'TotalBalance-primary' }] });
    await expectSpendingBalance(0);
    await expectSavingsBalance(0);
    await openSparkConnection();
    expect(await getAmountUnder('SparkBalance')).toBe(0);
  });

  ciIt('@spark_3 - Confirm an on-chain deposit into Spark', async () => {
    const depositSats = 100_000;
    const address = await copySparkDepositAddress();
    const txid = await sparkFixture('spark-fund', address, String(depositSats));

    await waitForSparkTransaction(txid, /^in the mempool$/);
    const pending = JSON.parse(await sparkFixture('spark-tx', txid));
    expect(pending.status).toBe('in the mempool');
    expect(pending.outputs).toContainEqual({ address, value: depositSats });

    // On the local provider the wallet can claim deposits before their first confirmation.
    await sparkFixture('spark-mine');
    await waitForSparkTransaction(txid, /^confirmed at /);
    const feeSats = await getSparkDepositClaimFee(txid);
    expect(feeSats).toBeLessThan(depositSats);
    const creditedSats = depositSats - feeSats;
    await doNavigationClose();
    await expectFundedSparkWallet(creditedSats);

    await launchFreshApp();
    await expectFundedSparkWallet(creditedSats);
    await openSparkConnection();
    expect(await getAmountUnder('SparkBalance')).toBe(creditedSats);
    expect(await getSparkDepositClaimFee(txid)).toBe(feeSats);
  });

  ciIt('@spark_4 - Transfer Savings to Spark Spending at Normal speed', async () => {
    const fundingSats = 200_000;
    const transferSats = 50_000;
    const depositAddress = await copySparkDepositAddress();
    // The copy toast covers the drawer button.
    await elementByText('Copied To Clipboard').waitForDisplayed({ reverse: true, timeout: 10_000 });
    await doNavigationClose();
    const fundingTxid = await fundSavings(fundingSats);
    await expectSparkWalletBalances(fundingSats, 0);

    await tapAndExpect({ id: 'ActivitySavings' }, { anyVisible: [{ id: 'TransferToSpending' }] });
    await tapAndExpect(
      { id: 'TransferToSpending' },
      { anyVisible: [{ id: 'SpendingIntro-button' }] }
    );
    await tapAndExpect({ id: 'SpendingIntro-button' }, { anyVisible: [{ id: 'N5' }] });
    await elementById('N5').waitForEnabled();
    await enterAmount(transferSats);
    await tapAndExpect(
      { id: 'SpendingAmountContinue' },
      {
        anyVisible: [{ id: 'SpendingConfirmLater' }],
        timeout: 90_000,
      }
    );
    await tap('SpendingConfirmLater');
    await dragOnElement('GRAB', 'right', 0.95);

    const deposit = await waitForSparkChainTransaction(
      () => sparkChain<SparkTransaction[]>(`/address/${depositAddress}/txs/mempool`),
      'the transfer to the wallet’s Spark deposit address'
    );
    expect(deposit.vin).toEqual(
      expect.arrayContaining([expect.objectContaining({ txid: fundingTxid })])
    );
    expect(deposit.vout).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scriptpubkey_address: depositAddress, value: transferSats }),
      ])
    );

    // Normal speed must also work when Spark waits for three confirmations to claim.
    for (let confirmation = 0; confirmation < 3; confirmation++) {
      await sparkFixture('spark-mine');
    }
    await waitForSparkTransaction(deposit.txid, /^confirmed at /);
    await elementById('TransferSuccess').waitForDisplayed({ timeout: 120_000 });
    await tap('TransferSuccess-button');
    await waitForSparkWalletHome(() => elementById('ActivitySpending').isDisplayed());

    await openSparkConnection();
    const claimFeeSats = await getSparkDepositClaimFee(deposit.txid);
    expect(claimFeeSats).toBeLessThan(transferSats);
    const spendingSats = transferSats - claimFeeSats;
    expect(await getAmountUnder('SparkBalance')).toBe(spendingSats);
    await doNavigationClose();
    await expectSparkWalletBalances(fundingSats - transferSats - deposit.fee, spendingSats);
    await launchFreshApp();
    await expectSparkWalletBalances(fundingSats - transferSats - deposit.fee, spendingSats);
  });

  ciIt('@spark_5 - Transfer all Spark Spending to Savings', async () => {
    const fundingSats = 100_000;
    await doNavigationClose();
    await receiveSparkLightning(fundingSats);

    await tapAndExpect({ id: 'ActivitySpending' }, { anyVisible: [{ id: 'TransferToSavings' }] });
    await tapAndExpect(
      { id: 'TransferToSavings' },
      { anyVisible: [{ id: 'SavingsIntro-button' }] }
    );
    await tapAndExpect({ id: 'SavingsIntro-button' }, { anyVisible: [{ id: 'GRAB' }] });
    const fee = driver.isAndroid
      ? $(
          '//*[@text="SPARK FEE"]/following-sibling::*[@resource-id="MoneyText" or .//*[@resource-id="MoneyText"]][1]/descendant-or-self::*[@resource-id="MoneyText"]'
        )
      : $('-ios predicate string:name == "SavingsSparkFee" AND label MATCHES ".*[1-9].*"');
    await fee.waitForDisplayed({ timeout: 90_000 });
    const quotedFeeSats = Number((await fee.getText()).replace(/[^\d]/g, ''));
    expect(quotedFeeSats).toBeGreaterThan(0);
    expect(quotedFeeSats).toBeLessThan(fundingSats);

    const pendingBefore = new Set(await sparkChain<string[]>('/mempool/txids'));
    await dragOnElement('GRAB', 'right', 0.95);
    await waitAndExpect({
      anyVisible: [{ id: 'TransferSuccess' }, { id: 'SavingsSparkFailed' }],
      timeout: 90_000,
    });
    await expect(elementById('TransferSuccess')).toBeDisplayed();
    await tap('TransferSuccess-button');

    // The provider broadcasts after it accepts the withdrawal. Match the payout using the
    // quoted net amount and verify its txid against the Spark history after confirmation.
    const savingsSats = fundingSats - quotedFeeSats;
    const isPayout = ({ value, scriptpubkey_address: address }: SparkTransaction['vout'][number]) =>
      value === savingsSats && address?.startsWith('bcrt1');
    const payout = await waitForSparkChainTransaction(async () => {
      const txids = (await sparkChain<string[]>('/mempool/txids')).filter(
        (id) => !pendingBefore.has(id)
      );
      const transactions = await Promise.all(
        txids.map((id) => sparkChain<SparkTransaction>(`/tx/${id}`))
      );
      return transactions.filter((tx) => tx.vout.some(isPayout));
    }, `the ${savingsSats}-sat Spark withdrawal payout`);
    expect(payout.vout.filter(isPayout)).toHaveLength(1);
    await sparkFixture('spark-mine');
    await waitForSparkTransaction(payout.txid, /^confirmed at /);

    await launchFreshApp();
    await expectSparkWalletBalances(savingsSats, 0);
    await openSparkConnection();
    expect(await getAmountUnder('SparkBalance')).toBe(0);
    const withdrawal = elementById('SparkWithdrawal');
    await browser.waitUntil(
      async () => {
        if (await withdrawal.isDisplayed()) return true;
        await swipeFullScreen('up', { upStartYPercent: 0.65, upEndYPercent: 0.35 });
        return false;
      },
      { timeout: 90_000, interval: 1_500, timeoutMsg: 'Spark did not display the withdrawal' }
    );
    // Compose can expose the row before its transaction ID scrolls into view.
    if (driver.isAndroid) await scrollToEndOfSparkDetails();
    await expectTextWithin('SparkWithdrawal', payout.txid.slice(0, 8));
    const withdrawals = $$(
      '//*[@resource-id="SparkWithdrawal"] | //XCUIElementTypeButton[@name="SparkWithdrawal"]'
    );
    expect(await withdrawals.length).toBe(1);
  });

  ciIt(
    '@spark_6 - Keep notes, tags and history of Lightning payments after a restore',
    async () => {
      const note = 'note 111';
      await doNavigationClose();
      await receiveSparkLightning(sendFundingSats, { note, tag: 'rtag' });

      const { invoice, paymentHash } = await createFixtureInvoice();
      await waitForSparkWalletHome(() => elementById('Send').isDisplayed());
      await enterGateAddress(invoice);
      await expectTextWithin('ReviewAmount-primary', formatSats(sendSats));
      await addSendTag('stag');
      await confirmSparkSend(paymentHash);
      await expectFundedSparkWallet(0);
      await expectNotedHistory(note);

      await tapAndExpect({ id: 'ActivityShowAll' }, { anyVisible: [{ id: 'Activity-1' }] });
      await expectTextWithin('Activity-1', '-');
      await expectTextWithin('Activity-2', '+');
      for (const [tab, sign] of [
        ['Tab-sent', '-'],
        ['Tab-received', '+'],
      ]) {
        await tapAndExpect(
          { id: tab },
          { all: [{ textWithin: { id: 'Activity-1', text: sign, strategy: 'contains' } }] }
        );
        await elementById('Activity-2').waitForDisplayed({ reverse: true });
      }
      await tap('Tab-other');
      await elementById('Activity-1').waitForDisplayed({ reverse: true });
      await tap('Tab-all');
      for (const [tag, sign] of [
        ['rtag', '+'],
        ['stag', '-'],
      ]) {
        await tap('TagsPrompt');
        await tapStationaryAndExpect(
          { id: `Tag-${tag}` },
          { all: [{ textWithin: { id: 'Activity-1', text: sign, strategy: 'contains' } }] }
        );
        await elementById('Activity-2').waitForDisplayed({ reverse: true });
        await tap(`Tag-${tag}-delete`);
      }
      await tap('NavigationBack');

      const seed = await getSeed();
      await waitForBackup();
      await restoreWallet(seed);
      await expectFundedSparkWallet(0);
      await expectNotedHistory(note);
    }
  );

  ciIt('@spark_7 - Pay a unified recipient and a QuickPay invoice from Spark', async () => {
    await doNavigationClose();
    await receiveSparkLightning(sendFundingSats);

    const unified = await createFixtureInvoice();
    await waitForSparkWalletHome(() => elementById('Send').isDisplayed());
    await enterGateAddress(
      encode(await getExternalAddress(), {
        lightning: unified.invoice,
        amount: sendSats / 100_000_000,
      })
    );
    await expectTextWithin('ReviewAmount-primary', formatSats(sendSats));
    await confirmSparkSend(unified.paymentHash);
    await expectFundedSparkWallet(0);

    await enableQuickPay();
    await receiveSparkLightning(sendFundingSats);
    const quickPay = await createFixtureInvoice();
    await waitForSparkWalletHome(() => elementById('Send').isDisplayed());
    // QuickPay sends without a review, so the result is the next stop.
    await enterGateAddress(quickPay.invoice, {
      acceptCameraPermission: false,
      outcome: {
        anyVisible: [{ id: 'SendSuccess' }, { id: 'SendFailure' }],
        timeout: 90_000,
      },
    });
    await expectSparkSendSettled(quickPay.paymentHash);
    await expectFundedSparkWallet(0);
  });

  ciIt('@spark_8 - Pay a unified recipient from Savings instead of Spark', async () => {
    const savingsSats = 100_000;
    // Lightning does not pay here, so the Spark balance only has to cover the amount and its fee.
    const sparkSats = 25_000;
    // Large enough that the mining fee stays under half of it, and under half of Savings.
    const amountSats = 20_000;
    await doNavigationClose();
    await receiveSparkLightning(sparkSats);
    await fundSavings(savingsSats);
    await expectSparkWalletBalances(savingsSats, sparkSats);

    const { invoice } = await createFixtureInvoice(amountSats);
    const recipient = await getExternalAddress();
    await enterGateAddress(
      encode(recipient, { lightning: invoice, amount: amountSats / 100_000_000 })
    );
    await switchReviewToSavings();
    await expectTextWithin('ReviewAmount-primary', formatSats(amountSats));
    await waitForReviewMiningFee();
    await confirmGateAction({ anyVisible: [{ id: 'SendSuccess' }] });
    await tapAndExpect({ id: 'Close' }, { anyVisible: [{ id: 'TotalBalance-primary' }] });

    const payment = await waitForSparkChainTransaction(
      () => sparkChain<SparkTransaction[]>(`/address/${recipient}/txs/mempool`),
      'the payment to the on-chain address'
    );
    expect(payment.vout).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scriptpubkey_address: recipient, value: amountSats }),
      ])
    );
    await expectSparkWalletBalances(savingsSats - amountSats - payment.fee, sparkSats);
  });
});
