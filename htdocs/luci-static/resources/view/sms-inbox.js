'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

var api = {};
[
	['status', []], ['get_settings', []], ['save_settings', { settings: {} }],
	['messages', { query: '', store: '', modem: '', filter: '', limit: 0, offset: 0 }],
	['update', { id: '', read: true, starred: true }], ['remove', { id: '' }],
	['sync', []], ['test_smtp', []], ['retry', { id: '' }],
	['modems', []], ['send_sms', { modem: '', number: '', text: '' }]
].forEach(function(method) {
	api[method[0]] = rpc.declare({
		object: 'luci.sms', method: method[0], params: method[1], expect: { '': {} }, reject: true
	});
});

var paths = {
	mail: ['M3 5h18v14H3z', 'm3 6 9 7 9-7'],
	inbox: ['M4 4h16l2 12v4H2v-4L4 4Z', 'M2 15h6l2 3h4l2-3h6'],
	star: ['m12 3 2.78 5.63L21 9.54l-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.93 1.06-6.2L3 9.54l6.22-.91L12 3Z'],
	search: ['M21 21l-4.3-4.3', 'M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0Z'],
	refresh: ['M20 7v5h-5', 'M4 17v-5h5', 'M6.1 6.1a8 8 0 0 1 13.2 3.1M4.7 14.8a8 8 0 0 0 13.2 3.1'],
	copy: ['M8 8h12v13H8z', 'M16 8V3H3v13h5'],
	trash: ['M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7'],
	check: ['m5 12 4 4L19 6'],
	clock: ['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z', 'M12 6v6l4 2'],
	send: ['m22 2-7 20-4-9L2 9l20-7Z', 'M22 2 11 13'],
	database: ['M21 5c0 2.2-4 4-9 4S3 7.2 3 5s4-4 9-4 9 1.8 9 4Z', 'M3 5v14c0 2.2 4 4 9 4s9-1.8 9-4V5M3 12c0 2.2 4 4 9 4s9-1.8 9-4'],
	shield: ['m12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6l9-4Z', 'm8 12 3 3 5-6'],
	arrow: ['M4 12h16M14 6l6 6-6 6'],
	back: ['M20 12H4M10 6l-6 6 6 6'],
	sliders: ['M4 3v7M4 14v7M12 3v11M12 18v3M20 3v2M20 9v12M1 10h6M9 18h6M17 5h6'],
	activity: ['M2 12h5l3-9 4 18 3-9h5'],
	close: ['m6 6 12 12M18 6 6 18'],
	alert: ['m12 3 10 18H2L12 3Z', 'M12 9v4M12 17h.01'],
	file: ['M14 2H4v20h16V8l-6-6Z', 'M14 2v6h6M8 13h8M8 17h5'],
	eye: ['M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z']
};

