import logger from '@wdio/logger';

import { config as shared } from './wdio.conf';

export const config: WebdriverIO.Config = {
  ...shared,
  specs: ['./.github/smoke/ios-appium-log.e2e.ts'],
  capabilities: [
    {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:udid': process.env.SIMULATOR_UDID,
      'appium:bundleId': 'com.apple.Preferences',
      'appium:iosLogSmokeUnrecognized': true,
      'appium:wdaLaunchTimeout': 180_000,
      'appium:wdaStartupRetries': 1,
    } as WebdriverIO.Config['capabilities'][number],
  ],
  onPrepare() {
    logger('@wdio/appium-service').warn('smoke-service-warning');
  },
  before() {},
};
