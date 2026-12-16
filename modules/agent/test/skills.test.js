// PORCH-229 (pair 9): the agent's skill library — the member-keyed records,
// the audited authoring seam, the idempotent create law, the soft retire,
// the header-only standing-context composition, the on-demand load, the
// cross-member isolation law, and the no-owner-read-path pin. Service-level
// fixture (the integrator covers conversation-level composition); the tool
// family exercises the real registry impls through the real service.

import { test } from "node:test";
import assert from "node:assert/strict";

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { createMemoryStore } from "@porchlight/shared";

import { agentModels } from "../src/models.js";
import { AgentAuditService } from "../src/services/audit.service.js";
import { SkillsService, STATUS, ACTIONS, HEADER_LIMIT } from "../src/services/skills.service.js";
import { createSkillsTools, SKILLS_TOOL_NAMES } from "../src/tools/skills-tools.js";

const MEMBER = "did:porch:alice";
const OTHER = "did:porch:bob";
const NOW = "2026-12-16T00:00:00.000Z";

const SKILL = {
  name: "water the garden",
  description: "Tends the member's garden beds on request.",
  whenToUse: "When the member asks about watering or the plants look dry.",
  instructions: "Step 1: read the moisture sensors.\nStep 2: open the valve for six minutes.\nStep 3: report what you watered.",
};

/**
 * The service-level fixture: the REAL SkillsService (and the REAL audit
 * service) over the in-memory store, with the member agent entity stubbed
 * the way BackboneService.#agentOf resolves it. Skills are constructed,
 * corrected, retired, loaded, and composed through the service exactly as
 * the acting loop does.
 */
function makeSkills() {
  const store = createMemoryStore();
  const audit = new AgentAuditService(store.collection("agent_audit"), () => NOW);
  const agents = { forMember: async (memberId) => ({ _id: `ag_${memberId}`, memberId }) };
  const skills = new SkillsService(store.collection("agent_skills"), audit, agents, () => NOW);
  const records = async () => store.collection("agent_skills").find({});
  const auditRows = async (type) => (await store.collection("agent_audit").find({ type }));
  return { store, audit, agents, skills, records, auditRows };
}

/* ---- model shape of record ------------------------------------------------- */

test("the skillRecord schema carries the pair-9 shape of record", () => {
  const schema = agentModels.skillRecord;
  assert.deepEqual(
    schema.required,
    ["_id", "memberId", "agentId", "name", "description", "whenToUse", "instructions", "status", "updatedBy", "createdAt", "updatedAt"],
  );
  assert.deepEqual(schema.properties.status.enum, ["active", "retired"]);
  assert.deepEqual(schema.properties.memberId.type, "string");
  assert.deepEqual(schema.properties.agentId.type, "string");
  assert.deepEqual(schema.properties.instructions.type, "string");
  assert.deepEqual(schema.properties.updatedBy.type, "string");
  for (const stamp of ["createdAt", "updatedAt"]) {
    assert.deepEqual(schema.properties[stamp].type, "string", `${stamp} is the ISO stamp`);
  }
});

test("the frozen pair-9 vocabularies and the header bound hold", () => {
  assert.deepEqual([...STATUS], ["active", "retired"]);
  assert.deepEqual([...ACTIONS], ["create", "update", "retire"]);
  assert.equal(HEADER_LIMIT, 48);
});

test("the service fails closed on every missing dependency", () => {
  const { audit, agents } = makeSkills();
  assert.throws(() => new SkillsService(null, audit, agents), TypeError);
  assert.throws(() => new SkillsService({}, audit, agents), TypeError);
  assert.throws(() => new SkillsService({ findOne() {}, insertOne() {}, updateOne() {} }, null, agents), TypeError);
  assert.throws(() => new SkillsService({ findOne() {}, insertOne() {}, updateOne() {} }, audit, null), TypeError);
});

/* ---- create: projection + audit row with the NAME --------------------------- */

test("create audits skill.create with the resolved name, the member actor, and returns the id-less projection", async () => {
  const { skills, auditRows, records } = makeSkills();
  const readBack = await skills.create({ memberId: MEMBER, sessionId: "conv-1", ...SKILL });
  assert.deepEqual(Object.keys(readBack).sort(), ["description", "instructions", "name", "status", "updatedAt", "whenToUse"]);
  assert.equal(readBack.name, SKILL.name);
  assert.equal(readBack.status, "active");
  assert.equal(readBack.instructions, SKILL.instructions);
  assert.equal(readBack.updatedAt, NOW);

  const [row] = await auditRows("skill.create");
  assert.equal(row.actorIdentityRef, MEMBER);
  assert.equal(row.outcome, "recorded");
  assert.equal(row.detail.agentId, `ag_${MEMBER}`);
  assert.equal(row.detail.skillId, (await records())[0]._id);
  assert.match(row.detail.skillId, /^skill_/);
  assert.equal(row.detail.name, SKILL.name);
});

