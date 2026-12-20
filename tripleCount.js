/**
 * SPDX-License-Identifier: MIT
 * tripleCount.js - counts the explicit triples that a SPARQL update would add, before the update is sent to the
 * engine. Used by POST /update to keep a session dataset of the 2.0 within SESSION_TRIPLE_BUDGET.
 *
 * Why the text and not the engine: a count read from the engine after the update includes the inferences of the reasoner and
 * the base ontology of the dataset (644 triples in an empty one), and the memory would already have been spent. The text is
 * the only place where the explicit triples are what the user wrote.
 *
 * Counted: one triple per object of every statement of `INSERT DATA { ... }`, in Turtle/TriG syntax as the SPARQL grammar
 * accepts it (`;` and `,` lists, `GRAPH <g> { ... }` blocks, `[ ... ]` blank node property lists, `( ... )` collections at two
 * triples per item, literals with language or datatype). A quoted triple `<< s p o >>` is one term and adds nothing by itself.
 * `DELETE DATA`, `CLEAR` and `DROP` add nothing.
 *
 * `bounded` is false when the update has a form whose size depends on the content of the dataset or of an outside document:
 * `INSERT`/`DELETE` with a template (WHERE), `LOAD`, `ADD`, `COPY`, `MOVE`, `WITH`, `USING`. Such an update cannot be counted
 * from its text. `clears` is true if the text has CLEAR or DROP (the previous content may be gone).
 */

