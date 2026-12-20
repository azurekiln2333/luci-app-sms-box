'use strict';

/*
 * Tiny static server for the SMS console browser preview.
 *
 * It serves the harness page and mocks under /harness/* and, crucially, the
 * REAL view JS and CSS straight from htdocs so the browser exercises the
 * shipped code (not a copy). No third-party dependencies.
 *
 * Usage:
 *   node tools/ui-preview/server.js [--port 8765]
 *   node tools/ui-preview/server.js --scenario empty
 *
 * The test driver (tests/ui-browser.js) imports createServer() and picks an
 * ephemeral port.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const HARNESS_DIR = __dirname;

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml'
};

function send(res, status, body, type) {
	res.writeHead(status, {
		'Content-Type': type || 'text/plain; charset=utf-8',
		'Cache-Control': 'no-store',
		'X-Preview-Harness': 'luci-sms'
	});
	res.end(body);
}

function readFile(file) {
	return fs.promises.readFile(file);
}

/*
 * Route map. Every path is either a harness asset or a real htdocs asset; there
 * is no directory traversal because the map is explicit.
 */
function resolveRoute(pathname) {
	switch (pathname) {
		case '/':
		case '/index.html':
			return { file: path.join(HARNESS_DIR, 'index.html'), type: MIME['.html'] };
		case '/harness/fixtures.js':
			return { file: path.join(HARNESS_DIR, 'fixtures.js'), type: MIME['.js'] };
		case '/harness/runtime.js':
			return { file: path.join(HARNESS_DIR, 'runtime.js'), type: MIME['.js'] };
		case '/luci-static/resources/view/sms-inbox.js':
			return { file: path.join(ROOT, 'htdocs', 'luci-static', 'resources', 'view', 'sms-inbox.js'), type: MIME['.js'] };
		case '/luci-static/resources/sms-inbox/style.css':
			return { file: path.join(ROOT, 'htdocs', 'luci-static', 'resources', 'sms-inbox', 'style.css'), type: MIME['.css'] };
		default:
			return null;
	}
}

function createServer() {
	return http.createServer(async (req, res) => {
		try {
			const url = new URL(req.url, 'http://localhost');
			if (req.method !== 'GET' && req.method !== 'HEAD') {
				send(res, 405, 'Method Not Allowed');
				return;
			}
			if (url.pathname === '/favicon.ico') {
				res.writeHead(204, { 'Cache-Control': 'no-store' });
				res.end();
				return;
			}
			const route = resolveRoute(url.pathname);
			if (!route) {
				send(res, 404, 'Not found: ' + url.pathname);
				return;
			}
			const body = await readFile(route.file);
			send(res, 200, body, route.type);
		} catch (error) {
			if (error && error.code === 'ENOENT') send(res, 404, 'Not found');
			else send(res, 500, 'Preview server error: ' + (error && error.message || error));
		}
	});
}

function start(options) {
	options = options || {};
	const server = createServer();
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port || 0, options.host || '127.0.0.1', () => {
			const address = server.address();
			const baseUrl = 'http://' + (options.host || '127.0.0.1') + ':' + address.port;
			resolve({ server, port: address.port, baseUrl });
		});
	});
}

module.exports = { createServer, start, ROOT, HARNESS_DIR };

if (require.main === module) {
	const argv = process.argv.slice(2);
	function arg(name, fallback) {
		const index = argv.indexOf(name);
		return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
	}
	const port = Number(arg('--port', process.env.PORT || 8765));
	const scenario = arg('--scenario', 'default');
	start({ port }).then(({ baseUrl }) => {
		console.log('SMS console preview (real view + mock RPC, synthetic data)');
		console.log('  Inbox:  ' + baseUrl + '/?scenario=' + scenario);
		console.log('  Send:   ' + baseUrl + '/?scenario=' + scenario + '#send');
		console.log('  SMTP:   ' + baseUrl + '/?scenario=' + scenario + '#smtp');
		console.log('  Empty:  ' + baseUrl + '/?scenario=empty');
		console.log('  Error:  ' + baseUrl + '/?scenario=error');
		console.log('Press Ctrl+C to stop.');
	}).catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
