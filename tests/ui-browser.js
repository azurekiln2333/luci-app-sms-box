'use strict';

/*
 * Browser validation for the redesigned SMS console.
 *
 * Loads the REAL native LuCI view JS and CSS through the local preview server
 * (tools/ui-preview) with mock luci.sms RPC fixtures, then drives actual
 * desktop and mobile sessions with Playwright: filters, selection, read/star,
 * tabs, dirty-form retention and SMTP feedback, while watching for horizontal
 * overflow and uncaught JS errors. Screenshots land in artifacts/ui-send/.
 *
 * Run from the repo root:
 *   node tests/ui-browser.js
 *   node tests/ui-browser.js --headed
 *
 * Playwright is resolved from (in order): $PLAYWRIGHT_MODULE, playwright-core,
 * playwright, then the installed copy under D:/My2KProjects/cnb2api-panel/web.
 * No new dependency is added to this repo.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { start } = require(path.join(__dirname, '..', 'tools', 'ui-preview', 'server.js'));

const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'artifacts', 'ui-send');

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

function loadPlaywright() {
	const candidates = [];
	if (process.env.PLAYWRIGHT_MODULE) candidates.push(process.env.PLAYWRIGHT_MODULE);
	candidates.push('playwright-core', 'playwright');
	candidates.push(path.resolve('D:/My2KProjects/cnb2api-panel/web/node_modules/playwright-core'));
	let lastError;
	for (const candidate of candidates) {
		try {
			const mod = require(candidate);
			if (mod && mod.chromium) {
				console.log('  playwright module: ' + candidate);
				return mod;
			}
		} catch (error) {
			lastError = error;
		}
	}
	throw new Error('Playwright not found. Set PLAYWRIGHT_MODULE or install playwright-core. Last error: ' + (lastError && lastError.message));
}

async function launchBrowser(chromium) {
	const attempts = [{}, { channel: 'chrome' }, { channel: 'msedge' }];
	let lastError;
	for (const options of attempts) {
		try {
			const browser = await chromium.launch(Object.assign({ headless: !process.argv.includes('--headed'), args: ['--no-sandbox'] }, options));
			const executable = chromium.executablePath ? chromium.executablePath() : '(unknown)';
			console.log('  chromium: ' + executable);
			return browser;
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError;
}

/* ------------------------------------------------------------------ checks */

const results = { pass: 0, fail: 0, notes: [] };
function check(label, condition, detail) {
	if (condition) {
		results.pass++;
		console.log('    ok  - ' + label);
	} else {
		results.fail++;
		console.log('    FAIL- ' + label + (detail ? '  [' + detail + ']' : ''));
	}
	results.notes.push({ label, ok: !!condition, detail: detail || null });
}

function waitFor(page, fn, arg, options) {
	return page.waitForFunction(fn, arg == null ? undefined : arg, Object.assign({ timeout: 8000, polling: 60 }, options || {}));
}

function getRef(page, name) {
	return page.evaluateHandle((key) => window.__view.refs[key], name);
}

function getFilter(page, name) {
	return page.evaluateHandle((key) => window.__view.filterRefs[key].button, name);
}

/* Number of completed message-list renders (see tools/ui-preview/runtime.js).
 * The view re-renders the whole list on every loadMessages(), so a plain
 * elementHandle taken before a debounced reload finishes becomes detached. */
function renderCount(page) {
	return page.evaluate(() => (window.__harness && window.__harness.renders) || 0);
}

/* Resolve a row's button through a Playwright locator: locators re-resolve the
 * node on every action, so a mid-flight list re-render can no longer leave us
 * holding a detached element. */
async function messageButton(page, id, kind) {
	const index = await page.evaluate((msgId) => window.__view.items.findIndex((m) => m.id === msgId), id);
	assert.ok(index >= 0, 'message ' + id + ' is not in the current list');
	const row = page.locator('.sms-message-list .sms-message').nth(index);
	return kind === 'star' ? row.locator('.sms-message-star') : row.locator('.sms-message-open');
}

/* ---------------------------------------------------------------- overflow */

async function overflowReport(page) {
	return page.evaluate(() => {
		const de = document.documentElement;
		const limit = de.clientWidth;
		const offenders = [];
		document.querySelectorAll('.sms-app *').forEach((el) => {
			const rect = el.getBoundingClientRect();
			if (rect.width > 1 && rect.height > 1 && rect.right > limit + 1.5) {
				const style = getComputedStyle(el);
				offenders.push({
					tag: el.tagName.toLowerCase(),
					cls: String(el.className || ''),
					right: Math.round(rect.right),
					width: Math.round(rect.width),
					position: style.position,
					overflow: style.overflowX
				});
			}
		});
		return {
			viewport: window.innerWidth,
			clientWidth: limit,
			docScrollWidth: de.scrollWidth,
			bodyScrollWidth: document.body.scrollWidth,
			offenders: offenders.slice(0, 12)
		};
	});
}

async function assertNoOverflow(page, label) {
	const info = await overflowReport(page);
	const overflow = info.docScrollWidth > info.clientWidth + 1 || info.bodyScrollWidth > info.clientWidth + 1;
	check(label + ': no horizontal page overflow', !overflow,
		overflow ? 'scrollWidth ' + info.docScrollWidth + '/' + info.bodyScrollWidth + ' > clientWidth ' + info.clientWidth + '; offenders=' + JSON.stringify(info.offenders) : null);
}

async function assertFlatLayout(page, label) {
	const shape = await page.evaluate(() => {
		const app = window.__view.app;
		const list = app.querySelector('.sms-list-panel').getBoundingClientRect();
		const root = app.getBoundingClientRect();
		const tabs = app.querySelector('.sms-tabs').getBoundingClientRect();
		const tagButtons = [...app.querySelectorAll('.sms-filter-group:first-child .sms-filter-tag')].map(n => n.getBoundingClientRect());
		return { sidebars: app.querySelectorAll('aside, .sms-console-nav, .sms-sidebar, .sms-smtp-aside').length, fullWidth: Math.abs(list.width - root.width) < 2, tabsAboveList: tabs.bottom < list.top, tagsInline: tagButtons.every(r => Math.abs(r.top - tagButtons[0].top) < 2), defaultList: !window.__view.refs.inboxPanel.hidden, detailClosed: !window.__view.refs.detail.open };
	});
	check(label + ': no plugin sidebars or duplicate navigation', shape.sidebars === 0, JSON.stringify(shape));
	check(label + ': default list fills the page below the top tabs', shape.defaultList && shape.fullWidth && shape.tabsAboveList, JSON.stringify(shape));
	check(label + ': category filters are horizontal tags', shape.tagsInline);
	check(label + ': detail is closed until requested', shape.detailClosed);
}

