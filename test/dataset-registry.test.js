/**
 * SPDX-License-Identifier: MIT
 * dataset-registry.test.js - datasetRegistry.js against a pretend Fuseki: creation, 409, ceiling and early
 * removal, cleanup with a fake clock, retired names, "dec" never touched. No real Fuseki is involved.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createRegistry, CapacityError, EngineDownError, requestsOf, namesOf } = require('../datasetRegistry.js');
const { WORDS, isSessionName } = require('../datasetName.js');
const { startFakeFuseki } = require('./helpers/fake-fuseki.js');

const MIN = 60 * 1000;
const sessionName = (i) => `${WORDS[i]}-${WORDS[i + 1]}-${WORDS[i + 2]}`;

/** A registry on a pretend Fuseki with a clock that the test moves. */
async function setup(t, options = {}, initial = []) {
	const fuseki = await startFakeFuseki({ initial });
	t.after(() => fuseki.close());
	const clock = { t: 1_000_000 };
	const registry = createRegistry({ engine: { name: '2.0', url: fuseki.url }, now: () => clock.t, log: () => {}, ...options });
	return { fuseki, clock, registry };
}

test('first use creates a dataset with a valid name and the description of the model', async (t) => {
	const { fuseki, registry } = await setup(t);
	const r = await registry.ensureDataset(undefined);
	assert.strictEqual(r.status, 'created');
	assert.ok(isSessionName(r.name));
	assert.ok(fuseki.datasets.has(r.name));
	assert.strictEqual(fuseki.bodies.length, 1);
	assert.ok(fuseki.bodies[0].includes(`fuseki:name "${r.name}"`));
	assert.ok(!fuseki.bodies[0].includes('@NAME@'));
	assert.ok(fuseki.bodies[0].includes('org.w3id.conjectures.DecDatasetAssembler'));
});

test('the second use of a known dataset is "ready" and asks the engine only after 60 seconds', async (t) => {
	const { fuseki, clock, registry } = await setup(t);
	const { name } = await registry.ensureDataset(undefined);
	fuseki.calls.length = 0;
	clock.t += 3 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'ready' });
	assert.deepStrictEqual(fuseki.calls, []);
	clock.t += 30 * 1000; // the start time of the engine is asked at most every 5 seconds
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'ready' });
	assert.deepStrictEqual(fuseki.calls, ['GET /$/server']);
	fuseki.calls.length = 0;
	clock.t += 31 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'ready' });
	// the start time is read once when the trust is checked and once more by the verification itself (cheap administration calls)
	assert.deepStrictEqual(fuseki.calls, ['GET /$/server', 'GET /$/server', `GET /$/datasets/${name}`]);
});

test('restart of the engine within the 60 seconds of trust: noticed anyway (the start time is asked every 5 seconds)', async (t) => {
	const { fuseki, clock, registry } = await setup(t);
	const { name } = await registry.ensureDataset(undefined);
	fuseki.restart();
	clock.t += 6 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'recreated' });
	clock.t += 6 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'ready' });
});

test('restart of the engine: a known dataset comes back "recreated" once, then "ready"; "dec" is never touched', async (t) => {
	const { fuseki, clock, registry } = await setup(t);
	const { name } = await registry.ensureDataset(undefined);
	fuseki.restart(); // the dataset is still there (reopened by Fuseki) but empty
	clock.t += 61 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'recreated' });
	assert.ok(fuseki.datasets.has(name), 'the reopened dataset is kept: its owner is back');
	clock.t += 61 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'ready' });
	assert.ok(fuseki.datasets.has('dec'));
	assert.ok(!fuseki.calls.includes('DELETE /$/datasets/dec'));
});

test('restart of the engine: the empty reopened datasets that nobody uses are removed, the ones in use and "dec" stay', async (t) => {
	const unused = sessionName(0), other = sessionName(5), mine = sessionName(10);
	const { fuseki, clock, registry } = await setup(t, {}, [unused, other, mine]);
	await registry.ensureDataset(mine);
	fuseki.restart();
	fuseki.datasets.get(other).sparql += 2; // somebody (the other viewer) used it since the restart
	clock.t += 61 * 1000;
	assert.strictEqual((await registry.ensureDataset(mine)).status, 'recreated');
	assert.ok(!fuseki.datasets.has(unused), 'reopened and unused: removed');
	assert.ok(fuseki.datasets.has(other), 'used since the restart: stays');
	assert.ok(fuseki.datasets.has(mine));
	assert.ok(fuseki.datasets.has('dec'));
	assert.ok(!fuseki.calls.includes('DELETE /$/datasets/dec'));
});

