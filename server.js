/**
 * SPDX-License-Identifier: MIT
 * server.js - Express server of the DEC Viewer: serves the pages and proxies the SPARQL requests to the reasoner.
 * Copyright (c) 2025 Fabio Vitali
 */

// Import required libraries
const path = require('path');
const express = require('express');
const axios = require('axios');
const cors = require('cors');
const cookieParser = require('cookie-parser'); // For handling cookies
const { loadEngines } = require('./enginesConfig.js');
const { readCounterparts } = require('./counterparts.js');
const { isSessionName } = require('./datasetName.js'); // shape of the session dataset names (the names are drawn in datasetRegistry.js)
const { createRegistry, CapacityError, EngineDownError } = require('./datasetRegistry.js');
const { countUpdateTriples } = require('./tripleCount.js'); // explicit triples of an update, counted from its text

const FULL_CONTENT = `
	SELECT DISTINCT (IF(BOUND(?g), ?g, "<default>") AS ?graph) ?s ?p ?o
	WHERE {
  		{ GRAPH ?g { ?s ?p ?o } }
			UNION
  		{ ?s ?p ?o }
	}`;
const CLEAR_ALL = `CLEAR ALL; `;
const PORT = Number.parseInt(process.env.PORT || "3000", 10); // Node.js server port
// Reasoner engines (two separate Fuseki instances, each with its own database): default engine,
// addresses and labels come from engines.json (or the file in ENGINES_FILE); FUSEKI_URL (2.0),
// FUSEKI_URL_V1 (1.0) and DEFAULT_ENGINE, if set, win over the file.
let ENGINES_CONFIG;
try {
	ENGINES_CONFIG = loadEngines(process.env.ENGINES_FILE || path.join(__dirname, 'engines.json'), process.env);
} catch (error) {
	console.error(`\nCannot start the DEC Viewer server. ${error.message}\n`);
	process.exit(1);
}
const ENGINES = ENGINES_CONFIG.engines;
const DEFAULT_ENGINE = ENGINES_CONFIG.default;
const doDebug = true;

