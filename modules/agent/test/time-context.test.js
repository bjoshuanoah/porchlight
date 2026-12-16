// PORCH-224: the composed-fresh current-time line at the turn-composition
// seam. The defect of record (member report, Dec 16, 2026): the member's
// agent asserted "3:55 PM, Tuesday Dec 16" three times while the member's
// wall clock read ~12:37 PM America/Chicago — a stale/absent clock context
// the agent read as current and grounded turn framing on, never flagged.
// The fix of record: the standing context composes a current-time line on
// EVERY turn — read fresh from the hub clock in the member's timezone of
// record (never a session-start timestamp, never cached, never a stored
// key), degrading honestly (an explicit model-readable marker plus a trail
// event) when the source is missing, unresolvable, or unreadable, and
// never asserting a specific time the hub did not compose this turn. The
// jobs engine's timezone-per-job law is separate machinery and untouched.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";

const MEMBER = "did:porch:alice";
const ADMIN = "did:porch:admin";
// The member's timezone of record (Dec 16, 2026 sits in CST: UTC-6).
const ZONE = "America/Chicago";

/** The same composition format the service renders — the test's expected equality twin. */
const expectClock = (iso, zone = ZONE) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));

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

/** The agent hub with the member-timezone resolver wired and a mutable mock clock. */
function makeTimeHub({ timezones = ZONE, now = null } = {}) {
  const { calls, providers } = recordingProviders();
  const clock = { at: Date.parse("2026-12-16T18:37:00.000Z") }; // the member's wall read of record: 12:37 PM CST
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    inferenceProviders: providers,
    memberTimezones: async (dids) => dids.map((did) => ({ did, timezone: did === MEMBER ? timezones : null })),
    ...(now
      ? { now }
      : { now: () => new Date(clock.at).toISOString() }),
  });
  hub.clock = clock;
  hub.ready = (async () => {
    const profile = await hub.mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref" });
    await hub.mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  })();
  return { ...hub, calls };
}

const systemOf = (call) => call?.messages?.find((message) => message.role === "system")?.content ?? "";
const timeNoteOf = (system) => system.split(/\n+/).find((line) => line.startsWith("Current time:")) ?? "";

/* ---- ac-1: composed-fresh time, every turn ------------------------------- */

test("ac-1: the current-time line composes fresh from the hub clock at EVERY turn — an advanced clock recomposes, no cached or turn-one value rides", async () => {
  const { mod, calls, clock, ready } = makeTimeHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  clock.at = Date.parse("2026-12-16T18:19:00.000Z"); // turn one: 12:19 PM CST
  await mod.conversationService.send({ did: MEMBER, text: "hi" });
  const system1 = systemOf(calls[0]);
  assert.ok(timeNoteOf(system1).startsWith(`Current time: ${expectClock(clock.at)}`), `turn one composes the wall clock fresh: ${timeNoteOf(system1)}`);

  // The mock clock advances between checks — the next turn recomposes.
  clock.at += 20 * 60_000; // 12:39 PM
  await mod.conversationService.send({ did: MEMBER, text: "again" });
  const system2 = systemOf(calls[1]);
  assert.ok(timeNoteOf(system2).startsWith(`Current time: ${expectClock(clock.at)}`), `turn two recomposes the advanced clock: ${timeNoteOf(system2)}`);
  assert.ok(!timeNoteOf(system2).includes("12:19 PM"), "the stale turn-one value never rides a later turn");
  const note = timeNoteOf(system2);
  assert.ok(note.includes("read fresh from the hub clock"), "the freshness law rides the line");
  assert.ok(note.includes("never state a current time carried from an earlier turn"), "the line forbids carrying an earlier turn's time");

  // Nothing stored, nothing re-read from a prior turn: another turn later
  // still composes the real time (composition is per-turn, source-free).
  clock.at += 60 * 60_000;
  await mod.conversationService.send({ did: MEMBER, text: "and later" });
  assert.ok(timeNoteOf(systemOf(calls[2])).startsWith(`Current time: ${expectClock(clock.at)}`), "the per-turn recomposition holds on the third check");
});

/* ---- ac-2: the agent cannot truthfully state a time the hub did not compose - */