function icon(name, size) {
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg');
	var attrs = { width: size || 20, height: size || 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
	Object.keys(attrs).forEach(function(key) { svg.setAttribute(key, attrs[key]); });
	(paths[name] || paths.mail).forEach(function(d) {
		var path = document.createElementNS(ns, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	});
	return svg;
}

function fill(node, children) {
	while (node.firstChild) node.removeChild(node.firstChild);
	(Array.isArray(children) ? children : [children]).forEach(function(child) {
		if (child != null) node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
	});
}

function checked(result) {
	if (!result || result.ok === false || result.error) throw new Error(result && (result.message || result.error) || '服务暂时不可用，请稍后重试。');
	return result;
}

function message(error) { return error && error.message || String(error || '未知错误'); }
function count(value) { return Number(value || 0).toLocaleString('zh-CN'); }
function bytes(value) {
	var n = Number(value || 0);
	if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
	if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
	return Math.round(n / 1024) + ' KB';
}
function dateValue(value) {
	if (!value) return null;
	if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(value)) return new Date(Number(value) * (Number(value) < 1e12 ? 1000 : 1));
	var parsed = new Date(String(value).replace(/^(\d{4}-\d\d-\d\d) /, '$1T').replace(/ ([-+]\d\d:\d\d)$/, '$1'));
	return isNaN(parsed.getTime()) ? null : parsed;
}
function dateText(value, short) {
	var d = dateValue(value);
	if (!d) return value ? String(value) : '尚未同步';
	return d.toLocaleString('zh-CN', short ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false } : { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
function forwardLabel(status) {
	return ({ sent: '已转发', delivered: '已转发', pending: '等待转发', retry: '等待重试', failed: '转发失败', sending: '转发中', historical: '历史归档', skipped: '仅本地归档', disabled: '仅本地归档', partial: '等待完整短信', held: '等待完整短信' })[status] || '仅本地归档';
}
function forwardClass(status) {
	if (status === 'sent' || status === 'delivered') return 'success';
	if (status === 'failed') return 'danger';
	if (['pending', 'retry', 'sending', 'partial', 'held'].indexOf(status) >= 0) return 'warning';
	return 'quiet';
}

return view.extend({
	load: function() {
		return Promise.all([
			api.status().then(checked).catch(function(e) { return { ok: false, message: message(e) }; }),
			api.get_settings().then(checked).catch(function(e) { return { ok: false, message: message(e), settings: {} }; }),
			api.messages({ query: '', store: '', modem: '', filter: 'all', limit: 50, offset: 0 }).then(checked).catch(function(e) { return { ok: false, message: message(e), messages: [], total: 0 }; }),
			api.modems().then(checked).catch(function(e) { return { ok: false, message: message(e), modems: [] }; })
		]);
	},

	render: function(data) {
		var self = this;
		var stylesheet = document.getElementById('sms-inbox-styles'), styleHref = L.resource('sms-inbox/style.css') + '?v=20261026-send3';
		if (!stylesheet) document.head.appendChild(E('link', { id: 'sms-inbox-styles', rel: 'stylesheet', href: styleHref }));
		else if (stylesheet.getAttribute('href') !== styleHref) stylesheet.setAttribute('href', styleHref);
		this.snapshot = data[0]; this.settings = data[1].settings || {};
		this.items = data[2].messages || []; this.total = data[2].total || 0;
		this.filter = 'all'; this.query = ''; this.store = ''; this.modem = '';
		this.selected = null; this.messageToken = 0; this.dirty = false; this.detailOpen = false;
		this.refs = {}; this.inputs = {}; this.statRefs = {}; this.filterRefs = {}; this.storeRefs = {}; this.messageRefs = {};
		this.compose = { modems: [], modem: '', chosen: false, pending: false, loading: false, error: '' };
		this.app = E('div', { 'class': 'sms-app' });
		this.refs.alert = E('div', { 'class': 'sms-alert', role: 'alert', hidden: true });
		this.refs.toast = E('div', { 'class': 'sms-toast', role: 'status', 'aria-live': 'polite', hidden: true });
		this.refs.serviceBadge = E('span', { 'class': 'sms-service-badge' });
		this.refs.lastSync = E('span', { 'class': 'sms-last-sync' });
		this.refs.modemSummary = E('span', { 'class': 'sms-modem-summary' });
		this.refs.diskState = E('span', { 'class': 'sms-disk-state' });
		this.refs.diskPath = E('span', { 'class': 'sms-disk-path' });
		this.refs.diskFree = E('span', { 'class': 'sms-disk-free' });
		this.refs.inboxTab = E('button', { type: 'button', 'class': 'sms-tab is-active', role: 'tab', 'aria-selected': 'true', 'aria-controls': 'sms-inbox-panel', id: 'sms-inbox-tab', tabindex: '0', click: function() { self.switchTab('inbox'); } }, '短信列表');
		this.refs.sendTab = E('button', { type: 'button', 'class': 'sms-tab', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'sms-send-panel', id: 'sms-send-tab', tabindex: '-1', click: function() { self.switchTab('send'); } }, '发送短信');
		this.refs.smtpTab = E('button', { type: 'button', 'class': 'sms-tab', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'sms-smtp-panel', id: 'sms-smtp-tab', tabindex: '-1', click: function() { self.switchTab('smtp'); } }, '邮件转发');
		var tabs = E('div', { 'class': 'sms-tabs', role: 'tablist', 'aria-label': '短信管理', keydown: function(ev) { self.handleTabKeys(ev); } }, [this.refs.inboxTab, this.refs.sendTab, this.refs.smtpTab]);
		this.refs.inboxPanel = E('section', { id: 'sms-inbox-panel', role: 'tabpanel', 'aria-labelledby': 'sms-inbox-tab', tabindex: '0' }, [this.renderInbox()]);
		this.refs.sendPanel = E('section', { id: 'sms-send-panel', role: 'tabpanel', 'aria-labelledby': 'sms-send-tab', tabindex: '0', hidden: true }, [this.renderSend()]);
		this.refs.smtpPanel = E('section', { id: 'sms-smtp-panel', role: 'tabpanel', 'aria-labelledby': 'sms-smtp-tab', tabindex: '0', hidden: true }, [this.renderSmtp()]);
		fill(this.app, [tabs, this.refs.alert, this.refs.inboxPanel, this.refs.sendPanel, this.refs.smtpPanel, this.refs.detail, this.refs.toast]);
		this.applyComposeModems(data[3]);
		this.updateStatus(); this.renderMessages(); this.renderDetail();
		this.switchTab(window.location ? window.location.hash.slice(1) : 'inbox', true);
		this.hashHandler = function() {
			if (self.app.isConnected === false && window.removeEventListener) { window.removeEventListener('hashchange', self.hashHandler); return; }
			self.switchTab(window.location ? window.location.hash.slice(1) : 'inbox', true);
		};
		if (window.addEventListener) window.addEventListener('hashchange', this.hashHandler);
		var firstError = data.slice(0, 3).filter(function(x) { return x.ok === false; })[0];
		if (firstError) this.showError(firstError.message);
		this.pollFn = function() { return self.refresh(false); };
		poll.add(this.pollFn, 5);
		return this.app;
	},

	tabs: function() {
		return [{ id: 'inbox', ref: this.refs.inboxTab, panel: this.refs.inboxPanel }, { id: 'send', ref: this.refs.sendTab, panel: this.refs.sendPanel }, { id: 'smtp', ref: this.refs.smtpTab, panel: this.refs.smtpPanel }];
	},

	handleTabKeys: function(ev) {
		var tabs = this.tabs();
		var current = tabs.findIndex(function(tab) { return tab.ref === ev.target; });
		if (current < 0) return;
		var next = null;
		if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = (current + 1) % tabs.length;
		else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = (current + tabs.length - 1) % tabs.length;
		else if (ev.key === 'Home') next = 0;
		else if (ev.key === 'End') next = tabs.length - 1;
		else return;
		ev.preventDefault();
		var target = tabs[next];
		this.switchTab(target.id);
		if (typeof target.ref.focus === 'function') target.ref.focus();
	},

	switchTab: function(tab, fromHistory) {
		var tabs = this.tabs(), active = tabs.some(function(item) { return item.id === tab; }) ? tab : 'inbox';
		var wasDetailOpen = this.detailOpen;
		if (wasDetailOpen) this.closeDetail();
		this.activeTab = active;
		tabs.forEach(function(item) {
			var selected = item.id === active;
			item.panel.hidden = !selected; item.ref.classList.toggle('is-active', selected);
			item.ref.setAttribute('aria-selected', String(selected)); item.ref.tabIndex = selected ? 0 : -1;
			if (wasDetailOpen && selected && item.ref.focus) item.ref.focus();
		});
		if (!fromHistory && window.location && window.location.hash !== '#' + this.activeTab) window.location.hash = this.activeTab;
	},

	button: function(label, name, handler, kind) {
		return E('button', { type: 'button', 'class': 'sms-button' + (kind ? ' sms-button-' + kind : ''), click: handler }, [icon(name, 17), E('span', {}, [label])]);
	},

	chooseFilter: function(kind, value) {
		var self = this, refs = kind === 'store' ? this.storeRefs : this.filterRefs;
		this[kind] = value;
		Object.keys(refs).forEach(function(key) {
			var active = key === value;
			refs[key].button.classList.toggle('is-active', active);
			refs[key].button.setAttribute('aria-pressed', String(active));
		});
		return this.loadMessages().catch(function(e) { self.showError(message(e)); });
	},

	renderInbox: function() {
		var self = this;
		var categories = [['all', '全部'], ['unread', '未读'], ['starred', '星标']].map(function(item) {
			var badge = E('span', { 'class': 'sms-filter-count' }, '0');
			var active = item[0] === 'all';
			var button = E('button', { type: 'button', 'class': 'sms-filter-tag' + (active ? ' is-active' : ''), 'aria-pressed': String(active), click: function() { self.chooseFilter('filter', item[0]); } }, [E('span', {}, item[1]), badge]);
			self.filterRefs[item[0]] = { button: button, count: badge };
			self.statRefs[item[0] === 'all' ? 'total' : item[0]] = badge;
			return button;
		});
		var sources = [['', '全部来源'], ['SM', 'SIM 卡'], ['ME', '模块内存']].map(function(item) {
			var active = item[0] === '';
			var button = E('button', { type: 'button', 'class': 'sms-filter-tag sms-source-filter' + (active ? ' is-active' : ''), 'aria-pressed': String(active), click: function() { self.chooseFilter('store', item[0]); } }, item[1]);
			self.storeRefs[item[0]] = { button: button };
			return button;
		});
		this.refs.listTitle = E('h3', {}, '短信列表'); this.refs.listCount = E('span', { 'class': 'sms-list-count' });
		this.refs.sync = this.button('立即同步', 'refresh', function(ev) { self.sync(ev.currentTarget); }, 'primary');
		this.refs.search = E('input', { type: 'search', placeholder: '搜索号码或短信内容', 'aria-label': '搜索号码或短信内容', autocomplete: 'off', input: function(ev) {
			self.query = ev.target.value; clearTimeout(self.searchTimer);
			self.searchTimer = setTimeout(function() { self.loadMessages().catch(function(e) { self.showError(message(e)); }); }, 250);
		} });
		this.refs.messageList = E('div', { 'class': 'sms-message-list', role: 'region', 'aria-label': '短信列表', tabindex: '-1' });
		this.refs.loadMore = this.button('加载更多', 'arrow', function() { self.loadMessages(true).catch(function(e) { self.showError(message(e)); }); }, 'load');
		this.refs.detail = E('dialog', { 'class': 'sms-detail', 'aria-label': '短信详情', hidden: true, cancel: function(ev) { ev.preventDefault(); self.closeDetail(); }, click: function(ev) { if (ev.target === self.refs.detail) { var r = self.refs.detail.getBoundingClientRect(); if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) self.closeDetail(); } } });
		return E('div', { 'class': 'sms-inbox' }, [
			E('div', { 'class': 'sms-page-heading' }, [E('div', { 'class': 'sms-heading-title' }, [this.refs.listTitle, this.refs.listCount]), E('div', { 'class': 'sms-service-line' }, [this.refs.serviceBadge, this.refs.lastSync])]),
			E('section', { 'class': 'sms-list-panel' }, [
				E('div', { 'class': 'sms-list-tools' }, [E('label', { 'class': 'sms-search' }, [icon('search', 17), this.refs.search]), this.refs.sync]),
				E('div', { 'class': 'sms-filters' }, [E('div', { 'class': 'sms-filter-group', role: 'group', 'aria-label': '按阅读状态筛选' }, categories), E('div', { 'class': 'sms-filter-group', role: 'group', 'aria-label': '按短信来源筛选' }, sources)]),
				E('div', { 'class': 'sms-list-columns', 'aria-hidden': 'true' }, [E('span', {}, '发件人'), E('span', {}, '短信内容'), E('span', {}, '接收时间'), E('span', {}, '来源')]),
				this.refs.messageList, this.refs.loadMore
			]),
			E('div', { 'class': 'sms-list-foot' }, [this.refs.modemSummary, E('span', {}, '每 5 秒自动同步')])
		]);
	},

	renderMessages: function() {
		var self = this, oldScroll = this.refs.messageList.scrollTop;
		this.refs.listTitle.textContent = ({ all: '短信列表', unread: '未读短信', starred: '星标短信' })[this.filter];
		this.refs.listCount.textContent = count(this.total) + ' 条消息';
		this.refs.loadMore.hidden = this.items.length >= this.total;
		this.messageRefs = {};
		if (!this.items.length) {
			fill(this.refs.messageList, E('div', { 'class': 'sms-list-empty' }, [E('span', { 'class': 'sms-empty-icon' }, [icon(this.query ? 'search' : 'inbox', 30)]), E('strong', {}, this.query ? '没有找到相关短信' : this.filter === 'unread' ? '暂无未读消息' : this.filter === 'starred' ? '暂无星标短信' : '暂无短信'), E('p', {}, this.query ? '试试其他号码或关键词。' : this.filter === 'starred' ? '点击短信旁的星标即可收藏。' : '后台会自动同步 SIM 卡与模块内存。')]));
			return;
		}
		fill(this.refs.messageList, this.items.map(function(m) {
			var selected = self.selected && self.selected.id === m.id;
			var star = E('button', { type: 'button', 'class': 'sms-message-star' + (m.starred ? ' is-starred' : ''), title: m.starred ? '取消星标' : '添加星标', 'aria-label': m.starred ? '取消星标' : '添加星标', 'aria-pressed': String(!!m.starred), click: function(ev) { ev.stopPropagation(); self.updateMessage(m, { starred: !m.starred }); } }, [icon('star', 17)]);
			var summary = [E('span', { 'class': 'sms-message-preview' }, [m.text || '（空短信）'])];
			if (m.incomplete) summary.push(E('span', { 'class': 'sms-partial-tag' }, '待完整'));
			var open = E('button', { type: 'button', 'class': 'sms-message-open', 'aria-pressed': String(!!selected), 'aria-label': '查看来自 ' + (m.sender || '未知发件人') + ' 的短信', click: function() { self.selectMessage(m); } }, [
				E('span', { 'class': 'sms-message-sender' }, [E('span', { 'class': 'sms-unread-dot', hidden: !!m.read }), m.sender || '未知发件人']),
				E('span', { 'class': 'sms-message-summary' }, summary),
				E('time', { 'class': 'sms-message-time' }, [dateText(m.timestamp || m.received_at, true)]),
				E('span', { 'class': 'sms-source-tag' }, m.storage === 'SM' ? 'SIM 卡' : '模块内存')
			]);
			self.messageRefs[m.id] = open;
			return E('article', { 'class': 'sms-message' + (!m.read ? ' is-unread' : '') + (selected ? ' is-selected' : '') }, [open, star]);
		}));
		this.refs.messageList.scrollTop = oldScroll;
	},

	selectMessage: function(m) {
		this.selected = m; this.detailOpen = true; this.app.classList.add('sms-detail-open');
		this.renderMessages(); this.renderDetail();
		this.refs.detail.hidden = false;
		if (this.refs.detail.showModal && !this.refs.detail.open) this.refs.detail.showModal();
		else if (!this.refs.detail.showModal) this.refs.detail.open = true;
		if (!m.read) this.updateMessage(m, { read: true });
	},

	closeDetail: function() {
		var wasOpen = this.detailOpen || this.refs.detail.open;
		this.detailOpen = false; this.app.classList.remove('sms-detail-open');
		if (this.refs.detailNotice) this.refs.detailNotice.hidden = true;
		if (this.refs.detail.close && this.refs.detail.open) this.refs.detail.close();
		this.refs.detail.open = false; this.refs.detail.hidden = true;
		var opener = this.selected && this.messageRefs[this.selected.id];
		if (wasOpen) {
			var target = opener && opener.isConnected !== false ? opener : this.refs.messageList;
			if (target && target.focus) target.focus();
		}
	},

	renderDetail: function() {
		var self = this, m = this.selected;
		if (!m) { this.closeDetail(); fill(this.refs.detail, []); return; }
		var focused = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute('data-detail-action') : null;
		if (!this.refs.detailNotice || this.detailNoticeId !== m.id) this.refs.detailNotice = E('div', { 'class': 'sms-detail-notice', role: 'status', hidden: true });
		this.detailNoticeId = m.id;
		var star = this.button(m.starred ? '取消星标' : '添加星标', 'star', function() { self.updateMessage(m, { starred: !m.starred }); }, m.starred ? 'starred' : 'subtle');
		var read = this.button(m.read ? '标为未读' : '标为已读', m.read ? 'mail' : 'eye', function() { self.updateMessage(m, { read: !m.read }); }, 'subtle');
		var remove = this.button('移除', 'trash', function() { self.removeMessage(m); }, 'danger-quiet');
		var retry = this.button(m.forward_status === 'failed' ? '重试转发' : '转发至邮箱', 'send', function(ev) { self.retryMessage(m, ev.currentTarget); }, 'subtle');
		retry.disabled = !!m.incomplete || ['pending', 'retry', 'sending'].indexOf(m.forward_status) >= 0;
		var copy = this.button('复制全文', 'copy', function() { self.copyMessage(m.text || ''); }, 'subtle');
		var back = this.button('返回列表', 'back', function() { self.closeDetail(); }, 'back');
		[back, star, read, remove, retry, copy].forEach(function(button, index) { button.setAttribute('data-detail-action', String(index)); });
		var content = [
			this.refs.detailNotice,
			E('div', { 'class': 'sms-detail-sender' }, [E('span', { 'class': 'sms-avatar' }, [String(m.sender || '?').slice(0, 1)]), E('div', {}, [E('div', { 'class': 'sms-detail-label' }, '发件人'), E('h3', {}, [m.sender || '未知发件人'])])]),
			E('div', { 'class': 'sms-detail-meta' }, [E('span', { 'class': 'sms-source-tag' }, m.storage === 'SM' ? 'SIM 卡 · SM' : '模块内存 · ME'), E('span', {}, [m.device || m.modem || '蜂窝模块']), E('time', {}, [dateText(m.timestamp || m.received_at)])])
		];
		if (m.incomplete) content.push(E('div', { 'class': 'sms-inline-warning' }, [icon('clock', 17), '这条长短信尚未接收完整，将在完整后处理转发。']));
		content.push(E('div', { 'class': 'sms-message-body', dir: 'auto' }, [m.text || '（空短信）']), E('div', { 'class': 'sms-detail-copy' }, [copy]));
		fill(this.refs.detail, [E('div', { 'class': 'sms-detail-toolbar' }, [back, E('div', { 'class': 'sms-detail-actions' }, [star, read, remove])]), E('div', { 'class': 'sms-detail-content' }, content), E('div', { 'class': 'sms-detail-delivery' }, [E('div', {}, [E('span', { 'class': 'sms-status-chip sms-status-' + forwardClass(m.forward_status) }, [icon(forwardClass(m.forward_status) === 'success' ? 'check' : 'file', 14), forwardLabel(m.forward_status)]), E('p', {}, [m.forward_error || (m.forward_attempts ? '已尝试投递 ' + m.forward_attempts + ' 次' : '短信已保存到本地磁盘。')])]), retry])]);
		if (focused != null) { var actions = [back, star, read, remove, retry, copy]; if (actions[Number(focused)] && actions[Number(focused)].focus) actions[Number(focused)].focus(); }
	},

	renderSend: function() {
		var self = this;
		this.refs.composeModem = E('select', { id: 'sms-compose-modem', required: true, 'aria-describedby': 'sms-compose-modem-state', change: function() { self.compose.modem = self.refs.composeModem.value; self.compose.chosen = true; var selected = self.compose.modems.find(function(item) { return item.id === self.compose.modem; }); if (selected) self.compose.label = selected.label; self.updateComposeState(); } });
		this.refs.composeRefresh = this.button('刷新模块', 'refresh', function() { self.loadComposeModems(); }, 'subtle');
		this.refs.composeModemState = E('p', { id: 'sms-compose-modem-state', 'class': 'sms-field-hint', role: 'status' });
		this.refs.composeNumber = E('input', { id: 'sms-compose-number', type: 'tel', inputmode: 'tel', autocomplete: 'tel', dir: 'ltr', placeholder: '+8613800000000', pattern: '\\+?[0-9]{1,20}', maxlength: '21', required: true, 'aria-describedby': 'sms-compose-number-hint', input: function() { self.updateComposeState(); } });
		this.refs.composeText = E('textarea', { id: 'sms-compose-text', rows: '8', required: true, placeholder: '输入要发送的短信内容', 'aria-describedby': 'sms-compose-count sms-compose-text-hint', input: function() { self.updateComposeState(); } });
		this.refs.composeCount = E('span', { id: 'sms-compose-count', 'class': 'sms-compose-count', role: 'status' });
		this.refs.composeSend = this.button('发送短信', 'send', function() { self.sendSms(); }, 'primary');
		this.refs.composeSend.id = 'sms-compose-send'; this.refs.composeRefresh.id = 'sms-compose-refresh';
		this.refs.composeResult = E('div', { 'class': 'sms-compose-result', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', hidden: true });
		this.refs.composeForm = E('form', { 'class': 'sms-compose-form', submit: function(ev) { ev.preventDefault(); self.sendSms(); } }, [
			E('section', { 'class': 'sms-panel' }, [
				E('div', { 'class': 'sms-panel-heading' }, [E('span', { 'class': 'sms-panel-icon' }, [icon('send', 21)]), E('div', {}, [E('h3', {}, ['新建短信']), E('p', {}, ['通过所选蜂窝模块发送到一个号码。'])])]),
				E('div', { 'class': 'sms-form-grid' }, [
					E('div', { 'class': 'sms-field' }, [E('label', { 'for': 'sms-compose-modem' }, ['发送模块']), E('div', { 'class': 'sms-compose-modem-control' }, [this.refs.composeModem, this.refs.composeRefresh]), this.refs.composeModemState]),
					E('div', { 'class': 'sms-field' }, [E('label', { 'for': 'sms-compose-number' }, ['收件号码']), this.refs.composeNumber, E('p', { id: 'sms-compose-number-hint', 'class': 'sms-field-hint' }, ['仅输入 1–20 位数字，可在开头加 +。'])])
				]),
				E('div', { 'class': 'sms-field sms-compose-body' }, [E('div', { 'class': 'sms-compose-body-heading' }, [E('label', { 'for': 'sms-compose-text' }, ['短信内容']), this.refs.composeCount]), this.refs.composeText, E('p', { id: 'sms-compose-text-hint', 'class': 'sms-field-hint' }, ['最多 1,000 个字符。长短信由模块自动分段，可能按多条短信计费。'])]),
				E('div', { 'class': 'sms-compose-actions' }, [this.refs.composeSend, E('p', {}, ['模块接受短信后会显示结果，收件情况请向对方确认。'])])
			]), this.refs.composeResult
		]);
		return E('div', { 'class': 'sms-send-page' }, [E('div', { 'class': 'sms-page-heading' }, [E('h3', {}, ['发送短信'])]), this.refs.composeForm]);
	},

	composeValidation: function() {
		var text = this.refs.composeText.value, chars = Array.from(text);
		var modem = this.compose.modems.find(function(item) { return item.id === this.compose.modem; }, this);
		if (this.compose.error) return this.compose.error;
		if (!modem || !modem.ready) return '当前所选模块不可用，请刷新模块或手动选择其他模块。';
		if (!/^\+?[0-9]{1,20}$/.test(this.refs.composeNumber.value)) return '收件号码须为 1–20 位数字，开头可加 +。';
		if (!text.trim()) return '请输入短信内容，不能仅包含空白。';
		if (chars.length > 1000) return '短信内容不能超过 1,000 个字符。';
		if (chars.some(function(ch) { return ch.length === 1 && /[\u0000\uD800-\uDFFF]/.test(ch); })) return '短信内容包含无效字符，请重新输入。';
		return '';
	},

	updateComposeState: function() {
		var c = this.compose, chars = Array.from(this.refs.composeText.value), pending = c.pending;
		if (c.modem && (this.refs.composeNumber.value || this.refs.composeText.value)) c.chosen = true;
		var selected = c.modems.find(function(item) { return item.id === c.modem; });
		this.refs.composeCount.textContent = count(chars.length) + ' / 1,000 字符';
		var invalidText = chars.length > 1000 || chars.some(function(ch) { return ch.length === 1 && /[\u0000\uD800-\uDFFF]/.test(ch); });
		this.refs.composeCount.classList.toggle('is-error', invalidText);
		this.refs.composeText.setAttribute('aria-invalid', String(invalidText));
		this.refs.composeNumber.setAttribute('aria-invalid', String(!!this.refs.composeNumber.value && !/^\+?[0-9]{1,20}$/.test(this.refs.composeNumber.value)));
		this.refs.composeModemState.textContent = c.loading ? '正在读取模块…' : c.error || (selected && selected.ready ? '模块已就绪。' : c.modem ? '所选模块当前不可用；保留当前选择，请恢复连接或手动更换模块。' : '没有可用的发送模块，请检查模块连接后刷新。');
		this.refs.composeModemState.classList.toggle('is-error', !!c.error || !c.loading && !(selected && selected.ready));
		[this.refs.composeModem, this.refs.composeNumber, this.refs.composeText].forEach(function(input) { input.disabled = pending; });
		this.refs.composeRefresh.disabled = pending || c.loading;
		this.refs.composeSend.disabled = pending || c.loading || !!this.composeValidation();
		this.refs.composeSend.classList.toggle('is-loading', pending);
		this.refs.composeForm.setAttribute('aria-busy', String(pending));
		if (c.validationResult && !this.composeValidation()) { this.refs.composeResult.hidden = true; c.validationResult = false; }
	},

	applyComposeModems: function(result) {
		var c = this.compose;
		if (!result || result.ok !== true || !Array.isArray(result.modems)) {
			c.error = result && result.message || '无法读取发送模块，请稍后刷新。'; this.updateComposeState(); return;
		}
		c.error = '';
		c.modems = result.modems.filter(function(item) { return item && typeof item.id === 'string' && item.id; }).map(function(item) { return { id: item.id, label: String(item.label || item.id), ready: item.ready === true }; });
		var selected = c.modems.find(function(item) { return item.id === c.modem; });
		if (!c.chosen && !c.pending && !(selected && selected.ready)) { selected = c.modems.find(function(item) { return item.ready; }); c.modem = selected ? selected.id : ''; }
		if (selected) c.label = selected.label;
		var options = [E('option', { value: '' }, ['请选择发送模块'])];
		c.modems.forEach(function(item) { options.push(E('option', { value: item.id }, [item.label + (item.ready ? '' : '（未就绪）')])); });
		if (c.modem && !c.modems.some(function(item) { return item.id === c.modem; })) options.push(E('option', { value: c.modem }, [(c.label || c.modem) + '（当前不可用）']));
		fill(this.refs.composeModem, options); this.refs.composeModem.value = c.modem;
		this.updateComposeState();
	},

	loadComposeModems: function() {
		var self = this, c = this.compose;
		if (c.pending) return Promise.resolve();
		if (c.request) return c.request;
		c.loading = true; this.updateComposeState();
		c.request = api.modems().then(checked).then(function(result) { self.applyComposeModems(result); }).catch(function(e) { c.error = message(e); }).finally(function() { c.loading = false; c.request = null; self.updateComposeState(); });
		return c.request;
	},

	setComposeResult: function(kind, title, lines) {
		var result = this.refs.composeResult;
		this.compose.validationResult = false;
		result.className = 'sms-compose-result is-' + kind; result.hidden = false;
		result.setAttribute('role', kind === 'error' || kind === 'warning' ? 'alert' : 'status');
		fill(result, [icon(kind === 'success' ? 'check' : kind === 'pending' ? 'clock' : 'alert', 20), E('div', {}, [E('strong', {}, [title])].concat(lines.map(function(line) { return E('p', {}, [line]); })))]);
	},

	sendSms: function() {
		var self = this, c = this.compose;
		if (c.sending) return c.sending;
		var invalid = this.composeValidation();
		if (invalid || c.loading) { this.setComposeResult('error', '尚未发送', [invalid || '请等待模块状态读取完成。']); c.validationResult = true; return Promise.resolve(); }
		var submitted = { modem: c.modem, number: this.refs.composeNumber.value, text: this.refs.composeText.value };
		c.pending = true; this.setComposeResult('pending', '正在提交短信…', ['请等待模块处理完成，发送期间请勿重复提交。']); this.updateComposeState();
		c.sending = Promise.resolve().then(function() { return api.send_sms(submitted); }).then(function(result) {
			var confirmed = result && Number.isInteger(result.sent) && result.sent >= 0;
			var validMessage = result && typeof result.message === 'string';
			var validRefs = result && Array.isArray(result.refs) && result.refs.every(function(ref) { return ref === null || Number.isInteger(ref) && ref >= 0; });
			if (result && result.ok === true && !result.error && validMessage && Number.isInteger(result.parts) && result.parts > 0 && validRefs) {
				if (self.refs.composeText.value === submitted.text) self.refs.composeText.value = '';
				self.setComposeResult('success', '模块已接受 ' + count(result.parts) + ' 段短信', [result.message || '短信已提交给蜂窝模块。', '这不代表收件人已收到，请向对方确认收件情况。']);
			} else {
				var validFailure = result && result.ok === false && typeof result.error === 'string' && result.error && validMessage && (result.sent === undefined || confirmed) && (result.uncertain === undefined || typeof result.uncertain === 'boolean');
				var failure = validFailure ? result : { uncertain: true, message: '模块返回的发送结果无效。' };
				if (confirmed) failure.sent = result.sent;
				var partial = Number.isInteger(failure.sent) && failure.sent > 0;
				var lines = [failure.message || '模块未能完成发送。'];
				if (partial) lines.push('已确认提交 ' + count(failure.sent) + ' 段。草稿已保留，重新发送可能重复提交这些分段。');
				if (failure.uncertain) lines.push('模块可能已发送，请先核实收件情况，再决定是否重新发送。');
				self.setComposeResult(failure.uncertain || partial ? 'warning' : 'error', failure.uncertain ? '发送结果未知' : partial ? '部分短信已提交' : '发送失败', lines);
			}
		}).catch(function() { self.setComposeResult('warning', '发送结果未知', ['连接中断或请求超时，无法确认模块处理结果。草稿已保留。', '模块可能已发送，请先核实收件情况，再决定是否重新发送。']); }).finally(function() { c.pending = false; c.sending = null; self.updateComposeState(); });
		return c.sending;
	},

	field: function(label, name, type, value, hint, attrs) {
		var self = this, inputAttrs = Object.assign({ id: 'sms-field-' + name, name: name, type: type || 'text', value: value == null ? '' : value, input: function() { self.dirty = true; self.updateDirtyState(); }, change: function() { self.dirty = true; self.updateDirtyState(); } }, attrs || {});
		var input;
		if (type === 'select') {
			delete inputAttrs.type; delete inputAttrs.value;
			input = E('select', inputAttrs, [E('option', { value: 'tls' }, '直接 TLS / SSL'), E('option', { value: 'starttls' }, 'STARTTLS')]); input.value = value || 'tls';
		} else input = E('input', inputAttrs);
		this.inputs[name] = input;
		var children = [E('label', { 'for': inputAttrs.id }, [label]), input];
		if (hint) children.push(E('p', { 'class': 'sms-field-hint' }, [hint]));
		return E('div', { 'class': 'sms-field sms-field-' + name }, children);
	},

	toggle: function(name, label, hint, value) {
		var self = this;
		var input = E('input', { type: 'checkbox', name: name, 'aria-label': label, change: function() { self.dirty = true; self.updateDirtyState(); } }); input.checked = !!value;
		this.inputs[name] = input;
		return E('label', { 'class': 'sms-toggle-row' }, [E('span', { 'class': 'sms-toggle-copy' }, [E('strong', {}, [label]), E('span', {}, [hint])]), E('span', { 'class': 'sms-toggle' }, [input, E('span', { 'class': 'sms-toggle-track' })])]);
	},

	renderSmtp: function() {
		var self = this, s = this.settings;
		this.refs.smtpBadge = E('span', { 'class': 'sms-status-chip sms-status-quiet' });
		this.refs.smtpOverview = E('div', { 'class': 'sms-smtp-overview' });
		this.refs.history = E('div', { 'class': 'sms-history' });
		this.refs.formState = E('span', { 'class': 'sms-form-state' }, '配置已保存');
		this.refs.save = this.button('保存设置', 'check', function() { self.saveSettings().catch(function(e) { self.showError(message(e)); }); }, 'primary');
		this.refs.test = this.button('发送测试邮件', 'send', function() { self.testSmtp(); }, 'outline');
		this.refs.testResult = E('div', { 'class': 'sms-test-result', role: 'status', hidden: true });
		var smtpCard = E('section', { 'class': 'sms-panel sms-smtp-config' }, [E('div', { 'class': 'sms-panel-heading' }, [E('span', { 'class': 'sms-panel-icon' }, [icon('send', 21)]), E('div', {}, [E('h3', {}, 'SMTP 连接'), E('p', {}, '使用邮件服务将新短信送达邮箱。')]), this.refs.smtpBadge]), this.toggle('smtp_enabled', '开启邮件转发', '后台自动转发新短信，关闭页面后仍持续运行。', s.smtp_enabled), E('div', { 'class': 'sms-form-divider' }), E('div', { 'class': 'sms-form-grid sms-server-grid' }, [this.field('SMTP 服务器', 'smtp_host', 'text', s.smtp_host || 'mail.smtp2go.com', null, { autocomplete: 'off', placeholder: 'mail.smtp2go.com', maxlength: '253', required: true }), this.field('端口', 'smtp_port', 'number', s.smtp_port || 443, null, { min: '1', max: '65535', step: '1', required: true }), this.field('连接加密', 'smtp_security', 'select', s.smtp_security || 'tls')]), E('div', { 'class': 'sms-connection-note' }, [icon('shield', 16), E('span', {}, 'SMTP2GO · 443 端口请选择「直接 TLS / SSL」，使用加密连接并校验证书。')]), E('div', { 'class': 'sms-form-grid' }, [this.field('SMTP 用户名', 'smtp_username', 'text', s.smtp_username, null, { autocomplete: 'username', placeholder: 'SMTP 服务的登录账号' }), this.field('密码 / 授权码', 'smtp_password', 'password', '', s.smtp_password_set ? '授权码已保存；留空将保持现有授权码。' : '授权码仅用于后台连接，不会在页面中回显。', { autocomplete: 'new-password', placeholder: s.smtp_password_set ? '已保存，留空保持不变' : '输入 SMTP 密码或授权码' }), this.field('发件邮箱', 'smtp_from', 'email', s.smtp_from, '请使用邮件服务已验证的发件地址。', { placeholder: 'sms@example.com' }), this.field('收件邮箱', 'smtp_to', 'text', Array.isArray(s.smtp_to) ? s.smtp_to.join(', ') : s.smtp_to, '多个收件地址请用英文逗号分隔。', { placeholder: 'you@example.com' })]), this.field('邮件主题前缀', 'subject_prefix', 'text', s.subject_prefix || '[短信]', null, { maxlength: '100', placeholder: '[短信]' }), this.toggle('forward_existing', '同时转发历史短信', '开启后，允许为已归档且尚未转发的短信安排投递。', s.forward_existing)]);
		var archiveCard = E('section', { 'class': 'sms-panel' }, [E('div', { 'class': 'sms-panel-heading' }, [E('span', { 'class': 'sms-panel-icon sms-panel-icon-neutral' }, [icon('database', 21)]), E('div', {}, [E('h3', {}, '本地归档'), E('p', {}, '先保存至磁盘，确保消息不丢失。')])]), this.toggle('enabled', '后台采集短信', '依次读取 SIM 卡与模块内存，自动合并并保留短信。', s.enabled !== false), E('div', { 'class': 'sms-form-grid sms-archive-grid' }, [this.field('持久化目录', 'data_dir', 'text', s.data_dir || '/mnt/sda4/sms-inbox', '请使用已挂载的本地磁盘目录。', { required: true, spellcheck: 'false' }), this.field('同步间隔（秒）', 'interval', 'number', s.interval || 5, '页面关闭后也会按此间隔采集。', { min: '3', max: '300', step: '1', required: true })])]);
		this.refs.form = E('form', { 'class': 'sms-settings-form', submit: function(ev) { ev.preventDefault(); self.saveSettings().catch(function(e) { self.showError(message(e)); }); } }, [smtpCard, archiveCard, E('div', { 'class': 'sms-form-actions' }, [E('div', {}, [this.refs.save, this.refs.test]), this.refs.formState]), this.refs.testResult]);
		this.statRefs.forwarded = E('strong', {}, '0'); this.statRefs.pending = E('strong', {}, '0');
		return E('div', { 'class': 'sms-smtp-page' }, [
			E('div', { 'class': 'sms-page-heading' }, [E('h3', {}, '邮件转发'), E('div', { 'class': 'sms-delivery-counts' }, [E('span', {}, ['已转发 ', this.statRefs.forwarded]), E('span', {}, ['待投递 ', this.statRefs.pending])])]),
			this.refs.form,
			E('section', { 'class': 'sms-panel sms-storage-summary' }, [E('h3', {}, '存储状态'), E('div', { 'class': 'sms-storage-line' }, [this.refs.diskState, this.refs.diskFree]), this.refs.diskPath]),
			E('section', { 'class': 'sms-panel sms-history-panel' }, [E('div', { 'class': 'sms-history-heading' }, [E('h3', {}, '最近投递'), E('span', { 'class': 'sms-live-label' }, [E('i'), '实时更新'])]), this.refs.smtpOverview, this.refs.history])
		]);
	},

	updateDirtyState: function() {
		if (!this.refs.formState) return;
		this.refs.formState.textContent = this.dirty ? '有尚未保存的修改' : '配置已保存';
		this.refs.formState.classList.toggle('is-dirty', this.dirty);
	},

	updateStatus: function() {
		var self = this, s = this.snapshot || {}, counts = s.counts || {}, service = s.service || {}, storage = s.storage || {}, smtp = s.smtp || {};
		Object.keys(this.statRefs).forEach(function(key) { self.statRefs[key].textContent = s.ok === false ? '—' : count(counts[key]); });
		['all', 'unread', 'starred'].forEach(function(key) { self.filterRefs[key].count.textContent = count(counts[key === 'all' ? 'total' : key]); });
		var running = !!service.running;
		this.refs.serviceBadge.classList.toggle('is-online', running); this.refs.serviceBadge.classList.toggle('is-offline', !running);
		fill(this.refs.serviceBadge, [E('i'), running ? '后台运行中' : '后台未运行']);
		this.refs.lastSync.textContent = service.last_scan ? '最近同步 ' + dateText(service.last_scan, true) : '等待首次同步';
		fill(this.refs.diskState, [E('i', { 'class': storage.available ? 'is-online' : 'is-offline' }), storage.available ? '本地磁盘已连接' : '等待本地磁盘']);
		this.refs.diskPath.textContent = storage.path || this.settings.data_dir || '/mnt/sda4/sms-inbox';
		this.refs.diskPath.title = this.refs.diskPath.textContent;
		this.refs.diskFree.textContent = storage.available ? '可用空间 ' + bytes(storage.free_bytes) : '归档保留，等待磁盘恢复';
		var modems = Array.isArray(s.modems) ? s.modems : [];
		fill(this.refs.modemSummary, [icon('activity', 14), modems.length ? modems.map(function(m) { return m.label || m.id; }).join(' · ') : '等待发现蜂窝模块']);
		this.refs.modemSummary.title = modems.map(function(m) {
			return (m.label || m.id) + ' · ' + (m.state || '未知状态') + '\n' + ['SM', 'ME'].map(function(store) { var info = m.stores && m.stores[store] || {}; return store + ': ' + (info.error || count(info.count) + ' 条'); }).join(' / ');
		}).join('\n');
		this.refs.smtpBadge.className = 'sms-status-chip sms-status-' + (smtp.enabled && smtp.configured ? 'success' : 'quiet');
		fill(this.refs.smtpBadge, [E('i'), smtp.enabled ? smtp.configured ? '转发已开启' : '等待完整配置' : '转发未开启']);
		fill(this.refs.smtpOverview, [E('div', {}, [E('span', {}, '最近成功投递'), E('strong', {}, [smtp.last_success ? dateText(smtp.last_success, true) : '尚无投递记录'])]), smtp.last_error ? E('div', { 'class': 'sms-overview-error' }, [icon('alert', 15), E('span', {}, [smtp.last_error])]) : E('div', { 'class': 'sms-encryption-note' }, [icon('shield', 15), '邮件通过加密连接发送。'])]);
		var history = Array.isArray(s.history) ? s.history : [];
		fill(this.refs.history, history.length ? history.slice(0, 8).map(function(item) { return E('div', { 'class': 'sms-history-row' }, [E('span', { 'class': 'sms-history-symbol sms-status-' + forwardClass(item.status) }, [icon(forwardClass(item.status) === 'success' ? 'check' : item.status === 'failed' ? 'alert' : 'clock', 16)]), E('div', {}, [E('strong', {}, [item.sender || '邮件投递']), E('span', { title: item.error || '' }, [item.error || forwardLabel(item.status)])]), E('time', {}, [dateText(item.at, true)])]); }) : E('div', { 'class': 'sms-history-empty' }, [icon('send', 25), E('p', {}, '暂无投递记录'), E('span', {}, '保存配置后，可先发送一封测试邮件。')]));
		if (service.last_error) this.showError(service.last_error);
		else if (s.ok !== false) this.clearError();
	},

	loadMessages: function(append) {
		var self = this, token = ++this.messageToken;
		var start = append ? this.items.length : 0;
		var target = append ? 50 : Math.max(50, this.items.length);
		var filters = { query: this.query, store: this.store, modem: this.modem, filter: this.filter };
		var incoming = [], received = 0;
		// The backend caps each response at 200 rows. Refresh every loaded page
		// before replacing the list, so polling cannot discard older loaded rows.
		function fetchPage() {
			return api.messages(Object.assign({}, filters, { limit: Math.min(200, target - received), offset: start + received })).then(checked).then(function(result) {
				if (token !== self.messageToken) return null;
				var rows = result.messages || [];
				incoming = incoming.concat(rows); received += rows.length;
				if (!append && rows.length && received < target && start + received < result.total) return fetchPage();
				return result;
			});
		}
		return fetchPage().then(function(result) {
			if (!result || token !== self.messageToken) return;
			var seen = Object.create(null);
			incoming = incoming.filter(function(m) { if (seen[m.id]) return false; seen[m.id] = true; return true; });
			self.items = append ? self.items.concat(incoming.filter(function(m) { return !self.items.some(function(old) { return old.id === m.id; }); })) : incoming;
			self.total = result.total || 0;
			if (self.selected) {
				var current = self.items.filter(function(m) { return m.id === self.selected.id; })[0];
				if (current) {
					var changed = JSON.stringify(current) !== JSON.stringify(self.selected); self.selected = current;
					if (changed) self.renderDetail();
				}
			}
			self.renderMessages();
		});
	},

	refresh: function(force) {
		var self = this;
		if (this.refreshing && !force) return Promise.resolve();
		this.refreshing = true;
		return Promise.all([api.status().then(checked).then(function(result) { self.snapshot = result; self.updateStatus(); }), this.loadMessages(), this.loadComposeModems()]).catch(function(e) { self.showError(message(e)); }).finally(function() { self.refreshing = false; });
	},

	sync: function(button) {
		var self = this; this.busy(button, true);
		api.sync().then(checked).then(function() { self.toast('已安排同步，短信将自动更新。'); return self.refresh(true); }).catch(function(e) { self.showError(message(e)); }).finally(function() { self.busy(button, false); });
	},

	updateMessage: function(m, changes) {
		var self = this; ++this.messageToken;
		return api.update(Object.assign({ id: m.id }, changes)).then(checked).then(function() {
			Object.assign(m, changes);
			if (self.selected && self.selected.id === m.id) Object.assign(self.selected, changes);
			self.items.forEach(function(item) { if (item.id === m.id) Object.assign(item, changes); });
			self.renderMessages(); self.renderDetail(); return self.refresh(true);
		}).catch(function(e) { self.showError(message(e)); });
	},

	removeMessage: function(m) {
		var self = this;
		this.closeDetail();
		ui.showModal('移除这条归档短信？', [E('p', {}, '短信将从本地短信箱中移除，SIM 卡和模块中的原短信会保留。'), E('div', { 'class': 'right' }, [E('button', { 'class': 'btn', type: 'button', click: ui.hideModal }, '取消'), ' ', E('button', { 'class': 'btn cbi-button-negative', type: 'button', click: function(ev) {
			var button = ev.currentTarget; button.disabled = true;
			api.remove({ id: m.id }).then(checked).then(function() { ui.hideModal(); ++self.messageToken; if (self.selected && self.selected.id === m.id) { self.closeDetail(); self.selected = null; } self.renderDetail(); self.toast('归档短信已移除。'); return self.refresh(true); }).catch(function(e) { button.disabled = false; self.showError(message(e)); });
		} }, '确认移除')])]);
	},

	retryMessage: function(m, button) {
		var self = this; this.busy(button, true);
		api.retry({ id: m.id }).then(checked).then(function() { self.toast('已加入邮件投递队列。'); return self.refresh(true); }).catch(function(e) { self.showError(message(e)); }).finally(function() { self.busy(button, false); });
	},

	copyMessage: function(text) {
		var self = this;
		if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(function() { self.toast('短信全文已复制。'); }).catch(function() { self.showError('无法访问剪贴板，请选中短信正文后复制。'); });
		else {
			var textarea = E('textarea', { 'class': 'sms-copy-buffer', 'aria-hidden': 'true', readonly: true }, [text]); (this.detailOpen ? this.refs.detail : this.app).appendChild(textarea); textarea.select();
			var success = document.execCommand('copy'); textarea.remove();
			if (success) this.toast('短信全文已复制。'); else this.showError('请选中短信正文后复制。');
		}
	},

	collectSettings: function() {
		var self = this, settings = {};
		Object.keys(this.inputs).forEach(function(key) { var input = self.inputs[key]; settings[key] = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : key === 'smtp_password' ? input.value : input.value.trim(); });
		return settings;
	},

	saveSettings: function(silent) {
		var self = this;
		if (this.saving) return this.saving;
		if (!this.refs.form.reportValidity()) return Promise.reject(new Error('请检查并补全配置项。'));
		var submitted = this.collectSettings();
		this.busy(this.refs.save, true);
		this.saving = api.save_settings({ settings: submitted }).then(checked).then(function(result) {
			self.settings = result.settings || self.settings;
			var current = self.collectSettings();
			self.dirty = Object.keys(submitted).some(function(key) { return current[key] !== submitted[key]; });
			// Only clear the exact password that was submitted. A replacement
			// typed while the request was pending is still an unsaved edit.
			if (current.smtp_password === submitted.smtp_password) self.inputs.smtp_password.value = '';
			self.inputs.smtp_password.placeholder = self.settings.smtp_password_set ? '已保存，留空保持不变' : '输入 SMTP 密码或授权码';
			self.updateDirtyState(); self.clearError(); if (!silent) self.toast(self.dirty ? '已保存提交的设置，后续修改尚未保存。' : '设置已保存，后台将自动应用。');
			return self.refresh(true);
		}).finally(function() { self.saving = null; self.busy(self.refs.save, false); });
		return this.saving;
	},

	testSmtp: function() {
		var self = this;
		this.busy(this.refs.test, true); this.refs.testResult.hidden = false; this.refs.testResult.className = 'sms-test-result';
		fill(this.refs.testResult, [icon('clock', 17), '正在保存配置并连接 SMTP 服务器…']);
		this.saveSettings(true).then(function() {
			if (self.dirty) throw new Error('配置在保存期间发生变化，请保存后再次测试。');
			return api.test_smtp().then(checked);
		}).then(function(result) {
			self.refs.testResult.className = 'sms-test-result is-success'; fill(self.refs.testResult, [icon('check', 18), result.message || '测试邮件已提交到 SMTP 服务器，请检查收件邮箱。']);
			self.toast('测试邮件已发送。'); return self.refresh(true);
		}).catch(function(e) { self.refs.testResult.className = 'sms-test-result is-error'; fill(self.refs.testResult, [icon('alert', 18), message(e)]); }).finally(function() { self.busy(self.refs.test, false); });
	},

	busy: function(button, busy) { if (!button) return; button.disabled = busy; button.classList.toggle('is-loading', busy); },
	showError: function(text) {
		var target = this.detailOpen && this.refs.detailNotice ? this.refs.detailNotice : this.refs.alert;
		if (!target) return;
		clearTimeout(this.toastTimer); target.hidden = false;
		target.classList.add('is-error'); target.setAttribute('role', 'alert');
		fill(target, [icon('alert', 18), E('span', {}, [text]), E('button', { type: 'button', 'aria-label': '关闭提示', click: function() { target.hidden = true; } }, [icon('close', 16)])]);
	},
	clearError: function() { if (this.refs.alert) this.refs.alert.hidden = true; if (this.refs.detailNotice && this.refs.detailNotice.classList.contains('is-error')) this.refs.detailNotice.hidden = true; },
	toast: function(text) {
		var self = this, target = this.detailOpen && this.refs.detailNotice ? this.refs.detailNotice : this.refs.toast;
		clearTimeout(this.toastTimer); target.hidden = false;
		target.classList.remove('is-error'); target.setAttribute('role', 'status');
		fill(target, [icon('check', 17), E('span', {}, [text])]);
		this.toastTimer = setTimeout(function() { target.hidden = true; }, 4000);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
