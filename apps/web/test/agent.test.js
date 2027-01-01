// PORCH-150: the Agent surfaces — the member card (which model is running,
// per the never-silent law), the hub-admin profile/assignment screens, and
// the family organizer's parental narrowing control rendered inside
// FamilyCard (PRD 2's F9 resolution: the narrowing surfaces exactly there,
// nowhere else, and the enforcement of every narrowing stays hub-side in
// the agent module's assignment path).
//
// The pure model pins directly (node --test); the real screens bundle with
// esbuild and render with a stubbed api/connection (the share-flows
// render-sweep pattern) — no fetch, no MUI theme Provider, SSR-safe surface.
// The DOM sweeps are the privacy evidence: member-facing HTML carries no
// endpoint/token strings, and a withheld profile renders nowhere member-side.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToString } from "react-dom/server";

import {
  PROVIDER_CLASSES, advancedFormReady, agentTypeLabel, assignmentPayload, assignmentTargetLabel,
  candidatePayload, discoveryShape, fallbackEntriesPayload, fallbackEntryReady, learnedCapabilities,
  memberModelChoiceVisible, memberStateCopy, moveFallbackRow, narrowingPayload, profileFormReady,
  providerClassLabel,
} from "../src/agent-model.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const src = async (file) => await readFile(join(webRoot, file), "utf8");
const mainSource = await src("src/main.jsx");
const homeSource = await src("src/home.jsx");
const actionsSource = await src("src/agent-actions.js");
const agentSource = await src("src/agent.jsx");
// PORCH-159: the settings shell mounts the ruled AI items.
const shellAgentSource = await src("src/settings-shell.jsx");

const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*"];

const tmpRoot = join(here, `.tmp150-${process.pid}`);
await mkdir(tmpRoot, { recursive: true });
after(async () => { await rm(tmpRoot, { recursive: true, force: true }); });

