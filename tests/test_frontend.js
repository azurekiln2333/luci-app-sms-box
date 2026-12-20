'use strict';

// Exercise the native LuCI view without a browser or third-party DOM packages.
// The mock models only DOM operations used by this view; deployment still gets
// a real-browser review by the integration task.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Node {
	constructor(tag, text) { this.tagName = tag; this._text = text || ''; this.children = []; this.attrs = {}; this.hidden = false; this.value = ''; this.scrollTop = 0; this.className = ''; this.classList = { toggle: (name, enabled) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); if (enabled === undefined ? !set.has(name) : enabled) set.add(name); else set.delete(name); this.className = [...set].join(' '); }, add: name => this.classList.toggle(name, true), remove: name => this.classList.toggle(name, false), contains: name => this.className.split(/\s+/).includes(name) }; }
	set textContent(value) { this._text = String(value); this.children = []; }
	get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
	get firstChild() { return this.children[0] || null; }
	appendChild(child) { if (child) { this.children.push(child); child.parentNode = this; } return child; }
	removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
	setAttribute(name, value) { this.attrs[name] = String(value); if (name === 'class') this.className = value; }
	getAttribute(name) { return this.attrs[name] == null ? this[name] : this.attrs[name]; }
	focus() { this.focused = true; }
	showModal() { this.open = true; }
	close() { this.open = false; }
	remove() { if (this.parentNode) this.parentNode.removeChild(this); }
	reportValidity() { return true; }
	select() {}
}

