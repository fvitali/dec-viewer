/**
 * SPDX-License-Identifier: MIT
 * session-triple-limit.test.js - the shared budget of explicit triples of the session datasets, against the
 * pretend Fuseki: the counter of the text, the refusal before anything is sent (413, with the triples still available), the sum
 * of the loads without "clear first", the budget shared by the sessions with the reserve for the free places, the space given back
 * by a deleted or emptied session, the forms that cannot be counted (400), no limit for the 1.0 and for SESSION_TRIPLE_BUDGET=0,
 * and the examples of the viewer inside the reserve.
 * Most tests use a budget of 10 and no reserve, so that one session sees the whole budget.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startFakeFuseki } = require('./helpers/fake-fuseki.js');
const { countUpdateTriples } = require('../tripleCount.js');

const SERVER_JS = path.join(__dirname, '..', 'server.js');

async function freePort() {
	const probe = http.createServer();
	await new Promise((r) => probe.listen(0, '127.0.0.1', r));
	const port = probe.address().port;
	await new Promise((r) => probe.close(r));
	return port;
}

async function setup(t, env = {}) {
	const fuseki = await startFakeFuseki();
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
	return { fuseki, post, base };
}
const cookieOf = (r) => {
	const line = r.headers.getSetCookie().find((c) => c.startsWith('privateDataset='));
	return line ? decodeURIComponent(line.split(';')[0].split('=')[1]) : null;
};
/** INSERT DATA with n triples, one per line */
const insert = (n, tag = 'a') => `INSERT DATA {\n${Array.from({ length: n }, (_, i) => `<urn:${tag}${i}> <urn:p> <urn:o> .`).join('\n')}\n}`;
const count = (text) => countUpdateTriples(text).added;
const SMALL = { SESSION_TRIPLE_BUDGET: '10', SESSION_TRIPLE_RESERVE: '0' };

test('counter: statements, lists with ; and ,, graphs, blank nodes, collections, literals, comments', () => {
	assert.strictEqual(count('INSERT DATA { <urn:a> <urn:p> <urn:b> }'), 1, 'the last "." may be missing');
	assert.strictEqual(count('INSERT DATA { <urn:a> <urn:p> <urn:b> . <urn:a> <urn:q> <urn:c> . }'), 2);
	assert.strictEqual(count('INSERT DATA { ex:a ex:p ex:b, ex:c, ex:d ; ex:q ex:e ; . }'), 4, 'a trailing ; adds nothing');
	assert.strictEqual(count('INSERT DATA { ex:a a ex:Person . [] dec:checkInconsistencies true . }'), 2);
	assert.strictEqual(count('INSERT DATA { GRAPH ex:g { ex:a ex:p ex:b . ex:c ex:p ex:d } GRAPH <urn:h> { ex:e ex:p ex:f } }'), 3, 'the name of the graph is not a triple');
	assert.strictEqual(count('INSERT DATA { ex:a ex:p [ ex:q ex:b ; ex:r ex:c ] . }'), 3, 'the bnode: its own two plus the one that links it');
	assert.strictEqual(count('INSERT DATA { ex:a ex:p [] . [ ex:q ex:b ] ex:r ex:c . }'), 3);
	assert.strictEqual(count('INSERT DATA { ex:a ex:p ( ex:x ex:y ) . }'), 5, 'two triples for each item of a collection, and the link');
	assert.strictEqual(count('INSERT DATA { ex:a ex:p "one. two; three, four"@en , """a . b\n""" ; ex:q 1.5 , "3"^^xsd:int . }'), 4, 'dots, ; and , inside literals and numbers are not separators');
	assert.strictEqual(count('INSERT DATA { ex:a ex:p <urn:x#y;z,w.> . # ex:b ex:p ex:c .\n ex:d ex:p ex:e . }'), 2, 'comments and # inside an address');
	assert.strictEqual(count('INSERT DATA { ex:a ex:knows << ex:g ex:by ex:p >> . << ex:g ex:by ex:p >> ex:when 1 . }'), 2, 'a quoted triple is a term');
	assert.strictEqual(count('PREFIX ex: <http://example.org/>\nPREFIX : <urn:x#>\nINSERT DATA { ex:a ex:p :b . }'), 1, 'PREFIX is not a triple');
	assert.strictEqual(count('INSERT DATA { PREFIX ex: <urn:e> ex:a ex:p ex:b . }'), 1, 'also a PREFIX inside the block');
	assert.strictEqual(count('INSERT DATA { ex:a ex:p ex:b } ; INSERT DATA { ex:c ex:p ex:d . ex:e ex:p ex:f }'), 3, 'two operations');
	assert.strictEqual(count(''), 0);
	assert.strictEqual(count(undefined), 0);
});