/** The bundled entries for the render sweeps. */
let Surface = null;
let FamilySurface = null;
async function screenSurface() {
  if (Surface) return Surface;
  await build({
    stdin: { contents: 'export { Agent, ProfilesAdmin, EndpointsAdmin, TypeAssignmentState, CreateProfileDialog, FallbackSetControl, FallbackEntryChooser, FallbackSetDialog, MemberAgentEntry, DiscoveryCandidateList, ProfileWizardSteps } from "./src/agent.jsx";\nexport { HouseholdStrip, MemberRoster, YourAgentRow, ChangeModelDialog, MemberSidePanel } from "./src/agent-roster.jsx";', resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx" },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "screen.built.mjs"), logLevel: "silent",
  });
  Surface = await import(join(tmpRoot, "screen.built.mjs"));
  return Surface;
}
async function familySurface() {
  if (FamilySurface) return FamilySurface;
  await build({
    stdin: { contents: 'export { FamilyCard, NarrowingDialog } from "./src/home.jsx";', resolveDir: webRoot, loader: "jsx", sourcefile: "family.jsx" },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS,
    outfile: join(tmpRoot, "family.built.mjs"), logLevel: "silent",
  });
  FamilySurface = await import(join(tmpRoot, "family.built.mjs"));
  return FamilySurface;
}

/* ---- fixtures of record -------------------------------------------------- */

const KIDS = { profileId: "p_kids", name: "Kids model", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", selectable: true };
const GLM = { profileId: "p_glm", name: "Ollama GLM", providerClass: "local-server", modelId: "glm-5.3", selectable: true };
// The admin's withheld profile — existence rides admin projections only; the
// member-facing list never carries it (the hub's projection of record).
const PREMIUM_WITHHELD = { _id: "p_premium", name: "Premium", providerClass: "local-server", modelId: "premium-model", memberSelectable: false, endpointRef: "engine:premium-endpoint" };

const adminProfiles = [
  { ...GLM, _id: GLM.profileId, memberSelectable: true },
  { ...PREMIUM_WITHHELD },
];

const memberView = {
  state: "running",
  model: { modelId: "glm-5.3", providerClass: "local-server" },
  reason: null,
};

// The fixture states exactly as the hub's member surface read answers them.
const memberStateCopyFixtures = {
  degraded: {
    state: "degraded", model: { modelId: "glm-5.3", providerClass: "local-server" },
    reason: "Running the explicitly configured fallback (Kids model) — the assigned profile's provider could not answer.",
    fallback: { profileName: "Kids model" },
  },
  unassigned: { state: "unassigned", reason: "No model profile is assigned — the admin surface names the unassigned state; there is no silent default model." },
};

/* ---- the model ----------------------------------------------------------- */

test("model ac: the compute classes of record label honestly; the form gates on field presence only", () => {
  assert.deepEqual(PROVIDER_CLASSES, ["native-mlx", "openai-spec", "local-server", "connected-oauth"]);
  assert.equal(providerClassLabel("native-mlx"), "Native on-device (MLX)");
  assert.equal(providerClassLabel("openai-spec"), "OpenAI-spec endpoint");
  assert.equal(providerClassLabel("local-server"), "Ollama-class server (local or Ollama Cloud)");
  assert.equal(providerClassLabel("connected-oauth"), "Connected provider (OAuth)",
    "PORCH-305: the owner-connected Big-3 provider gets the family label");
  assert.equal(providerClassLabel("bogus"), "bogus");

  const base = { name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: "" };
  assert.equal(profileFormReady(base), true);
  assert.equal(profileFormReady({ ...base, name: "  " }), false, "a profile needs a name");
  assert.equal(profileFormReady({ ...base, modelId: "" }), false);
  assert.equal(profileFormReady({ ...base, providerClass: "weird" }), false);
  // A native class carries no endpoint reference by law; any other class
  // shows the optional reference field — the ADDRESS law itself stays
  // hub-side and the field carries no client-side requirement.
  assert.equal(profileFormReady({ ...base, providerClass: "openai-spec" }), true);
  assert.equal(profileFormReady({ ...base, providerClass: "openai-spec", endpointRef: "engine:some-endpoint" }), true);
});

test("PORCH-184 model choice is absent for zero or one option and visible only for multiple options", () => {
  assert.equal(memberModelChoiceVisible(null), false);
  assert.equal(memberModelChoiceVisible([]), false);
  assert.equal(memberModelChoiceVisible([KIDS]), false);
  assert.equal(memberModelChoiceVisible([KIDS, GLM]), true);
});

test("model ac: the assignment payload names exactly one target — an agent type or a member", () => {
  assert.deepEqual(assignmentPayload({ agentType: "household-member" }, "p1"), { target: { agentType: "household-member" }, profileId: "p1" });
  assert.deepEqual(assignmentPayload({ memberId: "did:porchlight:kid" }, "p1"), { target: { memberId: "did:porchlight:kid" }, profileId: "p1" });
  assert.deepEqual(assignmentPayload({}, "p1"), { target: {}, profileId: "p1" }, "the hub refuses anything else");
  // PORCH-162 naming law: the internal schema key ('household-member') never
  // renders user-facing — the row names personal agents the member-friendly way.
  assert.equal(assignmentTargetLabel({ agentType: "household-member" }), "Personal agents (per member)");
  assert.ok(!agentTypeLabel("household-member").includes("household-member"), "the schema string never surfaces");
  // PORCH-159 DID visibility law: an assignment row names its member. Without
  // a resolved name the row renders the family-language fallback; the DID
  // never renders — on any names table it resolves to the member's name.
  assert.equal(assignmentTargetLabel({ memberId: "did:porchlight:kid" }), "Member · A family member");
  assert.equal(
    assignmentTargetLabel({ memberId: "did:porchlight:kid" }, [{ did: "did:porchlight:kid", name: "June" }]),
    "Member · June",
  );
  assert.equal(
    assignmentTargetLabel({ memberId: "did:porchlight:kid" }, new Map([["did:porchlight:kid", "June"]])),
    "Member · June",
  );
  // PORCH-162: when the member has named their agent, the row names it too —
  // the member-chosen name is the name of record; the DID never renders.
  assert.equal(
    assignmentTargetLabel({ memberId: "did:porchlight:kid" }, [{ did: "did:porchlight:kid", name: "June" }], undefined, "Rosie"),
    "Member · June — “Rosie”",
  );
});

test("model ac: the member card copy names the hub's own state, verbatim where the hub spoke", () => {
  const running = memberStateCopy(memberView);
  assert.equal(running.tone, "success");
  assert.match(running.line, /Running glm-5\.3 — Ollama-class server/);

  const degraded = memberStateCopy({
    state: "degraded", model: { modelId: "glm-5.3", providerClass: "local-server" },
    reason: "Running the explicitly configured fallback (Kids model) — the assigned profile's provider could not answer.",
    fallback: { profileName: "Kids model" },
  });
  assert.equal(degraded.tone, "warning");
  assert.match(degraded.line, /Degraded/);
  assert.equal(degraded.reason, "Running the explicitly configured fallback (Kids model) — the assigned profile's provider could not answer.",
    "the hub's own never-silent reason renders verbatim, never a stand-in");

  const unassigned = memberStateCopy({
    state: "unassigned",
    reason: "No model profile is assigned — the admin surface names the unassigned state; there is no silent default model.",
  });
  assert.equal(unassigned.tone, "info");
  assert.match(unassigned.line, /No model assigned yet/);
  const blocked = memberStateCopy({ state: "parental-blocked", reason: "Your family settings do not include this model profile." });
  assert.equal(blocked.tone, "info");
  assert.equal(blocked.reason, "Your family settings do not include this model profile.");
});

test("model ac: the narrowing payload rides the available set only — list order, no duplicates", () => {
  const list = [GLM, KIDS];
  assert.deepEqual(narrowingPayload(list, [KIDS.profileId]), [KIDS.profileId]);
  assert.deepEqual(narrowingPayload(list, [KIDS.profileId, GLM.profileId, KIDS.profileId]), [GLM.profileId, KIDS.profileId],
    "the payload rides the list's order once each — wire shaping, never a parallel gate");
  assert.deepEqual(narrowingPayload(list, []), [], "an empty pick set clears the narrowing");
  assert.deepEqual(narrowingPayload(list, ["p_whatever"]), [], "an id outside the available set never rides");
  assert.deepEqual(narrowingPayload(null, null), []);
});

/* ---- the screens --------------------------------------------------------- */

test("screen ac: the your-agent row names the running model and its class; earned states speak (PORCH-333 ac-2, ac-6)", async () => {
  const { YourAgentRow } = await (await screenSurface());
  const html = renderToString(React.createElement(YourAgentRow, {
    agentName: "Pemberton", model: memberView, pendingModelName: null, busy: false,
    onChangeModel: () => {},
  }));
  assert.match(html, /Your agent · Pemberton/, "the acting owner's own agent renders as the short row");
  assert.match(html, /Running glm-5\.3/);
  assert.match(html, /Ollama-class server \(local or Ollama Cloud\)/);
  assert.match(html, /data-testid="your-agent-change"/, "the Change model affordance renders");
  // The earned states speak through the hub's own copy (never silent):
  const degraded = renderToString(React.createElement(YourAgentRow, {
    agentName: "Pemberton", model: memberStateCopyFixtures.degraded, pendingModelName: null, busy: false,
    onChangeModel: () => {},
  }));
  assert.match(degraded, /Degraded/);
  assert.match(degraded, /could not answer/, "the hub's own never-silent reason renders verbatim, never a stand-in");
  const unassigned = renderToString(React.createElement(YourAgentRow, {
    agentName: null, model: memberStateCopyFixtures.unassigned, pendingModelName: null, busy: false,
    onChangeModel: () => {},
  }));
  assert.match(unassigned, /No model assigned yet/);
  assert.match(unassigned, /no silent default model/);
});

test("screen ac (PORCH-333 ac-6): a saved choice states the next-turn model until the hub confirms — the running verdict waits, never renders early", async () => {
  const { YourAgentRow } = await (await screenSurface());
  // After the save, before the hub confirms: the next-turn line renders.
  const pending = renderToString(React.createElement(YourAgentRow, {
    agentName: "Pemberton", model: memberView, pendingModelName: "Kids model", busy: false,
    onChangeModel: () => {},
  }));
  assert.match(pending, /Next turn: Kids model/, "the saved choice names what applies on the next turn");
  assert.match(pending, /the hub applies your choice from your next turn/);
  assert.doesNotMatch(pending, /Running glm-5\.3/, "the running verdict never renders before the hub confirms the saved model");
  // The hub's confirming report: the row reads as running the chosen model.
  const confirmed = renderToString(React.createElement(YourAgentRow, {
    agentName: "Pemberton",
    model: { state: "running", model: { name: "Kids model", modelId: "gemma4:e2b-mlx", providerClass: "native-mlx" } },
    pendingModelName: "Kids model", busy: false,
    onChangeModel: () => {},
  }));
  assert.match(confirmed, /Running gemma4:e2b-mlx/, "the hub's own confirming report flips the row to running");
  const pure = await import("../src/agent-settings-model.js");
  assert.equal(
    pure.yourAgentLine(memberView, "Kids model", memberStateCopy),
    "Next turn: Kids model — the hub applies your choice from your next turn.",
    "the pure line names the next-turn model while the hub has not reported it",
  );
});

test("screen ac: withheld profiles render nowhere member-side; no endpoint/token strings leak — DOM sweep", async () => {
  const { ChangeModelDialog, YourAgentRow, Agent } = await (await screenSurface());
  // The member-facing picker: the selectable list carries nothing withheld
  // (the hub's projection already omits it) — and the admin-only Premium
  // profile's very name and its secrets reference must not leak.
  const dialogHtml = renderToString(React.createElement(ChangeModelDialog, {
    open: true, profiles: [KIDS, GLM], busy: false, error: "",
    onClose: () => {}, onUse: () => {},
  }));
  assert.doesNotMatch(dialogHtml, /Premium/, "the withheld profile's name never renders member-side");
  assert.doesNotMatch(dialogHtml, /engine:|secref/, "no secrets strings member-side");
  const rowHtml = renderToString(React.createElement(YourAgentRow, {
    agentName: "Pemberton", model: memberView, pendingModelName: null, busy: false,
    onChangeModel: () => {},
  }));
  assert.doesNotMatch(rowHtml, /Premium|engine:|secref/, "the your-agent row stays privacy-clean");
  // The whole tab too — the your-agent row is composed inside it.
  const tabHtml = renderToString(React.createElement(Agent, {
    actions: {
      loadMyModel: async () => memberView,
      loadSelectableProfiles: async () => ({ profiles: [KIDS, GLM] }),
      loadAdminProfiles: async () => { throw new Error("Only the hub admin can manage model profiles."); },
      loadAssignments: async () => { throw new Error("Only the hub admin can manage model profiles."); },
    },
  }));
  // SSR never runs effects, so the fixture reads above render first paint:
  // the owner surfaces render honestly empty at first paint; a non-admin's
  // plain-language refusal lands in the family's error slots at runtime.
  assert.doesNotMatch(agentSource, /Only the hub admin/, "the refusal text is the hub's, never a client-pinned stand-in");
  // ...and the member-facing payloads that DID render stay privacy-clean.
  for (const needle of ["Premium", "engine:premium-endpoint", "engine:ollama-endpoint"]) {
    assert.ok(!tabHtml.includes(needle), `${needle} never rides the tab's first paint`);
  }
});

const endpointsFixture = [
  { _id: "engine:ollama-endpoint", name: "Mac Studio", providerClass: "local-server", serviceAddress: "http://127.0.0.1:9998", models: ["glm-5.3"], source: "manual", credentialRef: null, probe: { status: "alive", reason: null, at: "2026-12-31T00:00:00.000Z" } },
  { _id: "engine:premium-endpoint", name: "Premium engine", providerClass: "local-server", serviceAddress: "http://192.168.1.9:9999", models: ["premium-model"], source: "manual", credentialRef: "secref_x", probe: { status: "alive", reason: null, at: "2026-12-31T00:00:00.000Z" } },
];

test("screen ac: the composed profile row renders the design row anatomy — name, model id, provider display name, access, input, backups (ac-1)", async () => {
  const { ProfilesAdmin } = await (await screenSurface());
  const adminHtml = renderToString(React.createElement(ProfilesAdmin, {
    profiles: adminProfiles, endpoints: endpointsFixture, error: "", busy: false,
    onOpenCreate: () => {}, onEdit: () => {}, onDelete: () => {}, onFallback: () => {},
  }));
  // Every defined profile rides the admin list — withholding is the admin's
  // own ruling to SEE, audited hub-side.
  assert.match(adminHtml, /Ollama GLM/);
  assert.match(adminHtml, /Premium/);
  // The row anatomy of record: access and input columns.
  assert.match(adminHtml, /Owner only/, "a withheld profile renders its ceiling state");
  assert.match(adminHtml, /Members/, "a selectable profile renders its access");
  // PORCH-322 row-level privacy law: the internal credential reference and
  // any address render NOWHERE on the list — the provider column names the
  // connection's DISPLAY name, never engine:some-endpoint, never a URL.
  for (const needle of ["engine:", "secref", "http", "serviceAddress"]) {
    assert.ok(!adminHtml.includes(needle), `${needle} renders nowhere on the profile list`);
  }
  // The create/edit wizard's fields of record (MUI Dialog contents do not
  // render server-side, so the form pins at source): the profile name, the
  // labeled manual model entry, the availability select of record.
  assert.match(agentSource, /label="Profile name"/);
  assert.match(agentSource, /"Enter model ID manually"/);
  assert.match(agentSource, /Available to members/);
  assert.match(agentSource, /Owner only<\/MenuItem>/);
});

test("screen ac: the explicit unassigned state renders the hub's own detail (ac-3)", async () => {
  const { TypeAssignmentState } = await (await screenSurface());
  const unassigned = renderToString(React.createElement(TypeAssignmentState, {
    typeState: {
      state: "unassigned", agentType: "household-member",
      detail: "No profile is assigned to this agent type. The admin must assign one — member agents of this type refuse to resolve a silent default.",
    },
    error: "",
  }));
  assert.match(unassigned, /Unassigned/);
  assert.match(unassigned, /agent type/, "the queried type's state names itself");
  assert.match(unassigned, /refuse to resolve a silent default/);
  const assigned = renderToString(React.createElement(TypeAssignmentState, {
    typeState: { state: "assigned", agentType: "household-member", profile: { name: "Ollama GLM", modelId: "glm-5.3" } },
    error: "",
  }));
  assert.match(assigned, /Ollama GLM/);
});

/* ---- the assignment target picker carries the acting member (PORCH-162 reopen) */

test("PORCH-162 reopen: the owner's own member carries the admin assignment power — withheld profiles stay assignable by an authorized owner while the member picker keeps them out (Brian's Nov 29 ruling)", async () => {
  // The composition law of record: the availability gate is on member
  // self-selection and member-facing availability, never on the admin's own
  // assignment power. PORCH-333 composes it as: the your-agent row's picker
  // lists the member-facing selectable set only (the dialog maps the hub's
  // projection and never adds one back), while the member side panel's
  // profile assignment rides the ONE ungated admin write
  // (POST /agent/assignments, target: the member).
  const panel = await import("../src/agent-settings-model.js");
  const { ops } = panel.collectPanelOperations({
    member: { memberId: "did:porch:owner", memberName: "Brian", agentName: "Pemberton" },
    ownAssignment: null,
    profiles: adminProfiles,
    drafts: { profileId: "p_premium" },
    handlers: { onAssign: () => {} },
  });
  assert.equal(ops.length, 1, "the admin's own withheld-profile assignment composes through the panel");
  assert.match(ops[0].label, /Premium/, "the withheld profile is assignable by an authorized owner");
  // The member-facing picker never gains a withheld option by construction:
  // the dialog renders exactly the passed profiles (the hub's projection).
  const rosterSource = await readFile(join(webRoot, "src", "agent-roster.jsx"), "utf8");
  assert.doesNotMatch(rosterSource, /memberSelectable\s*\?\?|memberSelectable.*filter/, "the dialog never widens the member-facing set client-side");
  // The panel's assignment write is the ONE admin path, ungated.
  const tabSource = await readFile(join(webRoot, "src", "agent.jsx"), "utf8");
  assert.match(tabSource, /onAssign=\{\(row, profileId\) => actions\.assignProfile\(\{ memberId: row\.memberId \}, profileId\)\}/, "the panel rides the admin assignment write for member targets");
});

/* ---- the family organizer's narrowing control (ac-2) ---------------------- */

test("screen ac: the narrowing control renders exactly inside the family organizer's FamilyCard", async () => {
  const { FamilyCard } = await (await familySurface());
  const family = {
    _id: "fam_1", name: "The household",
    parentIdentityRefs: ["did:porchlight:parent"],
    memberIdentityRefs: ["did:porchlight:parent", "did:porchlight:kid"],
  };
  const wired = renderToString(React.createElement(FamilyCard, {
    family, myDid: "did:porchlight:parent", mutate: async () => {},
    agent: { loadMySelectableProfiles: async () => ({ profiles: [KIDS] }), loadNarrowing: async () => ({ narrowed: false }), setNarrowing: async () => ({}) },
    names: new Map([["did:porchlight:kid", "June"]]),
    loadCandidates: async () => ({ candidates: [{ did: "did:porchlight:kid", name: "June" }] }),
  }));
  assert.match(wired, /Model profiles:/);
  // PORCH-159: the narrowing member choice rides the one shared add-user
  // picker — a single entry point, and the card renders names, never DIDs.
  assert.match(wired, /Narrow a member/, "one narrowing entry point per family card");
  assert.doesNotMatch(wired, /did:porchlight:kid/);
  assert.match(wired, /parent · You/, "the viewer rides You");
  assert.match(wired, /member · June/, "members render by name");
  // A non-parent sees no narrowing control at all.
  const memberViewed = renderToString(React.createElement(FamilyCard, {
    family, myDid: "did:porchlight:kid", mutate: async () => {},
    agent: { loadMySelectableProfiles: async () => ({ profiles: [KIDS] }), loadNarrowing: async () => ({ narrowed: false }), setNarrowing: async () => ({}) },
  }));
  assert.doesNotMatch(memberViewed, /Model profiles:/);
  // Unwired hub (older): the card renders, no narrowing affordance.
  const unwired = renderToString(React.createElement(FamilyCard, {
    family, myDid: "did:porchlight:parent", mutate: async () => {},
  }));
  assert.doesNotMatch(unwired, /Narrow a member/);
});

test("screen ac: the narrowing control's options ARE the available set — a withheld profile is never a parental option (ac-2)", async () => {
  // The parent's options come from the member-facing list (agent
  // loadMySelectableProfiles), which by construction omits admin-withheld
  // profiles; the payload shaping never re-adds one (model ac above). The
  // dialog contents don't render server-side (MUI Dialog), so the control's
  // composition pins at source the way the repo's other dialogs do.
  const optionsPin = homeSource.slice(homeSource.indexOf("export function NarrowingDialog"));
  assert.ok(optionsPin.length > 0, "the narrowing dialog's source is present");
  assert.match(optionsPin, /agent\.loadMySelectableProfiles|loadMySelectableProfiles\(\)/, "the options ARE the member-facing available set");
  assert.match(optionsPin, /\{profile\.name\} · \{profile\.modelId\} · \{providerClassLabel\(profile\.providerClass\)\}/, "each option names model and provider class");
  assert.match(optionsPin, /A profile the hub admin withheld never appears here/);
  assert.match(optionsPin, /Any available profile/, "clearing rides the same ONE write (empty set)");
  assert.match(optionsPin, /narrowingPayload\(profiles, picks\)/, "the save rides the model's available-set-only payload");
  // The hub's plain-language refusal renders verbatim in the dialog — the
  // fail-closed parental refusal the hub itself composes.
  assert.match(optionsPin, /\{Boolean\(error\) && <Alert severity="warning"/);
});

/* ---- the wire half -------------------------------------------------------- */

/** The real agent-actions.js, bundled with its api.js import replaced by an
 * inline recorder — one self-contained module carrying both the factory and
 * the `record` array. The /api/ join is proven (api.js's own job). */
const ACTIONS_STUB = [
  "const record = [];",
  "export { record };",
  "async function request(connection, path, init = {}) {",
  "  const target = new URL(`/api/${String(path).replace(/^\\/+/, \"\")}`, connection.url);",
  "  record.push({",
  "    connection,",
  "    url: target.toString(),",
  "    method: init.method ?? \"GET\",",
  "    body: init.body ? JSON.parse(init.body) : null,",
  "  });",
  "  return { ok: true };",
  "}",
].join("\n");

async function bundledActions() {
  const real = await readFile(join(webRoot, "src/agent-actions.js"), "utf8");
  // The seams are the module's relative import lines — api.js (PORCH-190
  // added markUnreachable beside request; the stub defines it honestly)
  // and, since the PORCH-201 structured-schedule cutover, the
  // jobs-schedule.js copy⇄spec seam (jobs-seam stub: these route-shape
  // tests never exercise the job actions, so the resolver stubs honest
  // nothing and the `spec ?? schedule` backstop is theirs to prove).
  const seeded = real
    .replace(/import \{[^}]*\} from "\.\/api\.js";/, `${ACTIONS_STUB}\nconst markUnreachable = (cause) => cause;`)
    .replace(/import \{[^}]*\} from "\.\/jobs-schedule\.js";/, "const scheduleSpecOfCopy = () => null;")
    // PORCH-242: the destination-candidate mapping is jobs-editor-model's
    // pure half — these route-shape tests never exercise it, so the stub
    // answers honest empty rows (the model's own tests prove the mapping).
    .replace(/import \{[^}]*\} from "\.\/jobs-editor-model\.js";/, 'const destinationCandidates = (conversationsRead, groupsRead) => ({ conversations: [], groups: [] });');
  assert.notEqual(seeded, real, "the api.js import is the stub seam");
  // PORCH-281: the fallback payload helper rides the REAL model half — the
  // stdin harness's resolveDir is the web root, so the in-source relative
  // path re-points at src/agent-model.js for the bundle.
  const withModel = seeded.replace(
    /import \{ fallbackEntriesPayload \} from "\.\/agent-model\.js";/,
    'import { fallbackEntriesPayload } from "./src/agent-model.js";',
  );
  const outfile = join(tmpRoot, "actions.built.mjs");
  await build({
    stdin: {
      contents: `${withModel}\n`,
      resolveDir: webRoot, loader: "js", sourcefile: "agent-actions.js",
    },
    bundle: true, format: "esm", platform: "neutral",
    outfile, logLevel: "silent",
  });
  return await import(outfile);
}

