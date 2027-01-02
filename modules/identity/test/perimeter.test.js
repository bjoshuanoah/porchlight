/**
 * Perimeter fence audit (ac-10, Porchlight Identity TS 1 "service plane"):
 * in V1 no federation adapter exists and no endpoint admits inbound identity
 * resolution, membership, or content from any external federation surface.
 * This pins the identity module's complete route table — any future inbound
 * surface fails this audit until this file is changed deliberately.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "@porchlight/shared";
import { assembleIdentityModule } from "../src/assemble.js";

function routePaths(router) {
  return router.stack
    .map((layer) => {
      if (!layer.route) return null;
      const methods = Object.keys(layer.route.methods ?? {}).join(",");
      return `${methods.toUpperCase()} ${layer.route.path}`;
    })
    .filter(Boolean)
    .sort();
}

test("the V1 route table admits no federation surface (perimeter fence audit)", async () => {
  const identity = assembleIdentityModule(createMemoryStore(), { hubUrl: () => "https://hub.test" });

  const apiPaths = routePaths(identity.api);
  assert.deepEqual(apiPaths, [
    "GET /account",
    // PORCH-070: the member's own account read + the profile photo surface.
    "GET /accounts/me",
    // PORCH-070: the avatar rendition serving surface (member faces)
    "GET /avatars/:did/renditions/:kind",
    "GET /devices",
    "GET /did/:did",
    // PORCH-138: the family-organizer read (the families the caller governs
    // or belongs to) + the session-bound family writes. Deliberate V1
    // additions — still no federation surface (this audit pins the table).
    "GET /families",
    // PORCH-310: the appended designation-history read — still no federation
    // surface (this audit pins the table).
    "GET /families/:familyId/audit",
    "POST /account/profile",
    // PORCH-211 (pair 9, ac-2): the member timezone controller's write of
    // record — the user-settings timezone field, saved to the member
    // record; the profile's timezone system key resolves it live.
    "POST /account/timezone",
    // PORCH-070: upload/replace/clear — one route carries all three actions.
    "POST /accounts/me/avatar",
    "POST /bootstrap/account",
    "POST /bootstrap/adopt",
    "POST /device-link",
    "POST /device-link/consume",
    "POST /devices/revoke",
    "POST /families",
    "POST /families/:familyId/members",
    "POST /families/:familyId/members/remove",
    "POST /families/:familyId/parents",
    "POST /families/:familyId/parents/remove",
    // PORCH-310: the administration seam's rename write — still no
    // federation surface (this audit pins the table).
    "POST /families/:familyId/rename",
    "POST /handle",
    "POST /migration/address-handoff/claim",
    "POST /migration/handoff",
    "POST /migration/receive",
    "POST /oidc/authorize",
    "POST /oidc/token",
    "POST /pair",
    "POST /pairing-code",
    // PORCH-344: the re-home consume seam — a stranded keyed device proves
    // possession of its own registered key; still no federation surface
    // (this audit pins the table).
    "POST /re-home/challenge",
    "POST /re-home/consume",
    "POST /session",
    "POST /session/challenge",
    "POST /session/refresh",
  ]);

  const wellKnownPaths = routePaths(identity.wellKnown);
  assert.deepEqual(wellKnownPaths, [
    "GET /.well-known/identity-keys.json",
    "GET /.well-known/jwks.json",
    "GET /.well-known/openid-configuration",
    "GET /.well-known/porchlight-hub-state",
    "GET /.well-known/webfinger",
  ]);

  // Nothing anywhere is an adapter surface: no ActivityPub-class inbox/outbox
  // actor URIs, no AT Protocol-class record/repo endpoints, no inbound
  // identity resolution that ADMITS anything, and no owner-enabled adapter flag.
  for (const path of [...apiPaths, ...wellKnownPaths]) {
    assert.doesNotMatch(path, /federation|adapter|inbox|outbox|actor|atproto|at-protocol|activitypub/i);
  }
});