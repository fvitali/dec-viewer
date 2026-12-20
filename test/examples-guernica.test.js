/**
 * SPDX-License-Identifier: MIT
 * examples-guernica.test.js - The three short "Guernica" examples of public/examples.html: format (short intro,
 * short result text), pictures used by address, and the form of their data.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const examples = fs.readFileSync(path.join(__dirname, '..', 'public', 'examples.html'), 'utf8');
const IDS = ['dec2-g1', 'dec2-g2', 'dec2-g3'];

/** The text of the example with the given id: from its opening tag to the next example or section. */
const block = (id) => {
	const start = examples.indexOf(`<fv-collapse id="${id}"`);
	assert.ok(start >= 0, id);
	const next = examples.slice(start + 1).search(/<fv-collapse id="dec2-/);
	return examples.slice(start, next < 0 ? undefined : start + 1 + next);
};
const words = (html) => html.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
const part = (b, re) => re.exec(b)[1];

test('every Guernica example: intro up to 45 words, result text up to 40 words, one data block', () => {
	for (const id of IDS) {
		const b = block(id);
		const intro = part(b, /<(?:div|p) class="comment[^"]*">([\s\S]*?)<\/(?:div|p)>\s*(?:<fv-sparql>|<\/div>)/).replace(/<figure[\s\S]*?<\/figure>/, '');
		const expect = part(b, /<div class="expect">([\s\S]*?)<\/div>/);
		assert.ok(words(intro) > 0 && words(intro) <= 45, `${id} intro: ${words(intro)}`);
		assert.ok(words(expect) > 0 && words(expect) <= 40, `${id} result: ${words(expect)}`);
		assert.strictEqual((b.match(/<fv-sparql>/g) || []).length, 1, id);
	}
});

test('G1 and G2 have a picture used by address (no download, no placeholder), with alt text and caption; G3 has none', () => {
	assert.ok(!/<img\b/.test(block('dec2-g3')));
	const want = {
		'dec2-g1': ['https://gallery.artsupp.com/partners_artworks_pictures/full/16954.jpg', 'Pablo Picasso painting Guernica, 1937.'],
		'dec2-g2': ['https://thumb.wikimedia.org/wikipedia/commons/thumb/4/44/Vite.jpg/1280px-Vite.jpg', 'Giorgio Vasari, Le Vite.'],
	};
	for (const [id, [url, caption]] of Object.entries(want)) {
		const b = block(id);
		const img = /<img\b[^>]*>/.exec(b)[0];
		assert.ok(img.includes(`src="${url}"`), id);
		assert.ok(img.includes('referrerpolicy="no-referrer"') && img.includes('loading="lazy"'), id);
		assert.ok(/\balt="[^"]+"/.test(img), id);
		assert.ok(!/data:image/.test(b), `${id}: no placeholder`);
		assert.ok(b.includes(`<figcaption>${caption}</figcaption>`), id);
	}
});

test('the data of each example use the quoted triple (G1, G2) or named graphs (G3)', () => {
	assert.ok(block('dec2-g1').includes('&lt;&lt; ex:Guernica ex:paintedBy ex:Picasso >>'));
	assert.ok(block('dec2-g2').includes('&lt;&lt; ex:Maar ex:shows &lt;&lt; ex:Picasso ex:paints ex:Guernica >> >>'));
	const g3 = block('dec2-g3');
	assert.ok(g3.includes('GRAPH ex:bruceView') && !g3.includes('&lt;&lt;'));
	assert.ok(g3.includes('sh:targetSubjectsOf ex:explains'));
});
