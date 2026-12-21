import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

for (const platform of ['android', 'ios']) {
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
