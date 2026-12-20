// Update-surface helpers (PORCH-040): the owner console's update card and
// the post-apply wait for the restarted hub. Pure logic + an injectable
// fetch loop so the checks run without a browser.

/**
 * Card model for the update surface. The console shows the current release,
 * the newer release when one exists, and never fetches or applies anything
 * on its own — rendering follows exactly what the owner-initiated check
 * said (release: { current, latest, updateAvailable, note?, notes? }): the
 * pending release's notes (PORCH-077) render verbatim on the newer-release
 * card, fetched hub-side only inside the same owner-initiated read.
 */
export function updateCardModel(release) {
  if (!release || release.current == null && release.latest == null) {
    return { state: "unavailable", lines: [] };
  }
  const current = release.current ?? null;
  // PORCH-296 ac-2: the surface renders the RUNNING process's version honestly
  // (static for the process's life) and names the installed-on-disk version
  // separately whenever the two diverge — the never-silent-divergence law.
  const diverged = Boolean(release.installed && current && release.installed !== current);
  const divergence = diverged
    ? [`The hub's running processes serve v${current}; the installed tree on disk reads v${release.installed} — a hub restart applies it.`]
    : [];
  if (release.latest == null) {
    return {
      state: "unavailable",
      lines: [...divergence, `Running release: ${current ? `v${current}` : "unknown"}`],
      note: release.note || "The npm registry could not be reached, so the latest release is unknown. Nothing was fetched or changed.",
    };
  }
  if (!release.updateAvailable) {
    return {
      state: "latest",
      lines: [
        `Running release: v${current}`,
        ...divergence,
        current ? `porchlight v${current} is the latest release.` : "The npm registry reports no newer release.",
      ],
    };
  }
  return {
    state: "newer",
    lines: [`Running release: v${current}`, ...divergence, `Newer release available: v${release.latest}.`],
    applyTo: release.latest,
    // PORCH-077: the pending release's notes ride the same owner-initiated
    // check — verbatim published content or the named-unavailable line.
    notes: release.notes ?? null,
  };
}

/**
 * After the apply response arrives, the hub restarts itself; the console
 * waits for the restarted release to answer before refreshing the card, so
 * it reflects the new version served at the same address. The hub's own
 * readiness budget is 90s; this wait covers it and reports plainly if the
 * hub has not come back.
 */
export async function waitUntilHubHealthy(url, { timeoutMs = 150_000, delayMs = 2000, fetchFn = fetch, delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const health = new URL("/api/health", url || window.location.origin);
  const startedAt = Date.now();
  for (;;) {
    await delay(delayMs);
    try {
      const response = await fetchFn(health, { headers: { accept: "application/json" } });
      if (response.ok) {
        const body = await response.json();
        if (body?.service === "porchlight-server") return true;
      }
    } catch {
      // still restarting
    }
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error("The hub has not come back healthy yet after the update. It may still be restarting — reopen the owner console in a moment, or run porchlight status on the hub machine.");
    }
  }
}