async function testTabHistory(page) {
	const to = await page.evaluateHandle(() => window.__view.inputs.smtp_to);
	await to.asElement().fill('history-edit@example.test');
	check('routing: selected SMTP tab has a same-page fragment', await page.evaluate(() => location.hash === '#smtp'));
	await page.goBack();
	await waitFor(page, () => window.__view.activeTab === 'send');
	check('routing: back from SMTP restores the send panel', await page.evaluate(() => !window.__view.refs.sendPanel.hidden && location.hash === '#send'));
	await page.locator('#sms-compose-number').fill('+123');
	await page.locator('#sms-compose-text').fill('History draft 😀');
	await page.goBack();
	await waitFor(page, () => window.__view.activeTab === 'inbox');
	check('routing: browser back restores the SMS list', await page.evaluate(() => !window.__view.refs.inboxPanel.hidden));
	await page.goForward();
	await waitFor(page, () => window.__view.activeTab === 'send');
	check('routing: forward restores the SMS draft', await page.evaluate(() => window.__view.refs.composeNumber.value === '+123' && window.__view.refs.composeText.value === 'History draft 😀'));
	await page.goForward();
	await waitFor(page, () => window.__view.activeTab === 'smtp');
	check('routing: forward restores SMTP without losing unsaved fields', await page.evaluate(() => window.__view.inputs.smtp_to.value === 'history-edit@example.test' && window.__view.dirty));
}

async function testWidthsAndDeepLink(browser, baseUrl) {
	for (const width of [360, 768, 1024]) {
		const session = await bootPage(browser, baseUrl, { width, height: 900 }, 'default');
		try {
			await assertFlatLayout(session.page, width + 'px');
			await assertNoOverflow(session.page, 'list ' + width + 'px');
			await screenshot(session.page, 'width-' + width + '-inbox.png');
			await session.page.locator('#sms-send-tab').click();
			await assertNoOverflow(session.page, 'send ' + width + 'px');
			await screenshot(session.page, 'width-' + width + '-send.png');
			await session.page.locator('#sms-smtp-tab').click();
			await assertNoOverflow(session.page, 'SMTP ' + width + 'px');
			await screenshot(session.page, 'width-' + width + '-smtp.png');
			await session.page.locator('.sms-history-panel').scrollIntoViewIfNeeded();
			check(width + 'px: delivery history stays in the reachable main flow', await session.page.locator('.sms-history-panel').isVisible());
			check(width + 'px: no JS errors', session.errors.length === 0, session.errors.join(' | '));
		} finally { await session.context.close(); }
	}
	for (const tab of ['smtp', 'send']) {
		const deep = await bootPage(browser, baseUrl, DESKTOP, 'default', '#' + tab);
		try {
			check('routing: direct #' + tab + ' link opens the matching panel', await deep.page.evaluate((id) => window.__view.activeTab === id && !window.__view.refs[id + 'Panel'].hidden && window.__view.refs.inboxPanel.hidden, tab));
		} finally { await deep.context.close(); }
	}
}

/* -------------------------------------------------------------------- boot */

async function bootPage(browser, baseUrl, viewport, scenario, fragment) {
	const context = await browser.newContext({
		viewport,
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		deviceScaleFactor: 1
	});
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push('console.error: ' + message.text());
	});
	await page.goto(baseUrl + '/?scenario=' + (scenario || 'default') + (fragment || ''), { waitUntil: 'load' });
	await waitFor(page, () => window.__ready === true || (window.__harness && window.__harness.bootError), null, { timeout: 20000 });
	const boot = await page.evaluate(() => ({ ready: !!window.__ready, error: window.__harness && window.__harness.bootError }));
	return { context, page, errors, boot };
}

async function screenshot(page, name) {
	await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true, animations: 'disabled' });
	console.log('    shot- artifacts/ui-send/' + name);
}

/* ------------------------------------------------------------- inbox flow */

