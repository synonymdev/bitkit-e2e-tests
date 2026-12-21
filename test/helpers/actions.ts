import { Buffer } from 'node:buffer';

import type { ChainablePromiseElement } from 'webdriverio';
import { reinstallApp } from './setup';
import { deposit, getBackend, mineBlocks } from './regtest';
import { doNavigationClose, doTriggerTimedSheet, openSettings } from './navigation';
import { env } from 'node:process';

export { doNavigationClose, doTriggerTimedSheet } from './navigation';

export const sleep = (ms: number) => browser.pause(ms);

/**
 * Retrieves the most reliable accessibility text/value from an element across platforms.
 * Some Appium drivers expose either `contentDescription`, `content-desc`, `label`, or `name`.
 */
export async function getAccessibleText(element: ChainablePromiseElement): Promise<string> {
  const candidates = driver.isAndroid
    ? ['contentDescription', 'content-desc', 'name', 'text']
    : ['value', 'label', 'name', 'text'];

  for (const attribute of candidates) {
    try {
      const value = await element.getAttribute(attribute);
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    } catch {
      console.debug(`Attribute "${attribute}" not found on element.`);
    }
  }

  return '';
}

/**
 * Returns an element selector compatible with both Android and iOS.
 * - Android: uses resource-id
 * - iOS: uses accessibility ID
 */
export function elementById(selector: string): ChainablePromiseElement {
  if (driver.isAndroid) {
    return $(`android=new UiSelector().resourceId("${selector}")`);
  } else {
    return $(`~${selector}`);
  }
}

/**
 * Like elementById, but matches ids that start with `prefix` (suffix is often dynamic).
 * Android: resourceId regex. iOS: predicate on `name` (the accessibility identifier).
 */
export function elementByIdPrefix(prefix: string): ChainablePromiseElement {
  if (driver.isAndroid) {
    return $(`android=new UiSelector().resourceIdMatches(".*${prefix}.*")`);
  }
  return $(`-ios predicate string:name BEGINSWITH '${prefix}'`);
}

// Find a child testID within an ancestor testID (compatible with both Android and iOS.)
export async function elementByIdWithin(
  ancestorId: string,
  childId: string
): Promise<ChainablePromiseElement> {
  if (driver.isIOS) {
    const parent = await elementById(ancestorId); // reuses iOS path
    await parent.waitForExist();
    return parent.$(`~${childId}`);
  } else {
    // Android
    return $(
      `android=new UiSelector()` +
        `.resourceId("${ancestorId}")` +
        `.childSelector(new UiSelector().resourceId("${childId}"))`
    );
  }
}

/**
 * Returns all matching elements for a selector, compatible with both Android and iOS.
 * - Android: uses resource-id
 * - iOS: uses accessibility ID
 */
export function elementsById(selector: string): ChainablePromiseArray {
  if (driver.isAndroid) {
    return $$(`android=new UiSelector().resourceId("${selector}")`);
  } else {
    return $$(`~${selector}`);
  }
}

type RetrieveStrategy = 'exact' | 'contains';
export function elementByText(
  text: string,
  strategy: RetrieveStrategy = 'contains'
): ChainablePromiseElement {
  if (driver.isAndroid) {
    if (strategy === 'exact') {
      return $(`android=new UiSelector().text("${text}")`);
    }
    return $(`android=new UiSelector().textContains("${text}")`);
  } else {
    if (strategy === 'exact') {
      return $(
        `-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeButton" OR type == "XCUIElementTypeOther") AND (label == "${text}" OR value == "${text}")`
      );
    }
    return $(
      `-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeButton" OR type == "XCUIElementTypeOther") AND label CONTAINS "${text}"`
    );
  }
}

export async function elementsByText(text: string, timeout = 8000): Promise<ChainablePromiseArray> {
  const sel = driver.isAndroid
    ? `android=new UiSelector().text("${text}")`
    : `-ios predicate string:type == "XCUIElementTypeStaticText" AND label == "${text}"`;

  await browser.waitUntil(async () => (await (await $$(sel)).length) > 1, {
    timeout,
    interval: 200,
    timeoutMsg: `Expected > 1 "${text}" elements`,
  });

  return $$(sel);
}

/**
 * Verifies that text is visible or hidden on the screen.
 * This is a cross-platform helper that works on both Android and iOS.
 *
 * @param text - The text string to search for
 * @param options - Configuration options
 * @param options.visible - Whether the text should be visible (default: true)
 * @param options.strategy - How to match the text: 'exact' for exact match, 'contains' for partial match (default: 'exact')
 *
 * @example
 * // Check that "Send" button text is visible
 * await expectText('Send');
 *
 * @example
 * // Check that error message is NOT visible
 * await expectText('Error occurred', { visible: false });
 *
 * @example
 * // Check for partial text match
 * await expectText('Transaction', { strategy: 'contains' });
 */
export async function expectText(
  text: string,
  {
    visible = true,
    strategy = 'exact',
    timeout = 30_000,
  }: { visible?: boolean; strategy?: RetrieveStrategy; timeout?: number } = {}
) {
  const el = await elementByText(text, strategy);
  if (!visible) {
    await el.waitForDisplayed({ reverse: true, timeout });
    return;
  }
  await el.waitForDisplayed({ timeout });
}

/**
 * Verifies that text is visible or hidden within a specific container element.
 * This is useful when you need to check for text within a specific UI component
 * to avoid false positives from similar text elsewhere on the screen.
 *
 * @param ancestorId - The resource-id or accessibility ID of the container element
 * @param text - The text to find within the container, or a list of accepted alternatives
 * @param options - Configuration options
 * @param options.visible - Whether the text should be visible (default: true)
 * @param options.timeout - Maximum time to wait for the element in milliseconds (default: 30000)
 *
 * @example
 * // Check that "Confirm" text is visible within a modal
 * await expectTextWithin('ModalContainer', 'Confirm');
 *
 * @example
 * // Check that error message is NOT visible within a form
 * await expectTextWithin('FormContainer', 'Invalid input', { visible: false });
 *
 * @example
 * // Use custom timeout for slow-loading content
 * await expectTextWithin('LoadingContainer', 'Processing...', { timeout: 60000 });
 */
export async function expectTextWithin(
  ancestorId: string,
  text: string | readonly [string, ...string[]],
  {
    visible = true,
    timeout = 30_000,
    strategy = 'contains',
  }: {
    visible?: boolean;
    timeout?: number;
    strategy?: RetrieveStrategy;
  } = {}
) {
  const alternatives = typeof text === 'string' ? [text] : text;
  const matchesParent = async (parent: ChainablePromiseElement) => {
    if (!driver.isIOS) return false;
    const label = await parent.getAttribute('label');
    const value = await parent.getAttribute('value');
    return [label, value].some(
      (value) =>
        typeof value === 'string' &&
        alternatives.some((candidate) =>
          strategy === 'exact' ? value === candidate : value.includes(candidate)
        )
    );
  };

  const attributes = driver.isAndroid ? ['@text'] : ['@label', '@value'];
  const predicate = alternatives
    .flatMap((candidate) =>
      attributes.map((attr) =>
        strategy === 'exact' ? `${attr}='${candidate}'` : `contains(${attr},'${candidate}')`
      )
    )
    .join(' or ');
  const needle = driver.isAndroid
    ? `.//*[${predicate}]`
    : `.//*[self::XCUIElementTypeStaticText or self::XCUIElementTypeTextView or self::XCUIElementTypeTextField or self::XCUIElementTypeButton][${predicate}]`;

  const parent = elementById(ancestorId);
  await parent.waitForDisplayed({ timeout });

  if (visible) {
    await browser.waitUntil(
      async () => {
        // A list-position identifier can move to another element while its contents load.
        const currentParent = elementById(ancestorId);
        if (!(await currentParent.isDisplayed())) return false;
        return (
          (await matchesParent(currentParent)) || (await currentParent.$(needle).isDisplayed())
        );
      },
      { timeout, timeoutMsg: `Expected "${alternatives.join('" or "')}" within "${ancestorId}"` }
    );
    return;
  }

  if (await matchesParent(parent)) {
    await parent.waitForDisplayed({ reverse: true, timeout });
  } else {
    await parent.$(needle).waitForDisplayed({ reverse: true, timeout });
  }
}

export async function expectNoTextWithin(
  ancestorId: string,
  text: string,
  { timeout = 30_000 }: { timeout?: number } = {}
) {
  await expectTextWithin(ancestorId, text, { visible: false, strategy: 'exact', timeout });
}

type Index = number | 'first' | 'last';
/**
 * Get text from a descendant text element under a container.
 * @param containerId Resource-id / accessibility ID of the container
 * @param index Which match to pick: 0-based index, 'first', or 'last' (default)
 */
export async function getTextUnder(containerId: string, index: Index = 'last'): Promise<string> {
  const container = await elementById(containerId);
  await container.waitForDisplayed();

  let textEls: ChainablePromiseArray;

  if (driver.isAndroid) {
    // All android.widget.TextView descendants under the container containing a text attribute
    textEls = await container.$$('.//android.widget.TextView[@text]');
  } else {
    // All XCUIElementTypeStaticText descendants under the container
    textEls = await container.$$('.//XCUIElementTypeStaticText');
  }

  if (!textEls.length) {
    throw new Error(`No text elements found under container "${containerId}"`);
  }

  let idx: number;
  if (index === 'first') {
    idx = 0;
  } else if (index === 'last') {
    idx = (await textEls.length) - 1;
  } else {
    idx = Math.max(0, Math.min(index, (await textEls.length) - 1));
  }

  const el = textEls[idx];
  return el.getText();
}

