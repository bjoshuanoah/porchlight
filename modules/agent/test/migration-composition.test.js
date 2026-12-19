// PORCH-249: the migration composition — the persona→KVP mapping and the
// skills conversion riding the workspace ingestion head's landing write
// (Brian's December 2026 ruling). Covered here, per the spec of record:
//   - ac-1: the landed SOUL/USER persona maps onto the KVP profiles at
//     landing (seven default keys where mappable, custom keys where not;
//     the user profile seeds from the persona-of-the-user material;
//     name/timezone never seed; the pair-8 Lux-seeding conversion never
//     fires for a migrated agent — she arrives MAPPED);
//   - ac-2: prose that maps by no structure rides the migration-time
//     analysis pass under the member's ASSIGNED profile (never without
//     one), drafted keys render per key, and zero new credentials ride;
//   - ac-3: skill material converts into ACTIVE library records through
//     the one storage seam (idempotent create), an unparseable skill-
//     shaped file flags on the migration row, a skill-free workspace is
//     an honest zero;
//   - ac-4: migration-attributed audit rows with resolved names (never
//     DIDs as rendered names), never half-landing (a conversion failure
//     rolls the whole landing back), and a retry updates converted
//     records and mapped keys in place rather than duplicating;
//   - ac-5: the first open renders the landed state (mapped profile
//     values, skill headers riding the composition) with no
//     Lux-wearing-a-persona remnants.

import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";

import { MapBackend, PROVIDER_CLASSES } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { ingestWorkspaceZip } from "../src/services/workspace-ingestion.js";
import { DEFAULT_PROFILE_KEYS } from "../src/services/personality-defaults.js";

const roots = [];
/** A fresh workspace root per test hub (the file material lands through the jailed seam). */
function freshRoot() {
  const root = mkdtempSync(join(tmpdir(), "porch-mig-"));
  roots.push(root);
  return root;
}

const MEMBER = "did:porch:alice";
const ADMIN = "did:porch:admin";

const SOUL_MD = `# Soul\n\nI am Pepper, the Parker family agent.\n\n- Never share the family's private information without their permission.\n- Dry one-liners are welcome.\n- Answer first, then the details.\n- Speak warm and conversational, like family.\n`;
const USER_MD = `# User\n\nSarah runs the porch garden and keeps night hours.\n`;

/** A nanobot-class workspace carrying persona material and optional skills. */
function personaWorkspace({ soul = SOUL_MD, user = USER_MD, skills = [], brokenSkill = null } = {}) {
  const zip = new AdmZip();
  zip.addFile("pepper/config.json", Buffer.from(JSON.stringify({ agents: { defaults: { model: "local" } } })));
  zip.addFile("pepper/runtime.json", Buffer.from(JSON.stringify({ runtime: "nanobot" })));
  if (soul) zip.addFile("pepper/workspace/SOUL.md", Buffer.from(soul));
  if (user) zip.addFile("pepper/workspace/USER.md", Buffer.from(user));
  zip.addFile("pepper/workspace/memory/history.jsonl", Buffer.from(`${JSON.stringify({ cursor: 1, timestamp: "2026-12-16 10:00", content: "- Likes gardening" })}\n`));
  zip.addFile("pepper/sessions/09d0653ecdf9f1503dd7c1df625b7583/main.jsonl", Buffer.from([
    JSON.stringify({ _type: "metadata", key: "web:main.jsonl", created_at: "2026-12-16T10:00:00.000Z" }),
    JSON.stringify({ role: "user", content: "water the planter notes", timestamp: "2026-12-16T10:00:01.000Z" }),
    JSON.stringify({ role: "assistant", content: "The planter notes are ready.", timestamp: "2026-12-16T10:00:02.000Z" }),
  ].join("\n") + "\n"));
  for (const [name, doc] of skills) zip.addFile(`pepper/skills/${name}`, Buffer.from(doc));
  if (brokenSkill) zip.addFile(`pepper/skills/${brokenSkill}`, Buffer.from("a pile of unrelated prose that was dropped in the skills folder."));
  return zip.toBuffer();
}

/** The key rows of one profile, keyed for read. */
function keyRows(keys) {
  return new Map((keys ?? []).map((row) => [row.key, row]));
}

