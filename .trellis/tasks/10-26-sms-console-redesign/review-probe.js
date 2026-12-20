'use strict';

/*
 * Reviewer probe (owned by w2M:p4, review/docs worker).
 *
 * Supplements tests/ui-browser.js with checks the driver does not cover:
 *   - computed contrast ratios of the muted/secondary text tokens
 *   - whether the fixed-height console shell keeps long forms reachable
 *     (internal scroll on .sms-console-main) instead of clipping them
 *   - visible keyboard focus ring on real controls
 *   - dir="auto" on the SMS body (RTL safety)
 *   - a hostile long unbroken token and an RTL body do not overflow
 *   - prefers-reduced-motion actually disables transitions
 *   - heading/label semantics
 *
 * It never edits production files and only reads the real view JS + CSS
 * through tools/ui-preview/server.js. Run from the repo root:
 *   node .trellis/tasks/10-26-sms-console-redesign/review-probe.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const { start } = require(path.join(REPO, 'tools', 'ui-preview', 'server.js'));

const results = [];
function check(label, ok, detail) {
	results.push({ label, ok: !!ok, detail: detail || null });
	console.log((ok ? '    ok  - ' : '    FAIL- ') + label + (ok || !detail ? '' : '  [' + detail + ']'));
}

function loadPlaywright() {
	const candidates = [
		process.env.PLAYWRIGHT_MODULE,
		'playwright-core',
		'playwright',
		path.resolve('D:/My2KProjects/cnb2api-panel/web/node_modules/playwright-core')
	].filter(Boolean);
	let last;
	for (const candidate of candidates) {
		try {
			const mod = require(candidate);
			if (mod && mod.chromium) return mod;
		} catch (error) { last = error; }
	}
	throw new Error('Playwright not found: ' + (last && last.message));
}

async function boot(browser, baseUrl, viewport, scenario, reducedMotion) {
	const context = await browser.newContext({
		viewport,
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		deviceScaleFactor: 1,
		reducedMotion: reducedMotion ? 'reduce' : 'no-preference'
	});
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
	page.on('console', (message) => { if (message.type() === 'error') errors.push('console: ' + message.text()); });
	await page.goto(baseUrl + '/?scenario=' + (scenario || 'default') + '&banner=0', { waitUntil: 'load' });
	await page.waitForFunction(() => window.__ready === true || (window.__harness && window.__harness.bootError), undefined, { timeout: 20000 });
	return { context, page, errors };
}

/* ------------------------------------------------------------- contrast */

const CONTRAST_FN = `(function(){
	function parse(c){
		var m = String(c).match(/rgba?\\(([^)]+)\\)/);
		if (!m) return null;
		var p = m[1].split(',').map(function(v){ return parseFloat(v); });
		return { r:p[0], g:p[1], b:p[2], a:p.length>3?p[3]:1 };
	}
	function lin(c){ c/=255; return c <= 0.03928 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4); }
	function L(rgb){ return 0.2126*lin(rgb.r) + 0.7152*lin(rgb.g) + 0.0722*lin(rgb.b); }
	function bgOf(el){
		var node = el;
		while (node && node !== document.documentElement) {
			var b = parse(getComputedStyle(node).backgroundColor);
			if (b && b.a > 0.9) return b;
			node = node.parentElement;
		}
		return { r:255, g:255, b:255, a:1 };
	}
	function ratio(el){
		var fg = parse(getComputedStyle(el).color);
		if (!fg) return null;
		var bg = bgOf(el);
		var l1 = L(fg), l2 = L(bg);
		var hi = Math.max(l1,l2), lo = Math.min(l1,l2);
		return Math.round(((hi+0.05)/(lo+0.05))*100)/100;
	}
	var groups = {
		'muted .sms-message-preview': '.sms-message-preview',
		'muted .sms-list-count': '.sms-list-count',
		'muted .sms-stat-caption': '.sms-stat-caption',
		'muted .sms-app-footer': '.sms-app-footer',
		'secondary .sms-stat-top': '.sms-stat-top',
		'secondary .sms-message-sender': '.sms-message-sender',
		'body .sms-message-body': '.sms-message-body',
		'chip success': '.sms-status-success',
		'chip warning': '.sms-status-warning',
		'chip danger': '.sms-status-danger',
		'field hint': '.sms-field-hint',
		'nav item': '.sms-nav-item'
	};
	var out = {};
	Object.keys(groups).forEach(function(key){
		var el = document.querySelector(groups[key]);
		if (el) out[key] = { ratio: ratio(el), size: getComputedStyle(el).fontSize, weight: getComputedStyle(el).fontWeight, color: getComputedStyle(el).color };
	});
	return out;
})()`;

/* ---------------------------------------------------------------- main */

