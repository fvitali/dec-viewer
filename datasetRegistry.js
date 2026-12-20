/**
 * SPDX-License-Identifier: MIT
 * datasetRegistry.js - One DEC dataset per session of the DEC Viewer:
 * creation on first use through the Fuseki administration API (POST /$/datasets), unique names, cleanup of the datasets
 * that nobody uses, ceiling on their number, deletion.
 *
 * The truth about which datasets exist is the engine (GET /$/datasets), not a table of the viewer: two viewers
 * can serve the same engine. The viewer keeps only a few things in memory: when it last saw each dataset, the request
 * counters read at the last cleanup, and the names removed less than an hour ago (not drawn again).
 *
 * Every point that depends on how Fuseki 5.1.0 answers was verified on a real Fuseki 5.1.0 with the DEC reasoner 2.0:
 * the format of the creation request, the answers 409 and 404, the counters of /$/stats. Each is in one small
 * function, so a change of Fuseki touches one place. What the real Fuseki does is written in the comment of each function.
 * Copyright (c) 2025 Fabio Vitali
 */
const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');
const createDatasetName = require('./datasetName.js');
const { isSessionName } = createDatasetName;

const MINUTE = 60 * 1000;
const NAME_PLACEHOLDER = '@NAME@';
const MAX_NAME_DRAWS = 10; // creations tried with a new name after a 409 before giving up

/** The ceiling of session datasets is reached and none is idle long enough to be removed. */
class CapacityError extends Error {
	constructor(max) {
		super(`All ${max} workspaces are in use`);
		this.code = 'CAPACITY';
		this.max = max;
	}
}
/** The engine did not answer at all (refused, unreachable, timeout). */
class EngineDownError extends Error {
	constructor(message) {
		super(message);
		this.code = 'ENGINE_DOWN';
	}
}
/** The engine answered with a status the registry does not expect. */
class AdminError extends Error {
	constructor(what, status) {
		super(`${what}: the engine answered ${status}`);
		this.code = 'ADMIN';
		this.status = status;
	}
}

/**
 * Minimal HTTP client of the registry: never throws on an HTTP status, throws EngineDownError when there is no answer.
 * Tests pass their own object with the same three methods.
 * @param {number} [timeout] ms
 */
function axiosHttp(timeout = 20000) {
	const call = async (method, url, data, headers) => {
		try {
			const r = await axios.request({ method, url, data, headers, timeout, validateStatus: () => true });
			return { status: r.status, data: r.data };
		} catch (error) {
			throw new EngineDownError(error.message);
		}
	};
	return {
		get: (url) => call('get', url),
		post: (url, body, headers) => call('post', url, body, headers),
		delete: (url) => call('delete', url),
	};
}

/** Reads the description of the session dataset (session-dataset.ttl) once. */
function loadTemplate(file = path.join(__dirname, 'session-dataset.ttl')) {
	const text = fs.readFileSync(file, 'utf8');
	if (!text.includes(NAME_PLACEHOLDER)) throw new Error(`${file} has no ${NAME_PLACEHOLDER} placeholder`);
	return text;
}

/**
 * Names of the datasets in the answer of GET /$/datasets. Verified on Fuseki 5.1.0 (V1): {"datasets":[{"ds.name":"/dec",
 * "ds.state":true,"ds.services":[...]}, {"ds.name":"/castle-window-ribbon", ...}]}, the configured dataset first, then the
 * ones created later, in order of creation.
 */
function namesOf(data) {
	const list = data && Array.isArray(data.datasets) ? data.datasets : [];
	return list.map((d) => String(d['ds.name'] ?? '').replace(/^\/+/, '')).filter(Boolean);
}

/**
 * Number of requests served by the endpoints of a dataset, from GET /$/stats/{name}: the sum of the "Requests" counters of
 * its endpoints. Verified on Fuseki 5.1.0 (V1): the administration calls (GET /$/datasets, /$/datasets/{name}, /$/stats) are
 * not counted; every request to sparql, update, get and data is, the rejected ones too (a malformed query counts in
 * "Requests" and in "RequestsBad"); the counter of a dataset created again starts from 0. Answer:
 * {"datasets":{"/name":{"Requests":n,"RequestsGood":n,"RequestsBad":n,"endpoints":{"sparql":{"Requests":n,...},"update":{...},
 * "get":{...},"data":{...}}}}}. The "Requests" of the dataset is the sum of the ones of its endpoints, so either does.
 * @returns {number|null} null if the answer has no usable counter
 */
function requestsOf(data, name) {
	if (!data || typeof data !== 'object') return null;
	const all = data.datasets && typeof data.datasets === 'object' ? data.datasets : null;
	const node = all ? (all['/' + name] ?? all[name] ?? Object.values(all)[0]) : data;
	if (!node || typeof node !== 'object') return null;
	if (node.endpoints && typeof node.endpoints === 'object') {
		return Object.values(node.endpoints).reduce((sum, e) => sum + (Number(e && e.Requests) || 0), 0);
	}
	return typeof node.Requests === 'number' ? node.Requests : null;
}

