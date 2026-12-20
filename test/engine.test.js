/**
 * SPDX-License-Identifier: MIT
 * engine.test.js - Tests of the engine switch (`engine` parameter) of the DEC Viewer server.
 * Two fake HTTP engines on free ports; the real server.js runs as a child process.
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER_JS = path.join(__dirname, '..', 'server.js');
const BINDINGS = (who) => ({ head: { vars: ['s'] }, results: { bindings: [{ s: { value: who } }] } });

/** Starts a fake engine that records each request and answers with its own name. */
function fakeEngine(who) {
	const calls = [];
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', (c) => { body += c; });
		req.on('end', () => {
			const url = new URL(req.url, 'http://x');
			// the viewer sends `query` and `update` form-encoded in the body; the address is read too
			const form = new URLSearchParams(body);
			const get = (name) => form.get(name) ?? url.searchParams.get(name);
			calls.push({ path: url.pathname, query: get('query'), update: get('update') });
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify(BINDINGS(who)));
		});
	});
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () =>
		resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

async function freePort() {
	const s = http.createServer();
	await new Promise((r) => s.listen(0, '127.0.0.1', r));
	const { port } = s.address();
	await new Promise((r) => s.close(r));
	return port;
}

async function startViewer(env) {
	const port = await freePort();
	const child = spawn(process.execPath, [SERVER_JS], {
		// PER_SESSION_DATASETS=false: these tests are about the routing between engines, and the fake engines do not speak
		// the administration API of Fuseki that the datasets per session need (tests in dataset-session.test.js)
		env: { ...process.env, PER_SESSION_DATASETS: 'false', ...env, PORT: String(port) },
		stdio: ['ignore', 'pipe', 'ignore'],
	});
	await new Promise((resolve, reject) => {
		child.once('error', reject);
		child.once('exit', (c) => reject(new Error(`server exited early (${c})`)));
		child.stdout.on('data', (d) => { if (String(d).includes('running')) resolve(); });
	});
	child.removeAllListeners('exit');
	return { child, base: `http://127.0.0.1:${port}` };
}

async function post(base, route, body) {
	const r = await fetch(base + route, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
	});
	return { status: r.status, json: await r.json() };
}

const who = (r) => r.json.results.bindings[0].s.value;

test('engine switch', async (t) => {
	const v1 = await fakeEngine('v1');
	const v2 = await fakeEngine('v2');
	const viewer = await startViewer({ FUSEKI_URL: v2.url, FUSEKI_URL_V1: v1.url });
	t.after(() => { viewer.child.kill(); v1.server.close(); v2.server.close(); });
	const reset = () => { v1.calls.length = 0; v2.calls.length = 0; };

	await t.test('/sparql engine 1.0 goes to the 1.0 engine only', async () => {
		reset();
		const r = await post(viewer.base, '/sparql', { query: 'SELECT * {?s ?p ?o}', engine: '1.0' });
		assert.strictEqual(r.status, 200);
		assert.strictEqual(who(r), 'v1');
		assert.strictEqual(v1.calls.length, 1);
		assert.strictEqual(v2.calls.length, 0);
		assert.strictEqual(v1.calls[0].path, '/dec/sparql');
	});

	await t.test('/sparql engine 2.0 goes to the 2.0 engine only', async () => {
		reset();
		const r = await post(viewer.base, '/sparql', { query: 'SELECT * {?s ?p ?o}', engine: '2.0' });
		assert.strictEqual(who(r), 'v2');
		assert.strictEqual(v1.calls.length, 0);
		assert.strictEqual(v2.calls.length, 3, 'the query plus the two reads of the counterparts');
	});

	await t.test('/sparql without engine defaults to 2.0', async () => {
		reset();
		const r = await post(viewer.base, '/sparql', { query: 'SELECT * {?s ?p ?o}' });
		assert.strictEqual(who(r), 'v2');
		assert.strictEqual(v1.calls.length, 0);
	});

	await t.test('unknown engine: 400 with a clear message, nobody called', async () => {
		reset();
		for (const route of ['/sparql', '/update']) {
			for (const engine of ['3.0', '', null, 2]) {
				const r = await post(viewer.base, route, { query: 'q', update: 'u', engine });
				assert.strictEqual(r.status, 400, `${route} ${JSON.stringify(engine)}`);
				assert.match(r.json.message, /Unknown engine/);
				assert.match(r.json.message, /1\.0/);
			}
		}
		assert.strictEqual(v1.calls.length + v2.calls.length, 0);
	});

	await t.test('/update: CLEAR, update and final read all go to the same engine', async () => {
		for (const [engine, mine, other] of [['1.0', v1, v2], ['2.0', v2, v1], [undefined, v2, v1]]) {
			reset();
			const body = { update: 'INSERT DATA {}', clearDataset: true };
			if (engine) body.engine = engine;
			const r = await post(viewer.base, '/update', body);
			assert.strictEqual(r.status, 200);
			assert.strictEqual(mine.calls.length, engine === '1.0' ? 3 : 5, 'for 2.0 two more reads: the counterparts');
			assert.strictEqual(other.calls.length, 0);
			assert.match(mine.calls[0].update, /CLEAR ALL/);
			assert.strictEqual(mine.calls[1].update, 'INSERT DATA {}');
			assert.ok(mine.calls[2].query);
		}
	});
});

test('engine down: the error names the engine', async (t) => {
	const up = await fakeEngine('up');
	const deadPort = await freePort();
	const dead = `http://127.0.0.1:${deadPort}`;
	const viewer = await startViewer({ FUSEKI_URL: dead, FUSEKI_URL_V1: up.url });
	t.after(() => { viewer.child.kill(); up.server.close(); });

	await t.test('2.0 down: /sparql and /update name 2.0, 1.0 still works', async () => {
		let r = await post(viewer.base, '/sparql', { query: 'q', engine: '2.0' });
		assert.strictEqual(r.status, 503);
		assert.match(r.json.error.message, /Reasoner 2\.0 is not responding/);
		r = await post(viewer.base, '/update', { update: 'u', clearDataset: true });
		assert.strictEqual(r.status, 503);
		assert.match(r.json.message, /Reasoner 2\.0 is not responding/);
		r = await post(viewer.base, '/sparql', { query: 'q', engine: '1.0' });
		assert.strictEqual(r.status, 200);
	});

	await t.test('1.0 down: the error names 1.0', async () => {
		const v = await startViewer({ FUSEKI_URL: up.url, FUSEKI_URL_V1: dead });
		try {
			const r = await post(v.base, '/sparql', { query: 'q', engine: '1.0' });
			assert.strictEqual(r.status, 503);
			assert.match(r.json.error.message, /Reasoner 1\.0 is not responding/);
		} finally { v.child.kill(); }
	});
});