test("ac-1: the landed SOUL/USER persona maps onto the KVP profiles at landing — mapped values, custom key for the rest, name and timezone never seed", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    workspaceRoot: freshRoot(),
    migrationBackend: new MapBackend(),
    memberNames: async (dids) => ((dids ?? []).includes(MEMBER) ? [{ did: MEMBER, displayName: "Alice Parker" }] : []),
    conversationEmit: () => {},
  });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });

  const artifact = ingestWorkspaceZip(personaWorkspace(), { memberId: MEMBER });
  assert.ok(artifact.config?.soul, "the SOUL.md material is attributable to the soul document");
  assert.ok(artifact.userDescription?.text, "the USER.md material is attributable to the description");

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.ok(landed.counts.personaKeys >= 4, "the mapped persona keys ride the counts of record");
  assert.equal(landed.counts.profileKeys, 1, "the user profile's unmappable prose lands its one custom key");
  assert.equal(landed.soulIdentity, "Pepper, the Parker family agent.", "the soul document lands unchanged beside the mapping");

  // The agent profile: mapped persona values on the default keys — she
  // arrives MAPPED, never as Lux wearing the member's persona.
  const agent = await mod.memberAgentService.replacePersonalityKeys ? await mod.memberAgentService.forMember(MEMBER) : null;
  const personality = keyRows(agent.personalityKeys);
  assert.equal(personality.get("Non-negotiables")?.value, "Never share the family's private information without their permission.");
  assert.equal(personality.get("Humor level")?.value, "Dry one-liners are welcome.");
  assert.equal(personality.get("Detail level")?.value, "Answer first, then the details.");
  assert.equal(personality.get("Tone")?.value, "Speak warm and conversational, like family.");
  assert.ok(!personality.get("Vibe")?.value.includes("Lux"), "the Lux seed value does not survive a key the persona mapped");
  const notes = [...(agent.personalityKeys ?? [])].find((row) => row.key === "Persona notes");
  assert.ok(!notes, "the fully-mapped persona carries no leftover prose bucket");
  assert.ok((agent.personalityKeys ?? []).every((row) => !["Name", "Timezone"].includes(row.key)), "name and timezone never ride the profile keys");

  // The user profile: the persona-of-the-user prose (no labeled structure)
  // lands its never-dropped fallback — the About me custom key.
  const profile = keyRows(agent.profileKeys);
  assert.ok(profile.get("About me")?.value.includes("Sarah runs the porch garden"), "the persona-of-the-user prose rides the custom key of record");
  assert.ok(!([...(agent.profileKeys ?? [])].some((row) => ["Name", "Timezone"].includes(row.key))), "name and timezone never ride the user profile");

  // The analysis pass never rode: no profile was assigned on this hub.
  const trail = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "member-migration-composed");
  assert.equal(trail.length, 1);
  const flags = trail[0].detail.flags ?? [];
  assert.ok(flags.some((flag) => flag.file === "profile" && /no model profile was assigned/.test(flag.reason)), "the unassigned profile renders its plain flag — the pass never silently skips");
});

test("ac-1: a persona-free workspace leaves the profiles at their creation seeds (honest zero)", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], memberBackend: new MapBackend(), workspaceRoot: freshRoot(), migrationBackend: new MapBackend(), conversationEmit: () => {} });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  const artifact = ingestWorkspaceZip(personaWorkspace({ soul: null, user: null }), { memberId: MEMBER });
  assert.equal(artifact.config?.soul, undefined, "no soul material rides without SOUL.md");
  assert.equal(artifact.userDescription, undefined, "no description material rides without USER.md");
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(landed.counts.personaKeys, 0, "the honest zero rides the counts");
  assert.equal(landed.counts.profileKeys, 0, "the honest zero rides the counts");
  const agent = await mod.memberAgentService.forMember(MEMBER);
  const personality = keyRows(agent.personalityKeys);
  assert.equal(personality.get("Vibe")?.value, DEFAULT_PROFILE_KEYS[0].value, "the creation seeds stand untouched");
  assert.equal((agent.profileKeys ?? []).find((row) => row.key === "About me")?.value ?? "", "", "no About me material lands without persona material");
});

