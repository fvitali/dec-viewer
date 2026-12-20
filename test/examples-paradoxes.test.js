/**
 * SPDX-License-Identifier: MIT
 * examples-paradoxes.test.js - Tests of the sections "The Modigliani heads" and "Paradoxes" of the 2.0 examples.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const examples = fs.readFileSync(path.join(__dirname, '..', 'public', 'examples.html'), 'utf8');
const IDS = ['dec2-m1', 'dec2-p1', 'dec2-p2', 'dec2-z1', 'dec2-v1'];
const words = (html) => html.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
const block = (id) => {
	const start = examples.indexOf(`<fv-collapse id="${id}"`);
	return examples.slice(start, examples.indexOf('</fv-collapse>', start));
};

test('intro up to 45 words, result up to 40 words, one data block', () => {
	for (const id of IDS) {
		const b = block(id);
		const intro = /<(?:div|p) class="comment[^"]*">([\s\S]*?)<\/(?:div|p)>\s*(?:<fv-sparql>|<\/div>)/.exec(b)[1].replace(/<figure[\s\S]*?<\/figure>/, '');
		const expect = /<div class="expect">([\s\S]*?)<\/div>/.exec(b)[1];
		assert.ok(words(intro) > 0 && words(intro) <= 45, `${id} intro: ${words(intro)}`);
		// Z11 describes four worlds in its result: 45 words by decision of 19/12; the others stay within 40
		const maxResult = id === 'dec2-z1' ? 45 : 40;
		assert.ok(words(expect) > 0 && words(expect) <= maxResult, `${id} result: ${words(expect)}`);
		assert.strictEqual((b.match(/<fv-sparql>/g) || []).length, 1, id);
	}
});

test('the Modigliani example uses a real picture by address, with alt text and caption, and no person named', () => {
	const b = block('dec2-m1');
	const url = 'https://www.tuscanypeople.com/wp-content/uploads/2014/05/teste-modigliani.jpg';
	const img = /<img\b[^>]*>/.exec(b)[0];
	assert.ok(img.includes(`src="${url}"`) && img.includes('referrerpolicy="no-referrer"') && img.includes('loading="lazy"'));
	assert.ok(img.includes('alt="Three young men with tools around a round stone."'));
	assert.ok(b.includes('<figcaption>The pranksters with a stone and their tools, Livorno, 1984.</figcaption>'));
	assert.ok(b.includes('<figure class="decoration">') && !/portrait|data:image/.test(b));
	assert.ok(!/<img\b/.test(block('dec2-p1')) && !/<img\b/.test(block('dec2-p2')));
});

test('in the new examples the only external addresses are the three pictures', () => {
	const area = examples.slice(examples.indexOf('<fv-collapse id="dec2"'), examples.indexOf('<fv-collapse id="dec2-s-guernica"'));
	const urls = [...area.matchAll(/(?:src|href)="(https?:[^"]*)"/g)].map(m => m[1]).sort();
	assert.deepStrictEqual(urls, [
		'https://gallery.artsupp.com/partners_artworks_pictures/full/16954.jpg',
		'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/44/Vite.jpg/1280px-Vite.jpg',
		'https://www.tuscanypeople.com/wp-content/uploads/2014/05/teste-modigliani.jpg',
	]);
});

test('the barber involves Alice, so that the circle is detected from reality', () => {
	const b = block('dec2-p2');
	assert.ok(b.includes('ex:believes a dec:doxasticPredicate .') && b.includes('ex:Alice ex:believes ex:heShavesHimself .'));
	assert.ok(block('dec2-m1').includes('rdf:subject dec:closedFor ex:carvedBy .'));
});

test('the Modigliani result says that the conjectures built on the attribution are delusional, and not that they stay conjectural', () => {
	const expect = /<div class="expect">([\s\S]*?)<\/div>/.exec(block('dec2-m1'))[1];
	assert.ok(expect.includes('the conjectures built on it') && expect.includes('become delusional'));
	assert.ok(!/stay conjectural|noble/.test(expect));
});
