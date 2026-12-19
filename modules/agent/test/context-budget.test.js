// PORCH-280 (pair 15): the member context budget's backend proof —
// ac-1 budget composition with provider payload inspection (the assembled
// prompt measured at the inference seam fits the owner-set budget, the
// standing blocks sit inside their per-block caps, and the settle carries
// the measurement summary the gauge renders); ac-2 per-block caps with
// byte-identity (a source past its cap composes fit-then-flag, the store
// byte-identical); ac-4 the owner budget (write applies from the next
// turn with no restart, the default when unset, the read refusal); ac-5
// store integrity across a pressured turn; ac-6 curation honored under
// pressure (retired or demoted topics never re-enter composition,
// summaries compress oldest-first, the member-curation guards hold).

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { DEFAULT_CONTEXT_BUDGET, estimateTokensOf, CONTEXT_BLOCKS } from "../src/services/context-budget.service.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const ADMIN = "did:porch:admin";
const AGENT_NAME = "Jarvis";

/** A streaming stub provider recording the loop's request context. */
function recordingProviders() {
  const calls = [];
  return {
    calls,
    providers: {
      "local-server": {
        name: "stub-local",
        providerClass: "local-server",
        complete: async (call) => {
          calls.push(call);
          return { text: "Hello from your agent", modelId: call?.modelId };
        },
      },
    },
  };
}

/** A hub with the full conversation wiring: backend, fan-out capture, stub providers. */
function makeBudgetHub(options = {}) {
  const emits = [];
  const { calls, providers } = recordingProviders();
  const { mod, store, sign } = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => emits.push({ did, event }),
    inferenceProviders: providers,
    ...options,
  });
  const ready = (async () => {
    const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
    await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  })();
  return { mod, store, sign, calls, emits, ready };
}

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";
/** The provider payload's measured size (the shared estimator over every message content). */
const payloadTokens = (call) => (call?.messages ?? []).reduce((sum, message) => sum + estimateTokensOf(message?.content ?? ""), 0);
const contextOf = (emits) => {
  const frames = emits.filter((row) => row.event?.type === "conversation.state" && row.event?.context && typeof row.event.context === "object");
  return frames.length === 0 ? null : frames[frames.length - 1].event.context;
};

/* ---- ac-1: the budget composition + the provider payload inspection ------ */