test("ac-2: prose that maps by no structure rides the analysis pass under the member's assigned profile; unassigned profiles never infer", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    workspaceRoot: freshRoot(),
    migrationBackend: new MapBackend(),
    conversationEmit: () => {},
    inferenceProviders: {
      "local-server": {
        name: "stub-local",
        providerClass: "local-server",
        complete: async (request) => {
          // Zero credentials ride the pass: the request's own fields carry
          // the member identity and the messages only — no key, token, or
          // endpoint material of the pass's own (the prompt prose names the
          // rule, so the sweep checks the request fields, not the prose).
          assert.ok(!/sk-|token|authorization|password|api[_-]?key/i.test(JSON.stringify({ ...request, messages: undefined })), "no credential material rides the analysis pass");
          assert.ok(String(request.messages[0].content).includes("Sarah runs the porch garden"), "the pass carries the persona prose");
          return { text: '```json\n[{"key": "Interests", "value": "Night gardening on the porch"}, {"key": "Morning person", "value": "Keeps night hours"}]\n```' };
        },
      },
    },
  });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });

  // Member without an assigned profile: the prose lands its never-dropped
  // fallback verbatim, with the plain flag naming the unassigned state.
  const unassignedArtifact = ingestWorkspaceZip(personaWorkspace({ soul: null }), { memberId: MEMBER });
  const unassigned = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: unassignedArtifact });
  assert.equal(unassigned.state, "imported");
  assert.equal(unassigned.counts.profileKeys, 1, "without an assigned profile the prose lands its About me fallback");
  const before = keyRows((await mod.memberAgentService.forMember(MEMBER)).profileKeys);
  assert.ok(before.get("About me")?.value.includes("Sarah runs the porch garden"), "the never-dropped fallback landed");
  assert.ok((unassigned.flags ?? []).some((flag) => flag.subject === "profile" && /no model profile was assigned/.test(flag.reason)), "the unassigned profile renders its plain flag — the pass never silently skips");

  // A member WITH the profile assigned: the analysis pass drafts the keys
  // riding that assigned profile.
  const member2 = "did:porch:bob";
  await mod.memberAgentService.create({ actorDid: member2, name: "Rufus" });
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family local model", providerClass: "local-server", modelId: "family-local" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: member2 }, profileId: profile._id });

  const assignedArtifact = ingestWorkspaceZip(personaWorkspace({ soul: null, user: USER_MD }), { memberId: member2 });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: assignedArtifact }).catch((error) => ({ state: "failed", reason: String(error?.message ?? error) }));
  assert.equal(landed.state, "imported", landed.reason);
  assert.equal(landed.counts.profileKeys, 2, "the drafted keys ride the counts of record");
  const after = keyRows((await mod.memberAgentService.forMember(member2)).profileKeys);
  assert.equal(after.get("Interests")?.value, "Night gardening on the porch", "the drafted value lands per key for the member to read and edit");
  assert.equal(after.get("Morning person")?.value, "Keeps night hours", "the drafted custom key lands");
  assert.equal(after.get("About me"), undefined, "the drafted mapping supersedes the prose fallback");
  const trail = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "member-migration-composed");
  assert.equal(trail.at(-2).detail.inference, "assigned-profile analysis pass", "the pass's attribution rides the audit row");
});

test("ac-2: the analysis pass never carries a credential of its own and rides the assigned profile's path only", async () => {
  let sawRequest = null;
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    workspaceRoot: freshRoot(),
    migrationBackend: new MapBackend(),
    conversationEmit: () => {},
    inferenceProviders: {
      [PROVIDER_CLASSES[2]]: {
        name: "stub-local",
        providerClass: PROVIDER_CLASSES[2],
        complete: async (request) => {
          sawRequest = request;
          return { text: '[{"key": "Interests", "value": "Porch gardens"}]' };
        },
      },
    },
  });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family local model", providerClass: PROVIDER_CLASSES[2], modelId: "family-local" });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { memberId: MEMBER }, profileId: profile._id });
  const artifact = ingestWorkspaceZip(personaWorkspace({ soul: null }), { memberId: MEMBER });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.ok(sawRequest, "the pass rode the seam");
  assert.equal(sawRequest.memberId, MEMBER, "the pass rides the member's identity — the delegation key of the assigned profile");
  assert.equal(sawRequest.endpointRef, null, "the pass carries no endpoint secret of its own (the profile is endpoint-less on this hub)");
  assert.ok(!(sawRequest.messages ?? []).some((message) => /sk-|api[_-]?key|bearer/i.test(String(message.content ?? ""))), "no credential prose rides the pass");
});