/**
 * The registry of the session datasets of one engine.
 * @param {Object} options
 * @param {{name: string, url: string}} options.engine
 * @param {{get: Function, post: Function, delete: Function}} [options.http]
 * @param {function(): number} [options.now] clock in ms (a fake one in the tests)
 * @param {function(number): number} [options.randomInt]
 * @param {number} [options.maxDatasets] ceiling of session datasets (MAX_SESSION_DATASETS), 4
 * @param {number} [options.idleMs] inactivity after which a dataset is removed (IDLE_MINUTES), 60 minutes
 * @param {number} [options.evictMs] inactivity after which a dataset can be removed early when the ceiling is reached
 *   (EVICT_AFTER_MINUTES), 10 minutes
 * @param {number} [options.verifyMs] how long the existence of a dataset is trusted without asking the engine, 60 s
 * @param {number} [options.startMs] how long the start time of the engine is trusted, to notice a restart (GET /$/server), 5 s
 * @param {number} [options.retiredMs] how long a removed name is not drawn again, 60 minutes
 * @param {string} [options.template] description of the dataset with @NAME@ (session-dataset.ttl by default)
 * @param {function(string): void} [options.onForget] called with the name of a dataset removed, or lost in a restart of the engine
 * @param {function(string): void} [options.log]
 */