async function testInbox(page) {
	console.log('  inbox:');
	await waitFor(page, () => window.__view && window.__view.items && window.__view.refs, null, { timeout: 8000 });

	const initial = await page.evaluate(() => ({
		rows: window.__view.items.length,
		total: window.__view.total,
		rendered: window.__view.refs.messageList.querySelectorAll('.sms-message').length,
		unread: window.__view.snapshot.counts.unread
	}));
	check('inbox: list renders messages', initial.rendered > 0 && initial.rows > 0, JSON.stringify(initial));
	check('inbox: total covers loaded page', initial.total >= initial.rows, 'total=' + initial.total + ' rows=' + initial.rows);

	const safety = await page.evaluate(() => ({
		scripts: window.__view.refs.messageList.querySelectorAll('script').length,
		text: window.__view.refs.messageList.textContent
	}));
	check('inbox: SMS payload stays DOM text (no <script> element)', safety.scripts === 0 && safety.text.indexOf('<script>alert') >= 0,
		'scripts=' + safety.scripts);
	check('inbox: five-second poll registered', await page.evaluate(() => window.__harness.pollIntervals().indexOf(5) >= 0));

	await assertFlatLayout(page, 'desktop');
	await screenshot(page, 'desktop-inbox.png');
	await assertNoOverflow(page, 'inbox desktop');

	// Search filter. Every mutation below waits for the render triggered by its
	// own loadMessages() pass, so stale lists can never satisfy the condition.
	// The search input debounces 250ms, so comparing field values alone races.
	const search = await getRef(page, 'search');
	let before = await renderCount(page);
	await search.asElement().fill('95588');
	await waitFor(page, (n) => window.__harness.renders > n && window.__view.query === '95588' && window.__view.items.length > 0 && window.__view.items.every((m) => ((m.sender || '') + ' ' + (m.text || '')).toLowerCase().indexOf('95588') >= 0), before);
	const searched = await page.evaluate(() => window.__view.items.length);
	check('inbox: search narrows results by sender/body', searched > 0 && searched < initial.total, 'matched=' + searched + ' total=' + initial.total);
	before = await renderCount(page);
	await search.asElement().fill('');
	await waitFor(page, (ctx) => window.__harness.renders > ctx.renders && window.__view.query === '' && window.__view.items.length === ctx.rows, { renders: before, rows: initial.rows });
	const restored = await page.evaluate(() => window.__view.items.length);
	check('inbox: clearing search restores results', restored === initial.rows && restored > searched, 'restored=' + restored + ' matched=' + searched);

	// Source filters are horizontal tags, independent from the category tags.
	const sourceButton = (value) => page.evaluateHandle((key) => window.__view.storeRefs[key].button, value);
	const hasSM = await page.evaluate(() => window.__view.items.some((m) => m.storage === 'SM') && window.__view.items.some((m) => m.storage === 'ME'));
	before = await renderCount(page);
	await (await sourceButton('SM')).asElement().click();
	await waitFor(page, (n) => window.__harness.renders > n && window.__view.store === 'SM' && window.__view.items.length > 0 && window.__view.items.every((m) => m.storage === 'SM'), before);
	check('inbox: source tag SIM 卡 keeps only SM', hasSM && await page.evaluate(() => window.__view.storeRefs.SM.button.getAttribute('aria-pressed') === 'true'));
	before = await renderCount(page);
	await (await sourceButton('ME')).asElement().click();
	await waitFor(page, (n) => window.__harness.renders > n && window.__view.store === 'ME' && window.__view.items.length > 0 && window.__view.items.every((m) => m.storage === 'ME'), before);
	check('inbox: source tag 模块内存 keeps only ME', await page.evaluate(() => window.__view.storeRefs.ME.button.getAttribute('aria-pressed') === 'true' && window.__view.storeRefs.SM.button.getAttribute('aria-pressed') === 'false'));
	before = await renderCount(page);
	await (await sourceButton('')).asElement().click();
	await waitFor(page, (ctx) => window.__harness.renders > ctx.renders && window.__view.store === '' && window.__view.items.length === ctx.rows, { renders: before, rows: initial.rows });

	// Category filter.
	const unreadFilter = await getFilter(page, 'unread');
	before = await renderCount(page);
	await unreadFilter.asElement().click();
	await waitFor(page, (n) => window.__harness.renders > n && window.__view.filter === 'unread' && window.__view.items.length > 0 && window.__view.items.every((m) => !m.read), before);
	check('inbox: category filter 未读 messages only', true);
	const starredFilter = await getFilter(page, 'starred');
	before = await renderCount(page);
	await starredFilter.asElement().click();
	await waitFor(page, (n) => window.__harness.renders > n && window.__view.filter === 'starred' && window.__view.items.length > 0 && window.__view.items.every((m) => m.starred), before);
	check('inbox: category filter 星标 messages only', true);
	const allFilter = await getFilter(page, 'all');
	before = await renderCount(page);
	await allFilter.asElement().click();
	await waitFor(page, (ctx) => window.__harness.renders > ctx.renders && window.__view.filter === 'all' && window.__view.items.length === ctx.rows, { renders: before, rows: initial.rows });

	// Selection + read.
	const target = await page.evaluate(() => {
		const view = window.__view;
		const message = view.items.find((m) => !m.read && !m.starred && !m.incomplete && !['pending', 'retry', 'sending'].includes(m.forward_status)) || view.items.find((m) => !m.read) || view.items[0];
		return { id: message.id, sender: message.sender, unreadBefore: view.snapshot.counts.unread, starredBefore: message.starred };
	});
	const openButton = await messageButton(page, target.id, 'open');
	await openButton.click();
	await waitFor(page, (id) => window.__view.selected && window.__view.selected.id === id && window.__view.selected.read === true, target.id);
	const afterRead = await page.evaluate(() => ({
		selected: window.__view.selected && window.__view.selected.id,
		read: window.__view.selected && window.__view.selected.read,
		detail: window.__view.refs.detail.textContent,
		unread: window.__view.snapshot.counts.unread,
		selectedNodes: window.__view.refs.messageList.querySelectorAll('.sms-message.is-selected').length
	}));
	check('inbox: opening a message selects it and marks read', afterRead.selected === target.id && afterRead.read === true, JSON.stringify({ selected: afterRead.selected, read: afterRead.read }));
	check('inbox: detail shows the sender and body', afterRead.detail.indexOf(target.sender) >= 0, 'sender=' + target.sender);
	check('inbox: unread count decreases after read', afterRead.unread === target.unreadBefore - 1, 'before=' + target.unreadBefore + ' after=' + afterRead.unread);
	check('inbox: selected row is highlighted', afterRead.selectedNodes >= 1);
	await screenshot(page, 'desktop-inbox-detail.png');

	// Star (read/star independence).
	const starButton = page.locator('.sms-detail-actions button').first();
	await starButton.click();
	await waitFor(page, (id) => window.__view.selected && window.__view.selected.id === id && window.__view.selected.starred === true, target.id);
	const starCall = await page.evaluate(() => {
		const calls = window.__harness.calls.filter((c) => c.method === 'update');
		return calls.length ? Object.keys(calls[calls.length - 1].params).sort() : [];
	});
	check('inbox: star update sends only {id,starred} (never read)', starCall.length === 2 && starCall[0] === 'id' && starCall[1] === 'starred', 'keys=' + JSON.stringify(starCall));
	const starButton2 = page.locator('.sms-detail-actions button').first();
	await starButton2.click();
	await waitFor(page, (id) => window.__view.selected && window.__view.selected.id === id && window.__view.selected.starred === false, target.id);
	check('inbox: star toggles back off', true);

	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
	await page.locator('.sms-detail [data-detail-action="5"]').click();
	await waitFor(page, () => !window.__view.refs.detailNotice.hidden);
	check('inbox: copy action reports feedback inside the open dialog', await page.locator('.sms-detail-notice').isVisible());
	check('inbox: copy writes the selected message body to the clipboard', await page.evaluate(async () => await navigator.clipboard.readText() === window.__view.selected.text));
	await page.locator('.sms-detail [data-detail-action="4"]').click();
	await waitFor(page, (id) => window.__view.selected.id === id && window.__view.selected.forward_status === 'pending', target.id);
	check('inbox: forwarding action queues the selected message', await page.evaluate((id) => window.__harness.calls.some(call => call.method === 'retry' && call.params.id === id), target.id));
	await page.locator('.sms-detail .sms-button-back').click();
	check('inbox: closing detail restores focus to its current list row', await page.evaluate((id) => !window.__view.refs.detail.open && document.activeElement === window.__view.messageRefs[id], target.id));
	await (await messageButton(page, target.id, 'open')).click();
	await page.keyboard.press('Escape');
	await waitFor(page, () => !window.__view.refs.detail.open);
	check('inbox: Escape closes the on-demand dialog', true);
	await (await messageButton(page, target.id, 'open')).click();
	await page.locator('.sms-detail [data-detail-action="3"]').click();
	await page.getByRole('button', { name: '取消', exact: true }).click();
	check('inbox: removal can be cancelled without changing data', await page.evaluate((id) => window.__view.items.some(m => m.id === id) && !document.querySelector('.harness-modal'), target.id));
	await (await messageButton(page, target.id, 'open')).click();
	await page.locator('.sms-detail [data-detail-action="3"]').click();
	await page.getByRole('button', { name: '确认移除', exact: true }).click();
	await waitFor(page, (id) => !window.__view.items.some(m => m.id === id) && !window.__view.selected, target.id);
	check('inbox: confirmed removal updates the list and closes detail', await page.evaluate(() => !window.__view.refs.detail.open));

	// Keyboard: WAI-ARIA tabs with automatic activation. Only the SELECTED tab
	// is in the Tab order (roving tabindex) and arrow keys move focus + activate.
	// Home pins a deterministic starting tab, so the assertion cannot depend on
	// which tab happened to be active when the block starts.
	await page.evaluate(() => { window.__view.refs.inboxTab.focus(); });
	await page.keyboard.press('Home');
	await waitFor(page, () => window.__view.refs.inboxPanel.hidden === false && window.__view.refs.smtpPanel.hidden === true);
	const roving = await page.evaluate(() => ({
		inbox: window.__view.refs.inboxTab.tabIndex,
		send: window.__view.refs.sendTab.tabIndex,
		smtp: window.__view.refs.smtpTab.tabIndex,
		inboxSelected: window.__view.refs.inboxTab.getAttribute('aria-selected') === 'true'
	}));
	check('inbox: only the selected tab is in the Tab order', roving.inbox === 0 && roving.send === -1 && roving.smtp === -1 && roving.inboxSelected, JSON.stringify(roving));
	await page.keyboard.press('ArrowRight');
	await waitFor(page, () => document.activeElement === window.__view.refs.sendTab && !window.__view.refs.sendPanel.hidden);
	check('inbox: ArrowRight activates the middle Send SMS tab', await page.evaluate(() => window.__view.refs.sendTab.tabIndex === 0 && window.__view.refs.inboxTab.tabIndex === -1 && window.__view.refs.smtpTab.tabIndex === -1));
	await page.keyboard.press('End');
	await waitFor(page, () => document.activeElement === window.__view.refs.smtpTab);
	check('inbox: End moves focus to the SMTP tab', true);
	await waitFor(page, () => window.__view.refs.smtpPanel.hidden === false && window.__view.refs.inboxPanel.hidden === true);
	check('inbox: arrow navigation activates the focused tab', true);
	const rovingAfter = await page.evaluate(() => ({
		inbox: window.__view.refs.inboxTab.tabIndex,
		smtp: window.__view.refs.smtpTab.tabIndex,
		smtpSelected: window.__view.refs.smtpTab.getAttribute('aria-selected') === 'true'
	}));
	check('inbox: Tab order follows the newly selected tab', rovingAfter.inbox === -1 && rovingAfter.smtp === 0 && rovingAfter.smtpSelected, JSON.stringify(rovingAfter));
}

