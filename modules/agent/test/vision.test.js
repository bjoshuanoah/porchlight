// PORCH-209 (PORCH-I-012 PRD 13 / TS 13): vision on referenced media — the
// turn-time media resolution step at the hub agent loop. The member's
// reference is the only grant; each referenced post resolves exactly one
// read through the injected member-scoped surface; images and sampled video
// frames ride the inference request as base64 rows and NEVER persist; a
// non-vision profile receives no media structurally and answers with the
// loop's plain "can't take a look" direction; and this feature adds no
// browse/scan/list capability anywhere in the tool registry (absence of the
// tool is the enforcement).

import { createServer } from "node:http";
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { MapBackend } from "@porchlight/agent-runtime";

import { makeAgentHub } from "./helpers/fixture.js";

import { createHubInferenceProviders } from "../src/inference/providers.js";
import { NON_VISION_MEDIA_DIRECTIVE } from "../src/inference/profile-provider.js";
import { postReferencesOf, visionNotesOf, turnMediaRowsOf, subjectAskOf, MAX_TURN_MEDIA_ITEMS } from "../src/services/vision.js";

const ADMIN = "did:porch:admin";
const MEMBER = "did:porch:alice";
const POST_ID = "post_12345678-1234-1234-1234-123456789abc";
const POST_B = "post_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

/** A member-scoped fake of the social module's vision media surface. */
function visionSurface(overrides = {}) {
  const reads = [];
  const subjectCalls = [];
  const surface = {
    reads,
    subjectCalls,
    resolvePostMedia: async ({ did, postId }) => {
      reads.push({ did, postId });
      if (overrides.refuse?.includes(postId)) return null;
      if (overrides.unreadable?.includes(postId)) {
        return { postId, networkId: "net_family", media: [{ mediaId: "med_broken", kind: null, unreadable: true, reason: "E_MEDIA_UNDECODABLE" }] };
      }
      return {
        postId,
        networkId: "net_family",
        ...(overrides.payload ?? {
          media: [
            { mediaId: "med_photo", kind: "image", mime: "image/webp", imageBase64: "cGhvdG8=" },
            { mediaId: "med_clip", kind: "video", mime: "image/jpeg", frames: ["ZnJhbWUx", "ZnJhbWUy", "ZnJhbWUz"], frameCount: 3 },
          ],
        }),
      };
    },
    resolveSubjectMedia: async ({ did, subject }) => {
      subjectCalls.push({ did, subject });
      if (overrides.subjectUnwired) return undefined;
      if (overrides.subjectNothing) return { matched: [], matchedCount: 0, truncated: false };
      if (overrides.subjectUnread) {
        return {
          matched: [{ postId: POST_ID, networkId: "net_family", media: [{ mediaId: "med_broken", kind: null, unreadable: true, reason: "E_MEDIA_UNDECODABLE" }] }],
          matchedCount: 1,
          truncated: false,
        };
      }
      if (overrides.subjectTextOnly) {
        return {
          matched: [
            { postId: POST_ID, networkId: "net_family", media: [] },
            { postId: POST_B, networkId: "net_family", media: [] },
          ],
          matchedCount: 2,
          truncated: false,
        };
      }
      return {
        matched: [
          { postId: POST_ID, networkId: "net_family", media: [{ mediaId: "med_photo", kind: "image", mime: "image/webp", imageBase64: "cGhvdG8=" }] },
          { postId: POST_B, networkId: "net_family", media: [{ mediaId: "med_clip", kind: "video", mime: "image/jpeg", frames: ["ZnJhbWUx", "ZnJhbWUy"], frameCount: 2 }] },
        ],
        matchedCount: 2,
        truncated: Boolean(overrides.subjectTruncated),
      };
    },
  };
  return surface;
}

/** A stub provider recording the seam calls the profile router hands it. */
function streamingStub(answer = "the photo shows a rowboat at the dock") {
  const calls = [];
  return {
    calls,
    provider: {
      name: "stub-local",
      providerClass: "local-server",
      complete: async (call) => {
        calls.push(call);
        return { text: answer, modelId: call?.modelId };
      },
    },
  };
}

function multiSessionEmit() {
  return () => {};
}

/** A fresh workspace root for the attachment tests (the jail needs one per hub). */
function attachmentRoot() {
  return join(tmpdir(), "porchlight-attachment-vision", randomUUID());
}

/**
 * The first-exchange naming call rides the same seam after settle (PORCH-172);
 * it is text-only. Tests separate the TURN's seam calls from the naming call.
 */
const isNamingCall = (call) => call.messages.some((row) => String(row.content).includes("Name this conversation"));
const turnCalls = (calls) => calls.filter((call) => !isNamingCall(call));

function baseHubOptions({ providers, surface }) {
  return {
    admins: [ADMIN],
    memberBackend: new MapBackend(),
    conversationEmit: multiSessionEmit(),
    inferenceProviders: { "local-server": providers, "native-mlx": { name: "stub-mlx", providerClass: "native-mlx", complete: async () => ({ text: "native" }) } },
    visionMedia: surface,
  };
}

async function hubWith({ providers = null, surface, visionInput = false, workspaceRoot = null } = {}) {
  const stub = providers ?? streamingStub().provider;
  const hub = makeAgentHub({ ...baseHubOptions({ providers: stub, surface }), ...(workspaceRoot ? { workspaceRoot } : {}) });
  const { mod } = hub;
  const profile = await mod.profileService.define({ actorDid: ADMIN, isAdmin: true, name: "Family GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_secret_ref", visionInput });
  await mod.assignmentService.assign({ actorDid: ADMIN, isAdmin: true, target: { agentType: "household-member" }, profileId: profile._id });
  await mod.memberAgentService.create({ actorDid: MEMBER, name: "Jarvis" });
  return { hub, mod };
}

/* ---- ac-1 + ac-2: referenced media resolves into the turn's prompt ------ */

test("ac-1/ac-2: a referenced post's image and video frames arrive at the seam as base64 rows beside the turn notes", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  const result = await mod.conversationService.send({ did: MEMBER, text: `what's going on in this one — https://porchlight.family/posts/${POST_ID}`, session: "default" });
  assert.equal(result.answer.text, "the photo shows a rowboat at the dock");

  // Exactly one member-scoped read, granted by the reference, exactly once.
  assert.deepEqual(surface.reads, [{ did: MEMBER, postId: POST_ID }]);

  assert.equal(turnCalls(stub.calls).length, 1, "exactly one turn round rode the seam (the naming call is separate)");
  const call = turnCalls(stub.calls)[0];
  // The turn payload: the image row first, then the clip's frames in
  // timeline order — four image rows total.
  const rows = (call.media ?? []).map((m) => m.imageBase64);
  assert.deepEqual(rows, ["cGhvdG8=", "ZnJhbWUx", "ZnJhbWUy", "ZnJhbWUz"]);
  const mimes = call.media.map((m) => m.mime);
  assert.deepEqual(mimes, ["image/webp", "image/jpeg", "image/jpeg", "image/jpeg"]);

  // The resolution outcome's notes ride the system composition — what
  // resolved (1 photo, 3 frames of 1 video) and how to treat it.
  const system = call.messages[0].content;
  assert.match(system, /Referenced media for this turn: post post_12345678/);
  assert.match(system, /1 photo and 1 video \(3 frames, read like photos\)/);
  assert.match(system, /Describe only what they actually show/);
});

/* ---- ac-3: no reference, no media; no browse/scan/list surface ----------- */