// Datasets per session (engines with "perSessionDatasets": the 2.0): the settings of the cleanup and of the ceiling.
const positive = (value, fallback) => { const n = Number.parseFloat(value); return Number.isFinite(n) && n > 0 ? n : fallback; };
const MAX_SESSION_DATASETS = Math.floor(positive(process.env.MAX_SESSION_DATASETS, 4)); // ceiling of live session datasets
const IDLE_MINUTES = positive(process.env.IDLE_MINUTES, 60); // inactivity after which a dataset is removed (also the life of the cookie)
const EVICT_AFTER_MINUTES = positive(process.env.EVICT_AFTER_MINUTES, 10); // inactivity that allows an early removal at the ceiling
const CLEANUP_INTERVAL_MINUTES = positive(process.env.CLEANUP_INTERVAL_MINUTES, 5);
// Shared budget of explicit triples of the session datasets: the sum of the triples of all the live sessions
// stays within SESSION_TRIPLE_BUDGET, minus SESSION_TRIPLE_RESERVE for every session place still free, so that whoever arrives later
// can always run the examples (the biggest has 103 triples). The first session may take most of it, the others get what is left.
// 0 = no budget. A value that is not a number >= 0 is the default. The shared /dec and the 1.0 have no limit.
// Default 2950: the total that keeps 25 % of a 256 MB heap free with 4 places, in the distributions one big session,
// one big and three of 150, four equal, with data in six worlds (measured on Fuseki 5.1.0 with the DEC reasoner).
const DEFAULT_SESSION_TRIPLE_BUDGET = 2950;
const DEFAULT_SESSION_TRIPLE_RESERVE = 150;
const nonNegativeInt = (value, fallback) => {
	const n = Number.parseInt(value, 10);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const SESSION_TRIPLE_BUDGET = (() => {
	const n = nonNegativeInt(process.env.SESSION_TRIPLE_BUDGET, DEFAULT_SESSION_TRIPLE_BUDGET);
	return n === 0 ? Infinity : n;
})();
const SESSION_TRIPLE_RESERVE = nonNegativeInt(process.env.SESSION_TRIPLE_RESERVE, DEFAULT_SESSION_TRIPLE_RESERVE);
const BODY_LIMIT = '2mb'; // JSON body of a request: enough for the triples of the limit (the default of 100 kb stops a smaller load first)
const RETRY_AFTER_SECONDS = 300;
const COOKIE = 'privateDataset';
const SHARED_DATASET = 'dec'; // the dataset of the engines without per-session datasets (the 1.0), shared by all visitors
const REGISTRIES = {};
for (const engine of Object.values(ENGINES)) {
	if (!engine.perSessionDatasets) continue;
	REGISTRIES[engine.name] = createRegistry({
		engine,
		maxDatasets: MAX_SESSION_DATASETS,
		onForget: (name) => TRIPLES.delete(name), // a removed or lost dataset gives its triples back to the budget
		idleMs: IDLE_MINUTES * 60 * 1000,
		evictMs: EVICT_AFTER_MINUTES * 60 * 1000,
		log: (message) => console.log(`[datasets ${engine.name}] ${message}`),
	});
}

const app = express();
app.use(express.json({ limit: BODY_LIMIT }));
// A body over the limit: a JSON answer (the Atlas reads JSON), not the HTML page of Express
app.use((error, req, res, next) => {
	if (error && error.type === 'entity.too.large') {
		return res.status(413).json({ error: 'Request too large', message: `The request is larger than ${BODY_LIMIT}.` });
	}
	next(error);
});
app.use(cors({
	origin: '*', // Allow requests from your web page
	credentials: true, // Allow cookies to be included
	exposedHeaders: ['X-Reasoner-Engine', 'X-Dataset-Status'],
}));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

/* ---------------------------------------------------------- */
/*					Fuseki Access						   */
/* ---------------------------------------------------------- */

/**
 * Chooses the engine from the `engine` parameter of the JSON body. No server-side state:
 * only the request decides. Absent = the configured default engine. Unknown value = 400 (the response is sent here).
 * @returns {{name: string, url: string}|null} the engine, or null if the 400 was already sent
 */
function pickEngine(req, res) {
	const requested = req.body?.engine;
	if (requested === undefined || (typeof requested === 'string' && Object.hasOwn(ENGINES, requested))) {
		const engine = ENGINES[requested === undefined ? DEFAULT_ENGINE : requested];
		res.set('X-Reasoner-Engine', engine.name); // tells the client which engine answers
		return engine;
	}
	res.status(400).json({
		error: 'Unknown engine',
		message: `Unknown engine ${JSON.stringify(requested)}: allowed values are "1.0" and "2.0" (default "${DEFAULT_ENGINE}").`,
	});
	return null;
}

/**
 * Prepares the dataset of the request: engines with per-session datasets (the 2.0) get the dataset of the session, created at
 * the first use; the others the shared /dec. Sets X-Dataset-Status (ready, created, recreated) and renews the cookie.
 * If the dataset cannot be provided, sends the answer (503 with Retry-After at the ceiling) and returns null.
 * @returns {Promise<string|null>} the name of the dataset to use
 */
async function prepareDataset(req, res, engine, nestedError = false) {
	const registry = REGISTRIES[engine.name];
	if (!registry) return SHARED_DATASET;
	try {
		const { name, status } = await registry.ensureDataset(req.datasetName);
		res.set('X-Dataset-Status', status);
		res.cookie(COOKIE, name, {
			httpOnly: true,
			maxAge: IDLE_MINUTES * 60 * 1000, // sliding: renewed at every use
			sameSite: 'lax', // Prevent CSRF
			secure: false, // Set to true if using HTTPS
		});
		return name;
	} catch (error) {
		if (error instanceof CapacityError) {
			res.set('Retry-After', String(RETRY_AFTER_SECONDS));
			res.status(503).json({
				error: 'Dataset capacity reached',
				message: `All ${registry.maxDatasets} workspaces are in use. Try again in a few minutes.`,
				engine: engine.name,
			});
		} else if (error instanceof EngineDownError) {
			// same body as an engine that is down at the request itself: /sparql nests it under "error", /update does not
			res.status(503).json(nestedError ? { error: engineDown(engine) } : engineDown(engine));
		} else {
			console.error(error);
			res.status(500).json({ error: 'Dataset not available', message: error.message, engine: engine.name });
		}
		return null;
	}
}

const engineDown = (engine) => ({
	status: 503,
	error: "Connection refused",
	message: `Reasoner ${engine.name} is not responding (${engine.url}). Please check that it is running.`,
	engine: engine.name,
	s: 400
});

async function execRequest(engine, endpoint, payload, datasetName) {
	// The dataset name never comes straight from the client: only a valid session name (or "dec") reaches the address.
	const dataset = engine.perSessionDatasets ? datasetName : SHARED_DATASET;
	if (engine.perSessionDatasets && !isSessionName(dataset)) {
		return { status: 500, error: 'Invalid dataset', message: 'No valid session dataset for this request.', engine: engine.name, s: 500 };
	}
	const uri = `${engine.url}/${dataset}/${endpoint}`;

	try {
		// The parameters (query, update) go form-encoded in the body, as the SPARQL protocol says. In the address (the way of earlier versions)
		// a load of a few thousand triples would not fit in the address that the engine accepts (8 kB by default) and would fail there.
		const response = await axios.post(uri, new URLSearchParams(payload).toString(), {
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		});
		
		let data = typeof response.data == 'string' ? {message: response.data} : response.data ;
		return data;
	} catch (error) {
		if (!error.response) {
			// No answer at all (refused, unreachable, timeout): the chosen engine is down. It may come back restarted, with the
			// datasets empty: the next use asks the engine again instead of trusting the last confirmation.
			if (REGISTRIES[engine.name]) REGISTRIES[engine.name].invalidate(dataset);
			return engineDown(engine);
		}
		if (error.response.status === 404 && REGISTRIES[engine.name]) REGISTRIES[engine.name].invalidate(dataset); // removed elsewhere: check again next time
		return { 
			error: error.message, 
			message: error?.response?.data ,
			engine: engine.name,
			s: error.status
		};
	}
}

/**
 * Adds to the answer the labels and the circles of the counterparts (reasoner 2.0 only; nothing is added for 1.0
 * or when they cannot be read). The rows of the answer are not touched.
 */
async function withCounterparts(engine, datasetName, answer) {
	if (engine.name !== '2.0' || !answer || !answer.results) return answer;
	const counterparts = await readCounterparts((query) => execRequest(engine, 'sparql', { query }, datasetName));
	return counterparts ? { ...answer, counterparts } : answer;
}

/* ---------------------------------------------------------- */
/*				  Middleware to Handle Dataset Name		 */
/* ---------------------------------------------------------- */
// The middleware only reads and validates the cookie: it creates nothing (a dataset is created at the first use, in
// prepareDataset). A value that is not a session name (a hand-written cookie, "dec", "../$/datasets/dec", the old
// "undefined" names) is treated as absent: it never reaches the address of a request.
app.use((req, res, next) => {
	const value = req.cookies[COOKIE];
	req.datasetName = isSessionName(value) ? value : undefined;
	next();
});

/* ---------------------------------------------------------- */
/*					 GET /engines						   */
/* ---------------------------------------------------------- */
// Default engine and labels, never the addresses
app.get('/engines', (req, res) => {
	res.json({
		default: DEFAULT_ENGINE,
		engines: Object.values(ENGINES).map(({ name, label }) => ({ id: name, label })),
	});
});

/* ---------------------------------------------------------- */
/*					 POST /sparql						   */
/* ---------------------------------------------------------- */

app.post('/sparql', async (req, res) => {
	const engine = pickEngine(req, res);
	if (!engine) return;
	const sparqlQuery = req.body.query;
	if (!sparqlQuery) {
		return res.status(400).json({ 
			error: 'Missing SPARQL query in request body',
			message: 'No sparql parameter in request' 
		});
	}

	const dataset = await prepareDataset(req, res, engine, true);
	if (!dataset) return;
	const response = await execRequest(engine, 'sparql', { query: sparqlQuery }, dataset);
	if (response.error) {
		console.error(response);

		return res.status(response.status || 500).json({ error: response });
	}

//	debug(response);
	res.json(await withCounterparts(engine, dataset, response));
});

/* ---------------------------------------------------------- */
/*					 POST /update						   */
/* ---------------------------------------------------------- */

// Explicit triples that each session dataset holds, as far as this viewer knows (counted from the texts it sent): name -> {n, at}.
// Forgotten after IDLE_MINUTES without use (the dataset is removed by then), and on DELETE /dataset.
const TRIPLES = new Map();
function triplesOf(name) {
	const entry = TRIPLES.get(name);
	return entry ? entry.n : 0;
}
function noteTriples(name, n) {
	const now = Date.now();
	for (const [key, entry] of TRIPLES) if (now - entry.at > IDLE_MINUTES * 60 * 1000) TRIPLES.delete(key);
	TRIPLES.set(name, { n, at: now });
}
/**
 * What the session `name` can hold now: the budget minus the triples of the other sessions known to this viewer, minus the reserve
 * for every place that nobody occupies (a session with no entry yet counts as a free place: the reserve is kept for it).
 * `name` is counted as one of the occupied places. @returns {number} Infinity without a budget; never below 0
 */
function allowedFor(name) {
	if (!Number.isFinite(SESSION_TRIPLE_BUDGET)) return Infinity;
	let others = 0;
	let places = 1; // this session
	for (const [key, entry] of TRIPLES) {
		if (key === name) continue;
		others += entry.n;
		places++;
	}
	const free = Math.max(0, MAX_SESSION_DATASETS - places);
	return Math.max(0, SESSION_TRIPLE_BUDGET - others - SESSION_TRIPLE_RESERVE * free);
}
/** 413: the update would take the shared budget over; says how many triples are still available to this session now */
function refuseTooBig(res, engine, added, before, allowed) {
	const fmt = (n) => n.toLocaleString('en-US');
	const available = Math.max(0, allowed - before);
	const detail = before > 0
		? `This update has ${fmt(added)} triples and the dataset already holds ${fmt(before)}.`
		: `This update has ${fmt(added)} triples.`;
	return res.status(413).json({
		error: 'Dataset too large',
		message: `The workspaces share a budget of ${fmt(SESSION_TRIPLE_BUDGET)} triples and ${fmt(available)} are available to you now. ${detail} Nothing was loaded; the dataset is as it was. Send less data.`,
		budget: SESSION_TRIPLE_BUDGET,
		available,
		limit: allowed,
		loaded: added,
		existing: before,
		total: before + added,
		engine: engine.name,
	});
}

app.post('/update', async (req, res) => {
	const engine = pickEngine(req, res);
	if (!engine) return;
	const clearDataset = req.body.clearDataset;
	const sparqlUpdate = req.body.update;

	if (!sparqlUpdate) {
		return res.status(400).json(
			{ 
				error: 'Missing SPARQL update in request body',
				message: 'No update parameter in request' 
			 });
	}

	// Limit of explicit triples (session datasets only): the update is counted from its text BEFORE anything is sent, so a refused
	// update leaves the dataset as it was (also when "clear first" was asked: the CLEAR is not run either).
	const limited = !!REGISTRIES[engine.name] && Number.isFinite(SESSION_TRIPLE_BUDGET);
	const counted = limited ? countUpdateTriples(sparqlUpdate) : null;
	if (limited && !counted.bounded) {
		return res.status(400).json({
			error: 'Update not allowed on a session dataset',
			message: 'A session dataset accepts only INSERT DATA, DELETE DATA, CLEAR and DROP: the size of any other update cannot be checked against the budget of triples.',
			budget: SESSION_TRIPLE_BUDGET,
			engine: engine.name,
		});
	}
	// Refused before a dataset is created (no dataset, no cookie). Here the triples of this session itself are not counted:
	// that is the most it could hold; the exact test comes after the dataset is ready.
	if (limited && counted.added > allowedFor(req.datasetName)) return refuseTooBig(res, engine, counted.added, 0, allowedFor(req.datasetName));

	// Created if missing, then CLEAR ALL, update and read-back: all on the dataset of the session (the shared /dec for the 1.0)
	const dataset = await prepareDataset(req, res, engine);
	if (!dataset) return;

	// Triples already in the dataset: nothing if it is new or emptied first (also by a CLEAR ALL or DROP ALL in the text, whose
	// triples are a bound: what it adds is still counted); otherwise what this viewer knows it holds (an upper bound: DELETE DATA
	// does not lower it). A dataset that the viewer does not know (it was restarted) counts as empty.
	const emptiesAll = limited && /\b(?:CLEAR|DROP)\s+(?:SILENT\s+)?ALL\b/i.test(sparqlUpdate);
	if (limited && res.get('X-Dataset-Status') !== 'ready') TRIPLES.delete(dataset);
	const before = limited && res.get('X-Dataset-Status') === 'ready' && !clearDataset && !emptiesAll ? triplesOf(dataset) : 0;
	const allowed = limited ? allowedFor(dataset) : Infinity;
	if (limited && before + counted.added > allowed) return refuseTooBig(res, engine, counted.added, before, allowed);

	if (clearDataset) {
		const response = await execRequest(engine, 'update', { update: CLEAR_ALL }, dataset);
		if (response.error) {
			debug(response)
			return res.status(response.status || 500).json(response);
		}
		if (limited) noteTriples(dataset, 0);
	}

	const response = await execRequest(engine, 'update', { update: sparqlUpdate }, dataset);
	if (response.error) {
		debug(response)
		return res.status(response.status || 500).json(response);
	}
	if (limited) noteTriples(dataset, before + counted.added);

	const secondResponse = await execRequest(engine, 'sparql', { query: FULL_CONTENT }, dataset);
	if (secondResponse.error) {
		debug(secondResponse)
		return res.status(secondResponse.status || 500).json(secondResponse);
	}
	debug(secondResponse);
	res.json(await withCounterparts(engine, dataset, secondResponse));
});

/* ---------------------------------------------------------- */
/*	 DELETE /dataset (the dataset of the session, 2.0 engine)	*/
/* ---------------------------------------------------------- */

// Deletes the dataset of the session through the Fuseki administration API (DELETE /$/datasets/<name>) and the cookie.
// Idempotent: no cookie, or a dataset already gone, is "nothing deleted" with status 200. The 1.0 has no dataset of the
// session (it uses the shared /dec, never deleted). Only a valid session name reaches the engine: "dec" never does.
app.delete('/dataset', async (req, res) => {
	const datasetName = req.datasetName;
	let deleted = false;
	if (datasetName) {
		for (const [engineName, registry] of Object.entries(REGISTRIES)) {
			try {
				deleted = (await registry.deleteDataset(datasetName)) || deleted;
			} catch (error) {
				if (error instanceof EngineDownError) return res.status(503).json(engineDown(ENGINES[engineName]));
				console.error(error);
				return res.status(500).json({ error: 'Dataset not deleted', message: error.message, engine: engineName });
			}
		}
	}
	if (datasetName) TRIPLES.delete(datasetName);
	res.clearCookie(COOKIE);
	res.status(200).json({
		message: deleted ? `Dataset ${datasetName} deleted` : 'No dataset for this session: nothing deleted',
		deleted,
	});
});

/* ---------------------------------------------------------- */
/*				  START SERVER							  */
/* ---------------------------------------------------------- */

app.listen(PORT, '0.0.0.0', () => {
	console.log(`Server is running at http://localhost:${PORT}`);
	for (const registry of Object.values(REGISTRIES)) registry.startCleanup(CLEANUP_INTERVAL_MINUTES * 60 * 1000);
});

function debug(message) {
	if (doDebug) {
		console.error('\n\n');
		console.error('==============================');
		console.error(message);
		console.error('==============================');
	}
}
