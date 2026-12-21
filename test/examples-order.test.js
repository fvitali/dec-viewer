/**
 * SPDX-License-Identifier: MIT
 * examples-order.test.js - The order of the four families of examples, in public/examples.html and in the
 * static tree of the Atlas page (public/index.html): the first family is open, the others are closed.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'public');
const examples = fs.readFileSync(path.join(pub, 'examples.html'), 'utf8');
const atlas = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const noComments = (html) => html.replace(/<!--[\s\S]*?-->/g, '');

test('the four families come in this order', () => {
	const top = [...noComments(examples).matchAll(/^ {4}<fv-collapse id="([^"]*)" heading="([^"]*)"/gm)].map(m => [m[1], m[2]]);
	assert.deepStrictEqual(top, [
		['reasoning', 'Permeation and reasoning'], ['disagreements', 'Disagreements'],
		['dec2', 'Nesting, counterparts, circularity and direct assessments'], ['engines', 'The same data, five reasoners']]);
});

test('the static tree of the Atlas follows the same order, the first family open and the others closed', () => {
	const top = [...atlas.matchAll(/^\t\t\t<details class="node"( open)?><summary class="node-head">.*?<span class="node-title">([^<]*)<\/span><span class="count">(\d+)<\/span>/gm)].map(m => [m[2], !!m[1], +m[3]]);
	assert.deepStrictEqual(top, [
		['Permeation and reasoning', true, 14], ['Disagreements', false, 6],
		['Nesting, counterparts, circularity and direct assessments', false, 8], ['The same data, five reasoners', false, 5]]);
	assert.ok(/const first = \$\(":scope > details\.node", host\);\s*if \(first\) first\.open = true;/.test(fs.readFileSync(path.join(pub, 'atlas.js'), 'utf8')), 'the tree built from examples.html opens only its first family');
});

test('the introduction of the first family says that reality is not a type of world', () => {
	assert.ok(examples.includes('The types of world are verbatim, doxastic, epistemic and conjectural; reality is not a type, but what is true regardless of any world.'));
});

test('the title says "DEC Viewer 2.0", with no beta and no old version number', () => {
	assert.ok(/<title>DEC Viewer 2\.0<\/title>/.test(atlas) && !/beta|version 0\.9/i.test(atlas.replace(/<script[\s\S]*?<\/script>/g, '')));
});
