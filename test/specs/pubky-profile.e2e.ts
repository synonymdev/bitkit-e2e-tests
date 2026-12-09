import { startPubkyRecoveryEvidence } from '../helpers/pubky-recovery-evidence';
import {
  completeOnboarding,
  doNavigationClose,
  dragOnElement,
  elementById,
  elementByText,
  enterAddress,
  enterAddressViaScanPrompt,
  expectText,
  getSeed,
  restoreWallet,
  sleep,
  swipeFullScreen,
  tap,
  waitForBackup,
} from '../helpers/actions';
import { STAGING_TEST_CONTACTS } from '../helpers/fixtures';
import { openContacts, openProfile } from '../helpers/navigation';
import {
  addContact,
  ADD_CONTACT_INVALID_KEY_MESSAGE_SNIPPET,
  ADD_CONTACT_OWN_PUBKY_MESSAGE_SNIPPET,
  createProfile,
  deleteContact,
  deleteProfile,
  openEditProfile,
  readPubkyFromProfileCopy,
  removeEditProfileLinkAt,
  removeEditProfileTag,
  saveEditProfile,
  updateMyProfile,
  updateContactProfile,
  type ProfileDetails,
  verifyContactRowDisplayed,
  verifyContactRowNotDisplayed,
  verifyMyProfileDetails,
  waitForAuthenticatedProfileReady,
  verifyPubkyString,
  verifyContactDetails,
  verifyAddContactRoute,
} from '../helpers/profile';
import { launchFreshApp, reinstallApp } from '../helpers/setup';
import { ciIt } from '../helpers/suite';

async function dismissAddContactValidationSheet() {
  if (driver.isIOS) {
    await dragOnElement('Sheet Grabber', 'down', 0.4);
    await elementById('AddContactPubkyField').waitForDisplayed({ reverse: true });
    return;
  }
  await swipeFullScreen('down');
}

