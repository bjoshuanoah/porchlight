// agent-web.js — PORCH-191: the web-access family's pure half — the same
// pure-module discipline the workspace's projection rides (agent-workspace.js):
// no socket, no DOM, no React import — node --test loads it without a loader.
//
// One concern rides this module: the web tool rows of record. The pane's
// generic tool line stays for every tool; a web tool's row names ITS OWN
// call (the activity is named, never narrated): the search's query and its
// result count, the fetch's method/url and its status, the read's page and
// its readable size. Refusals stay the hub's plain language (the pane's
// refusal path, untouched).

/** The web tools whose tool entries carry a named web-call line. */
export const WEB_TOOLS = Object.freeze(["web_search", "web_fetch", "web_read"]);

/**
 * The web-call line of a role: "tool" memory entry whose tool is one of the
 * web family: the call's args (the argument payload of record) name the
 * query/url, and the entry's outcome payload (its `text` JSON — the loop's
 * stream-of-record row) carries the result count / status / size. Every
 * other tool — or a web entry without a nameable argument — returns null
 * and stays the pane's generic tool row.
 * @returns {string | null}
 */
export function webActivityLine(entry) {
	if (entry?.role !== "tool" || !WEB_TOOLS.includes(entry?.tool)) return null;
	let args = entry.args ?? null;
	if (typeof args === "string") {
		try { args = JSON.parse(args); } catch { args = null; }
	}
	if (!args || typeof args !== "object") return null;
	let outcome = null;
	if (typeof entry.text === "string") {
		try { outcome = JSON.parse(entry.text); } catch { outcome = null; }
	}
	switch (entry.tool) {
		case "web_search": {
			if (typeof args.query !== "string" || args.query.trim().length === 0) return null;
			const count = Number.isFinite(outcome?.result?.count) ? outcome.result.count : null;
			return count == null
				? `Searched the web for “${args.query.trim()}”`
				: `Searched the web for “${args.query.trim()}” — ${count} result${count === 1 ? "" : "s"}`;
		}
		case "web_fetch": {
			if (typeof args.url !== "string" || args.url.trim().length === 0) return null;
			const status = Number.isFinite(outcome?.result?.status) ? outcome.result.status : null;
			return status == null
				? `Fetched ${args.url.trim()}`
				: `Fetched ${args.url.trim()} — status ${status}`;
		}
		case "web_read": {
			if (typeof args.url !== "string" || args.url.trim().length === 0) return null;
			const chars = Number.isFinite(outcome?.result?.chars) ? outcome.result.chars : null;
			return chars == null
				? `Read ${args.url.trim()}`
				: `Read ${args.url.trim()} — ${chars} readable characters`;
		}
		default:
			return null;
	}
}
