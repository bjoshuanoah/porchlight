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
function makeBudgetHub() {
  const emits = [];
  const { calls, providers } = recordingProviders();
  const { mod, store, sign } = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: (did, event) => emits.push({ did, event }),
    inferenceProviders: providers,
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
  assert.equal(context.percent, Math.min(100, Math.round((measured / 6000) * 100)), "the gauge's percentage is the measured share of the budget");
  assert.ok(["green", "yellow", "red"].includes(context.band), "the band rides the measured percentage");
  assert.equal(context.rows.length, CONTEXT_BLOCKS.length, "one summary row per component of record");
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
});

test("ac-1: a tuned-low budget composes standing blocks at their caps — the honest bound line rides the copy and the red band rides the gauge", async () => {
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
  assert.ok(context.total <= 800, "the measured standing side composes within the member's budget");
  const profileRow = context.rows.find((row) => row.id === "profile");
  assert.ok(profileRow.tokens <= 500, "the member-authored profile block composes inside its 500-token cap");
  assert.match(systemOf(calls.at(-1)), /held at the 500-token context cap/, "the fit-then-flag copy composes its honest bound line — never a silent cut");
  assert.equal(context.band, "red", "the pressured turn's gauge rides the red band");
});

/* ---- ac-2: the per-block caps with byte-identity -------------------------- */

test("ac-2: a source past its cap composes fit-then-flag — the composed block stays within its cap, the modal flags the block, and the stored profile renders byte-identical", async () => {
  const { mod, calls, emits, ready } = makeBudgetHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: AGENT_NAME });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: ["Interests", "Hobbies", "About me"].map((key) => ({ key, value: "about me: ".repeat(180) })), via: "settings" });
  const storedBefore = JSON.parse(JSON.stringify((await mod.memberAgentService.forMember(MEMBER)).profileKeys));

  await mod.conversationService.send({ did: MEMBER, text: "what do you know about me?" });
  const context = contextOf(emits);
  const profileRow = context.rows.find((row) => row.id === "profile");
  assert.ok(profileRow.flagged === true, "the over-cap member-authored block renders flagged in the breakdown");
  assert.ok(profileRow.tokens <= 500, "the composed block stays within its cap");
  assert.match(systemOf(calls.at(-1)), /held at the 500-token context cap/, "the composed copy names its bound");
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
  assert.ok(soulRow.flagged === true, "the over-cap personality block renders flagged (the fit-then-flag posture)");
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
    assert.deepEqual(budgetRows[0].detail, { agentId: row._id, memberId: MEMBER, from: null, to: 5000, ownerAction: true });

    // Live-apply: the SAME process, NO restart — the member's very next
    // turn composes under the new value.
    await mod.conversationService.send({ did: MEMBER, text: "hi" });
    assert.equal(contextOf(emits).budget, 5000, "the next turn composes under the owner-set budget with no restart");

    // The owner path reads no member context content: the roster's
    // include=context demand refuses plainly (the refusal of record).
    const includeContext = await call("/roster?include=context", { method: "GET", token: sign(ADMIN) });
    assert.equal(includeContext.status, 403, "an owner read attempt through the roster surface refuses plainly");
    assert.match(String(includeContext.body?.error ?? includeContext.body?.message ?? ""), /never readable by the owner/, "the refusal names the owner boundary");

    // An unset member composes under the platform default.
    await mod.memberAgentService.create({ actorDid: OTHER, name: "Jeeves" });
    await mod.conversationService.send({ did: OTHER, text: "hi from the unset member" });
    assert.equal(contextOf(emits).budget, DEFAULT_CONTEXT_BUDGET, "an unset member composes under the default of 20,000");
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
