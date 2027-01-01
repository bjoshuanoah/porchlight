import { test } from "node:test";
import assert from "node:assert/strict";
import { activeMemberRoster } from "../src/router.js";

/**
 * PORCH-333 (Brian's Jan 1, 2027 live-hub report): only ACTIVE members
 * render on the agent roster — a member whose household access this hub
 * revoked (the social membership vertical's state) never loads on the page.
 * The filter is the server's own composition law (identity consumed,
 * never imported; no second read path).
 */

test("activeMemberRoster: a revoked membership with no active one drops the member; active members and members with no revocation ride", () => {
  const rows = [
    { memberId: "active-member", memberName: "Amanda" },
    { memberId: "revoked-member", memberName: "Former Member" },
    { memberId: "rejoined-member", memberName: "Back Again" },
    { memberId: "no-membership", memberName: "Bare Identity" },
  ];
  const memberships = [
    { did: "active-member", state: "active" },
    { did: "revoked-member", state: "revoked", revokedAt: "2026-12-20" },
    { did: "rejoined-member", state: "revoked", revokedAt: "2026-12-01" },
    { did: "rejoined-member", state: "active" },
  ];
  const filtered = activeMemberRoster(rows, memberships).map((row) => row.memberId);
  assert.deepEqual(filtered, ["active-member", "rejoined-member", "no-membership"], "the revoked member drops; the active members ride");
});

test("activeMemberRoster: removing access twice through rejoin-and-revoke never resurrects the row", () => {
  const rows = [{ memberId: "member-one", memberName: "Grace" }];
  const memberships = [{ did: "member-one", state: "revoked", revokedAt: "2027-01-01" }];
  assert.deepEqual(activeMemberRoster(rows, memberships), [], "a revoked membership with no active row keeps the member off the roster");
});

test("activeMemberRoster: no membership fabric reachable — the identity rows stand unfiltered (fail-open)", () => {
  const rows = [{ memberId: "owner", memberName: "Brian Noah" }, { memberId: "m2", memberName: "June" }];
  assert.deepEqual(activeMemberRoster(rows, []), rows, "an empty membership list filters nothing — the filter never invents a revocation");
  const single = [{ memberId: "m3", memberName: "Kate", role: "member" as const }];
  assert.deepEqual(activeMemberRoster(single, null as unknown as never[]), single, "an unreachable fabric passes the rows through");
});