const WORD = /[^\s<>"'{}\[\]();,#]+/y;
const IRI = /<[^<>"{}|^`\\\s]*>/y;
const UNBOUNDED = new Set(['WHERE', 'LOAD', 'ADD', 'COPY', 'MOVE', 'WITH', 'USING']);

/** Splits the text into tokens: {k: 'term'|'word'|'p', v}. Comments and white space are dropped. */
function tokenize(text) {
	const tokens = [];
	let i = 0;
	const n = text.length;
	const push = (k, v) => tokens.push({ k, v });
	/** end of the string literal that starts at i (quote at i), or n */
	const stringEnd = (start) => {
		const q = text[start];
		const triple = text.startsWith(q + q + q, start);
		let j = start + (triple ? 3 : 1);
		while (j < n) {
			if (text[j] === '\\') { j += 2; continue; }
			if (triple ? text.startsWith(q + q + q, j) : text[j] === q) return j + (triple ? 3 : 1);
			j++;
		}
		return n;
	};
	while (i < n) {
		const c = text[i];
		if (/\s/.test(c)) { i++; continue; }
		if (c === '#') { while (i < n && text[i] !== '\n' && text[i] !== '\r') i++; continue; }
		if (c === '<' && text[i + 1] === '<') { // quoted triple: one term, nesting allowed
			let depth = 0, j = i;
			while (j < n) {
				if (text.startsWith('<<', j)) { depth++; j += 2; continue; }
				if (text.startsWith('>>', j)) { depth--; j += 2; if (depth === 0) break; continue; }
				if (text[j] === '"' || text[j] === "'") { j = stringEnd(j); continue; }
				if (text[j] === '<') { IRI.lastIndex = j; const m = IRI.exec(text); if (m) { j += m[0].length; continue; } }
				j++;
			}
			push('term', text.slice(i, j));
			i = j;
			continue;
		}
		if (c === '<') {
			IRI.lastIndex = i;
			const m = IRI.exec(text);
			if (m) { push('term', m[0]); i += m[0].length; continue; }
			i++; // a stray "<": not a term, ignored
			continue;
		}
		if (c === '"' || c === "'") {
			let j = stringEnd(i);
			if (text[j] === '@') { // language tag
				const m = /@[A-Za-z]+(?:-[A-Za-z0-9]+)*/y; m.lastIndex = j;
				const r = m.exec(text);
				if (r) j += r[0].length;
			} else if (text.startsWith('^^', j)) { // datatype: an IRI or a prefixed name, part of the same term
				let k = j + 2;
				if (text[k] === '<') { IRI.lastIndex = k; const r = IRI.exec(text); if (r) k += r[0].length; }
				else { WORD.lastIndex = k; const r = WORD.exec(text); if (r) k += r[0].replace(/\.+$/, '').length; }
				j = k;
			}
			push('term', text.slice(i, j));
			i = j;
			continue;
		}
		if ('{}[]();,'.includes(c)) { push('p', c); i++; continue; }
		WORD.lastIndex = i;
		const m = WORD.exec(text);
		if (!m) { i++; continue; }
		let word = m[0];
		i += word.length;
		let dots = 0;
		while (word.endsWith('.')) { word = word.slice(0, -1); dots++; }
		if (word) push('word', word);
		for (let d = 0; d < dots; d++) push('p', '.');
		// a word made only of dots ("." alone) gives only the dots
	}
	return tokens;
}

/**
 * @param {string} text the SPARQL update
 * @returns {{added: number, bounded: boolean, clears: boolean}}
 */
function countUpdateTriples(text) {
	const tokens = tokenize(String(text ?? ''));
	let added = 0;
	let bounded = true;
	let clears = false;
	let braces = 0; // depth of { }
	let skip = 0; // tokens to ignore (after PREFIX, BASE, GRAPH)
	let afterDelete = false; // DELETE seen at depth 0: DATA must follow
	let afterInsert = false;
	let deleteDataFrom = -1; // brace depth at which a DELETE DATA block started (its triples are not added)
	let pendingDeleteData = false;
	// levels of the statement being read: 'top' (statement), 'bnode' ([ ... ]) and 'list' (( ... ))
	let levels = [{ kind: 'top', pos: 0 }];
	const top = () => levels[levels.length - 1];
	const inDelete = () => deleteDataFrom >= 0 && braces >= deleteDataFrom;
	const term = () => { // a term (or the opening of a [ ] or ( )) found at the current level
		const l = top();
		if (l.kind === 'list') { if (!inDelete()) added += 2; return; }
		if (l.pos === 0) l.pos = 1;
		else if (l.pos === 1) l.pos = 2;
		else if (!inDelete()) added++;
	};

	for (let t = 0; t < tokens.length; t++) {
		const { k, v } = tokens[t];
		if (skip > 0) { skip--; continue; }
		if (k === 'word' && braces === 0) {
			const u = v.toUpperCase();
			if (u === 'PREFIX') { skip = 2; continue; }
			if (u === 'BASE') { skip = 1; continue; }
			if (u === 'INSERT') { afterInsert = true; continue; }
			if (u === 'DELETE') { afterDelete = true; continue; }
			if (u === 'DATA') {
				if (afterDelete) pendingDeleteData = true;
				else if (!afterInsert) bounded = false;
				afterInsert = false; afterDelete = false;
				continue;
			}
			if (u === 'CLEAR' || u === 'DROP') { clears = true; continue; }
			if (UNBOUNDED.has(u)) { bounded = false; continue; }
			continue; // other keywords of the operations (ALL, DEFAULT, NAMED, SILENT, GRAPH <g>, CREATE, INTO...)
		}
		if (k === 'p' && v === '{') {
			if (braces === 0) {
				if (afterInsert || afterDelete) bounded = false; // a template: INSERT { } / DELETE { } without DATA
				if (pendingDeleteData) { deleteDataFrom = 1; pendingDeleteData = false; }
				afterInsert = false; afterDelete = false;
			}
			braces++;
			levels = [{ kind: 'top', pos: 0 }];
			continue;
		}
		if (k === 'p' && v === '}') {
			braces = Math.max(0, braces - 1);
			if (braces === 0) deleteDataFrom = -1;
			levels = [{ kind: 'top', pos: 0 }];
			continue;
		}
		if (braces === 0) {
			// between operations: the ";" that separates them; a bare term is the name of a graph (CLEAR GRAPH <g>) or similar
			if (k === 'p' && v === ';') { afterInsert = false; afterDelete = false; }
			continue;
		}
		if (k === 'word' && top().kind === 'top' && top().pos === 0) {
			const u = v.toUpperCase();
			if (u === 'GRAPH' || u === 'BASE') { skip = 1; continue; }
			if (u === 'PREFIX') { skip = 2; continue; }
		}
		if (k === 'term' || k === 'word') { term(); continue; }
		// punctuation inside a block
		const l = top();
		if (v === '[') { term(); levels.push({ kind: 'bnode', pos: 1 }); }
		else if (v === '(') { term(); levels.push({ kind: 'list' }); }
		else if (v === ']' || v === ')') { if (levels.length > 1) levels.pop(); }
		else if (v === ',') { if (l.kind !== 'list') l.pos = 2; }
		else if (v === ';') { if (l.kind !== 'list') l.pos = 1; }
		else if (v === '.') { if (l.kind === 'top') l.pos = 0; }
	}
	return { added, bounded, clears };
}

module.exports = { countUpdateTriples, tokenize };
