import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, createMemoryStore, normalizeConfig } from "@porchlight/shared";
import type { PorchlightConfig, StoreLike } from "@porchlight/shared";
import { BootstrapService } from "../src/services/bootstrap.service.js";
import { createServer } from "../src/router.js";
import type { Probe } from "../src/dependencies.js";

/**
 * PORCH-240 (mount law, live HTTP; amended of record Dec 18/19 — the URL
 * carries the member id): the workspace virtual directory mounts through
 * the REAL hub app factory — the serving family claims the member-scoped
 * URL namespace of record `/<member id>/<workspace path>` (extension-
 * carrying paths naming their member) after every hub surface, refuses
 * every anonymous request with the family's 401, and never claims the
 * SPA's own namespace (its client routes and static assets). The family's
 * member-scoped behavior itself is pinned in the agent module's serving
 * suite (grant, member match, jail, isolation matrix — one seam).
 */

function mutableConfig(): PorchlightConfig {
  return normalizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as PorchlightConfig);
}

const OK_PROBES: { mongo: Probe; redis: Probe } = { mongo: async () => "ok", redis: async () => "ok" };

test("the workspace virtual directory mounts last: the family claims workspace paths, the SPA's namespace stands, and every anonymous request refuses", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "porch-virtual-mount-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // The hub's SPA root stand-in: the app factory serves its own surface here.
  const webRoot = join(home, "web");
  mkdirSync(webRoot, { recursive: true });
  writeFileSync(join(webRoot, "index.html"), "<html>SPA-DOC</html>");
  writeFileSync(join(webRoot, "icon-192.png"), "SPA-ICON");
  const config = mutableConfig();
  config.hub.httpPort = 0;
  const db = createMemoryStore();
  const bootstrap = new BootstrapService(db as unknown as StoreLike, config, join(home, "porchlight"));
  const app = createServer({
    store: db,
    readiness: OK_PROBES,
    config,
    bootstrap,
    webRoot,
  });
  const { promise, resolve } = Promise.withResolvers<number>();
  const listener = app.listen(0, () => {
    const address = listener.address();
    const port = typeof address === "object" && address ? address.port : 0;
    resolve(port);
  });
  t.after(() => listener.close());
  const port = await promise;

  // The family claims a member-scoped workspace path and refuses the
  // anonymous request (no grant): never a serve, never a leak-through.
  const anonymousPage = await fetch(`http://127.0.0.1:${port}/did%3Aporch%3Aany-member/snek/castles/report.html`);
  assert.equal(anonymousPage.status, 401, "the anonymous page load refuses through the family");
  const anonymousBody = (await anonymousPage.json()) as { code?: string };
  assert.match(String(anonymousBody?.code ?? ""), /E_MUST_SIGN_IN/, "the refusal is the family's own vocabulary");

  // The SPA's client route keeps its own document (extension-less paths are
  // never claimed), and the SPA's static namespace stands.
  const clientRoute = await fetch(`http://127.0.0.1:${port}/some/client-route`);
  assert.equal(clientRoute.status, 200);
  assert.ok((await clientRoute.text()).includes("SPA-DOC"), "the SPA's own fall-through serves its document");
  const icon = await fetch(`http://127.0.0.1:${port}/icon-192.png`);
  assert.ok((await icon.text()).includes("SPA-ICON"), "the SPA's static asset namespace wins ahead of the family");

  // The hub's own API prefixes ride untouched.
  const api = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.notEqual(api.status, 401, "the /api prefix rides the hub's own routers");
  assert.ok(existsSync(webRoot), "the stand-in stays in place (no factory mutation)");
});
