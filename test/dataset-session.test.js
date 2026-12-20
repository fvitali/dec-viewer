/**
 * SPDX-License-Identifier: MIT
 * dataset-session.test.js - the viewer server with one dataset per session, run against a pretend Fuseki:
 * creation at first use and cookie, validation of the cookie, X-Dataset-Status, ceiling with 503 and Retry-After, DELETE /dataset,
 * the 1.0 always on /dec, the sequence of "Try". No real Fuseki or reasoner is involved.
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startFakeFuseki } = require('./helpers/fake-fuseki.js');
const { WORDS, isSessionName } = require('../datasetName.js');

const SERVER_JS = path.join(__dirname, '..', 'server.js');
const QUERY = { query: 'SELECT * WHERE { ?s ?p ?o }' };

async function freePort() {
	const probe = http.createServer();
	await new Promise((r) => probe.listen(0, '127.0.0.1', r));
	const port = probe.address().port;
	await new Promise((r) => probe.close(r));
	return port;
}

/** Starts the pretend Fuseki and the viewer on it. `env` adds settings of the viewer (MAX_SESSION_DATASETS...). */
async function setup(t, { initial = [], env = {} } = {}) {
	const fuseki = await startFakeFuseki({ initial });
	const port = await freePort();
	const child = spawn(process.execPath, [SERVER_JS], {
		env: { ...process.env, FUSEKI_URL: fuseki.url, FUSEKI_URL_V1: fuseki.url, PORT: String(port), ...env },
		stdio: ['ignore', 'pipe', 'ignore'],
	});
	t.after(async () => { child.kill(); await fuseki.close(); });
	await new Promise((resolve, reject) => {
		child.once('error', reject);
		child.stdout.on('data', (d) => { if (String(d).includes('running')) resolve(); });
	});
	const base = `http://127.0.0.1:${port}`;
	const post = (route, body, cookie) => fetch(base + route, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: `privateDataset=${cookie}` } : {}) },
		body: JSON.stringify(body),
	});
	const del = (cookie) => fetch(base + '/dataset', { method: 'DELETE', headers: cookie ? { Cookie: `privateDataset=${cookie}` } : {} });
	return { fuseki, base, post, del };
}

/** The value of the privateDataset cookie set by a response, or null. */
const cookieOf = (r) => {
	const line = r.headers.getSetCookie().find((c) => c.startsWith('privateDataset='));
	return line ? { value: decodeURIComponent(line.split(';')[0].split('=')[1]), line } : null;
};
const sessionName = (i) => `${WORDS[i]}-${WORDS[i + 1]}-${WORDS[i + 2]}`;
const creations = (fuseki) => fuseki.calls.filter((c) => c === 'POST /$/datasets');

test('first use creates the dataset and sets the cookie; the second use does not create again', async (t) => {
	const { fuseki, post } = await setup(t);
	const r1 = await post('/sparql', QUERY);
	assert.strictEqual(r1.status, 200);
	assert.strictEqual(r1.headers.get('X-Dataset-Status'), 'created');
	assert.strictEqual(r1.headers.get('X-Reasoner-Engine'), '2.0');
	const cookie = cookieOf(r1);
	assert.ok(cookie && isSessionName(cookie.value), 'valid session name in the cookie');
	assert.match(cookie.line, /HttpOnly/i);
	assert.match(cookie.line, /Max-Age=3600/i, 'sliding 60 minutes');
	assert.ok(fuseki.datasets.has(cookie.value));
	assert.ok(fuseki.calls.includes(`POST /${cookie.value}/sparql`));

	const r2 = await post('/sparql', QUERY, cookie.value);
	assert.strictEqual(r2.status, 200);
	assert.strictEqual(r2.headers.get('X-Dataset-Status'), 'ready');
	assert.strictEqual(cookieOf(r2).value, cookie.value, 'the cookie is renewed');
	assert.strictEqual(creations(fuseki).length, 1);
	assert.strictEqual(fuseki.datasets.get('dec').sparql, 0, '"dec" is not written by the viewer with the 2.0');
});