export async function getAmountUnder(containerId: string, index: Index = 'last'): Promise<number> {
  const text = await getTextUnder(containerId, index);
  const digits = text.replace(/[^\d]/g, '');
  if (!digits) {
    throw new Error(`No numeric value found under container "${containerId}"`);
  }
  return Number(digits);
}

export async function getSavingsBalance(): Promise<number> {
  return await getAmountUnder('ActivitySavings');
}

export async function getSpendingBalance(): Promise<number> {
  return await getAmountUnder('ActivitySpending');
}

export async function getTotalBalance(): Promise<number> {
  const totalText = await (await elementByIdWithin('TotalBalance-primary', 'MoneyText')).getText();
  const digits = totalText.replace(/[^\d]/g, '');
  if (!digits) {
    throw new Error('No numeric value found in TotalBalance-primary/MoneyText');
  }
  return Number(digits);
}

export type BalanceCondition = 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';

function checkBalanceCondition(
  value: number,
  expected: number,
  condition: BalanceCondition
): boolean {
  switch (condition) {
    case 'eq':
      return value === expected;
    case 'gt':
      return value > expected;
    case 'gte':
      return value >= expected;
    case 'lt':
      return value < expected;
    case 'lte':
      return value <= expected;
    case 'neq':
      return value !== expected;
  }
}

export async function expectBalanceWithWait(
  getter: () => Promise<number>,
  name: string,
  expected: number,
  {
    condition = 'eq',
    timeout = 90_000,
    interval = 2_000,
  }: {
    condition?: BalanceCondition;
    timeout?: number;
    interval?: number;
  } = {}
): Promise<number> {
  let lastValue = -1;
  await waitForWalletHomeCondition(
    async () => {
      const value = await getter();
      lastValue = value;
      return checkBalanceCondition(value, expected, condition);
    },
    {
      timeout,
      interval,
      timeoutMsg: `Timed out after ${timeout}ms waiting for ${name} balance ${condition} ${expected}, last value: ${lastValue}`,
    }
  );
  return lastValue;
}

export async function expectSavingsBalance(
  expected: number,
  options: { condition?: BalanceCondition; timeout?: number; interval?: number } = {}
): Promise<number> {
  return expectBalanceWithWait(getSavingsBalance, 'savings', expected, options);
}

export async function expectSpendingBalance(
  expected: number,
  options: { condition?: BalanceCondition; timeout?: number; interval?: number } = {}
): Promise<number> {
  return expectBalanceWithWait(getSpendingBalance, 'spending', expected, options);
}

export async function expectTotalBalance(
  expected: number,
  options: { condition?: BalanceCondition; timeout?: number; interval?: number } = {}
): Promise<number> {
  return expectBalanceWithWait(getTotalBalance, 'total', expected, options);
}

export async function tap(testId: string, { timeout = 30_000 }: { timeout?: number } = {}) {
  if (testId === 'HeaderMenu') {
    await withMoveToSparkIntroRecovery(() =>
      waitForWalletHomeCondition(() => elementById(testId).isDisplayed(), { timeout })
    );
  }
  const el = await elementById(testId);
  await withMoveToSparkIntroRecovery(() => el.waitForDisplayed({ timeout }));
  await sleep(200); // Allow time for the element to settle
  await el.click();
  await sleep(100);
}

/**
 * Taps the first element whose accessibility id starts with `prefix`.
 */
export async function tapFirstByAccessibilityIdPrefix(
  prefix: string,
  { timeout = 30_000 }: { timeout?: number } = {}
) {
  const el = elementByIdPrefix(prefix);
  await el.waitForExist({ timeout });
  await sleep(200);
  await el.click();
  await sleep(100);
}

export async function selectSendFundingSource(label: string) {
  await tap('AssetButton-switch');
  const menu = elementById('SendFundingSources');
  await menu.waitForDisplayed();
  const option = elementByText(label.toUpperCase(), 'exact');
  await option.waitForDisplayed();
  await option.click();
  await menu.waitForDisplayed({ reverse: true });
  await expectTextWithin('AssetButton-switch', label.toUpperCase());
}

export async function multiTap(testId: string, count: number) {
  await elementById(testId).waitForDisplayed();
  await sleep(300); // Allow time for the element to settle
  for (let i = 1; i <= count; i++) {
    await tap(testId);
    await sleep(300);
  }
}

/**
 * Android emulators under memory pressure can trigger a system "<app> isn't responding"
 * (ANR) dialog — often for the launcher — that steals window focus and hides the app
 * under test from UiAutomator. Dismiss it via "Wait" (falling back to "Close app").
 * No-op on iOS and when no dialog is present.
 */
export async function dismissAndroidAnrDialog(): Promise<boolean> {
  if (!driver.isAndroid) {
    return false;
  }

  for (const resourceId of ['android:id/aerr_wait', 'android:id/aerr_close']) {
    try {
      const button = $(`android=new UiSelector().resourceId("${resourceId}")`);
      if (await button.isExisting()) {
        console.info(`→ Dismissing Android ANR dialog via ${resourceId}...`);
        await button.click();
        await sleep(1000);
        return true;
      }
    } catch {
      // Dialog not present or not queryable; try the next button.
    }
  }

  return false;
}

/**
 * Waits for an element by id, recovering once from a system ANR dialog that may be
 * stealing focus (common on loaded CI emulators during onboarding).
 */
export async function waitForDisplayedWithAnrRecovery(
  testId: string,
  { timeout = 60_000 }: { timeout?: number } = {}
): Promise<void> {
  try {
    await elementById(testId).waitForDisplayed({ timeout });
  } catch (error) {
    const dismissed = await dismissAndroidAnrDialog();
    if (!dismissed) {
      throw error;
    }
    await elementById(testId).waitForDisplayed({ timeout });
  }
}

/**
 * Reads the device clipboard as UTF-8 text (Appium returns base64-encoded content).
 */
export async function getClipboardPlaintext(): Promise<string> {
  const b64 = await driver.getClipboard('plaintext');
  if (!b64 || b64.length === 0) {
    return '';
  }
  return Buffer.from(b64, 'base64').toString('utf8');
}

/**
 * Paste text into an iOS field via the simulator pasteboard + Paste menu.
 *
 * CI intermittently fails `mobile: setPasteboard` with:
 *   Process ended with exitcode 60 (cmd: 'xcrun simctl pbcopy <udid>')
 * Retries that call, then uses the typing fallback if the Paste menu never appears.
 */
export async function pasteIOSText(
  testId: string,
  text: string,
  typeFallback = () => typeText(testId, text)
) {
  if (!driver.isIOS) {
    throw new Error('pasteIOSText can only be used on iOS devices');
  }

  const maxPasteboardAttempts = 4;
  let lastPasteboardError: unknown;
  for (let attempt = 1; attempt <= maxPasteboardAttempts; attempt++) {
    try {
      await driver.execute('mobile: setPasteboard', {
        content: text,
        encoding: 'utf8',
      });
      lastPasteboardError = undefined;
      break;
    } catch (err) {
      lastPasteboardError = err;
      const message = err instanceof Error ? err.message : String(err);
      const isPbcopyFlake =
        message.includes('exitcode 60') ||
        message.includes('pbcopy') ||
        message.includes('setPasteboard');
      // The driver can include the pasted text in the error, including recovery words.
      console.warn(
        `→ pasteIOSText setPasteboard attempt ${attempt}/${maxPasteboardAttempts} failed`
      );
      if (!isPbcopyFlake || attempt === maxPasteboardAttempts) {
        break;
      }
      await sleep(500 * attempt);
    }
  }

  if (lastPasteboardError) {
    console.warn('→ pasteIOSText: pasteboard unavailable, typing instead');
    await typeFallback();
    return;
  }

  try {
    await pasteFromIOSClipboard(testId, typeFallback);
  } finally {
    // Both wallet restore paths use this helper. Leave no recovery phrase
    // behind, even if the input disappears or the Paste action times out.
    await driver.execute('mobile: setPasteboard', { content: '', encoding: 'utf8' });
  }
}

async function pasteFromIOSClipboard(testId: string, typeFallback: () => Promise<void>) {
  const el = await elementById(testId);
  await el.waitForDisplayed();
  await sleep(500); // Allow time for the element to settle
  await el.click(); // focus the field
  await sleep(200);
  await el.click(); // trigger the paste menu

  try {
    const pasteButton = await elementByText('Paste', 'exact');
    await pasteButton.waitForDisplayed({ timeout: 5_000 });
    await pasteButton.click();
    await sleep(200); // Allow time for the paste action to propagate
  } catch {
    console.warn('→ pasteIOSText: Paste menu unavailable, typing instead');
    await typeFallback();
  }
}

export async function typeText(testId: string, text: string) {
  const el = await elementById(testId);
  await el.waitForDisplayed();
  await sleep(1000); // Allow time for the element to settle
  await el.clearValue();
  await sleep(1000); // Allow time for the clear action to propagate
  await el.setValue(text);
}

/** Replace a populated native field without Android's clear/type race. */
export async function replaceText(testId: string, text: string) {
  const el = await elementById(testId);
  await el.waitForDisplayed();
  if (driver.isAndroid) {
    await driver.execute('mobile: replaceElementValue', { elementId: el.elementId, text });
  } else {
    await typeText(testId, text);
  }
}

export async function addSendTag(tag: string) {
  await tap('SendConfirmToggleDetails');
  await tap('TagsAddSend');
  await typeText('TagInputSend', tag);
  await tap('SendTagsSubmit');
}

export async function enterAmount(amountSats: number) {
  await sleep(700);
  for (const digit of `${amountSats}`.split('')) {
    await tap(`N${digit}`);
    await sleep(150);
  }
}

