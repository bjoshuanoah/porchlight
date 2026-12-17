// PORCH-189: the single managed egress path — the guard set (loopback,
// link-local, private ranges, hub-origin, .local hostnames, resolved
// internal addresses), the plain-language refusals, the response ceilings
// (timeout + size bound with a marked truncation), and the hub-local audit
// row every call lands (a refusal included). Nothing about a call leaves
// the hub.

import { test } from "node:test";
import assert from "node:assert/strict";

import { ManagedEgressService, classifyInternal } from "../src/services/egress.service.js";
import { AgentAuditService } from "../src/services/audit.service.js";

function hub(fetchImpl, resolveImpl = null, overrides = {}) {
  const store = { rows: [] };
  const audit = new AgentAuditService({
    async insertOne(row) { store.rows.push(row); },
    async find() { return [...store.rows]; },
  }, () => "2026-12-14T00:00:00Z");
  const egress = new ManagedEgressService({
    audit,
    selfOrigins: overrides.selfOrigins ?? ["https://porch.example"],
    fetch: fetchImpl,
    resolve: resolveImpl,
    ...(overrides.grants != null ? { grants: overrides.grants } : {}),
    ...(overrides.timeoutMs != null ? { timeoutMs: overrides.timeoutMs } : {}),
    ...(overrides.maxBytes != null ? { maxBytes: overrides.maxBytes } : {}),
    now: () => "2026-12-14T00:00:00Z",
  });
  return { egress, rows: store.rows };
}

function response({ status = 200, body = "hello", contentType = "text/plain" } = {}) {
  const encoded = Buffer.from(body, "utf8");
  return {
    status,
    headers: new Map([["content-type", contentType]]),
    body: {
      getReader() {
        let sent = false;
        return {
          read: async () => {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: encoded };
          },
          cancel: async () => {},
        };
      },
    },
  };
}

test("egress: an external call routes the service and lands its hub-local audit row", async () => {
  const seen = [];
  const { egress, rows } = hub(async (url, init) => {
    seen.push({ url, init });
    return response({ body: "hello world" });
  });
  const outcome = await egress.request({ tool: "web_fetch", memberId: "did:porch:member", url: "https://example.org/page", method: "GET" });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body, "hello world");
  assert.deepEqual(seen.map((s) => s.url), ["https://example.org/page"]);
  const row = rows.find((r) => r.type === "tool-egress");
  assert.ok(row, "the call is audited hub-locally");
  assert.equal((row.detail ?? {}).tool, "web_fetch");
  assert.equal((row.detail ?? {}).outcome ?? "recorded", "recorded");
  assert.equal((row.detail ?? {}).targetHost, "example.org");
  assert.equal((row.detail ?? {}).hostClass, "external");
});

test("egress: loopback, link-local, private-range, and hostname-local targets refuse with plain language, and the transport never runs", async () => {
  const cases = [
    ["http://127.0.0.1:9/x", "loopback"],
    ["http://localhost/x", "loopback"],
    ["http://169.254.169.254/latest", "link-local"],
    ["http://10.1.2.3/x", "internal"],
    ["http://192.168.1.4/x", "internal"],
    ["http://172.16.0.9/x", "internal"],
    ["http://nas.fam.local/x", null],
    ["ftp://files.example.org/x", null],
  ];
  for (const [url, cls] of cases) {
    const seen = [];
    const { egress, rows } = hub(async (u) => { seen.push(u); return response(); });
    await assert.rejects(
      () => egress.request({ tool: "web_fetch", memberId: "m", url }),
      (cause) => cause.code === "E_EGRESS_REFUSED",
      `expected a guard refusal for ${url}`,
    );
    assert.deepEqual(seen, [], `the transport never ran for ${url}`);
    const row = rows.find((r) => r.type === "tool-egress");
    assert.ok(row, `${url} lands its refusal row`);
    if (cls) assert.equal((row.detail ?? {}).hostClass, cls, url);
    assert.ok(
      typeof (row.detail ?? {}).reason === "string" && (row.detail ?? {}).reason.length > 0,
      `${url} refuses with plain language`,
    );
  }
});

