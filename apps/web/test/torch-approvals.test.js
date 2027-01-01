// PORCH-330: the approval control's client seams — the proposal renders as
// the interactive Approve/Decline row (plain copy; machine detail ONLY
// behind the details affordance), the decision state composes from the
// one approval family (ledger seed + live fan-out + the write's own
// return), a refused apply renders the pending control inline beside the
// plain refusal, and no DID, key, token, or URL string rides any rendered
// row.
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import esbuild from "esbuild";
import { mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = fileURLToPath(new URL("../", import.meta.url));
const tmpRoot = join(here, ".tmp330-torch-approvals");
const EXTERNALS = ["react", "react-dom", "@mui/*", "@emotion/*", "@noble/*",
  "react-transition-group", "hoist-non-react-statics", "@babel/*", "socket.io-client"];
mkdirSync(tmpRoot, { recursive: true });
process.on("exit", () => {
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* bounded scratch */ }
});

let surfaces;
{
  await esbuild.build({
    stdin: {
      contents: `
export { MessageList } from "./src/agent-chat-list.jsx";
export { useTorchConversation } from "./src/torch-chat.js";
export {
  applyConversationEvent,
  approvalStateOf,
  approvalStatesFromLedger,
  approvalProposalOf,
  approvalRowFor,
  emptyConversationState,
} from "./src/agent-conversation.js";
`,
      resolveDir: webRoot, loader: "jsx", sourcefile: "entry.jsx",
    },
    bundle: true, format: "esm", jsx: "automatic", platform: "neutral",
    external: EXTERNALS, outfile: join(tmpRoot, "approvals.built.mjs"), logLevel: "silent",
  });
  surfaces = await import(`file://${join(tmpRoot, "approvals.built.mjs")}`);
}

const render = (component, props) => renderToString(React.createElement(component, props));

const PROPOSAL_ID = "agapr_0b1c2d3e-4f5a-4b6c-8d9e-0f1a2b3c4d5e";
const proposeEntry = (overrides = {}) => ({
  id: "e_propose",
  role: "tool",
  tool: "propose_admin_action",
  at: "2026-12-31T00:00:00.000Z",
  args: { action: "tool_gate_flip", detail: { toolKey: "web", enabled: false } },
  text: JSON.stringify({
    ok: true,
    result: { approvalId: PROPOSAL_ID, status: "pending", rendered: 'Disable the owner tool gate family — applied by Torch only on this approval.', action: "tool_gate_flip" },
  }),
  ...overrides,
});

const stateWith = ({ entries = [], approvals = {} } = {}) => ({
  ...surfaces.emptyConversationState(),
  sessionId: "s1",
  entries,
  approvals,
});

// ---------------------------------------------------------------------------
// ac-1 — the proposal renders as the interactive approval control row
// ---------------------------------------------------------------------------

test("ac-1: a proposed admin action renders as an interactive approval control row — plain copy, Approve and Decline, machine detail only behind details", () => {
  const entry = proposeEntry();
  const state = stateWith({ entries: [{ entry }], approvals: {} });
  const html = render(surfaces.MessageList, {
    agent: { name: "Torch" },
    conversation: state,
    topics: [],
    onApprovalDecision: async () => ({ ok: true }),
  });
  assert.match(html, /approval-control-row/, "the interactive control row renders");
  assert.match(html, /Disable the owner tool gate family/, "the plain-language change copy renders");
  assert.match(html, /approval-approve/, "the Approve affordance renders");
  assert.match(html, /approval-decline/, "the Decline affordance renders");
  assert.match(html, /Details/, "the details affordance renders");
  // The machine detail (proposal id, action id, field paths) never rides
  // the default render: the collapsed affordance mounts no children.
  assert.doesNotMatch(html, /agapr_0b1c2d3e/, "the proposal id never renders open");
  assert.doesNotMatch(html, /tool_gate_flip/, "the action id never renders open");
  assert.doesNotMatch(html, /toolKey/, "the change's field paths never render open");
  // No DID, key, token, or URL string on the row (the DOM sweep family).
  assert.doesNotMatch(html, /did:/, "a DID string never rides the control row");
});