async function testCompose(browser, baseUrl, viewport, label) {
	const session = await bootPage(browser, baseUrl, viewport, 'default', '#send');
	const page = session.page, number = page.locator('#sms-compose-number'), body = page.locator('#sms-compose-text'), send = page.locator('#sms-compose-send');
	const sendCount = () => page.evaluate(() => window.__harness.calls.filter(call => call.method === 'send_sms').length);
	try {
		check(label + ' send: third-tab order and direct fragment work', await page.evaluate(() => [...document.querySelectorAll('.sms-tab')].map(tab => tab.textContent).join('/') === '短信列表/发送短信/邮件转发' && window.__view.activeTab === 'send' && !window.__view.refs.sendPanel.hidden));
		check(label + ' send: empty draft cannot be submitted', await send.isDisabled());
		await number.fill('+123abc'); await body.fill('合成测试');
		await page.evaluate(() => window.__view.sendSms());
		check(label + ' send: invalid number never reaches RPC', await send.isDisabled() && await sendCount() === 0 && await number.getAttribute('aria-invalid') === 'true');
		await number.fill('+8613800000000'); await body.fill('😀'.repeat(1001));
		check(label + ' send: over-limit Unicode body is blocked', await send.isDisabled() && await body.getAttribute('aria-invalid') === 'true');
		await body.fill('😀'.repeat(1000));
		check(label + ' send: 1,000 emoji count as 1,000 code points', await send.isEnabled() && await page.locator('#sms-compose-count').textContent() === '1,000 / 1,000 字符');
		check(label + ' send: correcting a validation error dismisses that stale warning', await page.locator('.sms-compose-result').isHidden());
		for (const invalid of ['\uD800', 'a\u0000b']) {
			await page.evaluate((text) => { const input = window.__view.refs.composeText; input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); }, invalid);
			check(label + ' send: invalid Unicode or NUL is blocked', await send.isDisabled() && await body.getAttribute('aria-invalid') === 'true');
		}
		const draft = '  合成发送测试 😀\n<script>仅作为文本</script>  ';
		await body.fill(draft);
		check(label + ' send: native form constraints accept a valid optional-plus number', await number.evaluate(input => input.checkValidity()));
		await page.evaluate(() => { window.__harness.state.modems[0].label = '<img src=x onerror="window.__modemXss=1"> 合成模块'; return window.__harness.runPoll(); });
		check(label + ' send: module labels remain safe native DOM text', await page.locator('#sms-compose-modem').textContent().then(text => text.includes('<img')) && await page.locator('#sms-compose-modem img').count() === 0 && await page.evaluate(() => !window.__modemXss));
		await page.evaluate(() => { window.__harness.state.modems[0].label = 'TestModem EC200U'; return window.__harness.runPoll(); });
		await page.locator('#sms-smtp-tab').click(); await page.locator('#sms-send-tab').click();
		await page.evaluate(() => window.__harness.runPoll());
		check(label + ' send: tabs and polling retain the exact draft', await number.inputValue() === '+8613800000000' && await body.inputValue() === draft);
		await assertNoOverflow(page, 'send ' + label); await screenshot(page, label + '-send.png');
		await page.evaluate(() => { window.__harness.flags.slowSend = true; window.__harness.flags.sendResponse = { ok: true, parts: 2, refs: [41, 42], message: '<b>合成模块已接受</b>' }; });
		await send.click();
		await waitFor(page, () => window.__view.compose.pending);
		check(label + ' send: pending request disables editing and both actions', await page.evaluate(() => ['composeModem', 'composeNumber', 'composeText', 'composeSend', 'composeRefresh'].every(key => window.__view.refs[key].disabled) && window.__view.refs.composeForm.getAttribute('aria-busy') === 'true'));
		await page.evaluate(() => { window.__view.sendSms(); });
		await page.locator('#sms-smtp-tab').click(); await page.evaluate(() => window.__harness.runPoll()); await page.locator('#sms-send-tab').click();
		check(label + ' send: pending draft/result survive panel changes', await body.inputValue() === draft && await page.locator('.sms-compose-result').isVisible());
		await screenshot(page, label + '-send-pending.png');
		await waitFor(page, () => !window.__view.compose.pending && window.__view.refs.composeResult.classList.contains('is-success'));
		const request = await page.evaluate(() => window.__harness.calls.find(call => call.method === 'send_sms').params);
		check(label + ' send: repeated submission reaches RPC exactly once', await sendCount() === 1 && Object.keys(request).sort().join(',') === 'modem,number,text' && request.modem === 'test-modem-0' && request.number === '+8613800000000' && request.text === draft);
		check(label + ' send: confirmed acceptance clears body and retains destination', await body.inputValue() === '' && await number.inputValue() === '+8613800000000' && await page.locator('.sms-compose-result').textContent().then(text => text.includes('模块已接受 2 段短信') && text.includes('不代表收件人已收到')));
		check(label + ' send: result markup remains text', await page.locator('.sms-compose-result b').count() === 0 && await page.locator('.sms-compose-result').textContent().then(text => text.includes('<b>合成模块已接受</b>')));
		await screenshot(page, label + '-send-success.png');
		await body.fill('失败后保留的合成草稿 😀');
		await page.evaluate(() => { window.__harness.flags.slowSend = false; window.__harness.flags.sendResponse = { ok: false, error: 'rejected', message: '<img src=x> 模块拒绝（合成）', sent: 0 }; });
		await send.click(); await waitFor(page, () => !window.__view.compose.pending && window.__view.refs.composeResult.classList.contains('is-error'));
		check(label + ' send: rejected send keeps draft and actionable safe error', await body.inputValue() === '失败后保留的合成草稿 😀' && await page.locator('.sms-compose-result img').count() === 0 && await page.locator('.sms-compose-result').textContent().then(text => text.includes('<img src=x>') && text.includes('发送失败')));
		await page.evaluate(() => { window.__harness.flags.sendResponse = { ok: false, error: 'partial', message: '后续分段提交失败（合成）。', sent: 1 }; });
		await send.click(); await waitFor(page, () => !window.__view.compose.pending && window.__view.refs.composeResult.textContent.includes('部分短信已提交'));
		check(label + ' send: partial result retains confirmed count and draft', await page.locator('.sms-compose-result').textContent().then(text => text.includes('已确认提交 1 段')) && await body.inputValue() === '失败后保留的合成草稿 😀');
		await screenshot(page, label + '-send-partial.png');
		await page.evaluate(() => { window.__harness.flags.sendResponse = { ok: false, error: 'send_timeout', message: '等待模块超时（合成）。', sent: 1, uncertain: true }; });
		await send.click(); await waitFor(page, () => !window.__view.compose.pending && window.__view.refs.composeResult.textContent.includes('发送结果未知'));
		check(label + ' send: uncertain backend result does not claim success', await page.locator('.sms-compose-result').textContent().then(text => text.includes('已确认提交 1 段') && text.includes('先核实收件情况')));
		await page.evaluate(() => { window.__harness.flags.rejectSend = true; });
		await send.click(); await waitFor(page, () => !window.__view.compose.pending && window.__view.refs.composeResult.textContent.includes('连接中断或请求超时'));
		const attempts = await sendCount();
		await page.evaluate(() => window.__harness.runPoll()); await page.locator('#sms-inbox-tab').click(); await page.locator('#sms-send-tab').click();
		check(label + ' send: transport timeout stays unknown without automatic retry', await sendCount() === attempts && await body.inputValue() === '失败后保留的合成草稿 😀' && await page.locator('.sms-compose-result').textContent().then(text => text.includes('发送结果未知')));
		await screenshot(page, label + '-send-unknown.png');
		await page.evaluate(() => { window.__harness.flags.rejectSend = false; window.__harness.flags.sendResponse = { ok: true, parts: 1, refs: [{}], message: '格式异常的合成回复' }; });
		await send.click(); await waitFor(page, () => !window.__view.compose.pending);
		check(label + ' send: malformed success cannot clear the draft or claim acceptance', await body.inputValue() === '失败后保留的合成草稿 😀' && await page.locator('.sms-compose-result').textContent().then(text => text.includes('发送结果未知') && !text.includes('模块已接受')));
		await page.evaluate(() => { window.__harness.flags.sendResponse = { ok: false, sent: 2 }; });
		await send.click(); await waitFor(page, () => !window.__view.compose.pending);
		check(label + ' send: malformed failure stays unknown and preserves confirmed parts', await body.inputValue() === '失败后保留的合成草稿 😀' && await page.locator('.sms-compose-result').textContent().then(text => text.includes('发送结果未知') && text.includes('已确认提交 2 段')));
		await page.evaluate(() => { window.__harness.state.modems = [{ id: 'test-modem-1', label: 'Another SIM', ready: true }]; return window.__harness.runPoll(); });
		check(label + ' send: a drafted auto-selected SIM is pinned if it disappears', await page.locator('#sms-compose-modem').inputValue() === 'test-modem-0' && await send.isDisabled() && await page.locator('#sms-compose-modem-state').textContent().then(text => text.includes('保留当前选择')));
		await page.locator('#sms-compose-modem').selectOption('test-modem-1');
		check(label + ' send: only explicit module selection changes the draft SIM', await send.isEnabled() && await body.inputValue() === '失败后保留的合成草稿 😀');
		await page.evaluate(() => { window.__harness.flags.failModems = true; return window.__harness.runPoll(); });
		check(label + ' send: module read failure blocks send and keeps draft', await send.isDisabled() && await body.inputValue() === '失败后保留的合成草稿 😀' && await page.locator('#sms-compose-modem-state').textContent().then(text => text.includes('无法读取')));
		await page.evaluate(() => { window.__harness.flags.failModems = false; window.__harness.state.modems[0].ready = false; return window.__harness.runPoll(); });
		check(label + ' send: selected unready module remains selected and blocked', await page.locator('#sms-compose-modem').inputValue() === 'test-modem-1' && await send.isDisabled());
		await page.evaluate(() => { window.__harness.state.modems[0].ready = true; return window.__harness.runPoll(); });
		check(label + ' send: module recovery preserves draft and result', await send.isEnabled() && await body.inputValue() === '失败后保留的合成草稿 😀' && await page.locator('.sms-compose-result').textContent().then(text => text.includes('发送结果未知')));
		check(label + ' send: no JS errors', session.errors.length === 0, session.errors.join(' | '));
	} finally { await session.context.close(); }
}