test('pages and /engines create nothing and set no cookie', async (t) => {
	const { fuseki, base } = await setup(t);
	const r = await fetch(base + '/engines');
	assert.strictEqual(r.status, 200);
	assert.strictEqual(cookieOf(r), null);
	assert.deepStrictEqual(fuseki.calls, []);
});

test('a cookie that is not a session name is ignored: a new dataset is created and the value never reaches an address', async (t) => {
	const { fuseki, post } = await setup(t, { env: { MAX_SESSION_DATASETS: '16' } }); // seven datasets: over the default ceiling of 4
	for (const bad of ['..%2F%24%2Fdatasets%2Fdec', 'dec', 'Apple-Animal-Basket', 'apple-animal-undefined', 'apple-animal', '%2e%2e', 'x'.repeat(200)]) {
		const r = await post('/sparql', QUERY, bad);
		assert.strictEqual(r.status, 200, bad);
		assert.strictEqual(r.headers.get('X-Dataset-Status'), 'created', bad);
		assert.ok(isSessionName(cookieOf(r).value), bad);
	}
	assert.strictEqual(creations(fuseki).length, 7);
	for (const call of fuseki.calls) assert.ok(!call.includes('..') && !/\/dec\//.test(call) && !call.includes('undefined'), call);
});

test('cookie valid but dataset gone: recreated, same name, empty', async (t) => {
	const { fuseki, post } = await setup(t);
	const name = sessionName(7);
	const r = await post('/sparql', QUERY, name);
	assert.strictEqual(r.status, 200);
	assert.strictEqual(r.headers.get('X-Dataset-Status'), 'recreated');
	assert.strictEqual(cookieOf(r).value, name);
	assert.ok(fuseki.datasets.has(name));
});

test('restart of the engine: the dataset is reopened empty, the answer says "recreated" (the notice of the Atlas); "dec" is untouched', async (t) => {
	const { fuseki, post } = await setup(t);
	const r1 = await post('/sparql', QUERY);
	const name = cookieOf(r1).value;
	fuseki.restart();
	await new Promise((resolve) => setTimeout(resolve, 5200)); // the viewer reads the start time of the engine every 5 seconds
	const r2 = await post('/sparql', QUERY, name);
	assert.strictEqual(r2.status, 200);
	assert.strictEqual(r2.headers.get('X-Dataset-Status'), 'recreated');
	assert.strictEqual(cookieOf(r2).value, name);
	const r3 = await post('/sparql', QUERY, name);
	assert.strictEqual(r3.headers.get('X-Dataset-Status'), 'ready');
	assert.ok(fuseki.datasets.has('dec'));
	assert.ok(!fuseki.calls.includes('DELETE /$/datasets/dec'));
});

test('a drawn name refused with 409 is replaced by another draw', async (t) => {
	const { fuseki, post } = await setup(t);
	fuseki.conflicts = 1;
	const r = await post('/sparql', QUERY);
	assert.strictEqual(r.status, 200);
	assert.strictEqual(creations(fuseki).length, 2);
	assert.strictEqual(fuseki.datasets.size, 2); // dec and the new one
	assert.ok(fuseki.datasets.has(cookieOf(r).value));
});

test('parallel requests of a browser whose dataset is gone create it once', async (t) => {
	const { fuseki, post } = await setup(t);
	const name = sessionName(12);
	const rs = await Promise.all(Array.from({ length: 5 }, () => post('/sparql', QUERY, name)));
	for (const r of rs) assert.strictEqual(r.status, 200);
	assert.strictEqual(creations(fuseki).length, 1);
});

test('ceiling: 503 with Retry-After and no cookie; after an idle dataset is old enough it is removed and the visitor is served', async (t) => {
	const a = sessionName(0), b = sessionName(3);
	const { fuseki, post } = await setup(t, { initial: [a, b], env: { MAX_SESSION_DATASETS: '2', EVICT_AFTER_MINUTES: '0.01' } });
	const full = await post('/sparql', QUERY);
	assert.strictEqual(full.status, 503);
	assert.strictEqual(full.headers.get('Retry-After'), '300');
	assert.strictEqual(cookieOf(full), null);
	assert.deepStrictEqual(await full.json(), {
		error: 'Dataset capacity reached',
		message: 'All 2 workspaces are in use. Try again in a few minutes.',
		engine: '2.0',
	});
	assert.strictEqual(fuseki.datasets.size, 3);

	await new Promise((r) => setTimeout(r, 900)); // 0.6 s: the two are idle long enough
	const ok = await post('/sparql', QUERY);
	assert.strictEqual(ok.status, 200);
	assert.strictEqual(ok.headers.get('X-Dataset-Status'), 'created');
	assert.strictEqual(fuseki.datasets.size, 3, 'one removed, one created: still the ceiling');
	assert.ok(fuseki.datasets.has('dec'));
});

test('DELETE /dataset removes the dataset of the session and the cookie; the second time is still 200', async (t) => {
	const { fuseki, post, del } = await setup(t);
	const name = cookieOf(await post('/sparql', QUERY)).value;
	const r1 = await del(name);
	assert.strictEqual(r1.status, 200);
	assert.deepStrictEqual((await r1.json()).deleted, true);
	assert.ok(fuseki.calls.includes(`DELETE /$/datasets/${name}`));
	assert.ok(!fuseki.datasets.has(name));
	assert.match(r1.headers.getSetCookie().join(' '), /privateDataset=;/);

	const r2 = await del(name);
	assert.strictEqual(r2.status, 200);
	assert.strictEqual((await r2.json()).deleted, false);
	assert.ok(fuseki.datasets.has('dec'));
});

test('DELETE /dataset without a valid cookie calls nothing; with the cookie "dec" it cannot delete the shared dataset', async (t) => {
	const { fuseki, del } = await setup(t);
	assert.strictEqual((await del()).status, 200);
	assert.strictEqual((await del('dec')).status, 200);
	assert.strictEqual((await del('../$/datasets/dec')).status, 200);
	assert.deepStrictEqual(fuseki.calls, []);
	assert.ok(fuseki.datasets.has('dec'));
});

test('engine 1.0: always /dec, no creation, no cookie, no X-Dataset-Status', async (t) => {
	const { fuseki, post } = await setup(t);
	const r = await post('/sparql', { ...QUERY, engine: '1.0' }, sessionName(5));
	assert.strictEqual(r.status, 200);
	assert.strictEqual(r.headers.get('X-Reasoner-Engine'), '1.0');
	assert.strictEqual(r.headers.get('X-Dataset-Status'), null);
	assert.strictEqual(cookieOf(r), null);
	assert.deepStrictEqual(fuseki.calls, ['POST /dec/sparql']);
});

test('Try (update with clearDataset): the dataset is created if missing, then CLEAR ALL, the update and the read-back on it', async (t) => {
	const { fuseki, post } = await setup(t);
	const r = await post('/update', { update: 'INSERT DATA { <urn:a> <urn:p> <urn:b> }', clearDataset: true });
	assert.strictEqual(r.status, 200);
	const name = cookieOf(r).value;
	assert.strictEqual(r.headers.get('X-Dataset-Status'), 'created');
	const own = fuseki.calls.filter((c) => c.includes('/' + name + '/'));
	// CLEAR ALL, update, read-back; then the two reads of the counterparts that the viewer adds for the 2.0
	assert.deepStrictEqual(own, [`POST /${name}/update`, `POST /${name}/update`, `POST /${name}/sparql`, `POST /${name}/sparql`, `POST /${name}/sparql`]);
	assert.strictEqual(fuseki.updates[0], 'CLEAR ALL; ');
	assert.match(fuseki.updates[1], /INSERT DATA/);
	assert.ok(!fuseki.calls.some((c) => c.startsWith('POST /dec/')));
});

test('an engine that does not answer: 503 "not responding" (nested under "error" for /sparql, flat for /update), no cookie', async (t) => {
	const { fuseki, post } = await setup(t);
	await fuseki.close();
	const r = await post('/sparql', QUERY);
	assert.strictEqual(r.status, 503);
	assert.strictEqual(cookieOf(r), null);
	assert.match((await r.json()).error.message, /Reasoner 2\.0 is not responding/);
	const u = await post('/update', { update: 'INSERT DATA {}' });
	assert.strictEqual(u.status, 503);
	assert.match((await u.json()).message, /Reasoner 2\.0 is not responding/);
});