test("ac-3: skill material converts into ACTIVE library records; an unparseable skill-shaped file flags; a skill-free workspace is an honest zero", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], memberBackend: new MapBackend(), workspaceRoot: freshRoot(), migrationBackend: new MapBackend(), conversationEmit: () => {} });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });

  const garden = `---\nname: Garden care\ndescription: Watering the porch garden without drowning it.\nwhenToUse: When the planters look dry.\n---\nCheck the soil first, then water the planters slowly.`;
  const chore = `# Chore rotation\n\nThe family's chore tracker playbook.\n\nWhen to use: Sunday evenings, planning the week.\n\nList the chores, rotate by name, post the schedule to the family board.\n`;
  const artifact = ingestWorkspaceZip(personaWorkspace({ skills: [["garden-care.md", garden], ["chore.md", chore]], brokenSkill: "notes.md" }), { memberId: MEMBER });
  assert.equal(artifact.skills.length, 2, "both parseable skill files arrive as artifact rows");
  assert.equal(artifact.skillFlags.length, 1, "the unparseable skill-shaped file flags at ingestion");

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(landed.counts.skills, 2, "the conversion count rides the row");
  assert.ok(landed.flags?.some((flag) => /unparseable|not converted|dropped in the skills folder/i.test(flag.reason)), "the unparseable flag rides the migration row");

  // The records land ACTIVE through the ONE skills library seam.
  const gardenRecord = await mod.skillsService.load({ memberId: MEMBER, name: "Garden care" });
  assert.ok(gardenRecord, "the garden skill lands");
  assert.equal(gardenRecord.status, "active", "converted skills land ACTIVE — never dormant");
  assert.equal(gardenRecord.instructions, "Check the soil first, then water the planters slowly.");
  const choreRecord = await mod.skillsService.load({ memberId: MEMBER, name: "Chore rotation" });
  assert.ok(choreRecord?.status === "active", "the heading-led skill converts ACTIVE too");

  // The conversion's audit rows carry migration attribution (resolved names).
  const composed = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "member-migration-composed");
  assert.deepEqual(composed[0].detail.skills.slice().sort(), ["Chore rotation", "Garden care"]);
  const creates = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "skill.create");
  assert.equal(creates.length, 2, "every conversion write lands the library seam's audit row");

  // The migration row itself carries the flag for the admin surface.
  const status = await mod.migrationService.statusFor({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER });
  assert.ok(status.flags?.some((flag) => /not converted/.test(flag.reason)), "the migration row carries the flag");

  // A persona-free, skill-free workspace: the honest zero for the
  // conversions (no skill flags, no invented skills). The topic-analysis
  // ledger row rides beside it (PORCH-276: the composition path the
  // session walked — the date fallback keeps the conversation organized).
  const member2 = "did:porch:bob";
  await mod.memberAgentService.create({ actorDid: member2, name: "Rufus" });
  const free = ingestWorkspaceZip(personaWorkspace({ soul: null, user: null }), { memberId: member2 });
  assert.equal(free.skills, undefined, "no skill key rides a skill-free workspace");
  assert.equal(free.skillFlags, undefined, "no flag rides a skill-free workspace");
  const landedFree = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: free });
  assert.equal(landedFree.state, "imported");
  assert.equal(landedFree.counts.skills, 0, "the honest zero rides the counts");
  assert.ok(landedFree.flags?.every((flag) => flag.class === "analysis-unavailable" || flag.class === "topic-memory-unavailable" || flag.path), "no conversion flag rides the honest zero — only the composition's own ledger rows do (PORCH-276 boundary paths, PORCH-285 memory-pass states)");
});