function setup(initialHash) {
	const calls = [], polling = [], timers = [], declarations = [];
	const head = new Node('head');
	const document = { head, createElementNS: (ns, name) => { const node = new Node(name); node.namespace = ns; return node; }, createTextNode: text => new Node('#text', text), getElementById: id => head.children.find(node => node.id === id) || null, execCommand: () => true };
	function E(tag, attrs, children) {
		const node = new Node(tag);
		Object.entries(attrs || {}).forEach(([key, value]) => { if (key === 'class') node.className = value; else node[key] = value; });
		// Native LuCI stringifies array primitives and parses scalar strings as
		// HTML. This small mock rejects scalar markup instead of faking a parser;
		// the real-browser harness exercises the actual HTML branch.
		if (Array.isArray(children)) children.forEach(child => node.appendChild(child instanceof Node ? child : document.createTextNode(String(child))));
		else if (children instanceof Node) node.appendChild(children);
		else if (children != null) {
			assert.doesNotMatch(String(children), /[<>]/, 'Native LuCI parses scalar children as HTML; pass dynamic text in an array or a text node');
			node.appendChild(document.createTextNode(String(children)));
		}
		return node;
	}
	const settings = { enabled: true, interval: 5, data_dir: '/mnt/sda4/sms-inbox', smtp_enabled: false, smtp_host: 'mail.smtp2go.com', smtp_port: 443, smtp_security: 'tls', smtp_username: 'test-user', smtp_from: 'from@example.test', smtp_to: 'to@example.test', smtp_password_set: true, forward_existing: false, subject_prefix: '[短信]' };
	const stored = [{ id: 'real-1', modem: 'wwmodem_auto', device: 'EC200U', storage: 'ME', sender: '10000', text: '<script>alert("sms")</script> 短信正文', timestamp: '2026-10-25 10:30:00 +08:00', received_at: 1792895400, read: false, starred: false, forward_status: 'historical', forward_attempts: 0 }];
	const status = () => ({ ok: true, service: { running: true, last_scan: 1792895400, poll_interval: 5 }, storage: { path: '/mnt/sda4/sms-inbox/inbox.sqlite3', available: true, free_bytes: 100000000000 }, counts: { total: stored.length, unread: stored.filter(m => !m.read).length, starred: stored.filter(m => m.starred).length, forwarded: 0, pending: 0 }, modems: [{ id: 'wwmodem_auto', label: 'EC200U', state: 'REGISTERING', stores: { SM: { count: 0 }, ME: { count: 1 } } }], smtp: { enabled: false, configured: true }, history: [] });
	let messagesOverride = null, saveOverride = null, sendOverride = null, modemsOverride = null, testError = false;
	const rpc = { declare: signature => { declarations.push(signature); return (...args) => {
		const params = args[0] || {};
		calls.push({ method: signature.method, params: JSON.parse(JSON.stringify(params)) });
		if (signature.method === 'status') return Promise.resolve(status());
		if (signature.method === 'get_settings') return Promise.resolve({ ok: true, settings: { ...settings } });
		if (signature.method === 'modems') return modemsOverride ? modemsOverride() : Promise.resolve({ ok: true, modems: [{ id: 'wwmodem_auto', label: 'EC200U', ready: true }, { id: 'second', label: 'Second modem', ready: true }] });
		if (signature.method === 'send_sms') return sendOverride ? sendOverride(params) : Promise.resolve({ ok: true, parts: 1, refs: [42], message: '模块已接受短信。' });
		if (signature.method === 'messages') {
			if (messagesOverride) return messagesOverride(params);
			const rows = stored.filter(m => (params.filter !== 'unread' || !m.read) && (params.filter !== 'starred' || m.starred) && (!params.store || params.store === m.storage));
			return Promise.resolve({ ok: true, messages: rows.map(m => ({ ...m })), total: rows.length });
		}
		if (signature.method === 'update') { Object.assign(stored.find(m => m.id === params.id), params); return Promise.resolve({ ok: true }); }
		if (signature.method === 'save_settings') { if (saveOverride) return saveOverride(params); Object.assign(settings, params.settings); delete settings.smtp_password; return Promise.resolve({ ok: true, settings: { ...settings } }); }
		if (signature.method === 'test_smtp') return Promise.resolve(testError ? { ok: false, error: 'smtp_auth', message: '邮箱认证失败' } : { ok: true });
		return Promise.resolve({ ok: true });
	}; } };
	const listeners = {}, hashes = [initialHash || '']; let hashIndex = 0;
	const location = { get hash() { return hashes[hashIndex]; }, set hash(value) {
		const next = value[0] === '#' ? value : '#' + value;
		if (next === hashes[hashIndex]) return;
		hashes.splice(hashIndex + 1); hashes.push(next); hashIndex++;
		(listeners.hashchange || []).forEach(fn => fn());
	} };
	const window = { isSecureContext: false, location,
		addEventListener: (type, fn) => { (listeners[type] || (listeners[type] = [])).push(fn); },
		removeEventListener: (type, fn) => { listeners[type] = (listeners[type] || []).filter(item => item !== fn); },
		history: { back() { if (hashIndex) { hashIndex--; (listeners.hashchange || []).forEach(fn => fn()); } } }
	};
	const context = { console, document, E, view: { extend: value => value }, rpc, ui: { showModal() {}, hideModal() {} }, poll: { add: (fn, interval) => polling.push({ fn, interval }) }, L: { resource: path => '/luci-static/resources/' + path }, navigator: {}, window, setTimeout: fn => timers.push(fn), clearTimeout() {} };
	const source = fs.readFileSync('htdocs/luci-static/resources/view/sms-inbox.js', 'utf8');
	const definition = vm.runInNewContext('(function() {' + source + '\n})()', context);
	return { page: definition, calls, declarations, polling, stored, settings, window, E, setMessages: handler => { messagesOverride = handler; }, setSave: handler => { saveOverride = handler; }, setSend: handler => { sendOverride = handler; }, setModems: handler => { modemsOverride = handler; }, setTestError: value => { testError = value; } };
}

async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }

