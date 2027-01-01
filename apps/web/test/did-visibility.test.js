// PORCH-159 DID visibility law — the app-wide sweep pin. "Names everywhere,
// DIDs nowhere": member-facing surfaces render members by name; the DID
// string appears only inside user management, on the explicit ask-to-see
// action, audited hub-side (the reveal route's server tests live in
// modules/social/test). This file pins the rendered-vocabulary half at
// source where the surfaces don't render server-side, and at render where
// they do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = (file) => readFile(join(webRoot, file), "utf8");

const identity = await src("src/identity.jsx");
const home = await src("src/home.jsx");
const agent = await src("src/agent.jsx");
const social = await src("src/social.jsx");
const picker = await src("src/picker.jsx");

test("the roster, devices, links, and destructive dialogs never render a DID", () => {
  // Roster rows: the raw code renders nowhere — the name or the plain copy.
  assert.doesNotMatch(identity, /person\.name \|\| person\.did/);
  assert.doesNotMatch(identity, /member\.name \|\| member\.did : device\.did/);
  assert.doesNotMatch(identity, /entry\.did === row\.did\)\?\.name \|\| row\.did/);
  // Conversations name the member; the DID is not a prose token.
  assert.doesNotMatch(identity, /removing\?\.did \|\| 'this member'/);
  assert.doesNotMatch(identity, /purging\?\.name \|\| purging\?\.did/);
  // Audit rows name actors (the name resolver), never the identifier.
  assert.doesNotMatch(identity, /secondary=\{\[entry\.did/);
  assert.match(identity, /identity_reveal: 'Identity revealed'/, "the reveal's audit row carries its family label");
  assert.match(identity, /const nameOf = \(did\)/, "activity actors resolve through the directory rows");
});

test("user management is the one surface with an explicit ask-to-see DID action", () => {
  // Count the reveal affordances: exactly one action, mounted once.
  assert.equal(identity.match(/>Show identity<\/Button>/g)?.length, 1);
  // The DID renders only inside the reveal dialog, after the hub audited
  // the ask.
  assert.match(identity, /revealed\?\.did/);
  assert.match(identity, /revealMemberDid/, "the reveal rides the hub's audited reveal action");
  assert.match(identity, /this ask is recorded in the hub's activity log/);
});

test("no membership surface offers a DID entry field any more", () => {
  // The old free-text DID collectors are gone everywhere.
  assert.doesNotMatch(home, /Add by Porchlight DID/);
  assert.doesNotMatch(home, /label="Member identity \(DID\)"/);
  assert.doesNotMatch(home, /Parents \(DIDs, comma-separated\)/);
  assert.doesNotMatch(home, /Members \(DIDs, comma-separated\)/);
  assert.doesNotMatch(home, /label="Porchlight DID"/);
  assert.doesNotMatch(agent, /label="Member DID"/);
  assert.doesNotMatch(agent, /One member \(by DID\)/);
  // PORCH-333: the redesigned agents page collects no identity reference at
  // all — the side panel's member targets are the roster projection's own
  // member rows (names resolved hub-side), never a typed or picked DID.
  assert.doesNotMatch(agent, /AddUserPicker/);
  assert.match(agent, /ownAssignment=\{\(assignments \?\? \[\]\)\.find\(\(row\) => row\.target\?\.memberId === panelMember\.memberId\)/,
    "the panel's override row resolves from the admin assignment list against the roster row, never a typed identity");
  // The home picker's rows render names — a DID never renders in the one shared
  // component, and every collecting surface rides it.
  assert.match(picker, /primary=\{row\.name \|\| "Unnamed member"\}/);
  assert.ok(!/\bprimary=\{row\.did|label=\{row\.did\b|secondary=\{row\.did\b/.test(picker));
  assert.match(home, /import \{ AddUserPicker \} from "\.\/picker\.jsx";/);
  assert.match(social, /import \{ AddUserPicker \} from '\.\/picker\.jsx';/);
  // The group-add flow mounts the shared picker (the PORCH-030 pattern re-hosted).
  const addDialog = social.slice(social.indexOf("function AddMembersDialog"));
  assert.match(addDialog, /return <AddUserPicker/);
  assert.doesNotMatch(addDialog, /candidate\.name \?\? candidate\.did/);
});

test("the home domain's DID-bearing surfaces render resolved names", () => {
  // Family card chips, distribution editor options, camera-access rows,
  // and handed-out distributions all render through the name resolver,
  // degrading to plain family copy — never the identity reference.
  assert.match(home, /const labelOf = \(did\) => \(did === myDid \? "You" : memberNameOf\(names, did\)\)/);
  assert.match(home, /memberNameOf\(names, did\)/);
  assert.match(home, /memberNameOf\(names, row\.memberIdentityRef/);
  assert.match(home, /memberNameOf\(names, row\.did, "A member"\)/);
  assert.doesNotMatch(home, /row\.did\.slice\(/);
  assert.doesNotMatch(home, /Handed out during the visit: \{distribution\.map\(\(row\) => `\$\{row\.memberIdentityRef\}/);
  // Camera-access rows render the member's name, never a truncated DID.
  assert.doesNotMatch(home, /row\.did\.slice\(0, 20\)/);
});

test("the conversation surface rides the same law — names and family labels, never a DID (PORCH-167, composed by PORCH-333)", async () => {
  // The rebuilt stream's bubbles carry no DID labels at all (roles ride the
  // bubble alignment); the redesigned agents page renders hub-resolved
  // member names (the roster rows' memberName) and the your-agent row
  // self-identifies — the ownership label law carries in family language,
  // never a DID.
  const surface = await src("src/agent-chat-surface.jsx");
  const list = await src("src/agent-chat-list.jsx");
  const sidebar = await src("src/agent-chat-sidebar.jsx");
  assert.match(agent, /Your agent/);
  // No agent surface collects or renders a member DID — the reveal in user
  // management remains the one DID surface on the hub (tested above).
  assert.doesNotMatch(agent, /label="Member identity"/);
  for (const slice of [surface, list, sidebar]) {
    assert.doesNotMatch(slice, /\.did\b|did\.slice|memberId/);
  }
  // The member agent entry's own body carries no DID surface either: the
  // admin assignment editor's memberId fields live outside it and are
  // asserted by their own suites.
  const entry = agent.slice(agent.indexOf("export function MemberAgentEntry"), agent.indexOf("export function PersonalityEditor"));
  assert.doesNotMatch(entry, /\.did\b|did\.slice|memberId/);
});

test("the camera-dependent surfaces render their explained empties", async () => {
  // The ruled first uses: Overwatch's property map and the camera surfaces
  // name the prerequisite and its deep link, never a blank panel.
  const overwatch = await src("src/overwatch.jsx");
  assert.match(overwatch, /Connect cameras to use this/);
  assert.match(overwatch, /\/settings\/home\/camera/);
  assert.match(home, /Connect cameras to use this/);
  assert.match(home, /\/settings\/home\/camera/);
});
