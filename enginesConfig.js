/**
 * SPDX-License-Identifier: MIT
 * enginesConfig.js - Loads the reasoner engines of the DEC Viewer server from engines.json
 * (default engine, address and shown label of each engine); environment variables win over the file.
 * Copyright (c) 2025 Fabio Vitali
 */
const fs = require('fs');

const IDS = ['1.0', '2.0'];

/**
 * Reads and validates the engines file, then applies the environment overrides.
 * @param {string} file - path of the JSON file
 * @param {Object} env - environment (FUSEKI_URL for 2.0, FUSEKI_URL_V1 for 1.0, DEFAULT_ENGINE, PER_SESSION_DATASETS=true|false for 2.0)
 * @returns {{default: string, engines: Object<string, {name: string, url: string, label: string, perSessionDatasets: boolean}>}}
 * @throws {Error} with a clear message if the file is missing, malformed or inconsistent
 */
function loadEngines(file, env = {}) {
	let data;
	try {
		data = JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch (error) {
		const why = error.code === 'ENOENT' ? 'file not found' : error.message;
		throw new Error(`Cannot read the engines configuration ${file}: ${why}`);
	}
	const bad = (what) => new Error(`Invalid engines configuration ${file}: ${what}`);
	if (!data || typeof data !== 'object' || !data.engines || typeof data.engines !== 'object') {
		throw bad('missing "engines" object');
	}
	const engines = {};
	for (const id of IDS) {
		const e = data.engines[id];
		if (!e || typeof e.url !== 'string' || !/^https?:\/\//.test(e.url)) {
			throw bad(`engine "${id}" needs a "url" starting with http:// or https://`);
		}
		if (typeof e.label !== 'string' || !e.label.trim()) throw bad(`engine "${id}" needs a "label"`);
		if (e.perSessionDatasets !== undefined && typeof e.perSessionDatasets !== 'boolean') {
			throw bad(`engine "${id}": "perSessionDatasets" must be true or false`);
		}
		// perSessionDatasets: the viewer creates one dataset per session on this engine (Fuseki administration API);
		// without it the engine is used through its single shared dataset /dec (the 1.0, and any engine that cannot create datasets)
		engines[id] = { name: id, url: e.url.replace(/\/+$/, ''), label: e.label, perSessionDatasets: e.perSessionDatasets === true };
	}
	if (env.PER_SESSION_DATASETS === 'true' || env.PER_SESSION_DATASETS === 'false') {
		engines['2.0'].perSessionDatasets = env.PER_SESSION_DATASETS === 'true';
	}
	if (env.FUSEKI_URL) engines['2.0'].url = env.FUSEKI_URL.replace(/\/+$/, '');
	if (env.FUSEKI_URL_V1) engines['1.0'].url = env.FUSEKI_URL_V1.replace(/\/+$/, '');

	const fromEnv = Boolean(env.DEFAULT_ENGINE);
	const chosen = fromEnv ? env.DEFAULT_ENGINE : data.default;
	if (!IDS.includes(chosen)) {
		throw bad(`${fromEnv ? 'DEFAULT_ENGINE' : '"default"'} is ${JSON.stringify(chosen)}, it must be "1.0" or "2.0"`);
	}
	return { default: chosen, engines };
}

module.exports = { loadEngines };