test("ac-1: a member under the owner-set budget composes inside it — the assembled prompt's measured size fits, the standing blocks sit inside their caps, and the settle carries the measurement summary", async () => {
  const { mod, calls, emits, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  await mod.memberAgentService.setContextBudget({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER, budget: 6000 });

  await mod.conversationService.send({ did: MEMBER, text: "hello there, Jarvis" });
  const call = calls.at(-1);
  const measured = payloadTokens(call);
  const context = contextOf(emits);
  assert.ok(context, "the settle carries the measurement summary (the gauge's data of record)");
  assert.equal(context.budget, 6000, "the summary rides the member's own budget, resolved live per composition");
  assert.equal(context.total, measured, "the summary's total equals the assembled request's measured size (provider payload inspection)");
  assert.equal(context.percent, Math.round((measured / 6000) * 100), "the gauge's percentage is the measured share of the budget — the true quotient, never a clamped figure (PORCH-289)");
  assert.ok(["green", "yellow", "red"].includes(context.band), "the band rides the measured percentage");
  assert.equal(context.rows.length, CONTEXT_BLOCKS.length, "one summary row per component of record");
  assert.equal(context.rows.reduce((sum, row) => sum + row.tokens, 0), context.total, "the breakdown's rows sum EXACTLY to the measured total — one measure, no second counting path (Brian's live 9,855-of-9,856 mismatch retires)");
  for (const row of context.rows) {
    const capOf = CONTEXT_BLOCKS.find((block) => block.id === row.id)?.cap ?? null;
    if (capOf != null) {
      assert.ok(row.tokens <= capOf, `the composed ${row.label} block sits inside its cap (${row.tokens} ≤ ${capOf})`);
    }
  }
  // The gauge refreshes per settled response: the next turn's summary
  // carries its own measured share (the cache supersedes per settle).
  await mod.conversationService.send({ did: MEMBER, text: "more context please: ".repeat(150) });
  const next = contextOf(emits);
  assert.ok(next, "the second settle carries its own measurement summary");
  assert.ok(next.total > context.total, "the later turn's richer composition measures larger (fresh per settle)");
  assert.equal(next.rows.reduce((sum, row) => sum + row.tokens, 0), next.total, "the later summary reconciles the same way — every settle's rows sum exactly to its measured total");
});

test("ac-1: a tuned-low budget composes machinery blocks at their caps — member-authored material rides whole (the never-overwrite law) and the red band rides the gauge", async () => {
  const { mod, calls, emits, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  await mod.memberAgentService.saveMyProfile({
    actorDid: MEMBER,
    keys: ["Interests", "Hobbies", "About me"].map((key) => ({ key, value: "model trains, signal boxes, timetables. ".repeat(44) })),
    via: "settings",
  });
  await mod.memberAgentService.setContextBudget({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER, budget: 700 });

  await mod.conversationService.send({ did: MEMBER, text: "hello" });
  const context = contextOf(emits);
  assert.ok(context, "the pressured turn settles with its measurement summary");
  assert.equal(context.budget, 700);
  const profileRow = context.rows.find((row) => row.id === "profile");
  // PORCH-283 (the never-overwrite law): member-authored material composes
  // WHOLE and flags — never clipped into the budget, never silently cut.
  assert.ok(profileRow.tokens > 500, "the member-authored profile block composes whole past its allotment");
  assert.equal(profileRow.flagged, true, "the over-allotment block renders flagged in the breakdown");
  assert.ok(!systemOf(calls.at(-1)).includes("held at the 500-token context cap"), "no silent clip rides the member-authored copy — composition-side clamping never touches it");
  assert.equal(context.band, "red", "the pressured turn's gauge rides the red band");
});

/* ---- ac-2: the per-block caps with byte-identity -------------------------- */

test("ac-2: a source past its cap composes whole and flags — the modal flags the over-allotment block, nothing was silently cut into the composed prompt, and the stored profile renders byte-identical", async () => {
  const { mod, calls, emits, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: ["Interests", "Hobbies", "About me"].map((key) => ({ key, value: "about me: ".repeat(180) })), via: "settings" });
  const storedBefore = JSON.parse(JSON.stringify((await mod.memberAgentService.forMember(MEMBER)).profileKeys));

  await mod.conversationService.send({ did: MEMBER, text: "what do you know about me?" });
  const context = contextOf(emits);
  const profileRow = context.rows.find((row) => row.id === "profile");
  assert.ok(profileRow.flagged === true, "the over-cap member-authored block renders flagged in the breakdown");
  // PORCH-283 (the never-overwrite law): the block composes WHOLE — the
  // stored value's every word rides the composed prompt fit-then-flagged,
  // never truncated to the allotment.
  assert.ok(profileRow.tokens >= estimateTokensOf("about me: ".repeat(180)), "the composed block carries the stored member material WHOLE");
  assert.ok(!systemOf(calls.at(-1)).includes("held at the 500-token context cap"), "no clip line rides the member-authored copy");
  const storedAfter = JSON.parse(JSON.stringify((await mod.memberAgentService.forMember(MEMBER)).profileKeys));
  assert.deepEqual(storedAfter, storedBefore, "the stored profile is byte-identical through composition");
});

test("ac-2: a soul past its 500-token cap composes in full under the runtime's injection and the modal flags the block — the store byte-identical", async () => {
  const { mod, emits, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Values", value: "care. ".repeat(330) }] });
  const rowBefore = JSON.parse(JSON.stringify((await mod.memberAgentService.forMember(MEMBER)).personalityKeys));

  await mod.conversationService.send({ did: MEMBER, text: "who are you?" });
  const context = contextOf(emits);
  const soulRow = context.rows.find((row) => row.id === "soul");
  assert.ok(soulRow.tokens > 500, "the runtime's soul injection composes in full (the runtime's own injection, untouched)");
  assert.ok(soulRow.flagged === true, "the over-cap personality block renders flagged (the compose-whole posture)");
  const rowAfter = JSON.parse(JSON.stringify((await mod.memberAgentService.forMember(MEMBER)).personalityKeys));
  assert.deepEqual(rowAfter, rowBefore, "the stored personality is byte-identical");
});

/* ---- ac-4: the owner budget ---------------------------------------------- */

test("ac-4: the owner sets a member's budget over the real vertical — it applies from the next turn with no restart, the default applies when unset, and the owner read refusal holds", async () => {
  const { mod, sign, emits, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const call = async (path, { method = "GET", token = null, body = null } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  try {
    const refused = await call(`/roster/${MEMBER}/context-budget`, { method: "PUT", token: sign(OTHER), body: { budget: 5000 } });
    assert.equal(refused.status, 403, "a non-owner's per-member budget write refuses");
    const written = await call(`/roster/${MEMBER}/context-budget`, { method: "PUT", token: sign(ADMIN), body: { budget: 5000 } });
    assert.equal(written.status, 200, "the owner's per-member budget write succeeds");
    const row = await mod.memberAgentService.forMember(MEMBER);
    assert.equal(row.contextBudget, 5000, "the budget number lands on the member agent entity of record");
    const trail = await mod.auditService.list({ limit: 50 });
    const budgetRows = trail.rows.filter((entry) => entry.type === "agent-context-budget");
    assert.equal(budgetRows.length, 1, "the write lands its audited owner row");
    // PORCH-283 (per-profile, corrected): the audit detail carries the
    // owner and the target profile by RESOLVED NAME, never a DID — the
    // member-name resolver unwired on this hub composes the agent's own
    // name only (ownerName null; never a DID substitute).
    assert.deepEqual(budgetRows[0].detail, { agentId: row._id, agentName: AGENT_NAME, ownerName: null, from: null, to: 5000, ownerAction: true });

    // Live-apply: the SAME process, NO restart — the member's very next
    // turn composes under the new value.
    await mod.conversationService.send({ did: MEMBER, text: "hi" });
    assert.equal(contextOf(emits).budget, 5000, "the next turn composes under the owner-set budget with no restart");

    // The owner path reads no member context content: the roster's
    // include=context demand refuses plainly (the refusal of record).
    const includeContext = await call("/roster?include=context", { method: "GET", token: sign(ADMIN) });
    assert.equal(includeContext.status, 403, "an owner read attempt through the roster surface refuses plainly");
    assert.match(String(includeContext.body?.error ?? includeContext.body?.message ?? ""), /never readable by the owner/, "the refusal names the owner boundary");

    // An unset member composes under the platform default (32,000, the
    // December 19, 2026 ruling of record — superseding the 20,000 build
    // default of PORCH-280 PR #373).
    await mod.memberAgentService.create({ actorDid: OTHER, name: "Jeeves" });
    await mod.conversationService.send({ did: OTHER, text: "hi from the unset member" });
    assert.equal(contextOf(emits).budget, DEFAULT_CONTEXT_BUDGET, "an unset member composes under the default of 32,000");
  } finally {
    listener.close();
  }
});

/* ---- ac-5: store integrity ------------------------------------------------ */

test("ac-5: no budget mutations anywhere on the store paths — every record class renders byte-identical through a pressured turn", async () => {
  const { mod, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: "trains. ".repeat(200) }], via: "settings" });
  const entity = mod.conversationService.memberEntity(MEMBER);
  const topic = await entity.topics.ensure("porch repairs");
  await entity.topics.setFields(topic.id, { title: "Porch repairs", summary: "The porch needs work. ".repeat(30), keepInMemory: true });
  await mod.memberImportantInfoService.save(MEMBER, { via: "member", entries: [{ label: "House rules", value: "Shoes off at the door." }] });
  await mod.memberPersonalityService.save(MEMBER, { keys: [{ key: "Tone", value: "Warm, direct." }] });
  await mod.memberAgentService.setContextBudget({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER, budget: 1200 });

  const historyBefore = JSON.stringify(await entity.memory.all());
  const topicsBefore = JSON.stringify(await entity.topics.list());
  const entityBefore = JSON.stringify({
    profileKeys: (await mod.memberAgentService.forMember(MEMBER)).profileKeys,
    personalityKeys: (await mod.memberAgentService.forMember(MEMBER)).personalityKeys,
    importantInfo: await entity.importantInfo(),
  });

  await mod.conversationService.send({ did: MEMBER, text: "the pressured turn" });

  const historyAfter = JSON.parse(JSON.stringify(await entity.memory.all()));
  assert.deepEqual(historyAfter.slice(0, JSON.parse(historyBefore).length), JSON.parse(historyBefore), "existing history renders byte-identical (only the turn's rows appended)");
  // The turn itself may create its own topic row (the drift machinery, a
  // pre-existing write); every PRIOR topic row renders byte-identical —
  // summaries and curation flags never move for the fit pass.
  assert.deepEqual(
    JSON.parse(JSON.stringify(await entity.topics.list())).slice(0, JSON.parse(topicsBefore).length),
    JSON.parse(topicsBefore),
    "the prior topics render byte-identical — summaries never clamped by the fit pass",
  );
  assert.deepEqual(
    JSON.stringify({
      profileKeys: (await mod.memberAgentService.forMember(MEMBER)).profileKeys,
      personalityKeys: (await mod.memberAgentService.forMember(MEMBER)).personalityKeys,
      importantInfo: await entity.importantInfo(),
    }),
    entityBefore,
    "the profiles, personality, and important-info entries render byte-identical",
  );
});

/* ---- ac-6: curation honored under pressure -------------------------------- */

test("ac-6: under pressure a member-retired or member-demoted topic never re-enters composition — summaries compress oldest-first and the member-curation guards hold", async () => {
  const { mod, calls, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  const entity = mod.conversationService.memberEntity(MEMBER);
  const created = {};
  for (const [name, fields] of [
    ["holiday plans", { title: "Holiday plans", summary: "June trip stays open. ".repeat(16), deprecated: true, deprecatedManuallySet: true }],
    ["garage cleanup", { title: "Garage cleanup", summary: "The garage sort is half done. ".repeat(16) }],
    ["book notes", { title: "Book notes", summary: "Chapter notes ride the shelf. ".repeat(16) }],
  ]) {
    created[name] = await entity.topics.ensure(name);
    await entity.topics.setFields(created[name].id, fields);
  }
  // The member's manual choices of record (the guards live runtime-side):
  // the member promoted the garage topic and set the book notes down.
  await mod.memberMemoryService.memberCurate(MEMBER, "garage cleanup", "remember");
  await mod.memberMemoryService.memberCurate(MEMBER, "book notes", "set-down");
  const flagFields = ["keepInMemory", "keepInMemoryManuallySet", "deprecated", "deprecatedManuallySet"];
  const flagsBefore = JSON.stringify((await entity.topics.list()).map((row) => Object.fromEntries(flagFields.map((field) => [field, row[field] === true]))));

  // Pressure: fill the remembered set past its summary cap — many topics
  // with near-the-clamp summaries. The composition compresses
  // oldest-first (newest fill; the older summaries FIFO out by id).
  for (let i = 0; i < 60; i++) {
    const topic = await entity.topics.ensure(`filler topic ${i}`);
    await entity.topics.setFields(topic.id, { title: `Filler ${i}`, summary: `Filler summary ${i}: `.padEnd(390, "x"), keepInMemory: true });
  }
  await mod.conversationService.send({ did: MEMBER, text: "what do you remember?" });
  const system = systemOf(calls.at(-1));
  // The retired topic: title only (its honest state), never its summary.
  assert.match(system, /\[DEPRECATED\] Holiday plans/, "the member-retired topic composes title-only");
  assert.ok(!system.includes("June trip"), "the retired topic's summary never re-enters composition");
  // The member-demoted topic: its summary rides nothing.
  assert.ok(!system.includes("Chapter notes") && !system.includes("Book notes"), "the member-demoted topic composes nowhere in the carry");
  // The compression is oldest-first: the newest filler rides; the oldest
  // filler's summary compressed out (its by-id lookup tail rides).
  assert.match(system, /Filler 44/, "the newest summary fills first");
  assert.match(system, /sit beyond the summary carry budget/, "the honest count line names the compressed tail");
  assert.ok(!system.includes("Filler summary 0"), "the oldest filler summaries compressed first");
  // The member-curation guards hold: the topic records' manual flags are
  // byte-identical under pressure (composition clamps copies, never the
  // member's curation records).
  const flagsAfterRows = JSON.parse(JSON.stringify(await entity.topics.list()));
  assert.deepEqual(
    flagsAfterRows.slice(0, JSON.parse(flagsBefore).length).map((row) => Object.fromEntries(flagFields.map((field) => [field, row[field] === true]))),
    JSON.parse(flagsBefore),
    "the member-curation flags of record are byte-identical under pressure",
  );
});

/* ---- PORCH-283 (pair 15, December 2026): the owner's advanced-mode
   ---- allotments, the live caps table, and the active-window bound ---- */

test("porch-283: the owner's per-part allotments write over the real vertical — a non-owner refuses with the audited denial, the owner write lands audited with resolved names, validation refuses unknown ids and bad values, and the caps table composes live from the profile's next turn", async () => {
  const { mod, sign, calls, emits, ready } = makeBudgetHub({
    memberNames: async (dids) => dids.map((did) => ({ did, displayName: did === ADMIN ? "Ada Owner" : "Alice Member" })),
  });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  const app = express();
  app.use(express.json());
  app.use("/agent", mod.api);
  const listener = app.listen(0);
  await new Promise((resolve) => listener.once("listening", resolve));
  const port = listener.address().port;
  const call = async (path, { method = "GET", token = null, body = null } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/agent${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  try {
    // The non-owner write refuses — with the audited plain-language
    // denial (the refusal trail the owner boundary keeps).
    const refused = await call(`/roster/${MEMBER}/context-allotments`, { method: "PUT", token: sign(OTHER), body: { allotments: { identity: 25 } } });
    assert.equal(refused.status, 403, "a non-owner's caps-table write refuses");
    const trail0 = await mod.auditService.list({ limit: 50 });
    const refusalRows = trail0.rows.filter((entry) => entry.type === "agent-context-allotments-refusal");
    assert.equal(refusalRows.length, 1, "the refusal lands its audited denial row");
    assert.equal(refusalRows[0].outcome, "refused", "the refusal row carries its outcome");
    assert.deepEqual(refusalRows[0].detail, { ownerName: "Alice Member", refusal: "a non-owner attempt to tune another member's context controls" }, "the refusal names the boundary, never the target identity");

    // Validation: an unknown block id and a bad value refuse without
    // touching the stored table.
    const unknownId = await call(`/roster/${MEMBER}/context-allotments`, { method: "PUT", token: sign(ADMIN), body: { allotments: { noSuchBlock: 5 } } });
    assert.equal(unknownId.status, 400, "an unknown caps-table id refuses plainly");
    const badValue = await call(`/roster/${MEMBER}/context-allotments`, { method: "PUT", token: sign(ADMIN), body: { allotments: { identity: -3 } } });
    assert.equal(badValue.status, 400, "a value below 1 refuses plainly");

    // The owner write succeeds: the caps table lands on the member agent
    // entity of record, audited with the owner and target profile by
    // resolved name, never a DID.
    const written = await call(`/roster/${MEMBER}/context-allotments`, { method: "PUT", token: sign(ADMIN), body: { allotments: { identity: 25, soul: 1500 } } });
    assert.equal(written.status, 200, "the owner's caps-table write succeeds");
    const row = await mod.memberAgentService.forMember(MEMBER);
    assert.deepEqual(row.contextAllotments, { identity: 25, soul: 1500 }, "the caps table lands on the entity of record");
    const trail = await mod.auditService.list({ limit: 50 });
    const allotmentRows = trail.rows.filter((entry) => entry.type === "agent-context-allotments");
    assert.equal(allotmentRows.length, 1, "the write lands its audited owner row");
    assert.deepEqual(allotmentRows[0].detail, { agentId: row._id, agentName: AGENT_NAME, ownerName: "Ada Owner", from: {}, to: { identity: 25, soul: 1500 }, ownerAction: true }, "the audit row carries the owner and the target profile by resolved name");

    // Live-apply: the SAME process, NO restart — the profile's next turn
    // composes against the stored table (the identity allotment clamps
    // its machinery copy; the summary rows read the profile's table).
    await mod.conversationService.send({ did: MEMBER, text: "hello there" });
    const context = contextOf(emits);
    assert.ok(context, "the next turn settles with its measurement summary");
    const identityRow = context.rows.find((entry) => entry.id === "identity");
    assert.equal(identityRow.cap, 25, "the summary row reads the profile's stored allotment, not the platform default");
    assert.ok(!context.rows.find((entry) => entry.id === "identity").flagged, "the machinery block never renders a member flag — the clamp composes its copy inside the allotment");
    assert.match(systemOf(calls.at(-1)), /held at the 25-token context cap/, "the machinery copy composes its honest bound line against the owner's allotment");
    const soulRow = context.rows.find((entry) => entry.id === "soul");
    assert.equal(soulRow.cap, 1500, "the unchanged blocks keep the profile's table where set");

    // The unset blocks ride the platform defaults of record.
    const windowRow = context.rows.find((entry) => entry.id === "window");
    assert.equal(windowRow.cap, null, "the active window stays uncapped without an owner-set allotment");
  } finally {
    listener.close();
  }
});

test("porch-283: the active-window bound composes the current topic's trailing messages only — prior topics ride as summaries, the window trims oldest-first under a tight budget, and the store renders byte-identical", async () => {
  const { mod, calls, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  const entity = mod.conversationService.memberEntity(MEMBER);
  // A deep session: 26 prior-topic rows, then the current topic's rows.
  // The seeded rows ride the member's ONE store (the same stream the
  // engine's window slices) with their topics of record.
  for (let i = 0; i < 26; i++) {
    await entity.memory.append({ role: i % 2 === 0 ? "user" : "agent", text: `fence repairs exchange ${i}: the latch and the gate. `, topic: "fence repairs", session: "default" });
  }
  for (let i = 0; i < 6; i++) {
    await entity.memory.append({ role: "user", text: `garden plan exchange ${i}: the beds and the trellis. `, topic: "garden plan", session: "default" });
  }
  const rowsBefore = JSON.parse(JSON.stringify(await entity.memory.all()));

  await mod.conversationService.send({ did: MEMBER, text: "what are we planting?" });
  // The turn's CHAT calls only — the drift machinery's evaluator rides
  // (a system+user payload with no chat window) and never clips.
  const chatCalls = calls.filter((ride) => (ride?.messages ?? []).length > 2);
  const system = systemOf(chatCalls.at(-1));
  // The scope of record rides the system's own [Memory] line (the parse
  // the seam consumes — the current topic of record).
  assert.match(system, /Current conversation: session default, current topic "garden plan"\./, "the assembled scope line names the session and the current topic");
  // The window: the current topic's trailing messages only — the prior
  // topic's rows compose nowhere in the window (they ride as summaries).
  const windowRows = chatCalls.at(-1).messages.slice(1);
  assert.ok(windowRows.length <= 20, "the composed window holds at most the bound of 20 messages");
  assert.ok(windowRows.every((row) => String(row.content).includes("garden plan") || String(row.content).includes("what are we planting?")), "every window row rides the current topic's set (tool rows and results ride inside that set)");
  assert.ok(!windowRows.some((row) => String(row.content).includes("fence repairs")), "the prior topic's rows compose nowhere in the window (they ride as summaries only)");

  // Budget-bounded trim: a tight budget trims the window oldest-first
  // within the set — the active message stays whole.
  await mod.memberAgentService.setContextBudget({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER, budget: 350 });
  await mod.conversationService.send({ did: MEMBER, text: "what about the beds?" });
  const tightCalls = calls.filter((ride) => (ride?.messages ?? []).length > 2);
  const tightCall = tightCalls.at(-1);
  // The window rides inside the budget's remaining headroom (the budget
  // less the system prefix) — the window share measures inside the member's
  // budget cap (the window-bound e2e's provider payload inspection).
  const windowShare = payloadTokens(tightCall) - estimateTokensOf(systemOf(tightCall));
  assert.ok(windowShare <= 350, "the clipped window's share composes inside the member's budget cap");
  assert.ok(String(tightCall.messages.at(-1).content).includes("what about the beds?"), "the turn's active message never drops");

  // Store integrity: the clip composes copies — the one store keeps every
  // row; the turn's own rows appended, every prior row byte-identical.
  const rowsAfter = JSON.parse(JSON.stringify(await entity.memory.all()));
  assert.deepEqual(rowsAfter.slice(0, rowsBefore.length), rowsBefore, "existing store rows render byte-identical through the clipped turns");
  assert.ok(rowsAfter.length > rowsBefore.length, "the turns append their own rows — the store keeps every word (nothing deleted, nothing clamped in place)");
});

/* ---- PORCH-283: the display-state law ------------------------------------- */

test("porch-283: the display-state law holds — the composition seam reads no band or gauge state (counts never alter what the model receives beyond the fit pass's own clamp), and the allotments ride composition only at the fit seam", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const moduleRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const conversationSource = await readFile(join(moduleRoot, "services", "conversation.service.js"), "utf8");
  // The composition carries counts NOWHERE: the source BEFORE the settle
  // block (everything that composes the turn) never reads the band law,
  // the measurement summary, or the entity's cached gauge state — what
  // the model receives is the fit pass's own clamping, never the display
  // state. (The settle itself composes the summary FROM the plan's counts
  // — the read-only accounting direction of record.)
  const compositionSource = conversationSource.slice(0, conversationSource.indexOf("let contextSummary"));
  assert.ok(compositionSource.length > 0, "the settle's read-only accounting block opens after the whole composition");
  assert.ok(!compositionSource.includes("bandOf"), "the composition seam never reads the gauge's band law");
  assert.ok(!compositionSource.includes("takeSummary"), "the composition seam never reads the settle's measurement summary");
  assert.ok(!compositionSource.includes("contextSummary"), "the composition seam never reads the entity's cached gauge summary");
  // The allotments ride composition ONLY through the fit pass's caps
  // table (capsFor → planTurn / the recomposition clamp) — the gauge
  // family never feeds composition.
  const capsUses = [...conversationSource.matchAll(/capsFor\(/g)].length;
  assert.equal(capsUses, 2, "the entity's caps table reads exactly twice on the composition seam (the fit pass and the recomposition clamp)");
  const budgetSource = await readFile(join(moduleRoot, "services", "context-budget.service.js"), "utf8");
  // The gauge's summary composes counts, labels, and shares ONLY — no
  // prompt content string ever rides the shape (the family's source pin).
  assert.ok(budgetSource.includes("no prompt content string ever"), "the gauge family's source pin stands on the measurement of record");
});

/* ---- PORCH-289 (pair 15 amendment, Brian Dec 19, 2026): the honest gauge percentage ---- */

test("PORCH-289 ac-2: an over-budget turn renders the honest percentage — the true quotient, its red band, and the summary still caches through the entity (the clamp retires)", async () => {
  const { mod, calls, emits, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  await mod.memberAgentService.setContextBudget({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER, budget: 400 });

  // The turn's active message composes whole (the never-overwrite law) —
  // a message far past the small budget measures the request over it, the
  // live defect class of record (139,768 of a 20,000 budget).
  await mod.conversationService.send({ did: MEMBER, text: "tell me everything you remember about ".repeat(60) });
  const call = calls.at(-1);
  const measured = payloadTokens(call);
  assert.ok(measured > 400, "the composed turn measures over the tight budget (the honest-percentage precondition)");
  const context = contextOf(emits);
  assert.ok(context, "the settle carries the measurement summary");
  const honest = Math.round((measured / 400) * 100);
  assert.ok(honest > 100, "the honest quotient rides past 100 (the clamped era never reproduces)");
  assert.equal(context.percent, honest, "the gauge's percentage is the TRUE measured share — no 100% clamp composes anywhere");
  assert.equal(context.band, "red", "the over-budget turn bands red (bandOf binds the band honestly at any magnitude)");
  // The clamp's second site: the entity's settle-frame normalizer — the
  // honest summary still caches (a member entering mid-conversation sees
  // the true figure, not the last under-budget one).
  const cached = (await mod.memberAgentService.forMember(MEMBER)).contextSummary;
  assert.ok(cached, "the entity caches the settle's summary");
  assert.equal(cached.percent, honest, "the honest over-budget percentage caches through the normalizer (percent > 100 never refuses)");
  assert.equal(cached.band, "red", "the cached band reads the honest quotient");
});

test("PORCH-289 ac-2: the 100% clamp retires by source pin — no percent ceiling composes anywhere in the gauge family", async () => {
  const { readFile } = await import("node:fs/promises");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const moduleRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const budgetSource = await readFile(join(moduleRoot, "services", "context-budget.service.js"), "utf8");
  const agentsSource = await readFile(join(moduleRoot, "services", "agents.service.js"), "utf8");
  assert.ok(!budgetSource.includes("Math.min(100"), "the measurement of record composes no 100% ceiling on the percentage");
  assert.ok(!budgetSource.includes("percent > 100"), "the summary's shape carries no percent ceiling");
  assert.ok(!agentsSource.includes("percent > 100"), "the entity normalizer carries no percent ceiling (the honest summary caches)");
  // The honest law stands positively: takeSummary composes the raw
  // quotient over the budget.
  assert.match(budgetSource, /Math\.round\(\(total \/ budget\) \* 100\)/, "takeSummary composes the true quotient");
});