async function main() {
	const env = setup(), page = env.page;
	const data = await page.load();
	const app = page.render(data);
	assert.equal(env.E('div', {}, [null, undefined, false, 0]).textContent, 'nullundefinedfalse0', 'The test DOM must expose native LuCI primitive child conversion');
	assert.equal(env.E('div', {}).textContent, '', 'Omitted children must stay empty');
	assert.throws(() => env.E('div', {}, '<b>markup</b>'), /scalar children as HTML/, 'The small mock must reject the native HTML path instead of silently treating it as text');
	assert.equal(app.className, 'sms-app');
	const nodes = [];
	(function collect(node) { nodes.push(node); node.children.forEach(collect); })(app);
	assert.equal(nodes.find(node => node.className === 'sms-message-summary').textContent, page.items[0].text, 'Complete message summaries must contain no optional-child placeholder');
	nodes.filter(node => node.className.split(' ').includes('sms-field')).forEach(field => {
		assert.equal(field.children.every(child => child.tagName !== '#text'), true, 'Fields must contain only labels, inputs and actual hints');
	});
	assert.equal(nodes.some(node => node.tagName === 'aside' || /sidebar|console-nav|inbox-layout/.test(node.className)), false, 'The plugin must not introduce a sidebar');
	assert.equal(app.children[0].className, 'sms-tabs', 'Navigation belongs in a single top tab strip');
	assert.equal(page.activeTab, 'inbox'); assert.equal(page.refs.inboxPanel.hidden, false);
	assert.equal(page.refs.detail.hidden, true, 'Detail must not reserve a column on initial render');
	await page.chooseFilter('store', 'SM');
	assert.equal(page.items.length, 0); assert.equal(page.storeRefs.SM.button.attrs['aria-pressed'], 'true');
	await page.chooseFilter('store', 'ME'); assert.equal(page.items.length, 1);
	await page.chooseFilter('store', ''); assert.equal(page.storeRefs.ME.button.attrs['aria-pressed'], 'false');
	await page.chooseFilter('filter', 'starred'); assert.equal(page.items.length, 0);
	await page.chooseFilter('filter', 'all'); assert.equal(page.items.length, 1);
	assert.equal(env.polling[0].interval, 5);
	assert.equal(page.inputs.smtp_port.value, 443);
	assert.equal(page.inputs.smtp_security.value, 'tls');
	assert.equal(page.inputs.smtp_host.value, 'mail.smtp2go.com');
	assert.equal(page.items.length, 1);
	assert.match(page.refs.messageList.textContent, /<script>alert/);
	assert.equal(page.refs.messageList.children.some(node => node.tagName === 'script'), false, 'SMS payload must remain text, never executable HTML');
	page.switchTab('smtp');
	assert.equal(page.refs.smtpPanel.hidden, false);
	assert.equal(page.refs.inboxPanel.hidden, true);
	assert.equal(env.window.location.hash, '#smtp');

	await page.updateMessage(page.items[0], { read: true });
	const update = env.calls.filter(call => call.method === 'update').at(-1);
	assert.deepEqual(Object.keys(update.params).sort(), ['id', 'read'], 'Read action must not implicitly change star state');
	assert.equal(page.items[0].read, true);
	assert.equal(page.statRefs.unread.textContent, '0');
	page.selected = { ...page.items[0], forward_status: 'partial', incomplete: true };
	page.renderDetail();
	assert.match(page.refs.detail.textContent, /等待完整短信/);
	assert.equal(page.refs.detail.children.at(-1).children[0].children[0].className, 'sms-status-chip sms-status-warning');
	page.selected = { ...page.items[0], forward_status: 'historical' };
	page.renderDetail();
	assert.match(page.refs.detail.textContent, /历史归档/);
	page.snapshot.history = [{ id: 'partial-message', sender: '10000', status: 'partial' }, { id: 'historical-message', sender: '10000', status: 'historical' }];
	page.updateStatus();
	assert.match(page.refs.history.textContent, /等待完整短信/);
	assert.match(page.refs.history.textContent, /历史归档/);
	assert.equal(page.refs.history.children[0].children[0].className, 'sms-history-symbol sms-status-warning');

	page.inputs.smtp_username.value = 'edited-but-not-saved'; page.dirty = true;
	await env.polling[0].fn();
	assert.equal(page.inputs.smtp_username.value, 'edited-but-not-saved', 'Background polling must not overwrite a form edit');
	assert.equal(page.dirty, true);
	await page.saveSettings(true);
	const saved = env.calls.filter(call => call.method === 'save_settings').at(-1).params.settings;
	assert.equal(saved.smtp_password, '', 'Blank password must be sent without inventing a replacement');
	assert.equal(saved.smtp_security, 'tls'); assert.equal(saved.smtp_port, 443);
	assert.equal(page.inputs.smtp_password.placeholder, '已保存，留空保持不变');

	let resolveOld, resolveNew;
	env.setMessages(params => new Promise(resolve => { if (params.query === 'old') resolveOld = resolve; else resolveNew = resolve; }));
	page.query = 'old'; const oldRequest = page.loadMessages();
	page.query = 'new'; const newRequest = page.loadMessages();
	resolveNew({ ok: true, messages: [{ ...env.stored[0], id: 'new-id', text: '最新搜索结果' }], total: 1 }); await newRequest;
	resolveOld({ ok: true, messages: [{ ...env.stored[0], id: 'old-id', text: '过期搜索结果' }], total: 1 }); await oldRequest;
	assert.equal(page.items[0].id, 'new-id', 'Slower obsolete search must not replace the current results');
	env.setMessages(null);

	env.setTestError(true); page.testSmtp(); await flush();
	assert.equal(page.refs.testResult.className, 'sms-test-result is-error');
	assert.match(page.refs.testResult.textContent, /邮箱认证失败/);
	const methods = env.calls.map(call => call.method);
	assert.equal(methods.lastIndexOf('save_settings') < methods.lastIndexOf('test_smtp'), true, 'Test delivery must use newly saved settings');

	const paged = setup(), rows = Array.from({ length: 320 }, (_, i) => ({ ...paged.stored[0], id: 'row-' + i, read: true }));
	paged.setMessages(params => Promise.resolve({ ok: true, messages: rows.slice(params.offset, params.offset + Math.min(params.limit, 200)), total: rows.length }));
	paged.page.render(await paged.page.load());
	for (let i = 0; i < 4; i++) await paged.page.loadMessages(true);
	assert.equal(paged.page.items.length, 250);
	paged.page.selected = paged.page.items[230];
	paged.page.refs.messageList.scrollTop = 247;
	await paged.page.refresh(false);
	assert.equal(paged.page.items.length, 250, 'Polling must refresh all 250 loaded rows despite the 200-row API limit');
	assert.deepEqual(Array.from(paged.page.items, item => item.id), rows.slice(0, 250).map(item => item.id), 'Refresh must retain server ordering across pages');
	assert.equal(paged.page.selected.id, 'row-230');
	assert.equal(paged.page.refs.messageList.scrollTop, 247);
	assert.equal(paged.calls.some(call => call.method === 'messages' && call.params.offset === 200 && call.params.limit === 50), true);
	await paged.page.loadMessages(true);
	assert.equal(paged.page.items.length, 300);
	assert.equal(paged.calls.filter(call => call.method === 'messages').at(-1).params.offset, 250, 'Load-more offset must follow the retained rows');

	const editing = setup(); editing.page.render(await editing.page.load());
	let finishSave;
	editing.setSave(params => new Promise(resolve => { finishSave = () => {
		Object.assign(editing.settings, params.settings); delete editing.settings.smtp_password;
		resolve({ ok: true, settings: { ...editing.settings, smtp_password_set: true } });
	}; }));
	editing.page.inputs.smtp_to.value = 'submitted@example.test';
	editing.page.inputs.smtp_password.value = 'submitted-secret';
	const pendingSave = editing.page.saveSettings(true);
	editing.page.inputs.smtp_to.value = 'newer-edit@example.test';
	editing.page.inputs.smtp_password.value = 'newer-unsaved-secret';
	editing.page.inputs.smtp_to.input();
	finishSave(); await pendingSave;
	assert.equal(editing.settings.smtp_to, 'submitted@example.test', 'Server mock must retain the submitted snapshot');
	assert.equal(editing.page.inputs.smtp_to.value, 'newer-edit@example.test');
	assert.equal(editing.page.inputs.smtp_password.value, 'newer-unsaved-secret', 'A password edited during save must not be erased by its older response');
	assert.equal(editing.page.dirty, true);
	assert.equal(editing.page.refs.formState.textContent, '有尚未保存的修改');
	assert.equal(editing.page.refs.save.disabled, false);

	const routing = setup('#smtp'); routing.page.render(await routing.page.load());
	assert.equal(routing.page.activeTab, 'smtp', 'A direct #smtp link must open the forwarding panel');
	routing.page.inputs.smtp_to.value = 'unsaved@example.test'; routing.page.dirty = true;
	routing.page.switchTab('inbox'); assert.equal(routing.window.location.hash, '#inbox');
	routing.window.history.back(); assert.equal(routing.page.activeTab, 'smtp', 'Browser back must restore the previous panel');
	assert.equal(routing.page.inputs.smtp_to.value, 'unsaved@example.test'); assert.equal(routing.page.dirty, true);
	routing.page.handleTabKeys({ target: routing.page.refs.smtpTab, key: 'Home', preventDefault() {} });
	assert.equal(routing.page.refs.inboxTab.tabIndex, 0); assert.equal(routing.page.refs.smtpTab.tabIndex, -1);
	assert.equal(routing.page.activeTab, 'inbox');
	routing.page.selectMessage(routing.page.items[0]); await flush();
	assert.equal(routing.page.refs.detail.open, true); assert.equal(routing.page.detailOpen, true);
	routing.page.copyMessage(routing.page.selected.text);
	assert.equal(routing.page.refs.detailNotice.hidden, false); assert.match(routing.page.refs.detailNotice.textContent, /已复制/);
	routing.page.showError('剪贴板不可用');
	assert.equal(routing.page.refs.detailNotice.getAttribute('role'), 'alert'); assert.match(routing.page.refs.detailNotice.textContent, /剪贴板不可用/);
	routing.page.renderDetail(); assert.equal(routing.page.refs.detailNotice.hidden, false, 'Refreshing detail must retain actionable feedback');
	routing.page.clearError(); assert.equal(routing.page.refs.detailNotice.hidden, true);
	routing.page.closeDetail(); assert.equal(routing.page.refs.detail.open, false); assert.equal(routing.page.refs.detail.hidden, true);
	assert.equal(routing.page.messageRefs[routing.page.selected.id].focused, true, 'Closing detail must return focus to the current list row');
	assert.match(routing.page.refs.detail.textContent, /短信正文/);

	const literalNull = setup(); literalNull.stored[0].text = 'null'; literalNull.stored[0].read = true;
	literalNull.page.render(await literalNull.page.load());
	assert.equal(literalNull.page.refs.messageList.children[0].children[0].children[1].textContent, 'null', 'A real SMS body containing null must stay intact without an appended placeholder');
	literalNull.page.selectMessage(literalNull.page.items[0]);
	const detailContent = literalNull.page.refs.detail.children.find(node => node.className === 'sms-detail-content');
	assert.equal(detailContent.children.every(node => node.tagName !== '#text'), true, 'A complete detail must omit the optional warning node');
	assert.equal(detailContent.children.find(node => node.className === 'sms-message-body').textContent, 'null', 'The legitimate null SMS body must not be filtered');

	const untrusted = setup(), markup = '<b>literal null &amp; SMS</b>';
	Object.assign(untrusted.stored[0], { text: markup, sender: markup, device: markup, timestamp: markup, forward_error: markup, read: true });
	untrusted.page.render(await untrusted.page.load());
	untrusted.page.selectMessage(untrusted.page.items[0]);
	untrusted.page.snapshot.smtp.last_error = markup; untrusted.page.snapshot.smtp.last_success = markup;
	untrusted.page.snapshot.history = [{ sender: markup, error: markup, at: markup, status: 'failed' }];
	untrusted.page.updateStatus(); untrusted.page.showError(markup); untrusted.page.toast(markup);
	assert.match(untrusted.page.refs.messageList.textContent, /<b>literal null &amp; SMS<\/b>/);
	assert.match(untrusted.page.refs.detail.textContent, /<b>literal null &amp; SMS<\/b>/);
	assert.match(untrusted.page.refs.history.textContent, /<b>literal null &amp; SMS<\/b>/);
	assert.equal(untrusted.page.button(markup, 'mail', function() {}).children[1].textContent, markup);
	assert.equal(untrusted.page.field(markup, 'text_probe', 'text', '', markup).textContent, markup + markup);
	assert.equal(untrusted.page.toggle('toggle_probe', markup, markup, false).textContent, markup + markup);

	const compose = setup('#send'); compose.page.render(await compose.page.load());
	const sender = compose.page, sendCalls = () => compose.calls.filter(call => call.method === 'send_sms');
	assert.equal(sender.activeTab, 'send'); assert.equal(sender.refs.sendPanel.hidden, false);
	assert.deepEqual(Array.from(sender.tabs(), tab => tab.id), ['inbox', 'send', 'smtp']);
	assert.equal(sender.refs.sendTab.tabIndex, 0); assert.equal(sender.refs.smtpTab.tabIndex, -1);
	assert.deepEqual(Object.keys(compose.declarations.find(item => item.method === 'send_sms').params).sort(), ['modem', 'number', 'text']);
	assert.equal(sender.compose.modem, 'wwmodem_auto', 'Ready modem may be selected automatically before manual choice');
	const draft = (number, text) => { sender.refs.composeNumber.value = number; sender.refs.composeText.value = text; sender.updateComposeState(); };
	for (const [number, text] of [['', 'body'], ['１２３', 'body'], ['+123456789012345678901', 'body'], ['+123', ' \n '], ['+123', '😀'.repeat(1001)], ['+123', '\uD800'], ['+123', 'a\u0000b']]) {
		draft(number, text); await sender.sendSms();
		assert.equal(sender.refs.composeSend.disabled, true); assert.equal(sendCalls().length, 0, 'Invalid drafts must never invoke the send RPC');
	}
	draft('+123', '😀'.repeat(1000));
	assert.equal(sender.refs.composeSend.disabled, false, 'The 1,000-character limit counts Unicode code points, not UTF-16 units');
	assert.match(sender.refs.composeCount.textContent, /1,000 \/ 1,000/);
	const original = '  第一行😀\n<script>not markup</script>  ';
	draft('+8613800000000', original);
	let finishSend;
	compose.setSend(() => new Promise(resolve => { finishSend = resolve; }));
	const pending = sender.sendSms(), duplicate = sender.sendSms();
	assert.equal(pending, duplicate); await flush(); assert.equal(sendCalls().length, 1);
	assert.equal(sender.compose.pending, true);
	assert.equal([sender.refs.composeModem, sender.refs.composeNumber, sender.refs.composeText, sender.refs.composeSend, sender.refs.composeRefresh].every(input => input.disabled), true);
	sender.switchTab('smtp'); await sender.refresh(false); sender.switchTab('send');
	assert.equal(sender.refs.composeText.value, original); assert.equal(sender.refs.composeNumber.value, '+8613800000000');
	assert.match(sender.refs.composeResult.textContent, /正在提交/);
	assert.deepEqual(sendCalls()[0].params, { modem: 'wwmodem_auto', number: '+8613800000000', text: original });
	finishSend({ ok: true, parts: 2, refs: [7, 8], message: '<b>accepted</b>' }); await pending;
	assert.equal(sender.refs.composeText.value, ''); assert.equal(sender.refs.composeNumber.value, '+8613800000000');
	assert.equal(sender.compose.pending, false); assert.equal(sender.refs.composeNumber.disabled, false);
	assert.match(sender.refs.composeResult.textContent, /模块已接受 2 段短信/); assert.match(sender.refs.composeResult.textContent, /<b>accepted<\/b>/);
	assert.match(sender.refs.composeResult.textContent, /不代表收件人已收到/);
	draft('+123', original);
	compose.setSend(() => Promise.resolve({ ok: false, error: 'partial', message: '<img src=x> failure', sent: 1, uncertain: true })); await sender.sendSms();
	assert.equal(sender.refs.composeText.value, original); assert.match(sender.refs.composeResult.className, /is-warning/);
	assert.match(sender.refs.composeResult.textContent, /发送结果未知/); assert.match(sender.refs.composeResult.textContent, /已确认提交 1 段/); assert.match(sender.refs.composeResult.textContent, /<img src=x>/);
	compose.setSend(() => Promise.resolve({ ok: false, error: 'rejected', message: '模块拒绝发送。', sent: 0 })); await sender.sendSms();
	assert.match(sender.refs.composeResult.className, /is-error/); assert.equal(sender.refs.composeText.value, original);
	compose.setSend(() => Promise.reject(new Error('transport timeout'))); await sender.sendSms();
	assert.match(sender.refs.composeResult.textContent, /发送结果未知/); assert.equal(sender.refs.composeText.value, original);
	compose.setSend(() => Promise.resolve({ ok: true })); await sender.sendSms();
	assert.match(sender.refs.composeResult.textContent, /发送结果未知/, 'Invalid post-dispatch replies must not show success');
	for (const reply of [
		{ ok: true, parts: 1, refs: [{}] },
		{ ok: true, parts: 1, refs: [true] },
		{ ok: true, parts: 1, refs: [-1] },
		{ ok: false },
		{ ok: false, error: {} },
		{ ok: false, error: {}, sent: 2 },
		{ ok: false, error: 'rejected', message: 'Invalid confirmed count', sent: -1 }
	]) {
		compose.setSend(() => Promise.resolve(reply)); await sender.sendSms();
		assert.match(sender.refs.composeResult.textContent, /发送结果未知/, 'Malformed send replies must leave the outcome unknown: ' + JSON.stringify(reply));
		assert.equal(sender.refs.composeText.value, original, 'Malformed send replies must preserve the submitted draft');
		if (reply.sent === 2) assert.match(sender.refs.composeResult.textContent, /已确认提交 2 段/, 'Unknown replies must preserve a valid confirmed partial count');
	}
	const attempts = sendCalls().length; await sender.refresh(false); sender.switchTab('inbox'); sender.switchTab('send');
	assert.equal(sendCalls().length, attempts, 'Polling and tab navigation must never retry SMS submission');
	assert.match(sender.refs.composeResult.textContent, /发送结果未知/); assert.equal(sender.refs.composeText.value, original);
	sender.refs.composeModem.value = 'second'; sender.refs.composeModem.change();
	compose.setModems(() => Promise.resolve({ ok: true, modems: [{ id: 'wwmodem_auto', label: '<script>modem</script>', ready: true }] }));
	await sender.loadComposeModems();
	assert.equal(sender.compose.modem, 'second'); assert.equal(sender.refs.composeModem.value, 'second');
	assert.equal(sender.refs.composeSend.disabled, true); assert.match(sender.refs.composeModem.textContent, /Second modem（当前不可用）/);
	assert.match(sender.refs.composeModem.textContent, /<script>modem<\/script>/);
	await sender.sendSms(); assert.equal(sendCalls().length, attempts, 'Missing selected modem must not silently change the sending SIM');
	compose.setModems(() => Promise.resolve({ ok: false, message: '无法连接模块服务。' })); await sender.loadComposeModems();
	assert.match(sender.refs.composeModemState.textContent, /无法连接模块服务/); assert.equal(sender.refs.composeSend.disabled, true);
	compose.setModems(() => Promise.resolve({ ok: true, modems: [{ id: 'second', label: 'Second modem', ready: true }] })); await sender.loadComposeModems();
	assert.equal(sender.compose.modem, 'second'); assert.equal(sender.refs.composeSend.disabled, false); assert.equal(sender.refs.composeText.value, original);
	const missing = setup('#send'); missing.setModems(() => Promise.resolve({ ok: true, modems: [] })); missing.page.render(await missing.page.load());
	assert.equal(missing.page.refs.composeSend.disabled, true); assert.match(missing.page.refs.composeModemState.textContent, /没有可用/);
	missing.setModems(() => Promise.resolve({ ok: true, modems: [{ id: 'recovered', label: 'Recovered', ready: true }] })); await missing.page.loadComposeModems();
	assert.equal(missing.page.compose.modem, 'recovered', 'A ready modem can be selected on recovery before the user has chosen one');
	const pinned = setup('#send'); pinned.page.render(await pinned.page.load());
	pinned.page.refs.composeNumber.value = '+123'; pinned.page.refs.composeNumber.input();
	pinned.setModems(() => Promise.resolve({ ok: true, modems: [{ id: 'second', label: 'Second modem', ready: true }] })); await pinned.page.loadComposeModems();
	assert.equal(pinned.page.compose.modem, 'wwmodem_auto', 'Typing a draft pins the automatically selected SIM before any selector interaction');
	assert.equal(pinned.page.refs.composeSend.disabled, true);

	console.log('Frontend behavior checks passed: three tabs/history, safe native DOM, compose validation/Unicode/NUL, pending lock/deduplication, draft retention, modem recovery, partial/unknown results, existing inbox/polling and SMTP contracts.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
