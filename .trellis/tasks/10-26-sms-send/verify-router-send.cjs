'use strict';

// Authenticated UI checks use read RPCs and browser-only synthetic drafts.
// Block all SMS mutations here; adapter validation is checked separately.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

let playwright;
for (const candidate of [process.env.PLAYWRIGHT_MODULE, 'playwright-core', 'playwright', 'D:/My2KProjects/cnb2api-panel/web/node_modules/playwright-core'].filter(Boolean)) {
	try { playwright = require(candidate); break; } catch (_) {}
}
if (!playwright) throw new Error('Playwright unavailable');

const base = process.env.SMS_ROUTER_URL || 'http://10.0.0.1';
const route = base + '/cgi-bin/luci/admin/services/sms-inbox';
const output = path.resolve('artifacts/device-sms-send');
const result = { resources: [], checks: [], screenshots: [], errors: [], rpc: {}, blocked: [] };
const draftNumber = '+8613800000000';
const draftText = '仅供界面验证，不提交发送。\n中文与 emoji 🙂';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

async function verify(page, label, active) {
	await page.locator('.sms-app').waitFor();
	await page.locator('#sms-' + active + '-tab[aria-selected="true"]').waitFor();
	const report = await page.evaluate(() => {
		const app = document.querySelector('.sms-app');
		const tabs = [...app.querySelectorAll('[role="tab"]')].map(node => ({ id: node.id, selected: node.getAttribute('aria-selected'), tabIndex: node.tabIndex, y: node.getBoundingClientRect().y }));
		const placeholderNodes = [...app.querySelectorAll('.sms-field, .sms-message-summary, .sms-detail-content, .sms-compose-result')].reduce((count, node) => count + [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE && /^(null|undefined)$/.test(child.textContent.trim())).length, 0);
		return {
			placeholderNodes, tabs,
			sidebars: app.querySelectorAll('aside, .sms-console-nav, .sms-sidebar, .sms-smtp-aside').length,
			pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
			openDialogs: app.querySelectorAll('dialog[open]').length,
			visiblePanels: [...app.querySelectorAll('[role="tabpanel"]')].filter(node => !node.hidden).map(node => node.id)
		};
	});
	assert.equal(report.sidebars, 0, label + ': plugin sidebar remains');
	assert.equal(report.placeholderNodes, 0, label + ': native LuCI empty child placeholder');
	assert.deepEqual(report.tabs.map(tab => tab.id), ['sms-inbox-tab', 'sms-send-tab', 'sms-smtp-tab']);
	assert.equal(report.tabs.filter(tab => tab.selected === 'true').length, 1, label + ': invalid selected state');
	assert.equal(report.tabs.filter(tab => tab.tabIndex === 0).length, 1, label + ': invalid roving focus');
	assert.equal(report.tabs.find(tab => tab.selected === 'true').id, 'sms-' + active + '-tab');
	assert.ok(report.tabs.every(tab => Math.abs(tab.y - report.tabs[0].y) < 2), label + ': tabs are not horizontal');
	assert.equal(report.pageOverflow, false, label + ': horizontal overflow');
	assert.equal(report.openDialogs, 0, label + ': unexpected open detail');
	assert.deepEqual(report.visiblePanels, ['sms-' + active + '-panel']);
	result.checks.push({ label, ...report });
}

async function capture(page, name) {
	const file = path.join(output, name + '.png');
	await page.screenshot({ path: file, fullPage: false, mask: [page.locator('.sms-message-sender'), page.locator('.sms-message-preview'), page.locator('.sms-history-row > div'), page.locator('#sms-field-smtp_username, #sms-field-smtp_from, #sms-field-smtp_to, input[type="password"]')], maskColor: '#dce2eb' });
	result.screenshots.push(file);
}

async function assertDraft(page, label) {
	assert.equal(await page.locator('#sms-compose-number').inputValue(), draftNumber);
	assert.equal(await page.locator('#sms-compose-text').inputValue(), draftText);
	assert.ok((await page.locator('#sms-compose-count').textContent()).includes(String(Array.from(draftText).length)));
	result.checks.push({ label, draftPreserved: true, characterCount: Array.from(draftText).length });
}

