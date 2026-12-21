import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitForBackup } from '../helpers/actions.ts';

test('a late AllSynced can pass the upgrade wait but a missing backup still fails', async (t) => {
  const previous = { browser: globalThis.browser, driver: globalThis.driver, $: globalThis.$ };
  t.after(() => {
    Object.assign(globalThis, previous);
  });
  let readyAt = 120_000;
  let elapsed = 0;
  const clicks: string[] = [];
  Object.assign(globalThis, {
    driver: { isAndroid: true },
    browser: {
      pause: async () => {},
      waitUntil: async (probe: () => Promise<boolean>) => assert.ok(await probe()),
    },
    $: (selector: string) => {
      const id = selector.split('"')[1];
      return {
        isDisplayed: async () => id === 'HeaderMenu',
        click: async () => clicks.push(id),
        waitForDisplayed: async ({ timeout = 30_000 } = {}) => {
          if (id !== 'AllSynced') return;
          elapsed = Math.min(readyAt, elapsed + timeout);
          if (elapsed < readyAt) throw new Error('AllSynced missing');
        },
      };
    },
  });
  await assert.rejects(waitForBackup(), /AllSynced missing/);
  assert.equal(elapsed, 90_000);
  elapsed = 0;
  await waitForBackup({ retryTimeoutMs: 270_000 });
  assert.equal(elapsed, readyAt);
  assert.equal(clicks.at(-1), 'DrawerWallet');
  readyAt = Infinity;
  elapsed = 0;
  await assert.rejects(waitForBackup({ retryTimeoutMs: 270_000 }), /AllSynced missing/);
  assert.equal(elapsed, 300_000);
  assert.equal(clicks.at(-1), 'BackupSettings');
});