async function main() {
	if (!fs.existsSync(path.join(REPO, 'artifacts', 'ui-redesign'))) {
		fs.mkdirSync(path.join(REPO, 'artifacts', 'ui-redesign'), { recursive: true });
	}
	const { server, baseUrl } = await start({ port: 0 });
	const playwright = loadPlaywright();
	const browser = await playwright.chromium.launch({ headless: true, args: ['--no-sandbox'] });

	let exitOk = true;
	try {
		/* ---------- desktop ---------- */
		console.log('\n[probe desktop 1440x900]');
		const desktop = await boot(browser, baseUrl, { width: 1440, height: 900 }, 'default');
		const page = desktop.page;

		// Contrast.
		const contrast = await page.evaluate(CONTRAST_FN);
		Object.keys(contrast).forEach((key) => {
			const item = contrast[key];
			const large = parseFloat(item.size) >= 18.66 || (parseFloat(item.size) >= 14 && Number(item.weight) >= 700);
			const need = large ? 3 : 4.5;
			check('contrast ' + key + ' = ' + item.ratio + ':1 (' + item.size + '/w' + item.weight + ', need ' + need + ')', item.ratio >= need, 'ratio ' + item.ratio + ' < ' + need);
		});

		// dir=auto + text safety on the rendered body.
		await page.evaluate(() => {
			const view = window.__view;
			view.selectMessage(view.items[0]);
		});
		await page.waitForFunction(() => window.__view.selected && !!document.querySelector('.sms-message-body'));
		const body = await page.evaluate(() => {
			const node = document.querySelector('.sms-message-body');
			return { dir: node.getAttribute('dir'), whiteSpace: getComputedStyle(node).whiteSpace, tag: node.tagName, scripts: document.querySelectorAll('.sms-message-body script').length, innerHTML: node.innerHTML };
		});
		check('detail body keeps dir="auto" for RTL SMS', body.dir === 'auto', 'dir=' + body.dir);
		check('detail body renders as text (no script elements)', body.scripts === 0, 'scripts=' + body.scripts);
		check('detail body preserves line breaks', body.whiteSpace === 'pre-wrap', 'white-space=' + body.whiteSpace);

		// Hostile content: a very long unbroken token and an RTL body injected as text.
		const hostile = await page.evaluate(() => {
			const view = window.__view;
			view.selected.text = 'A'.repeat(400) + ' ' + '\u05e2\u05d1\u05e8\u05d9\u05ea '.repeat(30) + 'username@example.test';
			view.renderDetail();
			const node = document.querySelector('.sms-message-body');
			const de = document.documentElement;
			return { scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, bodyWidth: Math.round(node.getBoundingClientRect().width) };
		});
		check('long unbroken token + RTL does not overflow the page', hostile.scrollWidth <= hostile.clientWidth + 1, JSON.stringify(hostile));

		// Keyboard focus ring must be visible on the first control.
		const focusRing = await page.evaluate(() => {
			const target = window.__view.refs.inboxTab;
			target.focus();
			const style = getComputedStyle(target);
			return { outlineWidth: style.outlineWidth, outlineStyle: style.outlineStyle, outlineColor: style.outlineColor, active: document.activeElement === target };
		});
		check('keyboard focus shows a visible outline on the tab', focusRing.active && focusRing.outlineStyle !== 'none' && parseFloat(focusRing.outlineWidth) >= 2, JSON.stringify(focusRing));

		// SMTP form reachability inside the fixed-height shell.
		const smtp = await page.evaluate(() => {
			window.__view.switchTab('smtp');
			const main = document.querySelector('.sms-console-main');
			const shell = document.querySelector('.sms-console-shell');
			const save = window.__view.refs.save;
			const panel = document.querySelector('.sms-smtp-config');
			const before = main.scrollTop;
			save.scrollIntoView({ block: 'center' });
			const rect = save.getBoundingClientRect();
			const mainRect = main.getBoundingClientRect();
			return {
				mainScrollable: main.scrollHeight > main.clientHeight + 1,
				canScroll: main.scrollTop > before || main.scrollHeight > main.clientHeight + 1,
				shellHeight: Math.round(shell.getBoundingClientRect().height),
				viewport: window.innerHeight,
				mainClient: main.clientHeight,
				mainScrollHeight: main.scrollHeight,
				saveTop: Math.round(rect.top),
				saveBottom: Math.round(rect.bottom),
				mainTop: Math.round(mainRect.top),
				mainBottom: Math.round(mainRect.bottom),
				saveVisible: rect.top >= mainRect.top - 1 && rect.bottom <= mainRect.bottom + 1,
				panelVisible: !!panel
			};
		});
		check('smtp: fixed-height shell scrolls internally instead of clipping', smtp.mainScrollable && smtp.canScroll, JSON.stringify(smtp));
		check('smtp: 保存设置 becomes visible after scrolling the console', smtp.saveVisible, JSON.stringify({ saveTop: smtp.saveTop, saveBottom: smtp.saveBottom, mainTop: smtp.mainTop, mainBottom: smtp.mainBottom }));

		// Heading order.
		const headings = await page.evaluate(() => Array.from(document.querySelectorAll('.sms-app h1,.sms-app h2,.sms-app h3')).map((h) => h.tagName + ':' + h.textContent.trim().slice(0, 18)));
		check('headings start at h2 (no skipped h1 inside the view)', !headings.some((h) => h.startsWith('H1')), headings.join(' | '));
		check('headings do not skip from h2 to h4+', !headings.some((h) => h.startsWith('H4') || h.startsWith('H5')), headings.join(' | '));

		// Accessible names on icon-only buttons.
		const names = await page.evaluate(() => {
			const bad = [];
			document.querySelectorAll('.sms-app button').forEach((btn) => {
				const text = (btn.textContent || '').trim();
				const label = btn.getAttribute('aria-label') || btn.getAttribute('title') || '';
				if (!text && !label) bad.push(btn.className || btn.tagName);
			});
			return bad;
		});
		check('every icon-only button has an accessible name', names.length === 0, names.join(', '));

		check('desktop: no JS errors during probe', desktop.errors.length === 0, desktop.errors.join(' | '));
		await desktop.context.close();

		/* ---------- mobile ---------- */
		console.log('\n[probe mobile 390x844]');
		const mobile = await boot(browser, baseUrl, { width: 390, height: 844 }, 'default');
		const mpage = mobile.page;
		const mContrast = await mpage.evaluate(CONTRAST_FN);
		Object.keys(mContrast).forEach((key) => {
			const item = mContrast[key];
			const large = parseFloat(item.size) >= 18.66 || (parseFloat(item.size) >= 14 && Number(item.weight) >= 700);
			const need = large ? 3 : 4.5;
			check('mobile contrast ' + key + ' = ' + item.ratio + ':1 (need ' + need + ')', item.ratio >= need, 'ratio ' + item.ratio);
		});

		const mobileLayout = await mpage.evaluate(() => {
			window.__view.selectMessage(window.__view.items[0]);
			const app = document.querySelector('.sms-app');
			const rail = document.querySelector('.sms-console-nav');
			const navRect = rail.getBoundingClientRect();
			const de = document.documentElement;
			return {
				detailOpen: app.classList.contains('sms-detail-open'),
				railIsRow: getComputedStyle(rail).flexDirection === 'row',
				railWidth: Math.round(navRect.width),
				viewport: de.clientWidth,
				scrollWidth: de.scrollWidth,
				listHidden: getComputedStyle(document.querySelector('.sms-list-panel')).display === 'none'
			};
		});
		check('mobile: rail becomes a horizontal top nav', mobileLayout.railIsRow, JSON.stringify(mobileLayout));
		check('mobile: opened message hides the list and shows detail', mobileLayout.detailOpen && mobileLayout.listHidden, JSON.stringify(mobileLayout));
		check('mobile: no horizontal overflow with detail open', mobileLayout.scrollWidth <= mobileLayout.viewport + 1, JSON.stringify(mobileLayout));
		check('mobile: no JS errors during probe', mobile.errors.length === 0, mobile.errors.join(' | '));
		await mobile.context.close();

		/* ---------- reduced motion ---------- */
		console.log('\n[probe reduced motion]');
		const reduced = await boot(browser, baseUrl, { width: 1440, height: 900 }, 'default', true);
		const motion = await reduced.page.evaluate(() => {
			const tab = window.__view.refs.inboxTab;
			const button = document.querySelector('.sms-button');
			return {
				tab: getComputedStyle(tab).transitionDuration,
				button: button ? getComputedStyle(button).transitionDuration : null
			};
		});
		const isZero = (v) => !v || v.split(',').every((part) => parseFloat(part) === 0);
		check('prefers-reduced-motion disables transitions', isZero(motion.tab) && isZero(motion.button), JSON.stringify(motion));
		await reduced.context.close();
	} finally {
		await browser.close();
		server.close();
	}

	const failed = results.filter((r) => !r.ok);
	console.log('\n' + '='.repeat(56));
	console.log('Reviewer probe: ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed.');
	if (failed.length) {
		exitOk = false;
		failed.forEach((f) => console.log('  - ' + f.label + '  [' + f.detail + ']'));
		process.exitCode = 1;
	}
	return exitOk;
}

main().catch((error) => {
	console.error('Probe crashed:', error && error.stack || error);
	process.exitCode = 2;
});