async function testMissingComposeModem(browser, baseUrl) {
	const session = await bootPage(browser, baseUrl, DESKTOP, 'no-modem', '#send');
	try {
		check('send: missing modem has an actionable disabled state', await session.page.locator('#sms-compose-send').isDisabled() && await session.page.locator('#sms-compose-modem-state').textContent().then(text => text.includes('没有可用')));
		await session.page.locator('#sms-compose-number').fill('+123'); await session.page.locator('#sms-compose-text').fill('等待恢复的合成草稿');
		await session.page.evaluate(() => { window.__harness.state.modems = [{ id: 'recovered', label: 'Recovered modem', ready: true }]; return window.__harness.runPoll(); });
		check('send: first ready modem can be selected after initial discovery recovers', await session.page.locator('#sms-compose-modem').inputValue() === 'recovered' && await session.page.locator('#sms-compose-send').isEnabled() && await session.page.locator('#sms-compose-text').inputValue() === '等待恢复的合成草稿');
		check('missing modem: no JS errors', session.errors.length === 0, session.errors.join(' | '));
	} finally { await session.context.close(); }
}

async function testFilteredDetailFocus(browser, baseUrl) {
	const session = await bootPage(browser, baseUrl, DESKTOP, 'few');
	const page = session.page;
	try {
		await (await getFilter(page, 'unread')).asElement().click();
		await waitFor(page, () => window.__view.filter === 'unread' && window.__view.items.length === 1);
		const id = await page.evaluate(() => window.__view.items[0].id);
		await (await messageButton(page, id, 'open')).click();
		await waitFor(page, () => window.__view.refs.detail.open && window.__view.items.length === 0);
		await page.keyboard.press('Escape');
		await waitFor(page, () => !window.__view.refs.detail.open);
		check('inbox: closing detail after the last unread row disappears restores list focus', await page.evaluate((id) => document.activeElement === window.__view.refs.messageList && !window.__view.messageRefs[id], id));
		await page.evaluate(() => window.__harness.runPoll());
		check('inbox: polling keeps a dismissed filtered detail closed', await page.evaluate(() => !window.__view.detailOpen && !window.__view.refs.detail.open));
		check('filtered detail: no JS errors', session.errors.length === 0, session.errors.join(' | '));
	} finally {
		await session.context.close();
	}
}