test('restart of the engine noticed by another call (new browser, cleanup): the lost dataset is still "recreated" at its next use', async (t) => {
	const { fuseki, clock, registry } = await setup(t);
	const { name } = await registry.ensureDataset(undefined);
	fuseki.restart();
	await registry.cleanupOnce(); // the cleanup sees the new start time first (and removes the empty dataset: nobody used it)
	clock.t += 61 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'recreated' });
	assert.ok(fuseki.datasets.has(name), 'created again with the same name');
	assert.ok(fuseki.datasets.has('dec'));
});

test('restart of the engine: a lost dataset whose cookie has expired is "ready" like any other', async (t) => {
	const { fuseki, clock, registry } = await setup(t);
	const { name } = await registry.ensureDataset(undefined);
	fuseki.restart();
	fuseki.datasets.get(name).sparql += 1; // used by someone else since the restart: it is not removed
	await registry.ensureDataset(undefined); // another browser: the registry notices the restart
	clock.t += 61 * MIN; // the cookie lived 60 minutes: the user did not come back in time
	assert.strictEqual((await registry.ensureDataset(name)).status, 'ready');
	assert.ok(fuseki.datasets.has('dec'));
});

test('the first sight of the engine only records its start time: nothing is lost, nothing is removed', async (t) => {
	const orphan = sessionName(20);
	const { fuseki, registry } = await setup(t, {}, [orphan]);
	assert.deepStrictEqual(await registry.ensureDataset(orphan), { name: orphan, status: 'ready' });
	assert.ok(fuseki.datasets.has(orphan));
});

test('GET /$/server that fails: the operation goes on and nothing is lost or removed', async (t) => {
	const { fuseki, clock, registry } = await setup(t);
	const { name } = await registry.ensureDataset(undefined);
	fuseki.serverReadable = false;
	fuseki.restart();
	clock.t += 61 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'ready' });
	fuseki.serverReadable = true; // readable again: the restart is noticed now
	clock.t += 61 * 1000;
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'recreated' });
});

test('a name from the cookie that the engine does not have is created again with the same name: "recreated"', async (t) => {
	const { fuseki, registry } = await setup(t);
	const name = sessionName(10);
	assert.deepStrictEqual(await registry.ensureDataset(name), { name, status: 'recreated' });
	assert.ok(fuseki.datasets.has(name));
});

test('409 on a drawn name: another name is drawn; 409 on the name of the cookie means "it exists"', async (t) => {
	const { fuseki, registry } = await setup(t);
	fuseki.conflicts = 2;
	const r = await registry.ensureDataset(undefined);
	assert.strictEqual(r.status, 'created');
	assert.strictEqual(fuseki.bodies.length, 3); // two refused, one accepted
	const names = fuseki.bodies.map((b) => /fuseki:name "([^"]+)"/.exec(b)[1]);
	assert.strictEqual(new Set(names).size, 3, 'a refused name is not tried again');
	assert.strictEqual(names[2], r.name);

	// the same name created by another request between the check and the creation
	const other = sessionName(40);
	fuseki.conflicts = 1;
	assert.deepStrictEqual(await registry.ensureDataset(other), { name: other, status: 'ready' });
});

test('more than 10 refusals in a row: an error, not an endless loop', async (t) => {
	const { fuseki, registry } = await setup(t);
	fuseki.conflicts = 50;
	await assert.rejects(registry.ensureDataset(undefined), (e) => e.code === 'ADMIN');
	assert.strictEqual(fuseki.bodies.length, 10);
});

test('parallel uses of the same missing name create one dataset', async (t) => {
	const { fuseki, registry } = await setup(t);
	const name = sessionName(20);
	const results = await Promise.all(Array.from({ length: 6 }, () => registry.ensureDataset(name)));
	assert.strictEqual(fuseki.bodies.length, 1);
	for (const r of results) assert.strictEqual(r.name, name);
});

