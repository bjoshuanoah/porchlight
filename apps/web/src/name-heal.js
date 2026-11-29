// PORCH-034 (second round): devices bound before name resolution stored the
// device label ("Browser") or a local fallback as the identity's name. The
// hub resolves the member's family-facing name on every re-credential
// (social/session/restore), so one quiet sweep at app open heals every
// device-connected identity — no rebind, no manual step — and the person
// never presents as their hardware. Rows that fail (hub unreachable,
// identity without a usable device key) stay untouched and heal on the next
// open. Sweeps never write storage themselves: each successful heal returns
// one update row and the caller merges it.
//
// The heal NEVER mints an identity session directly when the stored one
// still verifies: `social/session/restore` answers the name (and fresh
// membership tokens) with the stored token presented, and the identity
// plane — the hub's ONE live session per (did, deviceId) law, PORCH-028 —
// is left completely alone. Only a dead stored token escalates, and that
// escalation rides the custody-serialized renewal (`renew`) with its mint
// publish-guard, never a parallel direct mint: the sweep's unserialized
// mint raced the custody renewal on every app open — two mints ~100 ms
// apart, each superseding the other — which is the Nov 29 mint-pair 401
// wave on every console surface.
export async function resolveStoredNames(rows, { openDeviceSession, request, renew = null } = {}) {
	const updates = [];
	for (const row of rows || []) {
		if (!row?.identity?.id || !row?.deviceId || !row?.url) continue;
		// The no-mint heal: present the stored identity token to restore.
		try {
			const restored = await request({ url: row.url, token: row.identityToken }, "social/session/restore", {
				method: "POST",
				body: JSON.stringify({ identityAccessToken: row.identityToken, deviceId: row.deviceId }),
			});
			const first = restored?.sessions?.[0];
			if (first && (first.name || first.accessToken)) {
				const update = { id: row.identity.id };
				if (first.name) update.name = first.name;
				if (first.accessToken) {
					update.token = first.accessToken;
					update.refreshToken = first.refreshToken;
					update.networkId = first.networkId;
				}
				updates.push(update);
			}
			continue;
		} catch {
			// The stored identity token is dead or missing: heal through ONE
			// custody-serialized renewal below. (Restore never supersedes —
			// the membership plane issues parallel sessions per device — so a
			// failing restore means the identity token itself failed verify.)
		}
		if (renew) {
			try {
				await renew({ did: row.identity.id, force: true });
			} catch { /* the surfaces name the refused heal */ }
			continue;
		}
		// Legacy path (no custody available — test IO): direct mint, adopt
		// what it mints; the stored row would otherwise present a superseded
		// token while believing itself live.
		try {
			const session = await openDeviceSession(row, { did: row.identity.id, deviceId: row.deviceId }, request);
			const update = {
				id: row.identity.id,
				name: row.identity.name,
				identityToken: session.accessToken,
				identityRefreshToken: session.refreshToken,
			};
			try {
				const restored = await request({ url: row.url, token: session.accessToken }, "social/session/restore", {
					method: "POST",
					body: JSON.stringify({ identityAccessToken: session.accessToken, deviceId: row.deviceId }),
				});
				const first = restored?.sessions?.[0];
				if (first) {
					if (first.name) update.name = first.name;
					update.token = first.accessToken;
					update.refreshToken = first.refreshToken;
					update.networkId = first.networkId;
				}
			} catch { /* refused restore: adopt the mint, keep the stored membership tokens */ }
			updates.push(update);
		} catch { /* unreachable hub or unopenable identity: keep the stored row */ }
	}
	return updates;
}
