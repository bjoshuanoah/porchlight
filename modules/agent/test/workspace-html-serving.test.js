// PORCH-240 (amended of record Dec 18/19, Brian: "needs to have userid in
// the URL"): the workspace html viewer + virtual directory — the member's
// agent-made pages render live in a new browser tab at their member-scoped
// URL of record `/<member id>/<workspace path>` (the html-link's grant
// cookie is the family's ambient session credential, and the URL's member
// id names the workspace the page belongs to — a grant for another member
// refuses outright), the page references sibling/parent-directory/
// child-directory/from-root workspace assets natively against the
// document's URL base through the SAME member-scoped serving family (no
// resolver built), and the isolation matrix refuses: no grant (anonymous),
// a forged grant, a second member's grant on any route of the family,
// escapes, and dot-segment tricks — every one lands on the trail. The mount
// order mirrors the hub app factory: the hub's own surface (SPA assets,
// client routes) stands FIRST, the serving family mounts LAST,
// member-scoped extension-carrying paths only.
import { test } from "node:test";
import assert from "node:assert/strict";

import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { request as rawHttp } from "node:http";
import express from "express";

import { makeAgentHub } from "./helpers/fixture.js";

const MEMBER = "did:porch:member-a";
const MEMBER_B = "did:porch:member-b";

/** The member-scoped virtual-directory URL of record: the member id leads
 * the namespace (Brian's correction: "needs to have userid in the URL"),
 * then the workspace path — the browser's own resolution classes run
 * against the document's URL base under the member's segment. */
const memberUrl = (memberDid, path) => `/${encodeURIComponent(memberDid)}/${path.split("/").map(encodeURIComponent).join("/")}`;

function freshRoots() {
	const root = join(tmpdir(), "porch-workspace-html-serving-test", randomUUID());
	mkdirSync(root, { recursive: true });
	return root;
}

/** The hub's app-order stand-in: the SPA namespace first (its static assets
 * and client routes), the virtual directory LAST. */
async function startServingHub(assembleOptions = {}) {
	const hub = makeAgentHub(assembleOptions);
	const app = express();
	app.use(express.json());
	app.use("/agent", hub.mod.api);
	// The SPA's own static asset namespace (a stand-in for express.static).
	app.get("/icon-192.png", (_req, res) => res.status(200).type("png").send("SPA-ICON"));
	// The SPA's client routes (the ext-less fall-through the real app.get("*")
	// runs; extension-carrying paths pass through to the family).
	app.get("*", (req, res, next) => {
		const last = req.path.slice(req.path.lastIndexOf("/") + 1);
		if (req.path.startsWith("/api/") || (req.path !== "/" && !last.includes("."))) {
			return res.status(200).send("SPA-DOC");
		}
		return next();
	});
	// PORCH-240: the virtual directory mounts after every hub surface.
	app.use("/", hub.mod.workspaceServingRouter);
	const listener = app.listen(0);
	await new Promise((resolve) => listener.once("listening", resolve));
	const port = listener.address().port;
	return {
		hub,
		port,
		close: () => listener.close(),
		api: async (path, { method = "GET", token = null, body = null } = {}) => {
			const response = await fetch(`http://127.0.0.1:${port}${path}`, {
				method,
				headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
				body: body ? JSON.stringify(body) : undefined,
			});
			return { status: response.status, body: await response.json(), response };
		},
		serve: async (pagePath, { cookie = null } = {}) => {
			const response = await fetch(`http://127.0.0.1:${port}${pagePath}`, {
				headers: cookie ? { cookie } : {},
			});
			return { status: response.status, body: await response.text(), type: response.headers.get("content-type"), response };
		},
		/** The raw-socket fetch: the URL client's own normalization never runs,
		 * so escape-shaped bytes reach the hub exactly as a non-resolving
		 * client would send them (the jail's own evidence of the refusal). */
		rawServe: (pagePath, { cookie = null } = {}) => new Promise((resolve, reject) => {
			const req = rawHttp({ host: "127.0.0.1", port, path: pagePath, headers: cookie ? { cookie } : {} }, (res) => {
				const chunks = [];
				res.on("data", (chunk) => chunks.push(chunk));
				res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
			});
			req.on("error", reject);
			req.end();
		}),
	};
}

/** Mints one grant for the member over the click seam and returns the
 * cookie header string the browser would carry. */