// Covers scenarios from docs/pubky-profile-manual-e2e.md.
// Each test reinstalls + onboards so any single test can be run in isolation
// (e.g. `--mochaOpts.grep "@pubky_profile_2"` or `"@pubky_profile_3"`).
describe('@pubky @pubky_profile @pubky_staging, @staging - Pubky profile', () => {
  beforeEach(async () => {
    await reinstallApp();
    await completeOnboarding();
  });

  // Section A: with no profile, every entry point must funnel into the choice screen.
  describe('Gating (no profile)', () => {
    ciIt('@pubky_profile_1 - Contacts/profile entry points lead to choice screen', async () => {
      // Header profile button → ProfileIntro → PubkyChoice
      await tap('ProfileButton');
      await elementById('ProfileIntro').waitForDisplayed();
      await tap('ProfileIntro-button');
      await elementById('PubkyChoiceCreate').waitForDisplayed();

      await doNavigationClose();

      // Drawer → Contacts → ContactsIntro → PubkyChoice
      // (profile intro already dismissed above, so contacts intro skips it)
      await openContacts();
      await elementById('ContactsIntro').waitForDisplayed();
      await tap('ContactsIntro-button');
      await elementById('PubkyChoiceCreate').waitForDisplayed();

      await sleep(500);
      await doNavigationClose();

      // Drawer → Profile → straight into PubkyChoice
      await openProfile();
      await elementById('PubkyChoiceCreate').waitForDisplayed();
    });
  });

  // Section B (charter): create profile, copy pubky, edit, add contact, persistence (relaunch + restore),
  // remove link+tag, delete profile, recreate.
  // @pubky_profile_2 — create → copy → update → add staging contact → relaunch/restore (profile + contact) →
  // remove link+tag → delete profile → create → same pubky.
  describe('Profile - create, edit, delete', function () {
    // Two bounded seven-minute recovery observations plus the existing journey.
    this.timeout(30 * 60_000);
    ciIt(
      '@pubky_profile_2 - Profile and contact persist; delete and recreate same pubky',
      async () => {
        const evidence = startPubkyRecoveryEvidence();
        try {
          const [stagingContact] = STAGING_TEST_CONTACTS;

          evidence.mark('profile-creation-start');
          // create profile and verify pubky and details
          const { pubky } = await createProfile({ name: 'Alice' });
          await verifyPubkyString(pubky);
          const copiedPubky = await readPubkyFromProfileCopy(pubky);
          await expect(copiedPubky).toBe(pubky.trim());

          // update profile and verify details
          const details = {
            name: 'Bob',
            notes: 'Notes for E2E',
            links: [{ label: 'Website', url: 'https://example.org' }],
            tags: ['cypherpunk'],
          };
          await updateMyProfile(details);
          await verifyMyProfileDetails(details);

          await addContact({ pubky: stagingContact.pubky, firstContact: true });
          await verifyContactRowDisplayed(stagingContact.pubky);
          // Allow the saved contact to settle before terminating the app.
          await sleep(5000);

          // restart app and verify profile, pubky, and contact
          evidence.snapshot('before-restart');
          evidence.mark('app-restart-start');
          const restartStartedAt = performance.now();
          await launchFreshApp(5000);
          await waitForAuthenticatedProfileReady('app restart', {
            startedAt: restartStartedAt,
            record: evidence.mark,
          });
          await verifyMyProfileDetails(details);
          await expect((await readPubkyFromProfileCopy(pubky)).trim()).toBe(pubky.trim());
          evidence.snapshot('after-restart');
          await verifyContactRowDisplayed(stagingContact.pubky);

          // restore wallet and verify profile, pubky, and contact
          const seed = await getSeed();
          try {
            await waitForBackup();
          } catch (error) {
            console.warn('waitForBackup failed, continuing with restore...');
            console.warn(error);
          }
          evidence.snapshot('before-restore');
          evidence.mark('wallet-restoration-start');
          const restoreStartedAt = performance.now();
          await restoreWallet(seed);
          await waitForAuthenticatedProfileReady('wallet restoration', {
            startedAt: restoreStartedAt,
            record: evidence.mark,
          });
          await verifyMyProfileDetails(details);
          await expect((await readPubkyFromProfileCopy(pubky)).trim()).toBe(pubky.trim());
          evidence.snapshot('after-restore');
          await verifyContactRowDisplayed(stagingContact.pubky);

          // remove link and tag and update profile and verify profile details
          await openEditProfile();
          await removeEditProfileLinkAt(0);
          await removeEditProfileTag('cypherpunk');
          await saveEditProfile();
          const detailsAfterRemovals: ProfileDetails = {
            name: 'Bob',
            notes: 'Notes for E2E',
            links: [],
            tags: [],
          };
          await verifyMyProfileDetails(detailsAfterRemovals);

          // delete profile and create new profile and verify pubky
          await deleteProfile();
          const { pubky: pubkyAfterRecreate } = await createProfile({ name: 'Alice2' });
          await expect(pubkyAfterRecreate.trim()).toBe(pubky.trim());
        } finally {
          await evidence.finish();
        }
      }
    );
  });

  // Section B.4: invalid pubky + self-add, then add + delete contacts.
  describe('Contacts - add, delete, edit', () => {
    ciIt(
      '@pubky_profile_3 - Cannot add invalid or self pubky; can add/delete valid contacts',
      async () => {
        const { pubky } = await createProfile({ name: 'Contact Validation Professor' });
        const [firstStagingContact] = STAGING_TEST_CONTACTS;

        // invalid pubky
        const invalidPubky = 'pubkyinvalid';
        await addContact({ pubky: invalidPubky, firstContact: true, save: false });
        await expect(elementById('AddContactAdd')).toBeDisabled();
        await elementByText(ADD_CONTACT_INVALID_KEY_MESSAGE_SNIPPET, 'contains').waitForDisplayed();
        await dismissAddContactValidationSheet();

        // self-add
        await addContact({ pubky: pubky, firstContact: false, save: false });
        await expect(elementById('AddContactAdd')).toBeDisabled();
        await elementByText(ADD_CONTACT_OWN_PUBKY_MESSAGE_SNIPPET, 'contains').waitForDisplayed();
        await dismissAddContactValidationSheet();

        await doNavigationClose();

        // route unsaved pubky from Send → Enter manually
        await enterAddress(firstStagingContact.pubky, { acceptCameraPermission: true });
        await verifyAddContactRoute(firstStagingContact.pubky, {
          ableToPay: firstStagingContact.ableToPay,
        });
        await doNavigationClose();

        // route unsaved pubky from QR scanner prompt
        await enterAddressViaScanPrompt(firstStagingContact.pubky, {
          acceptCameraPermission: false,
        });
        await verifyAddContactRoute(firstStagingContact.pubky, {
          ableToPay: firstStagingContact.ableToPay,
        });
        await doNavigationClose();

        // add valid contacts
        for (const [i, stagingContact] of STAGING_TEST_CONTACTS.entries()) {
          await addContact({ pubky: stagingContact.pubky, firstContact: i === 0 });
          await verifyContactRowDisplayed(stagingContact.pubky);
          await expectText(stagingContact.name);
        }

        // try add duplicate contact
        // await addContact({ pubky: STAGING_TEST_CONTACTS[0].pubky, firstContact: false });
        // await expect(elementById('AddContactAdd')).toBeDisabled();
        // await elementByText(ADD_CONTACT_DUPLICATE_CONTACT_MESSAGE_SNIPPET, 'contains').waitForDisplayed();
        // await swipeFullScreen('down');

        // delete contacts
        for (const c of STAGING_TEST_CONTACTS) {
          await deleteContact(c.pubky);
          await verifyContactRowNotDisplayed(c.pubky);
        }
      }
    );

    ciIt(
      '@pubky_profile_4 - Editing wallet A contact on wallet B does not change wallet A profile',
      async () => {
        const detailsA: ProfileDetails = {
          name: 'Alice Wallet A',
          notes: 'Wallet A original notes',
          links: [{ label: 'A Website', url: 'https://a.example.org' }],
          tags: ['wallet-a-tag'],
        };

        // Wallet A: create and customize profile, then capture seed.
        console.log('Wallet A: create and customize profile, then capture seed.');
        const { pubky: pubkyA } = await createProfile({ name: 'Alice Wallet A' });
        await updateMyProfile(detailsA);
        await verifyMyProfileDetails(detailsA);
        const seedA = await getSeed();

        // Wallet B: fresh install + onboarding, create profile, then add wallet A as contact.
        console.log(
          'Wallet B: fresh install + onboarding, create profile, then add wallet A as contact.'
        );
        await reinstallApp();
        await completeOnboarding();
        await createProfile({ name: 'Bob Wallet B' });

        await addContact({ pubky: pubkyA, firstContact: true });
        await verifyContactRowDisplayed(pubkyA);

        // Wallet B: edit wallet A contact.
        const detailsAUpdated: ProfileDetails = {
          name: 'Alice Edited On B',
          notes: 'Edited from wallet B',
          links: [],
          tags: [],
        };
        await updateContactProfile({ pubky: pubkyA, details: detailsAUpdated });
        await verifyContactDetails({ pubky: pubkyA, details: detailsAUpdated });

        // Restore wallet A and verify wallet A profile is unchanged by wallet B contact edits.
        console.log(
          'Wallet A: restore wallet A and verify wallet A profile is unchanged by wallet B contact edits.'
        );
        await restoreWallet(seedA);
        await verifyMyProfileDetails(detailsA);
      }
    );
  });

  // Scanner signup from #1224 / #724. Same @pubky_profile suite; needs BACKEND=regtest
  // (staging Homegate). Send/manual ignores pubkyauth:// — only the home scanner handles it.
  // Ring QR (`pubkyring://signup`) and Import-with-Ring stay manual (charter C).
  describe('Scanner signup (no Ring)', () => {
    ciIt(
      '@pubky_profile_5 - After profile, home scanner signup says already signed in',
      async () => {
        const directSignupUrl =
          'pubkyauth://direct_signup?hs=ufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy';

        await createProfile({ name: 'Signup Scanner' });
        await doNavigationClose();

        await enterAddressViaScanPrompt(directSignupUrl, { acceptCameraPermission: true });
        await elementByText('Already signed in', 'exact').waitForDisplayed({ timeout: 15_000 });
        await expect(elementById('CreateProfileUsername')).not.toBeDisplayed();
        await expect(elementById('PubkyAuthAuthorize')).not.toBeDisplayed();
      }
    );
  });
});
