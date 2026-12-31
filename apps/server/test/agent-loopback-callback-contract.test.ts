// agent-loopback-callback-contract.test.ts — PORCH-325 e2e: the REAL
// loopback callback transport (apps/server's connectedProviderLoopback
// Listener, the hub's own transport layer) completes the Big-3 exchange over
// the REAL service and the browser's page is the ONE branded callback
// terminal — identical markup to the hosted callback route's page (both
// origins brand the same, no localhost-only special case) — and the row
// state of record composes with the page's outcome: a landed exchange
// stores the connected row; a declined or foreign callback stores nothing
// and the page names it in plain family language.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { ConnectedProvidersService, connectedProviderCallbackPage } from "@porchlight/agent";
import { connectedProviderLoopbackListener } from "../src/services/agent-connected-loopback.js";

const ACTOR = "did:porch:loopback-admin";

/** The tiny memory collections of record (the service's store seams). */
function memoryCollection() {
	const rows: Array<Record<string, unknown>> = [];
	const find = (query: Record<string, unknown> = {}) => rows.filter((row) => Object.entries(query).every(([key, value]) => row[key] === value));
	return {
		findOne: async (query: Record<string, unknown> = {}) => find(query)[0] ?? null,
		insertOne: async (row: Record<string, unknown>) => {
			rows.push({ _id: row._id ?? randomUUID(), ...row });
			return null;
		},
		updateOne: async (query: Record<string, unknown>, patch: { $set: Record<string, unknown> }) => {
			const row = find(query)[0];
			if (row) Object.assign(row, patch.$set);
			return null;
		},
		deleteOne: async (query: Record<string, unknown>) => {
			const row = find(query)[0];
			if (row) rows.splice(rows.indexOf(row), 1);
			return null;
		},
		find: async (query: Record<string, unknown> = {}) => find(query),
		rows,
	};
}

/** The scripted OAuth wire: .queue answers by order, .calls records. */
function makeWire() {
	const calls: Array<{ url: string }> = [];
	const queue: Array<Record<string, unknown>> = [];
	const wire = Object.assign(
		async (url: string) => {
			calls.push({ url: String(url) });
			const scripted = queue.shift();
			if (!scripted) throw new Error("no script for a hub call");
			return { ok: true, status: 200, json: async () => scripted, text: async () => JSON.stringify(scripted), body: scripted };
		},
		{ queue, calls },
	);
	return wire as typeof wire & typeof fetch;
}

function buildService() {
	const connections = memoryCollection();
	const endpoints = memoryCollection();
	const secrets = memoryCollection();
	const auditRows: Array<{ type: string; outcome?: string }> = [];
	const audit = { record: async (row: { type: string; outcome?: string }) => auditRows.push(row) };
	const wire = makeWire();
	const service = new ConnectedProvidersService(connections as never, audit as never, {
		endpoints: endpoints as never,
		secrets: secrets as never,
		fetchImpl: wire,
		listener: connectedProviderLoopbackListener,
	});
	return { service, connections, wire, auditRows };
}

test("loopback e2e: the real listener completes the exchange and lands the branded success terminal — identical markup to the hosted route, the row composes with the outcome", async () => {
	const { service, connections, wire } = buildService();
	wire.queue.push({ access_token: "openai-access-SECRET", refresh_token: "openai-refresh-SECRET", expires_in: 3600 });
	const started = await service.connect({ actorDid: ACTOR, isAdmin: true, provider: "openai" });
	const state = started && started.authorizeUrl ? new URL(started.authorizeUrl).searchParams.get("state") : null;
	if (typeof state !== "string" || state.length === 0) throw new Error("the connect write minted no flow state");
	const port = Number(new URL(started.callbackAddress).port);
	assert.ok(Number.isInteger(port), `the real listener named its own bound port: ${started.callbackAddress}`);

	const response = await fetch(`${started.callbackAddress}?code=authcode_loopback&state=${encodeURIComponent(state)}`, { headers: { connection: "close" } });
	const page = await response.text();
	assert.equal(response.status, 200);
	assert.equal(page, connectedProviderCallbackPage({ connected: true, label: "OpenAI (Codex)" }),
		"the loopback terminal is the ONE branded page — byte-identical with the hosted route's terminal");
	assert.match(page, /<\/style>/);
	assert.match(page, /Sign-in complete/);
	assert.match(page, /#0B1622/, "the navy brand canvas rides the page, not the white bare shell");
	// The row of record composes with the page's outcome: connected.
	const row = await connections.findOne({ provider: "openai" });
	assert.equal((row as Record<string, unknown> | null)?.state, "connected");
});

test("loopback e2e: a declined authorization renders the branded plain refusal and stores nothing", async () => {
	const { service, connections } = buildService();
	const started = await service.connect({ actorDid: ACTOR, isAdmin: true, provider: "openai" });
	const state = new URL(started.authorizeUrl).searchParams.get("state") ?? "";
	if (state.length === 0) throw new Error("the connect write minted no flow state");
	const response = await fetch(`${started.callbackAddress}?error=access_denied&state=${encodeURIComponent(state)}`, { headers: { connection: "close" } });
	const page = await response.text();
	assert.equal(response.status, 200);
	assert.equal(page, connectedProviderCallbackPage({
		connected: false,
		detail: "The OpenAI (Codex) sign-in was declined — nothing was stored.",
	}));
	assert.match(page, /Sign-in didn&#39;t complete/);
	assert.match(page, /declined/, "the plain-language cause of record renders");
	assert.equal(connections.rows.length, 0, "nothing stored by the refused callback");
});

test("loopback e2e: a foreign callback (a state the hub never minted) renders the branded plain refusal and stores nothing", async () => {
	const { service, connections } = buildService();
	const started = await service.connect({ actorDid: ACTOR, isAdmin: true, provider: "openai" });
	// A state the hub never minted rides the flow's own bound address.
	const foreignState = "z".repeat(48);
	const response = await fetch(`${started.callbackAddress}?code=x&state=${foreignState}`, { headers: { connection: "close" } });
	const page = await response.text();
	assert.equal(response.status, 200);
	assert.match(page, /Sign-in didn&#39;t complete/);
	assert.match(page, /does not match a flow the hub started/, "the plain-language cause of record renders");
	assert.equal(connections.rows.length, 0, "nothing stored by the refused callback");
	// A foreign callback deliberately never closes a genuine pending flow's
	// listener (it must not kill the owner's real sign-in window), so the
	// test closes it explicitly to drain the process: the honest lifecycle
	// closes on the genuine callback or a hub teardown.
	const pending = (service as unknown as { pendingFlows: Map<string, { listener?: { close: () => void } }> }).pendingFlows;
	for (const [, flow] of pending) flow.listener?.close();
});
