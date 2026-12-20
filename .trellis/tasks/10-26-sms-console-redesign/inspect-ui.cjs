const { chromium } = require('D:/My2KProjects/cnb2api-panel/web/node_modules/playwright-core');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  let browser;
  for (const launch of [{}, { channel: 'msedge' }, { channel: 'chrome' }]) {
    try { browser = await chromium.launch({ headless: true, ...launch }); break; } catch (_) {}
  }
  if (!browser) throw new Error('No installed Chromium browser');
  const folder = path.resolve('artifacts/ui-redesign');
  fs.mkdirSync(folder, { recursive: true });
  const results = [];
  try {
    for (const width of [1440, 1024, 768, 390, 360]) {
      const context = await browser.newContext({viewport: {width, height: 900}, locale: 'zh-CN', timezoneId: 'Asia/Shanghai'});
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto('http://127.0.0.1:8765/');
      await page.waitForFunction(() => window.__harness?.ready);
      await page.evaluate(() => document.fonts.ready);
      for (const screen of ['inbox', 'detail', 'smtp']) {
        if (screen === 'detail') await page.locator('.sms-message-open').first().click();
        if (screen === 'smtp') await page.getByRole('tab', {name: '邮件转发'}).click();
        const info = await page.evaluate(() => ({
          pageWidth: document.documentElement.clientWidth,
          contentWidth: document.documentElement.scrollWidth,
          app: document.querySelector('.sms-app').getBoundingClientRect().toJSON(),
          sidebar: document.querySelector('.sms-console-nav').getBoundingClientRect().toJSON(),
          primary: getComputedStyle(document.querySelector('.sms-app')).getPropertyValue('--sms-primary'),
          failedImages: [...document.images].filter(image => !image.complete || !image.naturalWidth).length,
        }));
        if ([1440, 390].includes(width)) await page.screenshot({path: path.join(folder, `qa-${width}-${screen}.png`), fullPage: true});
        results.push({width, screen, ...info, errors});
      }
      await context.close();
    }
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(folder, 'qa-layout.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
  if (results.some(result => result.contentWidth > result.pageWidth || result.errors.length || result.failedImages)) process.exitCode = 1;
})().catch(error => {console.error(error); process.exitCode = 1;});