test('counter: DELETE DATA, CLEAR and DROP add nothing; the forms that cannot be counted are not bounded', () => {
	assert.deepStrictEqual(countUpdateTriples('DELETE DATA { ex:a ex:p ex:b . ex:c ex:p ex:d }'), { added: 0, bounded: true, clears: false });
	assert.deepStrictEqual(countUpdateTriples('CLEAR ALL; INSERT DATA { ex:a ex:p ex:b }'), { added: 1, bounded: true, clears: true });
	assert.deepStrictEqual(countUpdateTriples('DROP SILENT GRAPH <urn:g>'), { added: 0, bounded: true, clears: true });
	for (const text of [
		'INSERT { ?s ?p ?o } WHERE { ?s ?p ?o }',
		'DELETE { ?s ?p ?o } INSERT { ?s ?p ?o } WHERE { ?s ?p ?o }',
		'DELETE WHERE { ?s ?p ?o }',
		'INSERT { <urn:a> <urn:p> <urn:b> } WHERE {}',
		'LOAD <http://example.org/big.ttl>',
		'COPY DEFAULT TO <urn:g>',
		'ADD <urn:a> TO <urn:b>',
		'MOVE <urn:a> TO <urn:b>',
		'WITH <urn:g> DELETE { ?s ?p ?o } WHERE { ?s ?p ?o }',
		'INSERT DATA { ex:a ex:p ex:b } ; INSERT { ?s ?p ?o } WHERE { ?s ?p ?o }',
	]) {
		assert.strictEqual(countUpdateTriples(text).bounded, false, text);
	}
	assert.strictEqual(countUpdateTriples('INSERT DATA { ex:where ex:add "WHERE LOAD" . }').bounded, true, 'the words inside a block, a name or a string are data');
});

test('the examples of the viewer (Try) are within the reserve of 150 triples and none is refused', () => {
	const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'examples.html'), 'utf8');
	const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
	const blocks = [...html.matchAll(/<fv-sparql>([\s\S]*?)<\/fv-sparql>/g)].map((m) => decode(m[1]));
	assert.ok(blocks.length >= 90, `the examples found: ${blocks.length}`);
	let biggest = 0;
	for (const data of blocks) {
		// as the Atlas sends them: PREFIX lines, then INSERT DATA { data }
		const payload = ['PREFIX ex: <http://example.org/>', 'INSERT DATA {', data, '}'].join('\n');
		const r = countUpdateTriples(payload);
		assert.ok(r.bounded, data.slice(0, 80));
		assert.ok(r.added > 0, 'no triple counted in: ' + data.slice(0, 80));
		biggest = Math.max(biggest, r.added);
	}
	assert.ok(biggest <= 150, `the biggest example has ${biggest} triples: over the reserve`); // the reserve of a free place is what a late visitor can always load
});

test('server: an update over the budget gets 413 with the triples available; nothing is created and nothing is sent', async (t) => {
	const { fuseki, post } = await setup(t, SMALL);
	const r = await post('/update', { update: insert(11), clearDataset: true });
	assert.strictEqual(r.status, 413);
	const body = await r.json();
	assert.strictEqual(body.error, 'Dataset too large');
	assert.strictEqual(body.budget, 10);
	assert.strictEqual(body.available, 10);
	assert.strictEqual(body.loaded, 11);
	assert.match(body.message, /budget of 10 triples and 10 are available to you now/);
	assert.match(body.message, /This update has 11 triples/);
	assert.match(body.message, /the dataset is as it was/);
	assert.strictEqual(cookieOf(r), null, 'no dataset, no cookie');
	assert.deepStrictEqual(fuseki.calls, [], 'the engine was not called at all');
});

test('server: exactly the budget is accepted; the answer is the usual one', async (t) => {
	const { post } = await setup(t, SMALL);
	const r = await post('/update', { update: insert(10), clearDataset: true });
	assert.strictEqual(r.status, 200);
	assert.ok((await r.json()).head);
});

