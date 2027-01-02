// PORCH-344 device recovery: the stranded-device surface renders the
// recovery entry (never the join or signup flow), copy carries zero DID,
// key, or token strings, and the console recovery family renders the
// re-home list with the honest zero state and the named lost-key path.
// The components bundle with esbuild and render with react-dom/server
// (the agent-chat.test.js render pattern).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToString } from "react-dom/server";
import { build } from "esbuild";
import { createElement as h } from "react";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const tmpRoot = join(here, `.tmp-rehome-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];

let Surface = null;
async function surfaces() {
  if (Surface) return Surface;
  await build({
    stdin: {
      contents: 'export { ReHomeScreen, ReHomeListCard } from "./src/device-recovery.jsx";',
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "rehome.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "rehome.built.mjs"));
  return Surface;
}

test("the stranded-device surface renders the recovery entry, never join or signup copy, with zero DID/key/token strings (ac-3)", async () => {
  const { ReHomeScreen } = await surfaces();
  const html = renderToString(
    h(ReHomeScreen, { token: "rh-token", actions: {}, navigate: () => {} }),
  );
  assert.ok(html.includes("Bring this device home"), "the recovery entry heading renders");
  assert.ok(html.includes("Reading this device"), "the vault read renders while the saved registrations load");
  assert.ok(!/join|signup|create an account/i.test(html), "the join and signup flow never renders on this door");
  const bindingRows = renderToString(
    h(ReHomeScreen, {
      token: "rh-token",
      seedBindings: [{ origin: "https://dead.example", did: "did:porch:abc0def", deviceId: "dev_1" }],
      actions: {},
      navigate: () => {},
    }),
  );
  assert.ok(bindingRows.includes("Saved device"), "a binding renders by its device row, never its identifier");
    assert.ok(!bindingRows.includes("did:porch"), "zero DID strings in copy");
  const emptyRows = renderToString(h(ReHomeScreen, { token: "rh-token", seedBindings: [], actions: {}, navigate: () => {} }));
  assert.ok(emptyRows.includes("device link instead"), "a no-binding device names the owner-sent fresh-bind path, never signup");
  assert.ok(!bindingRows.includes("rh-token"), "the link token never renders");
});

test("the console recovery family renders the honest zero state and one mint affordance per registration (ac-4, ac-5)", async () => {
  const { ReHomeListCard } = await surfaces();
  const members = [
    { did: "did:porch:aaa", name: "Sophie" },
    { did: "did:porch:bbb", name: "June" },
  ];
  const noDevices = {
    availability: {},
    allDevices: [],
  };
  const empty = renderToString(h(ReHomeListCard, { data: noDevices, actions: {} }));
  assert.ok(empty.includes("No devices are registered here yet."), "the honest zero state renders for a hub with no registrations");

  const minted = [];
  const data = {
    availability: {},
    allDevices: [
      { _id: "reg_1", did: "did:porch:aaa", status: "active", label: "Kitchen tablet" },
      { _id: "reg_2", did: "did:porch:bbb", status: "revoked", label: "Old phone" },
      { _id: "reg_3", did: "did:porch:ccc", status: "active", label: "The other device" },
    ],
  };
  const mintAction = (registrationId) => { minted.push(registrationId); return Promise.resolve({ registrationId, linkUrl: `https://hub.new/re-home/rh-${registrationId}` }); };
  const htmlWithMint = renderToString(
    h(ReHomeListCard, { data, members, actions: { mintRehomeLink: mintAction }, onFreshBind: () => {} }),
  );
  // Live registrations offer the ONE mint-on-demand link; a stale (revoked)
  // registration is the revocation's work, never a re-home target.
  assert.ok(htmlWithMint.includes("Sophie"), "a registration renders by its resolved member name");
  assert.ok(!htmlWithMint.includes("did:porch"), "zero DID strings on the console recovery family");
  assert.ok(htmlWithMint.includes("Make re-home link"), "the mint-on-demand affordance renders");
  const mintCount = htmlWithMint.match(/Make re-home link/g)?.length ?? 0;
  assert.equal(mintCount, 2, "one link affordance per LIVE registration only (the revoked row sits out)");
  assert.ok(htmlWithMint.includes("lost-key path"), "the fresh-bind path renders NAMED as the lost-key path");
  // Without the fresh-bind affordance the lost-key path copy sits out — it
  // is never the default affordance of a healthy keyed device.
  const htmlWithoutFresh = renderToString(
    h(ReHomeListCard, { data, members, actions: { mintRehomeLink: mintAction } }),
  );
  assert.ok(!htmlWithoutFresh.includes("lost-key path"), "no fresh-bind affordance, no lost-key copy");
  assert.equal(minted.length, 0, "rendering mints nothing");
});
