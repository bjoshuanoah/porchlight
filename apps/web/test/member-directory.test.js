import { test } from "node:test";
import assert from "node:assert/strict";
import { viewerIsOwner, viewerRole, roleLabel, copyLink, memberNameOf, memberNamesByDid } from "../src/member-directory.js";

test("copyLink fails soft where no clipboard exists (deterministic in node)", async () => {
  assert.equal(await copyLink(""), false);
  // Node has no navigator clipboard nor a document fallback: the helper
  // reports the missed copy instead of throwing at the screen.
  const result = await copyLink("https://hub.example/join/code_1");
  assert.equal(typeof result, "boolean");
});

// Owner gating (PORCH-029, reused by the settings shell's user-management
// entry under the PORCH-159 IA): the console members response is owner and
// delegate territory at the hub, so the viewer seeing themselves listed
// there as owner IS the owner.
test("the viewer listed as owner in the console roster is the owner", () => {
  const data = {
    identity: { id: "did:porch:owner" },
    members: [
      { did: "did:porch:june", role: "member" },
      { did: "did:porch:owner", role: "owner" },
    ],
  };
  assert.equal(viewerIsOwner(data), true);
});

test("a plain member, or anyone without the owner row, is not the owner", () => {
  const member = {
    identity: { id: "did:porch:june" },
    members: [
      { did: "did:porch:june", role: "member" },
      { did: "did:porch:owner", role: "owner" },
    ],
  };
  assert.equal(viewerIsOwner(member), false);
  // Wrong role on the viewer's own row: never the owner.
  assert.equal(viewerIsOwner({ identity: { id: "did:porch:x" }, members: [{ did: "did:porch:x", role: "member" }] }), false);
  // A viewer absent from the roster: never the owner.
  assert.equal(viewerIsOwner({ identity: { id: "did:porch:x" }, members: [{ did: "did:porch:y", role: "owner" }] }), false);
});

// PORCH-053: the ladder's UI gating reads the viewer's OWN role (owner or
// delegate — not just the owner boolean), and the role display carries all
// three rungs of the ladder.
test("the viewer's ladder role reads from the self row, and roles render as Member/Delegate/Owner", () => {
  assert.equal(viewerRole({ identity: { id: "did:porch:o" }, members: [{ did: "did:porch:o", role: "owner", state: "active" }] }), "owner");
  assert.equal(viewerRole({ identity: { id: "did:porch:d" }, members: [{ did: "did:porch:d", role: "delegate", state: "active" }] }), "delegate");
  assert.equal(viewerRole({ identity: { id: "did:porch:m" }, members: [{ did: "did:porch:m", role: "member", state: "active" }] }), "member");
  // A revoked self row is not live membership: no role.
  assert.equal(viewerRole({ identity: { id: "did:porch:gone" }, members: [{ did: "did:porch:gone", role: "delegate", state: "revoked" }] }), null);
  // No roster: no role (the failed console read).
  assert.equal(viewerRole({ identity: { id: "did:porch:o" }, members: [] }), null);
  assert.equal(roleLabel("owner"), "Owner");
  assert.equal(roleLabel("delegate"), "Delegate");
  assert.equal(roleLabel("member"), "Member");
});

test("a non-owner's failed console read degrades to no owner surfaces", () => {
  // The hub 403s the console members fetch for non-owners; the SPA's
  // fallback is an empty members list, so the gate must read false cleanly.
  assert.equal(viewerIsOwner({ identity: { id: "did:porch:june" }, members: [] }), false);
  assert.equal(viewerIsOwner({ identity: { id: "did:porch:june" } }), false);
  assert.equal(viewerIsOwner(null), false);
});

// PORCH-159 DID visibility law: the one name resolver every member-facing
// surface shares. A DID renders to a member nowhere — the resolver turns
// the hub's directory rows (console members or identity name-search
// candidates, anything carrying { did, name }) into the name the surface
// renders instead, and an un-resolvable member renders the surface's
// family-language fallback.
test("memberNameOf resolves names and never leaks the identity reference", () => {
  const rows = [
    { did: "did:porch:june", name: "June River" },
    { did: "did:porch:owner", name: null },
  ];
  assert.equal(memberNameOf(rows, "did:porch:june"), "June River");
  // The same resolver answers the surfaces' did→name tables (a Map).
  assert.equal(memberNameOf(new Map([["did:porch:june", "June River"]]), "did:porch:june"), "June River");
  assert.equal(memberNameOf(new Map(), "did:porch:june"), "A family member");
  assert.equal(memberNameOf(rows, "did:porch:owner"), "A family member", "a nameless row renders the fallback, never the DID");
  assert.equal(memberNameOf(rows, "did:porch:nobody"), "A family member");
  assert.equal(memberNameOf(rows, null), "A family member");
  assert.equal(memberNameOf(null, "did:porch:june"), "A family member");
  assert.equal(memberNameOf([], "did:porch:june", "A member"), "A member", "the surface names its own fallback");
});

test("memberNamesByDid builds the lookup the family surfaces render from", () => {
  const map = memberNamesByDid([
    { did: "did:porch:june", name: "June River" },
    { did: "did:porch:owner", name: "Brian Noah" },
    { did: "did:porch:nameless", name: null },
    { did: null, name: "Ignored" },
  ]);
  assert.equal(map.size, 2, "rows without a did or a name never enter the table");
  assert.equal(map.get("did:porch:june"), "June River");
  assert.equal(map.get("did:porch:owner"), "Brian Noah");
  assert.equal(memberNamesByDid(null).size, 0);
});
