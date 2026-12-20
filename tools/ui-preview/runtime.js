'use strict';

/*
 * Standalone mock of the small slice of the LuCI runtime the native SMS view
 * uses: E(), view, rpc, ui, poll and L. It loads the REAL
 * htdocs/luci-static/resources/view/sms-inbox.js (fetched from the preview
 * server, never rewritten) and the REAL style.css, then boots it against the
 * synthetic fixtures in fixtures.js.
 *
 * The view is wrapped in new Function() because it relies on LuCI's module
 * loader for its top-level `return`. The string directives at the top
 * ('require view' etc.) are inert string literals in a plain browser.
 */
(function() {
	var query = new URLSearchParams(window.location.search);
	var scenario = query.get('scenario') || 'default';
	var live = query.get('live') === '1';

	var harness = {
		scenario: scenario,
		calls: [],
		pollers: [],
		ready: false,
		bootError: null,
		view: null,
		data: null,
		state: null
	};
	window.__harness = harness;

	var state = window.__fixtures.createState(scenario);
	harness.state = state;
	harness.flags = state.flags;

	var EVENT_KEYS = ['cancel', 'close', 'click', 'input', 'change', 'submit', 'keydown', 'keyup', 'keypress', 'focus', 'blur', 'dblclick', 'mousedown', 'mouseup', 'mouseover', 'mouseout', 'scroll', 'contextmenu', 'paste'];
	var PROP_KEYS = ['value', 'checked', 'disabled', 'hidden', 'selected', 'readOnly', 'multiple', 'required', 'indeterminate'];

	function E(tag, attrs, children) {
		if (tag === '#') {
			var text = children == null ? '' : Array.isArray(children) ? children.join('') : String(children);
			return document.createTextNode(text);
		}
		var node = document.createElement(tag);
		if (attrs && typeof attrs === 'object') {
			Object.keys(attrs).forEach(function(key) {
				var value = attrs[key];
				if (value == null) return;
				if (key === 'class') node.className = value;
				else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
				else if (key === 'data' && typeof value === 'object') Object.keys(value).forEach(function(k) { node.setAttribute('data-' + k, value[k]); });
				else if (EVENT_KEYS.indexOf(key) >= 0) node.addEventListener(key, value);
				else if (PROP_KEYS.indexOf(key) >= 0) { try { node[key] = value; } catch (e) { node.setAttribute(key, value); } }
				else if (value === true) node.setAttribute(key, '');
				else if (value === false) { /* omit boolean-attribute false */ }
				else node.setAttribute(key, value);
			});
		}
		// Match the captured target LuCI DOM.append: array primitives become
		// text (including null), while a scalar string is parsed as HTML.
		(function append(child) {
			if (Array.isArray(child)) child.forEach(function(item) { node.appendChild(item && item.nodeType ? item : document.createTextNode(String(item))); });
			else if (typeof child === 'function') append(child(node));
			else if (child && child.nodeType) node.appendChild(child);
			else if (child != null) node.innerHTML = String(child);
		})(children);
		return node;
	}

	var modalNodes = [];
	function showModal(title, children) {
		var overlay = document.createElement('div');
		overlay.className = 'harness-modal';
		overlay.setAttribute('role', 'dialog');
		var heading = document.createElement('h3');
		heading.className = 'harness-modal-title';
		heading.textContent = String(title);
		overlay.appendChild(heading);
		(function append(child) {
			if (child == null) return;
			if (Array.isArray(child)) { child.forEach(append); return; }
			if (child.nodeType) overlay.appendChild(child);
		})(children);
		document.body.appendChild(overlay);
		modalNodes.push(overlay);
	}

	function hideModal() {
		modalNodes.forEach(function(node) { if (node.parentNode) node.parentNode.removeChild(node); });
		modalNodes = [];
	}

	/* Mock RPC. Declared `params` are treated as schema hints only: the view
	 * always sends an explicit object, so optional fields stay omitted. */
	var rpc = {
		declare: function(signature) {
			return function(args) {
				return window.__fixtures.handle(signature.method, args || {}, state, harness);
			};
		}
	};

	var poll = {
		add: function(fn, interval) {
			harness.pollers.push({ fn: fn, interval: interval });
			if (live) setInterval(function() { try { fn(); } catch (e) { /* surfaced via page errors */ } }, interval * 1000);
		}
	};

	var ui = {
		showModal: showModal,
		hideModal: hideModal,
		addNotification: function() {},
		removeNotification: function() {},
		createHandler: function() { return function() {}; }
	};

	var L = {
		resource: function(path) { return '/luci-static/resources/' + path; }
	};

	var view = { extend: function(definition) { return definition; } };

	window.E = E;
	window.view = view;
	window.rpc = rpc;
	window.poll = poll;
	window.ui = ui;
	window.L = L;

	harness.runPoll = function() {
		return Promise.all(harness.pollers.map(function(p) { return Promise.resolve(p.fn()); }));
	};
	harness.pollIntervals = function() { return harness.pollers.map(function(p) { return p.interval; }); };

	function loadRealView() {
		return fetch('/luci-static/resources/view/sms-inbox.js', { cache: 'no-store' }).then(function(response) {
			if (!response.ok) throw new Error('cannot load view JS: HTTP ' + response.status);
			return response.text();
		});
	}

	function boot() {
		return loadRealView().then(function(source) {
			var definition = new Function(source)();
			harness.view = definition;
			window.__view = definition;
			/* Count completed message-list renders so the browser test can wait
			 * for the debounced loadMessages()/refresh() pass to actually finish
			 * instead of racing the DOM after only the query/filter field changed. */
			harness.renders = 0;
			var realRenderMessages = definition.renderMessages;
			definition.renderMessages = function() {
				harness.renders += 1;
				return realRenderMessages.apply(this, arguments);
			};
			return definition.load();
		}).then(function(data) {
			harness.data = data;
			var node = harness.view.render(data);
			var root = document.getElementById('view-root');
			while (root.firstChild) root.removeChild(root.firstChild);
			root.appendChild(node);
			harness.ready = true;
			window.__ready = true;
			document.documentElement.setAttribute('data-ready', '1');
			return node;
		}).catch(function(error) {
			harness.bootError = String(error && error.stack || error);
			document.documentElement.setAttribute('data-error', '1');
			if (window.console && console.error) console.error('ui-preview boot failed:', error);
			throw error;
		});
	}

	harness.boot = boot;

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function() { boot().catch(function() {}); });
	else boot().catch(function() {});
})();
