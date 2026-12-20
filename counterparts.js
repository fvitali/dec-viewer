/**
 * SPDX-License-Identifier: MIT
 * counterparts.js - What the viewer needs to know about the counterparts of the reasoner 2.0: the label of each one
 * and the circular ones. The counterparts live in graphs that the read-back of the whole database does not list, so
 * they are read by name here. The client never shows their generated names nor their inner content.
 */

const PREFIXES = `PREFIX dec: <http://w3id.org/conjectures/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
`;

/** Counterpart, the world (or quoted triple) it is a counterpart of, and the label that the reasoner wrote for it */
const LABELS_QUERY = PREFIXES + `SELECT ?c ?g ?l WHERE {
	GRAPH dec:counterparts { ?c dec:counterpartOf ?g . OPTIONAL { ?c rdfs:label ?l } }
}`;

/** ?x is the original of the counterpart ?w, and ?w contains a circular counterpart of ?g: ?g is circular in ?x */
const CIRCLES_QUERY = PREFIXES + `SELECT DISTINCT ?x ?g WHERE {
	GRAPH dec:counterparts { ?w dec:counterpartOf ?x . ?c dec:counterpartOf ?g }
	GRAPH ?w { ?c a dec:circularWorld }
}`;

const rows = (answer) => (answer && !answer.error && answer.results && Array.isArray(answer.results.bindings)) ? answer.results.bindings : null;

/**
 * Reduces the two answers of the reasoner to what the client uses. Null if either answer is not usable.
 * @returns {{names: Array<{c: string, g: (string|Object), l: (string|null)}>, circles: Array<{w: string, x: string}>}|null}
 */
function reduceCounterparts(labelsAnswer, circlesAnswer) {
	const l = rows(labelsAnswer), c = rows(circlesAnswer);
	if (!l || !c) return null;
	return {
		names: l.map(b => ({ c: b.c.value, g: b.g.value, l: b.l ? b.l.value : null })),
		circles: c.map(b => ({ w: b.x.value, x: b.g.value })),
	};
}

/**
 * Reads the counterparts of the database of a request, for the reasoner 2.0 only. Never throws and never fails the
 * request: any problem gives null and the viewer simply shows what it already shows.
 * @param {function(string): Promise<Object>} runQuery runs a SPARQL query on the engine and returns its answer
 */
async function readCounterparts(runQuery) {
	try {
		const [labels, circles] = await Promise.all([runQuery(LABELS_QUERY), runQuery(CIRCLES_QUERY)]);
		return reduceCounterparts(labels, circles);
	} catch (e) {
		return null;
	}
}

module.exports = { LABELS_QUERY, CIRCLES_QUERY, reduceCounterparts, readCounterparts };