async function testNativeDomChildren(browser, baseUrl) {
	const session = await bootPage(browser, baseUrl, DESKTOP, 'few');
	const page = session.page;
	try {
		const nativeChildren = await page.evaluate(() => ({ array: E('div', {}, [null, undefined, false, 0]).textContent, omitted: E('div', {}).textContent }));
		check('native DOM: preview exposes primitive child entries like the target LuCI', nativeChildren.array === 'nullundefinedfalse0' && nativeChildren.omitted === '', JSON.stringify(nativeChildren));
		check('native DOM: preview parses scalar HTML like the captured target LuCI', await page.evaluate(() => E('div', {}, '<b>native HTML branch</b>').querySelector('b').textContent === 'native HTML branch'));
		check('native DOM: complete SMS summaries have no optional-child placeholder', await page.evaluate(() => [...window.__view.refs.messageList.querySelectorAll('.sms-message-summary')].every(node => [...node.childNodes].every(child => child.nodeType === Node.ELEMENT_NODE) && node.textContent === node.querySelector('.sms-message-preview').textContent)));
		check('native DOM: form fields omit absent hints and retain real hints', await page.evaluate(() => [...window.__view.refs.form.querySelectorAll('.sms-field')].every(node => [...node.childNodes].every(child => child.nodeType === Node.ELEMENT_NODE)) && !!window.__view.refs.form.querySelector('.sms-field-smtp_password .sms-field-hint')));
		const id = await page.evaluate(async () => {
			const message = window.__harness.state.messages[0];
			message.text = 'null'; message.read = true; message.incomplete = false;
			await window.__view.refresh(true);
			return message.id;
		});
		await (await messageButton(page, id, 'open')).click();
		await waitFor(page, () => window.__view.refs.detail.open);
		check('native DOM: legitimate SMS text null survives list and detail rendering exactly', await page.evaluate((id) => window.__view.messageRefs[id].querySelector('.sms-message-summary').textContent === 'null' && window.__view.refs.detail.querySelector('.sms-message-body').textContent === 'null', id));
		check('native DOM: complete message detail omits the optional warning placeholder', await page.evaluate(() => [...window.__view.refs.detail.querySelector('.sms-detail-content').childNodes].every(child => child.nodeType === Node.ELEMENT_NODE) && !window.__view.refs.detail.querySelector('.sms-inline-warning')));
		await page.evaluate(async () => {
			window.__harness.state.messages[0].incomplete = true;
			await window.__view.refresh(true);
		});
		check('native DOM: incomplete-message tags and warnings still render', await page.evaluate((id) => !!window.__view.messageRefs[id].querySelector('.sms-partial-tag') && !!window.__view.refs.detail.querySelector('.sms-inline-warning') && window.__view.refs.detail.querySelector('.sms-message-body').textContent === 'null', id));
		const probe = await page.evaluate(async () => {
			const probe = { body: '<img src="data:,bad" onerror="window.__nativeSmsTextProbe=1"> &amp; <b>literal null</b>', sender: '<b>sender null</b>', device: '<i>device null</i>', at: '<b>time null</b>', error: '<i>delivery null</i>' };
			Object.assign(window.__harness.state.messages[0], { text: probe.body, sender: probe.sender, device: probe.device, timestamp: probe.at, forward_error: probe.error, incomplete: false });
			window.__harness.state.flags.smtpError = probe.error;
			window.__harness.state.history = [{ sender: probe.sender, error: probe.error, at: probe.at, status: 'failed' }];
			await window.__view.refresh(true);
			window.__view.snapshot.smtp.last_success = probe.at; window.__view.updateStatus();
			return probe;
		});
		check('native DOM: SMS body, sender, modem, date and delivery errors remain exact DOM text', await page.evaluate((probe) => {
			const detail = window.__view.refs.detail, row = window.__view.messageRefs[window.__view.selected.id];
			return row.querySelector('.sms-message-preview').textContent === probe.body && detail.querySelector('.sms-message-body').textContent === probe.body && detail.querySelector('.sms-detail-sender h3').textContent === probe.sender && detail.querySelector('.sms-detail-meta > span:not(.sms-source-tag)').textContent === probe.device && detail.querySelector('.sms-detail-meta time').textContent === probe.at && detail.querySelector('.sms-detail-delivery p').textContent === probe.error && !detail.querySelector('img, b, i') && !row.querySelector('img, b, i') && !window.__nativeSmsTextProbe;
		}, probe));
		check('native DOM: SMTP history and errors remain text under native HTML semantics', await page.evaluate((probe) => {
			const history = window.__view.refs.history, overview = window.__view.refs.smtpOverview;
			return history.querySelector('strong').textContent === probe.sender && history.querySelector('.sms-history-row > div > span').textContent === probe.error && history.querySelector('time').textContent === probe.at && overview.querySelector('.sms-overview-error span').textContent === probe.error && overview.querySelector('strong').textContent === probe.at && !history.querySelector('b, i') && !overview.querySelector('b, i');
		}, probe));
		check('native DOM: feedback, field hints and labels render dynamic text literally', await page.evaluate((probe) => {
			const view = window.__view, button = view.button(probe.sender, 'mail', function() {}), field = view.field(probe.sender, 'text_probe', 'text', '', probe.error), toggle = view.toggle('toggle_probe', probe.sender, probe.error, false);
			view.showError(probe.error);
			const error = view.refs.detailNotice.querySelector('span').textContent === probe.error && !view.refs.detailNotice.querySelector('i');
			view.toast(probe.sender);
			return error && view.refs.detailNotice.querySelector('span').textContent === probe.sender && !view.refs.detailNotice.querySelector('b') && button.querySelector('span').textContent === probe.sender && field.querySelector('label').textContent === probe.sender && field.querySelector('.sms-field-hint').textContent === probe.error && toggle.querySelector('strong').textContent === probe.sender && !button.querySelector('b') && !field.querySelector('b, i') && !toggle.querySelector('b, i');
		}, probe));
		check('native DOM: fallback copy preserves literal markup and entities', await page.evaluate((probe) => {
			Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
			const original = document.execCommand; let copied;
			document.execCommand = function() { copied = document.querySelector('.sms-copy-buffer').value; return true; };
			try { window.__view.copyMessage(probe.body); } finally { document.execCommand = original; }
			return copied === probe.body && !document.querySelector('.sms-copy-buffer') && !window.__nativeSmsTextProbe;
		}, probe));
		check('native DOM: no JS errors', session.errors.length === 0, session.errors.join(' | '));
	} finally {
		await session.context.close();
	}
}

