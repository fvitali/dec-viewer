/**
 * SPDX-License-Identifier: MIT
 * datasetName.js - Generator of unique random dataset names (three words) for the sessions of the DEC Viewer.
 * Copyright (c) 2025 Fabio Vitali
 */
const crypto = require('node:crypto');

// List of common nouns (no duplicates): 99 words, so the valid indexes are 0..98
const commonNouns = [
    "apple", "animal", "basket", "bottle", "bridge", "camera", "castle", "candle", "carpet", "cheese",
    "circle", "client", "coffee", "corner", "cotton", "course", "credit", "desert", "dinner", "driver",
    "engine", "family", "flower", "forest", "friend", "garden", "ground", "handle", "island", "jacket",
    "letter", "market", "member", "minute", "office", "orange", "palace", "parent", "people", "person",
    "pillow", "pocket", "police", "rabbit", "record", "region", "result", "ribbon", "rocket", "school",
    "season", "shadow", "silver", "signal", "soccer", "sponge", "square", "street", "studio", "system",
    "target", "tunnel", "travel", "window", "button", "canvas", "desire", "expert", "fusion", "hunger",
    "lawyer", "moment", "nation", "pencil", "planet", "prince", "prison", "reward", "singer", "speech",
    "stable", "stream", "throne", "ticket", "vessel", "victim", "weapon", "writer", "zodiac", "anchor",
    "beacon", "impact", "jungle", "mythic", "relics", "trophy", "vision", "winter", "wonder"
];
const WORDS = new Set(commonNouns);
const SHAPE = /^[a-z]+-[a-z]+-[a-z]+$/;

/**
 * True if `value` has the shape of a session dataset name: three words of the list joined by hyphens.
 * Anything else (including "dec", the shared dataset, and any value with slashes, dots or "$") is not a session name,
 * so a cookie written by hand can never reach the address of a request.
 * @param {*} value
 * @returns {boolean}
 */
function isSessionName(value) {
	if (typeof value !== 'string' || value.length > 60 || !SHAPE.test(value)) return false;
	return value.split('-').every((word) => WORDS.has(word));
}

/**
 * Draws a name of three distinct words at random (crypto.randomInt, no clock, no hash) that is not in `exclude`.
 * The draw is a first filter only: the creation of the dataset on the reasoner (409 if the name exists) is the reservation.
 * @param {Iterable<string>} [exclude] names in use or recently removed
 * @param {function(number): number} [randomInt] source of random integers in [0, n); crypto.randomInt by default
 * @returns {string} for example "castle-window-ribbon"
 * @throws {Error} if no free name is found after many draws (the excluded set covers nearly the whole space)
 */
function createDatasetName(exclude = [], randomInt = crypto.randomInt) {
	const taken = exclude instanceof Set ? exclude : new Set(exclude);
	for (let attempt = 0; attempt < 1000; attempt++) {
		const picked = [];
		while (picked.length < 3) {
			const word = commonNouns[randomInt(commonNouns.length)];
			if (word !== undefined && !picked.includes(word)) picked.push(word);
		}
		const name = picked.join('-');
		if (!taken.has(name)) return name;
	}
	throw new Error('No free dataset name found');
}

module.exports = createDatasetName;
module.exports.createDatasetName = createDatasetName;
module.exports.isSessionName = isSessionName;
module.exports.WORDS = commonNouns;