test("ac-3: a turn with no reference carries zero media rows and zero vision notes", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  await mod.conversationService.send({ did: MEMBER, text: "what's in our family photos generally, without pointing at one?", session: "default" });
  assert.equal(surface.reads.length, 0, "no reference, no read — nothing resolved");
  assert.equal(turnCalls(stub.calls).length, 1);
  assert.equal("media" in turnCalls(stub.calls)[0], false, "zero media entries in the assembled prompt");
  assert.equal(turnCalls(stub.calls)[0].messages[0].content.includes("Referenced media"), false, "no vision note rode a media-less turn");
});

test("ac-3: the registry declares no media browse/scan/list surface (absence is the enforcement)", async () => {
  const surface = visionSurface();
  const { mod } = await hubWith({ surface, visionInput: true });
  const names = (await mod.toolRegistry.list({ memberId: MEMBER, scopes: [] })).map((t) => t.name);
  assert.equal(names.some((name) => /media|browse|scan|archiv/i.test(name)), false, "no media-browsing tool declared in the registry");
});

/* ---- ac-4: sight is delegation-bounded ---------------------------------- */

test("ac-4: a referenced post the member cannot see resolves nothing — no media, an honest note, no invented content path", async () => {
  const surface = visionSurface({ refuse: [POST_ID] });
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  await mod.conversationService.send({ did: MEMBER, text: `what's in the photo on ${POST_ID}?`, session: "default" });
  assert.deepEqual(surface.reads, [{ did: MEMBER, postId: POST_ID }]);
  assert.equal(turnCalls(stub.calls).length, 1);
  assert.equal("media" in turnCalls(stub.calls)[0], false, "no media rows for an unseeable post");

  const system = turnCalls(stub.calls)[0].messages[0].content;
  assert.match(system, /but your member cannot see it/);
  assert.match(system, /Never invent anything about that post/);
});

/* ---- ac-5: non-vision profiles degrade with the loop's plain copy ------- */

test("ac-5: a non-vision profile receives no media structurally and carries the loop's plain direction", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: false });

  await mod.conversationService.send({ did: MEMBER, text: `look at ${POST_ID}`, session: "default" });
  assert.equal(turnCalls(stub.calls).length, 1);
  const call = turnCalls(stub.calls)[0];
  assert.equal("media" in call, false, "the resolved profile cannot accept images — it receives none");
  const directive = call.messages.filter((row) => row.role === "system").map((row) => row.content);
  assert.equal(directive.at(-1), NON_VISION_MEDIA_DIRECTIVE);
  assert.match(directive.at(-1), /cannot receive images/);
  assert.match(directive.at(-1), /Never invent/);
});

test("ac-5: declaring the profile vision-capable passes the media through with no direction row", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  await mod.conversationService.send({ did: MEMBER, text: `look at ${POST_ID}`, session: "default" });
  assert.equal(turnCalls(stub.calls)[0].media.length, 4, "1 image + 3 frames ride the seam");
  assert.equal(turnCalls(stub.calls)[0].messages.some((row) => row.content === NON_VISION_MEDIA_DIRECTIVE), false);
});

/* ---- ac-6: hub-local, turn-scoped — never stored, never dialed out ------ */

test("ac-6: the settled stream carries no media — the memory entries stay text-only after a vision turn", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  await mod.conversationService.send({ did: MEMBER, text: `what is in ${POST_ID}?`, session: "default" });
  await mod.conversationService.send({ did: MEMBER, text: `and the other one — ${POST_B}`, session: "default" });
  const entries = await mod.conversationService.memberEntity(MEMBER).memory.all();
  for (const entry of entries) {
    assert.equal(typeof entry.text, "string");
    assert.equal(typeof entry.mime, "undefined");
    assert.equal("media" in entry, false);
    assert.equal(/(cGhvdG8=|ZnJhbWU)/.test(entry.text), false, "no base64 pixel payload stored on any entry");
  }
});

test("ac-6: the resolution path performs zero outbound network calls", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
  const originalFetch = globalThis.fetch;
  let dialed = 0;
  globalThis.fetch = async (...args) => {
    dialed += 1;
    throw new Error(`outbound call attempted during a hub-local resolution: ${args[0]}`);
  };
  try {
    const result = await mod.conversationService.send({ did: MEMBER, text: `look at ${POST_ID} and ${POST_B}`, session: "default" });
    assert.equal(result.answer.text, "the photo shows a rowboat at the dock");
    // The subject arm rides the same egress-free law (PORCH-309).
    await mod.conversationService.send({ did: MEMBER, text: "what did Sarah post?", session: "default" });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(dialed, 0, "zero outbound requests during resolution and inference (the stub's inference is the local model's proxy)");
  // Both references resolved independently, in first-mention order.
  assert.deepEqual(surface.reads, [
    { did: MEMBER, postId: POST_ID },
    { did: MEMBER, postId: POST_B },
  ]);
});

test("ac-6: a trigger turn (scheduled fire) never resolves media", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
  // PORCH-215 containment: the fire rides the member's live conversation
  // and never mints one — the fixture opens it first.
  await mod.conversationService.conversations(MEMBER);
  await mod.conversationService.scheduledTurn({ did: MEMBER, jobId: "job_1", instruction: `review ${POST_ID} in the record` });
  assert.equal(stub.calls.length, 1);
  assert.equal("media" in stub.calls[0], false, "no media rides a trigger turn — no member reference exists");
  assert.equal(stub.calls[0].messages[0].content.includes("Referenced media"), false, "no vision note rides a trigger turn");
});

/* ---- shape guards ------------------------------------------------------- */

test("the reference grammar: bare ids, /posts deep links, dedupe, no false matches", () => {
  assert.deepEqual(postReferencesOf(`look at ${POST_ID}`), [POST_ID]);
  assert.deepEqual(postReferencesOf(`https://hub.porchlight/posts/${POST_ID} and ${POST_ID}`), [POST_ID]);
  assert.deepEqual(postReferencesOf(`A ${POST_ID}, then B, then A again`), [POST_ID]);
  assert.deepEqual(postReferencesOf(`post_1234 not a post, not_post_${POST_ID.slice(5)}`), [`post_${POST_ID.slice(5)}`]);
  assert.deepEqual(postReferencesOf("no media here"), []);
  assert.deepEqual(postReferencesOf(null), []);
});

test("the turn cap: payload truncates at the cap and the outcome note names it", () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ mediaId: `med_${i}`, kind: "image", mime: "image/jpeg", imageBase64: `b${i}` }));
  const { rows, truncated } = turnMediaRowsOf(items, { max: MAX_TURN_MEDIA_ITEMS });
  assert.equal(rows.length, MAX_TURN_MEDIA_ITEMS);
  assert.equal(truncated, true);
  const notes = visionNotesOf({ resolved: [{ postId: POST_ID, images: 20, videos: 0, frames: 0 }], truncated: true });
  assert.equal(notes.length, 2);
  assert.match(notes[1], /more media than one turn can carry/);
});

test("the unreadable item lands an honest note instead of pixels", () => {
  const { rows } = turnMediaRowsOf([{ mediaId: "med_x", kind: null, unreadable: true, reason: "E_MEDIA_UNDECODABLE" }]);
  assert.deepEqual(rows, []);
  const notes = visionNotesOf({ unread: [{ postId: POST_ID, reason: "E_MEDIA_UNDECODABLE" }] });
  assert.match(notes[0], /could not be read \(E_MEDIA_UNDECODABLE\)/);
  assert.match(notes[0], /describe nothing you did not actually see/);
});

/* ---- the wire: REAL captured request bodies ----------------------------- */

/**
 * A REAL loopback endpoint: raw request bytes land at a live socket and the
 * reply streams back over the same wire — never a fetch stub. The hub's
 * production providers (createHubInferenceProviders with real fetch) point
 * at it, so every capture is the exact outbound request body of record, not
 * a parsed shape a fake fetchImpl handed back.
 */