/* -------------------------------------------------------------- smtp flow */

async function testSmtp(page, label) {
	console.log('  smtp:');
	const defaults = await page.evaluate(() => ({
		port: window.__view.inputs.smtp_port.value,
		security: window.__view.inputs.smtp_security.value,
		host: window.__view.inputs.smtp_host.value,
		password: window.__view.inputs.smtp_password.value,
		placeholder: window.__view.inputs.smtp_password.placeholder
	}));
	check('smtp: defaults are SMTP2GO 443 + direct TLS', defaults.port === '443' && defaults.security === 'tls' && defaults.host === 'mail.smtp2go.com', JSON.stringify(defaults));
	check('smtp: saved password stays blank with a keep-current hint', defaults.password === '' && defaults.placeholder.indexOf('已保存') >= 0, 'placeholder=' + defaults.placeholder);

	await screenshot(page, label + '-smtp.png');
	await assertNoOverflow(page, 'smtp ' + label);

	// Dirty form retention across a background poll.
	const toInput = await page.evaluateHandle(() => window.__view.inputs.smtp_to);
	await toInput.asElement().fill('edited-test@example.test');
	await waitFor(page, () => window.__view.dirty === true);
	const dirtyText = await page.evaluate(() => window.__view.refs.formState.textContent);
	check('smtp: editing marks the form dirty', dirtyText.indexOf('尚未保存') >= 0, 'text=' + dirtyText);
	await page.evaluate(() => window.__harness.runPoll());
	await waitFor(page, () => window.__view.dirty === true);
	const retained = await page.evaluate(() => ({ to: window.__view.inputs.smtp_to.value, dirty: window.__view.dirty }));
	check('smtp: polling preserves the unsaved edit', retained.to === 'edited-test@example.test' && retained.dirty === true, JSON.stringify(retained));

	// Save.
	const saveButton = await getRef(page, 'save');
	await saveButton.asElement().click();
	await waitFor(page, () => window.__view.dirty === false, null, { timeout: 10000 });
	const saveCall = await page.evaluate(() => {
		const calls = window.__harness.calls.filter((c) => c.method === 'save_settings');
		return calls.length ? calls[calls.length - 1].params.settings : null;
	});
	check('smtp: save sends the edited recipient', !!saveCall && saveCall.smtp_to === 'edited-test@example.test', saveCall ? 'to=' + saveCall.smtp_to : 'no call');
	check('smtp: blank password is sent without inventing a secret', !!saveCall && saveCall.smtp_password === '' && saveCall.smtp_port === 443 && saveCall.smtp_security === 'tls');
	check('smtp: saved state returns to clean', (await page.evaluate(() => window.__view.refs.formState.textContent)).indexOf('已保存') >= 0);

	// SMTP success feedback.
	await page.evaluate(() => { window.__harness.flags.failTestSmtp = false; });
	const testButton = await getRef(page, 'test');
	await testButton.asElement().click();
	await waitFor(page, () => { const n = window.__view.refs.testResult; return !n.hidden && n.className.indexOf('is-success') >= 0; }, null, { timeout: 10000 });
	const successText = await page.evaluate(() => window.__view.refs.testResult.textContent);
	check('smtp: successful test shows success feedback', successText.indexOf('测试邮件') >= 0, 'text=' + successText);

	// SMTP failure feedback (business failure, not transport).
	await page.evaluate(() => { window.__harness.flags.failTestSmtp = true; });
	await testButton.asElement().click();
	await waitFor(page, () => { const n = window.__view.refs.testResult; return !n.hidden && n.className.indexOf('is-error') >= 0; }, null, { timeout: 10000 });
	const errorText = await page.evaluate(() => window.__view.refs.testResult.textContent);
	check('smtp: failed test shows actionable error (no success)', errorText.indexOf('认证失败') >= 0, 'text=' + errorText);
	await screenshot(page, label + '-smtp-error.png');
	await page.evaluate(() => { window.__harness.flags.failTestSmtp = false; });
}