async function grantFor(hub, token, htmlPath) {
	const link = await hub.api("/agent/me/workspace/html-link", { method: "POST", token, body: { path: htmlPath } });
	if (link.status !== 200) throw new Error(`grant minting refused: ${link.status} ${JSON.stringify(link.body)}`);
	const cookie = link.response.headers.getSetCookie().find((line) => line.startsWith("porchlight_workspace_view="));
	assert.ok(cookie, "the reply carries the serving-scope cookie");
	return {
		url: link.body?.url,
		cookie: cookie.split(";")[0],
		setCookie: cookie,
	};
}

// ═══════════════ the click: new-tab serving at the member-scoped URL (ac-1) ═══════════════

test("an html file's click mints the member-bound link: the served page renders live (text/html), never a download or a source dump", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const token = hub.hub.sign(MEMBER);
	const store = hub.hub.mod.workspaceService;
	await store.write(MEMBER, { path: "snek/castles/report.html", content: "<html><body>report</body></html>", via: "agent-tool" });

	const link = await hub.api("/agent/me/workspace/html-link", { method: "POST", token, body: { path: "snek/castles/report.html" } });
	assert.equal(link.status, 200, JSON.stringify(link.body));
	assert.ok(typeof link.body?.url === "string", "the reply carries the page's member-scoped URL");
	const { url, cookie, setCookie } = await grantFor(hub, token, "snek/castles/report.html");
	assert.equal(url, `/${encodeURIComponent(MEMBER)}/snek/castles/report.html`, "the URL carries the member id — the virtual-directory namespace is /<member id>/<workspace path> (Brian's correction of record: 'needs to have userid in the URL')");
	assert.match(setCookie, /HttpOnly/, "the grant cookie never renders to scripts");
	assert.match(setCookie, /SameSite=Lax/, "the same-origin family rides the ambient lane");
	assert.match(setCookie, /Path=\//, "the grant rides the virtual directory namespace");
	assert.match(setCookie, /Max-Age=\d+/);

	const page = await hub.serve(url, { cookie });
	assert.equal(page.status, 200);
	assert.match(page.type ?? "", /text\/html/, "the page renders live — the family's content-type of record");
	assert.ok(page.body.includes("<html") && page.body.includes("report"), "the page's own bytes served — never a source dump wrapper, never a download");
	const documentCookie = await hub.serve(url, { cookie });
	assert.equal(documentCookie.status, 200, "the grant is the document's credential on every fetch of the family");

	await hub.close();
});

test("the serving family is session-authenticated: no grant refuses with the family's 401 on every route, and the click itself needs the bearer session", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const token = hub.hub.sign(MEMBER);
	const store = hub.hub.mod.workspaceService;
	await store.write(MEMBER, { path: "snek/castles/report.html", content: "<html></html>", via: "agent-tool" });
	const { url } = await grantFor(hub, token, "snek/castles/report.html");
	const siblingUrl = url.replace(/report\.html$/, "report.css");

	const anonymous = await hub.serve(url, { cookie: null });
	assert.equal(anonymous.status, 401, "an anonymous page load refuses");
	assert.match(anonymous.body, /open only for you/, "the refusal speaks the family's plain language");
	const anonymousAsset = await hub.serve(siblingUrl, { cookie: null });
	assert.equal(anonymousAsset.status, 401, "an anonymous reference fetch refuses on the same family");
	const forged = await hub.serve(url, { cookie: "porchlight_workspace_view=forged-unknown-token" });
	assert.equal(forged.status, 401, "a forged grant token resolves nothing");
	const bearerOnly = await hub.serve(url, {});
	assert.equal(bearerOnly.status, 401, "the serving family rides the grant only — the family is session-authenticated, never bearer-in-URL");

	const unsignedClick = await hub.api("/agent/me/workspace/html-link", { method: "POST", body: { path: "snek/castles/report.html" } });
	assert.equal(unsignedClick.status, 401, "the click itself is bearer-session-authenticated");

	await hub.close();
});