test("egress: the hub's own origins refuse (hub-origin guard)", async () => {
  const seen = [];
  const { egress, rows } = hub(async (u) => { seen.push(u); return response(); }, null, { selfOrigins: ["https://porch.example"] });
  await assert.rejects(
    () => egress.request({ tool: "web_fetch", memberId: "m", url: "https://porch.example/api/health" }),
    (cause) => cause.code === "E_EGRESS_REFUSED",
  );
  assert.match(String((rows[0].detail ?? {}).reason), /hub's own origin/);
  assert.deepEqual(seen, []);
});

test("egress: a hostname that RESOLVES to an internal address refuses exactly as the literal address does", async () => {
  const seen = [];
  const { egress, rows } = hub(async (u) => { seen.push(u); return response(); }, async (_host) => [{ address: "10.0.0.9", family: 4 }]);
  await assert.rejects(
    () => egress.request({ tool: "web_fetch", memberId: "m", url: "https://rebind.attacker.example/x" }),
    (cause) => cause.code === "E_EGRESS_REFUSED",
  );
  assert.match(String((rows[0].detail ?? {}).reason), /resolved to the internal address 10\.0\.0\.9/);
  assert.deepEqual(seen, [], "the call is cut before any byte leaves the hub");
});

test("egress: the response ceiling binds at maxBytes and names the bound (a truncation, never a transport failure)", async () => {
  const { egress } = hub(async () => response({ body: "x".repeat(50) }), null, { maxBytes: 10 });
  const outcome = await egress.request({ tool: "web_fetch", memberId: "m", url: "https://example.org/big" });
  assert.equal(outcome.truncated, true);
  assert.equal(outcome.bytes, 10);
  assert.equal(outcome.body.length, 10);
});

test("egress: the request ceiling cuts a site that never answers, with its audited row", async () => {
  const slowFetch = (url, init) =>
    new Promise((_, reject) => {
      const keepAlive = setTimeout(() => {}, 60_000);
      init.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(keepAlive);
          const e = new Error("aborted");
          e.name = "TimeoutError";
          reject(e);
        },
        { once: true },
      );
    });
  const { egress, rows } = hub(slowFetch, null, { timeoutMs: 30 });
  await assert.rejects(
    () => egress.request({ tool: "web_fetch", memberId: "m", url: "https://slow.example.net/x" }),
    (cause) => cause.code === "E_EGRESS_FAILED" && /time ceiling/.test(cause.message),
  );
  assert.equal(rows.length, 1, "the failed call is also audited, hub-locally");
});

test("egress: no member credential ever rides a fetch (the family-safety pin)", async () => {
  const seen = [];
  const { egress } = hub(async (url, init) => { seen.push(init); return response(); });
  await egress.request({
    tool: "web_fetch",
    memberId: "m",
    url: "https://example.org/x",
    headers: { Accept: "text/html", Authorization: "Bearer member-secret", Cookie: "session=member" },
  });
  assert.equal(seen[0].headers.Authorization, undefined);
  assert.equal(seen[0].headers.Cookie, undefined);
  assert.equal(seen[0].headers.Accept, "text/html");
});

test("classifyInternal: the range table of record", () => {
  assert.equal(classifyInternal("127.0.0.1"), "loopback");
  assert.equal(classifyInternal("169.254.0.1"), "link-local");
  assert.equal(classifyInternal("10.0.0.1"), "internal");
  assert.equal(classifyInternal("172.31.255.255"), "internal");
  assert.equal(classifyInternal("192.168.0.1"), "internal");
  assert.equal(classifyInternal("100.64.0.1"), "internal");
  assert.equal(classifyInternal("::1"), "loopback");
  assert.equal(classifyInternal("fe80::1"), "link-local");
  assert.equal(classifyInternal("fd12::1"), "internal");
  assert.equal(classifyInternal("example.org"), null);
  assert.equal(classifyInternal("8.8.8.8"), null);
});

