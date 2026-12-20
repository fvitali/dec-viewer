/**
 * fake-fuseki.js - A pretend Fuseki for the tests of the datasets per session: the administration API
 * (/$/datasets, /$/stats) and, per dataset, /<name>/sparql and /<name>/update. No Fuseki, no reasoner: only Node.
 * The formats it answers are the ones of the real Fuseki 5.1.0, verified against a real server:
 * a creation answers 200 with an empty body, 409 and 404 answer plain text,
 * the counters of /$/stats count only the requests to the endpoints (never the administration calls). GET /$/server answers
 * `startDateTime`; `restart()` changes it and empties the counters of every dataset, as the real engine does.
 * `serverReadable = false` makes GET /$/server fail.
 */
const http = require('node:http');

const START = '2026-12-19T08:00:00.000Z';

/**
 * @param {Object} [options]
 * @param {string[]} [options.initial] names of the datasets that exist at the start (besides "dec", always there)
 * @returns {Promise<{url: string, datasets: Map<string, {sparql: number, update: number}>, calls: string[], updates: string[], bodies: string[],
 *   conflicts: number, close: function(): Promise<void>}>} `conflicts`: how many of the next creations answer 409 without creating
 */
async function startFakeFuseki(options = {}) {
	const state = { datasets: new Map(), calls: [], updates: [], bodies: [], conflicts: 0, url: '', startDateTime: START, starts: 0, serverReadable: true };
	for (const name of ['dec', ...(options.initial || [])]) state.datasets.set(name, { sparql: 0, update: 0 });
	// A restart of the real Fuseki: a new startDateTime; the datasets not deleted come back from the configuration
	// folder, all of them (also "dec"), but empty and with the counters of /$/stats from 0.
	state.restart = () => {
		state.starts++;
		state.startDateTime = new Date(Date.parse(START) + state.starts * 60000).toISOString();
		for (const d of state.datasets.values()) { d.sparql = 0; d.update = 0; }
	};

	const json = (res, status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
	// the real Fuseki answers an empty 200 to a creation and a deletion, and plain text to 404 and 409
	const text = (res, status, body = '') => { res.statusCode = status; res.setHeader('Content-Type', 'text/plain'); res.end(body); };
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', (c) => { body += c; });
		req.on('end', () => {
			const url = new URL(req.url, 'http://x');
			state.calls.push(`${req.method} ${url.pathname}`);
			// SPARQL protocol: `update` and `query` come in the address or, form-encoded, in the body (the viewer sends them in the body)
				if (/^application\/x-www-form-urlencoded/.test(req.headers['content-type'] || '') && !url.pathname.startsWith('/$/')) {
					for (const [key, value] of new URLSearchParams(body)) url.searchParams.append(key, value);
				}
				if (url.searchParams.has('update')) state.updates.push(url.searchParams.get('update'));
			const parts = url.pathname.split('/').filter(Boolean);
			if (parts[0] === '$') {
				// Fuseki 5.1.0: {"version","startDateTime","uptime","datasets"}
				if (parts[1] === 'server' && parts.length === 2 && req.method === 'GET') {
					if (!state.serverReadable) return text(res, 500, 'cannot read');
					return json(res, 200, { version: '5.1.0', startDateTime: state.startDateTime, uptime: 1, datasets: [...state.datasets.keys()].map((n) => ({ 'ds.name': '/' + n })) });
				}
				if (parts[1] === 'datasets' && parts.length === 2) {
					if (req.method === 'GET') {
						return json(res, 200, { datasets: [...state.datasets.keys()].map((n) => ({ 'ds.name': '/' + n, 'ds.state': true })) });
					}
					if (req.method === 'POST') {
						state.bodies.push(body);
						const name = /fuseki:name\s+"([^"]+)"/.exec(body)?.[1];
						if (!name) return json(res, 400, { error: 'no name' });
						if (state.conflicts > 0) { state.conflicts--; return text(res, 409, `Name already registered /${name}`); }
						if (state.datasets.has(name)) return text(res, 409, `Name already registered /${name}`);
						state.datasets.set(name, { sparql: 0, update: 0 });
						return text(res, 200);
					}
				}
				if (parts[1] === 'datasets' && parts.length === 3) {
					const name = parts[2];
					if (req.method === 'GET') return state.datasets.has(name) ? json(res, 200, { 'ds.name': '/' + name, 'ds.state': true, 'ds.services': [] }) : text(res, 404, `Not found: dataset /${name}`);
					if (req.method === 'DELETE') {
						if (!state.datasets.has(name)) return text(res, 404, `No such dataset registered: /${name}`);
						state.datasets.delete(name);
						return text(res, 200);
					}
				}
				if (parts[1] === 'stats' && parts.length === 3 && req.method === 'GET') {
					const d = state.datasets.get(parts[2]);
					if (!d) return text(res, 404, `Not found: dataset /${parts[2]}`);
						const endpoint = (n) => ({ Requests: n, RequestsGood: n, RequestsBad: 0 });
					return json(res, 200, { datasets: { ['/' + parts[2]]: { ...endpoint(d.sparql + d.update), endpoints: { get: endpoint(0), data: endpoint(0), sparql: endpoint(d.sparql), update: endpoint(d.update) } } } });
				}
				return json(res, 405, {});
			}
			const d = state.datasets.get(parts[0]);
			if (!d) return json(res, 404, { error: 'no such dataset' });
			if (parts[1] === 'sparql') { d.sparql++; return json(res, 200, { head: { vars: [] }, results: { bindings: [] } }); }
			if (parts[1] === 'update') { d.update++; return json(res, 200, {}); }
			return json(res, 404, {});
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	state.url = `http://127.0.0.1:${server.address().port}`;
	state.close = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
	return state;
}

module.exports = { startFakeFuseki };
