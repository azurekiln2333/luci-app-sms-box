'use strict';

// Authenticated, read-only UI verification. Credentials only come from the
// child process environment; no message is opened or changed and no mail sent.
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
const output = path.resolve('artifacts/device-tabs-compat');
const result = { resources: [], checks: [], screenshots: [], errors: [] };

async function verify(page, label, active) {
	await page.locator('.sms-app').waitFor();
	const report = await page.evaluate(() => {
		const app = document.querySelector('.sms-app');
		const tabs = [...app.querySelectorAll('[role="tab"]')].map(node => ({ id: node.id, selected: node.getAttribute('aria-selected'), box: node.getBoundingClientRect().toJSON() }));
		const list = app.querySelector('.sms-message-list');
		const placeholderNodes = [...app.querySelectorAll('.sms-field, .sms-message-summary, .sms-detail-content')].reduce((count, node) => count + [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE && /^(null|undefined)$/.test(child.textContent.trim())).length, 0);
		return {
			placeholderNodes,
			sidebars: app.querySelectorAll('aside, .sms-console-nav, .sms-sidebar, .sms-smtp-aside').length,
			tabs,
			pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
			listVisible: !!list && list.getBoundingClientRect().height > 0,
			listWidth: list ? list.getBoundingClientRect().width : 0,
			appWidth: app.getBoundingClientRect().width,
			openDialogs: app.querySelectorAll('dialog[open]').length
		};
	});
	assert.equal(report.sidebars, 0, label + ': plugin sidebar remains');
	assert.equal(report.placeholderNodes, 0, label + ': native LuCI rendered an empty child as text');
	assert.equal(report.tabs.length, 2, label + ': expected one two-tab strip');
	assert.equal(report.tabs.filter(tab => tab.selected === 'true').length, 1, label + ': invalid selected state');
	assert.equal(report.tabs.find(tab => tab.selected === 'true').id, 'sms-' + active + '-tab', label + ': incorrect panel');
	assert.ok(Math.abs(report.tabs[0].box.y - report.tabs[1].box.y) < 2, label + ': tabs are not horizontal');
	assert.equal(report.pageOverflow, false, label + ': horizontal overflow');
	assert.equal(report.openDialogs, 0, label + ': detail should start closed');
	if (active === 'inbox') {
		assert.equal(report.listVisible, true, label + ': default list missing');
		assert.ok(report.listWidth > report.appWidth * 0.85, label + ': list does not use the main width');
	}
	result.checks.push({ label, ...report });
}

async function capture(page, name) {
	const file = path.join(output, name + '.png');
	await page.screenshot({ path: file, fullPage: false, mask: [page.locator('.sms-message-sender'), page.locator('.sms-message-preview'), page.locator('.sms-history-row > div'), page.locator('#sms-field-smtp_username, #sms-field-smtp_from, #sms-field-smtp_to, input[type="password"]')], maskColor: '#dce2eb' });
	result.screenshots.push(file);
}

(async () => {
	assert.ok(process.env.SMS_ROUTER_PASSWORD, 'Router credential is required in the child environment');
	fs.mkdirSync(output, { recursive: true });
	const browser = await playwright.chromium.launch({ headless: true, args: ['--no-sandbox'] });
	try {
		const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
		const login = await context.request.post(base + '/cgi-bin/luci/', { form: { luci_username: 'root', luci_password: process.env.SMS_ROUTER_PASSWORD }, maxRedirects: 0 });
		assert.ok([200, 302, 303].includes(login.status()), 'LuCI login returned ' + login.status());
		for (const [url, local] of [
			['/luci-static/resources/view/sms-inbox.js', 'htdocs/luci-static/resources/view/sms-inbox.js'],
			['/luci-static/resources/sms-inbox/style.css', 'htdocs/luci-static/resources/sms-inbox/style.css']
		]) {
			const response = await context.request.get(base + url);
			assert.equal(response.status(), 200, 'Static resource unavailable: ' + url);
			const servedHash = crypto.createHash('sha256').update(await response.body()).digest('hex');
			assert.equal(servedHash, crypto.createHash('sha256').update(fs.readFileSync(local)).digest('hex'), 'Served resource differs: ' + url);
			result.resources.push({ url, sha256: servedHash });
		}
		const page = await context.newPage();
		page.on('pageerror', error => result.errors.push(error.message));
		await page.goto(route, { waitUntil: 'networkidle' });
		const nativeDom = await page.evaluate(() => ({ E: typeof window.E === 'function' ? window.E.toString() : null, create: window.L && window.L.dom ? window.L.dom.create.toString() : null, append: window.L && window.L.dom ? window.L.dom.append.toString() : null }));
		fs.writeFileSync(path.join(output, 'native-dom.json'), JSON.stringify(nativeDom, null, 2) + '\n');
		await verify(page, 'desktop default list', 'inbox');
		await capture(page, 'live-desktop-list');
		await page.locator('#sms-smtp-tab').click();
		await verify(page, 'desktop mail tab', 'smtp');
		assert.equal(new URL(page.url()).hash, '#smtp');
		await capture(page, 'live-desktop-mail');
		await page.goBack();
		await verify(page, 'browser back returns to list', 'inbox');
		await page.goto(route + '#smtp', { waitUntil: 'networkidle' });
		await verify(page, 'mail deep link', 'smtp');
		await page.setViewportSize({ width: 390, height: 844 });
		await verify(page, 'mobile mail tab', 'smtp');
		await capture(page, 'live-mobile-mail');
		await page.locator('.sms-form-actions').evaluate(node => node.scrollIntoView({ block: 'center' }));
		const actionsReachable = await page.locator('.sms-form-actions .sms-button').evaluateAll(buttons => buttons.length === 2 && buttons.every(button => {
			const box = button.getBoundingClientRect();
			return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
		}));
		assert.equal(actionsReachable, true, 'Mobile save/test controls are obscured');
		result.checks.push({ label: 'mobile mail controls reachable', actionsReachable });
		await capture(page, 'live-mobile-mail-actions');
		await page.locator('#sms-inbox-tab').click();
		await verify(page, 'mobile list tab', 'inbox');
		await capture(page, 'live-mobile-list');
		assert.deepEqual(result.errors, [], 'Live page JavaScript errors');
		await context.close();
	} finally {
		await browser.close();
		fs.writeFileSync(path.join(output, 'live-browser-checks.json'), JSON.stringify(result, null, 2) + '\n');
	}
	console.log(JSON.stringify({ checks: result.checks.length, screenshots: result.screenshots.length, errors: result.errors.length }));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