test("create refuses quietly-empty fields with plain sentences, never a stored guess", async () => {
  const { skills } = makeSkills();
  await assert.rejects(() => skills.create({ memberId: MEMBER, name: "  ", description: "d", whenToUse: "w", instructions: "i" }), /plain words/);
  await assert.rejects(
    () => skills.create({ memberId: MEMBER, name: "n".repeat(81), description: "d", whenToUse: "w", instructions: "i" }),
    /80-character cap/,
  );
  await assert.rejects(() => skills.create({ memberId: MEMBER, name: "n", description: "d", whenToUse: "w", instructions: "i".repeat(20001) }), /20000-character cap/);
});

/* ---- the idempotent create law ---------------------------------------------- */

test("a re-created name updates the existing record in place — one record, reworded, re-audited as skill.update", async () => {
  const { skills, auditRows, records } = makeSkills();
  const first = await skills.create({ memberId: MEMBER, sessionId: "conv-1", ...SKILL });
  const second = await skills.create({
    memberId: MEMBER,
    sessionId: "conv-2",
    name: SKILL.name,
    description: "Updated description of record.",
    whenToUse: SKILL.whenToUse,
    instructions: "New body, member-corrected.",
  });
  assert.equal(second.description, "Updated description of record.");
  assert.equal(second.instructions, "New body, member-corrected.");
  assert.equal((await records()).length, 1, "no second record");
  const stored = (await records())[0];
  assert.equal(stored.status, "active");
  assert.equal(stored.createdAt, NOW, "the original record kept");
  const creates = await auditRows("skill.create");
  const updates = await auditRows("skill.update");
  assert.equal(creates.length, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].detail.skillId, stored._id);
  assert.equal(updates[0].detail.name, SKILL.name);
  assert.equal(updates[0].detail.via, "manage_skills");
  assert.equal(updates[0].actorIdentityRef, MEMBER);
  assert.equal(first.name, second.name);
});

/* ---- update: by name, by skillId, and the plain refusal ---------------------- */

test("update by exact name applies only the provided fields and audits skill.update", async () => {
  const { skills, auditRows, records } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  const readBack = await skills.update({ memberId: MEMBER, name: SKILL.name, instructions: "Corrected body in conversation." });
  assert.equal(readBack.instructions, "Corrected body in conversation.");
  assert.equal(readBack.description, SKILL.description, "unprovided field untouched");
  assert.equal((await records())[0].instructions, "Corrected body in conversation.");
  const [row] = await auditRows("skill.update");
  assert.equal(row.detail.name, SKILL.name);
  assert.equal(row.detail.agentId, `ag_${MEMBER}`);
  assert.equal(row.actorIdentityRef, MEMBER);
});

test("update by skillRef — the record id — resolves the member's own record", async () => {
  const { skills, records } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  const skillId = (await records())[0]._id;
  const readBack = await skills.update({ memberId: MEMBER, skillRef: skillId, whenToUse: "Any dry-plant question." });
  assert.equal(readBack.whenToUse, "Any dry-plant question.");
  assert.equal((await records())[0].whenToUse, "Any dry-plant question.");
});

test("an unknown skill refuses plainly and lands the denial audit row", async () => {
  const { skills, auditRows } = makeSkills();
  await assert.rejects(() => skills.update({ memberId: MEMBER, name: "no such skill", description: "x" }), /No such skill/);
  const [row] = await auditRows("skill.refusal");
  assert.equal(row.outcome, "denied");
  assert.equal(row.actorIdentityRef, MEMBER);
  assert.equal(row.detail.reason, "unknown skill");
  assert.equal(row.detail.name, "no such skill");
  const none = await auditRows("skill.update");
  assert.equal(none.length, 0);
});

/* ---- retire: soft, idempotent, audited once ---------------------------------- */

test("retire soft-retires: load returns null, the header excludes it, and the record persists", async () => {
  const { skills, auditRows, records } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  await skills.retire({ memberId: MEMBER, name: SKILL.name });
  assert.equal(await skills.load({ memberId: MEMBER, name: SKILL.name }), null);
  assert.deepEqual(await skills.header({ memberId: MEMBER }), []);
  const [stored] = await records();
  assert.equal(stored.status, "retired", "the record stays as the audit trail");
  assert.equal(stored.instructions, SKILL.instructions);
  const [row] = await auditRows("skill.retire");
  assert.equal(row.detail.name, SKILL.name);
  assert.equal(row.actorIdentityRef, MEMBER);
});