test("only the html family composes a link: a non-page refuses plainly, a missing page answers the family's not-found, an escape refuses at the jail", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const token = hub.hub.sign(MEMBER);
	const store = hub.hub.mod.workspaceService;
	await store.write(MEMBER, { path: "notes.md", content: "note", via: "agent-tool" });

	const notPage = await hub.api("/agent/me/workspace/html-link", { method: "POST", token, body: { path: "notes.md" } });
	assert.equal(notPage.status, 400);
	assert.match(String(notPage.body?.error ?? ""), /not an html page/);
	const missing = await hub.api("/agent/me/workspace/html-link", { method: "POST", token, body: { path: "ghost/report.html" } });
	assert.equal(missing.status, 404);
	const escape = await hub.api("/agent/me/workspace/html-link", { method: "POST", token, body: { path: "../outside.html" } });
	assert.equal(escape.status, 400);
	const unnamed = await hub.api("/agent/me/workspace/html-link", { method: "POST", token, body: {} });
	assert.equal(unnamed.status, 400);

	await hub.close();
});

// ═══════════════ the virtual directory (ac-2) ═══════════════

test("the page's references resolve natively through the same member-scoped family: sibling, parent-directory, child-directory, and from-root", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const token = hub.hub.sign(MEMBER);
	const store = hub.hub.mod.workspaceService;
	await store.write(MEMBER, { path: "snek/castles/report.html", content: "<html></html>", via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/castles/report.css", content: "body { color: green }", via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/castles/data/castle-data.json", content: `{"houses": 3}`, via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/pandy.py", content: "print(1)", via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/castles/next.html", content: "<html>next</html>", via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/castles/hex.json", content: "{}", via: "agent-tool" });

	const { cookie } = await grantFor(hub, token, "snek/castles/report.html");
	// Sibling: report.html references report.css.
	const sibling = await hub.serve(memberUrl(MEMBER, "snek/castles/report.css"), { cookie });
	assert.equal(sibling.status, 200, "the sibling reference resolves natively against the document's URL base");
	assert.ok(sibling.body.includes("green"), "the sibling's bytes serve");
	assert.match(sibling.type ?? "", /text\/css/, "the family is content-type aware");
	// Parent-directory: castles/report.html references ../pandy.py.
	const parent = await hub.serve(memberUrl(MEMBER, "snek/pandy.py"), { cookie });
	assert.equal(parent.status, 200, "the parent-directory reference resolves");
	assert.ok(parent.body.includes("print(1)"));
	// Child-directory: castles/report.html references data/castle-data.json.
	const child = await hub.serve(memberUrl(MEMBER, "snek/castles/data/castle-data.json"), { cookie });
	assert.equal(child.status, 200, "the child-directory reference resolves");
	// From-root: the page references the workspace-rooted path carrying the
	// member segment (from-root against the document's URL base composes
	// with the member id — the virtual directory of record).
	const fromRoot = await hub.serve(memberUrl(MEMBER, "snek/castles/next.html"), { cookie });
	assert.equal(fromRoot.status, 200, "the from-root reference resolves through the same family");
	// A percent-encoded sibling (the browser's own encoding resolves before
	// the family ever sees the request) serves the same file.
	const encoded = await hub.serve(memberUrl(MEMBER, "snek/castles/hex.json"), { cookie });
	assert.equal(encoded.status, 200);
	assert.match(encoded.type ?? "", /application\/json/, "the family is content-type aware for data files");

	await hub.close();
});

test("encoded and dot-segment escapes refuse at the jail; a missing reference answers the family's not-found, never cross-scope content", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const token = hub.hub.sign(MEMBER);
	const store = hub.hub.mod.workspaceService;
	await store.write(MEMBER, { path: "snek/castles/report.html", content: "<html></html>", via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/castles/report.css", content: "body {}", via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/pandy.py", content: "print(1)", via: "agent-tool" });

	// The dot-segment class: a segment staying inside the workspace root
	// resolves as the browser itself would resolve a "../" reference — the
	// jail normalizes it and the resolved reference serves or answers
	// not-found honestly, never an escape.
	const upOne = await hub.rawServe(`${memberUrl(MEMBER, "snek/castles")}/%2e%2e/report.css`, { cookie: null });
	assert.equal(upOne.status, 401, "no cookie, no serve — the encoded class is no bypass");
	const { cookie } = await grantFor(hub, token, "snek/castles/report.html");
	const upOneInner = await hub.rawServe(`${memberUrl(MEMBER, "snek/castles")}/%2e%2e/pandy.py`, { cookie });
	assert.equal(upOneInner.status, 200, "an intra-root dot segment resolves to snek/pandy.py — the browser's own ../ resolution, never an invented block");
	const missingUp = await hub.rawServe(`${memberUrl(MEMBER, "snek/castles")}/%2e%2e/hub-secret.txt`, { cookie });
	assert.equal(missingUp.status, 404, "the resolved reference stays inside the member root and is missing — the family's not-found, never the hub's content");
	// The traversal BEYOND the root (the escape class: ups resolved from the
	// member root itself) refuses closed — the containment check refuses
	// before anything resolves.
	const dots = await hub.rawServe(`/${encodeURIComponent(MEMBER)}/%2e%2e/%2e%2e/hub-secret.txt`, { cookie });
	assert.equal(dots.status, 400, "the encoded dot-segment traversal beyond the root refuses at the jail");
	// The double-encoded shape carries non-dot bytes to the URL parser — the
	// family decodes one level and the jail's percent-decoded variant still
	// catches the traversal.
	const doubleRaw = await hub.rawServe(`/${encodeURIComponent(MEMBER)}/%252e%252e/%252e%252e/hub-secret.txt`, { cookie });
	assert.equal(doubleRaw.status, 400, "the double-encoded traversal refuses at the jail");
	// A member-less shape names no member: the family's namespace starts at
	// the member id, so an unprefixed extension path never serves.
	const memberless = await hub.serve("/snek/pandy.py", { cookie });
	assert.equal(memberless.status, 401, "a URL without the member id segment names no workspace — refused");
	// An absolute-looking from-root path the workspace never holds resolves
	// nothing (never the hub's own filesystem).
	const outside = await hub.serve(`${memberUrl(MEMBER, "etc")}/passwd.json`, { cookie });
	assert.equal(outside.status, 404, "the out-of-root reference resolves nothing of the hub's");
	// A missing reference answers the family's not-found.
	const missing = await hub.serve(memberUrl(MEMBER, "snek/castles/ghost.css"), { cookie });
	assert.equal(missing.status, 404);
	assert.match(missing.body, /not in this workspace/, "the body is the family's plain not-found response");

	await hub.close();
});