function createRegistry(options) {
	const engine = options.engine;
	const http = options.http || axiosHttp();
	const now = options.now || Date.now;
	const randomInt = options.randomInt;
	const max = options.maxDatasets ?? 4;
	const idleMs = options.idleMs ?? 60 * MINUTE;
	const evictMs = options.evictMs ?? 10 * MINUTE;
	const verifyMs = options.verifyMs ?? 60 * 1000;
	const startMs = options.startMs ?? 5 * 1000;
	const retiredMs = options.retiredMs ?? 60 * MINUTE;
	const template = options.template ?? loadTemplate();
	const log = options.log || (() => {});
	const base = `${engine.url}/$/datasets`;

	const known = new Map(); // name -> when the engine last confirmed it
	const activity = new Map(); // name -> { count: requests at the last reading, since: when the count last changed }
	const retired = new Map(); // name -> until when it is not drawn again
	const lost = new Map(); // name -> until when: known before a restart of the engine, so now empty
	let engineStart = null; // startDateTime of the engine at the last reading of GET /$/server
	let startReadAt = -Infinity; // when GET /$/server was last asked
	const pending = new Map(); // name -> promise of an ensureDataset in progress for that name
	let lock = Promise.resolve(); // creations are one at a time, so that the count against the ceiling is exact

	const withLock = (fn) => {
		const run = lock.then(fn, fn);
		lock = run.catch(() => {});
		return run;
	};
	const retiredNames = () => {
		const t = now();
		for (const [name, until] of retired) if (until <= t) retired.delete(name);
		return [...retired.keys()];
	};
	const forget = (name) => {
		known.delete(name);
		activity.delete(name);
		if (options.onForget) options.onForget(name);
	};

	/**
	 * The start time of the engine, from GET /$/server (Fuseki 5.1.0: {"version","startDateTime","uptime","datasets"}); the
	 * value is only compared, never parsed. An accessory reading: if it fails, the restart is not noticed this time, and the
	 * failure is logged but does not fail the operation that asked.
	 * @returns {Promise<string|null>}
	 */
	async function readStart() {
		startReadAt = now();
		try {
			const r = await http.get(`${engine.url}/$/server`);
			const start = r.status === 200 && r.data ? r.data.startDateTime : null;
			if (typeof start === 'string' && start) return start;
			log(`start time of the engine not read: GET /$/server answered ${r.status}`);
		} catch (error) {
			log(`start time of the engine not read: ${error.message}`);
		}
		return null;
	}
	/**
	 * Notices a restart of the engine. The datasets of the sessions are in memory: Fuseki reopens from its configuration folder
	 * the ones that were not deleted, but empty, and they answer as if nothing had happened. So when the start time differs from
	 * the one seen before, every dataset this viewer knew is lost: it is forgotten and remembered in `lost`, so that its next use
	 * is "recreated" (the notice of the Atlas). The reopened datasets that nobody has used since the restart (request counter 0)
	 * are removed at once, except `keep`; the ones used since stay and age out as usual. The first reading only records the
	 * start time: a viewer that starts after the engine cannot tell. Always inside the lock. "dec" is never touched.
	 */
	async function checkRestart(keep) {
		const start = await readStart();
		if (!start || start === engineStart) return;
		const before = engineStart;
		engineStart = start;
		if (before === null) return;
		const until = now() + idleMs; // the cookie of a lost dataset lives as long as the idle time
		for (const name of new Set([...known.keys(), ...activity.keys()])) { lost.set(name, until); forget(name); }
		log(`the engine restarted (start ${before} -> ${start}): its datasets are empty, ${lost.size} lost`);
		try {
			const sessions = (await listNames()).filter(isSessionName);
			await refreshActivity(sessions);
			for (const name of sessions) {
				if (name === keep || activity.get(name)?.count !== 0) continue;
				if (await remove(name)) log(`restart: removed the empty dataset ${name}`);
			}
		} catch (error) {
			log(`restart: reopened datasets not cleaned: ${error.message}`);
		}
	}
	/** True once if the dataset was lost in a restart of the engine and its cookie is still alive. */
	function takeLost(name) {
		const until = lost.get(name);
		lost.delete(name);
		return until !== undefined && until > now();
	}

	/** All the datasets of the engine. */
	async function listNames() {
		const r = await http.get(base);
		if (r.status !== 200) throw new AdminError('Cannot list the datasets', r.status);
		return namesOf(r.data);
	}
	/**
	 * True if the dataset exists: 200 yes (the answer is the description of the dataset, not a list), 404 no ("Not found:
	 * dataset /name", text/plain). Verified on Fuseki 5.1.0 (V1). A dataset that Fuseki reloaded from its configuration
	 * folder after a restart exists, but it is empty.
	 */
	async function exists(name) {
		const r = await http.get(`${base}/${name}`);
		if (r.status === 200) return true;
		if (r.status === 404) return false;
		throw new AdminError(`Cannot check dataset ${name}`, r.status);
	}
	/**
	 * Creates the dataset with that name. The request is the reservation of the name: 409 = it exists.
	 * Verified on Fuseki 5.1.0 (V1): the description as the body with Content-Type text/turtle is accepted (200, empty body,
	 * 10-20 ms, the dataset is open and works at once; "ja:loadClass" in the description is enough, the reasoner jar being on
	 * the classpath); a multipart upload (field "file") is also accepted. A name already registered answers 409 ("Name
	 * already registered /name", text/plain), also "dec"; with 12 parallel requests for one name one gets 200 and eleven 409.
	 * Fuseki writes the description in its configuration folder and, after a restart, opens it again (empty: the data are in
	 * memory); DELETE removes the file.
	 * @returns {Promise<'created'|'exists'>}
	 */
	async function createNamed(name) {
		const r = await http.post(base, template.replaceAll(NAME_PLACEHOLDER, name), { 'Content-Type': 'text/turtle' });
		if (r.status >= 200 && r.status < 300) {
			const t = now();
			known.set(name, t);
			activity.set(name, { count: null, since: t });
			return 'created';
		}
		if (r.status === 409) return 'exists';
		throw new AdminError(`Cannot create dataset ${name}`, r.status);
	}
	/** Reads the counters of the given datasets and updates `activity`: a changed count restarts the idle time. */
	async function refreshActivity(names) {
		await Promise.all(names.map(async (name) => {
			let count = null;
			try {
				const r = await http.get(`${engine.url}/$/stats/${name}`);
				if (r.status === 200) count = requestsOf(r.data, name);
			} catch (error) {
				log(`stats of ${name} not read: ${error.message}`);
			}
			const t = now();
			const before = activity.get(name);
			if (!before || before.count !== count) activity.set(name, { count, since: t });
		}));
		for (const name of [...activity.keys()]) if (!names.includes(name)) activity.delete(name);
	}
	/** Removes the dataset; 404 = it was already gone. @returns {Promise<boolean>} true if the engine removed it */
	async function remove(name) {
		if (!isSessionName(name)) throw new Error(`Refusing to remove "${name}": not a session dataset`);
		const r = await http.delete(`${base}/${name}`);
		forget(name);
		retired.set(name, now() + retiredMs);
		if (r.status === 404) return false;
		if (r.status >= 200 && r.status < 300) return true;
		throw new AdminError(`Cannot remove dataset ${name}`, r.status);
	}
	/** Below the ceiling, or makes room by removing the longest idle dataset (idle for at least evictMs); else CapacityError. */
	async function makeRoom(listed) {
		let sessions = listed.filter(isSessionName);
		if (sessions.length < max) return;
		await refreshActivity(sessions);
		while (sessions.length >= max) {
			const t = now();
			const idle = sessions
				.map((name) => ({ name, since: activity.get(name)?.since ?? t }))
				.filter((d) => t - d.since >= evictMs)
				.sort((a, b) => a.since - b.since);
			if (!idle.length) throw new CapacityError(max);
			log(`ceiling of ${max} reached: removing ${idle[0].name}, idle for ${Math.round((t - idle[0].since) / MINUTE)} minutes`);
			await remove(idle[0].name);
			sessions = sessions.filter((n) => n !== idle[0].name);
		}
	}
	/** A new dataset with a name drawn at random and not in use. */
	function createNew() {
		return withLock(async () => {
			await checkRestart();
			const listed = await listNames();
			await makeRoom(listed);
			const taken = new Set([...listed, ...retiredNames()]);
			for (let i = 0; i < MAX_NAME_DRAWS; i++) {
				const name = createDatasetName(taken, randomInt);
				if ((await createNamed(name)) === 'created') return { name, status: 'created' };
				taken.add(name); // 409: somebody else took it between the list and the creation
			}
			throw new AdminError('Cannot find a free dataset name', 409);
		});
	}
	/** The dataset named in the cookie: it exists, or it is created again (empty) with that same name. */
	function ensureNamed(name) {
		return withLock(async () => {
			await checkRestart(name);
			const lostInRestart = takeLost(name);
			if (await exists(name)) {
				known.set(name, now());
				if (!activity.has(name)) activity.set(name, { count: null, since: now() });
				// reopened by the restarted engine: it exists, but its data are gone
				return { name, status: lostInRestart ? 'recreated' : 'ready' };
			}
			await makeRoom(await listNames());
			// 409 here means that the dataset appeared in the meantime (another request of the same browser): fine
			const result = await createNamed(name);
			if (result === 'exists') known.set(name, now());
			return { name, status: result === 'created' ? 'recreated' : 'ready' };
		});
	}

	return {
		/**
		 * Makes sure the dataset of the session exists.
		 * @param {string|undefined} name the valid name in the cookie, or undefined for a browser with no dataset
		 * @returns {Promise<{name: string, status: 'ready'|'created'|'recreated'}>}
		 * @throws {CapacityError|EngineDownError|AdminError}
		 */
		async ensureDataset(name) {
			let result;
			// A restart of the engine empties every dataset at once: the start time is read at least every startMs, so that a
			// dataset confirmed less than verifyMs ago is not trusted across a restart. If it changed, `known` is emptied here.
			if (name && known.has(name) && now() - startReadAt >= startMs) await withLock(() => checkRestart());
			const seen = name ? known.get(name) : undefined;
			if (!name) {
				result = await createNew();
			} else if (seen !== undefined && now() - seen < verifyMs) {
				result = { name, status: 'ready' };
			} else {
				if (!pending.has(name)) pending.set(name, ensureNamed(name).finally(() => pending.delete(name)));
				result = await pending.get(name);
			}
			// A use seen by this viewer counts as activity even if the counters of the engine cannot be read (the real ones
			// work, V1, but the other viewer could be the only one using the engine and this one must not remove at once)
			const entry = activity.get(result.name);
			activity.set(result.name, { count: entry ? entry.count : null, since: now() });
			return result;
		},
		/** The engine said 404 for a dataset thought to exist (removed by the other viewer): ask again next time. */
		invalidate: (name) => known.delete(name),
		/**
		 * Deletes the dataset of the session. Idempotent: a dataset that is not there is not an error.
		 * @returns {Promise<boolean>} true if it was removed now
		 */
		deleteDataset: remove,
		/**
		 * One round of cleanup: removes the session datasets whose request counters did not change for idleMs.
		 * Only names with the session shape are looked at: "dec" is never touched.
		 * @returns {Promise<string[]>} removed names
		 */
		async cleanupOnce() {
			const removed = [];
			let sessions;
			try {
				await withLock(() => checkRestart());
				sessions =(await listNames()).filter(isSessionName);
			} catch (error) {
				log(`cleanup skipped: ${error.message}`);
				return removed;
			}
			for (const name of [...known.keys()]) if (!sessions.includes(name)) forget(name);
			await refreshActivity(sessions);
			const t = now();
			for (const name of sessions) {
				if (t - activity.get(name).since < idleMs) continue;
				try {
					if (await remove(name)) removed.push(name);
				} catch (error) {
					log(`cleanup: ${name} not removed: ${error.message}`);
				}
			}
			if (removed.length) log(`cleanup: removed ${removed.join(', ')}`);
			return removed;
		},
		/** Starts the cleanup loop. @returns {function(): void} stop */
		startCleanup(intervalMs = 5 * MINUTE) {
			const timer = setInterval(() => { this.cleanupOnce().catch((e) => log(`cleanup failed: ${e.message}`)); }, intervalMs);
			timer.unref();
			return () => clearInterval(timer);
		},
		get maxDatasets() { return max; },
	};
}

module.exports = { createRegistry, axiosHttp, loadTemplate, namesOf, requestsOf, CapacityError, EngineDownError, AdminError };
