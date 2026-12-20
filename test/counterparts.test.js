/**
 * SPDX-License-Identifier: MIT
 * counterparts.test.js - The reading of the counterparts of the reasoner 2.0 by the server (counterparts.js), on a real
 * answer saved in test/fixtures/harald.counterparts.json (the two queries of counterparts.js, example "dec2-harald-gazette").
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { reduceCounterparts, readCounterparts, LABELS_QUERY, CIRCLES_QUERY } = require('../counterparts.js');

const fx = (name) => path.join(__dirname, 'fixtures', name);

test('server: the answers of the two queries are reduced; a failure gives null and never throws', async () => {
	const cp = require(fx('harald.counterparts.json'));
	const red = reduceCounterparts({ results: { bindings: cp.labels } }, { results: { bindings: cp.circles } });
	assert.strictEqual(red.names.length, 4);
	assert.deepStrictEqual(red.circles.map(c => `${c.w}>${c.x}`).sort(), ['http://example.org/gazetteStory>http://example.org/haraldView', 'http://example.org/haraldView>http://example.org/gazetteStory']);
	assert.strictEqual(reduceCounterparts({ error: 'x' }, { results: { bindings: [] } }), null);
	assert.strictEqual(await readCounterparts(async () => { throw new Error('down'); }), null);
	assert.strictEqual(await readCounterparts(async () => ({ error: 'Connection refused' })), null);
	const seen = [];
	const ok = await readCounterparts(async (q) => { seen.push(q); return { results: { bindings: [] } }; });
	assert.deepStrictEqual(ok, { names: [], circles: [] });
	assert.deepStrictEqual(seen.sort(), [CIRCLES_QUERY, LABELS_QUERY].sort());
});
