// PORCH-235: the deep links of record — the addressability helpers' pure
// contract. The URL carries the conversation records' own ids (query
// parameters on the surface's own paths, the PORCH-207 vocabulary
// extended; path segments stay the panel tabs'), never junk, never an
// invented identifier, never a member key or DID.
import { test } from "node:test";
import assert from "node:assert/strict";

import { agentDeepLinkOf, trackedAgentHref } from "../src/agent-deeplink.js";

test("ac-7 (PORCH-235): the deep link's read carries the records' own ids — session and topic, junk falls through as nothing", () => {
  assert.deepEqual(agentDeepLinkOf("?session=s000001-abcd1234"), { session: "s000001-abcd1234", topic: null });
  assert.deepEqual(agentDeepLinkOf("?session=s000001-abcd1234&topic=t000001-abcd1234"), {
    session: "s000001-abcd1234",
    topic: "t000001-abcd1234",
  });
  // Defensive by construction (the PORCH-207 law carried): empty, bare,
  // and absent pointers resolve as null — never a bogus pointer.
  assert.deepEqual(agentDeepLinkOf("?session="), { session: null, topic: null });
  assert.deepEqual(agentDeepLinkOf("?other=1&session=%20%20"), { session: null, topic: null });
  assert.deepEqual(agentDeepLinkOf(""), { session: null, topic: null });
  assert.deepEqual(agentDeepLinkOf("?session=s000001-abcd1234&topic="), { session: "s000001-abcd1234", topic: null });
});

test("ac-3 ac-8 (PORCH-235): the tracked address carries the reading position — and no position at all is the plain entry's exact shape", () => {
  assert.equal(trackedAgentHref("/agent", "s000001-abcd1234"), "/agent?session=s000001-abcd1234");
  assert.equal(trackedAgentHref("/agent", "s000001-abcd1234", "t000001-abcd1234"), "/agent?session=s000001-abcd1234&topic=t000001-abcd1234");
  // The panel paths compose (the projects panel stays the surface's own path family).
  assert.equal(trackedAgentHref("/agent/projects", "s000001-abcd1234", "t000001-abcd1234"), "/agent/projects?session=s000001-abcd1234&topic=t000001-abcd1234");
  // Encoded values stay one value each: an injection-shaped value encodes, never adding parameters (URLSearchParams).
  assert.equal(trackedAgentHref("/agent", "s000001-abcd&topic=x"), "/agent?session=s000001-abcd%26topic%3Dx");
  // No position: the plain path — the tracker never writes junk
  // (`?session=` never appears), the no-parameter entry law untouched.
  assert.equal(trackedAgentHref("/agent"), "/agent");
  assert.equal(trackedAgentHref("/agent", null), "/agent");
  assert.equal(trackedAgentHref("/agent", null, null), "/agent");
  assert.equal(trackedAgentHref("/agent", "s000001-abcd1234", null), "/agent?session=s000001-abcd1234");
  // A topic pointer never rides without position junk: a null session
  // drops the topic too (topic-scoping is session-scoped by law).
  assert.equal(trackedAgentHref("/agent", null, "t000001-abcd1234"), "/agent");
});

test("ac-7 (PORCH-235): the carried values are the conversation records' own ids — never a member key, never a DID", () => {
  // The tracker writes exactly two query parameters whose values are the
  // ids passed in; nothing else (no `did`, no `key`, no member identity
  // field) is ever composed by the tracking vocabulary.
  const href = trackedAgentHref("/agent", "s000001-abcd1234", "t000001-abcd1234");
  const params = new URLSearchParams(href.slice(href.indexOf("?")));
  assert.deepEqual([...params.keys()].sort(), ["session", "topic"], "exactly the session and topic id parameters ride the address bar");
  for (const key of ["did", "key", "member", "memberId", "identity"]) {
    assert.ok(!params.has(key), `the address bar never carries a ${key} parameter`);
  }
  assert.equal(new URL("https://hub.porchlight" + href).search.includes("did%3A"), false);
});