// ───────── PORCH-252: the per-member local-network grant admission ─────────

const MODEL_HOST_URL = "http://127.0.0.1:11434/api/generate";

test("PORCH-252 ac-1: an ungranted member's local target refuses with plain language naming the owner as the fix path, and the standing audit row lands", async () => {
  const { egress, rows } = hub(async () => { throw new Error("the transport must never run"); });
  await assert.rejects(
    () => egress.request({ tool: "web_fetch", memberId: "m", url: MODEL_HOST_URL }),
    (cause) => cause.code === "E_EGRESS_REFUSED",
  );
  const row = rows.find((r) => r.type === "tool-egress");
  assert.ok(row, "the standing internal-range refusal row lands");
  assert.equal((row.detail ?? {}).hostClass, "loopback");
  assert.match(String((row.detail ?? {}).reason), /owner/);
  assert.match(String((row.detail ?? {}).reason), /local network access/);
  assert.ok((row.detail ?? {}).reason.includes("127.0.0.1"));
});

test("PORCH-252 ac-1: an ungranted member's hub-origin and private-range refusals carry the same owner fix-path copy", async () => {
  for (const [url, cls] of [["https://porch.example/api/health", "hub-origin"], ["http://192.168.1.4/x", "internal"]]) {
    const { egress, rows } = hub(async () => { throw new Error("the transport must never run"); });
    await assert.rejects(
      () => egress.request({ tool: "web_fetch", memberId: "m", url, }),
      (cause) => cause.code === "E_EGRESS_REFUSED",
      `expected a refusal for ${url}`,
    );
    const row = rows.find((r) => r.type === "tool-egress");
    assert.equal((row.detail ?? {}).hostClass, cls, url);
    assert.match(String((row.detail ?? {}).reason), /owner grants the member local network access/, url);
  }
});

test("PORCH-252 ac-2: a granted member's loopback call (the local model host) admits through the SAME managed path and the audit row carries the local-target class", async () => {
  const seen = [];
  const { egress, rows } = hub(
    async (url) => { seen.push(url); return response({ body: "{\"model\":\"qwen4\"}", contentType: "application/json" }); },
    null,
    { grants: async (memberId) => memberId === "granted" },
  );
  const outcome = await egress.request({ tool: "web_fetch", memberId: "granted", url: MODEL_HOST_URL });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.body, "{\"model\":\"qwen4\"}");
  assert.deepEqual(seen, [MODEL_HOST_URL], "one managed path — the transport ran through the service");
  const row = rows.find((r) => r.type === "tool-egress");
  assert.ok(row);
  assert.equal((row.detail ?? {}).hostClass, "loopback", "the audit row carries the local-target class");
  assert.equal((row.detail ?? {}).targetHost, "127.0.0.1");
});

test("PORCH-252 ac-2: a granted member's private-range, localhost-hostname, .local-hostname, and hub-origin targets all admit; no hub-origin refusal exists for them", async () => {
  for (const url of ["http://192.168.1.10/nas", "http://localhost:8080/api", "http://nas.fam.local/x", "https://porch.example/api/health"]) {
    const seen = [];
    const { egress } = hub(
      async (u) => { seen.push(u); return response({ body: "ok" }); },
      null,
      { selfOrigins: ["https://porch.example"], grants: async () => true },
    );
    const outcome = await egress.request({ tool: "web_fetch", memberId: "m", url });
    assert.equal(outcome.ok, true, url);
    assert.deepEqual(seen, [url], `${url} rode the managed transport`);
  }
  // The hub-origin class admits granted — its audit row carries the class.
  const { egress, rows } = hub(async () => response({ body: "ok" }), null, { selfOrigins: ["https://porch.example"], grants: async () => true });
  await egress.request({ tool: "web_fetch", memberId: "m", url: "https://porch.example/api/health" });
  assert.equal((rows[0].detail ?? {}).hostClass, "hub-origin");
});