(async () => {
	assert.ok(process.env.SMS_ROUTER_PASSWORD, 'Router credential required in child environment');
	fs.mkdirSync(output, { recursive: true });
	const browser = await playwright.chromium.launch({ headless: true, args: ['--no-sandbox'] });
	try {
		const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
		const login = await context.request.post(base + '/cgi-bin/luci/', { form: { luci_username: 'root', luci_password: process.env.SMS_ROUTER_PASSWORD }, maxRedirects: 0 });
		assert.ok([200, 302, 303].includes(login.status()), 'LuCI login returned ' + login.status());
		await context.route('**/*', async intercept => {
			let payload;
			try { payload = JSON.parse(intercept.request().postData() || 'null'); } catch (_) {}
			for (const request of Array.isArray(payload) ? payload : payload ? [payload] : []) {
				const params = request.params || [];
				if (request.method !== 'call' || params[1] !== 'luci.sms') continue;
				const method = params[2];
				result.rpc[method] = (result.rpc[method] || 0) + 1;
				if (!['status', 'messages', 'get_settings', 'modems'].includes(method)) {
					result.blocked.push(method);
					await intercept.abort();
					return;
				}
			}
			await intercept.continue();
		});
		for (const [url, local] of [
			['/luci-static/resources/view/sms-inbox.js', 'htdocs/luci-static/resources/view/sms-inbox.js'],
			['/luci-static/resources/sms-inbox/style.css', 'htdocs/luci-static/resources/sms-inbox/style.css']
		]) {
			const response = await context.request.get(base + url);
			assert.equal(response.status(), 200, 'Static resource unavailable: ' + url);
			const servedHash = hash(await response.body());
			assert.equal(servedHash, hash(fs.readFileSync(local)), 'Served resource differs: ' + url);
			result.resources.push({ url, sha256: servedHash });
		}
		const page = await context.newPage();
		page.on('pageerror', error => result.errors.push(error.message));
		await page.goto(route, { waitUntil: 'networkidle' });
		await verify(page, 'desktop default list', 'inbox');
		await capture(page, 'live-desktop-list');
		await page.locator('#sms-send-tab').click();
		await verify(page, 'desktop send tab', 'send');
		assert.equal(new URL(page.url()).hash, '#send');
		assert.equal(await page.locator('#sms-compose-send').isDisabled(), true);
		const choices = await page.locator('#sms-compose-modem option').evaluateAll(options => options.map(option => ({ id: option.value, label: option.textContent })));
		assert.ok(choices.some(choice => choice.id), 'Actual modem choices not loaded');
		result.checks.push({ label: 'genuine modem choices and initially disabled send', choices });
		await page.locator('#sms-compose-number').fill(draftNumber);
		await page.locator('#sms-compose-text').fill(draftText);
		await assertDraft(page, 'compose character count');
		await capture(page, 'live-desktop-send');
		await page.locator('#sms-smtp-tab').click();
		await verify(page, 'desktop mail tab', 'smtp');
		await page.goBack();
		await verify(page, 'browser back returns to send', 'send');
		await assertDraft(page, 'draft retained through tab history');
		await page.locator('#sms-compose-refresh').click();
		await page.waitForFunction(() => !document.getElementById('sms-compose-refresh').disabled);
		await assertDraft(page, 'draft retained through module refresh');
		await page.locator('#sms-send-tab').focus();
		await page.keyboard.press('ArrowRight');
		await verify(page, 'keyboard next opens mail tab', 'smtp');
		await page.keyboard.press('Home');
		await verify(page, 'keyboard Home opens inbox', 'inbox');
		await page.keyboard.press('ArrowRight');
		await verify(page, 'keyboard next opens send tab', 'send');
		await assertDraft(page, 'draft retained through keyboard navigation');
		await page.setViewportSize({ width: 390, height: 844 });
		await verify(page, 'mobile send tab', 'send');
		await capture(page, 'live-mobile-send');
		await page.locator('#sms-compose-send').evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
		const action = await page.locator('#sms-compose-send').evaluate(button => {
			const box = button.getBoundingClientRect();
			const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
			return { reachable: button.contains(target), box: box.toJSON(), target: target ? { tag: target.tagName, className: target.getAttribute('class') } : null };
		});
		result.checks.push({ label: 'mobile send action reachable', ...action });
		await capture(page, 'live-mobile-send-action');
		assert.equal(action.reachable, true, 'Mobile send button obscured: ' + JSON.stringify(action));
		// Reload to exercise a fresh document at #send. Navigating to the same
		// fragment correctly preserves the existing compose draft.
		await page.reload({ waitUntil: 'networkidle' });
		await verify(page, 'send deep link', 'send');
		assert.equal(await page.locator('#sms-compose-send').isDisabled(), true);
		await page.locator('#sms-smtp-tab').click();
		await verify(page, 'mobile mail remains available', 'smtp');
		await capture(page, 'live-mobile-mail');
		await page.locator('#sms-inbox-tab').click();
		await verify(page, 'mobile inbox remains available', 'inbox');
		assert.deepEqual(result.errors, [], 'Live page JavaScript errors');
		assert.deepEqual(result.blocked, [], 'Unexpected mutation attempted by UI');
		assert.ok(result.rpc.modems > 0, 'Native module read RPC not observed');
		await context.close();
	} finally {
		await browser.close();
		fs.writeFileSync(path.join(output, 'live-browser-checks.json'), JSON.stringify(result, null, 2) + '\n');
	}
	console.log(JSON.stringify({ checks: result.checks.length, screenshots: result.screenshots.length, errors: result.errors.length, realSends: 0 }));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
