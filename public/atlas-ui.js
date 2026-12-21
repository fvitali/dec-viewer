/**
 * SPDX-License-Identifier: MIT
 * atlas-ui.js - Interface behaviour of the Atlas page of the DEC Viewer: popovers and controls of the floating bar.
 * Copyright (c) 2025 Fabio Vitali
 */
(function () {
	"use strict";
	/* popover of Show and Hide, anchored to the floating bar of the result */
	const btn = document.getElementById("displayButton"), pop = document.getElementById("displayPop");
	function set(open) { pop.hidden = !open; btn.setAttribute("aria-expanded", open ? "true" : "false"); }
	btn.addEventListener("click", () => set(pop.hidden));
	document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !pop.hidden) { set(false); btn.focus(); } });
	document.addEventListener("click", (e) => { if (!pop.hidden && !e.target.closest(".floater-bar")) set(false); });
	/* accordion: opening a chapter closes the other chapters; opening a group of the examples closes its sibling groups of the same level (parents are never closed) */
	document.addEventListener("toggle", (e) => {
		const d = e.target;
		if (!d.open || !d.matches || !d.matches("details.chapter, details.node") || !d.parentElement) return;
		for (const s of d.parentElement.children) if (s !== d && s.matches("details." + (d.classList.contains("chapter") ? "chapter" : "node")) && s.open) s.open = false;
	}, true);
	/* Edit and the links that need a chapter: open it first (capture phase, before the focus of the editor) */
	document.addEventListener("click", (e) => {
		const b = e.target.closest && e.target.closest('[data-act="edit"]');
		if (b) document.getElementById("act-data").open = true;
	}, true);
})();