test("an idempotent retire re-returns the projection and audits NOTHING", async () => {
  const { skills, auditRows } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  await skills.retire({ memberId: MEMBER, name: SKILL.name });
  const retires = await auditRows("skill.retire");
  assert.equal(retires.length, 1);
  const again = await skills.retire({ memberId: MEMBER, name: SKILL.name });
  assert.equal(again.status, "retired");
  assert.equal((await auditRows("skill.retire")).length, 1, "the re-retire carried no row");
});

/* ---- composition: header only, load on demand --------------------------------- */

test("header() composes name/description/whenToUse only — never any instructions substring", async () => {
  const { skills } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  await skills.create({
    memberId: MEMBER,
    name: "sort the mail",
    description: "Triages the member's inbox.",
    whenToUse: "When new mail arrives.",
    instructions: "Secret body tokens: NEVER-A-RIDE.",
  });
  const headers = await skills.header({ memberId: MEMBER });
  assert.equal(headers.length, 2);
  for (const entry of headers) {
    assert.deepEqual(Object.keys(entry), ["name", "description", "whenToUse"]);
  }
  assert.ok(!JSON.stringify(headers).includes(SKILL.instructions));
  assert.ok(!JSON.stringify(headers).includes("Secret body"));
  assert.deepEqual(headers[0], { name: SKILL.name, description: SKILL.description, whenToUse: SKILL.whenToUse });
  assert.ok(headers[1].description.includes("Triages"));
});

test("load() returns the full instructions — the body rides the acting turn only", async () => {
  const { skills } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  const loaded = await skills.load({ memberId: MEMBER, name: SKILL.name });
  assert.equal(loaded.instructions, SKILL.instructions);
  assert.equal(loaded.status, "active");
  assert.deepEqual(Object.keys(loaded).sort(), ["description", "instructions", "name", "status", "updatedAt", "whenToUse"]);
  assert.equal(await skills.load({ memberId: MEMBER, name: "unknown skill" }), null);
});

test("loads carry no audit row", async () => {
  const { skills, store } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  await skills.load({ memberId: MEMBER, name: SKILL.name });
  await skills.header({ memberId: MEMBER });
  const rows = await store.collection("agent_audit").find({});
  assert.equal(rows.length, 1, "only the create write was audited");
});

/* ---- the cross-member law ------------------------------------------------------ */

test("a second member sees NOTHING of the first member's library", async () => {
  const { skills, auditRows } = makeSkills();
  await skills.create({ memberId: MEMBER, sessionId: "conv-1", ...SKILL });

  assert.equal(await skills.load({ memberId: OTHER, name: SKILL.name }), null, "a foreign name resolves nothing");
  assert.deepEqual(await skills.header({ memberId: OTHER }), []);
  await assert.rejects(
    () => skills.update({ memberId: OTHER, name: SKILL.name, description: "hijack" }),
    (error) => /No such skill/.test(error.message),
  );
  await assert.rejects(() => skills.retire({ memberId: OTHER, name: SKILL.name }), /No such skill/);
  assert.equal((await auditRows("skill.update")).length, 0);
  assert.equal((await auditRows("skill.refusal")).length, 2, "both foreign attempts were audited as denials");
  const foreignActorRows = (await auditRows("skill.refusal")).filter((row) => row.actorIdentityRef === OTHER);
  assert.equal(foreignActorRows.length, 2);
});

test("a foreign record id resolves nothing — the skillRef is member-scoped", async () => {
  const { skills, records } = makeSkills();
  await skills.create({ memberId: MEMBER, ...SKILL });
  const foreign = makeSkills();
  await foreign.skills.create({ memberId: OTHER, ...SKILL });
  const foreignId = (await foreign.records())[0]._id;
  await assert.rejects(() => skills.update({ memberId: MEMBER, skillRef: foreignId, description: "x" }), /No such skill/);
  assert.equal((await records())[0].description, SKILL.description, "the foreign id touched nothing");
});

/* ---- the no-owner-read-path pin ------------------------------------------------ */

test("the owner read path does not exist: no skills route family, no governance read", async () => {
  for (const file of ["../src/routes.js", "../src/controllers/governance.controller.js"]) {
    const source = await readFile(fileURLToPath(new URL(file, import.meta.url)), "utf8");
    assert.equal(source.split("skill").length - 1, 0, `${file} carries no skill surface`);
  }
});

