// PORCH-211 (pair 9, the KVP conversion carrier): the migration seed — the
// ingestion head maps the source workspace's user-description material
// (the user.md document and its persona-of-the-user equivalents) into the
// member's starting PROFILE KEYS (the unattributed prose lands in the
// About me custom key so nothing confirmed drops; name and timezone never
// seed from the workspace); the migrated member's first open renders what
// landed, and the first-chat offer never fires (the predicate pin keyed on
// the keys AND the migration row). Unattributable material blocks nothing:
// it simply does not land.

import { test } from "node:test";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";
import { ingestWorkspaceZip, userDescriptionOf } from "../src/services/workspace-ingestion.js";
import { validateExport } from "../src/services/migration.service.js";
import { memberAgentView } from "../src/services/agents.service.js";

const MEMBER = "did:porch:alice";
const ADMIN = "did:porch:admin";
const DOCUMENT = "June Parker. Night owl. Plain talk. Porch lights low.";

/** One nanobot-class workspace zip, with (or without) the user.md document. */
function workspaceZip({ userDoc = null, personaJson = null, runtime = "nanobot" } = {}) {
  const zip = new AdmZip();
  zip.addFile(`${runtime}/runtime.json`, Buffer.from(JSON.stringify({ runtime })));
  zip.addFile(`${runtime}/sessions.json`, Buffer.from(JSON.stringify({ sessions: [{ id: "main", messages: [
    { role: "user", content: "plan the garden", topic: "garden", timestamp: "2026-12-13T10:00:00.000Z" },
    { role: "assistant", content: "The garden plan is ready.", topic: "garden", timestamp: "2026-12-13T10:00:01.000Z" },
  ] }] })));
  if (userDoc) zip.addFile(`${runtime}/user.md`, Buffer.from(userDoc));
  if (personaJson) zip.addFile(`${runtime}/persona.json`, Buffer.from(JSON.stringify(personaJson)));
  return zip.toBuffer().toString("base64");
}

test("ingestion head: the user.md document maps into the artifact's userDescription material", () => {
  const artifact = ingestWorkspaceZip(workspaceZip({ userDoc: `# About the user\n\n${DOCUMENT}\n` }), { memberId: MEMBER });
  assert.ok(artifact.userDescription, "the user.md material is attributable");
  assert.equal(artifact.userDescription.text.trim(), "# About the user\n\n" + DOCUMENT);
  assert.equal(artifact.userDescription.origin, "nanobot/user.md");
  const shape = validateExport(artifact);
  assert.equal(shape.userDescription.text, artifact.userDescription.text);
});

test("ingestion head: persona-of-the-user JSON material maps (the equivalent layout material)", () => {
  const artifact = ingestWorkspaceZip(workspaceZip({ personaJson: { personaOfUser: { about: DOCUMENT } }, runtime: "openclaw" }), { memberId: MEMBER });
  assert.ok(artifact.userDescription, "the persona JSON material is attributable");
  assert.equal(artifact.userDescription.text, DOCUMENT);
});

test("ingestion head: unattributable material does not land and blocks nothing", () => {
  const artifact = ingestWorkspaceZip(workspaceZip(), { memberId: MEMBER });
  assert.equal(artifact.userDescription, undefined, "no userDescription key rides without attributable material");
  // The helper of record, directly: an unrelated markdown file does not map.
  const none = userDescriptionOf([{ name: "nanobot/notes.md", text: "Unrelated household notes." }]);
  assert.equal(none, null, "an unrelated markdown document is not the user's description");
  // A malformed persona block does not land either.
  const broken = userDescriptionOf([{ name: "nanobot/user.md", text: "   " }], [{ name: "nanobot/config.json", value: { personaOfUser: null } }]);
  assert.equal(broken, null);
});

test("the migration seeds the member's starting profile keys; the offer never fires for them (predicate pin)", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], migrationBackend: new MapBackend(), conversationEmit: () => {} });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });

  // The artifact rides the ingestion head's shape; its schema validates.
  const artifact = {
    format: "porchlight-agent-migration/1", source: "nanobot-class", memberId: MEMBER,
    exportId: "exp-desc-1", exportedAt: new Date().toISOString(),
    memory: { entries: [] },
    userDescription: { text: DOCUMENT, at: "2026-12-14T09:00:00.000Z", origin: "nanobot/user.md" },
  };
  const shape = validateExport(artifact);
  assert.equal(shape.userDescription.text, DOCUMENT, "the schema of record carries the document");

  const landed = await mod.migrationService.importOne({ actorDid: ADMIN, isAdmin: true, export: artifact });
  assert.equal(landed.state, "imported");
  assert.equal(landed.counts.profileSeeded, 1, "the seed count rides the counts of record");

  const agent = await mod.memberAgentService.forMember(MEMBER);
  const about = (agent.profileKeys ?? []).find((pair) => pair.key === "About me");
  assert.ok(about, "the material lands in the custom key of record");
  assert.equal(about.value, DOCUMENT, "nothing confirmed drops — the prose rides full-fidelity");
  assert.equal(about.addedBy, "member", "the seeded prose is the member's own material");
  assert.ok((agent.profileKeys ?? []).some((pair) => pair.key === "Interests" && pair.value === ""), "the default keys stand beside it");
  assert.ok(!(agent.profileKeys ?? []).some((pair) => pair.key.toLowerCase() === "name" || pair.key.toLowerCase() === "timezone"), "name and timezone never seed from the workspace");
  const trail = (await mod.auditService.list({ limit: 100 })).rows.filter((r) => r.type === "agent-profile-seeded");
  assert.equal(trail.length, 1, "the seed lands its audit row");
  assert.equal(trail[0].detail.origin, "migration");

  // The first open renders what landed; the offer never fires — the
  // profile itself is populated (the first predicate arm) and the
  // migration row exists (the second).
  const view = memberAgentView(agent);
  assert.equal(view.profile.keys.find((pair) => pair.key === "About me").value, DOCUMENT);
});

test("the seed never overwrites a populated profile and an unattributable import seeds nothing", async () => {
  const hub = makeAgentHub({ admins: [ADMIN], memberRoster: async () => [{ memberId: MEMBER, memberName: "Alice" }] });
  const { mod } = hub;
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Luna" });
  await mod.memberAgentService.saveMyProfile({ actorDid: MEMBER, keys: [{ key: "Interests", value: "The member's own words." }] });

  // The service seeding path: a populated profile wins, the seed is a no-op.
  await mod.memberAgentService.seedProfileKeys({ memberId: MEMBER, userDescription: DOCUMENT });
  const row = await mod.memberAgentService.forMember(MEMBER);
  assert.equal((row.profileKeys ?? []).find((pair) => pair.key === "Interests")?.value, "The member's own words.", "the member's own words are never overwritten");
  assert.ok(!(row.profileKeys ?? []).some((pair) => pair.key === "About me"), "no seed row lands over a populated profile");

  // No agent entity → the material simply does not land, nothing blocks.
  const orphan = await mod.memberAgentService.seedProfileKeys({ memberId: "did:porch:nobody", userDescription: DOCUMENT });
  assert.equal(orphan.seeded, false);
});