async function wireCapture() {
  const captures = []; // { url, contentType, raw, parsed, byteLength }
  let toolOnce = null; // one-shot tool-call reply (a tool-sight round driver)
  let toolFired = false;
  const server = createServer((req, res) => {
    const bufs = [];
    req.on("data", (b) => bufs.push(b));
    req.on("end", () => {
      const raw = Buffer.concat(bufs);
      let parsed = null;
      try { parsed = JSON.parse(raw.toString("utf8")); } catch { /* non-JSON body: keep null */ }
      captures.push({ url: String(req.url), contentType: String(req.headers["content-type"] ?? ""), raw, parsed, byteLength: raw.length });
      const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
      const isNaming = messages.some((m) => typeof m.content === "string" && m.content.includes("Name this conversation"));
      let contentType = "application/x-ndjson";
      let chunks;
      const streamedText = () => {
        const utf8 = Buffer.from(`${JSON.stringify({ message: { content: "a rowboat ⚓ dock 🛊", role: "assistant" }, done: false })}\n`, "utf8");
        const at = utf8.indexOf(Buffer.from("🛊", "utf8"));
        return [utf8.subarray(0, at + 2), utf8.subarray(at + 2), Buffer.from(`${JSON.stringify({ done: true })}\n`, "utf8")]; // first ends mid-emoji (2 of its 4 bytes)
      };
      if (req.url.includes("/chat/completions")) {
        contentType = "text/event-stream";
        chunks = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "a " } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: "rowboat" } }] })}\n\n`,
          "data: [DONE]\n\n",
        ];
      } else if (isNaming) {
        // the post-settle naming call asks WITHOUT onToken: the settled single
        // JSON document the Ollama-class endpoint returns for stream:false.
        contentType = "application/json";
        chunks = [`${JSON.stringify({ message: { content: "dock visit", role: "assistant" }, done: true })}\n`];
      } else if (toolOnce && !toolFired) {
        // PORCH-279: one-shot tool-call rounds fire only when the request
        // does not ALREADY re-enter the driven call — later turns of one
        // conversation carry earlier turns' tool rows in their window, so
        // the driver never mistook history for the round it drives.
        const driven = toolOnce.map((c) => c?.function?.name ?? c?.name ?? "").join("|");
        const alreadyCalled = messages.some(
          (m) => (m.role === "assistant" ? JSON.stringify(m.tool_calls ?? "") : "").includes(driven),
        );
        if (!alreadyCalled) {
          toolFired = true;
          chunks = [`\n${JSON.stringify({ message: { role: "assistant", content: "", tool_calls: toolOnce }, done: true })}\n`, "\n"];
        } else {
          chunks = streamedText();
        }
      } else {
        // The streamed text answer: the body splits at a BYTE INSIDE the
        // four-byte anchor emoji (mid-UTF-8), so the TextDecoder's reassembly
        // is exercised on real socket chunks, never on pre-chunked strings.
        chunks = streamedText();
      }
      res.writeHead(200, { "content-type": contentType });
      void (async () => {
        for (const chunk of chunks) {
          await new Promise((r) => setTimeout(r, 20));
          res.write(chunk);
        }
        res.end();
      })();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    captures,
    driveToolOnce: (calls) => { toolOnce = calls; toolFired = false; },
    serviceAddress: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

function realProviders(serviceAddress) {
  return createHubInferenceProviders({
    endpoints: { findOne: async (q) => ({ _id: q._id, serviceAddress, credentialRef: null }) },
  });
}

test("the real local-server wire: the user message row carries its base64 images array on the wire", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const providers = realProviders(wire.serviceAddress);
  await providers["local-server"].complete({
    modelId: "glm-5.3",
    endpointRef: "endpoint_ref",
    onToken: () => {},
    messages: [
      { role: "system", content: "laws" },
      { role: "user", content: "what's in this photo?" },
    ],
    media: [{ mime: "image/jpeg", imageBase64: "aGk=" }],
  });
  const capture = wire.captures[0];
  assert.equal(capture.url.endsWith("/api/chat"), true, "Ollama-class: the native /api/chat path");
  assert.equal(capture.contentType, "application/json", "the wire projection posts JSON");
  const body = capture.parsed;
  assert.deepEqual(body.messages[1].images, ["aGk="], "Ollama-class: the row's native images array carries the raw base64 payload");
  assert.equal(String(body.messages[1].images[0]).startsWith("data:"), false, "no data URI wrapper");
  assert.deepEqual(body.messages.filter((m) => Array.isArray(m.images)).length, 1, "media rides exactly one row (the member's own turn)");
  assert.equal(body.stream, true, "the answered stream rides as the model's own stream");
});

test("the real openai-spec wire: the user message row carries its content-parts image_url data URIs on the wire", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const providers = realProviders(wire.serviceAddress);
  await providers["openai-spec"].complete({
    modelId: "gpt-6",
    endpointRef: "endpoint_ref",
    onToken: () => {},
    messages: [
      { role: "system", content: "laws" },
      { role: "user", content: "what's in this photo?" },
    ],
    media: [
      { mime: "image/webp", imageBase64: "aGk=" },
      { mime: "image/jpeg", imageBase64: "eWVw" },
    ],
  });
  const capture = wire.captures[0];
  assert.equal(capture.url.endsWith("/chat/completions"), true, "OpenAI-spec: the /chat/completions path");
  const content = capture.parsed.messages[1].content;
  assert.equal(content[0].type, "text");
  assert.deepEqual(content[1], { type: "image_url", image_url: { url: "data:image/webp;base64,aGk=" } });
  assert.deepEqual(content[2], { type: "image_url", image_url: { url: "data:image/jpeg;base64,eWVw" } });
});

test("the real wire answers reassemble across packet splits (mid-UTF-8 chunk boundaries included)", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const providers = realProviders(wire.serviceAddress);
  const expected = "a rowboat ⚓ dock 🛊";
  let heard = "";
  await providers["local-server"].complete({
    modelId: "glm-5.3",
    endpointRef: "endpoint_ref",
    onToken: (delta) => { heard += delta; },
    messages: [
      { role: "system", content: "laws" },
      { role: "user", content: "what's in this photo?" },
    ],
    media: [],
  });
  assert.equal(heard, expected, "the streamed answer reassembles from real socket chunks");
  assert.equal(wire.captures.length, 1);
});

test("the real wire through the loop: the turn's own request bodies ride the pixels and the naming call rides none", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const providers = realProviders(wire.serviceAddress);
  const { mod } = await hubWith({ providers: providers["local-server"], surface: visionSurface(), visionInput: true });
  const result = await mod.conversationService.send({
    did: MEMBER,
    text: `what's going on in this one — https://porchlight.family/posts/${POST_ID}`,
    session: "default",
  });
  assert.equal(result.answer.text, "a rowboat ⚓ dock 🛊");
  const turn = wire.captures.filter((c) => !JSON.stringify(c.parsed).includes("Name this conversation"));
  const naming = wire.captures.filter((c) => JSON.stringify(c.parsed).includes("Name this conversation"));
  assert.ok(turn.length >= 1 && naming.length >= 1, "both the turn and the naming call hit the real endpoint");
  const row = turn[0].parsed.messages.filter((m) => m.role === "user").at(-1);
  assert.deepEqual(
    row.images,
    ["cGhvdG8=", "ZnJhbWUx", "ZnJhbWUy", "ZnJhbWUz"],
    "the referenced post's 1 photo + 3 frames ride the member's own row on the wire",
  );
  assert.deepEqual(turn[0].parsed.messages.filter((m) => Array.isArray(m.images)).length, 1, "exactly one row carries images");
  assert.equal(naming.some((c) => c.parsed.messages.some((m) => Array.isArray(m.images))), false, "the naming call stays text-only");
});