test("wire ac: every contract route rides request() with the exact path, method, and body", async () => {
  const { createAgentActions, record } = await bundledActions();
  const active = { url: "https://hub.family", token: "device-token", identityToken: "identity-session", identity: { id: "did:porchlight:parent" } };

  const actions = createAgentActions({ active });
  record.length = 0;
  const run = async (label, promise, expected) => {
    await promise;
    const call = record.pop();
    assert.ok(call, label);
    assert.equal(call.connection.token, "identity-session", `${label} rides the identity session token`);
    assert.equal(call.url, expected.url, label);
    assert.equal(call.method, expected.method ?? "GET", label);
    if (expected.body) assert.deepEqual(call.body, expected.body, label);
  };
  const base = "https://hub.family/api/agent";
  await run("my-model", actions.loadMyModel(), { url: `${base}/me/model` });
  await run("selectable", actions.loadSelectableProfiles(), { url: `${base}/me/profiles` });
  await run("rename-agent", actions.renameMyAgent("Jeeves"), { method: "PUT", url: `${base}/me/agent`, body: { name: "Jeeves" } });
  await run("choose", actions.chooseModel("p_kids"), { method: "POST", url: `${base}/me/model`, body: { profileId: "p_kids" } });
  await run("admin-profiles", actions.loadAdminProfiles(), { url: `${base}/profiles` });
  await run("define", actions.defineProfile({ name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: "" }), {
    method: "POST", url: `${base}/profiles`,
    body: { name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: null, memberSelectable: true, visionInput: false, capabilitySource: "hand" },
  });
  await run("flip", actions.setProfileAvailability("p_premium", false), { method: "PUT", url: `${base}/profiles/p_premium/availability`, body: { memberSelectable: false } });
  // PORCH-209: the vision declaration flip rides the same governance vertical.
  await run("define-vision", actions.defineProfile({ name: "Studio", providerClass: "local-server", modelId: "qwen4", endpointRef: "e_1", visionInput: true }), {
    method: "POST", url: `${base}/profiles`,
    body: { name: "Studio", providerClass: "local-server", modelId: "qwen4", endpointRef: "e_1", memberSelectable: true, visionInput: true, capabilitySource: "hand" },
  });
  await run("vision-flip", actions.setProfileVision("p_qwen", true), { method: "PUT", url: `${base}/profiles/p_qwen/vision-input`, body: { visionInput: true } });
  await run("assignments", actions.loadAssignments(), { url: `${base}/assignments` });
  await run("typed-assignment", actions.loadAssignments({ agentType: "household-member" }), { url: `${base}/assignments?agentType=household-member` });
  await run("assign", actions.assignProfile({ agentType: "household-member" }, "p_kids"), { method: "POST", url: `${base}/assignments`, body: { target: { agentType: "household-member" }, profileId: "p_kids" } });
  await run("revoke", actions.revokeAssignment("passign_1"), { method: "DELETE", url: `${base}/assignments/passign_1` });
  await run("narrowing-read", actions.loadNarrowing("fam_1", "did:porchlight:kid"), { url: `${base}/families/fam_1/members/did%3Aporchlight%3Akid/permitted-profiles` });
  await run("narrowing-write", actions.setNarrowing("fam_1", "did:porchlight:kid", [GLM.profileId]), {
    method: "POST", url: `${base}/families/fam_1/members/did%3Aporchlight%3Akid/permitted-profiles`,
    body: { profileIds: [GLM.profileId] },
  });
  assert.equal(record.length, 0, "each action rode exactly one request");

  // No open identity session: the honest guard, never a silent no-op.
  assert.throws(() => createAgentActions({ active: null }).loadMyModel(), /Open your connected identity/);
  assert.throws(() => createAgentActions({ active: { url: "https://hub.family" } }).loadMyModel(), /Open your connected identity/);
});

/* ---- the wiring of record -------------------------------------------------- */

test("wiring ac: the agent surfaces register exactly where the ruled IA mounts them", () => {
  // PORCH-159: the top-level agent item names the member agent experience.
  // PORCH-162: the surface is the member's OWN named agent (the member-
  // chosen name at the top level; before one exists, the explained empty
  // state with the real creation path) — never a dead link; the member card
  // and the assignment surfaces ride Settings → AI → Agents, the model
  // profiles ride Settings → AI → LLM Settings.
  assert.match(mainSource, /route === "\/agent" \|\| route\.startsWith\("\/agent\/workspace"\) \|\| route\.startsWith\("\/agent\/jobs"\) \|\| route\.startsWith\("\/agent\/projects"\)\)\s*\{[^}]*page = <MemberAgentEntry actions=\{actions\} navigate=\{navigate\} workspaceActive=\{route\.startsWith\("\/agent\/workspace"\)\} jobsActive=\{route\.startsWith\("\/agent\/jobs"\)\} projectsActive=\{route\.startsWith\("\/agent\/projects"\)\} onSurfaceMode=\{setAgentChatActive\}/);
  assert.match(mainSource, /import \{ MemberAgentEntry \} from "\.\/agent\.jsx";/);
  assert.match(mainSource, /import \{ createAgentActions \} from "\.\/agent-actions\.js";/);
  assert.match(mainSource, /\.\.\.createAgentActions\(\{ active, navigate \}\)/);
  const shellSource = shellAgentSource;
  assert.match(shellSource, /case 'ai\/agents':/, "the settings item mounts the agents scope");
  assert.match(shellSource, /<Agent data=\{data\} actions=\{actions\} navigate=\{navigate\} scope="agents" \/>/);
  assert.match(shellSource, /case 'ai\/llm-settings':/);
  assert.match(shellSource, /<Agent data=\{data\} actions=\{actions\} navigate=\{navigate\} scope="llm" \/>/);
  // The nav affordance rides the ruled nav of record: Timeline first, Groups,
  // Compose, Home, Security, and the member agent by name.
  assert.match(mainSource, /const primary = \["\/timeline", "\/groups", "\/compose", "\/home", "\/security", "\/agent"\];/);
  assert.match(mainSource, /const labels = \["Timeline", "Groups", "Compose", "Home", "Security", "Agent"\];/);
  assert.match(mainSource, /<LockOutlined \/>, <SmartToyOutlined \/>/);
});

test("wiring ac: the narrowing control rides the agent actions ONLY in home.jsx's FamilyCard (F9)", () => {
  // The organizer renders the control with exactly the three narrowing
  // actions — the enforcement stays in the agent module's assignment path.
  assert.match(homeSource, /loadMySelectableProfiles: actions\.loadMySelectableProfiles/);
  assert.match(homeSource, /loadNarrowing: actions\.loadNarrowing/);
  assert.match(homeSource, /setNarrowing: actions\.setNarrowing/);
  // No parental profile control exists anywhere else: the Agent tab's source
  // never renders a narrowing editor of its own — the organizer's FamilyCard
  // is the ONE surface of record (PRD 2's F9 resolution).
  assert.doesNotMatch(agentSource, /setNarrowing|permitted-profiles|NarrowingDialog/);
});