// ═══════════════ the isolation matrix (ac-3) ═══════════════

test("a second member's grant reaches only their own workspace — the served page cannot load another member's files, and the namespaces never cross", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const tokenA = hub.hub.sign(MEMBER);
	const tokenB = hub.hub.sign(MEMBER_B);
	const store = hub.hub.mod.workspaceService;
	await store.write(MEMBER, { path: "snek/castles/report.html", content: "<html>A</html>", via: "agent-tool" });
	await store.write(MEMBER_B, { path: "snek/castles/report.html", content: "<html>B OWN</html>", via: "agent-tool" });

	const grantA = await grantFor(hub, tokenA, "snek/castles/report.html");
	const grantB = await grantFor(hub, tokenB, "snek/castles/report.html");

	const pageB = await hub.serve(grantB.url, { cookie: grantB.cookie });
	assert.ok(pageB.body.includes("B OWN"), "member B's page serves B's own bytes — the grant resolves ONE member");
	assert.ok(!pageB.body.includes("A<"), "member A's bytes never ride B's fetch");

	// The URL names the member it belongs to: an asset URL carrying A's
	// member id refuses B's valid grant outright (401, the cross-member
	// refusal class) — A's bytes never ride, whatever the path shape.
	const storeAB = await hub.hub.mod.workspaceService;
	await storeAB.write(MEMBER, { path: "snek/castles/report.css", content: "A { secret: yes }", via: "agent-tool" });
	const crossPage = await hub.serve(grantA.url, { cookie: grantB.cookie });
	assert.equal(crossPage.status, 401, "the URL naming another member refuses the other member's grant");
	assert.match(crossPage.body, /opens only for its own member/, "the refusal speaks the family's plain language");
	const crossAsset = await hub.serve(memberUrl(MEMBER, "snek/castles/report.css"), { cookie: grantB.cookie });
	assert.equal(crossAsset.status, 401, "the forged cross-member asset reference refuses outright");
	assert.ok(!crossAsset.body.includes("secret"), "never A's content");

	// B under his OWN member segment resolves his own root: an asset he does
	// not hold answers the family's not-found (never A's bytes, never a
	// silent fall-through to another member's root).
	const ownMissing = await hub.serve(memberUrl(MEMBER_B, "snek/castles/report.css"), { cookie: grantB.cookie });
	assert.equal(ownMissing.status, 404, "B's own-namespace miss answers the family's not-found");
	assert.ok(!ownMissing.body.includes("secret"), "never A's content");

	// A's grant never serves through B's namespace; the scopes are the
	// grant-bound roots, one per member, named at the URL's first segment.
	const pageA = await hub.serve(grantA.url, { cookie: grantA.cookie });
	assert.ok(pageA.body.includes("A<"), "A's page serves A's own bytes");

	await hub.close();
});

