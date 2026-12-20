// PORCH-258 (the migration view): the pure model half — the failure
// classes of record with their resolution copy, and the classifier. No DOM,
// no React: the tests import it directly.
/**
 * The failure classes of record, each with
 * its plain reason beside its resolution path. Resolution honesty rides
 * the split: ownerFixable classes carry concrete guidance (wrong folder,
 * wrong layout, oversize, a stopped-and-rolled-back attempt), while
 * hub-side classes say the hub's fix work plainly and never render re-zip
 * advice. The already-migrated refusal is designed behavior, not a failure.
 */
export const MIGRATION_RESOLUTION = {
  "owner-zip": {
    ownerFixable: true,
    heading: "Fixable from your side.",
    body: "Zip the member's workspace folder itself, or zip everything inside it — both layouts are accepted, and the zip is used once and never kept. Zip it as it stands, transient caches and everything else included: the hub cleans up and only imports what's necessary, then deletes the zip. What the hub actually looked for is listed with the refusal.",
  },
  "hub-cap": {
    ownerFixable: false,
    heading: "This one is the hub's upload limit, not the zip.",
    body: "The whole workspace zips as it stands — transient caches, media, anything present: the hub cleans up and only imports what's necessary. Nothing was imported because the zip ran over the hub's upload limit named above; that limit is a hub-side setting, so the fix lives on the hub's side, then you retry.",
  },
  "owner-retry": {
    ownerFixable: true,
    heading: "Nothing was left half-landed.",
    body: "The hub stopped this member's migration with its reason named above, and rolled back everything it had touched — the member's prior state is untouched. Choose the workspace zip again and retry.",
  },
  "hub-setup": {
    ownerFixable: false,
    heading: "This one is the hub's setup, not the zip.",
    body: "The hub could not run this migration for the setup reason named above, and nothing was imported. No re-zip of this workspace changes it — the hub side gets it working, then you retry.",
  },
  "hub-other": {
    ownerFixable: false,
    heading: "The hub's fix work, not a re-zip.",
    body: "The hub hit something in its own migration machinery for the reason named above. A re-zip cannot change what it did; the fix work happens on the hub's side, then you retry.",
  },
  already: {
    ownerFixable: false,
    heading: "This member already migrated.",
    body: "A member's workspace imports once — this refusal is the designed behavior, not an error. Their earlier migration's landing renders below.",
  },
  connection: {
    ownerFixable: true,
    heading: "The hub connection dropped during the move.",
    body: "Nothing was confirmed as imported. Reconnect this device to the hub, then choose the workspace zip again.",
  },
};

export function failureClassFor(code, reason = "") {
  const text = String(reason ?? "");
  if (code === "E_MIGRATION_UPLOAD_TOO_LARGE" || /upload limit/i.test(text)) return "hub-cap";
  if (code === "E_MIGRATION_NOT_CONFIGURED" || /not configured|workspace storage|setup reason/i.test(text)) return "hub-setup";
  if (code === "E_MIGRATION_ALREADY_MIGRATED" || /already migrated/i.test(text)) return "already";
  if (code === "E_HUB_UNREACHABLE") return "connection";
  if (code === "E_MIGRATION_FAILED" || /stopped with an explicit state|rolled back/i.test(text)) return "owner-retry";
  if (code === "E_MIGRATION_REJECTED" || /could not be attributed|not valid JSON|not a readable zip|no files|no recognizable conversation|zip is empty|could not be read/i.test(text)) return "owner-zip";
  return "hub-other";
}
