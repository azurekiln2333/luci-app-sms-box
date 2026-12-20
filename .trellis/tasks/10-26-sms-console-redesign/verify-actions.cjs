const assert = require('node:assert/strict');
const { chromium } = require('D:/My2KProjects/cnb2api-panel/web/node_modules/playwright-core');

(async () => {
  const browser = await chromium.launch({headless: true});
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  let checks = 0;
  try {
    await page.goto('http://127.0.0.1:8765/');
    await page.waitForFunction(() => window.__harness?.ready);
    await page.getByRole('button', {name: '加载更多', exact: true}).click();
    await page.waitForFunction(() => window.__view.items.length === 100);
    await page.evaluate(() => window.__harness.runPoll());
    assert.equal(await page.evaluate(() => window.__view.items.length), 100); checks++;
    await page.getByRole('button', {name: '立即同步', exact: true}).click();
    await page.waitForFunction(() => window.__harness.calls.some(call => call.method === 'sync')); checks++;
    const target = await page.evaluate(() => window.__view.items.find(item => item.forward_status === 'failed' && !item.incomplete));
    assert.ok(target);
    await page.evaluate(id => {
      const view = window.__view;
      const row = view.refs.messageList.querySelectorAll('.sms-message')[view.items.findIndex(item => item.id === id)];
      row.querySelector('.sms-message-open').click();
      Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async text => {window.__copiedText = text;}}});
    }, target.id);
    await page.getByRole('button', {name: '复制全文', exact: true}).click();
    await page.waitForFunction(() => typeof window.__copiedText === 'string');
    assert.equal(await page.evaluate(() => window.__copiedText), target.text); checks++;
    await page.getByRole('button', {name: '重试转发', exact: true}).click();
    await page.waitForFunction(id => window.__harness.calls.some(call => call.method === 'retry' && call.params.id === id), target.id);
    await page.waitForFunction(() => window.__view.selected.forward_status === 'pending'); checks++;
    await page.getByRole('button', {name: '移除', exact: true}).click();
    assert.match(await page.locator('.harness-modal').textContent(), /原短信会保留/); checks++;
    await page.getByRole('button', {name: '确认移除', exact: true}).click();
    await page.waitForFunction(id => !window.__view.items.some(item => item.id === id) && window.__view.selected === null, target.id); checks++;
    await page.setViewportSize({width: 390, height: 844});
    await page.locator('.sms-message-open').first().click();
    assert.equal(await page.locator('.sms-app').evaluate(node => node.classList.contains('sms-detail-open')), true);
    await page.getByRole('button', {name: '返回列表', exact: true}).click();
    assert.equal(await page.locator('.sms-app').evaluate(node => node.classList.contains('sms-detail-open')), false); checks++;
    console.log(`Additional UI actions: ${checks} passed (pagination/poll, sync, copy, retry, removal confirmation/removal, mobile back).`);
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