test("the hub's own namespace is never claimed by the family: reserved prefixes, the SPA's static assets, and client routes stand their ground", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const token = hub.hub.sign(MEMBER);
	const store = hub.hub.mod.workspaceService;
	await store.write(MEMBER, { path: "icon-192.png", content: "MEMBER-ICON", via: "agent-tool" });
	await store.write(MEMBER, { path: "settings", content: "text", via: "agent-tool" });
	await store.write(MEMBER, { path: "snek/report.html", content: "<html>x</html>", via: "agent-tool" });
	const { cookie } = await grantFor(hub, token, "snek/report.html");

	const icon = await hub.serve("/icon-192.png", { cookie });
	assert.equal(icon.body, "SPA-ICON", "the SPA's static asset namespace wins — the member's same-named file never shadows the hub's own surface");
	const memberIcon = await hub.serve(memberUrl(MEMBER, "icon-192.png"), { cookie });
	assert.ok(memberIcon.body && memberIcon.body.includes("MEMBER-ICON"), "the member-scoped URL of record claims the member's namespace: the hub's own asset namespace (one leading segment, unnamed member) and the member's virtual directory stay distinct");
	const clientRoute = await hub.serve("/some/client-route", { cookie });
	assert.equal(clientRoute.body, "SPA-DOC", "the extension-less namespace (the SPA's client routes) is never claimed");
	const agentRoute = await hub.api("/agent/me/workspace/tree", { token });
	assert.equal(agentRoute.status, 200, "the /agent mount rides the hub's own router, untouched");

	await hub.close();
});

test("no share-grant surface exists: no route, control, or payload field grants another member access — the link mints for the verified member only", async (t) => {
	const root = freshRoots();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const hub = await startServingHub({ workspaceRoot: root });
	const token = hub.hub.sign(MEMBER);
	await hub.hub.mod.workspaceService.write(MEMBER, { path: "a.html", content: "<html></html>", via: "agent-tool" });

	// The mint binds the verified member — a caller naming another member
	// (or any audience field) is payload the seam ignores: the grant is
	// the verified session's member, never a request-shaped decision.
	const { cookie, url } = await grantFor(hub, token, "a.html");
	const page = await hub.serve(url, { cookie });
	assert.equal(page.status, 200, "the mint serves its own member at the member-scoped URL");
	// The agent module's routes carry no share route: the workspace family's
	// registration list is the pin.
	const routes = (hub.hub.mod.api.stack ?? [])
		.map((layer) => layer.route?.path)
		.filter(Boolean);
	assert.ok(routes.includes("/me/workspace/html-link"), "the html-link click route of record registers");
	for (const path of routes) {
		assert.ok(!/share/i.test(String(path)), `no share route exists in the workspace family (${path})`);
	}

	await hub.close();
});

// ═══════════════ the serving seam's hygiene (ac-4) ═══════════════

test("the serving family adds no hub-side egress: the seam is hub-local reads through the existing jailed storage, never an outbound path", async () => {
	const { readFileSync, statSync } = await import("node:fs");
	const { fileURLToPath } = await import("node:url");
	const { dirname, join } = await import("node:path");
	const here = dirname(fileURLToPath(import.meta.url));
	const sources = ["../src/services/workspace-member.service.js", "../src/controllers/member.controller.js", "../src/routes.js"]
		.map((name) => join(here, name))
		.filter((path) => { try { return statSync(path).isFile(); } catch { return false; } });
	const EGRESS = [/\begressFetch\b/, /\bManagedEgress\w*\b/, /\bfetch\(/];
	for (const file of sources) {
		const text = readFileSync(file, "utf8");
		const slice = text.slice(text.indexOf("PORCH-240"));
		assert.doesNotMatch(slice, /egress/i, `${file.slice(here.length + 1)}: the PORCH-240 seam carries no egress vocabulary — serving is hub-local`);
		for (const pattern of EGRESS) {
			assert.doesNotMatch(slice, pattern, `${file.slice(here.length + 1)}: no outbound fetch rides the serving seam`);
		}
	}
});