test('ordinary runs with a non-migration .env keep device diagnostics', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ordinary-wrapper-'));
  try {
    fs.writeFileSync(path.join(root, '.env'), 'BACKEND=regtest\n');
    for (const verbose of [{}, { DOTENV_CONFIG_DEBUG: 'true' }, { DOTENV_CONFIG_QUIET: 'false' }]) {
      const result = spawnSync(
        'bash',
        [
          '-euc',
          'source "$0"; echo "${MIGRATION_DIAGNOSTICS:-ordinary}"',
          path.resolve('scripts/migration-diagnostics.sh'),
          '--mochaOpts.grep',
          '@backup',
        ],
        { cwd: root, env: { PATH: process.env.PATH, ...verbose }, encoding: 'utf8' }
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), 'ordinary');
    }
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('only an isolated native job outside Pubky restore can retain device logs', () => {
  const mode = (...args: string[]) => {
    const result = spawnSync(
      'bash',
      [
        '-euc',
        'source scripts/migration-diagnostics.sh; echo "$MIGRATION_DIAGNOSTICS"',
        'bash',
        ...args,
      ],
      { env: { ...process.env, PREVIOUS_NATIVE_APP_PATH: 'fixture' }, encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  for (const tag of ['native_upgrade', 'native_restore', 'native_pubky_upgrade']) {
    assert.equal(mode('--mochaOpts.grep', '@migration_' + tag), 'isolated');
  }
  assert.equal(
    mode('--mochaOpts.grep', '@migration_native_pubky_upgrade', '--mochaOpts.invert'),
    'private'
  );
});

for (const platform of ['android', 'ios']) {
  for (const source of ['environment', '.env', '.env.custom', 'nested']) {
    test(`mixed ${platform} migrations from ${source} skip device logs for the entire run`, () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-wrapper-'));
      try {
        const wrapper = `ci_run_${platform}.sh`;
        fs.copyFileSync(path.resolve(wrapper), path.join(root, wrapper));
        fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
        const cwd = source === 'nested' ? path.join(root, 'test') : root;
        fs.mkdirSync(cwd, { recursive: true });
        if (source !== 'environment') {
          fs.writeFileSync(
            path.join(root, source === 'nested' ? '.env' : source),
            'export PREVIOUS_NATIVE_APP_PATH="synthetic fixture"\n'
          );
        }
        const stub = (name: string, script: string) =>
          fs.writeFileSync(path.join(root, name), '#!/bin/bash\n' + script, { mode: 0o755 });
        stub(
          'npm',
          '[[ . -ef "$FIXTURE_ROOT" ]] || exit 1; echo "$MIGRATION_DIAGNOSTICS $*"; exit 42'
        );
        stub(
          'adb',
          'if [[ "$1" == reverse ]]; then echo "$*" >> ports; exit 0; fi; echo adb >> device-logs; exit 1'
        );
        stub(
          'xcrun',
          `case "$*" in
        "simctl list devices "*) echo "    Fixture (test-id) (Booted)" ;;
        *) echo xcrun >> device-logs; exit 1 ;;
      esac`
        );
        stub('python3', 'echo python >> device-logs; exit 1');
        for (const args of [
          ['--mochaOpts.grep', '@lnurl_1'],
          ['--mochaOpts.grep', '@migration'],
          ['--mochaOpts.grep', '@migration_native'],
          ['--spec', './test/specs/migration-pubky.e2e.ts'],
          ['--mochaOpts.grep', '@migration_native_pubky'],
          ['--mochaOpts.grep', '@migration_native_pubky_restore'],
          ['--mochaOpts.grep', 'restore|upgrade'],
          [],
        ]) {
          const run = spawnSync('bash', [path.relative(cwd, path.join(root, wrapper)), ...args], {
            cwd,
            env: {
              PATH: root + ':' + process.env.PATH,
              FIXTURE_ROOT: root,
              BACKEND: args.includes('@lnurl_1') ? 'local' : 'regtest',
              SIMULATOR_NAME: 'Fixture',
              PREVIOUS_NATIVE_APP_PATH: source === 'environment' ? 'fixture' : undefined,
              DOTENV_CONFIG_PATH: source === '.env.custom' ? source : undefined,
            },
            encoding: 'utf8',
            timeout: 5000,
          });
          assert.equal(run.status, 42, run.stderr);
          assert.equal(
            run.stdout.trim(),
            `private run e2e:${platform} -- ${args.join(' ')}`.trim()
          );
          assert.deepEqual(fs.readdirSync(path.join(root, 'artifacts')), []);
          assert.equal(fs.existsSync(path.join(root, 'device-logs')), false);
          assert.equal(fs.existsSync(path.join(cwd, 'device-logs')), false);
          if (platform === 'android' && args.includes('@lnurl_1')) {
            const ports = fs.readFileSync(path.join(root, 'ports'), 'utf8').trim().split('\n');
            assert.deepEqual(
              ports,
              [60001, 9735, 30001, 6288, 21325].map((port) => `reverse tcp:${port} tcp:${port}`)
            );
          }
        }
      } finally {
        fs.rmSync(root, { force: true, recursive: true });
      }
    });
  }

  test(`Pubky restore keeps ${platform} recovery inputs out of CI diagnostics`, () => {
    // Load the launcher and worker config with the same environment as an isolated job.
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '-e',
        `
          const assert = require('node:assert/strict');
          const { config } = require('./wdio.conf.ts');
          const { pasteIOSText } = require('./test/helpers/actions.ts');
          const payload = 'synthetic-recovery-input';
          const test = { title: '@migration_native_pubky_restore - example' };
          const error = new Error(payload);
          (async () => {
            assert.equal(config.logLevel, 'silent');
            assert.equal(config.services[0][1].args.log, undefined);
            if (process.env.PLATFORM === 'ios') assert.notEqual(config.port, 4723);
            // No media commands should run, including on failure with forced capture.
            await config.beforeTest(test, {});
            await config.afterTest(test, {}, { error });
            // A failed restore can leave the recovery screen visible to the next test.
            const next = { title: '@migration_native_pubky_upgrade - example' };
            assert.equal(config.mochaOpts.rootHooks, undefined);
            config.beforeHook({}, {});
            await config.beforeTest(next, {});
            await config.afterTest(next, {}, { error });
            config.afterHook({}, {}, { error });
            global.driver = { isIOS: true, execute: async () => { throw error; } };
            await pasteIOSText('Word-0', payload, async () => {});
            let clipboard = '';
            global.driver.execute = async (command, { content }) => {
              assert.equal(command, 'mobile: setPasteboard');
              clipboard = content;
            };
            global.browser = { pause: async () => {} };
            global.$ = () => ({
              waitForDisplayed: async () => assert.equal(clipboard, payload),
              click: async () => {},
            });
            await pasteIOSText('Word-0', payload);
            assert.equal(clipboard, '');
            global.$ = () => ({ waitForDisplayed: async () => { throw error; } });
            await assert.rejects(pasteIOSText('Word-0', payload), error);
            assert.equal(clipboard, '');
          })().catch(() => process.exit(1));
        `,
      ],
      {
        env: {
          ...process.env,
          CI: 'true',
          PLATFORM: platform,
          APPIUM_PORT: undefined,
          PREVIOUS_NATIVE_APP_PATH: 'fixture',
          MIGRATION_DIAGNOSTICS: undefined,
          RECORD_VIDEO: 'true',
          SAVE_DIAGNOSTICS: 'true',
        },
        encoding: 'utf8',
      }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /pasteboard unavailable/);
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic-recovery-input/);
  });
}
