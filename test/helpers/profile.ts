import { observeRecovery } from './recovery-wait';
import {
  confirmInputOnKeyboard,
  elementById,
  elementByText,
  getAccessibleText,
  getClipboardPlaintext,
  getUriFromQRCode,
  replaceText,
  sleep,
  swipeFullScreen,
  tap,
  typeText,
  waitForToast,
} from './actions';
import { doNavigationClose, openContacts, openProfile } from './navigation';
import {
  CONTACT_SAVE_TIMEOUT_MS,
  PROFILE_AFTER_PAY_CONTACTS_TIMEOUT_MS,
  shouldRetryContactSave,
} from './pubky-screen';

/** One link row on the profile (label + URL). */
export type PubkyProfileLink = { label: string; url: string };

/** Expected content on the Profile screen (presentation). */
export type ProfileDetails = {
  name: string;
  notes: string;
  links: PubkyProfileLink[];
  tags: string[];
};

export type ProfileDetailsIdPrefix = 'ProfileView' | 'ContactView';

function normalizeProfileDisplayName(s: string) {
  return s.trim().toUpperCase();
}

export async function verifyPubkyString(pubky: string) {
  await expect(pubky.length).toBeGreaterThan(0);
  await expect(pubky.startsWith('pubky')).toBe(true);
}

/**
 * Reads a fresh copy of the profile key. iOS simulator pasteboard commands avoid WDA
 * foreground restrictions and a short-lived popup becoming the only proof of copying.
 */
export async function readPubkyFromProfileCopy(expectedPubky: string): Promise<string> {
  await openProfile();
  if (driver.isIOS) {
    await driver.execute('mobile: setPasteboard', { content: '', encoding: 'utf8' });
    const cleared = await driver.execute<string, [{ encoding: string }]>('mobile: getPasteboard', {
      encoding: 'utf8',
    });
    if (cleared !== '') {
      throw new Error('Could not clear iOS clipboard before Profile Copy');
    }
    await tap('ProfileCopy');
    let copiedPubky = '';
    await browser.waitUntil(
      async () => {
        copiedPubky = (
          await driver.execute<string, [{ encoding: string }]>('mobile: getPasteboard', {
            encoding: 'utf8',
          })
        ).trim();
        return copiedPubky === expectedPubky.trim();
      },
      {
        timeout: 30_000,
        interval: 250,
        timeoutMsg: 'Profile Copy did not write the expected pubky to the cleared iOS clipboard',
      }
    );
    return copiedPubky;
  }
  await tap('ProfileCopy');
  await waitForToast('ProfilePubkyCopiedToast', { waitToDisappear: true });
  return (await getClipboardPlaintext()).trim();
}

/**
 * The section caption and the delete button both expose `ProfileEditDelete` on iOS.
 * `~ProfileEditDelete` is the caption (`DELETE`), so the click never opens the alert.
 */
function profileEditDeleteButton() {
  if (driver.isIOS) {
    return $(
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "ProfileEditDelete"'
    );
  }
  return elementById('ProfileEditDelete');
}

async function tapProfileEditDelete() {
  const deleteControl = profileEditDeleteButton();
  await deleteControl.waitForDisplayed();
  await sleep(200);
  await deleteControl.click();
  await sleep(100);
}

/**
 * Taps Delete, then **Yes, Delete**.
 *
 * On iOS the alert button can accept a click before it is hittable. Retry on iOS only.
 */
async function confirmYesDelete() {
  const attempts = driver.isIOS ? 3 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await tapProfileEditDelete();
    const confirm = elementByText('Yes, Delete', 'exact');
    try {
      await confirm.waitForDisplayed({ timeout: driver.isIOS ? 5_000 : 30_000 });
    } catch (error) {
      if (!driver.isIOS || attempt === attempts) {
        throw error;
      }
      console.info(
        `→ 'Yes, Delete' not shown after delete tap (attempt ${attempt}/${attempts}); retrying`
      );
      await swipeFullScreen('up', { upStartYPercent: 0.3 });
      await sleep(700);
      continue;
    }

    await clickYesDelete();
    return;
  }
}