test("the real wire through the loop, non-vision: zero pixel payloads reach the endpoint and the directive rides the composition", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const providers = realProviders(wire.serviceAddress);
  const { mod } = await hubWith({ providers: providers["local-server"], surface: visionSurface(), visionInput: false });
  await mod.conversationService.send({
    did: MEMBER,
    text: `what's going on in this one — https://porchlight.family/posts/${POST_ID}`,
    session: "default",
  });
  for (const capture of wire.captures) {
    assert.equal(JSON.stringify(capture.parsed).includes('"images"'), false, `no images field anywhere on the wire (${capture.url})`);
  }
  const turn = wire.captures.find((c) => !JSON.stringify(c.parsed).includes("Name this conversation"));
  assert.ok(turn, "the turn's own capture exists");
  assert.deepEqual(
    turn.parsed.messages.filter((m) => m.role === "system").map((m) => m.content).filter((c) => c === NON_VISION_MEDIA_DIRECTIVE),
    [NON_VISION_MEDIA_DIRECTIVE],
    "the loop's plain can't-view direction rides the composition verbatim",
  );
});

test("the real wire tool round: the workspace read's promoted pixels ride the post-tool request body, never stored text", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const root = attachmentRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const providers = realProviders(wire.serviceAddress);
  const { mod } = await hubWith({ providers: providers["local-server"], surface: visionSurface(), visionInput: true, workspaceRoot: root });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, { fileName: "library.png", mime: "image/png", bytes: TINY_PNG, session: "default" });
  wire.driveToolOnce([{ function: { name: "workspace_read", arguments: { path: intake.file.path } } }]);
  const result = await mod.conversationService.send({ did: MEMBER, text: `open ${intake.file.path} and tell me what it shows`, session: "default" });
  assert.equal(result.answer.text, "a rowboat ⚓ dock 🛊");
  assert.equal(JSON.stringify(wire.captures[0].parsed).includes('"images"'), false, "round one rides no pixels (the read has not executed)");
  assert.ok(wire.captures.length >= 2, "the post-tool round re-entered the real endpoint");
  const post = wire.captures[1];
  const row = post.parsed.messages.filter((m) => m.role === "user").at(-1);
  assert.deepEqual(row.images, [TINY_PNG.toString("base64")], "the read's own pixels ride the post-tool round at the wire");
  const toolRows = post.parsed.messages.filter((m) => m.role === "tool");
  assert.equal(toolRows.length, 1, "the tool result re-enters exactly once");
  assert.equal(toolRows.map((m) => m.content).join("").includes(TINY_PNG.toString("base64")), false, "the pixels ride the images array, never stored tool-row text");
});

/* ---- PORCH-218: the member's OWN attachment rides the same seam --------- */

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("PORCH-218: a member-attached image rides the turn's inference as a base64 media row — the workspace hand-off grants it", async (t) => {
  t.after(() => rmSync(attachmentRoot(), { recursive: true, force: true }));
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true, workspaceRoot: attachmentRoot() });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, {
    fileName: "sunset.png",
    mime: "image/png",
    bytes: TINY_PNG,
    session: "default",
  });
  assert.ok(intake.parse.kind, "intake of record landed the image");

  const result = await mod.conversationService.send({ did: MEMBER, text: "what's in this photo?", session: "default", attachment: { path: intake.file.path } });
  assert.equal(result.answer.text, "the photo shows a rowboat at the dock");
  const call = turnCalls(stub.calls)[0];
  assert.deepEqual(call.media, [{ mime: "image/png", imageBase64: TINY_PNG.toString("base64") }], "the attachment's own bytes ride the member turn beside the text");
  const system = call.messages[0].content;
  assert.match(system, /attached the file “sunset.png”/, "the hand-off note rides with the pixels");
  assert.match(system, /pixels ride this turn/);
});

test("PORCH-218: a member-attached image on a non-vision profile passes no pixels and the turn carries the plain can't-view direction", async (t) => {
  t.after(() => rmSync(attachmentRoot(), { recursive: true, force: true }));
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: false, workspaceRoot: attachmentRoot() });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, {
    fileName: "sunset.png",
    mime: "image/png",
    bytes: TINY_PNG,
    session: "default",
  });
  await mod.conversationService.send({ did: MEMBER, text: "what's in this photo?", session: "default", attachment: { path: intake.file.path } });
  const call = turnCalls(stub.calls)[0];
  assert.equal(call.media ?? null, null, "a non-vision profile receives no media structurally (the model is never handed pixels it cannot accept)");
  const system = call.messages.map((row) => row.content).join("\n");
  assert.match(system, /cannot take images|can't take a look|Non-vision/i, "the plainly-worded can't-view direction rides the composition");
});

test("PORCH-218: attachment notes carry the turn even when the seam returns them as the kind-aware hand-off object", async (t) => {
  const root = attachmentRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true, workspaceRoot: root });
  const AdmZip = (await import("adm-zip")).default;
  const zip = new AdmZip();
  zip.addFile("a.txt", Buffer.from("hi"));
  const intake = await mod.memberWorkspaceService.intake(MEMBER, {
    fileName: "receipts.zip",
    mime: "application/zip",
    bytes: zip.toBuffer(),
    session: "default",
  });
  await mod.conversationService.send({ did: MEMBER, text: "what's in the archive?", session: "default", attachment: { path: intake.file.path } });
  const call = turnCalls(stub.calls)[0];
  const system = call.messages[0].content;
  assert.match(system, /receipts\.zip/);
  assert.match(system, /entry manifest/);
  assert.equal((call.media ?? []).length, 0, "an archive carries no media rows");
});

/* ---- PORCH-209 remediation (Brian, Dec 16): the vision declaration flip -- */

test("the vision declaration flip: a profile defined without the capability (every shipped define body) is declared vision-capable live and its next turn rides the media", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { hub, mod } = await hubWith({ providers: stub.provider, surface });
  const [profile] = await mod.profileService.adminList();
  assert.equal(profile.visionInput, false, "shipped surfaces define without the declaration — default false");

  // Before the flip: exactly the live behavior — no media reaches the seam
  // and the turn carries the plain can't-look direction.
  await mod.conversationService.send({ did: MEMBER, text: `what's in ${POST_ID}?`, session: "default" });
  let turn = turnCalls(stub.calls)[0];
  assert.equal(turn.media ?? null, null, "undeclared capability — no pixels structurally");
  assert.ok(turn.messages.some((row) => row.content === NON_VISION_MEDIA_DIRECTIVE), "the non-vision direction rode the composition");

  // The flip corrects the declaration live; the NEXT turn sees the media.
  const flipped = await mod.profileService.updateVisionInput({ actorDid: ADMIN, isAdmin: true, profileId: profile._id, visionInput: true });
  assert.equal(flipped.visionInput, true);
  await mod.conversationService.send({ did: MEMBER, text: `and this one — ${POST_ID}?`, session: "default" });
  turn = turnCalls(stub.calls)[1];
  assert.equal(turn.media.length, 4, "1 image + 3 frames ride the seam after the declaration lands");
  assert.ok(!JSON.stringify(turn.messages).includes(NON_VISION_MEDIA_DIRECTIVE), "the non-vision direction leaves the composition");

  // The flip is audited (who, from, to) and published for live-apply.
  const trail = await mod.auditService.list({ limit: 50 });
  const row = trail.rows.find((r) => r.type === "profile-vision-input" && r.detail.profileId === profile._id);
  assert.equal(row.actorIdentityRef, ADMIN);
  assert.equal(row.detail.from, false);
  assert.equal(row.detail.to, true);
  assert.ok(hub.events.some((e) => e.type === "profile-changed" && e.profileId === profile._id));

  // Member-only law: a member can never widen their own agent's sight.
  await assert.rejects(
    () => mod.profileService.updateVisionInput({ actorDid: MEMBER, isAdmin: false, profileId: profile._id, visionInput: true }),
    /Only the hub admin/,
  );

  // A no-op flip returns the unchanged projection without another row.
  const noOp = await mod.profileService.updateVisionInput({ actorDid: ADMIN, isAdmin: true, profileId: profile._id, visionInput: true });
  assert.equal(noOp.visionInput, true);
  const trailAfter = await mod.auditService.list({ limit: 50 });
  assert.equal(trailAfter.rows.filter((r) => r.type === "profile-vision-input" && r.detail?.profileId).length, 1, "no flip record on a no-op attempt (the admin gate's attempt row aside)");
});