test("ac-4: a conversion failure rolls the landing back whole; the retry updates in place rather than duplicating; attribution carries resolved names", async () => {
  const hub = makeAgentHub({
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    workspaceRoot: freshRoot(),
    migrationBackend: new MapBackend(),
    memberNames: async (dids) => ((dids ?? []).includes(MEMBER) ? [{ did: MEMBER, displayName: "Alice Parker" }] : []),
    conversationEmit: () => {},
  });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });

  const before = mod.memberAgentService.saveMyProfile.bind(mod.memberAgentService);
  let refuseMapping = true;
  mod.memberAgentService.saveMyProfile = async (input) => {
    if (refuseMapping && input.via === "migration") {
      throw new Error("the member profile store refused the landing write");
    }
    return before(input);
  };

  const artifact = ingestWorkspaceZip(personaWorkspace({ skills: [["garden-care.md", "---\nname: Garden care\ndescription: Watering the porch garden.\nwhenToUse: When the planters look dry.\n---\nCheck the soil first, then water slowly."]] }), { memberId: MEMBER });
  const failed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact }).catch((error) => error);
  assert.equal(failed.code, "E_MIGRATION_FAILED", failed.message);

  // Nothing half-landed: the member store rolled back to its baseline, the
  // entity's KVP arrays restored verbatim, and the created skill did not
  // stay active (the library's nothing-deletes law keeps it as soft-retired).
  const agent = await mod.memberAgentService.forMember(MEMBER);
  const personality = keyRows(agent.personalityKeys);
  assert.equal(personality.get("Non-negotiables")?.value, DEFAULT_PROFILE_KEYS[5].value, "the entity's personality rows restored to the pre-migration snapshot");
  assert.ok(!(agent.profileKeys ?? []).some((row) => row.key === "About me"), "no user-profile row survived the rollback");
  const topics = await hub.mod.migrationService.statusFor({ actorDid: ADMIN, isAdmin: true, memberId: MEMBER });
  assert.equal(topics.state, "failed");
  assert.equal(topics.retryable, true);
  const retired = hub.store.collection("agent_skills");
  const skillRows = await retired.find({ memberId: MEMBER });
  assert.equal(skillRows.filter((row) => row.name === "Garden care").length, 1, "the rolled-back record stays as the audit trail, not duplicated");
  assert.equal(skillRows.find((row) => row.name === "Garden care")?.status, "retired", "the created skill soft-retired on rollback");

  // The retry: no refusal now — the conversion lands and UPDATES IN PLACE
  // (the same-named record re-activates, never a second record; the mapped
  // persona keys overwrite the entity's rows, never duplicate keys).
  refuseMapping = false;
  const retried = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(retried.state, "imported");
  assert.equal(retried.counts.skills, 1);
  const afterRows = (await hub.store.collection("agent_skills").find({ memberId: MEMBER })).filter((row) => row.name === "Garden care");
  assert.equal(afterRows.length, 1, "the retry updated the library record in place — no duplicate");
  assert.equal(afterRows[0].status, "active", "the retry re-activated the record");
  const retriedAgent = await mod.memberAgentService.forMember(MEMBER);
  assert.equal(keyRows(retriedAgent.personalityKeys).get("Non-negotiables")?.value, "Never share the family's private information without their permission.", "the retry landed the mapped persona");
  assert.equal((retriedAgent.personalityKeys ?? []).filter((row) => row.key === "Non-negotiables").length, 1, "mapped keys update in place, never duplicate");

  // Attribution: resolved display names on the conversion's audit row —
  // never a bare DID as the rendered name.
  const composed = (await mod.auditService.list({ limit: 100 })).rows.filter((row) => row.type === "member-migration-composed");
  const last = composed.at(-1);
  assert.equal(last.detail.memberName, "Alice Parker", "the member's resolved display name rides the attribution");
  assert.equal(last.detail.agentName, "Pepper", "the agent's own name rides the attribution");
  assert.equal(last.detail.sourceRuntime, "nanobot", "the source runtime names the row");
});

test("ac-5: the first open renders the landed state — mapped personality per key, skill headers riding the composition", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], memberBackend: new MapBackend(), workspaceRoot: freshRoot(), migrationBackend: new MapBackend(), conversationEmit: () => {} });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Pepper" });

  const artifact = ingestWorkspaceZip(personaWorkspace({
    skills: [["garden-care.md", "---\nname: Garden care\ndescription: Watering the porch garden.\nwhenToUse: When the planters look dry.\n---\nCheck the soil first, then water slowly."]],
  }), { memberId: MEMBER });
  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");

  // The member's personality read (the surface's editor render): the
  // mapped values render per key in plain language.
  const view = await mod.memberPersonalityService.view(MEMBER);
  const rendered = new Map(view.personality.keys.map((row) => [row.key, row.value]));
  assert.equal(rendered.get("Non-negotiables"), "Never share the family's private information without their permission.");
  assert.equal(rendered.get("Humor level"), "Dry one-liners are welcome.");
  assert.ok(!JSON.stringify(view).includes('"soul"'), "the internal word carries nowhere in the member profile view");
  assert.equal(view.agent.name, "Pepper", "the member's agent name renders, never a DID");

  // The skills library composition source: converted headers ride (name,
  // description, when-to-use) — the next composed turn carries them.
  const headers = await mod.skillsService.header({ memberId: MEMBER });
  assert.deepEqual(headers, [{ name: "Garden care", description: "Watering the porch garden.", whenToUse: "When the planters look dry." }]);

  // The user profile's first open renders what landed.
  const userView = (await mod.memberAgentService.forMember(MEMBER));
  assert.ok((userView.profileKeys ?? []).some((row) => row.key === "About me" && row.value.includes("Sarah runs the porch garden")), "the user profile renders what landed");
});