test('server: loads without "clear first" add up; the refused one changes nothing; "clear first" starts again from zero', async (t) => {
	const { fuseki, post } = await setup(t, SMALL);
	const first = await post('/update', { update: insert(6, 'a'), clearDataset: true });
	assert.strictEqual(first.status, 200);
	const name = cookieOf(first);
	const updatesBefore = fuseki.updates.length;
	const second = await post('/update', { update: insert(6, 'b'), clearDataset: false }, name);
	assert.strictEqual(second.status, 413);
	const body = await second.json();
	assert.deepStrictEqual([body.loaded, body.existing, body.total, body.available, body.budget], [6, 6, 12, 4, 10]);
	assert.match(body.message, /already holds 6/);
	assert.match(body.message, /4 are available to you now/);
	assert.strictEqual(fuseki.updates.length, updatesBefore, 'the refused update, and any CLEAR, were not sent');
	const third = await post('/update', { update: insert(4, 'c'), clearDataset: false }, name);
	assert.strictEqual(third.status, 200, '6 + 4 = 10 fits');
	const fourth = await post('/update', { update: insert(1, 'd'), clearDataset: false }, name);
	assert.strictEqual(fourth.status, 413, '11');
	const fifth = await post('/update', { update: insert(9, 'e'), clearDataset: true }, name);
	assert.strictEqual(fifth.status, 200, 'cleared first: 9 alone');
	const sixth = await post('/update', { update: insert(1, 'f'), clearDataset: false }, name);
	assert.strictEqual(sixth.status, 200, '9 + 1');
});

test('server: a refused update with "clear first" leaves the previous content (the CLEAR is not run)', async (t) => {
	const { fuseki, post } = await setup(t, SMALL);
	const first = await post('/update', { update: insert(3), clearDataset: true });
	const name = cookieOf(first);
	const before = fuseki.updates.length;
	const r = await post('/update', { update: insert(50, 'z'), clearDataset: true }, name);
	assert.strictEqual(r.status, 413);
	assert.strictEqual(fuseki.updates.length, before);
	const again = await post('/update', { update: insert(7, 'y'), clearDataset: false }, name);
	assert.strictEqual(again.status, 200, 'the 3 triples are still counted: 3 + 7');
	const over = await post('/update', { update: insert(1, 'x'), clearDataset: false }, name);
	assert.strictEqual(over.status, 413);
});

test('server: a new dataset after DELETE /dataset starts from zero', async (t) => {
	const { post, base } = await setup(t, SMALL);
	const first = await post('/update', { update: insert(10), clearDataset: true });
	const name = cookieOf(first);
	assert.strictEqual((await post('/update', { update: insert(1, 'n'), clearDataset: false }, name)).status, 413);
	await fetch(base + '/dataset', { method: 'DELETE', headers: { Cookie: `privateDataset=${name}` } });
	const r = await post('/update', { update: insert(10, 'm'), clearDataset: false }, name);
	assert.strictEqual(r.status, 200);
});

test('server: an update that cannot be counted from its text is refused with 400, a refused one never reaches the engine', async (t) => {
	const { fuseki, post } = await setup(t, SMALL);
	for (const update of ['INSERT { ?s ?p ?o } WHERE { ?s ?p ?o }', 'LOAD <http://example.org/big.ttl>', 'INSERT DATA { <urn:a> <urn:p> <urn:b> } ; COPY DEFAULT TO <urn:g>']) {
		const r = await post('/update', { update, clearDataset: true });
		assert.strictEqual(r.status, 400, update);
		const body = await r.json();
		assert.strictEqual(body.error, 'Update not allowed on a session dataset');
		assert.match(body.message, /only INSERT DATA, DELETE DATA, CLEAR and DROP/);
	}
	assert.deepStrictEqual(fuseki.calls, []);
});

test('server: default budget 2950 with a reserve of 150 for the 3 free places: the first session may hold 2500, the others get what is left', async (t) => {
	const { post } = await setup(t);
	const over = await post('/update', { update: insert(2501), clearDataset: true });
	assert.strictEqual(over.status, 413, '2950 - 3 x 150 = 2500');
	const refused = await over.json();
	assert.deepStrictEqual([refused.budget, refused.available], [2950, 2500]);
	assert.match(refused.message, /budget of 2,950 triples and 2,500 are available/);
	const first = await post('/update', { update: insert(2500, 'a'), clearDataset: true });
	assert.strictEqual(first.status, 200);
	// the second session: 2950 - 2500 - 2 free places x 150 = 150
	const tooMany = await post('/update', { update: insert(151, 'b'), clearDataset: true });
	assert.strictEqual(tooMany.status, 413);
	assert.strictEqual((await tooMany.json()).available, 150);
	assert.strictEqual(cookieOf(tooMany), null, 'refused before a dataset is created: no cookie');
	assert.strictEqual((await post('/update', { update: insert(150, 'b'), clearDataset: true })).status, 200);
	assert.strictEqual((await post('/update', { update: insert(150, 'c'), clearDataset: true })).status, 200, 'third session: 150 left, 1 free place kept');
	assert.strictEqual((await post('/update', { update: insert(103, 'd'), clearDataset: true })).status, 200, 'the fourth one still runs the biggest example');
});

