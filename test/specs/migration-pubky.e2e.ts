import { getSeed, getUriFromQRCode, waitForBackup, waitForWalletHome } from '../helpers/actions';
import { STAGING_TEST_CONTACTS } from '../helpers/fixtures';
import { installNativeMigrationTarget, startNativeMigration } from '../helpers/native-migration';
import { openProfile } from '../helpers/navigation';
import {
  addContact,
  createProfile,
  verifyContactRowDisplayed,
  verifyProfileDetails,
  verifyPubkyString,
  waitForAuthenticatedProfileReady,
} from '../helpers/profile';
import { launchFreshApp } from '../helpers/setup';
import { ciIt } from '../helpers/suite';

const [first, second] = STAGING_TEST_CONTACTS;

async function verifyMigratedProfile(
  phase: 'app upgrade' | 'wallet restoration' | 'app restart',
  pubky: string,
  name: string
) {
  await waitForAuthenticatedProfileReady(phase, {
    startedAt: performance.now(),
    record: (event, details) => console.info('Pubky migration', event, details),
  });
  await openProfile();
  const key = await getUriFromQRCode({ testId: 'ProfileQRCode' });
  await expect(key.trim()).toBe(pubky.trim());
  await verifyProfileDetails({ name, notes: '', links: [], tags: [] });
  await verifyContactRowDisplayed(first.pubky);
  await verifyContactRowDisplayed(second.pubky);
  console.info(`Pubky migration verified after ${phase}`);
}

describe('Native Pubky migration', function () {
  // Allow for two bounded private-session recovery checks and source setup.
  this.timeout(30 * 60_000);

  for (const method of ['restore', 'upgrade'] as const) {
    ciIt(
      `@migration_native_pubky_${method} - Pubky profile and contacts survive native ${method}`,
      async () => {
        await startNativeMigration(method);
        const name = 'Migration Alice';
        const { pubky } = await createProfile({ name });
        await verifyPubkyString(pubky);
        await addContact({ pubky: first.pubky, firstContact: true });
        await verifyContactRowDisplayed(first.pubky);
        await addContact({ pubky: second.pubky });
        await verifyContactRowDisplayed(second.pubky);
        await verifyContactRowDisplayed(first.pubky);

        // WebDriver errors around reveal and paste can include command arguments.
        const seed =
          method === 'restore'
            ? await getSeed().catch(() => {
                throw new Error('Could not read the previous wallet recovery phrase');
              })
            : undefined;

        // Android 3.2.0 keeps scheduling wallet and settings backups after adding
        // contacts. Allow five minutes total for every category to be synced at once.
        await waitForBackup(driver.isAndroid ? { retryTimeoutMs: 270_000 } : undefined);

        if (method === 'restore') {
          await installNativeMigrationTarget('restore', seed).catch(() => {
            throw new Error('Clean installation or Pubky wallet restore failed');
          });
        } else {
          await installNativeMigrationTarget('upgrade');
        }
        const phase = method === 'restore' ? 'wallet restoration' : 'app upgrade';
        await verifyMigratedProfile(phase, pubky, name);

        await launchFreshApp();
        await waitForWalletHome({ timeout: 180_000 });
        await verifyMigratedProfile('app restart', pubky, name);
      }
    );
  }
});