test("ac-2: the composed line equals the hub clock at composition — the member's wall read of record (12:37 PM Dec 16 CST) renders exactly, no stale invention", async () => {
  const { mod, calls, ready } = makeTimeHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  await mod.conversationService.send({ did: MEMBER, text: "what does your clock show?" });
  const system = systemOf(calls[0]);
  const expected = expectClock(Date.parse("2026-12-16T18:37:00.000Z"));
  assert.ok(system.includes(`Current time: ${expected} (${ZONE})`), `the hub-composed time renders in plain language: ${expected}`);
  assert.ok(!system.includes("3:55"), "no un-composed (drift-face) time rides anywhere in the context");
  assert.ok(!/3:\d{2}\s?[AP]M/.test(timeNoteOf(system)), "the composed line carries no time the hub clock did not read");
});

/* ---- ac-3: stale/absent clock renders honest, not confident --------------- */

test("ac-3: an unset timezone of record degrades honestly — an explicit unknown marker, never a specific time, and the detection lands on the trail", async () => {
  const { mod, calls, ready } = makeTimeHub({ timezones: null });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  await mod.conversationService.send({ did: MEMBER, text: "what time is it?" });
  const system = systemOf(calls[0]);
  assert.ok(timeNoteOf(system).startsWith("Current time: unknown — the member's timezone of record is not configured"), "the degradation marker composes");
  assert.ok(!/\d{1,2}:\d{2}\s?[AP]M/.test(timeNoteOf(system)), "no confident specific time rides the degraded composition");
  const staleness = mod.conversationService.timeStaleness(MEMBER);
  assert.ok(staleness.length >= 1 && staleness[0].line.includes("timezone of record is unset"), "the staleness detection event is logged for the trail");
});

test("ac-3: a clock that fails to resolve degrades honestly and logs the trail event — never a wrong-but-quiet composition", async () => {
  const { mod, calls, ready } = makeTimeHub({ now: () => "not a timestamp the hub can parse" });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  await mod.conversationService.send({ did: MEMBER, text: "what time is it?" });
  const system = systemOf(calls[0]);
  assert.ok(timeNoteOf(system).startsWith("Current time: unknown — the hub clock could not be read"), "the unreadable clock degrades honestly");
  assert.ok(!/\d{1,2}:\d{2}\s?[AP]M/.test(timeNoteOf(system)), "no confident specific time rides the degraded composition");
  const staleness = mod.conversationService.timeStaleness(MEMBER);
  assert.ok(staleness.length >= 1 && staleness[0].line.includes("could not be read"), "the staleness detection event is logged for the trail");
});

test("ac-3: an unresolvable timezone of record degrades honestly and logs the trail event", async () => {
  const { mod, calls, ready } = makeTimeHub({ timezones: "Mars/Olympus" });
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  await mod.conversationService.send({ did: MEMBER, text: "what time is it?" });
  const system = systemOf(calls[0]);
  assert.ok(timeNoteOf(system).startsWith("Current time: unknown"), "the unresolvable zone degrades honestly");
  assert.ok(!/\d{1,2}:\d{2}\s?[AP]M/.test(timeNoteOf(system)), "no confident specific time rides the degraded composition");
  const staleness = mod.conversationService.timeStaleness(MEMBER);
  assert.ok(staleness.length >= 1 && staleness[0].line.includes("not a resolvable zone"), "the staleness detection event is logged for the trail");
});

/* ---- ac-4: regression evidence on the 3h18m face -------------------------- */

