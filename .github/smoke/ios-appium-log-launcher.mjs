import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import logger from '@wdio/logger';
import { launcher } from '@wdio/appium-service';

const imported = await import('./wdio.conf.ts');
const { config } = imported.default ?? imported;
logger.setLogLevelsConfig(config.logLevels, config.logLevel);
const [, options] = config.services[0];
const appium = new launcher(options, config.capabilities, config);
await appium.onPrepare();
try {
  const response = await fetch(`http://127.0.0.1:${config.port}/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      capabilities: {
        alwaysMatch: {
          platformName: 'iOS',
          'appium:automationName': 'XCUITest',
          'appium:platformVersion': '26.5',
          'appium:iosLogSmokeUnrecognized': true,
          'appium:processArguments': { args: 'not-an-array' },
        },
      },
    }),
  });
  const result = await response.json();
  assert.equal(response.ok, false);
  assert.match(result.value.message, /processArguments\.args must be an array of strings/);
  const marker = 'processArguments.args must be an array of strings';
  const logfile = options.args.log;
  for (let attempt = 0; attempt < 30; attempt++) {
    const file = await fs.readFile(logfile, 'utf8');
    if (file.includes(marker)) {
      assert.match(file, /iosLogSmokeUnrecognized/);
      assert.match(file, /Appium REST http interface listener started/);
      assert.match(file, /\[HTTP\] --> POST \/session/);
      logger('webdriver').warn('smoke-webdriver-warning');
      break;
    }
    if (attempt === 29) throw new Error('Expected Appium warning and error in ' + logfile);
    await setTimeout(100);
  }
} finally {
  await appium.onComplete();
}