test("ac-2: the decision state of record composes live — an approved proposal renders the honest state and offers no second decision", () => {
  const entry = proposeEntry();
  const decidedEntry = { id: "e-live", role: "tool", tool: "propose_admin_action", args: entry.args, text: JSON.stringify({ ok: true, result: { approvalId: "agapr_0b1c2d3e-4f5a-4b6c-8d9e-0f1a2b3c4d5e", status: "approved", rendered: 'Disable the owner tool gate family — applied by Torch only on this approval.', action: "tool_gate_flip" } }) };
  const state = stateWith({ entries: [{ entry: decidedEntry }], approvals: {} });
  const envelope = {
    type: "conversation.approval",
    approval: { id: PROPOSAL_ID, status: "consumed", action: "tool_gate_flip", rendered: 'Disable the owner tool gate family — applied by Torch only on this approval.', agent: "Torch (hub admin)", decidedAt: "2026-12-31T00:05:00.000Z", appliedAt: "2026-12-31T00:06:00.000Z" },
  };
  const applied = surfaces.applyConversationEvent(state, envelope);
  assert.notEqual(applied, state, "the decision state composes");
  assert.equal(applied.approvals?.[PROPOSAL_ID]?.status, "consumed");
  const idempotent = surfaces.applyConversationEvent(applied, envelope);
  assert.equal(idempotent, applied, "an identical replay composes nothing");
  const html = render(surfaces.MessageList, {
    agent: { name: "Torch" },
    conversation: applied,
    topics: [],
    onApprovalDecision: async () => ({ ok: true }),
  });
  assert.match(html, /Applied/, "the consumed state renders its honest label");
  assert.doesNotMatch(html, /approval-approve/, "a decided proposal offers no second decision");
});

test("the decision write composes the same family — the hook's decideApproval rides the ONE audited route and refuses honestly when unwired", async () => {
  const calls = { decide: [] };
  const fakeActions = {
    decideTorchApproval: async (approvalId, approved) => { calls.decide.push([approvalId, approved]); return { approval: { _id: approvalId, status: approved ? "approved" : "refused", action: "tool_gate_flip", rendered: 'Disable the owner tool gate family "web"', agent: "Torch (hub admin)" } }; },
  };
  let torch = null;
  function Probe() {
    torch = surfaces.useTorchConversation({ actions: fakeActions, url: "https://hub.family", getAuth: () => ({}) });
    return null;
  }
  renderToString(React.createElement(Probe));
  assert.ok(torch, "the real torch hook composes");
  const landed = await torch.decideApproval(PROPOSAL_ID, true);
  assert.deepEqual(calls.decide, [[PROPOSAL_ID, true]], "the decision ride is the one PUT approvals write");
  assert.equal(landed.ok, true);
  // An unwired write family refuses honestly — never a pretended success.
  let torch2 = null;
  function Probe2() {
    torch2 = surfaces.useTorchConversation({ actions: null, url: "https://hub.family", getAuth: () => ({}) });
    return null;
  }
  renderToString(React.createElement(Probe2));
  const refused = await torch2.decideApproval(PROPOSAL_ID, true);
  assert.equal(refused.ok, false, "an unwired write never pretends a decision");
  assert.match(refused.error, /not reachable/, "the never-silent copy renders");
});

// ---------------------------------------------------------------------------
// ac-3 — a refused apply renders the pending control inline beside the
// plain refusal and consumes nothing
// ---------------------------------------------------------------------------

test("ac-3: a refused apply renders the pending approval control inline beside the plain refusal, the proposal stays pending", () => {
  const refusalEntry = {
    id: "e_refuse",
    role: "tool",
    tool: "apply_admin_action",
    at: "2026-12-31T00:01:00.000Z",
    args: { action: "tool_gate_flip", approvalId: PROPOSAL_ID, detail: { toolKey: "web", enabled: false } },
    text: JSON.stringify({ ok: false, error: "That change cannot apply: the owner has not approved it yet. Torch applies no change without a matching approval rendered in the conversation." }),
  };
  // The conversation itself carried the proposal (the gate refuses an
  // apply of a proposal the conversation holds).
  const state = stateWith({ entries: [{ entry: proposeEntry() }, { entry: refusalEntry }], approvals: {} });
  const html = render(surfaces.MessageList, {
    agent: { name: "Torch" },
    conversation: state,
    topics: [],
    onApprovalDecision: async () => ({ ok: true }),
  });
  assert.match(html, /tool-refusal-row/, "the plain refusal renders in place");
  assert.match(html, /the owner has not approved it yet/, "the shipped gate refusal copy renders verbatim");
  assert.match(html, /approval-control-row/, "the pending control renders inline beside the refusal");
  assert.match(html, /approval-approve/, "the pending control's affordances render — the proposal stays pending until decided");
  assert.doesNotMatch(html, /agapr_0b1c2d3e/, "the machine detail never renders outside details");
});