test('parallel creations without a cookie get different names, within the ceiling', async (t) => {
	const { fuseki, registry } = await setup(t, { maxDatasets: 5 });
	const results = await Promise.allSettled(Array.from({ length: 8 }, () => registry.ensureDataset(undefined)));
	const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value.name);
	assert.strictEqual(ok.length, 5);
	assert.strictEqual(new Set(ok).size, 5);
	assert.strictEqual(results.filter((r) => r.status === 'rejected' && r.reason instanceof CapacityError).length, 3);
	assert.strictEqual(fuseki.datasets.size, 6); // 5 + dec: "dec" does not count against the ceiling
});

test('ceiling: with nobody idle long enough the answer is CapacityError; later the longest idle dataset is removed', async (t) => {
	const initial = [sessionName(0), sessionName(3)];
	const { fuseki, clock, registry } = await setup(t, { maxDatasets: 2 }, initial);
	await assert.rejects(registry.ensureDataset(undefined), CapacityError);
	assert.strictEqual(fuseki.datasets.size, 3);

	clock.t += 9 * MIN; // still less than 10 minutes since the first reading
	await assert.rejects(registry.ensureDataset(undefined), CapacityError);

	// one of the two is used meanwhile (its counters change): the other is the one removed
	fuseki.datasets.get(initial[0]).sparql += 3;
	clock.t += 2 * MIN; // 11 minutes since the first reading: initial[0] shows new requests now, initial[1] has been still since minute 0
	const r = await registry.ensureDataset(undefined);
	assert.strictEqual(r.status, 'created');
	assert.ok(fuseki.datasets.has(initial[0]), 'the dataset in use stays');
	assert.ok(!fuseki.datasets.has(initial[1]), 'the idle one is gone');
	assert.ok(fuseki.datasets.has('dec'));
});

test('a dataset removed early is not drawn again for an hour', async (t) => {
	const draws = [0, 1, 2, 0, 1, 2, 3, 4, 5];
	const { fuseki, clock, registry } = await setup(t, { randomInt: () => draws.shift() });
	const first = await registry.ensureDataset(undefined);
	assert.strictEqual(first.name, sessionName(0));
	await registry.deleteDataset(first.name);
	assert.ok(!fuseki.datasets.has(first.name));
	clock.t += 30 * MIN;
	const second = await registry.ensureDataset(undefined);
	assert.strictEqual(second.name, sessionName(3), 'the removed name is skipped');
});

test('a removed name can be drawn again after an hour', async (t) => {
	const draws = [0, 1, 2, 0, 1, 2];
	const { clock, registry } = await setup(t, { randomInt: () => draws.shift() });
	const first = await registry.ensureDataset(undefined);
	await registry.deleteDataset(first.name);
	clock.t += 61 * MIN;
	assert.strictEqual((await registry.ensureDataset(undefined)).name, first.name);
});

test('cleanup: a dataset idle for 60 minutes is removed, one in use is not, "dec" is never touched', async (t) => {
	const idle = sessionName(0), busy = sessionName(5);
	const { fuseki, clock, registry } = await setup(t, {}, [idle, busy]);
	assert.deepStrictEqual(await registry.cleanupOnce(), []); // first sight: the wait starts now
	for (let i = 0; i < 5; i++) {
		clock.t += 10 * MIN;
		fuseki.datasets.get(busy).update += 1; // a request every 10 minutes
		assert.deepStrictEqual(await registry.cleanupOnce(), []);
	}
	clock.t += 10 * MIN; // 60 minutes since the first sight; the idle one never changed
	fuseki.datasets.get(busy).sparql += 1;
	assert.deepStrictEqual(await registry.cleanupOnce(), [idle]);
	assert.ok(!fuseki.datasets.has(idle));
	assert.ok(fuseki.datasets.has(busy));
	assert.ok(fuseki.datasets.has('dec'));
	assert.ok(!fuseki.calls.includes('DELETE /$/datasets/dec'));
});