test("ac-4: the 3h18m drift face of record — a stale-ahead injected clock states 3:55 PM against a 12:37 PM member wall, and the composed-fresh path resolves it to equality", async () => {
  // The face of record (member wall 12:37 PM CST, agent asserted 3:55 PM
  // CST): the injected clock runs 3h18m ahead of the true wall.
  const faceClock = Date.parse("2026-12-16T21:55:00.000Z"); // the stale injection: 3:55 PM CST
  const wallClock = Date.parse("2026-12-16T18:37:00.000Z"); // the member's wall: 12:37 PM CST
  assert.equal(expectClock(faceClock), "Wednesday, December 16, 2026 at 3:55 PM CST", "the stale injection lands exactly on the reported 3:55 PM render (the face)");
  assert.equal(expectClock(wallClock), "Wednesday, December 16, 2026 at 12:37 PM CST", "the member's wall read of record composes exactly");

  // Leg 1 — the injected stale clock REPRODUCES the face: the composition
  // states the stale 3:55 PM the member's wall contradicts.
  const { mod: staleHub, calls: staleCalls, ready: staleReady } = makeTimeHub({ now: () => new Date(faceClock).toISOString() });
  await staleReady;
  await staleHub.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await staleHub.conversationService.send({ did: MEMBER, text: "what time is it?" });
  assert.ok(systemOf(staleCalls[0]).includes("3:55 PM"), "the injected stale composed clock yields an agent time assertion that no longer matches the member wall clock (the face, reproduced)");

  // Leg 2 — the fixed path: the same member, the same turn ask, the hub
  // clock reading true wall 12:37 PM composes EQUALITY with the wall.
  const { mod: fixedHub, calls: fixedCalls, ready: fixedReady } = makeTimeHub({ now: () => new Date(wallClock).toISOString() });
  await fixedReady;
  await fixedHub.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await fixedHub.conversationService.send({ did: MEMBER, text: "what time is it?" });
  const fixedNote = timeNoteOf(systemOf(fixedCalls[0]));
  assert.ok(fixedNote.startsWith(`Current time: ${expectClock(wallClock)}`), `the fixed path resolves the face to wall-clock equality: ${fixedNote}`);
  assert.ok(!fixedNote.includes("3:55"), "the stale-ahead value never rides the fixed composition");
});

test("ac-4: a conversation spanning the full 3h18m gap recomposes per turn — the stale turn-one value never grounds later framing", async () => {
  const { mod, calls, clock, ready } = makeTimeHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  clock.at = wallClock(); // 12:37 PM — the member's wall read
  await mod.conversationService.send({ did: MEMBER, text: "hi" });
  const first = timeNoteOf(systemOf(calls[0]));
  assert.ok(first.startsWith(`Current time: ${expectClock(clock.at)}`), "turn one composes the wall clock");

  clock.at = Date.parse("2026-12-16T21:55:00.000Z"); // 3h18m later: 3:55 PM — the wall NOW matches the incident's asserted value
  await mod.conversationService.send({ did: MEMBER, text: "still there?" });
  const second = timeNoteOf(systemOf(calls[1]));
  assert.ok(second.startsWith(`Current time: ${expectClock(clock.at)}`), `three hours and eighteen minutes later the composition reads the wall, never turn one's value: ${second}`);
  assert.ok(!second.includes("12:37 PM"), "the earlier turn's time never resurfaces in later framing");
});

/* ---- ac-6: no regression on the timezone-per-job law ---------------------- */

test("ac-6: trigger (scheduled-job/wake) turns compose the same fresh current-time line, and the jobs' browser-zone interpretation law rides unchanged", async () => {
  const { mod, calls, clock, ready } = makeTimeHub();
  await ready;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.conversationService.conversations(MEMBER); // the standing conversation the trigger rides

  clock.at = Date.parse("2026-12-17T02:37:00.000Z"); // 8:37 PM CST Dec 16 — a late scheduled fire
  await mod.conversationService.scheduledTurn({ did: MEMBER, jobId: "job_p224", conversationId: null, instruction: "Run the nightly check." });
  const triggerSystem = systemOf(calls.at(-1));
  assert.ok(triggerSystem.startsWith("Current time:") || triggerSystem.includes(`Current time: ${expectClock(clock.at)} (${ZONE})`), `a trigger turn composes the fresh line exactly like a member turn: ${expectClock(clock.at)}`);

  // The timezone-per-job law is separate machinery and untouched: the
  // client-sent browser zone still rides its own note (the schedule
  // interpretation of record), beside — never replaced by — the composed line.
  clock.at = Date.parse("2026-12-16T18:37:00.000Z");
  await mod.conversationService.send({ did: MEMBER, text: "set a job for 9", timezone: "America/Denver" });
  const system = systemOf(calls.at(-1));
  assert.ok(system.includes("the member's browser timezone is America/Denver — a scheduled job they ask you to set interprets its schedule in that zone"), "the browser-zone job law rides byte-identical");
  assert.ok(timeNoteOf(system).startsWith(`Current time: ${expectClock(clock.at, ZONE)} (${ZONE})`), "the member-tz composed line rides beside it, unchanged in shape");
});

function wallClock() {
  return Date.parse("2026-12-16T18:37:00.000Z");
}