test("wiring ac: the wire file carries the full contract of routes", () => {
  const routes = [
    ["loadMyModel", /"agent\/me\/model"/],
    ["chooseModel", /"agent\/me\/model"/],
    ["loadSelectableProfiles", /"agent\/me\/profiles"/],
    ["loadMyAgent", /"agent\/me\/agent"/],
    ["createMyAgent", /"agent\/me\/agent"/],
    ["renameMyAgent", /"agent\/me\/agent"/],
    ["loadDiscovery", /"agent\/discovery\/inference"/],
    ["confirmDiscoveryEndpoint", /"agent\/discovery\/endpoints"/],
    ["loadAdminProfiles", /"agent\/profiles"/],
    ["defineProfile", /"agent\/profiles"/],
    ["setProfileAvailability", /`agent\/profiles\/\$\{enc\(profileId\)\}\/availability`/],
    // PORCH-281 → PORCH-305: the fallback-set write of record rides the
    // same governance vertical, beside the conversion review and the
    // connected providers.
    ["setProfileFallback", /`agent\/profiles\/\$\{enc\(profileId\)\}\/fallback-set`/],
    ["loadFallbackConversions", /"agent\/profiles\/fallback-conversions"/],
    ["applyFallbackConversions", /"agent\/profiles\/fallback-conversions"/],
    ["loadConnectedProviders", /"agent\/connected-providers"/],
    ["connectProvider", /`agent\/connected-providers\/\$\{enc\(providerId\)\}\/connect`/],
    ["removeConnectedProvider", /`agent\/connected-providers\/\$\{enc\(providerId\)\}`/],
    ["loadAssignments", /`agent\/assignments/],
    ["assignProfile", /"agent\/assignments"/],
    ["revokeAssignment", /`agent\/assignments\/\$\{enc\(assignmentId\)\}`/],
    ["loadNarrowing", /`agent\/families\/\$\{enc\(familyId\)\}\/members\/\$\{enc\(memberId\)\}\/permitted-profiles`/],
    ["setNarrowing", /`agent\/families\/\$\{enc\(familyId\)\}\/members\/\$\{enc\(memberId\)\}\/permitted-profiles`/],
  ];
  for (const [action, needle] of routes) {
    const start = actionsSource.indexOf(`${action}`);
    assert.notEqual(start, -1, `action ${action} exists`);
    const block = actionsSource.slice(start, start + 1000);
    assert.match(block, needle, `${action} rides its contract route`);
  }
  // Plain contract bodies — no signing envelope on the agent plane (the
  // identity session token rides instead).
  assert.match(actionsSource, /JSON\.stringify\(\{ profileId/);
  assert.match(actionsSource, /JSON\.stringify\(\{ profileIds/);
  assert.doesNotMatch(actionsSource, /payload.*signature|signDevicePayload/);
});

/* ---- PORCH-162: discovery-led profiles, agent naming, no-agent state ----- */

test("model ac: the discovery scan shapes candidates apart from degraded rows; the advanced path stays honest", () => {
  const result = {
    candidates: [
      { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama", models: ["glm-5.3"], modelCapabilities: { "glm-5.3": ["vision"] }, status: "alive", endpointRef: null },
      { providerClass: "openai-spec", serviceAddress: "http://127.0.0.1:1234", serviceIdentity: null, models: [], status: "alive", endpointRef: null },
    ],
    unreachable: [
      { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama", models: ["glm-5.3"], status: "unreachable", reason: "did not answer", endpointRef: "endpoint_1" },
    ],
    at: "2026-11-28T00:00:00.000Z",
  };
  const shaped = discoveryShape(result);
  assert.equal(shaped.candidates.length, 2, "alive candidates ride the pick list");
  assert.equal(shaped.unreachable.length, 1, "degraded rows stay visible — never silent, never dropped");
  assert.deepEqual(discoveryShape(null), { candidates: [], unreachable: [], at: null }, "malformed reads shape empty, never crash");
  assert.deepEqual(discoveryShape({}), { candidates: [], unreachable: [], at: null });

  // The pick → define payload: provider class and model from the discovered
  // lists; the endpoint REFERENCE (never the address); availability default;
  // the vision declaration defaulting false (PORCH-209: an undeclared
  // capability ships unusable) and carrying an explicit declaration through.
  assert.deepEqual(
    candidatePayload({ name: "Ollama GLM", candidate: shaped.candidates[0], modelId: "glm-5.3", endpointRef: "endpoint_9", memberSelectable: true }),
    { name: "Ollama GLM", providerClass: "local-server", modelId: "glm-5.3", endpointRef: "endpoint_9", memberSelectable: true, visionInput: false, capabilitySource: "hand", fallbackEntries: [] },
  );
  assert.equal(candidatePayload({ name: "Studio", candidate: shaped.candidates[0], modelId: "qwen4", endpointRef: "endpoint_9", visionInput: true }).visionInput, true);
  // PORCH-251: the define payload records where the declarations came from —
  // "discovered" (pre-filled from the probe's learning) or "hand" (default;
  // the advanced path, or a model whose protocol revealed nothing).
  assert.equal(candidatePayload({ name: "Studio", candidate: shaped.candidates[0], modelId: "glm-5.3", endpointRef: "endpoint_9", visionInput: true, capabilitySource: "discovered" }).capabilitySource, "discovered");
  assert.equal(candidatePayload({ name: "Studio", candidate: shaped.candidates[0], modelId: "glm-5.3", endpointRef: "endpoint_9", capabilitySource: "guessed" }).capabilitySource, "hand", "an unknown provenance never masquerades as a discovery");
  assert.deepEqual(learnedCapabilities(shaped.candidates[0], "glm-5.3"), ["vision"], "the learned capabilities a model was picked for ride the pick flow");
  assert.deepEqual(learnedCapabilities(shaped.candidates[0], "not-listed"), [], "a model with no learned entry is an honest empty learning");
  assert.deepEqual(learnedCapabilities(null, "glm-5.3"), [], "shaping never crashes on malformed candidates");
  // The advanced hand-entry path gates on the same field presence as before —
  // hub-side law stays hub-side; presence only here.
  assert.equal(advancedFormReady({ name: "Native", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx" }), true);
  assert.equal(advancedFormReady({ name: "Native", providerClass: "native-mlx", modelId: "" }), false);
  assert.equal(advancedFormReady({ name: "", providerClass: "local-server", modelId: "glm-5.3" }), false);
});

test("screen ac: the top-level surface renders the member's chosen agent and no-agent state (ac-3, ac-4)", async () => {
  const { MemberAgentEntry } = await (await screenSurface());

  // No agent yet: the explained empty state with the REAL creation path — and
  // never a running-model row or provenance for an agent that does not exist.
  // (`initial` seeds the first paint because SSR runs no effects.)
  const empty = renderToString(React.createElement(MemberAgentEntry, {
    initial: { agent: null, model: memberView },
    actions: { loadMyAgent: async () => ({ agent: null }), loadMyModel: async () => memberView, createMyAgent: async () => ({ agent: { agentId: "a1", name: "Rosie" } }) },
    navigate: () => {},
  }));
  assert.match(empty, /Create your agent/);
  assert.match(empty, /Your agent&#x27;s name/, "the creation path's name field renders (the label is HTML-escaped)");
  assert.match(empty, /Create agent/);
  assert.ok(!empty.includes("Running glm-5.3"), "running-model copy never renders without an agent");
  assert.ok(!empty.includes("No model assigned yet"), "model state copy never renders without an agent");
  // Before the mount read lands, the surface says it is reading — never an
  // assumed state.
  const reading = renderToString(React.createElement(MemberAgentEntry, {
    actions: { loadMyAgent: async () => ({ agent: null }), loadMyModel: async () => memberView, createMyAgent: async () => {} },
    navigate: () => {},
  }));
  assert.match(reading, /Reading your agent/);

  // An agent that exists: the member-chosen name IS the chat's header (the
  // surface IS the conversation — the rebuild); the running model renders
  // under the multiple-options law (ac-7), the earned states render where
  // they are earned (the send/refusal path).
  const named = renderToString(React.createElement(MemberAgentEntry, {
    initial: { agent: { agentId: "a1", name: "Rosie", createdAt: "now" }, model: memberView },
    actions: { loadMyAgent: async () => ({ agent: { agentId: "a1", name: "Rosie", createdAt: "now" } }), loadMyModel: async () => memberView, createMyAgent: async () => {} },
    navigate: () => {},
  }));
  assert.match(named, /Rosie/, "the member-chosen name renders at the top level");
  assert.match(named, /conversation-column/, "the chat mounts once the agent exists");
  assert.match(named, /Message Rosie/);
  assert.ok(!named.includes("household-member"), "the schema string never renders user-facing");
});

test("screen ac: the create-profile dialog is discovery-led — pick service, pick model, labeled advanced (ac-1, ac-2)", async () => {
  // The dialog content rides a Portal (not SSR-renderable), so the scan's
  // presentation is rendered through its extracted, dialog-shared list — the
  // exact component the dialog renders — and the pick flow pins in dialog
  // source (the next test).
  const { DiscoveryCandidateList } = await (await screenSurface());
  const discovered = {
    candidates: [
      { providerClass: "local-server", serviceAddress: "http://127.0.0.1:11434", serviceIdentity: "Ollama on the deployment host", models: ["glm-5.3", "gemma4:e2b"], status: "alive", endpointRef: null },
      { providerClass: "native-mlx", serviceAddress: null, serviceIdentity: "This hub's own runtime", models: [], status: "alive", endpointRef: null },
      { providerClass: "openai-spec", serviceAddress: "http://192.168.1.18:1234/v1", serviceIdentity: "LM Studio on the network", models: ["qwen3.8"], status: "alive", endpointRef: null },
    ],
    unreachable: [
      { providerClass: "local-server", serviceAddress: "http://127.0.0.1:8080", serviceIdentity: null, models: [], status: "unreachable", reason: "http://127.0.0.1:8080 did not answer the local-server enumeration call.", endpointRef: "endpoint_dead" },
    ],
    at: "2026-11-28T00:00:00.000Z",
  };
  // Provider step: the first list is providers ONLY — compact pickable rows
  // grouped Local/Cloud (PORCH-332's design), and no card anywhere carries
  // that provider's models (PORCH-327: the
  // every-provider-as-a-card-with-all-models presentation retires of record).
  const html = renderToString(React.createElement(DiscoveryCandidateList, { discovery: discovered, pick: null, pickModel: "", onPick: () => {} }));
  assert.match(html, /Ollama on the deployment host/, "the discovered service renders with its connection name for picking");
  assert.match(html, /Where should Porchlight run this model\?/, "the step one prompt of record");
  assert.match(html, /data-picker-group="Local"/, "the local runtimes group render");
  assert.match(html, /data-picker-group="Cloud"/, "the cloud connections group render");
  assert.match(html, /This hub/, "the platform's own runtime renders as its connection row");
  assert.match(html, /MLX/, "the runtime badge renders beside the connection name");
  assert.match(html, /Degraded — a known inference service is not answering/, "a stopped-answering service renders its degraded state, never silent");
  assert.match(html, /did not answer the local-server enumeration call/, "the hub's own never-silent reason renders verbatim");
  assert.ok(!html.includes("glm-5.3"), "the provider list carries no model rows — a provider's models live on its step");
  assert.ok(!html.includes("gemma4:e2b"));
  assert.ok(!html.includes("qwen3.8"));
  assert.equal([...html.matchAll(/data-provider-row=/g)].length, 3, "one compact pickable row per discovered provider");
  // Model step: picking a provider reveals ONLY that provider's models; the
  // back affordance names the return; the unpicked providers' model rows and
  // provider rows never appear in DOM (only the active list renders).
  const picked = { ...discovered.candidates[0] };
  const models = renderToString(React.createElement(DiscoveryCandidateList, { discovery: discovered, pick: picked, pickModel: "", onPick: () => {} }));
  assert.match(models, /glm-5\.3/, "the picked provider's enumerated models render as rows to pick, not fields to type");
  assert.match(models, /gemma4:e2b/);
  assert.match(models, /Back to the provider list/, "the model step carries the back affordance");
  assert.match(models, /Ollama on the deployment host/, "the model step names the picked provider for context");
  assert.ok(!models.includes("qwen3.8"), "an unpicked provider's model rows never render on the model step");
  assert.ok(!models.includes("LM Studio"), "the provider list does not render beside the model list");
  assert.ok(!models.includes("data-provider-row"), "only the active list renders at any time");
  assert.ok(!models.includes("data-picker-group"), "the provider groups never render beside the model list");
  // The labeled hand-entry fallback renders on the model step — for models
  // outside the discovered catalog, exactly where the design places it.
  assert.match(models, /Model ID \(manual\)/, "the labeled hand-entry fallback renders");
  // Nothing discovered: the flow says so plainly and names the hand-add path.
  const none = renderToString(React.createElement(DiscoveryCandidateList, {
    discovery: { candidates: [], unreachable: [], at: "2026-11-28T00:00:00.000Z" }, pick: null, pickModel: "", onPick: () => {},
  }));
  assert.match(none, /Nothing was discovered on this deployment\./);
  assert.match(none, /Add one by hand from the Providers tab/);
  assert.ok(!none.includes("glm-5.3"), "an empty scan never fabricates candidates");
});

test("screen ac: the create-dialog source pins the discovery-led contract (ac-1, ac-2)", () => {
  // The scan runs on open and rides the hub's own discovery service; the
  // edit law's re-entry reads the same scan.
  assert.match(agentSource, /await runScan\(\)/, "opening the flow runs the discovery scan");
  assert.match(agentSource, /confirmDiscoveryEndpoint\(\{ \.\.\.pick, source: "discovery" \}\)/, "the confirm write carries the picked candidate as the discovery-sourced endpoint of record");
  assert.match(agentSource, /candidatePayload\(\{\s*name: nameValue\.trim\(\),\s*candidate:/, "the define payload carries the picked model and the endpoint REFERENCE, never the address");
  // Secrets law: the profile carries endpointRef; the address never does.
  assert.match(agentSource, /providerClassLabel\(candidate\.providerClass\)/);
  // The degraded scan state renders, never silently drops.
  assert.match(agentSource, /Degraded — a known inference service is not answering/);
  // The hand-entry of record: the labeled manual model entry on the model
  // step — never a typed provider address in the define flow.
  assert.match(agentSource, /"Model ID \(manual\)"/);
  // The edit law's re-entry: an existing profile opens on the model step
  // with the stored settings populated, saving through the update verb.
  assert.match(agentSource, /editingProfile \? "Edit model profile" : "New model profile"/);
  assert.match(agentSource, /await onUpdate\(\{\s*profileId: editingProfile\._id,/);
  assert.match(agentSource, /updateProfile\(draft\.profileId, draft\)/, "the editor's save rides the edit verb");
});

test("screen ac: the admin surfaces carry no schema jargon anywhere they render (ac-3 sweep)", async () => {
  const { ProfilesAdmin, TypeAssignmentState, MemberRoster } = await (await screenSurface());
  // The profiles admin renders every profile — and never the schema string.
  const adminHtml = renderToString(React.createElement(ProfilesAdmin, {
    profiles: [...adminProfiles, { ...KIDS, _id: KIDS.profileId, memberSelectable: true }], error: "", busy: false, onAvailability: () => {}, onOpenCreate: () => {},
  }));
  assert.ok(!adminHtml.includes("household-member"), "the schema string never renders on the profiles admin");
  assert.match(adminHtml, /Kids model/, "the profile rows render with data");
  assert.match(adminHtml, /Ollama GLM/);
  // The type state renders the member-friendly label for the internal key —
  // including the assigned branch, where the raw key would otherwise print.
  const assigned = renderToString(React.createElement(TypeAssignmentState, {
    typeState: { state: "assigned", agentType: "household-member", profile: { name: "Kids model", modelId: "gemma4:e2b-mlx", providerClass: "native-mlx" } }, error: "",
  }));
  assert.ok(!assigned.includes("household-member"), "the schema string never renders on the type state");
  assert.match(assigned, /Personal agents \(per member\)/);
  const unassigned = renderToString(React.createElement(TypeAssignmentState, {
    typeState: { state: "unassigned", agentType: "household-member", detail: "Nothing is assigned to this agent type yet." }, error: "",
  }));
  assert.ok(!unassigned.includes("household-member"));
  // The portrait law on the redesigned roster (PORCH-159 carries): the
  // rows render member and agent names, never DID strings.
  const rosterHtml = renderToString(React.createElement(MemberRoster, {
    rows: [{ memberId: "m1", memberName: "June", agentName: "Rosie", migrationState: { state: "not-migrated" }, effectiveProfile: { name: "Kids model", state: "assigned" }, lux: { composed: true }, workspaceUsage: 512, workspaceQuota: 1024, localNetwork: { granted: true } }],
    error: "", busy: false, onOpenMember: () => {},
  }));
  assert.ok(!rosterHtml.includes("did:"), "a DID never renders on the member roster");
  assert.match(rosterHtml, /June/);
  assert.match(rosterHtml, /Rosie/, "the member's chosen agent name renders on its row");
  // Source-level: the old user-facing jargon strings are gone from the tab.
  assert.doesNotMatch(agentSource, /The household-member agent type|Household-member agent type/);
});

// PORCH-207 ac-5: the agent-message deep link — the agent surface resolves
// the seeded session member-scoped; a foreign or stale id falls through to
// the entry law; ids confer nothing.
test("PORCH-207 ac-5: the agent surface resolves the deep-linked conversation member-scoped and falls through on a foreign id", async () => {
  const agent = await src("src/agent.jsx");
  // The surface takes the seeded session and clears it once consumed
  // (a once-per-open resolution — later navigation is the member's own).
  assert.match(agent, /openSession = null, onOpenSessionConsumed = null, openTopic = null, onTopicConsumed = null/);
  assert.match(agent, /if \(conversations === null\) return undefined;/);
  assert.match(agent, /if \(openSession === null && openTopic === null\) return undefined;/,
    "the pointer consumption is the seeded ids' once-per-open resolution (later navigation is the member's own)");
  assert.match(agent, /\.find\(\(item\) => item\?\.id === openSession\)/,
    "the seeded id resolves against the OPEN identity's own conversations of record");
  assert.match(agent, /setSelectedId\(openSession\)/, "a resolved id selects the holding conversation");
  assert.match(agent, /if \(typeof onOpenSessionConsumed === "function"\) onOpenSessionConsumed\(\)/,
    "a foreign or stale id consumes the seed and falls through to the entry law — never a blank pane");

  // The shell carries both open paths: the cold-open query seed and the
  // focused-client worker message.
  const main = await src("src/main.jsx");
  assert.match(main, /deepLinkedSession\(window\.location\.search\)/, "the cold open reads the seeded session off the surface's own query");
  assert.match(main, /porchlight-open-agent-session/, "the focused client's worker message seeds the same state");
  assert.match(main, /openSession=\{agentSessionOpen\}/, "the deep link rides the member agent surface");
  assert.match(main, /onOpenSessionConsumed=\{\(\) => setAgentSessionOpen\(null\)\}/);
});

/* ---- PORCH-281: the ordered fallback set (backup models) ----------------- */

test("PORCH-305 model ac: the fallback helpers shape the ordered entries, the payload, and the presence law", () => {
  // The payload helper: ordered {providerClass, modelId, endpointRef} entries
  // typed like the primary — an empty endpointRef and a missing one both ride
  // null (the native entry's shape of record); models trim; the retired
  // profile-reference shape never shapes itself back (a stored set rides the
  // conversion review, never this editor).
  assert.deepEqual(
    fallbackEntriesPayload([
      { providerClass: "local-server", modelId: " glm-5.3 ", endpointRef: "e_1" },
      { providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: "" },
    ]),
    [
      { providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" },
      { providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: null },
    ],
  );
  assert.deepEqual(fallbackEntriesPayload(null), []);
  assert.deepEqual(fallbackEntriesPayload(["p_b"]), [], "profile strings are not entries — nothing shapes them through");
  // One reorder on the ordered entries; the boundaries hold.
  assert.deepEqual(moveFallbackRow(["a", "b", "c"], 1, -1), ["b", "a", "c"]);
  assert.deepEqual(moveFallbackRow(["a", "b", "c"], 2, 1), ["a", "b", "c"]);
  assert.deepEqual(moveFallbackRow(["a", "b", "c"], 7, 1), ["a", "b", "c"], "an out-of-range index holds the boundaries");
  // Presence law: class + model, and an endpoint of record for every class
  // except native-mlx — presence only; every deeper law stays hub-side and
  // its refusal renders verbatim.
  assert.equal(fallbackEntryReady({ providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" }), true);
  assert.equal(fallbackEntryReady({ providerClass: "local-server", modelId: "glm-5.3", endpointRef: "" }), false);
  assert.equal(fallbackEntryReady({ providerClass: "openai-spec", modelId: "gpt-5.2" }), false);
  assert.equal(fallbackEntryReady({ providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: null }), true);
  assert.equal(fallbackEntryReady({ providerClass: "native-mlx", modelId: "" }), false);
  assert.equal(fallbackEntryReady({ providerClass: "weird", modelId: "x", endpointRef: "e_1" }), false);
  assert.equal(fallbackEntryReady(null), false);
  assert.equal(fallbackEntryReady({ providerClass: "connected-oauth", modelId: "gpt-5.2", endpointRef: "e_2" }), true,
    "the connected class is a class of record and resolves against its endpoint");
});

test("PORCH-305 wire ac: the fallback-set save rides request() with the exact PUT shape; the define payload carries the ordered entries", async () => {
  const { createAgentActions, record } = await bundledActions();
  const active = { url: "https://hub.family", token: "device-token", identityToken: "identity-session", identity: { id: "did:porchlight:parent" } };
  const actions = createAgentActions({ active });
  record.length = 0;
  // The fallback-set write of record: PUT with the ordered provider/model/
  // endpoint ENTRIES in the body, riding the identity session token like
  // every other agent action.
  await actions.setProfileFallback("p_a", [
    { providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" },
    { providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: "" },
  ]);
  let call = record.pop();
  assert.equal(call.url, "https://hub.family/api/agent/profiles/p_a/fallback-set");
  assert.equal(call.method, "PUT");
  assert.deepEqual(call.body, { fallbackEntries: [
    { providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" },
    { providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: null },
  ] });
  assert.equal(call.connection.token, "identity-session", "the fallback-set write rides the identity session token");
  // An emptied editor still submits the explicit empty set.
  await actions.setProfileFallback("p_a", []);
  assert.deepEqual(record.pop().body, { fallbackEntries: [] });
  // The define payload carries the ordered entries when the dialog holds one…
  await actions.defineProfile({
    name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx",
    fallbackEntries: [{ providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" }],
  });
  call = record.pop();
  assert.equal(call.method, "POST");
  assert.equal(call.url, "https://hub.family/api/agent/profiles");
  assert.deepEqual(call.body, {
    name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: null,
    memberSelectable: true, visionInput: false, capabilitySource: "hand",
    fallbackEntries: [{ providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" }],
  });
  // …and the shipped define body is unchanged when it holds none (the
  // server's own default is the empty set — the wire does not invent it).
  await actions.defineProfile({ name: "Kids", providerClass: "native-mlx", modelId: "gemma4:e2b-mlx", endpointRef: "" });
  assert.ok(!("fallbackEntries" in record.pop().body));
  assert.equal(record.length, 0, "each fallback write rode exactly one request");
});

test("PORCH-305 wire ac: the conversion review applies and the connected providers ride their exact contract routes", async () => {
  const { createAgentActions, record } = await bundledActions();
  const active = { url: "https://hub.family", token: "device-token", identityToken: "identity-session", identity: { id: "did:porchlight:parent" } };
  const actions = createAgentActions({ active });
  record.length = 0;
  // The conversion review: the pending read, and the ONE apply that carries
  // ONLY the reviewed rows (each audited hub-side).
  await actions.loadFallbackConversions();
  let call = record.pop();
  assert.equal(call.url, "https://hub.family/api/agent/profiles/fallback-conversions");
  assert.equal(call.method, "GET");
  assert.equal(call.connection.token, "identity-session");
  await actions.applyFallbackConversions([
    { profileId: "p_a", entries: [
      { providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" },
      { providerClass: "openai-spec", modelId: "gpt-5.2", endpointRef: "" },
    ] },
    { profileId: "p_b", entries: [] },
  ]);
  call = record.pop();
  assert.equal(call.method, "PUT");
  assert.equal(call.url, "https://hub.family/api/agent/profiles/fallback-conversions");
  assert.deepEqual(call.body, { conversions: [
    { profileId: "p_a", entries: [
      { providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" },
      { providerClass: "openai-spec", modelId: "gpt-5.2", endpointRef: null },
    ] },
    { profileId: "p_b", entries: [] },
  ] });
  // The connected providers: the honest rows read, the connect (openai/xai
  // carry no clientId; anthropic carries the owner's registered OAuth client
  // id), and the guarded removal.
  await actions.loadConnectedProviders();
  call = record.pop();
  assert.equal(call.url, "https://hub.family/api/agent/connected-providers");
  assert.equal(call.method, "GET");
  await actions.connectProvider("openai");
  call = record.pop();
  assert.equal(call.url, "https://hub.family/api/agent/connected-providers/openai/connect");
  assert.equal(call.method, "POST");
  assert.deepEqual(call.body, {}, "xai and openai connect with no clientId");
  await actions.connectProvider("anthropic", "client_a");
  call = record.pop();
  assert.equal(call.url, "https://hub.family/api/agent/connected-providers/anthropic/connect");
  assert.deepEqual(call.body, { clientId: "client_a" },
    "anthropic carries the owner's registered OAuth client id");
  await actions.removeConnectedProvider("xai");
  call = record.pop();
  assert.equal(call.method, "DELETE");
  assert.equal(call.url, "https://hub.family/api/agent/connected-providers/xai");
  assert.equal(record.length, 0, "each PORCH-305 action rode exactly one request");
});

test("PORCH-313 screen ac: the backup control renders the primary selection interface — ordered entry summaries with the discovery-led chooser; no type-first stepper, no endpoint picker, no typed model", async () => {
  const { FallbackSetControl } = await (await screenSurface());
  const control = renderToString(React.createElement(FallbackSetControl, {
    endpoints: [
      { _id: "e_1", name: "Studio Ollama", providerClass: "local-server", models: ["glm-5.3", "qwen3:small"] },
      { _id: "e_2", name: "Sleepy gateway", providerClass: "openai-spec", models: [] },
      { _id: "e_3", name: "OpenAI (Codex)", providerClass: "connected-oauth", models: ["gpt-5.2-codex"] },
    ],
    rows: [
      { providerClass: "openai-spec", modelId: "gpt-5.2", endpointRef: "e_2" },
      { providerClass: "local-server", modelId: "glm-5.3", endpointRef: "e_1" },
      { providerClass: "connected-oauth", modelId: "gpt-5.2-codex", endpointRef: "e_3" },
    ],
    busy: false,
    loadDiscovery: () => Promise.resolve({ candidates: [], unreachable: [], at: null }),
    confirmDiscoveryEndpoint: async () => null,
    onAdd: () => {}, onUpdate: () => {}, onRemove: () => {}, onMove: () => {},
  }));
  // The control names itself and renders the stored walk order positionally —
  // each entry summarized as the model and the provider class it rides.
  assert.match(control, /Backup models \(fallback set\)/);
  assert.match(control, /1\. gpt-5\.2 · OpenAI-spec endpoint/);
  assert.match(control, /2\. glm-5\.3 · Ollama-class server \(local or Ollama Cloud\)/);
  assert.match(control, /3\. gpt-5\.2-codex · Connected provider \(OAuth\)/);
  assert.ok(control.indexOf("1. gpt-5.2 · OpenAI-spec endpoint") < control.indexOf("2. glm-5.3 · Ollama-class server")
    && control.indexOf("2. glm-5.3 · Ollama-class server") < control.indexOf("3. gpt-5.2-codex · Connected provider"),
    "the entries render in the stored order — the walk's order is the entries' order");
  // The type-then-provider presentation retired of record (PORCH-313): no
  // class-first select, no endpoint picker, and no typed-model field render
  // in the control; add and change ride the chooser (the primary interface).
  assert.doesNotMatch(control, /Choose the provider class|Type the model|Choose the endpoint of record/);
  assert.match(control, /aria-label="Change backup 1"/);
  assert.match(control, /aria-label="Move backup 1 up"/);
  assert.match(control, /aria-label="Move backup 2 down"/);
  assert.match(control, /aria-label="Remove backup 1 from the fallback set"/);
  assert.match(control, /aria-label="Add a backup model entry to the fallback set"/);
  // Privacy sweep on the entry editor: names/classes/models only — never an
  // address, a DID, a credential, or a token.
  for (const needle of ["http", "did:", "serviceAddress", "credential", "token", "Bearer"]) {
    assert.ok(!control.includes(needle), `${needle} never rides the fallback entry editor`);
  }
  // Nothing chosen yet: the honest zero names the degraded state it implies.
  const empty = renderToString(React.createElement(FallbackSetControl, {
    endpoints: [], rows: [], busy: false,
    loadDiscovery: () => Promise.resolve({ candidates: [], unreachable: [], at: null }),
    confirmDiscoveryEndpoint: async () => null,
    onAdd: () => {}, onUpdate: () => {}, onRemove: () => {}, onMove: () => {},
  }));
  assert.match(empty, /No backups — an outage shows the degraded state\./);
});

test("PORCH-313 screen ac: the entry chooser IS the primary selection interface — the define flow's candidate list, the same confirm write, the labeled manual entry", async () => {
  const { FallbackEntryChooser } = await (await screenSurface());
  // Opening the chooser runs the same scan the define flow runs on open; the
  // providers and models come from discovery, never typed. (Server render
  // shows the scan state; the candidate list asserts ride the source law.)
  const chooser = renderToString(React.createElement(FallbackEntryChooser, {
    endpoints: [{ _id: "e_3", name: "OpenAI (Codex)", providerClass: "connected-oauth", models: ["gpt-5.2-codex"] }],
    busy: false,
    loadDiscovery: () => Promise.resolve({ candidates: [], unreachable: [], at: null }),
    confirmDiscoveryEndpoint: async () => null,
    onComplete: () => {}, onCancel: () => {},
  }));
  assert.match(chooser, /Scanning the deployment for inference services/);
  assert.doesNotMatch(chooser, /Type the model|Choose the endpoint of record|Enter the endpoint|Provider class</);
  // Source law: the chooser renders the primary's OWN candidate list — the
  // grouped provider list (no class-first stepper), then the searched model
  // list with the labeled manual entry — and confirms a freshly discovered
  // pick through the SAME confirm write the define flow uses.
  const chooserSource = agentSource.slice(agentSource.indexOf("export function FallbackEntryChooser"), agentSource.indexOf("/** PORCH-281 \u2192 PORCH-305 \u2192 PORCH-313"));
  assert.match(chooserSource, /<DiscoveryCandidateList discovery=\{discovery\} pick=\{pick\} pickModel=\{pickModel\}/,
    "the entry chooser renders the EXACT primary candidate list — picking a provider row presents that provider's models");
  assert.match(chooserSource, /confirmDiscoveryEndpoint\(\{ \.\.\.pick, source: "discovery" \}\)/,
    "a freshly discovered pick confirms through the define flow's one confirm write — no second path");
  assert.doesNotMatch(chooserSource, /Provider class|"Provider class"/,
    "no type-first select renders in the backup flow (the class resolves from the picked provider row)");
  assert.doesNotMatch(chooserSource, /Endpoint reference|Connected endpoint record/,
    "no endpoint picker renders in the backup flow (the endpoint resolves from the picked row)");
  // The class and the endpoint ride the picked row into the completed entry.
  assert.match(chooserSource, /providerClass: pick\.providerClass,/);
  assert.match(chooserSource, /modelId: pickModel,/);
  assert.match(chooserSource, /endpointRef: pick\.providerClass === "native-mlx" \? null : endpointRef,/);
  // SSR runs no effects — the scan is still "reading", so the confirm
  // affordance pins at source (the primary's picker, the same interface).
  assert.match(chooserSource, /Use this backup/, "the picked-model confirm of record renders");
});

test("PORCH-305 screen ac: the wizard and the per-profile editor carry the entry control; the refusal renders verbatim, fail closed", () => {
  // The wizard carries the control on its Choose backups step (PORCH-338's
  // first-class step 3) — one shared ordered state of ENTRIES, fed by the
  // admin endpoint store of record.
  assert.match(agentSource, /export function CreateProfileDialog\(\{ open, busy, error, onClose, onSubmit, onUpdate = null, editingProfile = null, loadDiscovery, confirmDiscoveryEndpoint, endpoints = \[\] \}\)/,
    "the define/edit flow takes the admin endpoint store of record as its entry source and the edit verb");
  assert.equal((agentSource.match(/<FallbackSetControl/g) || []).length, 2,
    "the control renders in the wizard's Choose backups step and the per-profile editor");
  assert.match(agentSource, /const addFallbackRow = \(entry\) => setFallbackRows\(\(current\) => \[\.\.\.current, entry\]\)/,
    "a completed chooser entry (the primary selection interface's output) appends to the flow's ordered rows");
  // PORCH-313: the chooser rides the same discovery sources as the primary —
  // the wizard forwards the scan and the confirm write into the control, and
  // the per-profile editor takes them from the Agent surface's actions.
  assert.match(agentSource, /loadDiscovery=\{loadDiscovery\}\s*confirmDiscoveryEndpoint=\{confirmDiscoveryEndpoint\}/,
    "the wizard's control instance rides the flow's discovery props");
  assert.match(agentSource, /export function FallbackSetDialog\(\{ open, profile, endpoints = \[\], busy, error, onClose, onSave, loadDiscovery, confirmDiscoveryEndpoint \}\)/,
    "the per-profile editor takes the scan and the confirm write");
  assert.ok((agentSource.match(/loadDiscovery=\{actions\?\.loadDiscovery \?\? \(\(\) => Promise\.resolve\(\{ candidates: \[\], unreachable: \[\], at: null \}\)\)\}/g) || []).length >= 2,
    "the define dialog and the per-profile editor ride the same actions-backed discovery default");
  // The ordered entries ride both write payloads unchanged (the store's
  // stored shapes, zero new write path).
  assert.match(agentSource, /fallbackEntries: fallbackRows,/,
    "the define/edit payloads carry the ordered entries");
  // The per-profile editor: opened from the row's "Manage backups" menu
  // affordance, pre-filled from the profile's stored entries, saved through
  // the wire.
  assert.match(agentSource, /"Manage backups"/, "every profile row's menu carries the backups affordance");
  assert.match(agentSource, /onFallback=\{onFallback\}/, "the profiles card passes the affordance to its rows");
  assert.match(agentSource, /if \(open\) setRows\(Array\.isArray\(profile\?\.fallbackEntries\) \? profile\.fallbackEntries : \[\]\)/,
    "the editor pre-fills from the profile's stored ordered entries");
  assert.match(agentSource, /onSave=\{\(entries\) => saveFallbackSet\(fallbackTarget, entries\)\}/);
  assert.match(agentSource, /await actions\.setProfileFallback\(profile\._id, entries\)/,
    "the editor's save rides the fallback-set write of record");
  assert.match(agentSource, /await reloadAdmin\(\);\s*return true;/,
    "a clean save refreshes the list so the stored counts stay current");
  // The refusal renders verbatim in place and a refused save keeps the
  // editor open — fail closed, nothing invented client-side.
  const dialogSource = agentSource.slice(agentSource.indexOf("export function FallbackSetDialog"), agentSource.indexOf("/**\n * PORCH-332's composed Providers tab"));
  assert.match(dialogSource, /\{error && <Alert severity="warning" sx=\{\{ m: 2, mt: 0 \}\}>\{error\}<\/Alert>\}/,
    "the hub's refusal renders verbatim inside the editor");
  assert.match(dialogSource, /const ok = await onSave\(fallbackEntriesPayload\(rows\)\);\s*if \(ok\) onClose\(\);/,
    "a refused save never closes the editor — the refusal renders until it is resolved");
  assert.doesNotMatch(agentSource, /cannot point at other profiles|would create a fallback loop|appears more than once/,
    "refusal text is the hub's — the client pins no stand-in refusal copy");
  assert.match(agentSource, /const \[fallbackTarget, setFallbackTarget\] = useState\(null\)/);
  assert.match(agentSource, /setFallbackError\(""\); setFallbackTarget\(profile\)/,
    "opening a profile's editor clears any prior refusal");
});

test("PORCH-305 screen ac: the conversion review renders at the source law — flagged rows never convert, ONLY reviewed rows land", () => {
  assert.match(agentSource, /export function FallbackConversionDialog/);
  const dialogSource = agentSource.slice(
    agentSource.indexOf("export function FallbackConversionDialog"),
    agentSource.indexOf("/** The explicit unassigned state"),
  );
  // The reviewed table is a local working copy: flagged proposals ride their
  // flag and NO concrete entry (they render the flag verbatim and are never
  // appliable); unflagged proposals carry their converted entry.
  assert.match(dialogSource, /flag: item\?\.flag \?\? null/);
  assert.match(dialogSource, /entry: item\?\.flag \? null : \(item\?\.convertedEntry \?\? null\)/);
  // The drop affordance exists per reviewed row — the admin edits before the
  // apply.
  assert.match(dialogSource, /aria-label=\{`Drop \$\{row\.profileName\} backup \$\{itemIndex \+ 1\} from the conversion`\}/);
  // ONLY reviewed rows ride the apply, and the confirm copy names the audit
  // and the replacement law.
  assert.match(dialogSource, /const ok = await onApply\(table\);\s*if \(ok\) onClose\(\);/,
    "a refused apply never closes the review — the refusal renders until resolved");
  assert.match(dialogSource, /Drop rows before applying/);
  assert.match(dialogSource, /the write is audited/);
  assert.match(dialogSource, /replaced by its reviewed entries/);
  assert.match(dialogSource, /Flagged rows never convert/);
  // No stand-in flag copy: the hub's own flag text rides verbatim (the
  // proposal table renders item.flag as-is).
  assert.doesNotMatch(dialogSource, /no longer exists|named itself/);
  // The affordance rides the profiles card only while the proposal read says
  // pending; the dialog mounts in the Agent surface wired to the reviewed
  // apply.
  assert.match(agentSource, /conversionsPending && \(/, "the review affordance appears only while conversions are pending");
  assert.match(agentSource, /conversionsPending=\{conversionsPending\}/);
  assert.match(agentSource, /onOpenConversions=\{\(\) => \{ setConversionError\(""\); setConversionOpen\(true\); \}\}/);
  assert.match(agentSource, /<FallbackConversionDialog/);
  assert.match(agentSource, /onApply=\{applyConversions\}/);
  assert.match(agentSource, /setConversionsPending\(Boolean\(preview\?\.pending\)\)/,
    "the mount read drives the affordance from the hub's own pending verdict");
  assert.match(agentSource, /await actions\.applyFallbackConversions\(table\)/,
    "the apply rides the conversion write of record");
});

test("PORCH-305 screen ac / PORCH-328: the connected providers render honest rows — states, plain flag clauses, raw evidence only behind the details affordance; no token material anywhere", async () => {
  const { EndpointsAdmin } = await (await screenSurface());
  const OPENAI_ROW = { _id: "conn_1", provider: "openai", state: "connected", clientId: "client_public_1",
    endpointName: "OpenAI (Codex)", models: ["gpt-5.2", "gpt-5.2-mini"], flags: [
      { term: "scope-set", detail: "The hub requests the login scopes only; the Codex client also requests api.connectors.read/api.connectors.invoke (verified against github.com/openai/codex codex-rs/login/src, 2026-12-23)." },
      { term: "token-lifetime", detail: "No published access-token lifetime; the hub trusts each token response's expires_in (verified against github.com/openai/codex login flow, 2026-12-23)." },
      { term: "model-entitlements", detail: "The model catalog a given entitlement serves rides the provider's own listing call (verified against github.com/openai/codex, 2026-12-31)." },
    ], flagClauses: [
      { term: "scope-set", plain: "The hub signs in asking for the standard sign-in details only — fewer permissions than the provider's own app requests." },
      { term: "token-lifetime", plain: "The provider doesn't publish how long a sign-in lasts, so the hub follows the provider's own expiry signal — a connection that runs out shows up here as ended, never failing quietly." },
      { term: "model-entitlements", plain: "The model list rides what the connection actually serves — the provider doesn't publish a fixed list, so it changes with what the connection answers." },
    ], reason: null };
  const XAI_ROW = { _id: "conn_2", provider: "xai", state: "flagged",
    reason: "The provider's published terms cannot verify the training opt-out.",
    flags: [{ term: "Training on workspace content", detail: "unverified against the published docs" }],
    flagClauses: [{ term: "Training on workspace content", plain: "The provider doesn't publish where your content stands — the hub flagged this term for review." }] };
  // SSR escapes quotes and apostrophes in rendered text — sweep through a
  // de-escaped copy of the markup (the llm-endpoints htmlOf pattern).
  const html = renderToString(React.createElement(EndpointsAdmin, {
    endpoints: [], error: "", busy: false, deleteError: "",
    connected: [OPENAI_ROW, XAI_ROW],
    connectOptions: ["openai"],
    connectConstraints: { openai: "OpenAI's published sign-in contract requires the callback to land on the hub machine (a 127.0.0.1 loopback address)." },
    connectedError: "",
    connectError: "",
    removeError: "The OpenAI connection can't be removed yet — these model profiles still use it: Premium. Remove or reassign those profiles first.",
    onConnect: async () => null,
    onRemoveConnected: async () => false,
    onRecheckConnected: async () => null,
  })).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
  assert.match(html, /data-provider-row="OpenAI"/, "the connected account renders its Cloud row (the display name of record)");
  assert.match(html, /2/, "the row's model count renders");
  assert.match(html, /Connected/, "the connected row names its state");
  assert.match(html, /Flagged/, "the flagged row names the state the hub resolved");
  assert.match(html, /The provider's published terms cannot verify the training opt-out\./,
    "the flagged row speaks the hub's verbatim reason");
  // PORCH-328 ac-1: the row speaks one plain-language clause per flag —
  // what the hub verified beside the practical consequence.
  assert.match(html, /signs in asking for the standard sign-in details only/, "the scope-set clause speaks plainly and names what was verified");
  assert.match(html, /doesn't publish how long a sign-in lasts, so the hub follows the provider's own expiry signal/, "the token-lifetime clause names the expiry-trust posture");
  assert.match(html, /shows up here as ended, never failing quietly/, "the token-lifetime clause names the degraded state's posture");
  assert.match(html, /The model list rides what the connection actually serves/, "the model-entitlements clause composes from the record's served list");
  assert.match(html, /aria-label="Flag details for OpenAI"/, "the row carries its details affordance");
  // PORCH-328 ac-2: the raw evidence fields render NOWHERE by default — the
  // collapsed details affordance mounts no children, so citations, scope
  // identifiers, verification URLs, and code paths enter the DOM only after
  // the owner opens the details.
  for (const needle of ["github.com", "openai/codex", "codex-rs", "api.connectors", "openid", "expires_in", "2026-12-23", "Training on workspace content"]) {
    assert.ok(!html.includes(needle), `"${needle}" (raw evidence prose) renders nowhere by default — it lives behind the details affordance`);
  }
  // PORCH-328 ac-4: the composition law pinned at source — the clause lines
  // render from row.flagClauses (the hub-composed plain sentences) and the
  // raw fields render ONLY inside the details Collapse; nothing renders a
  // flag detail outside it.
  const rowSource = agentSource.slice(agentSource.indexOf("function ProviderRow"), agentSource.indexOf("export function EndpointsAdmin"));
  assert.match(rowSource, /clauses\.map\(\(clause, index\) =>/, "the default render rides the composed clauses");
  assert.match(rowSource, /<Collapse in=\{detailsOpen\} unmountOnExit/, "the collapsed details affordance mounts nothing (unmountOnExit)");
  assert.ok(rowSource.indexOf("<Collapse") < rowSource.indexOf("flag?.detail"),
    "the raw term/detail fields render only inside the details affordance — never in the default render");
  assert.match(html, /can't be removed yet/, "the guarded removal's refusal renders verbatim in the section");
  assert.match(html, /Premium/, "the removal refusal names the referencing profiles");
  // PORCH-311: the hub's options of record carry the connect affordances —
  // ONLY the offered provider renders a Connect button; the hidden
  // providers render rows (their states, reasons, clauses, removal) and
  // NOTHING invites connecting them anywhere on this surface.
  assert.ok(!html.includes("Connect openai"), "a provider already carrying its row renders its state, not a connect");
  for (const provider of ["anthropic", "xai"]) {
    assert.ok(!html.includes(`Connect ${provider}`) && !html.includes(`Connect ${{ anthropic: "Anthropic", xai: "xAI" }[provider]}`),
      `${provider}'s connect affordance renders nowhere (hidden per ruling)`);
  }
  assert.match(html, /aria-label="Remove OpenAI"/);
  assert.match(html, /aria-label="Remove xAI"/, "a stored row keeps its guarded removal even while hidden");
  // The offered provider's affordance + constraint render once no row carries it yet.
  const htmlOffering = renderToString(React.createElement(EndpointsAdmin, {
    endpoints: [], error: "", busy: false, deleteError: "",
    connected: [],
    connectOptions: ["openai"],
    connectConstraints: { openai: "OpenAI's published sign-in contract requires the callback to land on the hub machine (a 127.0.0.1 loopback address)." },
    connectedError: "", connectError: "", removeError: "",
    onConnect: async () => null,
    onRemoveConnected: async () => null,
    onRecheckConnected: async () => null,
  })).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
  assert.match(htmlOffering, /aria-label="Connect OpenAI"/, "the offered provider renders its connect");
  assert.match(htmlOffering, /land on the hub machine/, "the plain-language redirect constraint renders beside the Connect affordance");
  assert.ok(!htmlOffering.includes("Connect anthropic") && !htmlOffering.includes("Connect xai") && !htmlOffering.includes("Connect Anthropic") && !htmlOffering.includes("Connect xAI"),
    "no hidden provider renders a connect affordance anywhere on the surface");
  // PORCH-328 ac-3: the intro copy reads one plain sentence per idea, each
  // its own line, with the hidden-provider notice in family language.
  // ("Connect rides the provider's own sign-in…" and "Anything the
  // provider's published docs can't verify…" retired; the remaining
  // sentences of record pin below.)
  assert.match(htmlOffering, /Your tokens stay hidden inside the hub — they never render here\./);
  assert.match(htmlOffering, /Anthropic and xAI connect options aren't offered on this hub right now\./);
  assert.doesNotMatch(htmlOffering, /sign-in in your browser — the tokens/, "the retired multi-clause intro sentence renders nowhere");
  // Privacy sweep: the OAuth material lives in the hub's secrets handling as
  // references — no token, bearer, or credential text ever rides this DOM.
  for (const needle of ["Bearer", "eyJ", "sk-", "accessToken", "refresh_token", "did:"]) {
    assert.ok(!html.includes(needle), `${needle} never rides the connected surface`);
  }
});

/* ---- PORCH-338: the profile wizard reshape + the backup-flow round ------- */

test("PORCH-338 ac-1: the numbered steps render the legible wizard of record — colon-plus-spacing with · separators; the dense count-like read is the pinned regression", async () => {
  const { ProfileWizardSteps } = await (await screenSurface());
  const first = renderToString(React.createElement(ProfileWizardSteps, { step: "provider" })).replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]*>/g, "");
  // The colon-plus-spacing render of record, verbatim across the four steps.
  assert.equal(first, "1: Set Provider ·2: Select Model ·3: Choose backups ·4: Name");
  // Each step renders its own slot (active step bolds, earlier steps carry ✓).
  const html = renderToString(React.createElement(ProfileWizardSteps, { step: "name" }));
  for (const id of ["provider", "model", "backups", "name"]) {
    assert.match(html, new RegExp(`data-wizard-step="${id}"`), `step ${id} renders its own slot`);
  }
  assert.ok(html.indexOf("✓ 1: Set Provider") < html.indexOf("4:"), "completed steps carry the quiet ✓ mark");
  // The dense read ("1 Provider 2 Model") is the pinned regression — it
  // renders nowhere in the source.
  assert.doesNotMatch(agentSource, /1 Provider|2 Model/, "the dense count-like read renders nowhere");
});