test('cleanup: a dataset left by a restart of the viewer (orphan) is removed 60 minutes after the first sight, not before', async (t) => {
	const orphan = sessionName(30);
	const { fuseki, clock, registry } = await setup(t, {}, [orphan]);
	await registry.cleanupOnce();
	clock.t += 59 * MIN;
	assert.deepStrictEqual(await registry.cleanupOnce(), []);
	clock.t += 1 * MIN;
	assert.deepStrictEqual(await registry.cleanupOnce(), [orphan]);
	assert.ok(!fuseki.datasets.has(orphan));
});

test('cleanup: a use seen by the viewer itself counts even if the counters of the engine do not move', async (t) => {
	const name = sessionName(50);
	const { fuseki, clock, registry } = await setup(t, {}, [name]);
	await registry.cleanupOnce();
	clock.t += 50 * MIN;
	await registry.ensureDataset(name); // used 10 minutes before the deadline
	clock.t += 10 * MIN;
	assert.deepStrictEqual(await registry.cleanupOnce(), []);
	assert.ok(fuseki.datasets.has(name));
});

test('cleanup: names that are not session names are never looked at, whatever they are', async (t) => {
	const { fuseki, clock, registry } = await setup(t, {}, ['demo', 'apple-animal', 'My-Data-Set']);
	await registry.cleanupOnce();
	clock.t += 5 * 60 * MIN;
	assert.deepStrictEqual(await registry.cleanupOnce(), []);
	assert.deepStrictEqual([...fuseki.datasets.keys()].sort(), ['My-Data-Set', 'apple-animal', 'dec', 'demo']);
});

test('deleteDataset: 404 is "nothing to delete" (false), not an error; "dec" and malformed names are refused', async (t) => {
	const { fuseki, registry } = await setup(t, {}, [sessionName(0)]);
	assert.strictEqual(await registry.deleteDataset(sessionName(0)), true);
	assert.strictEqual(await registry.deleteDataset(sessionName(0)), false);
	await assert.rejects(registry.deleteDataset('dec'));
	await assert.rejects(registry.deleteDataset('../$/datasets/dec'));
	assert.ok(fuseki.datasets.has('dec'));
});

test('an engine that does not answer: EngineDownError', async () => {
	const registry = createRegistry({ engine: { name: '2.0', url: 'http://127.0.0.1:9' }, log: () => {} });
	await assert.rejects(registry.ensureDataset(undefined), EngineDownError);
	assert.deepStrictEqual(await registry.cleanupOnce(), []); // the cleanup survives a missing engine
});

test('parsers of the answers of Fuseki', () => {
	assert.deepStrictEqual(namesOf({ datasets: [{ 'ds.name': '/dec' }, { 'ds.name': '/a-b-c' }] }), ['dec', 'a-b-c']);
	assert.deepStrictEqual(namesOf({}), []);
	assert.strictEqual(requestsOf({ datasets: { '/x': { Requests: 9, endpoints: { sparql: { Requests: 2 }, update: { Requests: 3 } } } } }, 'x'), 5);
	assert.strictEqual(requestsOf({ datasets: { '/x': { Requests: 9 } } }, 'x'), 9);
	// the answer of the real Fuseki 5.1.0: the four endpoints, the counters of the dataset are their sum
	const real = { datasets: { '/castle-window-ribbon': { Requests: 3, RequestsGood: 3, RequestsBad: 0, endpoints: {
		get: { RequestsBad: 0, Requests: 0, RequestsGood: 0, operation: 'gsp-r', description: 'Graph Store Protocol (Read)' },
		data: { RequestsBad: 0, Requests: 0, RequestsGood: 0, operation: 'gsp-rw', description: 'Graph Store Protocol' },
		sparql: { RequestsBad: 0, Requests: 2, RequestsGood: 2, operation: 'query', description: 'SPARQL Query' },
		update: { RequestsBad: 0, Requests: 1, RequestsGood: 1, operation: 'update', description: 'SPARQL Update' } } } } };
	assert.strictEqual(requestsOf(real, 'castle-window-ribbon'), 3);
	assert.strictEqual(requestsOf({ datasets: {} }, 'x'), null);
	assert.strictEqual(requestsOf(null, 'x'), null);
});
