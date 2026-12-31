// connected-callback-page.js — the OAuth connect flow's ONE branded
// callback terminal (PORCH-325, Brian's Dec 31, 2026 ruling: "let's update
// the page to be properly branded and not a white simple html page").
//
// The hub's callback terminal renders wherever the OAuth family completes:
// the hosted-origin callback route (the module's governance controller) AND
// the loopback listener's page (apps/server's connected-callback transport —
// the agent module imports no socket transport, boundary law PORCH-189, so
// the transport imports the page builder through @porchlight/agent's
// published entry instead of owning its own markup). One renderer, one
// vocabulary, both origins — "both origins brand the same" (ac-3).
//
// The page is a BRAND MOMENT, not an app surface (PORCH-095's boot law:
// the mode-invariant brand palette governs brand moments — the navy canvas,
// warm-cream ink, and amber glow family — not the app family's display-mode
// tokens, and never a white bare-HTML shell). Self-contained: no external
// assets, no fetches, no scripts — a loopback listener binds a naked socket
// with no static asset server, so the markup rides entirely inline.
//
// Plain family language ONLY (the never-silent law): the outcome names
// itself in the family's own words — no provider internals, no flow state,
// no codes. `detail` (when rendered) is the hub's own E_VALIDATION refusal
// of record, which is always family language by construction; anything
// else never renders (the controller and the loopback transport filter).

/** Minimal HTML escaping — every text slot escapes before it renders. */
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The branded callback page of record.
 * @param {{
 *   connected: boolean,
 *     The completion verdict: the callback landed (true) or the sign-in
 *     refused / never completed (false).
 *   label?: string | null,
 *     The plain-language provider label on success (connectedProviderLabel).
 *   detail?: string | null,
 *     The refusal's own plain-language line (an E_VALIDATION message of
 *     record) — only ever the hub's family language, never a raw code or a
 *     provider echo.
 * }} [verdict]
 * @returns {string} the full HTML document, self-contained
 */
export function connectedProviderCallbackPage({ connected, label = null, detail = null } = {}) {
  const title = connected ? "Sign-in complete" : "Sign-in didn't complete";
  const body = connected
    ? `The ${escapeHtml(label ?? "provider")} connection is set up on this hub. You can close this window and return to the hub.`
    : "Nothing was stored. Back on the hub, remove the pending attempt and start the sign-in again.";
  const detailLine = !connected && typeof detail === "string" && detail.trim().length > 0
    ? `<p class="detail">${escapeHtml(detail.trim())}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#0B1622" />
<title>Porchlight &middot; ${escapeHtml(title)}</title>
<style>
  /* PORCH-095 brand-moment law: the mode-invariant navy brand canvas, the
     warm-cream ink family, the amber glow accent — never the white bare
     page, never the display-mode app surfaces. */
  :root {
    --porch-brand-canvas: #0B1622;
    --porch-brand-ink: #FCFAE8;
    --porch-brand-muted: #B3A48B;
    --porch-brand-amber: #FFBE57;
    --porch-brand-amber-deep: #D88A24;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 20px;
    padding: 24px;
    background: var(--porch-brand-canvas);
    color: var(--porch-brand-ink);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    text-align: center;
    -webkit-font-smoothing: antialiased;
  }
  .mark {
    filter: drop-shadow(0 0 26px rgba(255, 190, 87, ${connected ? ".30" : ".10"}));
  }
  .wordmark {
    font-size: 21px;
    font-weight: 600;
    letter-spacing: .34em;
    text-indent: .34em;
    text-transform: lowercase;
    color: var(--porch-brand-ink);
  }
  .panel {
    max-width: 440px;
    padding: 20px 8px 0;
    border-top: 1px solid rgba(252, 250, 232, .18);
  }
  h1 {
    font-size: 24px;
    font-weight: 600;
    letter-spacing: -.01em;
    ${connected ? `color: var(--porch-brand-amber);` : `color: var(--porch-brand-ink);`}
  }
  p {
    margin-top: 12px;
    font-size: 15px;
    line-height: 1.55;
    color: var(--porch-brand-muted);
  }
  p.detail { margin-top: 16px; }
  .footer {
    margin-top: 8px;
    font-size: 12px;
    letter-spacing: .12em;
    text-transform: uppercase;
    color: rgba(179, 164, 139, .72);
  }
</style>
</head>
<body>
<div class="mark" aria-hidden="true">
  <svg width="76" height="76" viewBox="0 0 76 76" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="porch-lamp-glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#FFBE57" stop-opacity=".5" />
        <stop offset="55%" stop-color="#FFBE57" stop-opacity=".16" />
        <stop offset="100%" stop-color="#FFBE57" stop-opacity="0" />
      </radialGradient>
    </defs>
    <rect x="8" y="8" width="60" height="60" rx="16" fill="url(#porch-lamp-glow)" />
    <rect x="28" y="26" width="20" height="28" rx="6" fill="none" stroke="#FCFAE8" stroke-width="2" opacity=".88" />
    <rect x="31" y="16" width="14" height="7" rx="2.5" fill="none" stroke="#FCFAE8" stroke-width="2" opacity=".88" />
    <circle cx="38" cy="40" r="4.2" fill="#FFBE57" />
    <circle cx="38" cy="40" r="7.5" fill="#FFBE57" opacity=".26" />
    <path d="M38 54v8M32.5 56v6M43.5 56v6" stroke="#FCFAE8" stroke-width="2" stroke-linecap="round" opacity=".55" />
  </svg>
</div>
<div class="wordmark" aria-hidden="true">porchlight</div>
<main class="panel">
  <h1>${escapeHtml(title)}</h1>
  <p>${body}</p>
  ${detailLine}
</main>
<div class="footer">A place for family</div>
</body>
</html>`;
}