type Direction = 'left' | 'right' | 'up' | 'down';

export async function swipeFullScreen(
  direction: Direction,
  {
    downStartYPercent = 0.2,
    downEndYPercent = 0.8,
    upStartYPercent = 0.8,
    upEndYPercent = 0.2,
    durationMs = 200,
    pauseMs = 50,
    settleMs = 500,
  }: {
    downStartYPercent?: number;
    downEndYPercent?: number;
    upStartYPercent?: number;
    upEndYPercent?: number;
    durationMs?: number;
    pauseMs?: number;
    settleMs?: number;
  } = {}
) {
  const { width, height } = await driver.getWindowSize();

  let startX = width / 2;
  let startY = height / 2;
  let endX = startX;
  let endY = startY;

  switch (direction) {
    case 'left':
      startX = width * 0.8;
      endX = width * 0.2;
      break;
    case 'right':
      startX = width * 0.2;
      endX = width * 0.8;
      break;
    case 'up':
      startY = height * upStartYPercent;
      endY = height * upEndYPercent;
      break;
    case 'down':
      startY = height * downStartYPercent;
      endY = height * downEndYPercent;
      break;
  }

  await driver.performActions([
    {
      type: 'pointer',
      id: 'finger1',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: startX, y: startY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: pauseMs },
        { type: 'pointerMove', duration: durationMs, x: endX, y: endY },
        { type: 'pointerUp', button: 0 },
      ],
    },
  ]);
  await driver.releaseActions();
  if (settleMs > 0) await sleep(settleMs);
}

async function elementRect(el: ChainablePromiseElement) {
  const e = await el;
  const [loc, size] = await Promise.all([e.getLocation(), e.getSize()]);
  return {
    x: Math.round(loc.x),
    y: Math.round(loc.y),
    elWidth: Math.round(size.width),
    elHight: Math.round(size.height),
  };
}

export async function dragOnElement(
  testId: string,
  direction: Direction = 'right',
  percent = 0.9, // how far to drag across the screen
  startXNorm = 0.5, // horizontal center
  startYNorm = 0.5, // vertical center
  durationMs = 500, // drag duration
  holdMs = 120 // slight hold before moving
) {
  const el = elementById(testId);
  await el.waitForDisplayed();
  await sleep(500); // Allow time for the element to settle

  const { x, y, elWidth, elHight } = await elementRect(el);
  console.debug(`Drag on element "${testId}"`);
  // console.debug({ x, y, elWidth, elHight });
  const startX = Math.round(x + elWidth * startXNorm);
  const startY = Math.round(y + elHight * startYNorm);
  // console.debug(` startX: ${startX}, startY: ${startY}`);

  const { width, height } = await driver.getWindowSize();
  const dx = Math.round(width * percent);
  const dy = Math.round(height * percent);

  let endX = startX;
  let endY = startY;

  switch (direction) {
    case 'right':
      endX = startX + dx;
      break;
    case 'left':
      endX = startX - dx;
      break;
    case 'down':
      endY = startY + dy;
      break;
    case 'up':
      endY = startY - dy;
      break;
  }

  // Appium may drop gestures whose endpoint is outside the viewport.
  endX = Math.max(1, Math.min(width - 1, endX));
  endY = Math.max(1, Math.min(height - 1, endY));

  await driver.performActions([
    {
      type: 'pointer',
      id: 'finger',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: startX, y: startY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: holdMs },
        { type: 'pointerMove', duration: durationMs, x: endX, y: endY },
        { type: 'pointerUp', button: 0 },
      ],
    },
  ]);
  await driver.releaseActions();
}

export async function confirmInputOnKeyboard() {
  if (driver.isAndroid) {
    try {
      await driver.hideKeyboard();
    } catch {
      return;
    }
  } else {
    for (const el of ['return', 'done', 'go']) {
      try {
        const elem = await elementByText(el);
        await elem.waitForDisplayed({ timeout: 2000 });
        await elem.click();
        return;
      } catch {
        // Swallow the error; keyboard might already be closed
        console.warn(`Not closing keyboard on element: ${el}`);
      }
    }
  }
}

export async function handleAndroidAlert(
  button: string = 'permission_allow_button'
): Promise<void> {
  if (driver.isAndroid) {
    // Android: system permission dialog is handled via UiSelector.
    // Probe briefly: after a reinstall the permissions are pre-granted, so the dialog never shows.
    try {
      const allowButton = await elementById(`com.android.permissioncontroller:id/${button}`);
      await allowButton.waitForDisplayed({ timeout: 5_000 });
      await sleep(200);
      await allowButton.click();
      await sleep(100);
    } catch {
      console.info(`ℹ No Android permission dialog (${button}); permission already granted`);
    }
  }
}

export async function getSeed({
  readBeforeReveal = false,
}: { readBeforeReveal?: boolean } = {}): Promise<string> {
  await openSettings('security');
  await tap('BackupWallet');

  // Android 2.5.0 attaches the mnemonic to the reveal overlay, which disappears on reveal.
  let seed = '';
  if (readBeforeReveal) {
    const seedElement = elementById('SeedContainer');
    await seedElement.waitForDisplayed();
    seed = await getAccessibleText(seedElement);
    if (![12, 24].includes(seed.trim().split(/\s+/).length)) {
      throw new Error('Expected a 12/24-word mnemonic on the legacy reveal overlay');
    }
  }

  await sleep(1000);
  await tap('TapToReveal');
  await sleep(1000);

  if (!readBeforeReveal) {
    const seedElement = await elementById('SeedContainer');
    seed = await getAccessibleText(seedElement);
  }
  if (!seed) throw new Error('Could not read seed from "SeedContainer"');

  // close the modal
  await swipeFullScreen('down');

  await doNavigationClose();
  return seed;
}

export async function waitForSetupWalletScreenFinish(timeout: number = 150_000) {
  // Wait until text "SETTING UP YOUR WALLET" is no longer displayed
  const settingUpWallet = await elementByText('SETTING UP\nYOUR WALLET');
  await settingUpWallet.waitForDisplayed({ reverse: true, timeout, interval: 100 });
}

export async function completeOnboarding({ enableUsdt = false }: { enableUsdt?: boolean } = {}) {
  // TOS and PP
  await elementById('Continue').waitForDisplayed();
  await sleep(1000); // Wait for the app to settle
  await tap('Continue');
  await tap('SkipIntro');
  await sleep(500); // Wait for the app to settle
  await tap('NewWallet');
  await waitForSetupWalletScreenFinish();

  if (env.BACKEND === 'mainnet') {
    await handleAndroidAlert();
  }

  await waitForWalletHome({ enableUsdt });
}

export async function waitForWalletHome({
  enableUsdt = false,
  timeout = 60_000,
}: { enableUsdt?: boolean; timeout?: number } = {}) {
  // A timed introduction can hide the wallet from the accessibility tree.
  await browser.waitUntil(
    async () =>
      (await elementById('UsdtIntroDecline').isDisplayed()) ||
      (await elementById('TotalBalance-primary').isDisplayed()),
    { timeout, interval: 250, timeoutMsg: 'Wallet home or USDT introduction did not appear' }
  );
  const introHandled = await handleUsdtIntro({ enable: enableUsdt });
  await waitForWalletHomeCondition(() => elementById('TotalBalance-primary').isDisplayed(), {
    enableUsdt,
    introHandled,
    timeout,
  });
}

/** Waits for a Home outcome while resolving optional introductions outside polling. */
export async function waitForWalletHomeCondition(
  condition: () => Promise<boolean>,
  {
    timeout = 30_000,
    interval = 250,
    timeoutMsg = 'Wallet home condition did not become true',
    enableUsdt = false,
    introHandled = false,
    deferBackup = false,
  }: {
    timeout?: number;
    interval?: number;
    timeoutMsg?: string;
    enableUsdt?: boolean;
    introHandled?: boolean;
    deferBackup?: boolean;
  } = {}
): Promise<void> {
  const deadline = Date.now() + timeout;
  const remaining = (limit = Infinity) => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error(timeoutMsg);
    return Math.min(limit, ms);
  };
  const backupLaterId = 'BackupIntroViewCancel';
  let backupHandled = false;
  let readySince: number | undefined;
  while (true) {
    let introVisible = false;
    let backupVisible = false;
    await browser.waitUntil(
      async () => {
        introVisible = await elementById('UsdtIntroDecline').isDisplayed();
        backupVisible =
          deferBackup && !introVisible && (await elementById(backupLaterId).isDisplayed());
        if (introVisible || backupVisible) return true;
        if (!(await condition())) {
          readySince = undefined;
          return false;
        }
        if (!deferBackup) return true;
        // Both apps check for the reminder two seconds after entering Home.
        // Keep polling through that window and allow the sheet to start rendering.
        readySince ??= Date.now();
        if (Date.now() - readySince < 2_500) return false;
        // Reading the Home outcome takes several Appium commands.
        backupVisible = await elementById(backupLaterId).isDisplayed();
        return true;
      },
      { timeout: remaining(), interval, timeoutMsg }
    );
    if (backupVisible) {
      if (backupHandled) throw new Error('Wallet Backup reappeared after tapping Later');
      backupHandled = true;
      readySince = undefined;
      console.info('→ Wallet Backup visible, tapping Later...');
      await tapIntroButton(backupLaterId, remaining, 'Wallet Backup Later');
      continue;
    }
    if (!introVisible) return;
    if (introHandled) throw new Error('USDT introduction reappeared after its decision');
    introHandled = true;
    readySince = undefined;
    // Rejected waitUntil predicates are retried. Keep the choice outside that predicate.
    if (!(await handleUsdtIntro({ enable: enableUsdt, timeout: remaining() }))) {
      throw new Error('USDT introduction disappeared before its decision');
    }
  }
}

