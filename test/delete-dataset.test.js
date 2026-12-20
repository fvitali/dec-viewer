/**
 * SPDX-License-Identifier: MIT
 * delete-dataset.test.js - DELETE /dataset: the 2.0 reasoner has no per-session datasets, so the route must
 * not call the reasoner at all (it used to hit a nonexistent route and answer 500) and must close the session cookie.
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER_JS = path.join(__dirname, '..', 'server.js');

test('DELETE /dataset: 200, cookie cleared, reasoner never called', async (t) => {
	const calls = [];
	const fake = http.createServer((req, res) => { calls.push(`${req.method} ${req.url}`); res.statusCode = 405; res.end(); });
	await new Promise((r) => fake.listen(0, '127.0.0.1', r));
	const probe = http.createServer();
	await new Promise((r) => probe.listen(0, '127.0.0.1', r));
	const port = probe.address().port;
	await new Promise((r) => probe.close(r));
	const child = spawn(process.execPath, [SERVER_JS], {
		env: { ...process.env, FUSEKI_URL: `http://127.0.0.1:${fake.address().port}`, PORT: String(port) },
		stdio: ['ignore', 'pipe', 'ignore'],
	});
	t.after(() => { child.kill(); fake.close(); });
	await new Promise((resolve, reject) => {
		child.once('error', reject);
		child.stdout.on('data', (d) => { if (String(d).includes('running')) resolve(); });
	});
	const r = await fetch(`http://127.0.0.1:${port}/dataset`, { method: 'DELETE' });
	assert.strictEqual(r.status, 200);
	assert.match((await r.json()).message, /nothing deleted/);
	assert.match(r.headers.get('set-cookie') || '', /privateDataset=/);
	assert.deepStrictEqual(calls, []);
});