/* ---------------------------------------------------------- state screens */

async function testResponsiveDetail(page, label) {
	const target = await page.evaluate(() => {
		const view = window.__view;
		const message = view.items.find((m) => !m.read) || view.items[0];
		return { id: message.id, sender: message.sender };
	});
	const openButton = await messageButton(page, target.id, 'open');
	await openButton.click();
	await waitFor(page, (id) => window.__view.selected && window.__view.selected.id === id, target.id);
	const detailOpen = await page.evaluate(() => window.__view.detailOpen && window.__view.refs.detail.open);
	check(label + ': opening a message shows the detail view', detailOpen);
	await screenshot(page, label + '-inbox-detail.png');
	await assertNoOverflow(page, 'inbox detail ' + label);
}

async function testEmpty(browser, baseUrl) {
	const { context, page, errors, boot } = await bootPage(browser, baseUrl, DESKTOP, 'empty');
	check('empty scenario: boots without error', boot.ready && !boot.error, boot.error);
	const info = await page.evaluate(() => ({
		items: window.__view.items.length,
		empty: !!window.__view.refs.messageList.querySelector('.sms-list-empty'),
		total: window.__view.snapshot.counts.total
	}));
	check('empty scenario: shows the empty state and zero count', info.items === 0 && info.empty && info.total === 0, JSON.stringify(info));
	await screenshot(page, 'desktop-inbox-empty.png');
	check('empty scenario: no JS errors', errors.length === 0, errors.join(' | '));
	await context.close();
}

async function testError(browser, baseUrl) {
	const { context, page, errors, boot } = await bootPage(browser, baseUrl, DESKTOP, 'error');
	check('error scenario: boots without crash', boot.ready, boot.error);
	const info = await page.evaluate(() => ({
		alertHidden: window.__view.refs.alert.hidden,
		alertText: window.__view.refs.alert.textContent,
		items: window.__view.items.length
	}));
	check('error scenario: shows an actionable alert and no fake success', info.alertHidden === false && info.alertText.indexOf('合成错误') >= 0, JSON.stringify(info));
	await screenshot(page, 'desktop-inbox-error.png');
	check('error scenario: no unexpected JS errors', errors.length === 0, errors.join(' | '));
	await context.close();
}

/* ------------------------------------------------------------------- main */

async function main() {
	if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

	console.log('Starting preview server (real view + mock RPC, synthetic data)...');
	const { server, baseUrl } = await start({ port: 0 });
	console.log('  base: ' + baseUrl);

	let browser;
	const sessions = [];
	try {
		const playwright = loadPlaywright();
		browser = await launchBrowser(playwright.chromium);
		// Desktop.
		console.log('\n[desktop 1440x900]');
		const desktop = await bootPage(browser, baseUrl, DESKTOP, 'default');
		sessions.push(desktop);
		check('default scenario: real view boots without error', desktop.boot.ready && !desktop.boot.error, desktop.boot.error);
		await testInbox(desktop.page);
		await testTabHistory(desktop.page);
		await testSmtp(desktop.page, 'desktop');
		check('desktop: no JS errors during interactions', desktop.errors.length === 0, desktop.errors.join(' | '));
		await desktop.context.close();

		// Mobile.
		console.log('\n[mobile 390x844]');
		const mobile = await bootPage(browser, baseUrl, MOBILE, 'default');
		sessions.push(mobile);
		check('mobile: real view boots without error', mobile.boot.ready && !mobile.boot.error, mobile.boot.error);
		await assertFlatLayout(mobile.page, 'mobile');
		await screenshot(mobile.page, 'mobile-inbox.png');
		await assertNoOverflow(mobile.page, 'inbox mobile');
		// Open the SMTP tab through the ref to reach the settings screen.
		const mobileSmtpTab = await getRef(mobile.page, 'smtpTab');
		await mobileSmtpTab.asElement().click();
		await waitFor(mobile.page, () => window.__view.refs.smtpPanel.hidden === false);
		await testSmtp(mobile.page, 'mobile');
		const mobileInboxTab = await getRef(mobile.page, 'inboxTab');
		await mobileInboxTab.asElement().click();
		await waitFor(mobile.page, () => window.__view.refs.inboxPanel.hidden === false);
		await testResponsiveDetail(mobile.page, 'mobile');
		check('mobile: no JS errors during interactions', mobile.errors.length === 0, mobile.errors.join(' | '));
		await mobile.context.close();

		await testWidthsAndDeepLink(browser, baseUrl);
		await testCompose(browser, baseUrl, DESKTOP, 'desktop');
		await testCompose(browser, baseUrl, MOBILE, 'mobile');
		await testMissingComposeModem(browser, baseUrl);
		await testFilteredDetailFocus(browser, baseUrl);
		await testNativeDomChildren(browser, baseUrl);

		// State screens.
		console.log('\n[empty / error states]');
		await testEmpty(browser, baseUrl);
		await testError(browser, baseUrl);
	} finally {
		for (const session of sessions) {
			if (session.context && !session.closed) {
				try { await session.context.close(); } catch (error) { /* already closed */ }
			}
		}
		if (browser) await browser.close();
		await new Promise((resolve) => server.close(resolve));
	}

	console.log('\n' + '='.repeat(56));
	console.log('Browser validation: ' + results.pass + ' passed, ' + results.fail + ' failed.');
	console.log('Screenshots: artifacts/ui-send/');
	if (results.fail) {
		console.log('Failures:');
		results.notes.filter((n) => !n.ok).forEach((n) => console.log('  - ' + n.label + (n.detail ? '  [' + n.detail + ']' : '')));
		process.exitCode = 1;
	}
	return results;
}

main().catch((error) => {
	console.error('Browser validation crashed:', error && error.stack || error);
	process.exitCode = 1;
});
