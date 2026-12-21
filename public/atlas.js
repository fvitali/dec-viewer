/**
 * SPDX-License-Identifier: MIT
 * atlas.js - Logic of the Atlas page of the DEC Viewer: calls to the viewer API, mock fallback and rendering of the result.
 * Copyright (c) 2025 Fabio Vitali
 */
(function () {
	"use strict";
	/* Live: the page is served by the viewer (same origin), so it calls the API of the viewer (server.js) with relative URLs.
	   Opened from a file, the real answer of reasoner 2.0.87 for example H12 (excerpt, #mockData) is the fallback. */
	const LIVE = location.protocol !== "file:";
	const MOCK = JSON.parse(document.getElementById("mockData").textContent);
	const EXAMPLES = JSON.parse(document.getElementById("mockExamples").textContent);
	const $ = (s, r) => (r || document).querySelector(s);
	const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
	const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
	const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, "-");
	const idOf = (world, n) => "v-" + slug(world) + "-" + n;
	const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
	const DEC = "http://w3id.org/conjectures/", RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type", DEC_CIRCULAR = DEC + "circularWorld";
	const CP_NS = DEC + "counterpart/", XSD = "http://www.w3.org/2001/XMLSchema#";
	const ENGINE_IDS = ["1.0", "2.0"];
	const DEFAULT_QUERY = "SELECT DISTINCT ?graph ?s ?p ?o WHERE {\n    VALUES ?p { rdfs:subClassOf rdf:type } \n    { GRAPH ?graph { ?s ?p ?o } }\n      UNION\n    { ?s ?p ?o }\n}";
	const DEFAULT_PREFIXES = {
		ex: "http://example.org/", dec: "http://w3id.org/conjectures/",
		rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#", rdfs: "http://www.w3.org/2000/01/rdf-schema#",
		owl: "http://www.w3.org/2002/07/owl#", xsd: "http://www.w3.org/2001/XMLSchema#", sh: "http://www.w3.org/ns/shacl#"
	};
	const EMPTY = { boxes: [], rows: [], realTotal: 0 };
	const state = {
		show: 1, hide: 1, view: "grouped", rawBuilt: false,
		prefixes: { ...DEFAULT_PREFIXES }, labels: {},
		cfg: { default: null, engines: ENGINE_IDS.map((id) => ({ id, label: id })) }, engine: null, resultEngine: null,
		loadLog: [], queryAfterLoad: false, latest: 0, undoValue: "", notice: null, answered: false, examplesHtml: null, example: null
	};
	let DATA = EMPTY;

	/* ---- the world types: the text of the tooltip (title) and of the aria-label of every coloured tag ---- */
	const TAGS = {
		reality: "reality: the default graph, the union of the epistemic worlds: what holds whatever anybody thinks",
		doxastic: "doxastic: a subjective stance independent of reality, possibly against it: beliefs, opinions, delusions; nothing permeates to or from reality",
		epistemic: "epistemic: knowledge: everything in it is true, and all of it permeates into reality",
		conjectural: "conjectural: extension to reality: all facts permeate here, plus assertions that are neither true nor false in reality",
		verbatim: "verbatim: quoted exactly as written: no inference, no permeation from other worlds",
		shared: "shared: statements known to every world: they are available in all the other worlds without repeating them",
		delusional: "delusional: contains at least one statement that is inconsistent with reality",
		circular: "circular: the world cites itself, directly or through other worlds: DEC leaves it as written and does not decide whether it is true",
		inconsistent: "inconsistent: contains statements that contradict one another"
	};
	const tagText = (k) => TAGS[k] || (k + ": a type of world of the DEC reasoner");
	const shortType = (c) => c.replace(/World$/, "");
	const tag = (c) => { const k = shortType(c), d = esc(tagText(k)); return '<span class="tag t-' + k + '" role="img" title="' + d + '" aria-label="' + d + '">' + esc(k) + "</span>"; };
	$$(".tag").forEach((el) => { const d = tagText(el.textContent.trim()); el.title = d; el.setAttribute("aria-label", d); el.setAttribute("role", "img"); });

	/* ---- terms. A term is {k:"u",v} URI, {k:"l",v,dt,lang} literal, {k:"b",v} blank node, {k:"q",s,p,o} quoted triple,
	   {k:"c",r,n} version n of the world r (a counterpart), {k:"def"} the default graph, {k:"nested"}, {k:"raw",v} text as it is ---- */
	const termText = (v) => {
		if (v === undefined || v === null) return "";
		if (typeof v !== "object") return String(v);
		const part = (t) => termText(t && typeof t === "object" && "value" in t ? t.value : t);
		return "<< " + part(v.subject) + " " + part(v.predicate) + " " + part(v.object) + " >>";
	};
	const tkey = (t) => t.k === "u" ? "u" + t.v : t.k === "c" ? "c" + t.r + "|" + t.n : t.k === "l" ? "l" + t.v + "|" + (t.lang || t.dt || "")
		: t.k === "q" ? "q(" + tkey(t.s) + " " + tkey(t.p) + " " + tkey(t.o) + ")" : t.k + (t.v || "");
	const plain = (t) => t.k === "u" ? t.v : t.k === "c" ? t.r + "_" + t.n : t.k === "l" ? t.v
		: t.k === "q" ? "<< " + plain(t.s) + " " + plain(t.p) + " " + plain(t.o) + " >>" : (t.v || t.k);
	const rk = (r) => tkey(r.s) + "\u0001" + tkey(r.p) + "\u0001" + tkey(r.o);
	const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
	const isUriText = (x) => /^[A-Za-z][A-Za-z0-9+.-]*:/.test(x) && !/^<</.test(x);

	/* ---- names: Show = 0 full URIs, 1 prefixes, 2 labels ---- */
	const nsList = () => Object.entries(state.prefixes).map(([p, ns]) => [p === "<empty>" ? "" : p, ns]).filter((e) => e[1]).sort((a, b) => b[1].length - a[1].length);
	const LOCAL = /^(?:[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_-])?)?$/;
	function abbr(u) {
		for (const [p, ns] of nsList()) if (u.startsWith(ns) && LOCAL.test(u.slice(ns.length))) return [p, u.slice(ns.length)];
		return null;
	}
	function label(u) {
		if (state.labels[u]) return state.labels[u];
		const last = u.split(/[:\/#]/).pop() || u;
		return last.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").split(" ").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
	}
	/* the name to copy: a valid TriG term */
	function trigName(u) { const a = state.show === 0 ? null : abbr(u); return a ? esc(a[0] + ":" + a[1]) : "&lt;" + esc(u) + "&gt;"; }
	const showCopy = (shown, copy) => '<span class="nm-show" data-nc="1">' + shown + '</span><span class="nm-trig" aria-hidden="true">' + copy + "</span>";
	function fullHTML(u) {
		const a = abbr(u), cut = a ? u.length - a[1].length : u.length;
		return '<span class="px">&lt;' + esc(u.slice(0, cut)) + "</span>" + esc(u.slice(cut)) + '<span class="px">&gt;</span>';
	}
	/* trig: the text is meant to be copied as TriG (Grouped); otherwise (Tabled, titles) it is only shown */
	function uriHTML(u, trig) {
		if (state.show === 0) return fullHTML(u);
		const a = abbr(u);
		if (state.show === 1) return a ? '<span class="px">' + esc(a[0]) + ":</span>" + esc(a[1]) : fullHTML(u);
		return trig ? showCopy(esc(label(u)), trigName(u)) : esc(label(u));
	}
	const nameHTML = (id) => isUriText(id) ? uriHTML(id, false) : esc(id);
	/* a version of a world: "world [n]" (a link to its box), copied as the valid name world_n */
	function cRef(t, link) {
		const body = showCopy(uriHTML(t.r, false) + ' <span class="vnum">[' + t.n + "]</span>", trigName(t.r + "_" + t.n));
		return link ? '<a class="vref" href="#' + idOf(t.r, t.n) + '">' + body + "</a>" : body;
	}
	function litHTML(t, trig) {
		/* with line breaks: a TriG long string """...""" with the real line breaks (indentation as in the data);
		   inside it a quote is escaped only when followed by another quote or by the closing delimiter */
		const long = /[\n\r]/.test(t.v), bs = t.v.replace(/\\/g, "\\\\");
		const text = long ? bs.replace(/\r/g, "\\r").replace(/"(?="|$)/g, '\\"') : bs.replace(/"/g, '\\"');
		const d = long ? '"""' : '"';
		const q = '<span class="lit">' + d + esc(text) + d + "</span>";
		if (t.lang) return q + '<span class="px">@' + esc(t.lang) + "</span>";
		if (!t.dt || t.dt === XSD + "string") return q;
		return q + '<span class="px">^^</span>' + uriHTML(t.dt, trig);
	}
	/* ctx "g": Grouped (copyable TriG), "t": Tabled */
	function termHTML(t, ctx) {
		const trig = ctx === "g";
		switch (t.k) {
			case "u": return uriHTML(t.v, trig);
			case "c": return ctx === "g" ? cRef(t, true) : uriHTML(t.r + "_" + t.n, false);
			case "l": return trig ? litHTML(t, true) : '<span class="lit" title="' + esc(t.lang ? "@" + t.lang : t.dt || "") + '">' + esc(t.v) + "</span>";
			case "b": return '<span class="px">_:</span>' + esc(t.v);
			case "def": return '<span class="px">&lt;default&gt;</span>';
			case "nested": return '<span class="px">a nested world</span>';
			case "q": return '<span class="px">&lt;&lt;</span> ' + termHTML(t.s, ctx) + " " + termHTML(t.p, ctx) + " " + termHTML(t.o, ctx) + ' <span class="px">&gt;&gt;</span>';
			default: return esc(t.v || "");
		}
	}

	/* Hide, cumulative: 1 OWL/RDFS/XSD (sc), 2 shared counterparts (sa), 3 shared worlds (sh: none in H12) */
	const visible = (r, h) => !(h >= 1 && r.sc) && !(h >= 2 && r.sa) && !(h >= 3 && r.sh);

	/* ---- TriG text of a set of rows: "graph {", triples with ";" "," ".", "}" ---- */
	function stmtLines(rows, flat) {
		/* flat: the triples of the default graph are written bare, without braces and so without their indentation */
		const ind1 = flat ? "" : "    ", ind2 = flat ? "    " : "        ";
		const subjects = new Map(), seen = new Set();
		for (const r of rows) {
			const k = rk(r);
			if (seen.has(k)) continue;
			seen.add(k);
			const ks = tkey(r.s), kp = tkey(r.p);
			if (!subjects.has(ks)) subjects.set(ks, { s: r.s, preds: new Map() });
			const e = subjects.get(ks);
			if (!e.preds.has(kp)) e.preds.set(kp, { p: r.p, objs: [] });
			e.preds.get(kp).objs.push(r.o);
		}
		const isType = (p) => p.k === "u" && p.v === RDF_TYPE;
		let out = "";
		for (const e of [...subjects.values()].sort((a, b) => cmp(plain(a.s), plain(b.s)))) {
			const preds = [...e.preds.values()].sort((a, b) => isType(a.p) !== isType(b.p) ? (isType(a.p) ? -1 : 1) : cmp(plain(a.p), plain(b.p)));
			preds.forEach((p, i) => {
				const objs = p.objs.slice().sort((a, b) => cmp(plain(a), plain(b)));
				out += (i === 0 ? ind1 + '<span class="s">' + termHTML(e.s, "g") + "</span> " : ind2) +
					'<span class="p">' + termHTML(p.p, "g") + "</span> " +
					objs.map((o) => '<span class="o">' + termHTML(o, "g") + "</span>").join('<span class="pu">,</span> ') +
					'<span class="pu">' + (i === preds.length - 1 ? " ." : " ;") + "</span>\n";
			});
		}
		return out;
	}
	const gName = (g) => g.k === "c" ? cRef(g, false) : g.k === "raw" ? esc(g.v) : termHTML(g, "g");
	/* one block per graph of the rows: the default graph as bare triples (no braces), the others as "name { ... }" */
	function trigBlocks(rows) {
		const groups = new Map();
		for (const r of rows) {
			const k = tkey(r.g);
			if (!groups.has(k)) groups.set(k, { g: r.g, rows: [] });
			groups.get(k).rows.push(r);
		}
		return [...groups.values()].sort((a, b) => (b.g.k === "def") - (a.g.k === "def")).map((x) =>
			x.g.k === "def" ? stmtLines(x.rows, true)
				: '<span class="gname">' + gName(x.g) + '</span> <span class="pu">{</span>\n' + stmtLines(x.rows) + '<span class="pu">}</span>\n').join("\n");
	}

	/* ---- from the answer of the server to the model of the page ---- */
	/* normalizeBinding */
	function normalizeBinding(b, vars) {
		const find = (names) => names.find((n) => vars.includes(n));
		let g = find(["graph", "g"]), s = find(["s", "subject"]), p = find(["p", "predicate"]), o = find(["o", "object"]);
		if (vars.length === 4) { g = g || vars[0]; s = s || vars[1]; p = p || vars[2]; o = o || vars[3]; }
		else if (vars.length === 3) { s = s || vars[0]; p = p || vars[1]; o = o || vars[2]; }
		else if (vars.length === 2) {
			const known = [s, p, o].filter(Boolean);
			if (known.length === 0) { s = vars[0]; p = vars[1]; }
			else if (known.length === 1) {
				const rest = vars.find((v) => v !== known[0]);
				if (!s && !p) s = rest; else if (!s && !o) s = rest; else if (!p && !o) p = rest;
			}
		} else if (vars.length === 1 && !s && !p && !o) s = vars[0];
		b.graph = g ? b[g] : { value: "<default>" };
		b.s = s ? b[s] : { value: "<subject>" };
		b.p = p ? b[p] : { value: "<predicate>" };
		b.o = o ? b[o] : { value: "<object>" };
	}
	/* schemaStatement (OWL, RDF, RDFS, XSD axioms: the level 1 of Hide) */
	function schemaStatement(binding) {
		const patterns = [
			"* http://www.w3.org/2002/07/owl# * *", "* http://www.w3.org/1999/02/22-rdf-syntax-ns# * *", "* http://www.w3.org/2000/01/rdf-schema# * *",
			"* http://www.w3.org/2001/XMLSchema# * *", "* urn:x-hp-jena:rubrik/ * *", "* x * x",
			"* * * http://www.w3.org/2000/01/rdf-schema#Class", "* * * http://www.w3.org/2002/07/owl#Class", "* * * http://www.w3.org/2000/01/rdf-schema#Resource",
			"* * * http://www.w3.org/2002/07/owl#Thing", "* * * http://www.w3.org/1999/02/22-rdf-syntax-ns#Property"
		];
		const exceptions = ["* * http://w3id.org/conjectures/closedFor *"];
		const match = (value, pattern, xy) => {
			if (pattern === "*") return true;
			if (pattern === "x" || pattern === "y") { if (xy[pattern] === undefined) { xy[pattern] = value; return true; } return xy[pattern] === value; }
			return typeof value === "string" && value.startsWith(pattern);
		};
		const matches = (vals, pats) => pats.some((pat) => { const xy = {}; return pat.split(" ").every((q, i) => match(vals[i], q, xy)); });
		const g = (binding.graph && binding.graph.value) || "";
		for (const t of [binding.s, binding.o]) {
			if (t && typeof t.value === "object" && t.value !== null) {
				const vals = [g, termText(t.value.subject.value), termText(t.value.predicate.value), termText(t.value.object.value)];
				if (!matches(vals, exceptions) && matches(vals, patterns)) return true;
			}
		}
		const vals = [g, (binding.s && binding.s.value) || "", (binding.p && binding.p.value) || "", (binding.o && binding.o.value) || ""];
		if (matches(vals, exceptions)) return false;
		return matches(vals, patterns);
	}
	/* visibleCircles (a circle that closes only through what the worlds receive from reality is not shown) */
	function visibleCircles(data, cp) {
		const circles = cp.circles;
		if (circles.length === 0) return circles;
		const origin = cp.origin, text = (v) => origin(termText(v));
		const cognitive = new Set();
		for (const b of data) {
			if (b.graph.value === "<default>" && b.p.value === RDF_TYPE && typeof b.o.value === "string" && b.o.value.startsWith(DEC) && b.o.value.endsWith("Predicate")) cognitive.add(b.s.value);
		}
		if (cognitive.size === 0) return circles;
		const key = (b) => [text(b.s.value), termText(b.p.value), text(b.o.value)].join("\u0001");
		const reality = new Set(data.filter((b) => b.graph.value === "<default>").map(key));
		const quotes = (v) => typeof v === "object" && v !== null && (cognitive.has(v.predicate && v.predicate.value) || [v.subject && v.subject.value, v.object && v.object.value].some(quotes));
		const written = new Set(), next = new Map(), previous = new Map();
		const link = (from, to) => {
			if (!next.has(from)) next.set(from, new Set());
			if (!previous.has(to)) previous.set(to, new Set());
			next.get(from).add(to);
			previous.get(to).add(from);
		};
		for (const b of data) {
			const g = b.graph.value;
			if (typeof g !== "string" || g === "<default>" || g.startsWith(DEC)) continue;
			const cites = cognitive.has(b.p.value);
			if (!cites && !quotes(b.s.value) && !quotes(b.o.value)) continue;
			if (!reality.has(key(b))) written.add(g);
			if (cites && typeof b.o.value === "string") link(g, origin(b.o.value));
		}
		const reach = (from, edges, atLeastOne) => {
			const seen = new Set(atLeastOne ? [] : [from]), todo = [from];
			while (todo.length) for (const n of edges.get(todo.pop()) || []) if (!seen.has(n)) { seen.add(n); todo.push(n); }
			return seen;
		};
		return circles.filter(({ w, x }) => {
			const loop = reach(x, next, true);
			if (!loop.has(x)) return true;
			const fromW = reach(w, next, false), toX = reach(x, previous, false);
			if (!fromW.has(x)) return true;
			const involved = [...new Set([...fromW, ...loop])].filter((v) => toX.has(v));
			return involved.some((v) => written.has(v));
		});
	}

	/* The model: boxes [{id, types, versions:[{n, c, title:{by}}]}] and rows [{g, b, v, m, s, p, o, sc, sa, sh}]:
	   g the graph of the row, b the box that shows it (a world, "<default>" reality, "decStatements"), v 0 or the version n of the world b,
	   m 1 if it is a statement about the world (default graph), sc schema axiom, sa same as in the official world, sh copy of a shared world. */
	function buildModel(ans) {
		const bs = (ans.results && ans.results.bindings) || [], info = ans.counterparts;
		const byId = Object.create(null), versions = new Map();
		for (const n of (info && info.names) || []) {
			if (typeof n.g === "string") {
				if (!versions.has(n.g)) versions.set(n.g, []);
				versions.get(n.g).push({ c: n.c, l: n.l });
			} else byId[n.c] = { r: termText(n.g), n: 0 };
		}
		for (const [w, list] of versions) {
			list.sort((a, b) => cmp(a.c, b.c));
			list.forEach((x, i) => {
				x.n = i + 1;
				byId[x.c] = { r: w, n: i + 1 };
				const parts = typeof x.l === "string" ? x.l.split(" according to ") : [];
				x.by = parts.length > 1 ? parts[1] : null;   // only the first agent, as the viewer does (firstHop)
			});
		}
		bs.forEach((b) => normalizeBinding(b, Object.keys(b)));
		const mk = (t) => {
			if (t === undefined || t === null) return { k: "raw", v: "" };
			const v = t.value;
			if (v !== null && typeof v === "object") return { k: "q", s: mk(v.subject), p: mk(v.predicate), o: mk(v.object) };
			if (t.type === "literal" || t.type === "typed-literal") return { k: "l", v: String(v), dt: t.datatype || null, lang: t["xml:lang"] || null };
			if (t.type === "bnode") return { k: "b", v: String(v) };
			const c = byId[v];
			if (c) return c.n ? { k: "c", r: c.r, n: c.n } : { k: "raw", v: c.r };   // a counterpart of a world with no name: its original form
			if (typeof v === "string" && v.startsWith(CP_NS)) return { k: "nested" };
			return { k: "u", v: String(v) };
		};
		const decTypes = Object.create(null), sharedNames = new Set();
		for (const b of bs) {
			if (b.graph.value === "<default>" && b.p.value === RDF_TYPE && typeof b.o.value === "string" && b.o.value.startsWith(DEC) && typeof b.s.value === "string") {
				const type = b.o.value.split("/").pop();
				(decTypes[b.s.value] = decTypes[b.s.value] || []).push(type);
				if (type === "sharedWorld") sharedNames.add(b.s.value);
			}
		}
		const triple = (b) => termText(b.s.value) + "\u0001" + termText(b.p.value) + "\u0001" + termText(b.o.value);
		const inShared = new Map();
		for (const b of bs) if (sharedNames.has(b.graph.value)) { const k = triple(b); if (!inShared.has(k)) inShared.set(k, new Set()); inShared.get(k).add(b.graph.value); }
		const worlds = [], seenW = new Set();
		for (const b of bs) {
			const g = b.graph.value;
			if (g === "<default>" || typeof g !== "string") continue;
			const w = byId[g] ? byId[g].r : g;
			if (!seenW.has(w)) { seenW.add(w); worlds.push(w); }
		}
		const isDec = (v) => typeof v === "string" && v.startsWith(DEC);
		const rows = [];
		for (const b of bs) {
			const gv = b.graph.value, def = gv === "<default>", c = def ? null : byId[gv];
			const sv = b.s.value, ov = b.o.value, dec = isDec(b.p.value) || isDec(sv) || isDec(ov);
			let box, v = 0, m = 0;
			if (c) { box = c.r; v = c.n; }
			else if (def) {
				const hit = worlds.filter((w) => w === sv || w === ov);
				if (hit.length) { box = hit.find((w) => w === sv) || hit[0]; m = 1; }   // a statement about a world: it goes in the header of its box
				else box = dec ? "decStatements" : "<default>";
			} else box = (dec && gv.startsWith(DEC)) ? "decStatements" : gv;
			const sh = inShared.has(triple(b)) && [...inShared.get(triple(b))].some((g) => g !== gv) ? 1 : 0;
			rows.push({ g: def ? { k: "def" } : c ? (c.n ? { k: "c", r: c.r, n: c.n } : { k: "raw", v: c.r }) : { k: "u", v: gv },
				b: box, v, m, s: mk(b.s), p: mk(b.p), o: mk(b.o), sc: schemaStatement(b) ? 1 : 0, sa: 0, sh });
		}
		const cp = { origin: (x) => (typeof x === "string" && byId[x]) ? byId[x].r : x,
			circles: ((info && info.circles) || []).filter((c) => typeof c.w === "string" && typeof c.x === "string") };
		for (const c of visibleCircles(bs, cp)) {
			rows.push({ g: { k: "u", v: c.w }, b: c.w, v: 0, m: 0, s: { k: "u", v: c.x }, p: { k: "u", v: RDF_TYPE }, o: { k: "u", v: DEC_CIRCULAR }, sc: 0, sa: 0, sh: 0, circle: 1 });
		}
		/* Only the versions that exist: a version with no triple that the official world lacks (names compared after mapping the counterparts to the
		   official names) gets no sub-box and no number; every reference to it uses the official name. The others are renumbered. */
		const offT = (t) => t.k === "c" ? { k: "u", v: t.r } : t.k === "q" ? { k: "q", s: offT(t.s), p: offT(t.p), o: offT(t.o) } : t;
		const okey = (r) => tkey(offT(r.s)) + "\u0001" + tkey(offT(r.p)) + "\u0001" + tkey(offT(r.o));
		const offSet = new Map();
		for (const r of rows) if (!r.m && r.v === 0) { if (!offSet.has(r.b)) offSet.set(r.b, new Set()); offSet.get(r.b).add(okey(r)); }
		const keep = new Set();
		for (const r of rows) if (r.v > 0 && !(offSet.has(r.b) && offSet.get(r.b).has(okey(r)))) keep.add(r.b + "\u0000" + r.v);
		const newN = new Map();
		for (const [w, list] of versions) { let cnt = 0; for (const x of list) if (keep.has(w + "\u0000" + x.n)) newN.set(w + "\u0000" + x.n, ++cnt); }
		const remap = (t) => t.k === "c" ? (newN.has(t.r + "\u0000" + t.n) ? { k: "c", r: t.r, n: newN.get(t.r + "\u0000" + t.n) } : { k: "u", v: t.r })
			: t.k === "q" ? { k: "q", s: remap(t.s), p: remap(t.p), o: remap(t.o) } : t;
		const seenRow = new Set(), kept = [];
		for (const r of rows) {
			if (r.v > 0 && !newN.has(r.b + "\u0000" + r.v)) continue;
			const n = r.v ? newN.get(r.b + "\u0000" + r.v) : 0;
			const row = { ...r, v: n, g: r.g.k === "c" ? { k: "c", r: r.g.r, n } : r.g, s: remap(r.s), p: remap(r.p), o: remap(r.o) };
			const id = tkey(row.g) + "\u0002" + row.b + "\u0002" + row.v + row.m + "\u0002" + rk(row);
			if (!seenRow.has(id)) { seenRow.add(id); kept.push(row); }
		}
		rows.length = 0;
		rows.push(...kept);
		const official = new Map();
		for (const r of rows) if (!r.m && r.v === 0) { if (!official.has(r.b)) official.set(r.b, new Set()); official.get(r.b).add(rk(r)); }
		for (const r of rows) if (r.v > 0) r.sa = official.has(r.b) && official.get(r.b).has(rk(r)) ? 1 : 0;
		const gk = (r) => r.g.k === "def" ? "" : plain(r.g);
		rows.sort((a, b) => cmp(gk(a), gk(b)) || cmp(plain(a.s), plain(b.s)) || cmp(plain(a.p), plain(b.p)) || cmp(plain(a.o), plain(b.o)));
		/* order of the boxes: reality, the worlds, the shared worlds, the validation report, "dec statements" (a shared world that is also something else counts as shared) */
		const rank = (id) => id === "<default>" ? 0 : id === "decStatements" ? 4 : id === DEC + "validationReport" ? 3 : sharedNames.has(id) ? 2 : 1;
		const boxes = [...new Set(rows.map((r) => r.b))].sort((a, b) => rank(a) - rank(b) || cmp(a, b)).map((id) => {
			const types = [];
			if (rank(id) === 1 || rank(id) === 2) {
				for (const t of decTypes[id] || []) if (/World$/.test(t) && !types.includes(t)) types.push(t);
				if (rows.some((r) => r.circle && r.b === id && r.s.v === id) && !types.includes("circularWorld")) types.push("circularWorld");
			}
			return { id, types, versions: (versions.get(id) || []).filter((x) => newN.has(id + "\u0000" + x.n)).map((x) => ({ n: newN.get(id + "\u0000" + x.n), c: x.c, title: { by: x.by } })) };
		});
		return { boxes, rows, realTotal: rows.length };
	}
	/* the embedded answer of H12 (ids written as "ex:..." there) in the same model */
	function fromMock(M) {
		const full = (s) => { const i = s.indexOf(":"), ns = i > 0 && DEFAULT_PREFIXES[s.slice(0, i)]; return ns ? ns + s.slice(i + 1) : s; };
		const id = (s) => s === "<default>" || s === "decStatements" ? s : full(s);
		const t = (x) => typeof x === "string" ? { k: "u", v: full(x) } : { k: "c", r: full(x.r), n: x.n };
		return {
			boxes: M.boxes.map((b) => ({ id: id(b.id), types: b.types, versions: (b.versions || []).map((v) => ({ n: v.n, title: { by: full(v.title.slice(v.title.indexOf(" according to ") + 14)) } })) })),
			rows: M.rows.map((r) => ({ g: r.v ? { k: "c", r: id(r.b), n: r.v } : r.g === "<default>" ? { k: "def" } : { k: "u", v: full(r.g) },
				b: id(r.b), v: r.v, m: r.m, s: t(r.s), p: t(r.p), o: t(r.o), sc: r.sc, sa: r.sa, sh: 0 })),
			realTotal: M.realTotal
		};
	}

	/* what the three views say when there is no answer to draw: the reasoner is working, or the request failed, or nothing was asked yet */
	function noticeHTML() {
		if (state.notice) return '<p class="' + (state.notice.kind === "error" ? "err" : "waiting") + '" role="' + (state.notice.kind === "error" ? "alert" : "status") + '">' + esc(state.notice.text) + "</p>";
		if (!DATA.rows.length) return '<p class="waiting">' + (state.answered ? "The answer is empty." : "Nothing here yet: try an example, or add some data and run a query.") + "</p>";
		return "";
	}
	const byHTML = (by) => by.split(", ").map(nameHTML).join(", ");

	function renderGrouped() {
		const h = state.hide, rows = DATA.rows.filter((r) => visible(r, h)), empty = noticeHTML();
		if (empty) { $("#groupedContent").innerHTML = empty; summary(0, 0, 0); return; }
		let out = "", graphs = 0;
		/* Reality first, then the worlds, the shared worlds, the validation report and "dec statements" last (also for the embedded answer);
		   the sort is stable, so inside each group the order of the model stays */
		const place = (b) => b.id === "<default>" ? 0 : b.id === "decStatements" ? 4 : b.id === DEC + "validationReport" ? 3 : b.types.includes("sharedWorld") ? 2 : 1;
		for (const b of DATA.boxes.slice().sort((x, y) => place(x) - place(y))) {
			const mine = rows.filter((r) => r.b === b.id);
			const meta = mine.filter((r) => r.m), own = mine.filter((r) => !r.m && r.v === 0);
			const isDefault = b.id === "<default>", isDec = b.id === "decStatements";
			if (!isDefault && !isDec) graphs++; else if (mine.length) graphs++;
			const nf = new Set(own.map(rk)).size;
			const title = isDefault ? "Reality" : isDec ? "dec statements" : nameHTML(b.id);
			out += '<article class="world ' + (isDefault ? "realityWorld " : "") + b.types.join(" ") + '" data-world="' + esc(b.id) + '">' +
				'<header class="world-head"><h3 class="world-name">' + title + '</h3><span class="tags">' + b.types.map(tag).join("") + "</span></header>";
			/* header (name, types), what is said about the world, the content, and only after the content the count */
			if (meta.length) out += '<pre class="trig trig-meta" aria-label="Statements about this world">' + trigBlocks(meta) + "</pre>";
			if (own.length) out += '<pre class="trig">' + trigBlocks(own) + '</pre><p class="world-count">' + (isDefault ? plural(nf, "fact", "facts") : plural(nf, "triple", "triples")) + "</p>";
			else if (!meta.length) out += '<p class="version-note">Nothing to show at this Hide level.</p>';
			for (const v of (b.versions || [])) {
				const vrows = mine.filter((r) => r.v === v.n), any = DATA.rows.some((r) => r.b === b.id && r.v === v.n);
				const circular = DATA.rows.some((r) => r.b === b.id && r.v === v.n && r.p.k === "u" && r.p.v === RDF_TYPE && r.o.k === "u" && r.o.v === DEC_CIRCULAR && r.s.k === "c");
				const vid = idOf(b.id, v.n);
				out += '<section class="version' + (circular ? " circularWorld" : "") + '" id="' + vid + '" aria-labelledby="' + vid + '-t">' +
					'<h4 class="version-title" id="' + vid + '-t">' + nameHTML(b.id) + ' <span class="vnum">[' + v.n + "]</span>" +
					(v.title.by ? " <i>(according to " + byHTML(v.title.by) + ")</i>" : "") + (circular ? " " + tag("circularWorld") : "") + "</h4>" +
					(vrows.length ? '<pre class="trig">' + trigBlocks(vrows) + '</pre><p class="world-count">' + plural(new Set(vrows.map(rk)).size, "triple", "triples") + "</p>"
						: '<p class="version-note">' + (!any ? "This version has no triple of its own." : h >= 2 ? "No triple of this version differs from the official one." : "Nothing to show at this Hide level.") + "</p>") +
					"</section>";
			}
			out += "</article>";
		}
		const nv = DATA.boxes.reduce((n, b) => n + (b.versions || []).length, 0);
		$("#groupedContent").innerHTML = out;
		summary(rows.length, graphs, nv);
	}

	function renderTabled() {
		const h = state.hide, rows = DATA.rows.filter((r) => visible(r, h)), empty = noticeHTML();
		if (empty) { $("#tabledContent").innerHTML = empty; return; }
		let out = '<div class="table-wrap"><table id="bindingsTable"><thead><tr><th scope="col">#</th><th scope="col">?g</th><th scope="col">?s</th><th scope="col">?p</th><th scope="col">?o</th></tr></thead><tbody>';
		rows.forEach((r, i) => {
			out += "<tr" + (r.v ? ' class="version-row"' : "") + '><td class="n">' + (i + 1) + '</td><td class="g">' + termHTML(r.g, "t") + "</td><td>" + termHTML(r.s, "t") + "</td><td>" + termHTML(r.p, "t") + "</td><td>" + termHTML(r.o, "t") + "</td></tr>";
		});
		$("#tabledContent").innerHTML = out + "</tbody></table></div>";
	}

	function summary(n, graphs, nv) {
		const el = $("#resultSummary");
		if (!el) return;
		el.innerHTML = n || DATA.rows.length ? '<span class="chip"><b>' + n + "</b> of " + DATA.rows.length + " results</span>" +
			'<span class="chip"><b>' + graphs + "</b> graphs</span>" +
			'<span class="chip"><b>' + nv + "</b> " + (nv === 1 ? "version" : "versions") + "</span>" : "";
		const x = $("#resultExtra");
		if (x) x.textContent = !LIVE && DATA.rows.length ? "Excerpt of the real answer (" + DATA.realTotal.toLocaleString("en") + " rows): of the rdf/rdfs/owl/xsd axioms (644 per graph) only 5 per graph are kept here, to show the filter. Open the page from the viewer server to use the reasoner." : "";
	}

	/* Raw: the JSON of the SPARQL bindings, full URIs, versions named world_n; the default graph has no ?g (unbound). Hide and Show do not apply. */
	function jterm(t) {
		switch (t.k) {
			case "u": return { type: "uri", value: t.v };
			case "c": return { type: "uri", value: t.r + "_" + t.n };
			case "l": { const o = { type: "literal", value: t.v }; if (t.lang) o["xml:lang"] = t.lang; else if (t.dt) o.datatype = t.dt; return o; }
			case "b": return { type: "bnode", value: t.v };
			case "q": return { type: "triple", value: { subject: jterm(t.s), predicate: jterm(t.p), object: jterm(t.o) } };
			case "nested": return { type: "uri", value: "a nested world" };
			default: return { type: "literal", value: t.v || "" };
		}
	}
	function renderRaw() {
		const empty = noticeHTML();
		if (empty) { $("#rawOutput").innerHTML = empty; state.rawBuilt = false; return; }
		const bindings = DATA.rows.map((r) => { const o = {}; if (r.g.k !== "def") o.g = jterm(r.g); o.s = jterm(r.s); o.p = jterm(r.p); o.o = jterm(r.o); return o; });
		const json = JSON.stringify({ head: { vars: ["g", "s", "p", "o"] }, results: { bindings } }, null, 2);
		$("#rawOutput").innerHTML = json.replace(/("(?:\\.|[^"\\])*")(\s*:)?/g, (m, str, colon) => '<span class="' + (colon ? "jk" : "js") + '">' + esc(str) + "</span>" + (colon || ""));
		state.rawBuilt = true;
	}

	/* ---- sliders: range input, plus one button per step (one click instead of dragging) ---- */
	function bindSlider(root, key, onChange) {
		const input = $("input[type=range]", root), steps = $$(".step", root), max = +input.max;
		function apply() {
			const v = +input.value;
			state[key] = v;
			input.style.setProperty("--p", (v / max * 100) + "%");
			input.setAttribute("aria-valuetext", steps[v].textContent);
			steps.forEach((b, i) => b.setAttribute("aria-current", i === v ? "true" : "false"));
			onChange();
		}
		input.addEventListener("input", apply);
		steps.forEach((b) => b.addEventListener("click", () => { input.value = b.dataset.step; apply(); }));
		input.value = state[key];
		apply();
		return input;
	}
	const refresh = () => { renderGrouped(); renderTabled(); };
	const showInput = bindSlider($("#showSlider"), "show", refresh);
	const hideInput = bindSlider($("#hideSlider"), "hide", refresh);

	/* ---- tabs (WAI-ARIA tablist with arrow keys) ---- */
	function tabs(list, onSelect) {
		const ts = $$('[role="tab"]', list);
		function select(t, focus) {
			ts.forEach((x) => {
				const on = x === t;
				x.classList.toggle("active", on);
				x.setAttribute("aria-selected", on ? "true" : "false");
				x.tabIndex = on ? 0 : -1;
				const pane = document.getElementById(x.getAttribute("aria-controls"));
				if (pane) { pane.hidden = !on; pane.classList.toggle("active", on); }
			});
			if (focus) t.focus();
			if (onSelect) onSelect(t.dataset.key);
		}
		ts.forEach((t, i) => {
			t.addEventListener("click", () => select(t, false));
			t.addEventListener("keydown", (e) => {
				const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "Home" ? -99 : e.key === "End" ? 99 : 0;
				if (!d) return;
				e.preventDefault();
				select(ts[d === -99 ? 0 : d === 99 ? ts.length - 1 : (i + d + ts.length) % ts.length], true);
			});
		});
		return { select: (key) => { const t = ts.find((x) => x.dataset.key === key); if (t) select(t, false); } };
	}
	const root = document.documentElement;
	const views = tabs($("#viewTabs"), (key) => {
		state.view = key;
		if (key === "raw" && !state.rawBuilt) renderRaw();
		/* Hide and Show do not apply to Raw */
		const off = key === "raw";
		showInput.disabled = hideInput.disabled = off;
		$$(".step", $("#showSlider")).concat($$(".step", $("#hideSlider"))).forEach((b) => { b.disabled = off; });
		$$("[data-for-result-filters]").forEach((e) => e.classList.toggle("is-off", off));
	});
	views.select("grouped");
	/* a link to a version while Grouped is not the open view: open Grouped first */
	window.addEventListener("hashchange", () => {
		if (/^#v-/.test(location.hash)) { views.select("grouped"); setPane("res"); }
	});

	/* ---- narrow screens: one pane at a time (Actions | Result) ---- */
	function setPane(p) {
		root.dataset.pane = p;
		$$("[data-pane-btn]").forEach((b) => { b.setAttribute("aria-pressed", b.dataset.paneBtn === p ? "true" : "false"); });
	}
	$$("[data-pane-btn]").forEach((b) => b.addEventListener("click", () => setPane(b.dataset.paneBtn)));
	setPane("act");

	/* ---- splitter between the panes (wide screens): pointer and keyboard ---- */
	const split2 = $("#splitter"), layout = $("#layout");
	if (split2 && layout) {
		const set = (pct) => {
			pct = Math.max(22, Math.min(70, pct));
			layout.style.setProperty("--split", pct + "%");
			split2.setAttribute("aria-valuenow", String(Math.round(pct)));
		};
		split2.addEventListener("pointerdown", (e) => {
			split2.setPointerCapture && split2.setPointerCapture(e.pointerId);
			const move = (ev) => { const r = layout.getBoundingClientRect(); set((ev.clientX - r.left) / r.width * 100); };
			const up = () => { split2.removeEventListener("pointermove", move); split2.removeEventListener("pointerup", up); };
			split2.addEventListener("pointermove", move);
			split2.addEventListener("pointerup", up);
		});
		split2.addEventListener("keydown", (e) => {
			const cur = +split2.getAttribute("aria-valuenow") || 50;
			if (e.key === "ArrowLeft") { e.preventDefault(); set(cur - 3); }
			if (e.key === "ArrowRight") { e.preventDefault(); set(cur + 3); }
		});
	}

	/* ---- action side: examples, data, query. Same calls as the viewer: GET engines, POST update, POST sparql ---- */
	const status = (msg) => { const s = $("#statusLine"); if (s) s.textContent = msg; };
	const dataArea = $("#updateTextarea"), queryArea = $("#queryTextarea"), BASE = "";   // BASE: CONFIG.SERVER of the viewer is "", the URLs are relative
	dataArea.value = EXAMPLES[0].code.trim();
	queryArea.value = DEFAULT_QUERY;
	const EX = Object.create(null);   // id -> { id, code, name, data (the text to insert), expect (html) }
	EX.H12 = { id: "H12", code: "H12", name: "The Modigliani heads", data: EXAMPLES[0].code.trim(), expect: "" };
	const labelOfEngine = (id) => (state.cfg.engines.find((e) => e.id === id) || {}).label || String(id);
	const stale = (id, engine) => id !== state.latest || engine !== state.engine;
	/* prefixes and labels: formats (labels: a quote inside the text is allowed here) */
	const parsePrefixes = (text) => { const out = {}; text.split("\n").forEach((line) => { const [k, v] = line.trim().split(/\s+/); if (k && v) out[k] = v.replace(/​/g, ""); }); return out; };
	const formatPrefixes = (p) => Object.entries(p).map(([k, v]) => k + " " + v).join("\n");
	const parseLabels = (text) => { const out = {}; text.split("\n").forEach((line) => { const m = line.trim().match(/^(\S+)\s+(["'])(.+)\2$/); if (m) out[m[1]] = m[3]; }); return out; };
	const formatLabels = (l) => Object.entries(l).map(([u, t]) => u + ' "' + t + '"').join("\n");
	const prefixesArea = $("#prefixesTextarea"), labelsArea = $("#labelsTextarea");
	state.labels = parseLabels(labelsArea.value);
	const syncDialogs = () => { prefixesArea.value = formatPrefixes(state.prefixes); labelsArea.value = formatLabels(state.labels); };
	const prefixesSparql = () => Object.entries(state.prefixes).map(([p, ns]) => "PREFIX " + (p === "<empty>" ? "" : p) + ": <" + ns + ">").join("\n");
	const errorText = (data, fallback) => { const e = data && typeof data.error === "object" ? data.error : data, m = e && e.message; if (m) return typeof m === "string" ? m : JSON.stringify(m); return (e && e.error) || fallback; };   // main.js 106-111
	const servedBy = (res, requested) => { const h = res.headers && res.headers.get("X-Reasoner-Engine"); return ENGINE_IDS.includes(h) ? h : requested; };
	const readJson = async (res) => { try { return await res.json(); } catch (e) { return null; } };
	/* X-Dataset-Status (set by server.js): "recreated" = the working dataset of this browser had been removed and an empty one was created.
	   A request that clears the dataset first (Try, "Clear dataset first") reloads everything anyway, so no warning for it. */
	const noteDatasetStatus = (res, clearing) => {
		const h = res.headers && res.headers.get("X-Dataset-Status");
		if (h !== "recreated" || clearing) return;
		$("#datasetNoticeText").textContent = "Your working dataset had been removed after an hour without use (or because the server was full). A new, empty one was created: load your data again.";
		$("#datasetNotice").hidden = false;
	};
	$("#datasetNoticeClose").addEventListener("click", () => { $("#datasetNotice").hidden = true; });

	/* the three views, the engine line, the explanation */
	function setNotice(kind, text) { state.notice = text ? { kind, text } : null; refresh(); if (state.view === "raw") renderRaw(); else state.rawBuilt = false; }
	function engineLine() {
		const id = state.resultEngine, ex = state.example;
		$("#engineLine").hidden = !id;
		if (id) $("#resultEngine").textContent = labelOfEngine(id);
		$("#resultExampleBox").hidden = !ex;
		if (ex) $("#resultExample").textContent = ex.code;
	}
	function setExplanation(html, id) {   // the text of the example (div.expect) goes above the answer
		const el = $("#explanation");
		el.innerHTML = html || "";
		el.hidden = !html;
		if (html && state.engine === "1.0" && /^dec2-/.test(id || "")) el.insertAdjacentHTML("afterbegin", '<p class="engine-note">This text describes reasoner 2.0.</p>');
	}
	function showAnswer(model, served) {
		state.notice = null; DATA = model; state.answered = true; state.rawBuilt = false; state.resultEngine = served;
		refresh();
		if (state.view === "raw") renderRaw();
		engineLine();
	}
	function clearResult(waiting) {
		DATA = EMPTY; state.answered = false; state.resultEngine = null; state.example = null; setExplanation("");
		setNotice(waiting ? "wait" : null, waiting || "");
		engineLine();
	}
	const showWaiting = () => clearResult("Waiting for reasoner " + labelOfEngine(state.engine || state.cfg.default || "2.0") + "...");
	function fail(error, engine) {
		console.log(error);
		DATA = EMPTY; state.answered = true; state.resultEngine = engine || null; state.example = null; setExplanation("");
		setNotice("error", (engine ? "Error from reasoner " + labelOfEngine(engine) : "Error from reasoner") + ": " + ((error && error.message) || String(error)));
		engineLine();
		status("The request failed.");
	}

	/* POST update: body {update, clearDataset, engine}; the answer is the read-back of the whole content */
	async function postUpdate(payload, clearDataset, engine) {
		const res = await fetch(BASE + "update", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ update: payload, clearDataset, engine: engine || undefined }) });
		const data = await readJson(res), served = servedBy(res, engine);
		noteDatasetStatus(res, clearDataset);
		if (!res.ok || !data) throw Object.assign(new Error(res.ok ? "The answer is not JSON: is this page served by the viewer?" : errorText(data, "Update failed")), { engine: served });
		return { data, served };
	}
	/* The counterparts (the versions of a world) are in graphs that the read-back does not list (counterparts.js:
	   they are reached only with GRAPH <name>). The answer carries their names (counterparts.names); the content of each is read here with the same
	   POST sparql, a few at a time, and joined to the rows as the rows of that graph. At most 60 versions. */
	async function withVersionRows(data, engine) {
		const wanted = ((data.counterparts && data.counterparts.names) || []).filter((n) => typeof n.g === "string").slice(0, 60);
		const vars = (data.head && data.head.vars) || [];
		if (!wanted.length || !data.results || !(vars.includes("graph") || vars.includes("g"))) return;   // only an answer that says the graph of its rows
		const extra = [];
		let next = 0;
		const worker = async () => {
			while (next < wanted.length) {
				const n = wanted[next++];
				try {
					const res = await fetch(BASE + "sparql", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: "SELECT ?s ?p ?o WHERE { GRAPH <" + n.c + "> { ?s ?p ?o } }", engine: engine || undefined }) });
					const d = res.ok ? await readJson(res) : null;
					if (d && d.results) for (const b of d.results.bindings) extra.push({ graph: { type: "uri", value: n.c }, s: b.s, p: b.p, o: b.o });
				} catch (e) { /* that version stays empty */ }
			}
		};
		await Promise.all([worker(), worker(), worker(), worker()]);
		data.results.bindings = data.results.bindings.concat(extra);
	}
	/* "Add data" and Try: INSERT DATA { text } with the prefixes */
	async function runUpdate() {
		const payload = [prefixesSparql(), "INSERT DATA {", dataArea.value, "}"].join("\n").trim();
		const clear = $("#clearDatasetCheckbox").checked, engine = state.engine, id = ++state.latest;
		try {
			const { data, served } = await postUpdate(payload, clear, engine);
			if (stale(id, engine)) return null;
			await withVersionRows(data, engine);
			if (stale(id, engine)) return null;
			state.loadLog = clear ? [{ payload, clear }] : [...state.loadLog, { payload, clear }];
			state.queryAfterLoad = false;
			showAnswer(buildModel(data), served);
			return true;
		} catch (error) {
			if (stale(id, engine)) return null;
			fail(error, error.engine || engine);
			return false;
		}
	}
	/* "Query dataset": POST sparql, body {query, engine} */
	async function runQuery() {
		const payload = [prefixesSparql(), queryArea.value].join("\n").trim(), engine = state.engine, id = ++state.latest;
		if (state.loadLog.length) state.queryAfterLoad = true;
		try {
			const res = await fetch(BASE + "sparql", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: payload, engine: engine || undefined }) });
			noteDatasetStatus(res, false);
			if (!res.ok) { const body = await readJson(res); throw Object.assign(new Error(errorText(body, "Query failed")), { engine: servedBy(res, engine) }); }
			const data = await readJson(res);
			if (stale(id, engine)) return null;
			if (!data) throw new Error("The answer is not JSON: is this page served by the viewer?");
			await withVersionRows(data, engine);
			if (stale(id, engine)) return null;
			showAnswer(buildModel(data), servedBy(res, engine));
			return true;
		} catch (error) {
			if (stale(id, engine)) return null;
			fail(error, error.engine || engine);
			return false;
		}
	}
	/* the other engine has its own database: replay what was loaded, then the query */
	async function reloadOnEngine() {
		const engine = state.engine, id = ++state.latest;
		let data, served;
		try {
			for (let i = 0; i < state.loadLog.length; i++) {
				({ data, served } = await postUpdate(state.loadLog[i].payload, i === 0 ? true : state.loadLog[i].clear, engine));
				if (stale(id, engine)) return null;
			}
		} catch (error) {
			if (stale(id, engine)) return null;
			fail(error, error.engine || engine);
			return true;
		}
		await withVersionRows(data, engine);
		if (stale(id, engine)) return null;
		showAnswer(buildModel(data), served);
		if (state.queryAfterLoad && (await runQuery()) === null) return null;
		return true;
	}

	function setUpdateText(data) {
		if (dataArea.value !== data) { state.undoValue = dataArea.value; dataArea.value = data; $("#undoButton").disabled = false; }
	}
	/* Add data (ex null) and Try (ex): the same click; Try then shows the text of the example */
	async function addData(ex) {
		showWaiting();
		setPane("res");
		if (ex) { state.example = ex; setExplanation(ex.expect, ex.id); }
		if (!LIVE) {
			if (ex && ex.id === "H12") { showAnswer(fromMock(MOCK), "2.0.87"); status("H12: the embedded answer of reasoner 2.0.87. Open the page from the viewer server to use the reasoner."); }
			else { clearResult(""); status("Open the page from the viewer server to use the reasoner: from a file only H12 has an answer."); }
			return;
		}
		const r = await runUpdate();
		if (r === null) return;
		views.select("grouped");
		if (r) status((ex ? ex.code + " tried: " : "Data added: ") + "answer from reasoner " + labelOfEngine(state.resultEngine) + ", " + DATA.rows.length + " rows.");
	}
	$("#updateButton").addEventListener("click", () => addData(null));
	$("#undoButton").addEventListener("click", () => {
		const cur = dataArea.value;
		dataArea.value = state.undoValue;
		state.undoValue = cur;
		status("Last change of the data undone.");
	});
	$("#queryButton").addEventListener("click", async () => {
		showWaiting();
		setPane("res");
		if (!LIVE) { clearResult(""); status("Open the page from the viewer server to run a query."); return; }
		const r = await runQuery();
		if (r) status("Query run on reasoner " + labelOfEngine(state.resultEngine) + ": " + DATA.rows.length + " rows.");
	});
	$("#act-examples .chapter-body").addEventListener("click", (e) => {   // Try and Edit of every card, also of the cards built later
		const b = e.target.closest("[data-act]"), card = b && b.closest("[data-example]");
		if (!card) return;
		const ex = EX[card.dataset.example];
		if (!ex || !ex.data) { status(card.dataset.example + " has no data here: the page needs the viewer server to read the examples."); return; }
		if (b.dataset.act === "edit") {
			setUpdateText(ex.data);
			status(ex.code + " loaded in the data editor.");
			$("#act-data").open = true;
			dataArea.focus();
		} else { setUpdateText(ex.data); addData(ex); }
	});

	/* light highlighting of the code of an example: the text is unchanged (line breaks and indentation stay), only wrapped in spans; each piece is escaped */
	const HL = /("""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*")|(#[^\n]*)|(\b(?:GRAPH|SELECT|DISTINCT|WHERE|FILTER|OPTIONAL|UNION|ORDER BY|GROUP BY|LIMIT|PREFIX|BIND|VALUES|NOT EXISTS|EXISTS)\b|(?<![\w:])a(?![\w:]))|((?<![\w:])[A-Za-z][\w-]*:[\w.-]*)/g;
	function highlight(text) {
		let out = "", last = 0, m;
		HL.lastIndex = 0;
		while ((m = HL.exec(text))) {
			out += esc(text.slice(last, m.index));
			const cls = m[1] ? "tk-s" : m[2] ? "tk-c" : m[3] ? "tk-k" : "tk-n";
			out += '<span class="' + cls + '">' + esc(m[0]) + "</span>";
			last = m.index + m[0].length;
		}
		return out + esc(text.slice(last));
	}

	/* ---- the examples tree, from examples.html (the file of the viewer): the same sections and examples, at any depth ---- */
	function buildExamples() {
		if (!state.examplesHtml) return;
		const doc = new DOMParser().parseFromString(state.examplesHtml, "text/html");
		$$("[data-hidden]", doc).forEach((n) => n.remove());
		if (state.engine === "1.0") $$("[data-dec-version]", doc).forEach((n) => n.remove());
		for (const k of Object.keys(EX)) delete EX[k];
		const own = (el, sel) => $$(sel, el).filter((n) => n.closest("fv-collapse") === el);
		const kids = (el) => { const out = []; const walk = (n) => { for (const c of n.children) { if (c.tagName === "FV-COLLAPSE") out.push(c); else walk(c); } }; walk(el); return out; };
		const text = (n) => (n.matches("p") ? n.textContent : ($$("p", n).map((p) => p.textContent).join(" ") || n.textContent)).replace(/\s+/g, " ").trim();
		const note = (el) => { const c = own(el, ".comment")[0]; return c ? text(c) : ""; };
		const acts = (lbl) => '<button type="button" class="round lbl primary" data-act="try" title="Try" aria-label="Try ' + esc(lbl) + '"><i class="ph ph-play" aria-hidden="true"></i><span aria-hidden="true">Try</span></button>' +
			'<button type="button" class="round lbl" data-act="edit" title="Edit" aria-label="Edit ' + esc(lbl) + '"><i class="ph ph-pencil-simple" aria-hidden="true"></i><span aria-hidden="true">Edit</span></button>';
		const card = (el) => {
			const id = el.getAttribute("id") || "example-" + (Object.keys(EX).length + 1);
			const head = el.getAttribute("heading") || id, m = head.match(/^\s*([A-Z]+[0-9]+[a-z]?)\s*[-–—]\s*(.+)$/);
			const code = m ? m[1] : id, name = m ? m[2] : head, expect = own(el, ".expect")[0], blurb = note(el);
			const data = own(el, "fv-sparql")[0].textContent.trim();
			EX[id] = { id, code, name, data, expect: expect ? expect.innerHTML : "" };
			return '<li class="example" data-example="' + esc(id) + '"><div class="ex-head"><span class="ex-id"><span class="code">' + esc(code) + '</span><span class="name">' + esc(name) + '</span></span><span class="acts">' + acts(code) +
				'</span></div>' + (blurb ? '<p class="blurb">' + esc(blurb) + "</p>" : "") + '<details class="ex-fold" data-ex-code="' + esc(id) + '"><summary>Code</summary><pre class="ex-code" tabindex="0" aria-label="Code of ' + esc(code) + '">' + highlight(data) + "</pre></details></li>";
		};
		const list = (run) => run ? '<ul class="examples">' + run + "</ul>" : "";
		const render = (el) => {
			const ks = kids(el), mine = own(el, "fv-sparql").length > 0;
			if (!ks.length) return mine ? { n: 1, leaf: true, html: card(el) } : { n: 0 };
			let body = "", run = "", n = 0;
			if (mine) { run += card(el); n++; }
			for (const k of ks) {
				const r = render(k);
				if (!r.n) continue;
				n += r.n;
				if (r.leaf) run += r.html; else { body += list(run) + r.html; run = ""; }
			}
			if (!n) return { n: 0 };
			const comment = note(el), head = el.getAttribute("heading") || el.getAttribute("id") || "";
			return { n, leaf: false, html: '<details class="node"><summary class="node-head"><i class="ph ph-caret-right chev" aria-hidden="true"></i><span class="node-title">' + esc(head) +
				'</span><span class="count">' + n + '</span></summary><div class="node-body">' + (comment ? '<p class="node-note">' + esc(comment) + "</p>" : "") + body + list(run) + "</div></details>" };
		};
		let html = "", run = "";
		for (const top of kids(doc.body)) {
			const r = render(top);
			if (!r.n) continue;
			if (r.leaf) run += r.html; else { html += list(run) + r.html; run = ""; }
		}
		html += list(run);
		const host = $("#act-examples .chapter-body");
		$$(":scope > :not(.lede)", host).forEach((n) => n.remove());
		host.insertAdjacentHTML("beforeend", html || '<p class="note">No example available.</p>');
		const first = $(":scope > details.node", host);
		if (first) first.open = true;
	}

	/* ---- engines, prefixes, labels, examples: what the viewer loads at the start ---- */
	async function loadEngines() {
		try {
			const res = await fetch(BASE + "engines");
			if (!res.ok) return;
			const d = await res.json(), list = Array.isArray(d.engines) ? d.engines : [];
			const engines = ENGINE_IDS.map((id) => list.find((e) => e && e.id === id)).filter((e) => e && typeof e.label === "string" && e.label.trim()).map((e) => ({ id: e.id, label: e.label }));
			if (engines.length === ENGINE_IDS.length) state.cfg = { default: ENGINE_IDS.includes(d.default) ? d.default : null, engines };
		} catch (e) { /* the switch keeps both engines and no default: the server decides */ }
	}
	async function loadResources() {
		const get = (url, as) => fetch(BASE + url).then((r) => r.ok ? r[as]() : null).catch(() => null);
		const [p, l, x] = await Promise.all([get("prefixes.txt", "text"), get("labels.json", "json"), get("examples.html", "text")]);
		if (p) { const parsed = parsePrefixes(p); if (Object.keys(parsed).length) state.prefixes = parsed; }
		if (l && typeof l === "object") state.labels = l;
		try { const saved = JSON.parse(localStorage.getItem("DEC Viewer")); if (saved) { Object.assign(state.prefixes, saved.prefixes || {}); Object.assign(state.labels, saved.labels || {}); } } catch (e) { /* no settings saved by the viewer */ }
		state.examplesHtml = x;
	}
	function syncEngineSwitch() {
		$$("input[name=engine]").forEach((r) => {
			r.checked = r.value === (state.engine || state.cfg.default || "2.0");
			const l = $('label[for="' + r.id + '"]');
			if (l) { l.textContent = labelOfEngine(r.value); l.title = "Reasoner " + l.textContent; }
		});
	}
	async function init() {
		if (!LIVE) {
			state.engine = "2.0";
			syncEngineSwitch();
			state.example = EX.H12;
			showAnswer(fromMock(MOCK), "2.0.87");
			status("Opened from a file: this is the embedded answer of example H12 (reasoner 2.0.87). Serve the page from the viewer to use the reasoner.");
			return;
		}
		await Promise.all([loadEngines(), loadResources()]);
		let choice = null;
		try { choice = localStorage.getItem("dec-lookfeel-engine") || (JSON.parse(localStorage.getItem("DEC Viewer")) || {}).engineChoice; } catch (e) { /* no choice saved */ }
		state.engine = ENGINE_IDS.includes(choice) ? choice : state.cfg.default;
		syncEngineSwitch();
		syncDialogs();
		buildExamples();
		refresh();
	}
	$("#prefixesDialog").addEventListener("close", () => { const p = parsePrefixes(prefixesArea.value); if (Object.keys(p).length) state.prefixes = p; refresh(); });
	$("#labelsDialog").addEventListener("close", () => { state.labels = parseLabels(labelsArea.value); refresh(); });

	/* ---- copy: what is copied from Grouped is TriG. The text of every box is already TriG (see the .trig rules); here the decorations are dropped
	   and the prefixes that the copied text uses are declared, so that the paste parses as it is ---- */
	document.addEventListener("copy", (e) => {
		const sel = window.getSelection(), area = $("#groupedContent");
		if (!sel || sel.isCollapsed || !sel.rangeCount || !area) return;
		const range = sel.getRangeAt(0);
		if (!area.contains(range.startContainer) || !area.contains(range.endContainer)) return;
		const frag = range.cloneContents();
		$$("[data-nc]", frag).forEach((n) => n.remove());
		const pres = $$("pre.trig", frag);
		const text = (pres.length ? pres.map((p) => p.textContent).join("\n") : frag.textContent).replace(/\xa0/g, " ");
		const bare = text.replace(/<[^<>\s]*>/g, " ").replace(/"(?:[^"\\]|\\.)*"/g, '""');
		const decl = nsList().filter(([p]) => new RegExp("(^|[\\s,;{(]|\\^\\^)" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ":").test(bare)).map(([p, ns]) => "@prefix " + p + ": <" + ns + "> .");
		e.clipboardData.setData("text/plain", (decl.length ? decl.join("\n") + "\n\n" : "") + text);
		e.preventDefault();
	});

	/* ---- dialogs: Prefixes, Labels, About (with the reasoner switch) ---- */
	$$("[data-open]").forEach((b) => b.addEventListener("click", () => {
		const d = document.getElementById(b.dataset.open);
		if (d && d.showModal) d.showModal(); else if (d) d.setAttribute("open", "");
	}));
	$$("dialog [data-close]").forEach((b) => b.addEventListener("click", () => { const d = b.closest("dialog"); if (d.close) d.close(); else d.removeAttribute("open"); }));
	$$("dialog").forEach((d) => d.addEventListener("click", (e) => { if (e.target === d && d.close) d.close(); }));
	/* the reasoner switch: the choice is saved, what is on screen belongs to the other engine and goes, loaded data is replayed */
	$$("input[name=engine]").forEach((r) => r.addEventListener("change", async () => {
		const engine = r.value, s = $("#engineStatus"), all = $$("input[name=engine]");
		if (engine === state.engine) return;
		state.engine = engine;
		try { localStorage.setItem("dec-lookfeel-engine", engine); } catch (e) { /* not saved */ }
		if (!LIVE) { if (s) s.textContent = "Reasoner " + engine + " selected (opened from a file: the embedded data is unchanged)."; return; }
		state.latest++;
		const reload = state.loadLog.length > 0;
		clearResult(reload ? "Waiting for reasoner " + labelOfEngine(engine) + "..." : "");
		buildExamples();
		if (!reload) { if (s) s.textContent = ""; return; }
		all.forEach((x) => { x.disabled = true; });
		if (s) s.textContent = "Reloading data on reasoner " + labelOfEngine(engine) + "...";
		try { await reloadOnEngine(); } finally { all.forEach((x) => { x.disabled = false; }); if (s) s.textContent = ""; }
	}));
	init();

	/* ---- theme: the radios of About ask for the choice; the script in the head saves it, applies it and keeps following the system ---- */
	const syncTheme = () => $$("input[name=theme]").forEach((r) => { r.checked = r.value === root.dataset.themeChoice; });
	$$("input[name=theme]").forEach((r) => r.addEventListener("change", () => { if (r.checked) window.dispatchEvent(new CustomEvent("dec:theme", { detail: r.value })); }));
	window.addEventListener("storage", syncTheme);   // another tab changed it (the head script has already applied it)
	syncTheme();
})();