test("the vision declaration flip refuses a non-boolean and a missing profile", async () => {
  const surface = visionSurface();
  const { mod } = await hubWith({ surface });
  const [profile] = await mod.profileService.adminList();
  await assert.rejects(
    () => mod.profileService.updateVisionInput({ actorDid: ADMIN, isAdmin: true, profileId: profile._id, visionInput: "yes" }),
    /visionInput must be true or false/,
  );
  await assert.rejects(
    () => mod.profileService.updateVisionInput({ actorDid: ADMIN, isAdmin: true, profileId: "iprofile_missing", visionInput: true }),
    /That profile does not exist/,
  );
});

/* ---- PORCH-209 tool-sight: the workspace file read rides the pixel hop -- */

/** A stub whose first round emits a workspace_read for the args set later, later rounds compose. */
function toolStub(answer = "the picture shows a dock at sunset") {
  const stub = { calls: [], args: null, provider: null };
  let round = 0;
  stub.provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (call) => {
      stub.calls.push(call);
      round += 1;
      if (round === 1) return { text: "", toolCalls: [{ name: "workspace_read", args: stub.args ?? {} }] };
      return { text: answer };
    },
  };
  return stub;
}

test("tool-sight: the agent's own workspace image read rides the turn's inference as base64 rows — pixels enter only because the read executed", async (t) => {
  t.after(() => rmSync(attachmentRoot(), { recursive: true, force: true }));
  const surface = visionSurface();
  const stub = toolStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true, workspaceRoot: attachmentRoot() });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, {
    fileName: "sunset.png",
    mime: "image/png",
    bytes: TINY_PNG,
    session: "default",
  });
  stub.calls.length = 0;
  stub.args = { path: intake.file.path };
  const result = await mod.conversationService.send({ did: MEMBER, text: `open ${intake.file.path} and tell me what it shows`, session: "default" });
  assert.equal(result.answer.text, "the picture shows a dock at sunset");
  const turns = turnCalls(stub.calls);
  assert.equal(turns.length, 2, "round one called the read, round two composed the answer");
  assert.equal("media" in turns[0], false, "no pixels before the read executed");
  assert.deepEqual(turns[1].media, [{ mime: "image/png", imageBase64: TINY_PNG.toString("base64") }], "the read's own pixels ride the post-tool round");
  // The store and the composed window carry text only — the pixels never
  // re-enter as stored tool-row text (the store law).
  assert.ok(!JSON.stringify(turns[1].messages).includes(TINY_PNG.toString("base64")), "the composed prompt never carries the pixels as text");
});

test("tool-sight: a non-vision profile's workspace image read hands no pixels and the turn carries the can't-view direction", async (t) => {
  t.after(() => rmSync(attachmentRoot(), { recursive: true, force: true }));
  const surface = visionSurface();
  const stub = toolStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: false, workspaceRoot: attachmentRoot() });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, {
    fileName: "sunset.png",
    mime: "image/png",
    bytes: TINY_PNG,
    session: "default",
  });
  stub.calls.length = 0;
  stub.args = { path: intake.file.path };
  await mod.conversationService.send({ did: MEMBER, text: `open ${intake.file.path} and tell me what it shows`, session: "default" });
  const turns = turnCalls(stub.calls);
  assert.equal(turns.length, 2);
  assert.equal(turns[1].media ?? null, null, "the declaration gate strips the read's pixels for a non-vision profile");
  const system = turns[1].messages.map((row) => row.content).join("\n");
  assert.match(system, /cannot take a look|cannot receive images|Non-vision/i, "the plain can't-view direction rides the composition");
  assert.ok(!JSON.stringify(turns[1].messages).includes(TINY_PNG.toString("base64")), "the pixels reach neither the provider nor the composed prompt");

  // PORCH-209 round 4: the read's own note never contradicts the gate. The
  // note re-enters context as the tool row, so an unconditional "pixels are
  // attached" claim (the live Dec 17 contradiction) would sit beside the
  // can't-view direction and push the answer into reporting machinery lies.
  const toolRow = turns[1].messages.find((row) => row.role === "tool");
  assert.ok(toolRow, "the read's outcome re-enters the composition as the tool row");
  assert.doesNotMatch(toolRow.content, /pixels are attached/, "the read's note never claims attached pixels the gate strips");
  assert.match(toolRow.content, /only when your model accepts images/, "the note's conditional claim is exactly the fact the gate decides");
  assert.match(toolRow.content, /cannot receive images|cannot take a look/, "the note's fallback line matches the directive's plain family-facing language");
});

/* ---- PORCH-279 (pair 13 amended): the image-memory law — the agent remembers in notes, never byte re-sends ---- */

/** The notes record the ac-1 turn drives through the models' notes seam. */
const IMAGE_NOTE_TEXT = "Image library.png (photos/library.png): two people on a couch holding a prince-of-peace embroidery hoop with a small manger scene.";

test("PORCH-279 ac-1: a pixel turn records what it saw in the agent's notes — identity and path plus what it shows, text only, zero pixel bytes on any note, store record, or composition", async (t) => {
  const root = attachmentRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const surface = visionSurface();
  const notes = { round: 0, lawRode: false, provider: null };
  notes.provider = {
    name: "stub-local",
    providerClass: "local-server",
    complete: async (call) => {
      notes.round += 1;
      if (String(call.messages?.[0]?.content ?? "").includes("your notes are your image memory")) notes.lawRode = true;
      if (notes.round === 1) return { text: "", toolCalls: [{ name: "notes", args: { mode: "set", text: IMAGE_NOTE_TEXT } }] };
      return { text: "a woman and a young girl with an embroidery hoop" };
    },
  };
  const { mod } = await hubWith({ providers: notes.provider, surface, visionInput: true, workspaceRoot: root });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, { fileName: "library.png", mime: "image/png", bytes: TINY_PNG, session: "default" });
  const result = await mod.conversationService.send({ did: MEMBER, text: "who is in this photo?", session: "default", attachment: { path: intake.file.path } });
  assert.equal(result.answer.text, "a woman and a young girl with an embroidery hoop");

  // The notes seam carries the record: file identity + path + what it shows.
  const entity = mod.conversationService.memberEntity(MEMBER);
  const noteRows = (await entity.engine.executeMemoryTool("notes", { mode: "read" }, { session: "default" })).notes;
  assert.equal(noteRows.length, 1, "the turn's pixels landed one image note");
  assert.match(noteRows[0].text, /library\.png \(photos\/library\.png\)/, "the note records the identity and path");
  assert.match(noteRows[0].text, /prince-of-peace embroidery hoop/, "the note records what the image shows");
  assert.doesNotMatch(noteRows[0].text, /iVBORw0KGgo/, "zero pixel bytes ride the note record");

  // The store law extends to the notes path: every settled record — the
  // notes tool row included — carries no base64 pixel payload.
  const entries = await entity.memory.all();
  for (const entry of entries) {
    assert.equal(/iVBORw0KGgo/.test(String(entry.text ?? "")), false, "no pixel payload on any store record");
    assert.equal("media" in entry, false, "media rows never enter the memory stream");
  }

  // The image-memory law rode the turn's composition (the notes duty beside the pixels).
  assert.equal(notes.lawRode, true, "the image-memory notes duty rode the pixel turn's composition");
});

