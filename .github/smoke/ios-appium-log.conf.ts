import { config as shared } from './wdio.conf';

export const config: WebdriverIO.Config = {
  ...shared,
  connectionRetryCount: 0,
  connectionRetryTimeout: 210_000,
  specs: ['./.github/smoke/ios-appium-log.e2e.ts'],
  capabilities: [
    {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': process.env.SIMULATOR_NAME,
      'appium:platformVersion': process.env.SIMULATOR_OS_VERSION,
      'appium:udid': process.env.SIMULATOR_UDID,
      'appium:autoLaunch': false,
      'appium:noReset': true,
      'appium:iosLogSmokeUnrecognized': true,
      'appium:wdaLaunchTimeout': 180_000,
      'appium:wdaStartupRetries': 1,
    } as WebdriverIO.Config['capabilities'][number],
  ],
  before() {},
};