test('server: the space of a deleted session, of a session emptied first and of a CLEAR ALL goes back to the budget', async (t) => {
	const { post, base } = await setup(t, SMALL);
	const a = cookieOf(await post('/update', { update: insert(8, 'a'), clearDataset: true }));
	const noRoom = await post('/update', { update: insert(3, 'b'), clearDataset: true });
	assert.strictEqual(noRoom.status, 413);
	const body = await noRoom.json();
	assert.strictEqual(body.available, 2, 'the other session holds 8 of 10');
	assert.match(body.message, /2 are available to you now/);
	// emptied first by the same session: its own triples are replaced, not added
	assert.strictEqual((await post('/update', { update: insert(2, 'a2'), clearDataset: true }, a)).status, 200);
	const b = cookieOf(await post('/update', { update: insert(7, 'b'), clearDataset: true }));
	assert.ok(b && b !== a);
	assert.strictEqual((await post('/update', { update: insert(1, 'a3'), clearDataset: false }, a)).status, 200, '2 + 1 with 7 in the other');
	assert.strictEqual((await post('/update', { update: insert(1, 'a4'), clearDataset: false }, a)).status, 413, 'now 3 + 7 = 10: full');
	// CLEAR ALL in the text empties the session: the next load starts from zero
	assert.strictEqual((await post('/update', { update: 'CLEAR ALL; ' + insert(1, 'a5'), clearDataset: false }, a)).status, 200);
	assert.strictEqual((await post('/update', { update: insert(1, 'a6'), clearDataset: false }, a)).status, 200, '1 + 1');
	// deleted: gives everything back
	await fetch(base + '/dataset', { method: 'DELETE', headers: { Cookie: `privateDataset=${b}` } });
	assert.strictEqual((await post('/update', { update: insert(8, 'a7'), clearDataset: false }, a)).status, 200, '2 + 8 = 10 after b is gone');
});

test('server: the 1.0 and the shared /dec have no limit', async (t) => {
	const { fuseki, post } = await setup(t, SMALL);
	const r = await post('/update', { update: insert(300), clearDataset: true, engine: '1.0' });
	assert.strictEqual(r.status, 200);
	assert.strictEqual(r.headers.get('X-Dataset-Status'), null);
	assert.ok(fuseki.calls.every((c) => c.startsWith('POST /dec/')), 'only /dec');
	const forms = await post('/update', { update: 'INSERT { ?s ?p ?o } WHERE { ?s ?p ?o }', clearDataset: false, engine: '1.0' });
	assert.strictEqual(forms.status, 200, 'any form is allowed on the 1.0');
});

test('server: SESSION_TRIPLE_BUDGET=0 means no limit; a value that is not a number is the default 2950', async (t) => {
	const free = await setup(t, { SESSION_TRIPLE_BUDGET: '0' });
	assert.strictEqual((await free.post('/update', { update: insert(6000), clearDataset: true })).status, 200);
	const bad = await setup(t, { SESSION_TRIPLE_BUDGET: 'many' });
	assert.strictEqual((await bad.post('/update', { update: insert(2501), clearDataset: true })).status, 413);
});

test('server: the reserve of a free place is a setting (SESSION_TRIPLE_RESERVE)', async (t) => {
	const { post } = await setup(t, { SESSION_TRIPLE_BUDGET: '10', SESSION_TRIPLE_RESERVE: '3' });
	// 10 - 3 free places x 3 = 1 for the first session
	assert.strictEqual((await post('/update', { update: insert(2), clearDataset: true })).status, 413);
	assert.strictEqual((await post('/update', { update: insert(1), clearDataset: true })).status, 200);
});

test('server: a body over the size limit gets a JSON 413, not the page of Express', async (t) => {
	const { post } = await setup(t);
	const r = await post('/update', { update: 'INSERT DATA { <urn:a> <urn:p> "' + 'x'.repeat(3 * 1024 * 1024) + '" }', clearDataset: true });
	assert.strictEqual(r.status, 413);
	assert.match(r.headers.get('content-type'), /json/);
	assert.strictEqual((await r.json()).error, 'Request too large');
});