/** Ordinary BTC setup declines the optional intro; USDT journeys explicitly opt in. */
export async function handleUsdtIntro({
  enable = false,
  timeout,
}: { enable?: boolean; timeout?: number } = {}): Promise<boolean> {
  const deadline = timeout === undefined ? Infinity : Date.now() + timeout;
  const remaining = (limit: number) => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error('USDT introduction decision timed out');
    return Math.min(limit, ms);
  };
  const buttonId = enable ? 'UsdtIntroEnable' : 'UsdtIntroDecline';
  const visible = await browser
    .waitUntil(() => elementById(buttonId).isDisplayed(), {
      timeout: remaining(enable ? 15_000 : 5_000),
      interval: 200,
      timeoutMsg: `USDT introduction ${buttonId} did not appear`,
    })
    .then(() => true)
    .catch((error) => {
      if (enable) throw error;
      return false;
    });
  if (!visible) return false;
  await tapIntroButton(buttonId, remaining, `USDT introduction ${buttonId}`);
  return true;
}

async function tapIntroButton(
  buttonId: string,
  remaining: (limit: number) => number,
  description: string
): Promise<void> {
  if (driver.isAndroid) {
    let previousBounds = '';
    await browser.waitUntil(
      async () => {
        const current = elementById(buttonId);
        if (!(await current.isDisplayed()) || !(await current.isEnabled())) {
          previousBounds = '';
          return false;
        }
        const bounds = JSON.stringify([await current.getLocation(), await current.getSize()]);
        const stable = bounds === previousBounds;
        previousBounds = bounds;
        return stable;
      },
      {
        timeout: remaining(30_000),
        interval: 200,
        timeoutMsg: `${description} did not settle`,
      }
    );
  }
  remaining(30_000);
  await elementById(buttonId).click();
  await browser.waitUntil(
    async () => {
      const current = elementById(buttonId);
      return !(await current.isExisting()) || !(await current.isDisplayed());
    },
    {
      timeout: remaining(30_000),
      interval: 200,
      timeoutMsg: `${description} still visible after tap`,
    }
  );
}

export async function restoreWallet(
  seed: string,
  {
    passphrase,
    expectQuickPayTimedSheet = false,
    expectBackupSheet = false,
    expectBackGroundPaymentsSheet = false,
    reinstall = true,
  }: {
    passphrase?: string;
    expectQuickPayTimedSheet?: boolean;
    expectBackupSheet?: boolean;
    expectBackGroundPaymentsSheet?: boolean;
    reinstall?: boolean;
  } = {}
) {
  console.info('→ Restoring wallet from recovery phrase');
  // Let cloud state flush - carried over from Detox
  await sleep(5000);

  // Reinstall app to wipe all data
  if (reinstall) {
    console.info('Reinstalling app to reset state...');
    await reinstallApp();
  }

  // Terms of service
  await dismissAndroidAnrDialog();
  await waitForDisplayedWithAnrRecovery('Continue', { timeout: 60_000 });
  await sleep(1000); // Wait for the app to settle
  await tap('Continue');
  await sleep(500);
  // Skip intro
  await tap('SkipIntro');
  await sleep(500);
  await tap('RestoreWallet');
  await tap('MultipleDevices-button');

  // Seed
  if (driver.isIOS) {
    await pasteIOSText('Word-0', seed, async () => {
      // Typing the entire phrase into Word-0 fills the fields and dismisses the keyboard as
      // soon as the first character of the final word arrives.
      const words = seed.trim().split(/\s+/);
      for (const [index, word] of words.entries()) {
        const field = await elementById(`Word-${index}`);
        await field.waitForDisplayed();
        await field.setValue(word);
      }
      await confirmInputOnKeyboard();
    });
  } else {
    await typeText('Word-0', seed);
  }
  await sleep(1500); // wait for the app to settle

  if (driver.isAndroid) {
    try {
      await driver.hideKeyboard();
    } catch {
      // keyboard may already be hidden
    }
    await sleep(500);
  }

  // Passphrase
  if (passphrase) {
    await tap('AdvancedButton');
    await typeText('PassphraseInput', passphrase);
    await confirmInputOnKeyboard();
  }

  // Restore wallet
  const restoreBtn = await elementById('RestoreButton');
  await restoreBtn.waitForDisplayed({ timeout: 60_000 });
  if (driver.isIOS) await restoreBtn.waitForEnabled({ timeout: 60_000 });
  await sleep(150);
  await restoreBtn.click();
  await waitForSetupWalletScreenFinish();

  // Wait for Get Started
  const getStarted = await elementById('GetStartedButton');
  await getStarted.waitForDisplayed({ timeout: 180000 });
  await tap('GetStartedButton');
  await sleep(1000);

  const declinedUsdt = await handleUsdtIntro();
  if (
    declinedUsdt &&
    (expectBackupSheet || expectQuickPayTimedSheet || expectBackGroundPaymentsSheet)
  ) {
    await doTriggerTimedSheet();
  }

  if (expectBackupSheet) {
    await dismissBackupTimedSheet();
  }

  if (expectQuickPayTimedSheet) {
    await dismissQuickPayIntro();
  }

  if (expectBackGroundPaymentsSheet) {
    try {
      await dismissBackgroundPaymentsTimedSheet();
    } catch {
      console.info('→ Could not dismiss background payments timed sheet, trying again...');
      try {
        await dismissBackgroundPaymentsTimedSheet({ triggerTimedSheet: true });
      } catch {
        console.info('→ No background payments timed sheet to dismiss, continuing...');
      }
    }
  }

  // A restored wallet whose channels hold a balance gets the Move to Spark sheet once Spark connects, over home.
  const homeOrSpark = async () =>
    (await isTestIdDisplayed('TotalBalance-primary')) || (await isMoveToSparkShown());
  const homeWait = { timeout: 90_000, timeoutMsg: 'Wallet home did not show after restore' };
  if (driver.isAndroid && expectBackGroundPaymentsSheet) {
    // RN restore can queue USDT after the initial check, behind Background Payments.
    await waitForWalletHomeCondition(homeOrSpark, { ...homeWait, introHandled: declinedUsdt });
  } else {
    await browser.waitUntil(homeOrSpark, homeWait);
  }
  await dismissMoveToSparkIntroIfShown();
  await elementById('TotalBalance-primary').waitForDisplayed({ timeout: 30_000 });
}

type addressType = 'bitcoin' | 'lightning';
export type addressTypePreference = 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr';

export async function waitForAnyText(texts: string[], timeout: number) {
  await browser.waitUntil(
    async () => {
      for (const text of texts) {
        if (
          await elementByText(text, 'contains')
            .isDisplayed()
            .catch(() => false)
        ) {
          return true;
        }
      }
      return false;
    },
    {
      timeout,
      interval: 250,
      timeoutMsg: `Timed out waiting for one of texts: ${texts.join(', ')}`,
    }
  );
}

export async function waitForTextToDisappear(texts: string[], timeout: number) {
  await browser.waitUntil(
    async () => {
      for (const text of texts) {
        if (
          await elementByText(text, 'contains')
            .isDisplayed()
            .catch(() => false)
        ) {
          return false;
        }
      }
      return true;
    },
    {
      timeout,
      interval: 250,
      timeoutMsg: `Timed out waiting for texts to disappear: ${texts.join(', ')}`,
    }
  );
}

/**
 * Waits for address type switch feedback toast(s) with retry-tolerant behavior.
 *
 * The app may show one or both of:
 * - AddressTypeApplyingToast (brief, during save)
 * - AddressTypeSettingsUpdatedToast (success confirmation)
 *
 * Under CI load (especially iOS) these toasts can appear and auto-dismiss before
 * we start waiting, causing flaky 30s timeouts. This function:
 * 1. Uses shorter timeouts with best-effort polling
 * 2. Retries the preference tap once if neither toast is observed
 * 3. Falls back to verifying the settings view dismisses (UI settled)
 *
 * The definitive verification happens via getReceiveAddress + assertAddressMatchesType.
 *
 * @param retryTap - Optional callback to retry the address type tap if feedback missed
 * @returns true if toast was observed, false if best-effort fallback was used
 */
async function assertAddressTypeSwitchFeedback(retryTap?: () => Promise<void>): Promise<boolean> {
  // First try: wait for Updated toast (the primary success signal)
  let toastSeen = await waitForToastBestEffort('AddressTypeSettingsUpdatedToast', {
    timeout: 12_000,
    pollingInterval: 150,
  });

  if (toastSeen) {
    console.debug('→ AddressTypeSettingsUpdatedToast observed');
    return true;
  }

  // Toast missed on first attempt—could be a race or slow tap registration
  console.info('→ Address type toast not observed; checking for Applying toast...');

  // Brief check if Applying toast is still visible (change in progress)
  const applyingVisible = await waitForToastBestEffort('AddressTypeApplyingToast', {
    timeout: 3_000,
    pollingInterval: 150,
  });

  if (applyingVisible) {
    console.debug('→ AddressTypeApplyingToast observed; waiting for Updated toast...');
    toastSeen = await waitForToastBestEffort('AddressTypeSettingsUpdatedToast', {
      timeout: 15_000,
      pollingInterval: 150,
    });
    if (toastSeen) {
      return true;
    }
  }

  // Still no toast—try retrying the tap if callback provided
  if (retryTap && !toastSeen) {
    console.info('→ Retrying address type tap due to missed feedback...');
    await retryTap();

    toastSeen = await waitForToastBestEffort('AddressTypeSettingsUpdatedToast', {
      timeout: 12_000,
      pollingInterval: 150,
    });

    if (toastSeen) {
      console.debug('→ AddressTypeSettingsUpdatedToast observed on retry');
      return true;
    }
  }

  // Fallback: allow a brief settle time for UI to stabilize after any silent success
  console.warn(
    '→ Address type switch toast not observed (may have auto-dismissed); ' +
      'proceeding with UI verification via address format check'
  );
  await sleep(1500);
  return false;
}