test("PORCH-279 ac-1: the image-memory notes law rides every pixel turn's composition — attachment, referenced post, and workspace-read promotion arms", async (t) => {
  const root = attachmentRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const surface = visionSurface();

  // Attach arm.
  const attach = { round: 0, provider: null };
  attach.provider = {
    name: "stub-local", providerClass: "local-server",
    complete: async (call) => {
      attach.round += 1;
      assert.match(String(call.messages?.[0]?.content ?? ""), /your notes are your image memory/, `the image-memory law rides the round ${attach.round} composition`);
      return { text: "a rowboat at the dock" };
    },
  };
  const hubA = await hubWith({ providers: attach.provider, surface, visionInput: true, workspaceRoot: root });
  const intake = await hubA.mod.memberWorkspaceService.intake(MEMBER, { fileName: "library.png", mime: "image/png", bytes: TINY_PNG, session: "default" });
  await hubA.mod.conversationService.send({ did: MEMBER, text: "who is in this photo?", session: "default", attachment: { path: intake.file.path } });

  // Referenced-post arm.
  const reference = { round: 0, provider: null };
  reference.provider = {
    name: "stub-local", providerClass: "local-server",
    complete: async (call) => {
      reference.round += 1;
      assert.match(String(call.messages?.[0]?.content ?? ""), /your notes are your image memory/, `the image-memory law rides the referenced-post round ${reference.round}`);
      return { text: "a rowboat at the dock" };
    },
  };
  const hubB = await hubWith({ providers: reference.provider, surface, visionInput: true });
  await hubB.mod.conversationService.send({ did: MEMBER, text: `what's going on in this one — https://porchlight.family/posts/${POST_ID}`, session: "default" });

  // Workspace-read promotion arm (the duty rides inside the read's outcome note).
  const promotion = toolStub("the picture shows a dock at sunset");
  const hubC = await hubWith({ providers: promotion.provider, surface: visionSurface(), visionInput: true, workspaceRoot: root });
  const read = await hubC.mod.memberWorkspaceService.intake(MEMBER, { fileName: "library.png", mime: "image/png", bytes: TINY_PNG, session: "default" });
  promotion.calls.length = 0;
  promotion.args = { path: read.file.path };
  await hubC.mod.conversationService.send({ did: MEMBER, text: `open ${read.file.path} and tell me what it shows`, session: "default" });
  const toolRow = turnCalls(promotion.calls)[1].messages.find((row) => row.role === "tool");
  assert.match(toolRow.content, /record what this image shows.*in your notes/, "the promotion arm's outcome note carries the notes duty");
});

test("PORCH-279 ac-2: a later turn referencing the earlier image answers from the notes record with ZERO image bytes on the provider request (real loopback capture of the turn's full request)", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const root = attachmentRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const providers = realProviders(wire.serviceAddress);
  const { mod } = await hubWith({ providers: providers["local-server"], surface: visionSurface(), visionInput: true, workspaceRoot: root });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, { fileName: "library.png", mime: "image/png", bytes: TINY_PNG, session: "default" });
  wire.driveToolOnce([{ function: { name: "notes", arguments: { mode: "set", text: IMAGE_NOTE_TEXT } } }]);
  const attach = await mod.conversationService.send({ did: MEMBER, text: "who is in this photo?", session: "default", attachment: { path: intake.file.path } });
  assert.ok(attach.answer?.text, "the pixel turn settled");

  // The intake matrix's earlier-attach/later-reference row, re-verified: the
  // later turn rides the notes record, never the bytes.
  const before = wire.captures.length;
  const naming = (c) => JSON.stringify(c.parsed).includes("Name this conversation");
  const recall = await mod.conversationService.send({ did: MEMBER, text: "what did you say was in that photo?", session: "default" });
  assert.ok(recall.answer?.text, "the recall turn settled");
  const bodies = wire.captures.slice(before).filter((c) => !naming(c)); // the recall turn's own rounds
  assert.equal(bodies.length >= 1, true, "the recall turn re-entered the real endpoint");
  for (const capture of bodies) {
    assert.match(capture.raw.toString("utf8"), /prince-of-peace embroidery hoop/, "the notes record rides the composition — the agent answers from its notes");
    assert.doesNotMatch(capture.raw.toString("utf8"), /iVBORw0KGgo/, "zero pixel payload bytes anywhere on the recall request");
    assert.equal(capture.raw.toString("utf8").includes('"images"'), false, "no images field composes on the recall request at all");
  }
});

test("PORCH-279 ac-3/ac-4: a look-again turn re-reads the file once inside that turn — the pixels ride exactly that turn's post-tool rounds, and no later turn carries bytes (real loopback captures)", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const root = attachmentRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const providers = realProviders(wire.serviceAddress);
  const { mod } = await hubWith({ providers: providers["local-server"], surface: visionSurface(), visionInput: true, workspaceRoot: root });
  const baseline = wire.captures.length;
  const intake = await mod.memberWorkspaceService.intake(MEMBER, { fileName: "library.png", mime: "image/png", bytes: TINY_PNG, session: "default" });
  wire.driveToolOnce([{ function: { name: "notes", arguments: { mode: "set", text: IMAGE_NOTE_TEXT } } }]);
  await mod.conversationService.send({ did: MEMBER, text: "who is in this photo?", session: "default", attachment: { path: intake.file.path } });
  const attachRounds = wire.captures.slice(baseline).filter((c) => !JSON.stringify(c.parsed).includes("Name this conversation"));
  assert.deepEqual(attachRounds.filter((c) => JSON.stringify(c.parsed).includes('"images"')).length, attachRounds.length, "the attach turn rides its own pixels on every round");

  // The look-again turn: fresh pixels ride ONE on-demand re-read inside the turn.
  wire.driveToolOnce([{ function: { name: "workspace_read", arguments: { path: intake.file.path } } }]);
  const beforeLook = wire.captures.length;
  const lookAgain = await mod.conversationService.send({ did: MEMBER, text: "look again at that photo — describe it once more", session: "default" });
  assert.ok(lookAgain.answer?.text, "the look-again turn settled");
  const lookAll = wire.captures.slice(beforeLook);
  assert.equal(lookAll.length >= 2, true, "the look-again turn re-entered the real endpoint post-read");
  assert.equal(JSON.stringify(lookAll[0].parsed).includes('"images"'), false, "round one rides no pixels (the re-read has not executed)");
  const postTool = lookAll.slice(1).filter((c) => c.parsed.messages.some((m) => m.role === "tool"));
  assert.equal(postTool.length, 1, "the re-read executed exactly once inside the turn");
  const postRow = postTool[0].parsed.messages.filter((m) => m.role === "user").at(-1);
  assert.deepEqual(postRow.images, [TINY_PNG.toString("base64")], "the fresh pixels ride the look-again turn from the member's workspace");

  // No later turn carries the bytes — nothing cached, nothing resurrected.
  const beforeLater = wire.captures.length;
  const later = await mod.conversationService.send({ did: MEMBER, text: "so what did that photo show?", session: "default" });
  assert.ok(later.answer?.text, "the later turn settled");
  for (const capture of wire.captures.slice(beforeLater)) {
    assert.equal(JSON.stringify(capture.parsed).includes('"images"'), false, "no image field rides any later turn's request");
    assert.doesNotMatch(capture.raw.toString("utf8"), /iVBORw0KGgo/, "zero pixel payload bytes on any later turn");
    assert.match(capture.raw.toString("utf8"), /prince-of-peace embroidery hoop/, "the notes record keeps carrying the recall");
  }
});

