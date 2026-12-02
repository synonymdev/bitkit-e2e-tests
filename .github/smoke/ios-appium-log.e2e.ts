import assert from 'node:assert/strict';

import logger from '@wdio/logger';

describe('iOS Appium log smoke', () => {
  it('starts a real XCUITest session and reads the Settings hierarchy', async () => {
    const source = await browser.getPageSource();
    assert.match(source, /XCUIElementTypeApplication/);
    logger('webdriver').warn('smoke-webdriver-warning');
  });
});
