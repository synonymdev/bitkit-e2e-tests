import { runSendValidation } from '../helpers/send-validation';
import {
  enterGateAddress,
  confirmGateAction,
  continueGateRecipient,
} from '../helpers/gate-actions';
import { tapAndExpect } from '../helpers/outcome';
import { encode } from 'bip21';

import initElectrum from '../helpers/electrum';
import {
  completeOnboarding,
  editRecipientAddress,
  elementById,
  elementByIdWithin,
  enterAmount,
  expectSpendingBalance,
  expectTextWithin,
  receiveOnchainFunds,
  swipeFullScreen,
} from '../helpers/actions';
import { lndConfig } from '../helpers/constants';
import { reinstallApp } from '../helpers/setup';
import { setupLND } from '../helpers/lnd';
import { ciIt } from '../helpers/suite';
import { ensureLocalFunds, getBitcoinRpc } from '../helpers/regtest';

describe('@send - Send', () => {
  let electrum: { waitForSync: any; stop: any };

  before(async () => {
    await ensureLocalFunds();
    electrum = await initElectrum();
  });

  beforeEach(async () => {
    await reinstallApp();
    await completeOnboarding();
    await electrum?.waitForSync();
  });

  after(() => {
    electrum?.stop();
  });

  ciIt('@send_1 @ios_gate - Validates payment data in the manual input', async () => {
    await runSendValidation();
  });

  ciIt('@send_2 @ios_gate - Can send Savings to on-chain and unified recipients', async () => {
    // The wallet has no spending balance, so a unified recipient falls back to Savings.
    // Paying Lightning recipients is covered by the Spark spec.
    await receiveOnchainFunds();
    const { lnd } = await setupLND(getBitcoinRpc(), lndConfig);
    await electrum?.waitForSync();
    const { address: onchainAddress } = await lnd.newAddress();
    const totalBalance = await elementByIdWithin('TotalBalance-primary', 'MoneyText');
    await expect(totalBalance).toHaveText('100 000');

    console.info('Sending to onchain address...');
    await enterGateAddress(onchainAddress);
    await elementById('AssetButton-savings').waitForDisplayed();
    await enterAmount(10_000);
    await tapAndExpect({ id: 'ContinueAmount' }, { anyVisible: [{ id: 'GRAB' }] });
    const afterOnchain = await confirmSend(totalBalance, '100 000');

    console.info('Editing the recipient on the review screen...');
    const { paymentRequest: invoice } = await lnd.addInvoice({ value: '200000' });
    const unified = encode(onchainAddress, { lightning: invoice, amount: 0.0002 });
    await enterGateAddress(unified, { acceptCameraPermission: false });
    // Lightning cannot pay it, so the on-chain amount opens the review screen directly.
    const reviewAmount = await elementByIdWithin('ReviewAmount-primary', 'MoneyText');
    await expect(reviewAmount).toHaveText('20 000');
    await editRecipientAddress(onchainAddress);
    await continueGateRecipient({ all: [{ visible: { id: 'AssetButton-savings' } }] });
    await enterAmount(15_000);
    await tapAndExpect({ id: 'ContinueAmount' }, { anyVisible: [{ id: 'GRAB' }] });
    await expect(reviewAmount).toHaveText('15 000');
    await swipeFullScreen('down');

    console.info('Sending to unified invoice w/ amount...');
    await enterGateAddress(unified, { acceptCameraPermission: false });
    await expect(reviewAmount).toHaveText('20 000');
    const afterUnified = await confirmSend(totalBalance, afterOnchain);

    console.info('Sending to unified invoice w/ expired invoice...');
    const expired =
      'bitcoin:bcrt1qaytrqsrgg75rtxrtr7ur6k75la8p3v95mey48z?lightning=LNBCRT1PN33T20DQQNP4QTNTQ4D2DHDYQ420HAUQF5TS7X32TNW9WGYEPQZQ6R9G69QPHW4RXPP5QU7UYXJYJA9PJV7H6JPEYEFFNZ98N686JDEAAK8AUD5AGC5X70HQSP54V5LEFATCQDEU8TLKAF6MDK3ZLU6MWUA52J4JEMD5XA85KGKMTTQ9QYYSGQCQPCXQRRSSRZJQWU6G4HMGH26EXXQYPQD8XHVWLARA66PL53V7S9CV2EE808UGDRN4APYQQQQQQQGRCQQQQLGQQQQQQGQ2QX7F74RT5SQE0KEYCU47LYMSVY2LM4QA4KLR65PPSY55M0H4VR8AN7WVM9EFVSPYJ5R8EFGVXTGVATAGFTC372VRJ3HEPSEELFZ7FQFCQ9XDU9X';
    await enterGateAddress(expired, { acceptCameraPermission: false });
    await elementById('AssetButton-savings').waitForDisplayed();
    await enterAmount(10_000);
    await tapAndExpect({ id: 'ContinueAmount' }, { anyVisible: [{ id: 'GRAB' }] });
    await expect(reviewAmount).toHaveText('10 000');
    await confirmSend(totalBalance, afterUnified);
    await expectSpendingBalance(0);

    // Three sends and the deposit
    await tapAndExpect({ id: 'ActivityShowAll' }, { all: [{ visible: { id: 'Activity-1' } }] });
    for (const row of [1, 2, 3]) await expectTextWithin(`Activity-${row}`, '-');
    await expectTextWithin('Activity-4', '+');
  });
});

/** Confirms the open review and returns the total balance after the send. */
async function confirmSend(
  totalBalance: Awaited<ReturnType<typeof elementByIdWithin>>,
  previousBalance: string
): Promise<string> {
  await confirmGateAction({ anyVisible: [{ id: 'SendSuccess' }] });
  await tapAndExpect({ id: 'Close' }, { anyVisible: [{ id: 'TotalBalance-primary' }] });
  await expect(totalBalance).not.toHaveText(previousBalance);
  return totalBalance.getText();
}