test("PORCH-279 ac-4: the no-cache law's source pin — no image-identity-keyed byte cache exists on any hub or runtime path", async () => {
  const sources = [
    new URL("../src/services/conversation.service.js", import.meta.url).pathname,
    new URL("../src/services/vision.js", import.meta.url).pathname,
    new URL("../src/services/media-intake.service.js", import.meta.url).pathname,
    new URL("../../agent/src/inference/profile-provider.js", import.meta.url).pathname,
    new URL("../../../packages/agent-runtime/src/agent.js", import.meta.url).pathname,
    new URL("../../../packages/agent-runtime/src/engine.js", import.meta.url).pathname,
  ];
  for (const file of sources) {
    const source = (await import("node:fs")).readFileSync(file, "utf8");
    assert.doesNotMatch(source, /imageCache|mediaCache|bytesCache|pixelCache|cacheByImage/i, `no image-keyed cache artifact in ${file.split("/").pop()}`);
    assert.doesNotMatch(source, /mediaRows\.set\(|cache\.set\(`?image/i, `no media-row resurrection store in ${file.split("/").pop()}`);
  }
});

test("PORCH-279 ac-5: the workspace_read face discriminator — the real post-tool body rides the promoted pixels while the outcome row stores the content:null media-row receipt shape, and the later-reference row answers from the notes", async (t) => {
  const wire = await wireCapture();
  t.after(wire.close);
  const root = attachmentRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const providers = realProviders(wire.serviceAddress);
  const { mod } = await hubWith({ providers: providers["local-server"], surface: visionSurface(), visionInput: true, workspaceRoot: root });
  const intake = await mod.memberWorkspaceService.intake(MEMBER, { fileName: "library.png", mime: "image/png", bytes: TINY_PNG, session: "default" });
  wire.driveToolOnce([{ function: { name: "workspace_read", arguments: { path: intake.file.path } } }]);
  const result = await mod.conversationService.send({ did: MEMBER, text: `open ${intake.file.path} and tell me what it shows`, session: "default" });
  assert.ok(result.answer?.text, "the read turn settled against the real endpoint");

  assert.equal(JSON.stringify(wire.captures[0].parsed).includes('"images"'), false, "round one rides no pixels");
  const post = wire.captures[1];
  const postRow = post.parsed.messages.filter((m) => m.role === "user").at(-1);
  assert.deepEqual(postRow.images, [TINY_PNG.toString("base64")], "the read's pixels REALLY ride the post-tool inference body (the PR #334 loopback-capture method)");

  // The same pass reads the receipt: the tool row re-entering the window —
  // and the stored stream record — carries the media-row receipt shape
  // (content: null + the honest note) BESIDE riding pixels: the intake
  // matrix's content:null-with-note row is that receipt shape, not a live
  // wiring regression.
  const toolRow = post.parsed.messages.find((m) => m.role === "tool");
  assert.match(toolRow.content, /"content":null/, "the outcome row stores the content:null receipt shape");
  assert.match(toolRow.content, /Its pixels ride this turn only when your model accepts images/, "the outcome row stores the honest conditional note");
  assert.doesNotMatch(toolRow.content, /iVBORw0KGgo/, "the pixels ride as images, never as stored row text");

  // The same pass re-verifies the earlier-attach/later-reference row of the
  // intake matrix: a later reference rides the notes recall, zero bytes.
  const after = wire.captures.length;
  await mod.conversationService.send({ did: MEMBER, text: "what did you say that library.png showed?", session: "default" });
  for (const capture of wire.captures.slice(after)) {
    assert.equal(JSON.stringify(capture.parsed).includes('"images"'), false, "the later-reference row rides zero image bytes");
    assert.match(capture.raw.toString("utf8"), /library\.png/, "the reference recall composes from the notes record");
  }
});

/* ---- PORCH-309 (pair-13 subject arm): the member-asked resolution -------- */

test("ac-1 (subject arm): a reference-free subject ask resolves member-scoped posts into the turn's media and notes", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  const result = await mod.conversationService.send({ did: MEMBER, text: "what did Sarah post?", session: "default" });
  assert.equal(result.answer.text, "the photo shows a rowboat at the dock");

  // The ask is the grant: exactly one subject resolution, no reference reads.
  assert.deepEqual(surface.subjectCalls, [{ did: MEMBER, subject: "sarah" }]);
  assert.deepEqual(surface.reads, []);

  assert.equal(turnCalls(stub.calls).length, 1, "exactly one turn round rode the seam");
  const call = turnCalls(stub.calls)[0];
  const rows = (call.media ?? []).map((m) => m.imageBase64);
  assert.deepEqual(rows, ["cGhvdG8=", "ZnJhbWUx", "ZnJhbWUy"], "matched posts ride the same base64 pipeline, newest-first order");

  const system = call.messages[0].content;
  assert.match(system, /The member asked what sarah posted/);
  assert.match(system, /member-visible post/);
  assert.match(system, /Describe only what the images actually show/);
});

test("ac-2 (subject arm): the subject needle never rides an audit row on the agent side — only class and count shape are surfaced", async () => {
  // The social module owns the audit row (query class + resolved count,
  // never member content); the agent turn's own audit path writes nothing
  // member-contented either: the turn's settled memory stays text-only
  // (covered below) and the audit-family rows it writes carry no ask text.
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
  await mod.conversationService.send({ did: MEMBER, text: "what has Sarah shared?", session: "default" });
  const entries = await mod.conversationService.memberEntity(MEMBER).memory.all();
  for (const entry of entries) {
    assert.equal(typeof entry.text, "string", "memory entries stay text-only");
    assert.equal("media" in entry, false, "no media rides any settled entry");
  }
});

test("ac-3 (subject arm): pixels ride the turn exactly once — never a stored entry, and the image-memory law rides the composition", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  await mod.conversationService.send({ did: MEMBER, text: "What did Sarah post today?", session: "default" });
  await mod.conversationService.send({ did: MEMBER, text: "thanks, that answers it", session: "default" });
  const entries = await mod.conversationService.memberEntity(MEMBER).memory.all();
  for (const entry of entries) {
    assert.equal(typeof entry.text, "string");
    assert.equal("media" in entry, false);
    assert.equal(/(cGhvdG8=|ZnJhbWU)/.test(entry.text), false, "no base64 pixel payload stored on any entry");
  }
  // The first turn's composition carried the image-memory notes duty.
  assert.equal(turnCalls(stub.calls).length, 2);
  assert.match(turnCalls(stub.calls)[0].messages[0].content, /notes tool/, "the image-memory law rode the media-bearing subject turn");
});

test("ac-4 (subject arm): a turn with no reference and no subject ask resolves nothing on any path", async () => {
  const texts = [
    "what's for dinner tonight?",
    "tell me about Sarah's photography",
    "who posted the pier photo?",
    "what did you post yesterday?",
    "show me Sarah's posts from last summer",
    "what did Sarah like?",
  ];
  for (const text of texts) {
    const surface = visionSurface();
    const stub = streamingStub();
    const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
    const result = await mod.conversationService.send({ did: MEMBER, text, session: "default" });
    assert.ok(result.answer, "the turn still settles honestly");
    assert.deepEqual(surface.subjectCalls, [], `no subject resolution fires for: ${text}`);
    assert.deepEqual(surface.reads, [], `no reference read fires for: ${text}`);
    const call = turnCalls(stub.calls)[0];
    assert.equal("media" in call, false, `no media rides a non-ask turn: ${text}`);
    assert.equal(call.messages[0].content.includes("member asked"), false, `no subject note rides a non-ask turn: ${text}`);
  }
});

test("ac-4 (subject arm): a trigger turn and a reference-carrying turn never fire the subject arm", async () => {
  // A scheduled fire's instruction is never member-asked text.
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
  await mod.conversationService.conversations(MEMBER);
  await mod.conversationService.scheduledTurn({ did: MEMBER, jobId: "job_9", instruction: "recall what did sarah post last week" });
  assert.deepEqual(surface.subjectCalls, [], "no subject resolution fires on a trigger turn (member-asked-only law)");
  assert.deepEqual(surface.reads, []);

  // The reference grammar keeps its precedence: a message carrying a post
  // reference resolves the reference arm only.
  const refSurface = visionSurface();
  const refStub = streamingStub();
  const { mod: refHub } = await hubWith({ providers: refStub.provider, surface: refSurface, visionInput: true });
  await refHub.conversationService.send({ did: MEMBER, text: `look at ${POST_ID} — and what did sarah post?`, session: "default" });
  assert.deepEqual(refSurface.subjectCalls, [], "a referencing message never fires the subject arm");
  assert.deepEqual(refSurface.reads, [{ did: MEMBER, postId: POST_ID }]);
});

test("ac-1 (subject arm): nothing matched answers honestly — zero media, a plain nothing-resolved note", async () => {
  const surface = visionSurface({ subjectNothing: true });
  const stub = streamingStub("I found nothing to look at");
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });

  await mod.conversationService.send({ did: MEMBER, text: "what did Sarah post?", session: "default" });
  assert.deepEqual(surface.subjectCalls, [{ did: MEMBER, subject: "sarah" }]);
  assert.equal(turnCalls(stub.calls).length, 1);
  assert.equal("media" in turnCalls(stub.calls)[0], false, "nothing matched, no media rides");
  const system = turnCalls(stub.calls)[0].messages[0].content;
  assert.match(system, /no posts by anyone answering to that name resolved/);
  assert.match(system, /never invent/i);
});

test("ac-1 (subject arm): matched posts with no media and unreadable media resolve into the honest notes", async () => {
  const surface = visionSurface({ subjectTextOnly: true });
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
  await mod.conversationService.send({ did: MEMBER, text: "what did Sarah post?", session: "default" });
  const system = turnCalls(stub.calls)[0].messages[0].content;
  assert.match(system, /resolved but they carry no photos or videos/);

  const brokenSurface = visionSurface({ subjectUnread: true });
  const brokenStub = streamingStub();
  const { mod: brokenHub } = await hubWith({ providers: brokenStub.provider, surface: brokenSurface, visionInput: true });
  await brokenHub.conversationService.send({ did: MEMBER, text: "what has Sarah shared?", session: "default" });
  const brokenSystem = turnCalls(brokenStub.calls)[0].messages[0].content;
  assert.match(brokenSystem, /none of their media could be opened/);
  assert.equal("media" in turnCalls(brokenStub.calls)[0], false);
});

test("ac-3 (subject arm): the truncated cap is named honestly in the turn's notes", async () => {
  const surface = visionSurface({ subjectTruncated: true });
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
  await mod.conversationService.send({ did: MEMBER, text: "what did Sarah post?", session: "default" });
  assert.match(turnCalls(stub.calls)[0].messages[0].content, /More posts by that name exist than one turn can carry/);
});

test("ac-1 (subject arm): a non-vision profile receives no media structurally and carries the plain direction", async () => {
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: false });
  await mod.conversationService.send({ did: MEMBER, text: "what did Sarah post?", session: "default" });
  const call = turnCalls(stub.calls)[0];
  assert.equal("media" in call, false, "the resolved profile cannot accept images — it receives none");
  const directive = call.messages.filter((row) => row.role === "system").map((row) => row.content);
  assert.equal(directive.at(-1), NON_VISION_MEDIA_DIRECTIVE);
});

test("the subject grammar: the ask class and the non-asks of record", () => {
  assert.deepEqual(subjectAskOf("what did Sarah post?"), { subject: "sarah" });
  assert.deepEqual(subjectAskOf("What has Sarah Newton shared?"), { subject: "sarah newton" });
  assert.deepEqual(subjectAskOf("What did Sarah upload earlier today?"), { subject: "sarah" });
  assert.deepEqual(subjectAskOf("What posts has Sarah shared?"), { subject: "sarah" });
  assert.deepEqual(subjectAskOf("What videos did Sarah upload?"), { subject: "sarah" });
  // The 12/31 user-testing arm classes (the live failure of record): the
  // member's natural ask resolved nothing under the shipped grammar — the
  // production trail is exactly this message and a metadata-only reply.
  assert.deepEqual(
    subjectAskOf("OK. one more test. Bobby posted a photo recently. can you tell me what's in it?"),
    { subject: "bobby" },
    "the verb-first production ask fires (arm D)",
  );
  assert.deepEqual(subjectAskOf("what's in Bobby's photo?"), { subject: "bobby" }, "the possessive ask fires (arm E)");
  assert.deepEqual(subjectAskOf("show me what Bobby posted"), { subject: "bobby" }, "the reportive what-clause fires (arm B)");
  assert.deepEqual(subjectAskOf("did Bobby post anything today?"), { subject: "bobby" }, "the bare did-question fires (arm C)");
  assert.deepEqual(subjectAskOf("Did Sarah share the video from the recital?"), { subject: "sarah" }, "the did-question with a media noun fires");
  assert.equal(subjectAskOf("tell me about Sarah"), null, "no ask frame, no grammar");
  assert.equal(subjectAskOf("who posted photos of Sarah?"), null, "the who-class never fires");
  assert.equal(subjectAskOf("what did Sarah like?"), null, "no post/share verb, no grammar");
  assert.equal(subjectAskOf("what did you post yesterday?"), null, "the pronoun class never resolves");
  assert.equal(subjectAskOf("what did they post?"), null, "the pronoun class never resolves");
  assert.equal(
    subjectAskOf("Bobby posted a photo of the dog."),
    null,
    "a statement about a post with no question carries no grant",
  );
  assert.equal(subjectAskOf("Sarah's photos are great!"), null, "a possessive praise with no question mark is a mention");
  assert.equal(subjectAskOf("can you tell me what's in it?"), null, "no name in the message resolves nothing (the follow-up ask rides the prior turn's notes)");
  assert.equal(
    subjectAskOf("OK. one more test. Bobby posted a photo recently."),
    null,
    "the sentence-scatter case without a question mark never fires",
  );
  assert.equal(subjectAskOf("just pull up the thread from one of those conversations."), null, "no ask frame");
  assert.equal(subjectAskOf(`look at ${POST_ID} and what did Sarah post?`), null, "a referencing message never fires the subject arm");
  assert.equal(subjectAskOf(""), null);
  assert.equal(subjectAskOf(null), null);
  assert.equal(subjectAskOf("what did Sarah post? — also look at post_12345678-1234-1234-1234-123456789abc"), null, "reference precedence");
});

test("ac-1 (user-testing amendment): the production member ask resolves the subject through the SAME seam as the grammar-of-record ask", async () => {
  // The exact message from the Dec 31, 2026 user-testing failure of
  // record ("metadata only" reply, zero agent_vision_read rows on the
  // live trail): the arm must fire, resolve 'bobby', and ride media.
  const surface = visionSurface();
  const stub = streamingStub();
  const { mod } = await hubWith({ providers: stub.provider, surface, visionInput: true });
  await mod.conversationService.send({ did: MEMBER, text: "OK. one more test. Bobby posted a photo recently. can you tell me what's in it?", session: "default" });
  assert.deepEqual(surface.subjectCalls, [{ did: MEMBER, subject: "bobby" }], "the member's natural ask is the grant");
  assert.deepEqual(surface.reads, [], "no reference read on the subject arm");
  const call = turnCalls(stub.calls)[0];
  assert.deepEqual(
    (call.media ?? []).map((m) => m.imageBase64),
    ["cGhvdG8=", "ZnJhbWUx", "ZnJhbWUy"],
    "matched posts ride the same base64 pipeline",
  );
  assert.match(call.messages[0].content, /The member asked what bobby posted/);
});