test("PORCH-338 ac-2: the four-step wizard of record composes the create/edit flow — Set Provider, Select Model, Choose backups, Name", () => {
  const stepsSource = agentSource.slice(agentSource.indexOf("export const PROFILE_WIZARD_STEPS"), agentSource.indexOf("export function CreateProfileDialog"));
  assert.match(stepsSource, /\{ id: "provider", label: "Set Provider" \}/);
  assert.match(stepsSource, /\{ id: "model", label: "Select Model" \}/);
  assert.match(stepsSource, /\{ id: "backups", label: "Choose backups" \}/);
  assert.match(stepsSource, /\{ id: "name", label: "Name" \}/, "backup creation, not Profile settings, holds the third step");
  const dialogSource = agentSource.slice(agentSource.indexOf("export function CreateProfileDialog"), agentSource.indexOf("/**\n * PORCH-313's backup entry chooser"));
  assert.match(dialogSource, /<ProfileWizardSteps step=\{step\} \/>/, "the dialog renders the legible wizard header");
  // The four stages ride the dialog's own steps.
  assert.match(dialogSource, /step === "provider" && \(/);
  assert.match(dialogSource, /step === "model" && pick && \(/);
  assert.match(dialogSource, /step === "backups" && \(/);
  assert.match(dialogSource, /step === "name" && \(/);
  // Navigable steps: from Select Model the owner returns to Set Provider
  // with the wizard-owned back affordance (the Dec 31, 2026 back-affordance
  // law rendered in the four-step shape).
  assert.match(dialogSource, /onBack=\{\(\) => setStep\("provider"\)\}/,
    "the model step's return to Set Provider is a wizard-owned affordance");
  const listSource = agentSource.slice(agentSource.indexOf("export function DiscoveryCandidateList"), agentSource.indexOf("export const PROFILE_WIZARD_STEPS"));
  assert.match(listSource, /showBack = true, onBack = null \}/, "the shared list honors an external back handler");
  assert.match(listSource, /onClick=\{\(\) => \{ if \(onBack\) onBack\(\); else setModelStep\(false\); \}\}/,
    "the return renders from the model step itself — the standing affordance, wizard-wired");
  // Context preserved: a provider re-pick resets ONLY the model context.
  const chooseProvider = dialogSource.slice(dialogSource.indexOf("const chooseProvider"), dialogSource.indexOf("// PORCH-251"));
  assert.match(chooseProvider, /setPick\(candidate\);/);
  assert.match(chooseProvider, /setStep\("model"\);/);
  assert.match(chooseProvider, /setPickModel\(""\);/, "the model context resets with the provider (the list belongs to the provider)");
  assert.doesNotMatch(chooseProvider, /setForm\(/, "the in-progress edits (name, availability, vision, backup entries) survive a provider re-pick");
  // Backup creation is the first-class Step 3, riding the standing control.
  assert.match(dialogSource, /step === "backups" && \(\s*<FallbackSetControl/,
    "Step 3 renders the standing fallback-set control — no second backup surface");
  assert.match(dialogSource, /addLabel="Create a backup"/, "the affordance reads Create a backup");
  // The name, member access, and image support controls ride the Name step's stage.
  const nameStage = dialogSource.slice(dialogSource.indexOf("{/* Step 4"), dialogSource.indexOf("</DialogContent>"));
  assert.match(nameStage, /label="Profile name"/);
  assert.match(nameStage, /"data-testid": "editor-availability"/, "member access rides the Name step");
  assert.match(nameStage, /Takes images \(vision\)/, "image support rides the Name step");
  // The name fill law carries unchanged; zero new stores — the same form
  // and ordered entries ride the existing define/edit write family.
  assert.match(dialogSource, /const nameValue = form\.name \|\| \(pickModel \? pickModel\.split\("\/"\)\.pop\(\) : ""\);/);
  assert.match(dialogSource, /fallbackEntries: fallbackRows,/, "the payloads ride the existing write family");
});

test("PORCH-338 ac-2: the backup-flow round — the provider pick advances, the affordance is a first-class Create a backup with no dashed framing and no interface-narrating copy", async () => {
  const { FallbackSetControl } = await (await screenSurface());
  const chooserSource = agentSource.slice(agentSource.indexOf("export function FallbackEntryChooser"), agentSource.indexOf("/** PORCH-281 → PORCH-305 → PORCH-313"));
  // The first-class framing of record: the action names itself; the dashed
  // box and the "same interface" narration retired of record, verbatim.
  assert.match(chooserSource, /Create a backup/);
  assert.doesNotMatch(chooserSource, /Choose the backup|same interface/);
  assert.doesNotMatch(chooserSource, /1px dashed/);
  // The live-hub refusal of record ("user cannot select provider when
  // setting a backup model"): the pick contract is now defined — a pick
  // without a model id IS the provider pick and advances to that
  // provider's models through the same chooser.
  assert.doesNotMatch(agentSource, /stepProviderPick/, "the retired undefined reference renders nowhere");
  assert.match(chooserSource, /if \(!modelId\) \{/, "the provider pick resolves from the chooser's own call shape");
  assert.match(chooserSource, /setPick\(\{ \.\.\.candidate \}\);/);
  // The wizard's Step 3 affordance reads Create a backup; the per-profile
  // editor's standing control keeps its Add a backup default — one control,
  // its label composed per surface, no fork.
  const step3 = renderToString(React.createElement(FallbackSetControl, {
    endpoints: [], rows: [], busy: false,
    loadDiscovery: () => Promise.resolve({ candidates: [], unreachable: [], at: null }),
    confirmDiscoveryEndpoint: async () => null,
    addLabel: "Create a backup",
    onAdd: () => {}, onUpdate: () => {}, onRemove: () => {}, onMove: () => {},
  }));
  assert.match(step3, />Create a backup</, "the wizard's Step 3 affordance reads Create a backup");
  const editor = renderToString(React.createElement(FallbackSetControl, {
    endpoints: [], rows: [], busy: false,
    loadDiscovery: () => Promise.resolve({ candidates: [], unreachable: [], at: null }),
    confirmDiscoveryEndpoint: async () => null,
    onAdd: () => {}, onUpdate: () => {}, onRemove: () => {}, onMove: () => {},
  }));
  assert.match(editor, />Add a backup</, "the per-profile editor's standing affordance carries its default");
});

test("PORCH-338 reopened round: the advance is automatic and the submit shows once the name is in (the mid-flow Create profile mis-click is the pinned regression)", () => {
  const dialogSource = agentSource.slice(agentSource.indexOf("export function CreateProfileDialog"), agentSource.indexOf("/**\n * PORCH-313's backup entry chooser"));
  // Automatic continue: a model pick advances the wizard itself — no
  // Continue click stands between the pick and the backups step.
  const chooseModel = dialogSource.slice(dialogSource.indexOf("const chooseModel"), dialogSource.indexOf("const addFallbackRow"));
  assert.match(chooseModel, /setStep\("backups"\);/, "a model pick continues automatically");
  // The submit of record renders only on the Name step — no mid-flow step
  // shows Create profile / Save changes beside Continue, so the
  // premature-submit mis-click never renders again.
  const actions = dialogSource.slice(dialogSource.indexOf("<DialogActions>"), dialogSource.indexOf("</DialogActions>"));
  const midFlow = actions.slice(0, actions.indexOf('step === "name"'));
  assert.doesNotMatch(midFlow, /Create profile|Save changes/, "no mid-flow action button renders the submit");
  assert.match(actions, /step === "name" && \(/, "the submit rides the Name step's gate");
  const nameActions = actions.slice(actions.indexOf('step === "name"'));
  assert.match(nameActions, /<Button variant="contained" disabled=\{busy \|\| !ready\}/, "the enabled-on-ready submit renders on the Name step");
  assert.doesNotMatch(midFlow, /variant="contained"/, "the amber submit renders at no mid-flow step");
  assert.equal((dialogSource.match(/bgcolor: "var\(--porch-amber\)"/g) ?? []).length, 1,
    "exactly one amber submit exists in the dialog, and it rides the nameActions gate above");
  // The auto-populating name law carries: the model-name fill stays and
  // gates the Name step's submit (ready), unchanged of record.
  assert.match(dialogSource, /const nameValue = form\.name \|\| \(pickModel \? pickModel\.split\("\/"\)\.pop\(\) : ""\);/);
  assert.match(dialogSource, /disabled=\{busy \|\| !ready\}/);
});
