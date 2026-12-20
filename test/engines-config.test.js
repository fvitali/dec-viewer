/**
 * SPDX-License-Identifier: MIT
 * engines-config.test.js - Tests of engines.json (loader, GET /engines, default engine, startup errors).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { loadEngines } = require('../enginesConfig.js');

const ROOT = path.join(__dirname, '..');
const REPO_FILE = path.join(ROOT, 'engines.json');
const SERVER_JS = path.join(ROOT, 'server.js');

function tempJson(content) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engines-'));
	const file = path.join(dir, 'engines.json');
	fs.writeFileSync(file, content);
	return { file, clean: () => { fs.unlinkSync(file); fs.rmdirSync(dir); } };
}

test('repository file: default 2.0, 1.0 on 3031, 2.0 on 3030 labelled "2.0 beta"', () => {
	const c = loadEngines(REPO_FILE, {});
	assert.strictEqual(c.default, '2.0');
	assert.deepStrictEqual([c.engines['1.0'].url, c.engines['1.0'].label], ['http://localhost:3031', '1.0']);
	assert.deepStrictEqual([c.engines['2.0'].url, c.engines['2.0'].label], ['http://localhost:3030', '2.0 beta']);
});

test('environment variables win over the file', () => {
	const c = loadEngines(REPO_FILE, { FUSEKI_URL: 'http://a:1', FUSEKI_URL_V1: 'http://b:2', DEFAULT_ENGINE: '1.0' });
	assert.strictEqual(c.engines['2.0'].url, 'http://a:1');
	assert.strictEqual(c.engines['1.0'].url, 'http://b:2');
	assert.strictEqual(c.default, '1.0');
	assert.strictEqual(loadEngines(REPO_FILE, { DEFAULT_ENGINE: '2.0' }).default, '2.0');
});

test('missing or malformed file: clear error', () => {
	assert.throws(() => loadEngines(path.join(os.tmpdir(), 'no-such-engines.json'), {}), /Cannot read the engines configuration .*file not found/);
	const cases = [
		['not json', /Cannot read the engines configuration/],
		['{}', /missing "engines"/],
		['{"default":"2.0","engines":{"1.0":{"url":"http://x","label":"1"}}}', /engine "2.0" needs a "url"/],
		['{"default":"2.0","engines":{"1.0":{"url":"x","label":"1"},"2.0":{"url":"http://x","label":"2"}}}', /engine "1.0" needs a "url"/],
		['{"default":"2.0","engines":{"1.0":{"url":"http://x"},"2.0":{"url":"http://x","label":"2"}}}', /engine "1.0" needs a "label"/],
		['{"default":"3.0","engines":{"1.0":{"url":"http://x","label":"1"},"2.0":{"url":"http://x","label":"2"}}}', /"default" is "3\.0"/],
	];
	for (const [content, re] of cases) {
		const t = tempJson(content);
		try { assert.throws(() => loadEngines(t.file, {}), re, content); } finally { t.clean(); }
	}
	assert.throws(() => loadEngines(REPO_FILE, { DEFAULT_ENGINE: '9' }), /DEFAULT_ENGINE is "9"/);
});

test('server refuses to start with a malformed file, with a clear message', () => {
	const t = tempJson('{ broken');
	try {
		const r = spawnSync(process.execPath, [SERVER_JS], {
			env: { ...process.env, ENGINES_FILE: t.file, PORT: '0' }, encoding: 'utf8', timeout: 10000,
		});
		assert.notStrictEqual(r.status, 0);
		assert.match(r.stderr, /Cannot start the DEC Viewer server\. Cannot read the engines configuration/);
	} finally { t.clean(); }
});

async function startViewer(env) {
	const probe = http.createServer();
	await new Promise((r) => probe.listen(0, '127.0.0.1', r));
	const port = probe.address().port;
	await new Promise((r) => probe.close(r));
	const child = spawn(process.execPath, [SERVER_JS], {
		env: { ...process.env, DEFAULT_ENGINE: '', ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'ignore'],
	});
	await new Promise((resolve, reject) => {
		child.once('exit', (c) => reject(new Error(`server exited early (${c})`)));
		child.stdout.on('data', (d) => { if (String(d).includes('running')) resolve(); });
	});
	child.removeAllListeners('exit');
	return { child, base: `http://127.0.0.1:${port}` };
}

function fake(who) {
	const calls = [];
	const server = http.createServer((req, res) => {
		calls.push(req.url);
		res.setHeader('Content-Type', 'application/json');
		res.end(JSON.stringify({ head: { vars: [] }, results: { bindings: [], who } }));
	});
	return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

for (const [file, def] of [[REPO_FILE, '2.0']]) {
	test(`GET /engines and default routing with ${path.basename(file)} (default ${def})`, async (t) => {
		const v1 = await fake('v1');
		const v2 = await fake('v2');
		// PER_SESSION_DATASETS=false: this test is about the routing between engines; the fake engine does not speak the
		// administration API of Fuseki, which the datasets per session need (tests in dataset-session.test.js)
		const viewer = await startViewer({ ENGINES_FILE: file, FUSEKI_URL_V1: v1.url, FUSEKI_URL: v2.url, PER_SESSION_DATASETS: 'false' });
		t.after(() => { viewer.child.kill(); v1.server.close(); v2.server.close(); });

		const e = await (await fetch(`${viewer.base}/engines`)).json();
		assert.deepStrictEqual(e, { default: def, engines: [{ id: '1.0', label: '1.0' }, { id: '2.0', label: '2.0 beta' }] });
		assert.ok(!JSON.stringify(e).includes('http'), 'no addresses are exposed');

		// request without `engine` -> the configured default
		const r = await fetch(`${viewer.base}/sparql`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'q' }),
		});
		assert.strictEqual((await r.json()).results.who, def === '1.0' ? 'v1' : 'v2');
		assert.strictEqual(r.headers.get('X-Reasoner-Engine'), def);
		assert.strictEqual(v1.calls.length + v2.calls.length, def === '1.0' ? 1 : 3, '2.0 adds the two reads of the counterparts');

		// explicit engine still wins
		const other = def === '1.0' ? '2.0' : '1.0';
		const r2 = await fetch(`${viewer.base}/sparql`, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'q', engine: other }),
		});
		assert.strictEqual(r2.headers.get('X-Reasoner-Engine'), other);
	});
}

test('perSessionDatasets: true for the 2.0, false for the 1.0, PER_SESSION_DATASETS overrides, bad type refused', () => {
	for (const file of [REPO_FILE]) {
		const c = loadEngines(file, {});
		assert.strictEqual(c.engines['2.0'].perSessionDatasets, true, file);
		assert.strictEqual(c.engines['1.0'].perSessionDatasets, false, file);
		assert.strictEqual(loadEngines(file, { PER_SESSION_DATASETS: 'false' }).engines['2.0'].perSessionDatasets, false);
	}
	const t = tempJson(JSON.stringify({ default: '2.0', engines: {
		'1.0': { url: 'http://a', label: '1.0' }, '2.0': { url: 'http://b', label: '2', perSessionDatasets: 'yes' } } }));
	try { assert.throws(() => loadEngines(t.file, {}), /perSessionDatasets/); } finally { t.clean(); }
});

test('DEFAULT_ENGINE from the environment wins over the file', async (t) => {
	const viewer = await startViewer({ ENGINES_FILE: REPO_FILE, DEFAULT_ENGINE: '1.0' });
	t.after(() => viewer.child.kill());
	assert.strictEqual((await (await fetch(`${viewer.base}/engines`)).json()).default, '1.0');
});