export async function switchPrimaryAddressType(nextType: addressTypePreference) {
  await openSettings('advanced');
  await tap('AddressTypePreference');
  await tap(nextType);

  // Provide retry callback that re-taps the address type if toast feedback is missed
  await assertAddressTypeSwitchFeedback(async () => {
    // Re-tap in case the first tap didn't register fully
    await tap(nextType);
  });

  await doNavigationClose().catch(async () => {
    await driver.back();
    await sleep(500);
    await doNavigationClose();
  });
  await elementById('Receive').waitForDisplayed({ timeout: 60_000 });
}

export function assertAddressMatchesType(address: string, selectedType: addressTypePreference) {
  const lower = address.toLowerCase();
  const matches = (() => {
    switch (selectedType) {
      case 'p2pkh':
        return lower.startsWith('m') || lower.startsWith('n');
      case 'p2sh-p2wpkh':
        return lower.startsWith('2');
      case 'p2wpkh':
        return lower.startsWith('bcrt1q');
      case 'p2tr':
        return lower.startsWith('bcrt1p');
      default:
        return false;
    }
  })();

  if (!matches) {
    throw new Error(`Address ${address} does not match selected address type ${selectedType}`);
  }
}

export async function switchAndFundEachAddressType({
  addressTypes = ['p2pkh', 'p2sh-p2wpkh', 'p2wpkh', 'p2tr'],
  satsPerAddressType = 100_000,
  waitForSync,
  dismissBackupAfterFirstFunding = true,
}: {
  addressTypes?: addressTypePreference[];
  satsPerAddressType?: number;
  waitForSync?: () => Promise<void>;
  dismissBackupAfterFirstFunding?: boolean;
} = {}): Promise<{
  fundedAddresses: { type: addressTypePreference; address: string }[];
  totalFundedSats: number;
}> {
  const fundedAddresses: { type: addressTypePreference; address: string }[] = [];

  for (let i = 0; i < addressTypes.length; i++) {
    const addressType = addressTypes[i];
    await switchPrimaryAddressType(addressType);
    const address = await getReceiveAddress();
    assertAddressMatchesType(address, addressType);
    await swipeFullScreen('down');

    await deposit(address, satsPerAddressType);
    const didAcknowledgeReceivedPayment = await acknowledgeReceivedPaymentIfPresent();
    await mineBlocks(1);
    if (waitForSync) {
      await waitForSync();
    }
    if (!didAcknowledgeReceivedPayment) {
      await acknowledgeReceivedPaymentIfPresent();
    }
    await expectTotalBalance(satsPerAddressType * (i + 1));

    fundedAddresses.push({ type: addressType, address });

    if (dismissBackupAfterFirstFunding && i === 0) {
      try {
        await dismissBackupTimedSheet({ triggerTimedSheet: true });
      } catch {
        // backup sheet may already be dismissed depending on timing/platform
      }
    }
  }

  return {
    fundedAddresses,
    totalFundedSats: addressTypes.length * satsPerAddressType,
  };
}

export async function transferSavingsToSpending({
  amountSats,
  waitForSync,
  triggerBackgroundPaymentsIntro = false,
}: {
  amountSats?: number;
  waitForSync?: () => Promise<void>;
  triggerBackgroundPaymentsIntro?: boolean;
} = {}) {
  try {
    await elementById('ActivitySavings').waitForDisplayed({ timeout: 5_000 });
  } catch {
    await swipeFullScreen('down');
    await elementById('ActivitySavings').waitForDisplayed({ timeout: 10_000 });
  }

  await tap('ActivitySavings');
  await elementById('TransferToSpending').waitForDisplayed();
  await tap('TransferToSpending');
  await sleep(800);

  const hasSpendingIntro = await elementById('SpendingIntro-button')
    .isDisplayed()
    .catch(() => false);
  if (hasSpendingIntro) {
    await tap('SpendingIntro-button');
    await sleep(800);
  }

  await elementById('SpendingAmountContinue').waitForEnabled();
  await sleep(1000);
  if (typeof amountSats === 'number') {
    for (const digit of String(amountSats)) {
      await tap(`N${digit}`);
    }
  } else {
    await tap('SpendingAmountMax');
  }

  await elementById('SpendingAmountContinue').waitForEnabled();
  await tap('SpendingAmountContinue');
  await sleep(1000);
  const confirmHandle = elementById('GRAB');
  await confirmHandle.waitForDisplayed();
  const startPosition = await confirmHandle.getLocation();
  for (let attempt = 1; attempt <= 3; attempt++) {
    await dragOnElement('GRAB', 'right', 0.95);
    if (!(await confirmHandle.isDisplayed())) break;
    const position = await confirmHandle.getLocation();
    // A moved handle can mean the payment is processing: never submit it again.
    if (position.x > startPosition.x + 5) break;
    if (attempt < 3) {
      console.info(`→ Transfer gesture did not move the handle; retrying (${attempt}/3)`);
      await sleep(500);
    }
  }
  await confirmHandle.waitForDisplayed({
    reverse: true,
    timeout: 60_000,
    timeoutMsg: 'Transfer confirmation did not finish; no blocks mined',
  });

  await mineBlocks(1);
  if (waitForSync) {
    await waitForSync();
  }
  for (let i = 0; i < 10; i++) {
    try {
      await elementById('TransferSuccess').waitForDisplayed();
      break;
    } catch {
      console.info('→ TransferSuccess not found, waiting...');
      await mineBlocks(1);
    }
  }
  await elementById('TransferSuccess').waitForDisplayed();
  await elementById('TransferSuccess-button').waitForDisplayed();
  await tap('TransferSuccess-button');

  try {
    console.info('→ Waiting for SpendingBalanceReadyToast...');
    await waitForToast('SpendingBalanceReadyToast');
  } catch {
    console.info('→ SpendingBalanceReadyToast not found, continuing...');
  }

  await dismissBackgroundPaymentsTimedSheet({ triggerTimedSheet: triggerBackgroundPaymentsIntro });
  await dismissQuickPayIntro({ triggerTimedSheet: true });

  await tap('ActivitySavings');
  await expectTextWithin('Activity-1', 'Transfer', { timeout: 60_000 });
  await expectTextWithin('Activity-1', '-');
  await tap('NavigationBack');
  await sleep(2000);
}

export async function getReceiveAddress(which: addressType = 'bitcoin'): Promise<string> {
  await tap('Receive');
  await sleep(500);
  return getAddressFromQRCode(which);
}

/** Reads the encoded string for the `QRCode` element (receive invoice/address URI, profile pubky, etc.). */
export async function getUriFromQRCode({
  testId = 'QRCode',
}: { testId?: string } = {}): Promise<string> {
  const qrCode = await elementById(testId);
  await qrCode.waitForDisplayed();
  let uri = '';
  const waitTimeoutMs = 15_000;
  await browser.waitUntil(
    async () => {
      uri = await getAccessibleText(qrCode);
      if (!uri) {
        return false;
      } else {
        return true;
      }
    },
    {
      timeout: waitTimeoutMs,
      interval: 300,
      timeoutMsg: `Timed out after ${waitTimeoutMs}ms waiting for QR code URI`,
    }
  );
  console.info('→ QR code URI:', uri);
  return uri;
}

export async function getAddressFromQRCode(which: addressType): Promise<string> {
  const uri = await getUriFromQRCode();
  let address = '';
  if (which === 'bitcoin') {
    address = uri.replace(/^bitcoin:/, '').replace(/\?.*$/, '');
    // Accept addresses across networks and types:
    // - Bech32 (native segwit): mainnet (bc1), testnet/signet (tb1), regtest (bcrt1)
    // - Legacy P2PKH: mainnet (1), testnet/regtest (m, n)
    // - P2SH: mainnet (3), testnet/regtest (2)
    const allowedPrefixes = ['bc1', 'tb1', 'bcrt1', '1', '3', 'm', 'n', '2'];
    const addrStart = address.charAt(0).toLowerCase();
    const isBech32 =
      address.toLowerCase().startsWith('bc1') ||
      address.toLowerCase().startsWith('tb1') ||
      address.toLowerCase().startsWith('bcrt1');
    const isLegacyOrP2SH = ['1', '3', 'm', 'n', '2'].includes(addrStart);
    if (!isBech32 && !isLegacyOrP2SH) {
      throw new Error(
        `Invalid Bitcoin address: ${address}. Expected prefix is one of: ${allowedPrefixes.join(', ')}`
      );
    }
  } else if (which === 'lightning') {
    const query = uri.split('?')[1] ?? '';
    const params = new URLSearchParams(query);
    const ln = params.get('lightning');
    if (!ln) {
      throw new Error(`No lightning invoice found in uri: ${uri}`);
    }
    // Accept BOLT11 HRPs across networks: mainnet (lnbc), testnet (lntb), signet (lntbs), regtest (lnbcrt)
    const allowedLightningHrp = ['lnbc', 'lntb', 'lntbs', 'lnbcrt'];
    const lnLower = ln.toLowerCase();
    if (!allowedLightningHrp.some((p) => lnLower.startsWith(p))) {
      throw new Error(
        `Invalid lightning invoice HRP: ${ln}. Expected one of: ${allowedLightningHrp.join(', ')}`
      );
    }
    address = ln;
  } else {
    throw new Error(`Unknown address type: ${which}`);
  }

  console.info({ address });

  return address;
}

