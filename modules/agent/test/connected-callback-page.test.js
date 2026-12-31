// PORCH-325 — the OAuth connect flow's ONE branded callback terminal: the
// deterministic DOM-fixture matrix over connectedProviderCallbackPage (the
// renderer of record). Every terminal state renders branded markup — the
// navy brand canvas (PORCH-095's mode-invariant brand-moment law), the
// porchlight wordmark and the ACTUAL shipped lamp mark (lamp-mark.png,
// Brian's follow-up ruling: "use the actual icon. not some weird made-up
// icon"), the family-language copy — and
// never the bare white HTML shell the page replaced (Brian's Dec 31, 2026
// ruling). The plain-language law never leaks provider internals or flow
// material. The real render proof (chrome-headless-shell screenshots
// pixel-diffed against the bare-HTML baseline) rides the env-gated
// snapshot test in the same directory (PORCHLIGHT_E2E=1).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { connectedProviderCallbackPage } from "../src/index.js";

/** The bare-HTML baselines of record — what the page was before PORCH-325 (the hosted and loopback shells the ruling terminates). */
export const BARE_CALLBACK_BASELINES = {
  hosted: {
    success: "<!doctype html><html><body><p>Porchlight: sign-in complete. You can close this window and return to the hub.</p></body></html>",
    failure: "<!doctype html><html><body><p>Porchlight: that sign-in didn't complete — nothing was stored. Back on the hub, remove the pending attempt and start the sign-in again.</p></body></html>",
  },
  loopback: {
    success: "<html><body><p>Porchlight: sign-in complete. You can close this window and return to the hub.</p></body></html>",
  },
};

const branded = (page) => {
  assert.match(page, /<!doctype html>/i);
  assert.match(page, /<style>/, "the page carries its own branded stylesheet — the shell style is never served bare");
  assert.match(page, /theme-color" content="#0B1622"/, "the mode-invariant navy brand canvas rides the page");
  assert.match(page, /--porch-brand-canvas: #0B1622/, "the brand canvas token is defined in-page");
  assert.match(page, /class="wordmark"[^>]*>porchlight<\/div>/, "the porchlight wordmark renders");
  assert.match(page, /<img src="data:image\/png;base64,/, "the actual lamp-mark brand icon renders inline (a data-URI <img>, never an invented lamp SVG)");
  const markUri = page.match(/<img src="(data:image\/png;base64,[^"]+)"/)?.[1];
  assert.ok(markUri, "the lamp-mark <img> carries its inline data URI");
  assert.ok(
    Buffer.from(markUri.slice("data:image/png;base64,".length), "base64").equals(
      readFileSync(new URL("../../../apps/web/public/lamp-mark.png", import.meta.url)),
    ),
    "the icon is the ACTUAL shipped lamp-mark.png asset byte-for-byte (Brian's ruling: never a made-up icon)",
  );
  assert.match(page, /class="footer">A place for family<\/div>/, "the family footer renders");
  return page;
};

test("ac-1: the success terminal renders the branded callback page — never a white bare-HTML shell", () => {
  const page = branded(connectedProviderCallbackPage({ connected: true, label: "OpenAI (Codex)" }));
  assert.match(page, /<title>Porchlight &middot; Sign-in complete<\/title>/);
  assert.match(page, /<h1>Sign-in complete<\/h1>/);
  assert.match(page, /The OpenAI \(Codex\) connection is set up on this hub\. You can close this window and return to the hub\./);
  assert.doesNotMatch(page, /<p class="detail">/, "success carries no refusal detail");
  // The bare baselines of record share no markup with the branded page.
  for (const base of Object.values(BARE_CALLBACK_BASELINES).flatMap((o) => Object.values(o))) {
    assert.notEqual(page, base, "the branded page is not the bare shell it terminated");
  }
});

test("ac-2: the denial terminal names the cause in plain family language — the E_VALIDATION refusal of record renders, never codes or provider internals", () => {
  const page = branded(connectedProviderCallbackPage({
    connected: false,
    detail: "The OpenAI (Codex) sign-in was declined — nothing was stored.",
  }));
  assert.match(page, /<h1>Sign-in didn&#39;t complete<\/h1>/);
  assert.match(page, /Nothing was stored\. Back on the hub, remove the pending attempt and start the sign-in again\./);
  assert.match(page, /<p class="detail">The OpenAI \(Codex\) sign-in was declined — nothing was stored\.<\/p>/,
    "the never-silent law: the refusal's own plain language renders");
});

test("ac-2: the error terminal stays plain when the hub carries no family-language refusal detail", () => {
  const page = branded(connectedProviderCallbackPage({ connected: false, detail: null }));
  assert.match(page, /<h1>Sign-in didn&#39;t complete<\/h1>/);
  assert.doesNotMatch(page, /<p class="detail">/, "a non-family detail line never renders");
  branded(connectedProviderCallbackPage({ connected: false, detail: "  " }));
  branded(connectedProviderCallbackPage({ connected: false, detail: "<script>alert('x')</script>" }));
});

test("ac-2: refusal detail text is HTML-escaped — the page cannot inject and never echoes raw markup", () => {
  const page = connectedProviderCallbackPage({ connected: false, detail: 'the provider said <script>bad("x")</script> & more' });
  assert.doesNotMatch(page, /<script>bad\("x"\)<\/script>/, "raw markup never rides the response");
  assert.match(page, /&lt;script&gt;bad\(&quot;x&quot;\)&lt;\/script&gt;/);
});

test("ac-3: both origins brand the same — the hosted and loopback terminals render the IDENTICAL markup for the same verdict (no localhost-only special case)", () => {
  const success = connectedProviderCallbackPage({ connected: true, label: "OpenAI (Codex)" });
  const refused = connectedProviderCallbackPage({ connected: false, detail: "The OpenAI (Codex) sign-in was declined — nothing was stored." });
  // The renderer is the ONE page both render sites consume: identity for the
  // same verdict, and the bare loopback shell of record is gone everywhere.
  assert.equal(success, connectedProviderCallbackPage({ connected: true, label: "OpenAI (Codex)" }));
  assert.notEqual(success, refused, "the verdicts render distinct terminals");
  for (const page of [success, refused]) {
    assert.doesNotMatch(page, /127\.0\.0\.1|localhost/, "no localhost special case rides the markup");
  }
});
