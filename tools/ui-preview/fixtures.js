'use strict';

/*
 * Local, synthetic fixtures for the SMS console preview harness.
 *
 * Nothing here comes from a real router: senders, bodies, counts and SMTP
 * history are invented test data. The real native view JS is loaded unchanged
 * by runtime.js and talks to these fixtures through the mock `luci.sms` RPC
 * backend below.
 *
 * Exposes window.__fixtures with createState(scenario) and handle(...).
 */
(function() {
	// Fixed base epoch keeps screenshots and counts deterministic. 2026-10-25.
	var BASE = 1792895400;

	function ts(minutesAgo) { return BASE - minutesAgo * 60; }

	function localStamp(epoch) {
		var shifted = new Date((epoch + 8 * 3600) * 1000);
		return shifted.toISOString().slice(0, 19).replace('T', ' ') + ' +08:00';
	}

	var SENDERS = ['10690001', '+8613800138000', '95588', '10086', 'TEST-ALERT', '+15550001234'];
	var BODIES = [
		'【测试】您的验证码为 123456，5 分钟内有效。',
		'测试短信：订单 #TEST-0001 已发货，请留意签收。',
		'这是一条用于本地预览的合成短信，不含任何真实数据。',
		'Your test verification code is 654321. Do not share it.',
		'<script>alert("xss")</script> 这是一条包含尖括号的合成测试文本',
		'',
		'较长的合成测试短信：' + '内容片段。'.repeat(40)
	];
	var STATUSES = ['sent', 'pending', 'failed', 'historical', 'partial', 'skipped'];
	var ERRORS = {
		failed: '测试 SMTP 超时（合成错误，非真实记录）',
		partial: null
	};

	function clone(value) { return JSON.parse(JSON.stringify(value)); }

	function makeMessages(count) {
		var rows = [];
		for (var i = 0; i < count; i++) {
			var status = STATUSES[i % STATUSES.length];
			var storage = i % 3 === 0 ? 'SM' : 'ME';
			var read = i % 4 !== 0;
			var starred = i % 7 === 0;
			var received = ts(i * 7 + 3);
			rows.push({
				id: 'test-msg-' + String(i).padStart(4, '0'),
				modem: 'test-modem-0',
				device: 'TestModem EC200U',
				storage: storage,
				sender: SENDERS[i % SENDERS.length],
				text: BODIES[i % BODIES.length],
				timestamp: localStamp(received),
				received_at: received,
				read: read,
				starred: starred,
				forward_status: status,
				forward_attempts: status === 'failed' ? 3 : 0,
				forward_error: ERRORS[status] || null,
				incomplete: status === 'partial'
			});
		}
		return rows;
	}

	function makeSettings() {
		return {
			enabled: true,
			interval: 5,
			data_dir: '/mnt/test-disk/sms-inbox',
			smtp_enabled: true,
			smtp_host: 'mail.smtp2go.com',
			smtp_port: 443,
			smtp_security: 'tls',
			smtp_username: 'test-smtp-user',
			smtp_from: 'sms-test@example.test',
			smtp_to: 'inbox-test@example.test',
			smtp_password_set: true,
			forward_existing: false,
			subject_prefix: '[测试短信]'
		};
	}

	function makeHistory() {
		return [
			{ id: 'test-msg-0000', sender: '10690001', status: 'sent', at: ts(5) },
			{ id: 'test-msg-0001', sender: '+8613800138000', status: 'failed', error: '测试 SMTP 认证失败（合成）', at: ts(20) },
			{ id: 'test-msg-0002', sender: '95588', status: 'partial', at: ts(40) },
			{ id: 'test-msg-0003', sender: '10086', status: 'historical', at: ts(90) }
		];
	}

	function createState(scenario) {
		scenario = scenario || 'default';
		var messages = scenario === 'empty' ? [] : makeMessages(scenario === 'few' ? 3 : 120);
		return {
			scenario: scenario,
			messages: messages,
			settings: makeSettings(),
			history: makeHistory(),
			modems: scenario === 'no-modem' ? [] : [{ id: 'test-modem-0', label: 'TestModem EC200U', ready: true }, { id: 'test-modem-1', label: 'TestModem RM500Q', ready: true }, { id: 'test-modem-offline', label: 'TestModem Offline', ready: false }],
			flags: {
				failMessages: scenario === 'error',
				failStatus: scenario === 'error',
				failTestSmtp: false,
				failSave: false,
				slowSave: false,
				failModems: false,
				slowSend: false,
				rejectSend: false,
				sendResponse: null,
				serviceError: null,
				smtpError: null
			}
		};
	}

	function filterMessages(state, params) {
		var rows = state.messages.slice();
		if (params.filter === 'unread') rows = rows.filter(function(m) { return !m.read; });
		else if (params.filter === 'starred') rows = rows.filter(function(m) { return m.starred; });
		if (params.store) rows = rows.filter(function(m) { return m.storage === params.store; });
		if (params.modem) rows = rows.filter(function(m) { return m.modem === params.modem; });
		if (params.query) {
			var q = String(params.query).toLowerCase();
			rows = rows.filter(function(m) {
				return String(m.sender || '').toLowerCase().indexOf(q) >= 0 || String(m.text || '').toLowerCase().indexOf(q) >= 0;
			});
		}
		return rows;
	}

	function buildStatus(state) {
		var rows = state.messages;
		var pendingStates = ['pending', 'retry', 'sending', 'partial', 'held'];
		return {
			ok: true,
			service: {
				running: true,
				last_scan: ts(1),
				poll_interval: 5,
				last_error: state.flags.serviceError
			},
			storage: {
				path: state.settings.data_dir + '/inbox.sqlite3',
				available: true,
				free_bytes: 64 * 1024 * 1024 * 1024
			},
			counts: {
				total: rows.length,
				unread: rows.filter(function(m) { return !m.read; }).length,
				starred: rows.filter(function(m) { return m.starred; }).length,
				forwarded: rows.filter(function(m) { return m.forward_status === 'sent'; }).length,
				pending: rows.filter(function(m) { return pendingStates.indexOf(m.forward_status) >= 0; }).length
			},
			modems: [{
				id: 'test-modem-0',
				label: 'TestModem EC200U',
				state: 'READY',
				stores: {
					SM: { count: rows.filter(function(m) { return m.storage === 'SM'; }).length },
					ME: { count: rows.filter(function(m) { return m.storage === 'ME'; }).length }
				}
			}],
			smtp: {
				enabled: state.settings.smtp_enabled,
				configured: true,
				last_success: ts(5),
				last_error: state.flags.smtpError
			},
			history: state.history
		};
	}

	function fail(message, error) {
		return { ok: false, error: error || 'test_failure', message: message };
	}

	/*
	 * Mock luci.sms backend. Only the params actually supplied by the view are
	 * read: optional update fields stay omitted, matching the real RPC contract.
	 */
	function handle(method, params, state, harness) {
		params = params || {};
		harness.calls.push({ method: method, params: clone(params) });
		var delay = 0;

		var result;
		switch (method) {
			case 'status':
				result = state.flags.failStatus ? fail('无法读取后台状态（合成错误）。', 'status_failed') : buildStatus(state);
				break;
			case 'get_settings':
				result = { ok: true, settings: clone(state.settings) };
				break;
			case 'modems':
				result = state.flags.failModems ? fail('无法读取发送模块（合成错误）。', 'modems_failed') : { ok: true, modems: clone(state.modems) };
				break;
			case 'send_sms':
				result = state.flags.sendResponse || { ok: true, parts: 1, refs: [42], message: '模块已接受短信（合成测试）。' };
				if (state.flags.slowSend) delay = 1500;
				if (state.flags.rejectSend) return Promise.reject(new Error('Synthetic SMS transport timeout'));
				break;
			case 'messages':
				if (state.flags.failMessages) {
					result = fail('无法读取短信列表（合成错误）。', 'messages_failed');
					break;
				}
				var matched = filterMessages(state, params);
				var offset = Number(params.offset || 0);
				var limit = Number(params.limit || 50);
				result = {
					ok: true,
					messages: matched.slice(offset, offset + limit).map(clone),
					total: matched.length
				};
				break;
			case 'update':
				var target = state.messages.filter(function(m) { return m.id === params.id; })[0];
				if (!target) { result = fail('未找到短信（合成错误）。', 'not_found'); break; }
				Object.keys(params).forEach(function(key) {
					if (key !== 'id') target[key] = params[key];
				});
				result = { ok: true };
				break;
			case 'remove':
				state.messages = state.messages.filter(function(m) { return m.id !== params.id; });
				result = { ok: true };
				break;
			case 'sync':
				result = { ok: true };
				break;
			case 'retry':
				var retryTarget = state.messages.filter(function(m) { return m.id === params.id; })[0];
				if (retryTarget) { retryTarget.forward_status = 'pending'; retryTarget.forward_error = null; }
				result = { ok: true };
				break;
			case 'test_smtp':
				result = state.flags.failTestSmtp
					? fail('邮箱认证失败（合成错误）。', 'smtp_auth')
					: { ok: true, message: '测试邮件已提交到 SMTP 服务器（合成测试）。' };
				break;
			case 'save_settings':
				if (state.flags.failSave) { result = fail('保存设置失败（合成错误）。', 'save_failed'); break; }
				var incoming = params.settings || {};
				Object.keys(incoming).forEach(function(key) {
					if (key !== 'smtp_password') state.settings[key] = incoming[key];
				});
				state.settings.smtp_password_set = true;
				result = { ok: true, settings: clone(state.settings) };
				if (state.flags.slowSave) delay = 600;
				break;
			default:
				result = { ok: true };
		}

		return new Promise(function(resolve) {
			if (delay) setTimeout(function() { resolve(clone(result)); }, delay);
			else resolve(clone(result));
		});
	}

	window.__fixtures = {
		createState: createState,
		handle: handle,
		BASE: BASE
	};
})();