/**
 * Funds the wallet on regtest.
 * Gets the receive address from the app, deposits sats, and optionally mines blocks.
 * Uses local Bitcoin RPC or Blocktank API based on BACKEND env var.
 */
export async function fundOnchainWallet({
  sats,
  blocksToMine = 1,
}: {
  sats?: number;
  blocksToMine?: number;
} = {}) {
  const address = await getReceiveAddress();
  await swipeFullScreen('down');
  await deposit(address, sats);
  if (blocksToMine > 0) {
    await mineBlocks(blocksToMine);
  }
}

export function formatSats(sats: number): string {
  return sats.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * Receives onchain funds and verifies the balance.
 * Uses local Bitcoin RPC or Blocktank API based on BACKEND env var.
 */
export async function receiveOnchainFunds({
  sats = 100_000,
  blocksToMine = 1,
  expectHighBalanceWarning = false,
  verifyBalances = true,
}: {
  sats?: number;
  blocksToMine?: number;
  expectHighBalanceWarning?: boolean;
  verifyBalances?: boolean;
} = {}) {
  // receive some first
  const address = await getReceiveAddress();
  await swipeFullScreen('down');
  await deposit(address, sats);

  const didAcknowledgeReceivedPayment = await acknowledgeReceivedPaymentIfPresent();

  await mineBlocks(blocksToMine);
  if (!didAcknowledgeReceivedPayment) {
    await acknowledgeReceivedPaymentIfPresent();
  }

  if (verifyBalances) {
    await expectTotalBalance(sats);
    await expectSavingsBalance(sats);
    await expectSpendingBalance(0);
  }

  await dismissBackupTimedSheet({ triggerTimedSheet: true });
  if (expectHighBalanceWarning) {
    await acknowledgeHighBalanceWarning({ triggerTimedSheet: true });
  }
}

export type ToastId =
  | 'AddressTypeApplyingToast'
  | 'AddressTypeSettingsUpdatedToast'
  | 'BoostSuccessToast'
  | 'BoostFailureToast'
  | 'LnurlPayAmountTooLowToast'
  | 'SpendingBalanceReadyToast'
  | 'BalanceUnitSwitchedToast'
  | 'BalanceHiddenToast'
  | 'RgsUpdatedToast'
  | 'RgsErrorToast'
  | 'ElectrumErrorToast'
  | 'ElectrumUpdatedToast'
  | 'PaymentFailedToast'
  | 'ReceivedTransactionReplacedToast'
  | 'TransactionReplacedToast'
  | 'TransactionUnconfirmedToast'
  | 'TransactionRemovedToast'
  | 'InvalidAddressToast'
  | 'ExpiredLightningToast'
  | 'DevModeEnabledToast'
  | 'DevModeDisabledToast'
  | 'InsufficientSpendingToast'
  | 'InsufficientSavingsToast'
  | 'ProfilePubkyCopiedToast'
  | 'ProfileUpdatedToast'
  | 'ContactDeletedToast'
  | 'ContactUpdatedToast'
  | 'SendAmountExceededToast';

/** Wait for a toast by test id. Prefer `waitToDisappear` for iOS: success toasts live in a separate
 * window, so swipe-dismiss (`dismiss: true`) often uses wrong coordinates and blocks later UI. */
export async function waitForToast(
  toastId: ToastId,
  {
    waitToDisappear = false,
    dismiss = true,
    timeout = 30_000,
  }: { waitToDisappear?: boolean; dismiss?: boolean; timeout?: number } = {}
) {
  await elementById(toastId).waitForDisplayed({ timeout });
  if (waitToDisappear) {
    await elementById(toastId).waitForDisplayed({ reverse: true, timeout });
    return;
  }
  if (dismiss) {
    await dragOnElement(toastId, 'up', 0.2);
  }
}

/**
 * Best-effort toast wait that handles race conditions where toast appears and
 * auto-dismisses before the wait can observe it.
 *
 * Returns true if toast was observed, false if it wasn't (either never appeared
 * or dismissed too quickly). Does not throw on timeout—callers must handle
 * verification via other means (e.g., UI state confirmation).
 *
 * Once the toast is observed it is cleared before returning, so it cannot keep
 * covering the header: a toast overlays HeaderMenu for its whole lifetime and
 * swallows the tap that opens the drawer.
 *
 * On iOS, uses waitToDisappear pattern since toasts render in a separate window
 * where drag-dismiss hits wrong coordinates.
 */
export async function waitForToastBestEffort(
  toastId: ToastId,
  { timeout = 10_000, pollingInterval = 200 }: { timeout?: number; pollingInterval?: number } = {}
): Promise<boolean> {
  const el = elementById(toastId);
  let toastSeen = false;

  try {
    await browser.waitUntil(
      async () => {
        const displayed = await el.isDisplayed().catch(() => false);
        if (displayed) {
          toastSeen = true;
          return true;
        }
        return false;
      },
      { timeout, interval: pollingInterval }
    );
  } catch {
    // Toast wasn't displayed within timeout—may have already appeared and dismissed
    // or never appeared. Caller should verify via other means.
  }

  if (!toastSeen) {
    return false;
  }

  // Re-check instead of trusting toastSeen: dragOnElement waits on the element
  // with the global 30s timeout, which would be spent in full on a toast that
  // already went away.
  if (driver.isAndroid && (await el.isDisplayed().catch(() => false))) {
    // Drag it away like waitForToast does: an undismissed toast keeps covering
    // HeaderMenu for its full duration, so the next openSettings() tap lands on
    // the toast instead of the drawer button.
    await dragOnElement(toastId, 'up', 0.2).catch(() => {
      // Toast may have auto-dismissed mid-drag; the wait below settles it
    });
  }

  await el.waitForDisplayed({ reverse: true, timeout: 5_000 }).catch(() => {
    // Toast may have dismissed immediately; that's fine
  });

  return toastSeen;
}

/** Acknowledges the received payment notification by tapping the button.
 */
export async function acknowledgeReceivedPayment({ timeout = 30_000 }: { timeout?: number } = {}) {
  await withMoveToSparkIntroRecovery(() =>
    elementById('ReceivedTransaction').waitForDisplayed({ timeout })
  );
  await sleep(500);
  await tap('ReceivedTransactionButton');
  await sleep(300);
  // A Lightning receive can make the Move to Spark sheet due; home shows it about 2 s after the received sheet closes, before
  // balance reads that cannot recover from it.
  await dismissMoveToSparkIntroIfShown({ timeout: 3_000 });
}

export async function acknowledgeReceivedPaymentIfPresent(): Promise<boolean> {
  if (getBackend() === 'local') {
    await acknowledgeReceivedPayment();
    return true;
  }

  try {
    await acknowledgeReceivedPayment();
    return true;
  } catch (error) {
    console.info(
      '→ Could not acknowledge received payment, probably already confirmed or not shown yet.',
      error
    );
    return false;
  }
}

/** Acknowledges the external success notification by tapping the button.
 */
export async function acknowledgeExternalSuccess() {
  await elementById('ExternalSuccess').waitForDisplayed();
  await sleep(500);
  await tap('ExternalSuccess-button');
  await sleep(300);
}

/**
 * Dismisses the Background Payments timed sheet if it is present.
 *
 * Best-effort: the intro can already be gone (auto-dismissed, previously
 * acknowledged, or never queued after HeaderMenu). Does not throw when the
 * dismiss control is missing — callers continue. When the intro IS shown,
 * it is still dismissed via Later / Cancel so remaining coverage can run
 * on an unobstructed home screen.
 *
 * Pattern matches waitForToastBestEffort: poll for visibility, act if seen,
 * swallow timeout if the sheet never appeared or vanished mid-dismiss.
 *
 * @returns true if the sheet was observed and a dismiss was attempted,
 * false if it was already gone.
 */
export async function dismissBackgroundPaymentsTimedSheet({
  triggerTimedSheet = false,
  timeout = 10_000,
}: { triggerTimedSheet?: boolean; timeout?: number } = {}): Promise<boolean> {
  const sheetId = driver.isAndroid
    ? 'BackgroundPaymentsIntro-later'
    : 'BackgroundPaymentsDescription';
  const dismissId = driver.isAndroid ? 'BackgroundPaymentsIntro-later' : 'BackgroundPaymentsCancel';

  await triggerTimedSheetUnlessPresent(sheetId, triggerTimedSheet);

  const el = elementById(sheetId);
  let sheetSeen = false;

  try {
    await browser.waitUntil(
      async () => {
        const displayed = await el.isDisplayed().catch(() => false);
        if (displayed) {
          sheetSeen = true;
          return true;
        }
        return false;
      },
      { timeout, interval: 200 }
    );
  } catch {
    // Sheet wasn't displayed within timeout — may have already appeared and
    // dismissed, or never appeared after the HeaderMenu trigger race.
    console.info(`→ ${sheetId} not displayed; treating Background Payments intro as already gone`);
    return false;
  }

  if (!sheetSeen) {
    return false;
  }

  await sleep(500); // wait for the app to settle
  try {
    const dismissEl = elementById(dismissId);
    const stillShown = await dismissEl.isDisplayed().catch(() => false);
    if (!stillShown) {
      console.info(`→ ${dismissId} gone before dismiss tap; treating intro as already dismissed`);
      return true;
    }
    await dismissEl.click();
    await sleep(500);
  } catch (error) {
    console.info(`→ ${dismissId} disappeared before dismiss tap; continuing`, error);
  }
  return true;
}

async function isTestIdDisplayed(testId: string): Promise<boolean> {
  return elementById(testId)
    .isDisplayed()
    .catch(() => false);
}

/** The first Lightning balance can queue these Android sheets in either order. */
export async function dismissChannelPaymentIntros() {
  const trigger = { triggerTimedSheet: true };
  if (driver.isAndroid) {
    const background = 'BackgroundPaymentsIntro-later';
    const quickPay = 'QuickpayIntro-button';
    try {
      await triggerTimedSheetUnlessPresent(background, true, quickPay);
    } catch (error) {
      // The sheet can cover HeaderMenu during the navigation tap itself.
      if (!(await isTestIdDisplayed(quickPay)) && !(await isTestIdDisplayed(background))) throw error;
    }
    if (await tryDismissQuickPayIntroIfVisible()) {
      await dismissBackgroundPaymentsTimedSheet(trigger);
      return;
    }
    await dismissBackgroundPaymentsTimedSheet();
  } else {
    await dismissBackgroundPaymentsTimedSheet(trigger);
  }
  await dismissQuickPayIntro(trigger);
}

/**
 * Timed sheets can already cover home after a deposit or a previous dismiss.
 * Do not HeaderMenu-trigger over them; wait for HeaderMenu/TotalBalance first.
 */
async function triggerTimedSheetUnlessPresent(
  sheetId: string,
  triggerTimedSheet: boolean,
  alternateId?: string
): Promise<void> {
  const label = alternateId ? `${sheetId} or ${alternateId}` : sheetId;
  const isPresent = () =>
    alternateId
      ? elementByAnyId([sheetId, alternateId]).isDisplayed().catch(() => false)
      : isTestIdDisplayed(sheetId);
  if (await isPresent()) {
    console.info(`→ ${label} already visible, skipping HeaderMenu trigger`);
    return;
  }
  if (await dismissInterveningSheets(sheetId)) return;
  if (!triggerTimedSheet) {
    return;
  }

  await browser.waitUntil(
    async () =>
      (await isPresent()) ||
      (await isTestIdDisplayed('UsdtIntroDecline')) ||
      (await isMoveToSparkShown()) ||
      (await isTestIdDisplayed('HeaderMenu')) ||
      (await isTestIdDisplayed('TotalBalance')),
    {
      timeout: 45_000,
      timeoutMsg: `${label} or home chrome (HeaderMenu/TotalBalance) not visible before timed-sheet trigger`,
    }
  );

  if (await dismissInterveningSheets(sheetId)) return;
  if (await isPresent()) {
    console.info(`→ ${label} appeared while waiting, skipping HeaderMenu trigger`);
    return;
  }

  // A queued sheet can surface a moment after the previous dismiss.
  await sleep(700);
  if (await dismissInterveningSheets(sheetId)) return;
  if (await isPresent()) {
    console.info(`→ ${label} appeared after settle, skipping HeaderMenu trigger`);
    return;
  }

  if (!(await isTestIdDisplayed('HeaderMenu'))) {
    if (alternateId) {
      await browser.waitUntil(
        async () => (await isPresent()) || (await isTestIdDisplayed('HeaderMenu')),
        { timeout: 15_000 }
      );
      if (await isPresent()) return;
    } else {
      await elementById('HeaderMenu').waitForDisplayed({ timeout: 15_000 });
    }
  }

  await doTriggerTimedSheet();

  // Move to Spark outranks the other timed sheets, so the trigger can surface it instead of sheetId. Wait for
  // whichever shows first, so a run where sheetId shows does not also wait out the Move to Spark sheet.
  await browser
    .waitUntil(async () => (await isPresent()) || (await isMoveToSparkShown()), {
      timeout: 3_000,
    })
    .catch(() => undefined);
  if (await dismissMoveToSparkIntroIfShown()) {
    await awaitSheetAfterMoveToSpark(sheetId);
  }
}

/**
 * Dismisses a sheet that covers home in place of sheetId.
 * @returns true when the Move to Spark sheet was dismissed and the queue has moved on
 */
async function dismissInterveningSheets(sheetId: string): Promise<boolean> {
  if (await dismissMoveToSparkIntroIfShown()) {
    return awaitSheetAfterMoveToSpark(sheetId);
  }
  if (!(await isTestIdDisplayed('UsdtIntroDecline'))) return false;
  await handleUsdtIntro();
  await doTriggerTimedSheet();
  return false;
}

/**
 * Home re-checks the queue about 2 s after a dismiss, so the next timed sheet usually surfaces by itself once the
 * Move to Spark sheet is gone. It can be another sheet than sheetId (QuickPay before Background Payments); the
 * caller's own wait then decides, so the queue is triggered only when home is uncovered.
 * @returns true, as the caller should not trigger the queue again
 */
async function awaitSheetAfterMoveToSpark(sheetId: string): Promise<boolean> {
  const shown = await elementById(sheetId)
    .waitForDisplayed({ timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown && (await isTestIdDisplayed('HeaderMenu'))) {
    await doTriggerTimedSheet();
  }
  return true;
}

/** Containers of every Move to Spark sheet state: the old intro and the Update Spending Balance modal. */
const MOVE_TO_SPARK_SHEET_IDS = [
  'MoveToSparkIntro',
  'UpdateSpendingBalance',
  'SpendingBalanceUpdated',
  'MoveToSparkTooLarge',
  'MoveToSparkFailed',
  'MoveToSparkInFlight',
  'MoveToSparkPartlyMoved',
] as const;

/** Buttons that close the sheet without moving funds, one per state. */
const MOVE_TO_SPARK_DISMISS_IDS = [
  'MoveToSparkIntroLater',
  'UpdateSpendingBalanceLater',
  'UpdateSpendingBalanceDismiss',
  'SpendingBalanceUpdatedOk',
] as const;

/** The modal quotes on open and can switch state within about a second, so a button must hold this long. */
const MOVE_TO_SPARK_SETTLE_MS = 1_000;

/** Matches any of the ids in one query, so polling loops pay a single round trip. */
function elementByAnyId(ids: readonly string[]): ChainablePromiseElement {
  if (driver.isAndroid) {
    return $(`android=new UiSelector().resourceIdMatches("${ids.join('|')}")`);
  }
  return $(`-ios predicate string:name IN {${ids.map((id) => `'${id}'`).join(', ')}}`);
}

async function isMoveToSparkShown(): Promise<boolean> {
  return elementByAnyId([...MOVE_TO_SPARK_SHEET_IDS, ...MOVE_TO_SPARK_DISMISS_IDS])
    .isDisplayed()
    .catch(() => false);
}

async function visibleMoveToSparkDismissId(): Promise<string | undefined> {
  for (const id of MOVE_TO_SPARK_DISMISS_IDS) {
    if (await isTestIdDisplayed(id)) return id;
  }
  return undefined;
}

/**
 * Waits until one dismiss button has stayed the same (and, on Android, in place) for MOVE_TO_SPARK_SETTLE_MS.
 * @returns the settled button id, or undefined when the sheet closed meanwhile
 */
async function settleMoveToSparkDismiss(): Promise<string | undefined> {
  let previous = '';
  let since = 0;
  let settled: string | undefined;
  await browser.waitUntil(
    async () => {
      settled = undefined;
      const id = await visibleMoveToSparkDismissId();
      if (!id) {
        previous = '';
        return !(await isMoveToSparkShown());
      }
      const button = elementById(id);
      if (!(await button.isEnabled())) {
        previous = '';
        return false;
      }
      const current = driver.isAndroid
        ? JSON.stringify([id, await button.getLocation(), await button.getSize()])
        : id;
      if (current !== previous) {
        previous = current;
        since = Date.now();
        return false;
      }
      if (Date.now() - since < MOVE_TO_SPARK_SETTLE_MS) return false;
      settled = id;
      return true;
    },
    { timeout: 15_000, interval: 200, timeoutMsg: 'Move to Spark sheet did not settle' }
  );
  return settled;
}

/**
 * Dismisses the Move to Spark sheet if it is showing.
 * The apps show it once, at the top timed-sheet priority, when a wallet's Lightning channels can move a balance to a
 * ready Spark wallet. That turns true on state a test cannot see (a receive, Spark connecting), so the sheet can
 * cover home at any step. As the Update Spending Balance modal it quotes on open and may switch to a result state
 * (too large, failed, moved), each with its own dismiss button; the tap waits for that and repeats once the state
 * changes under it.
 *
 * @param options.timeout - How long to wait for the sheet to appear (default: none, check once)
 * @returns true if the sheet was shown and dismissed
 */
export async function dismissMoveToSparkIntroIfShown({
  timeout = 0,
}: { timeout?: number } = {}): Promise<boolean> {
  const shown =
    timeout > 0
      ? await browser
          .waitUntil(isMoveToSparkShown, { timeout, interval: 200 })
          .then(() => true)
          .catch(() => false)
      : await isMoveToSparkShown();
  if (!shown) return false;
  console.info('→ Move to Spark sheet visible, dismissing...');
  let tapped: string | undefined;
  for (let attempt = 0; ; attempt++) {
    const id = await settleMoveToSparkDismiss();
    if (!id) break;
    if (id === tapped || attempt === 3) {
      throw new Error(`Move to Spark sheet still visible after ${tapped}`);
    }
    // The quote can replace the button between settling and the tap; recheck the sheet and settle again.
    const clicked = await elementById(id)
      .click()
      .then(() => true)
      .catch(() => false);
    if (!clicked) {
      if (!(await isMoveToSparkShown())) break;
      continue;
    }
    tapped = id;
    const closed = await browser
      .waitUntil(async () => !(await isMoveToSparkShown()), { timeout: 10_000, interval: 200 })
      .then(() => true)
      .catch(() => false);
    if (closed) break;
  }
  await sleep(500);
  return true;
}

/**
 * Runs a wait and, when it fails while the Move to Spark sheet covers the screen, dismisses the sheet and retries
 * once, as the ANR recovery does for system dialogs.
 */
export async function withMoveToSparkIntroRecovery<T>(wait: () => Promise<T>): Promise<T> {
  try {
    return await wait();
  } catch (error) {
    if (!(await dismissMoveToSparkIntroIfShown())) throw error;
    return wait();
  }
}

/**
 * Dismisses the backup reminder sheet.
 * This sheet is triggered by first onchain balance change.
 *
 * @param options - Configuration options
 * @param options.triggerTimedSheet - Whether to trigger the sheet first (default: false)
 *
 * @example
 * // Dismiss existing backup sheet
 * await dismissBackupTimedSheet();
 *
 * @example
 * // Trigger and then dismiss backup sheet
 * await dismissBackupTimedSheet({ triggerTimedSheet: true });
 */
export async function dismissBackupTimedSheet({
  triggerTimedSheet = false,
}: { triggerTimedSheet?: boolean } = {}) {
  await triggerTimedSheetUnlessPresent('BackupIntroViewDescription', triggerTimedSheet);
  const description = elementById('BackupIntroViewDescription');
  await description.waitForDisplayed();
  await sleep(500); // wait for the app to settle
  if (driver.isIOS) {
    await tap('BackupIntroViewCancel');
    await description.waitForDisplayed({ reverse: true });
    return;
  }
  await swipeFullScreen('down');
  await sleep(500);
}

/**
 * Dismisses the QuickPay introduction modal t.
 * This sheet is triggered by first lightning balance change.
 *
 * @param options - Configuration options
 * @param options.triggerTimedSheet - Whether to trigger the backup sheet first (default: false)
 *
 * @example
 * // Dismiss existing QuickPay intro
 * await dismissQuickPayIntro();
 *
 * @example
 * // Trigger backup sheet and then dismiss QuickPay intro
 * await dismissQuickPayIntro({ triggerTimedSheet: true });
 */
export async function dismissQuickPayIntro({
  triggerTimedSheet = false,
}: { triggerTimedSheet?: boolean } = {}) {
  const sheetId = driver.isAndroid ? 'QuickpayIntro-button' : 'QuickpayIntroDescription';
  await triggerTimedSheetUnlessPresent(sheetId, triggerTimedSheet);

  if (driver.isAndroid) {
    // TODO: it's temp, change on Android to match iOS testID
    await elementById('QuickpayIntro-button').waitForDisplayed();
    await sleep(500); // wait for the app to settle
    await swipeFullScreen('down');
    await sleep(500);
  } else {
    await elementById('QuickpayIntroDescription').waitForDisplayed();
    await sleep(1000); // wait for the app to settle
    await tap('QuickpayIntroCancel');
    await sleep(500);
  }
}

/**
 * Tries to dismiss the QuickPay intro sheet if it's visible.
 * Does nothing if the sheet is not visible. Useful for handling
 * race conditions where the timed sheet may or may not have appeared.
 *
 * @returns true if the sheet was dismissed, false if it wasn't visible
 *
 * @example
 * // Dismiss sheet if visible before interacting with elements
 * const dismissed = await tryDismissQuickPayIntroIfVisible();
 * if (!dismissed) {
 *   // sheet wasn't visible, try again later with triggerTimedSheet
 *   await tryDismissQuickPayIntroIfVisible({ triggerTimedSheet: true });
 * }
 */
export async function tryDismissQuickPayIntroIfVisible({
  triggerTimedSheet = false,
}: { triggerTimedSheet?: boolean } = {}): Promise<boolean> {
  if (triggerTimedSheet) {
    // if triggerTimedSheet is true, we need to dismiss the sheet first
    await dismissQuickPayIntro({ triggerTimedSheet });
    return true;
  } else {
    // if triggerTimedSheet is false, we need to check if the sheet is visible and dismiss it if it is
    const testId = driver.isAndroid ? 'QuickpayIntro-button' : 'QuickpayIntroDescription';
    const el = await elementById(testId);
    const isVisible = await el.isDisplayed().catch(() => false);

    if (isVisible) {
      await dismissQuickPayIntro({ triggerTimedSheet });
      return true;
    }
    return false;
  }
}

/**
 * Acknowledges the high balance warning that appears when wallet balance exceeds a threshold (>$500).
 * This sheet is triggered by onchain balance change if it exceeds a threshold.
 *
 * @param options - Configuration options
 * @param options.triggerTimedSheet - Whether to trigger the backup sheet first (default: false)
 *
 * @example
 * // Acknowledge existing high balance warning
 * await acknowledgeHighBalanceWarning();
 *
 * @example
 * // Trigger backup sheet and then acknowledge high balance warning
 * await acknowledgeHighBalanceWarning({ triggerTimedSheet: true });
 */
export async function acknowledgeHighBalanceWarning({
  triggerTimedSheet = false,
}: { triggerTimedSheet?: boolean } = {}) {
  await triggerTimedSheetUnlessPresent('HighBalanceSheetDescription', triggerTimedSheet);
  await elementById('HighBalanceSheetDescription').waitForDisplayed();
  await sleep(700); // wait for the app to settle
  await tap('HighBalanceSheetContinue');
  await elementById('HighBalanceSheetDescription').waitForDisplayed({ reverse: true });
  await sleep(500);
}

// enable/disable widgets in settings
export async function toggleWidgets() {
  await sleep(3000);
  await openSettings();
  await tap('WidgetsSettings');
  const widgets = await elementsByText('Widgets');
  await widgets[1].click();
  await doNavigationClose();
}

export async function typeRecipientInput(
  address: string,
  { confirmKeyboard = true }: { confirmKeyboard?: boolean } = {}
) {
  await typeText('RecipientInput', address);
  if (confirmKeyboard) {
    await confirmInputOnKeyboard();
  }
}

export async function editRecipientAddress(address: string) {
  await tap('SendConfirmToggleDetails');
  await tap('ReviewUri');
  await sleep(2000);
  await elementById('RecipientInput').waitForDisplayed();
  await sleep(500);
  try {
    console.info('Typing on the RecipientInput...');
    console.info({ address });
    await typeRecipientInput(address);
    await elementById('AddressContinue').waitForEnabled();
    await sleep(500);
  } catch {
    console.warn('Typing on the RecipientInput failed, trying again...');
    await typeRecipientInput(address);
    await elementById('AddressContinue').waitForEnabled();
    await sleep(500);
  }
}

export async function typeAddressAndVerifyContinue({
  address,
  reverse = false,
  timeout = 30_000,
}: {
  address: string;
  reverse?: boolean;
  timeout?: number;
}) {
  await typeRecipientInput(address);
  await sleep(1000);
  await elementById('AddressContinue').waitForEnabled({ reverse, timeout });
}

export async function enterAddress(
  address: string,
  { acceptCameraPermission = true, addressTimeout = 30_000 } = {}
) {
  await tap('Send');
  await sleep(700);
  if (acceptCameraPermission) {
    await handleAndroidAlert('permission_allow_one_time_button');
  }
  await tap('RecipientManual');
  await typeAddressAndVerifyContinue({ address, timeout: addressTimeout });
  await tap('AddressContinue');
}

export async function enterAddressViaScanPrompt(
  address: string,
  { acceptCameraPermission = true } = {}
) {
  await tap('Scan');
  await sleep(700);
  if (acceptCameraPermission) {
    await handleAndroidAlert('permission_allow_foreground_only_button');
  }
  await tap('ScanPrompt');
  await typeText('QRInput', address);
  await confirmInputOnKeyboard();
  await tap('DialogConfirm');
}

export async function verifyAmountToSend(amount: number) {
  await expectTextWithin('SendNumberField', formatSats(amount));
}

export async function attemptRefreshOnHomeScreen() {
  await swipeFullScreen('down');
  await sleep(2000); // wait for the app to settle
  await dragOnElement('ActivitySavings', 'down', 0.8);
  await sleep(2000); // wait for the app to settle
}

export async function waitForBackup({ retryTimeoutMs = 60_000 } = {}) {
  await openSettings('security');
  await tap('BackupSettings');
  try {
    await elementById('AllSynced').waitForDisplayed();
  } catch {
    console.info('waitForBackup: AllSynced not found, retrying...');
    await elementById('AllSynced').waitForDisplayed({ timeout: retryTimeoutMs });
  }
  await doNavigationClose();
}

type alertAction = 'confirm' | 'cancel';
export async function handleCommonAlert(
  action: alertAction = 'confirm',
  androidId: string,
  iosText: string
) {
  if (driver.isAndroid) {
    await elementById(androidId).waitForDisplayed();
  } else {
    // iOS alert is system modal
    // check if alert text includes iosText
    await driver.waitUntil(
      async () => {
        try {
          const alertText = await driver.getAlertText();
          return alertText.includes(iosText);
        } catch {
          return false;
        }
      },
      {
        timeout: 10_000,
        interval: 300,
        timeoutMsg: `Timed out waiting for alert with text: ${iosText}`,
      }
    );
  }

  if (action === 'confirm') {
    if (driver.isAndroid) {
      await tap('DialogConfirm');
    } else {
      await driver.acceptAlert();
    }
  } else {
    if (driver.isAndroid) {
      await tap('DialogCancel');
    } else {
      await driver.dismissAlert();
    }
  }
}

// sending over 50% of balance warning
export async function handleOver50PercentAlert(action: alertAction = 'confirm') {
  await handleCommonAlert(action, 'SendDialog2', 'over 50%');
}

// sending over $100 warning
export async function handleOver100Alert(action: alertAction = 'confirm') {
  await handleCommonAlert(action, 'SendDialog1', 'over $100');
}
