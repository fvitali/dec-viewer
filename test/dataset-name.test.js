/**
 * SPDX-License-Identifier: MIT
 * dataset-name.test.js - names of the session datasets: drawn with crypto.randomInt, three distinct words,
 * never a name in use, never "undefined" (the old generator indexed 0-99 on a list of 99 words).
 */
const test = require('node:test');
const assert = require('node:assert');
const createDatasetName = require('../datasetName.js');
const { isSessionName, WORDS } = createDatasetName;

test('the list has 99 words and no duplicates', () => {
	assert.strictEqual(WORDS.length, 99);
	assert.strictEqual(new Set(WORDS).size, 99);
});

test('100000 draws: valid shape, three distinct words of the list, never "undefined"', () => {
	for (let i = 0; i < 100000; i++) {
		const name = createDatasetName();
		assert.ok(isSessionName(name), name);
		const parts = name.split('-');
		assert.strictEqual(new Set(parts).size, 3, name);
		assert.ok(!name.includes('undefined'), name);
	}
});

test('the highest index of the list is reachable and never produces undefined', () => {
	// randomInt answers n-1 (the last word) then 0, 1: no read past the end of the list
	const answers = [98, 0, 1];
	const name = createDatasetName([], (n) => { assert.strictEqual(n, 99); return answers.shift(); });
	assert.strictEqual(name, `${WORDS[98]}-${WORDS[0]}-${WORDS[1]}`);
});

test('a name in the excluded set is never returned', () => {
	const taken = new Set();
	// draws 0,1,2 would give the same name again and again: the exclusion forces a new draw
	let n = 0;
	const first = createDatasetName([], () => (n++ % 3));
	taken.add(first);
	n = 0;
	const seq = [0, 1, 2, 3, 4, 5];
	const second = createDatasetName(taken, () => seq.shift());
	assert.notStrictEqual(second, first);
	assert.strictEqual(second, `${WORDS[3]}-${WORDS[4]}-${WORDS[5]}`);
	// random draws against a big excluded set
	for (let i = 0; i < 20000; i++) taken.add(createDatasetName());
	for (let i = 0; i < 20000; i++) assert.ok(!taken.has(createDatasetName(taken)));
});

test('the old generator (sums of characters modulo 100) is the regression case: the same instant no longer gives the same name', () => {
	const names = new Set();
	for (let i = 0; i < 2000; i++) names.add(createDatasetName());
	// 2000 draws in the same millisecond: the old one gave one name, the new one nearly 2000 (941,094 combinations)
	assert.ok(names.size > 1950, `only ${names.size} different names in 2000 draws`);
});

test('isSessionName: the cookie values that must never reach an address', () => {
	for (const bad of [undefined, null, '', 'dec', '../$/datasets/dec', 'apple-animal', 'apple-animal-basket-bottle', 'Apple-animal-basket',
		'apple-animal-undefined', 'apple-animal-basket/x', 'apple-animal-basket?x', 'apple-animal-$', 'apple-anímal-basket', 42, {}, 'x'.repeat(500)]) {
		assert.strictEqual(isSessionName(bad), false, String(bad));
	}
	assert.strictEqual(isSessionName('apple-animal-basket'), true);
	assert.strictEqual(isSessionName('apple-apple-apple'), true); // old names could repeat a word; still valid cookies
});