// ---------------------------------------------------------------------------
// ac-4 — the ledger read's did fields never compose into any rendered state
// ---------------------------------------------------------------------------

test("ac-4: the approvals ledger read composes no DID into the control states and the firewall-carrying envelope family rides unchanged", () => {
  const ledger = surfaces.approvalStatesFromLedger({
    approvals: [{ _id: PROPOSAL_ID, status: "refused", action: "tool_gate_flip", rendered: 'Disable the owner tool gate family — applied by Torch only on this approval.', agent: "Torch (hub admin)", proposedBy: "did:porch:admin", decidedBy: "did:porch:admin" }],
  });
  const state = surfaces.approvalStateOf({ id: PROPOSAL_ID, status: "refused", action: "tool_gate_flip", decidedBy: "did:porch:admin" });
  assert.equal(state.decidedBy, null, "a DID never composes as the deciding actor's name");
  assert.equal(ledger[PROPOSAL_ID].decidedBy, null, "the ledger's did fields never compose in");
  // The state machine composes the family across sessions (did-scoped).
  const stateFirst = stateWith();
  const one = surfaces.applyConversationEvent(stateFirst, { type: "conversation.approval", approval: { id: PROPOSAL_ID, status: "approved", action: "tool_gate_flip", rendered: "x", agent: "Torch (hub admin)" } });
  assert.equal(one.approvals?.[PROPOSAL_ID]?.status, "approved");
  const garbage = surfaces.applyConversationEvent(stateFirst, { type: "conversation.approval", approval: { id: PROPOSAL_ID, status: "not-a-status" } });
  assert.equal(garbage, stateFirst, "an unknown status composes nothing (never a guess)");
  const unknown = surfaces.applyConversationEvent(stateFirst, { type: "conversation.approval", approval: null });
  assert.equal(unknown, stateFirst, "an unreadable envelope composes nothing");
});

// PORCH-341: the silent-decision posture's named fallback — the report
// could not compose; the named uncomposed state rides the ledger and the
// live fan-out, renders honestly on the control, and composes nothing
// for a composed report (the shipped payload carries unchanged).
test("an uncomposed report state renders the honest fallback on the control — the decision stands as recorded", () => {
  const envelope = {
    type: "conversation.approval",
    approval: {
      id: PROPOSAL_ID,
      status: "consumed",
      action: "tool_gate_flip",
      rendered: 'Disable the owner tool gate family "web" — applied by Torch only on this approval.',
      agent: "Torch (hub admin)",
      report: { state: "uncomposed", reason: "No tested model provider stands behind the assistant yet." },
    },
  };
  const applied = surfaces.applyConversationEvent(stateWith({
    entries: [{ entry: proposeEntry() }],
    approvals: {},
  }), envelope);
  assert.equal(applied.approvals?.[PROPOSAL_ID]?.report?.state, "uncomposed", "the named fallback state composes in");
  // A composed (absent) report composes nothing — the shipped shape carries.
  const plain = surfaces.approvalStateOf({ id: PROPOSAL_ID, status: "consumed" });
  assert.equal(plain.report, null, "a composed report carries no fallback state");
  assert.equal(surfaces.approvalStateOf({ id: PROPOSAL_ID, status: "consumed", report: { state: "composed" } }).report, null, "only the named uncomposed posture carries");
  const ledgerRow = surfaces.approvalStatesFromLedger({ approvals: [{ _id: PROPOSAL_ID, status: "consumed", report: { state: "uncomposed", reason: "the model profile is not available" } }] });
  assert.equal(ledgerRow[PROPOSAL_ID]?.report?.state, "uncomposed", "the ledger seed composes the named state");
  const html = render(surfaces.MessageList, {
    agent: { name: "Torch" },
    conversation: applied,
    topics: [],
    onApprovalDecision: async () => ({ ok: true }),
  });
  assert.match(html, /approval-control-report/, "the fallback line renders");
  assert.match(html, /could not compose just now/, "the honest copy renders");
  assert.match(html, /The decision stands as recorded/, "the standing decision renders beside it");
  assert.doesNotMatch(html, /approval-approve/, "a decided proposal offers no second decision");
  // No DID, key, token, or URL string rides the fallback line (the sweep).
  assert.doesNotMatch(html, /did:/, "a DID string never rides the fallback line");
});