async function clickYesDelete() {
  const attempts = driver.isIOS ? 3 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const confirm = elementByText('Yes, Delete', 'exact');
    if (driver.isIOS) {
      await sleep(400);
    }
    await confirm.waitForDisplayed({ timeout: 5_000 });
    try {
      await confirm.click();
    } catch (error) {
      if (!driver.isIOS || attempt === attempts) {
        throw error;
      }
      console.info(`→ 'Yes, Delete' click missed (attempt ${attempt}/${attempts}); retrying`);
      continue;
    }
    if (!driver.isIOS) {
      return;
    }
    const dismissed = await confirm
      .waitForDisplayed({ reverse: true, timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (dismissed) {
      return;
    }
    console.info(
      `→ 'Yes, Delete' still visible after click (attempt ${attempt}/${attempts}); retrying`
    );
    if (attempt === attempts) {
      throw new Error(`'Yes, Delete' stayed visible after ${attempts} taps`);
    }
  }
}

/**
 * Profile → Edit → scroll to delete → confirm. Ends on the Pubky choice screen.
 *
 * This is the product delete-profile path. Do not use it as test teardown — a failed
 * payment/navigation leaves the app off Edit Profile, so UI cleanup fails the spec
 * for the wrong reason. Specs reinstall a new wallet each test; leftover staging
 * profiles are unique to that seed.
 */
export async function deleteProfile() {
  await openEditProfile();
  // Android's short header swipe leaves Delete below the sticky Save/Cancel footer.
  await swipeFullScreen('up', { upStartYPercent: driver.isAndroid ? 0.7 : 0.3 });
  await sleep(500);
  await confirmYesDelete();
  // Remote Paykit cleanup can outlast the default element wait.
  await elementById('PubkyChoiceCreate').waitForDisplayed({ timeout: 5 * 60_000 });
}

/**
 * Navigate from the Wallet home to the PubkyChoice screen, covering the
 * "first visit" case where ProfileIntro is shown before the choice screen.
 *
 * Idempotent enough to be called whether the ProfileIntro has already been
 * dismissed on a prior run in the same app session.
 */
export async function openPubkyChoice() {
  try {
    await elementById('PubkyChoiceCreate').waitForDisplayed({ timeout: 2000 });
    return;
  } catch {
    /* not already on choice */
  }

  await tap('ProfileButton');

  // On first visit, the ProfileIntro screen is shown as a gate to PubkyChoice.
  const intro = await elementById('ProfileIntro-button');
  const introShown = await intro.isDisplayed().catch(() => false);
  if (introShown) {
    await tap('ProfileIntro-button');
  }

  await elementById('PubkyChoiceCreate').waitForDisplayed();
}

export async function openEditProfile() {
  await openProfile();
  await tap('ProfileEdit');
  await elementById('ProfileEditName').waitForDisplayed();
}

export async function openEditContact(publicKey: string) {
  await openContacts();
  await elementById(`Contact_${publicKey}`).waitForDisplayed();
  await tap(`Contact_${publicKey}`);
  await tap('ContactEdit');
  await elementById('ProfileEditName').waitForDisplayed();
}

/** Scroll, Save, wait for success toast; lands back on the read-only profile screen. */
export async function saveEditProfile() {
  await swipeFullScreen('up');
  await tap('ProfileEditSave');
  // iOS shows toasts in a separate window; drag-dismiss via waitForToast hits wrong coords.
  // Auto-hide clears the overlay so the next openProfile() can reach the drawer.
  await waitForToast('ProfileUpdatedToast', { waitToDisappear: driver.isIOS });
  await elementById('ProfileEdit').waitForDisplayed({ timeout: 60_000 });
}

export async function saveEditContact() {
  await swipeFullScreen('up');
  await tap('ProfileEditSave');
  await waitForToast('ContactUpdatedToast', { waitToDisappear: driver.isIOS });
  await elementById('ContactEdit').waitForDisplayed({ timeout: 60_000 });
}

/**
 * Substrings of the localized add-contact validation errors (English builds).
 * Matches `contacts__add_error_invalid_key` / `contacts__add_error_self` on Android and iOS.
 */
export const ADD_CONTACT_INVALID_KEY_MESSAGE_SNIPPET = 'Invalid pubky key format';
/** Avoids apostrophe in iOS predicate `CONTAINS` matchers; matches EN copy around "add your own pubky". */
export const ADD_CONTACT_OWN_PUBKY_MESSAGE_SNIPPET = 'add your own pubky';
export const ADD_CONTACT_DUPLICATE_CONTACT_MESSAGE_SNIPPET = 'already in your contacts';

/**
 * Opens Contacts → add (+) → enters `pubky` in the sheet and dismisses the keyboard.
 * - `save: true` (default): taps Add, waits for the add screen, Save, and lands back on the list.
 * - `save: false`: returns with the sheet still open so the test can assert inline validation
 *   (e.g. error text or Add disabled) and dismiss or navigate as needed.
 * - On the first Contacts visit, `ContactsIntro-button` opens the add sheet directly.
 * - If there are no contacts after the intro is gone, use `ContactsEmptyAddButton`.
 * - Otherwise use `ContactsAddButton` in the header.
 */
export async function addContact({
  pubky,
  save = true,
  firstContact = false,
}: {
  pubky: string;
  save?: boolean;
  firstContact?: boolean;
}): Promise<void> {
  await openContacts();
  await sleep(500);
  const introButton = await elementById('ContactsIntro-button');
  if (await introButton.isDisplayed().catch(() => false)) {
    await tap('ContactsIntro-button');
  } else if (
    firstContact ||
    (await elementById('ContactsEmptyAddButton')
      .isDisplayed()
      .catch(() => false))
  ) {
    await elementById('ContactsEmptyAddButton').waitForDisplayed();
    await tap('ContactsEmptyAddButton');
  } else {
    await elementById('ContactsAddButton').waitForDisplayed();
    await tap('ContactsAddButton');
  }

  await elementById('AddContactPubkyField').waitForDisplayed();
  await typeText('AddContactPubkyField', pubky);
  await confirmInputOnKeyboard();
  if (!save) {
    return;
  }

  await elementById('AddContactAdd').waitForEnabled();
  await tap('AddContactAdd');
  await elementById('AddContactSave').waitForDisplayed();
  await tap('AddContactSave');
  await waitForSavedContact();
}

/**
 * Contact details follow a successful save. A Pubky transport error leaves Add Contact
 * open with Save enabled; one retry covers that. A save still in progress disables Save,
 * so it is not tapped again. Both platforms use these same ids.
 */
async function waitForSavedContact(): Promise<void> {
  try {
    await elementById('ContactViewName').waitForDisplayed({ timeout: CONTACT_SAVE_TIMEOUT_MS });
  } catch (error) {
    const save = elementById('AddContactSave');
    const saveDisplayed = await save.isDisplayed().catch(() => false);
    const saveEnabled = saveDisplayed && (await save.isEnabled().catch(() => false));
    if (
      !shouldRetryContactSave({
        detailsVisible: false,
        saveDisplayed,
        saveEnabled,
        alreadyRetried: false,
      })
    ) {
      throw error;
    }
    console.info(
      '→ Add contact Save stayed enabled without opening contact details; retrying once'
    );
    await tap('AddContactSave');
    await elementById('ContactViewName').waitForDisplayed({ timeout: CONTACT_SAVE_TIMEOUT_MS });
  }
  await elementById('ContactPay').waitForDisplayed();
  await elementById('ContactActivity').waitForDisplayed();
  await elementById('ContactCopy').waitForDisplayed();
  await elementById('ContactShare').waitForDisplayed();
  await elementById('ContactDelete').waitForDisplayed();
  await elementById('ContactAddTag').waitForDisplayed();
}

export async function verifyAddContactRoute(
  publicKey: string,
  { ableToPay }: { ableToPay?: boolean } = {}
) {
  await browser.waitUntil(
    async () =>
      (await elementById('AddContactRetrievingTitle')
        .isDisplayed()
        .catch(() => false)) ||
      (await elementById('AddContactSave')
        .isDisplayed()
        .catch(() => false)) ||
      (await elementById('AddContactPay')
        .isDisplayed()
        .catch(() => false)),
    {
      timeoutMsg: `expected add contact route for ${publicKey}`,
    }
  );

  if (ableToPay === undefined) {
    return;
  }

  await elementById('AddContactSave').waitForDisplayed();
  await elementById('AddContactPay').waitForDisplayed({
    reverse: !ableToPay,
    timeoutMsg: `add contact ${publicKey}: expected AddContactPay ${ableToPay ? 'visible' : 'hidden'} (fixture ableToPay=${ableToPay})`,
  });
}

/** Opens Contacts and waits for a row with test id `Contact_<publicKey>`. */
export async function verifyContactRowDisplayed(publicKey: string) {
  await openContacts();
  await elementById(`Contact_${publicKey}`).waitForDisplayed();
}

/**
 * Opens the contact (list → detail → edit), scrolls to the delete action, and confirms
 * the dialog (`Yes, Delete` on both platforms). Lands back on the contacts list.
 */
export async function deleteContact(publicKey: string) {
  const rowId = `Contact_${publicKey}`;
  await openContacts();
  await elementById(rowId).waitForDisplayed();
  await tap(rowId);
  await elementById('ContactEdit').waitForDisplayed();
  await tap('ContactEdit');
  await elementById('ProfileEditName').waitForDisplayed();
  // On Android the fixed footer can cover Delete after a short scroll.
  await swipeFullScreen('up', { upStartYPercent: driver.isAndroid ? 0.6 : 0.3 });
  await sleep(500);
  await confirmYesDelete();
  try {
    await waitForToast('ContactDeletedToast', { waitToDisappear: driver.isIOS });
  } catch (error) {
    console.error('ContactDeletedToast not found', error);
  }
  await elementById('ContactsAddButton').waitForDisplayed();
}

/** Opens Contacts and asserts no row for `Contact_<publicKey>`. */
export async function verifyContactRowNotDisplayed(publicKey: string) {
  await openContacts();
  await expect(await elementById(`Contact_${publicKey}`).isExisting()).toBe(false);
}

/**
 * Removes a link row by index (0-based) on the edit form. When removing multiple rows,
 * remove the highest index first so indices stay stable, or call once per edit-save cycle.
 */
export async function removeEditProfileLinkAt(index: number) {
  const id = `ProfileEditLinkRemove_${index}`;
  await swipeFullScreen('up', { upStartYPercent: 0.3 });
  await tap(id);
  await sleep(300);
}

/**
 * Removes a tag on the edit form via the chip’s delete control (`Tag-<tag>-delete` on both platforms).
 */
export async function removeEditProfileTag(tag: string) {
  const id = `Tag-${tag}-delete`;
  await swipeFullScreen('up', { upStartYPercent: 0.3 });
  await tap(id);
  await sleep(300);
}

export async function updateContactProfile({
  pubky,
  details,
}: {
  pubky: string;
  details: ProfileDetails;
}) {
  await openEditContact(pubky);
  await updateProfileDetails(details);
  await saveEditContact();
}

export async function updateMyProfile(details: ProfileDetails) {
  await openEditProfile();
  await updateProfileDetails(details);
  await saveEditProfile();
}

/**
 * Sets name, notes (bio), adds links and tags in order, then saves.
 *
 * Best used when links/tags are empty (e.g. right after {@link createProfile}) or when only
 * adding; use {@link removeEditProfileLinkAt} / {@link removeEditProfileTag} and {@link saveEditProfile} for removals.
 */
export async function updateProfileDetails(details: ProfileDetails) {
  await replaceText('ProfileEditName', details.name);
  if (driver.isAndroid) {
    // Android exposes the name field with its uppercase visual transformation.
    await expect(elementById('ProfileEditName')).toHaveText(details.name.toUpperCase());
  }
  await confirmInputOnKeyboard();
  await replaceText('ProfileEditBio', details.notes);
  if (driver.isAndroid) {
    await expect(elementById('ProfileEditBio')).toHaveText(details.notes);
  }
  await elementByText('PUBKY').click();

  for (const link of details.links) {
    await tap('ProfileEditAddLink');
    await elementById('AddLinkLabel').waitForDisplayed();
    await typeText('AddLinkLabel', link.label);
    await typeText('AddLinkUrl', link.url);
    await tap('AddLinkSave');
    await sleep(400);
  }

  // Cancel/Save sit over Add Tag until the form is scrolled.
  if (details.tags.length > 0) {
    await swipeFullScreen('up', { upStartYPercent: 0.35 });
  }
  for (const tag of details.tags) {
    await tap('ProfileEditAddTag');
    await elementById('AddTagInput').waitForDisplayed();
    await typeText('AddTagInput', tag);
    await tap('AddTagSave');
    await sleep(400);
  }
}

export async function verifyContactDetails({
  pubky,
  details,
}: {
  pubky: string;
  details: ProfileDetails;
}) {
  await openContacts();
  await elementById(`Contact_${pubky}`).waitForDisplayed();
  await tap(`Contact_${pubky}`);
  await elementById('ContactCopy').waitForDisplayed();
  await verifyProfileDetails(details, { idPrefix: 'ContactView' });
}

export async function verifyMyProfileDetails(expected: ProfileDetails) {
  await openProfile();
  await elementById('ProfileCopy').waitForDisplayed();
  await verifyProfileDetails(expected, { idPrefix: 'ProfileView' });
}

/** The public profile can be readable before its private session is ready. */
export async function waitForAuthenticatedProfileReady(
  phase: 'app restart' | 'wallet restoration' | 'app upgrade',
  {
    startedAt,
    record,
  }: {
    startedAt: number;
    record: (event: string, detail: Record<string, unknown>) => void;
  }
) {
  await openProfile();
  await observeRecovery({
    startedAt,
    probe: async () => {
      const edit = await elementById('ProfileEdit');
      return (await edit.isDisplayed()) && (await edit.isEnabled());
    },
    record: (event, elapsedMs) => record(event, { recoveryPhase: phase, elapsedMs }),
  });
  // Enabled is only the admission signal; prove the real edit form is usable.
  await openEditProfile();
  await doNavigationClose();
}

/**
 * Asserts the profile name (display is uppercase), notes, links by index, and tag chips.
 * Link labels are compared case-insensitively because Android uppercases them.
 */
export async function verifyProfileDetails(
  expected: ProfileDetails,
  { idPrefix = 'ProfileView' }: { idPrefix?: ProfileDetailsIdPrefix } = {}
) {
  await swipeFullScreen('up');

  const nameEl = await elementById(`${idPrefix}Name`);
  await nameEl.waitForDisplayed();
  const nameText = await getAccessibleText(nameEl);
  await expect(normalizeProfileDisplayName(nameText)).toBe(
    normalizeProfileDisplayName(expected.name)
  );

  const notesTrimmed = expected.notes.trim();
  if (notesTrimmed.length > 0) {
    const notesEl = await elementById(`${idPrefix}Notes`);
    await notesEl.waitForDisplayed();
    await expect((await getAccessibleText(notesEl)).trim()).toBe(notesTrimmed);
  }

  for (let i = 0; i < expected.links.length; i++) {
    const link = expected.links[i];
    const labelEl = await elementById(`ProfileLinkLabel_${i}`);
    const valueEl = await elementById(`ProfileLinkValue_${i}`);
    await labelEl.waitForDisplayed();
    await valueEl.waitForDisplayed();
    await expect(normalizeProfileDisplayName(await getAccessibleText(labelEl))).toBe(
      normalizeProfileDisplayName(link.label)
    );
    await expect((await getAccessibleText(valueEl)).trim()).toBe(link.url.trim());
  }

  for (const tag of expected.tags) {
    const tagEl = await elementById(`Tag-${tag}`);
    await tagEl.waitForDisplayed();
  }
}

/**
 * Full happy-path profile creation: PubkyChoice → Create → Pay Contacts → Profile.
 *
 * Assumes the Wallet home screen is visible. Requires a healthy
 * `homegate.staging.pubky.app/ip_verification` endpoint; the Save call
 * may take several seconds while the identity is derived and signed up.
 *
 * @param payContactsOption - When `true` (default), leaves the Pay Contacts “share payment data”
 *   toggle as shipped (on by default). When `false`, taps `PayContactsToggle` once to turn it off before Continue.
 *
 * Returns the wallet-derived pubky string (same as encoded in the profile QR).
 */
export async function createProfile({
  name,
  payContactsOption = true,
}: {
  name: string;
  payContactsOption?: boolean;
}): Promise<{ pubky: string }> {
  await openPubkyChoice();
  await tap('PubkyChoiceCreate');

  // Create Profile focuses the name field and keeps Continue behind the keyboard,
  // so CreateProfileSave is not displayed until the keyboard is dismissed.
  // Android checks for an existing remote profile before showing the form.
  await elementById('CreateProfileUsername').waitForDisplayed({ timeout: 120_000 });
  await typeText('CreateProfileUsername', name);
  if (driver.isIOS && (await driver.isKeyboardShown())) {
    // The form dismisses focus on tap. Return can leave Continue behind the keyboard.
    await elementByText('YOUR PUBKY', 'exact').click();
  } else {
    await confirmInputOnKeyboard();
  }

  const save = await elementById('CreateProfileSave');
  if (!(await save.isDisplayed().catch(() => false))) {
    try {
      await driver.hideKeyboard();
    } catch {
      // Keyboard is already hidden, or this driver cannot hide it.
    }
  }
  await save.waitForDisplayed({ timeout: 15_000 });
  await expect(save).toBeEnabled();
  await tap('CreateProfileSave');

  // Pay Contacts onboarding is shown once after successful signup.
  await elementById('PayContactsContinue').waitForDisplayed({ timeout: 60_000 });
  await sleep(300);
  if (!payContactsOption) {
    await tap('PayContactsToggle');
    await sleep(300);
  }
  await tap('PayContactsContinue');

  // Landed on the user's Profile screen. Both platforms uppercase the name
  // in CenteredProfileHeader (iOS: Text(name.uppercased()); Android: Display→uppercase()).
  // Enabling contact payments can outlast the 30s default while Continue is still spinning.
  await elementById('ProfileEdit').waitForDisplayed({
    timeout: PROFILE_AFTER_PAY_CONTACTS_TIMEOUT_MS,
  });
  await elementById('ProfileCopy').waitForDisplayed();
  await elementById('ProfileShare').waitForDisplayed();
  await elementByText(name.toUpperCase()).waitForDisplayed();

  const pubky = await getUriFromQRCode({ testId: 'ProfileQRCode' });
  console.info('→ Created profile with name:', name, 'and pubky:', pubky);
  return { pubky };
}