test("PORCH-252 ac-2: a granted member's private-range class carries 'local' in the audit row", async () => {
  const { egress, rows } = hub(async () => response({ body: "ok" }), null, { grants: async () => true });
  await egress.request({ tool: "web_fetch", memberId: "m", url: "http://192.168.1.10/nas" });
  assert.equal((rows[0].detail ?? {}).hostClass, "local");
});

test("PORCH-252 ac-2: a granted member's DNS-resolved LAN hostname admits and its refusal copy never appears; an ungranted one refuses with the resolved-address evidence", async () => {
  const resolve = async (_host) => [{ address: "192.168.1.50", family: 4 }];
  const granted = hub(async () => response({ body: "ok" }), resolve, { grants: async () => true });
  const ok = await granted.egress.request({ tool: "web_fetch", memberId: "m", url: "https://nas.home.example/x" });
  assert.equal(ok.ok, true);
  assert.equal((granted.rows[0].detail ?? {}).hostClass, "local");
  const ungranted = hub(async () => { throw new Error("the transport must never run"); }, resolve);
  await assert.rejects(() => ungranted.egress.request({ tool: "web_fetch", memberId: "m", url: "https://nas.home.example/x" }), (cause) => cause.code === "E_EGRESS_REFUSED");
  assert.match(String((ungranted.rows[0].detail ?? {}).reason), /resolved to the internal address 192\.168\.1\.50/);
  assert.match(String((ungranted.rows[0].detail ?? {}).reason), /owner grants the member local network access/);
});

test("PORCH-252 ac-2: link-local refuses even for a granted member (the build call of record)", async () => {
  const seen = [];
  const { egress, rows } = hub(async () => { seen.push(1); return response(); }, null, { grants: async () => true });
  await assert.rejects(
    () => egress.request({ tool: "web_fetch", memberId: "m", url: "http://169.254.169.254/latest" }),
    (cause) => cause.code === "E_EGRESS_REFUSED",
  );
  assert.deepEqual(seen, []);
  assert.equal((rows[0].detail ?? {}).hostClass, "link-local");
});

test("PORCH-252 ac-2/ac-3: the flip applies live — the same service instance refuses before the grant and admits after it, with no restart", async () => {
  let grantedState = false;
  const seen = [];
  const { egress, rows } = hub(
    async (u) => { seen.push(u); return response({ body: "ok" }); },
    null,
    { grants: async () => grantedState },
  );
  await assert.rejects(
    () => egress.request({ tool: "web_fetch", memberId: "m", url: MODEL_HOST_URL }),
    (cause) => cause.code === "E_EGRESS_REFUSED",
  );
  assert.deepEqual(seen, [], "the pre-grant call never reached the transport");
  grantedState = true; // the owner's flip landed its grant document; nothing restarted
  const admitted = await egress.request({ tool: "web_fetch", memberId: "m", url: MODEL_HOST_URL });
  assert.equal(admitted.ok, true, "the post-grant call admits live");
  assert.deepEqual(seen, [MODEL_HOST_URL]);
  assert.equal((rows[rows.length - 1].detail ?? {}).hostClass, "loopback");
  assert.equal((rows[0].detail ?? {}).outcome, "refused", "the refusal row stands beside the admission row");
});

test("PORCH-252 ac-2: a failing grant read refuses fail-closed (never an admission the seam could not support)", async () => {
  const { egress } = hub(async () => response({ body: "ok" }), null, { grants: async () => { throw new Error("the grant store hiccuped"); } });
  await assert.rejects(
    () => egress.request({ tool: "web_fetch", memberId: "m", url: MODEL_HOST_URL }),
    (cause) => cause.code === "E_EGRESS_REFUSED",
  );
});