/* ---- the registry tool family (own schemas, never gated) ------------------------ */

test("the skills tool family is exactly the two registry tools of record", () => {
  assert.deepEqual([...SKILLS_TOOL_NAMES], ["manage_skills", "skill_load"]);
  const [manage, load] = createSkillsTools({ skills: makeSkills().skills });
  assert.equal(manage.name, "manage_skills");
  assert.equal(load.name, "skill_load");
  assert.deepEqual(Object.keys(manage.parameters.properties), ["action", "name", "skillId", "description", "whenToUse", "instructions"]);
  assert.deepEqual(manage.parameters.properties.action.enum, ["create", "update", "retire"]);
  assert.deepEqual(manage.parameters.required, ["action"]);
  assert.deepEqual(load.parameters.required, ["name"]);
});

test("manage_skills create returns the read-back with the in-conversation notice riding inside", async () => {
  const { skills } = makeSkills();
  const [manage] = createSkillsTools({ skills });
  const readBack = await manage.run({ action: "create", ...SKILL }, { memberId: MEMBER, sessionId: "conv-1" });
  assert.match(readBack, /Saved the skill “water the garden” to your library — its header rides the next turn's context\./);
  assert.ok(readBack.includes("Saved the skill"));
});

test("manage_skills update and retire dispatch through the audited seam and surface the plain refusal verbatim", async () => {
  const { skills, auditRows } = makeSkills();
  const [manage] = createSkillsTools({ skills });
  await manage.run({ action: "create", ...SKILL }, { memberId: MEMBER, sessionId: "conv-1" });
  const updated = await manage.run({ action: "update", name: SKILL.name, instructions: "Member-corrected through the seam." }, { memberId: MEMBER, sessionId: "conv-1" });
  assert.match(updated, /Skill updated: “water the garden”/);
  const retired = await manage.run({ action: "retire", name: SKILL.name }, { memberId: MEMBER });
  assert.match(retired, /Skill retired: “water the garden” stops riding/);
  await assert.rejects(() => manage.run({ action: "retire", name: SKILL.name }, { memberId: OTHER }), /No such skill/);
  assert.equal((await auditRows("skill.update")).length, 1, "the explicit update through the seam");
  assert.equal((await auditRows("skill.retire")).length, 1);
});

test("skill_load returns the name plus the full instructions verbatim; an unknown name refuses plainly", async () => {
  const { skills } = makeSkills();
  const [, load] = createSkillsTools({ skills });
  await assert.rejects(() => load.run({ name: SKILL.name }, { memberId: MEMBER }), /No such skill is in the member's library/);
  await skills.create({ memberId: MEMBER, ...SKILL });
  const readBack = await load.run({ name: SKILL.name }, { memberId: MEMBER });
  assert.match(readBack, /Skill “water the garden” — loaded for this turn:/);
  assert.ok(readBack.includes(SKILL.instructions), "the body rides verbatim — what the turn reasons over");
  assert.ok(!readBack.includes("row"), "no activity-row language");
});

test("createSkillsTools fails closed without the service", () => {
  assert.throws(() => createSkillsTools({}), TypeError);
});

test("the member's correction persists across restarts: a fresh service over the same store carries it live (ac-10)", async () => {
  const { store, skills, records } = makeSkills();
  await skills.create({ memberId: MEMBER, name: "water the garden", ...SKILL });
  await skills.update({ memberId: MEMBER, name: "water the garden", instructions: "Corrected step 2: open the valve for FOUR minutes." });

  // A brand-new service instance over the SAME collection — the hub's
  // restart shape. The correction is inside the record, so the next
  // composition and every load carry it; the standing carry re-reads the
  // record each turn (never a summary), so a summarization cycle cannot
  // lose it either.
  const audit2 = new AgentAuditService(store.collection("agent_audit"), () => NOW);
  const skills2 = new SkillsService(store.collection("agent_skills"), audit2, { forMember: async (memberId) => ({ _id: `ag_${memberId}`, memberId }) }, () => NOW);
  const loaded = await skills2.load({ memberId: MEMBER, name: "water the garden" });
  assert.match(loaded.instructions, /FOUR minutes/, "the corrected body loads after the restart");
  const header = await skills2.header({ memberId: MEMBER });
  assert.equal(header.length, 1, "the corrected record still rides the composition after the restart");
  assert.equal((await records()).length, 1, "the correction edited the record in place — no second record");
});
