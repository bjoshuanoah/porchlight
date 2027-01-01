// PORCH-182: the member agent chat's message stream — the driftless
// reference's MessageList rendered family-worded on the hub. The scroll
// container keeps the composer pinned through flex (minHeight: 0); the
// conversation follows to the very bottom as turns land; member scrolling
// up suspends the follow and the "New response" pill re-enters it without
// yanking the scroll. Conversation history renders grouped by its topics
// (in-scroll headers carry the real titles the runtime generated; the
// untitled placeholder stages render no header at all), messages carry a
// timestamp line on both actors, agent answers render markdown with the
// running-model line gated by the multiple-options law, and the turn's
// tool activity renders as compact activity rows. "Load earlier" pages the
// bounded history window back through the one store.
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Box, Button, Chip, Collapse, Stack, Typography } from "@mui/material";
import BuildOutlined from "@mui/icons-material/BuildOutlined";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
import PsychologyOutlined from "@mui/icons-material/PsychologyOutlined";
import SplitscreenOutlined from "@mui/icons-material/SplitscreenOutlined";
import StopCircleOutlined from "@mui/icons-material/StopCircleOutlined";
// PORCH-190: the delivery window's pure fact — a workspace_deliver tool
// entry renders as a file row; the pure module derives the name, note,
// and path from the call's argument payload of record.
import { workspaceDeliveryFile } from "./agent-workspace.js";
import { draftHandoff, draftHandoffPreview } from "./agent-social.js";
import EditOutlined from "@mui/icons-material/EditOutlined";
import { webActivityLine } from "./agent-web.js";
// PORCH-220: the activity rows' family-language copy — the descriptor
// phrase of record (packages/agent-runtime's contract bank, one phrase
// beside each parameter schema) plus the honest outcome; the raw tool
// identifier renders nowhere.
import { toolRowCopy, toolPhrase } from "./agent-chat-tools.js";
// PORCH-111: the repo's constrained markdown parser — structured blocks and
// runs, pure data, no HTML anywhere. Agent answers render through this
// shared path (the same law the release-notes card rides): no renderer in
// the SPA executes or injects raw HTML.
import { parseMarkdownBlocks } from "@porchlight/shared/markdown";
import { formatMessageTimestamp, todayStart } from "./agent-chat-time.js";
import { hasRealTitle } from "./agent-chat-topics.jsx";
import { approvalRowFor, stripPersonalityDrafts, toolRefusalCopy } from "./agent-conversation.js";

const FOLLOW_THRESHOLD = 48; // px from the bottom edge that still counts as following

/** One markdown RUN: text data with its own emphasis flags, mapped to
 * styled spans — the link opens in a new tab with noopener, the agent's
 * own words never navigate this device away without the member's tap. */
function Run({ run, bubbleUser }) {
  const style = run.code
    ? { fontFamily: "monospace", fontSize: "0.8125rem", bgcolor: bubbleUser ? "action.selected" : "action.hover", px: "4px", py: "1px", borderRadius: "4px" }
    : undefined;
  if (run.href) {
    return (
      <Box component="a" href={run.href} target="_blank" rel="noopener noreferrer" sx={{ color: bubbleUser ? "inherit" : "primary.main", textDecoration: "none", "&:hover": { textDecoration: "underline" } }}>
        {run.text}
      </Box>
    );
  }
  if (run.bold) {
    return <Box component="strong" sx={{ fontWeight: 600, ...style }}>{run.text}</Box>;
  }
  if (run.italic) {
    return <Box component="em" sx={style}>{run.text}</Box>;
  }
  if (run.code) {
    return <Box component="code" sx={style}>{run.text}</Box>;
  }
  return <>{run.text}</>;
}

function Runs({ runs, bubbleUser }) {
  const list = Array.isArray(runs) ? runs : [];
  return <>{list.map((run, index) => <Run key={index} run={run} bubbleUser={bubbleUser} />)}</>;
}

/** An agent answer rendered markdown — the structured block renderer over
 * the shared constrained parser: headings, lists (one nesting level),
 * paragraphs, code fences, rules, and tables (real tables in the message
 * column, wide ones scrolling inside the block); anything else stays
 * literal text data (the parser never emits markup). */
function MessageHtml({ content }) {
  const blocks = React.useMemo(() => parseMarkdownBlocks(stripPersonalityDrafts(content)), [content]);
  if (!blocks.length) return null;
  const rendered = [];
  blocks.forEach((block, index) => {
    if (block.kind === "paragraph") {
      rendered.push(<Typography key={`p-${index}`} component="p" variant="body2" sx={{ margin: 0, "& + p": { marginTop: "4px" } }}>
        <Runs runs={block.runs} />
      </Typography>);
    } else if (block.kind === "heading") {
      const sizes = { 1: "h6", 2: "subtitle1", 3: "subtitle2" };
      rendered.push(
        <Typography key={`h-${index}`} variant={sizes[block.level] ?? "subtitle2"} sx={{ fontWeight: 600, marginTop: index === 0 ? 0 : "4px", marginBottom: "2px" }}>
          <Runs runs={block.runs} />
        </Typography>,
      );
    } else if (block.kind === "pre") {
      rendered.push(
        <Typography key={`pre-${index}`} component="pre" variant="body2" sx={{ fontFamily: "monospace", fontSize: "0.8125rem", bgcolor: "action.hover", p: "8px", borderRadius: "8px", overflowX: "auto", whiteSpace: "pre", margin: "4px 0" }}>
          {typeof block.text === "string" ? block.text : ""}
        </Typography>,
      );
    } else if (block.kind === "rule") {
      rendered.push(<Box key={`rule-${index}`} component="hr" sx={{ borderTop: "1px solid", borderColor: "divider", margin: "4px 0", border: 0, borderTopWidth: "1px", borderTopStyle: "solid" }} />);
    } else if (block.kind === "table") {
      // PORCH-220 (pair 14): a pipe-table composes to a REAL table —
      // header, columns, rows — inside the message column; a wide table
      // scrolls horizontally within the message block (overflow-x on the
      // wrapper), never overflowing the pane. The same composition pass
      // runs for live streamed deltas, the settled entry, and history
      // replay: one renderer, three states.
      const align = Array.isArray(block.align) ? block.align : [];
      const cellSx = (at, head) => ({
        border: "1px solid",
        borderColor: "divider",
        px: "8px",
        py: "4px",
        textAlign: align[at] === "center" ? "center" : align[at] === "right" ? "right" : "left",
        minWidth: 0,
        ...(head ? { fontWeight: 600 } : {}),
      });
      rendered.push(
        <Box key={`table-${index}`} data-testid="chat-table"
          style={{ maxWidth: "100%", overflowX: "auto", margin: "4px 0" }} sx={{ minWidth: 0 }}>
          <Box component="table" sx={{ borderCollapse: "collapse", fontSize: "0.8125rem", lineHeight: 1.4, minWidth: 0, tableLayout: "auto" }}>
            <Box component="thead">
              <Box component="tr">
                {block.head.map((cell, cellIndex) => (
                  <Box key={`th-${cellIndex}`} component="th" scope="col" sx={cellSx(cellIndex, true)}>
                    <Runs runs={cell} />
                  </Box>
                ))}
              </Box>
            </Box>
            <Box component="tbody">
              {block.rows.map((row, rowIndex) => (
                <Box key={`tr-${rowIndex}`} component="tr">
                  {row.map((cell, cellIndex) => (
                    <Box key={`td-${cellIndex}`} component="td" sx={cellSx(cellIndex, false)}>
                      <Runs runs={cell} />
                    </Box>
                  ))}
                </Box>
              ))}
            </Box>
          </Box>
        </Box>
      );
    } else if (block.kind === "list") {
      const items = Array.isArray(block.items) ? block.items : [];
      rendered.push(
        <Box key={`list-${index}`} component={block.ordered ? "ol" : "ul"} sx={{ margin: "2px 0", paddingLeft: "20px", "& li": { margin: "1px 0" } }}>
              {items.map((item, itemIndex) => (
                <Typography key={itemIndex} component={block.ordered ? "li" : "li"} sx={{ display: "list-item", typography: "body2" }}>
                  <Runs runs={item.runs} />
                  {Array.isArray(item.items) && item.items.length > 0 && (
                    <Box component={block.ordered ? "ol" : "ul"} sx={{ paddingLeft: "16px" }}>
                      {item.items.map((nested, nestedIndex) => (
                        <Typography key={nestedIndex} component="li" variant="body2" sx={{ display: "list-item" }}>
                          <Runs runs={nested.runs} />
                        </Typography>
                      ))}
                    </Box>
                  )}
                </Typography>
              ))}
            </Box>
      );
    }
  });
  return (
    <Box
      className="chat-markdown"
      sx={{ fontSize: "0.875rem", lineHeight: 1.43, minWidth: 0 }}
    >
      {rendered}
    </Box>
  );
}

/** One message's timestamp line: the small caption above the bubble on
 * BOTH actors; renders nothing for rows without a carried stamp (a fresh
 * local echo shows the moment it lands and timestamps at reconcile). */
function TimestampLine({ at }) {
  if (!at) return null;
  const stamp = formatMessageTimestamp(at, todayStart());
  if (!stamp) return null;
  return (
    <Typography variant="caption" color="text.secondary" data-testid="message-timestamp"
      sx={{ opacity: 0.75, lineHeight: 1, mb: "2px", userSelect: "none", display: "block" }}>
      {stamp}
    </Typography>
  );
}

/** The turn's activity rows (the persisted events of record): the compact
 * timeline — composing rounds, tool calls with their durations, provider
 * retries, the member's stop — riding above the answer they produced. */
function TurnTimeline({ events }) {
  const rows = Array.isArray(events) ? events : [];
  const rendered = [];
  rows.forEach((event, index) => {
    if (!event || typeof event !== "object" || typeof event.type !== "string") return;
    if (event.type === "tool_call_start" || event.type === "tool_call_end") {
      // PORCH-220 (pair 14): the live rows read the descriptor's family
      // phrase, never the raw tool identifier.
      const phrase = toolPhrase(event.tool);
      const text = event.type === "tool_call_end" && event.durationMs != null
        ? `${phrase} — done in ${Math.round(event.durationMs / 100) / 10}s`
        : `${phrase} — running`;
      rendered.push(
        <Stack key={`tool-${index}`} direction="row" spacing={0.5} alignItems="center" sx={{ color: "text.secondary" }}>
          <BuildOutlined sx={{ fontSize: "0.875rem" }} />
          <Typography variant="caption">{text}</Typography>
        </Stack>,
      );
    } else if (event.type === "provider_retry") {
      rendered.push(
        <Stack key={`retry-${index}`} direction="row" spacing={0.5} alignItems="center" sx={{ color: "warning.main" }}>
          <PsychologyOutlined sx={{ fontSize: "0.875rem" }} />
          <Typography variant="caption">Retrying ({typeof event.attempt === "number" ? event.attempt : 1}).</Typography>
        </Stack>,
      );
    } else if (event.type === "thinking" && rendered.length === 0) {
      rendered.push(
        <Stack key={`thinking-${index}`} direction="row" spacing={0.5} alignItems="center" sx={{ color: "text.secondary" }}>
          <SplitscreenOutlined sx={{ fontSize: "0.875rem" }} />
          <Typography variant="caption">Composing</Typography>
        </Stack>,
      );
    } else if (event.type === "turn_end" && event.reason === "member") {
      rendered.push(
        <Stack key={`stop-${index}`} direction="row" spacing={0.5} alignItems="center" sx={{ color: "text.secondary" }}>
          <StopCircleOutlined sx={{ fontSize: "0.875rem" }} />
          <Typography variant="caption">Stopped</Typography>
        </Stack>,
      );
    }
  });
  if (!rendered.length) return null;
  return (
    <Box data-testid="turn-timeline" sx={{ display: "flex", flexDirection: "column", gap: "2px", mb: "4px" }}>
      {rendered}
    </Box>
  );
}

/** PORCH-330: one interactive approval control row (the tool-activity row
 * presentation family). The plain-language change copy renders the row;
 * Approve and Decline write the decision on the gate's own ledger (the
 * ONE approval the apply seam evaluates); the machine detail (proposal
 * id, action id, field paths) renders ONLY behind the details affordance
 * (the connected-provider details family: collapsed by default,
 * `unmountOnExit` — nothing machine-facing rides the default render).
 * The status composes from the approval state of record: pending renders
 * the affordances; approved/refused/consumed render the honest state
 * (never an invented default) and offer no second decision. */
function ApprovalControlRow({ approval, onApprovalDecision = null }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!approval?.proposal?.id) return null;
  const pending = approval.status === "pending";
  const decide = async (approved) => {
    if (!pending || busy) return;
    setBusy(true);
    setError("");
    const landed = await onApprovalDecision?.(approval.proposal.id, approved);
    if (landed && landed.ok === false) setError(landed.error || "The hub refused that decision.");
    setBusy(false);
  };
  const statusLabel = pending
    ? null
    : approval.status === "consumed" ? "Applied" : approval.status === "approved" ? "Approved" : "Declined";
  return (
    <Box data-testid="approval-control-row" sx={{ maxWidth: "90%", alignSelf: "flex-start", display: "flex", gap: "6px", alignItems: "flex-start" }}>
      <BuildOutlined sx={{ fontSize: "1rem", color: "text.secondary", mt: "3px", flexShrink: 0 }} />
      <Box sx={{ border: "1px solid", borderColor: approval.status === "refused" ? "divider" : "primary.main", borderRadius: "8px", bgcolor: "var(--porch-surface)", px: "10px", py: "6px", minWidth: 0 }}>
        <Typography variant="body2">{approval.proposal.rendered ?? "Approval requested"}</Typography>
        {statusLabel && (
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary", mt: "2px" }} data-testid="approval-control-status">
            {statusLabel}
          </Typography>
        )}
        {/* PORCH-341: the silent-decision posture's named fallback — the
            report could not compose (an unresolvable model profile or a
            failed provider); the decision stands as recorded and nothing
            invented rides in its place. */}
        {approval.report?.state === "uncomposed" && (
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary", mt: "2px", whiteSpace: "pre-wrap" }} data-testid="approval-control-report">
            {`The report could not compose just now — ${approval.report.reason ?? "the model profile is not available"}. The decision stands as recorded.`}
          </Typography>
        )}
        {error && <Typography variant="caption" sx={{ display: "block", color: "error.main", mt: "2px", whiteSpace: "pre-wrap" }}>{error}</Typography>}
        <Stack direction="row" spacing={1} sx={{ mt: "2px" }}>
          {pending && (
            <>
              <Button size="small" variant="contained" data-testid="approval-approve" disabled={!onApprovalDecision || busy}
                onClick={() => void decide(true)} sx={{ textTransform: "none" }}>Approve</Button>
              <Button size="small" variant="outlined" data-testid="approval-decline" disabled={!onApprovalDecision || busy}
                onClick={() => void decide(false)} sx={{ textTransform: "none" }}>Decline</Button>
            </>
          )}
          <Button size="small" aria-expanded={detailsOpen} data-testid="approval-details"
            aria-label="Proposal details"
            onClick={() => setDetailsOpen((current) => !current)} sx={{ textTransform: "none" }}>
            {detailsOpen ? "Hide details" : "Details"}
          </Button>
        </Stack>
        {/* PORCH-328's details affordance law carries: the machine detail
            (the proposal id, the action id, the change's field paths)
            mounts only after the owner opens it — nothing
            machine-facing rides the default render. */}
        <Collapse in={detailsOpen} unmountOnExit>
          <Box sx={{ mt: "4px" }}>
            <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="approval-details-proposal">
              {`Proposal: ${approval.proposal.id}`}
            </Typography>
            {approval.machine?.action && (
              <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="approval-details-action">
                {`Action: ${approval.machine.action}`}
              </Typography>
            )}
            {Array.isArray(approval.machine?.fields) && approval.machine.fields.length > 0 && (
              <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="approval-details-fields">
                {`Fields: ${approval.machine.fields.join(", ")}`}
              </Typography>
            )}
          </Box>
        </Collapse>
      </Box>
    </Box>
  );
}

/** One tool row: a REFUSED call renders the hub's plain-language refusal
 * inline (never a silent drop, never a fabricated success); a successful
 * call stays the compact muted line (tool activity is named, never
 * narrated). PORCH-190: the workspace_deliver call is the delivery window
 * of record — it renders as a FILE ROW (the file's name, its optional
 * note, view + download riding the row) instead of the generic tool line;
 * every other tool row stays exactly as shipped. PORCH-193: the
 * social_draft_post call is the share-card handoff of record — it renders
 * as a HANDOFF ROW (the drafted text's preview and the compose-surface
 * affordance riding the row; the member's finger does the posting). */
function ToolRow({ entry, onFileAction = null, onDraftAction = null, approval = null, onApprovalDecision = null }) {
  // PORCH-233 (pair 14) SPACING EXCLUSION PIN (the ruled scope, Brian's
  // walk-back: "no extra margins needed for the tool calls"): the message
  // spacing pass of record (10px 0 on agent and user message blocks) never
  // touches tool activity rows — every row anatomy below (the compact tool
  // row, the refusal row, the file row, the handoff row) and the live
  // TurnTimeline rows carry NO added margin; the tight counted-rows
  // presentation stands. A spacing margin landing on any row is the
  // defect class this exclusion retires.
  const delivery = workspaceDeliveryFile(entry);
  if (delivery) {
    return (
      <Box data-testid="workspace-file-row" sx={{ maxWidth: "90%", alignSelf: "flex-start", display: "flex", gap: "6px", alignItems: "flex-start" }}>
        <DescriptionOutlined sx={{ fontSize: "1rem", color: "text.secondary", mt: "3px", flexShrink: 0 }} />
        <Box sx={{ border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "var(--porch-surface)", px: "10px", py: "6px", minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{delivery.name}</Typography>
          {delivery.note && <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap" }}>{delivery.note}</Typography>}
          <Stack direction="row" spacing={1} sx={{ mt: "2px" }}>
            <Button size="small" data-testid="workspace-file-row-view" disabled={!onFileAction}
              onClick={() => onFileAction?.(delivery.path, "view", delivery.name)} sx={{ textTransform: "none" }}>View</Button>
            <Button size="small" data-testid="workspace-file-row-download" disabled={!onFileAction}
              onClick={() => onFileAction?.(delivery.path, "download", delivery.name)} sx={{ textTransform: "none" }}>Save</Button>
          </Stack>
        </Box>
      </Box>
    );
  }
  const handoff = draftHandoff(entry);
  if (handoff) {
    const preview = draftHandoffPreview(handoff.text);
    return (
      <Box data-testid="draft-handoff-row" sx={{ maxWidth: "90%", alignSelf: "flex-start", display: "flex", gap: "6px", alignItems: "flex-start" }}>
        <DraftIcon />
        <Box sx={{ border: "1px solid", borderColor: "divider", borderRadius: "8px", bgcolor: "var(--porch-surface)", px: "10px", py: "6px", minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>Share draft</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap", minWidth: 0 }}>{preview}</Typography>
          <Stack direction="row" spacing={1} sx={{ mt: "2px" }}>
            <Button size="small" data-testid="draft-handoff-open" disabled={!onDraftAction}
              onClick={() => onDraftAction?.(handoff)} sx={{ textTransform: "none" }}>Open share card</Button>
          </Stack>
        </Box>
      </Box>
    );
  }
  // PORCH-330: the approval-control row of record — a proposed admin
  // action renders as the interactive Approve/Decline row (the plain
  // copy rides the row; the decision writes the gate's own ledger), and
  // a REFUSED apply renders the pending control inline beside the plain
  // refusal (the shipped refusal copy keeps its place; the refused apply
  // consumed nothing and the proposal stays pending until decided).
  if (entry.tool === "propose_admin_action" && approval) {
    return <ApprovalControlRow approval={approval} onApprovalDecision={onApprovalDecision} />;
  }
  const refusal = toolRefusalCopy(entry);
  if (refusal) {
    return (
      <Box data-testid="tool-refusal-row" sx={{ maxWidth: "90%", alignSelf: "flex-start", display: "flex", gap: "4px", alignItems: "flex-start" }}>
        <GavelGlyph />
        <Box sx={{ minWidth: 0 }}>
          {/* PORCH-220 (pair 14): the family phrase heads the refusal — the
              raw tool identifier renders nowhere; the failed outcome stays
              honest. (Dec 15: every tool row carries its outcome.) */}
          <Typography variant="caption" sx={{ display: "block", color: "text.secondary" }}>{`${toolPhrase(entry.tool)} — failed`}</Typography>
          <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", color: "text.secondary" }}>{refusal}</Typography>
          {entry.tool === "apply_admin_action" && approval && (
            <Box sx={{ mt: "4px" }}>
              <ApprovalControlRow approval={approval} onApprovalDecision={onApprovalDecision} />
            </Box>
          )}
        </Box>
      </Box>
    );
  }
  // PORCH-191: a web call's row names its own call (the query, the URL,
  // the result count / status / size ride the row) — the activity is
  // named, never narrated; every other tool stays the generic line.
  // PORCH-165 reopen (Brian, Dec 15, 2026): every tool row names its own
  // call and its outcome (executed / failed) — the anonymous agent-name
  // activity line retired as the named defect class of record
  // (two real calls rendered anonymously, never a render duplication).
  // The call's result payload never narrates: the row's text stays
  // unrendered, the refusal's plain language carries the failed story.
  const failed = toolOutcomeFailed(entry);
  const webLine = webActivityLine(entry);
  // PORCH-220 (pair 14): the row composes the descriptor's family phrase
  // plus its honest outcome (executed / failed) — one phrase source beside
  // the parameter schema, never a per-render guess; the raw tool
  // identifier and the "tool usage:" framing render nowhere.
  return (
    <Typography data-testid="tool-row" variant="caption" sx={{ color: "text.secondary", display: "inline-flex", alignItems: "center", gap: "4px", maxWidth: "90%" }}>
      <BuildOutlined sx={{ fontSize: "0.875rem" }} /> {webLine ?? toolRowCopy(entry.tool, failed)}
    </Typography>
  );
}

/** The tool row's outcome flag of record: the entry's settled JSON
 * outcome ({ ok, result } / { ok, error }) read field-by-field — true is
 * an executed call, false a failed one, null unparseable (the entry.text
 * itself never renders: results are named, never narrated). */
function toolOutcomeFailed(entry) {
  if (typeof entry?.text !== "string") return false;
  try {
    const outcome = JSON.parse(entry.text);
    return outcome && typeof outcome === "object" && outcome.ok === false;
  } catch { return false; }
}

const GavelGlyph = () => (
  <Typography component="span" variant="caption" sx={{ color: "text.secondary", lineHeight: 1 }}>§</Typography>
);

const DraftIcon = () => <EditOutlined sx={{ fontSize: "1rem", color: "text.secondary", mt: "3px", flexShrink: 0 }} />;

/** A queued steer row: the member's own "Add context" note, dashed and
 * transparent (the added-context treatment), stamped as context — never
 * presented as a fresh turn. */
function SteerRow({ text, at }) {
  return (
    <Box data-testid="add-context-row" sx={{ maxWidth: "90%", alignSelf: "flex-end", display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
      <TimestampLine at={at} />
      <Box sx={{ border: "1px dashed", borderColor: "primary.main", borderRadius: "8px", px: "10px", py: "4px", bgcolor: "transparent" }}>
        <Typography variant="caption" color="text.primary">Added context</Typography>
        <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>{text}</Typography>
      </Box>
    </Box>
  );
}

/** The quoted reply block: the reference's "Replied to" snippet, clamped. */
function ReplyQuote({ snippet }) {
  if (!snippet) return null;
  return (
    <Box data-testid="reply-quote-block" sx={{ mb: "4px", opacity: 0.85, minWidth: 0 }}>
      <Typography variant="caption" sx={{ borderLeft: "2px solid", borderColor: "inherit", pl: "6px", display: "block", minWidth: 0 }}>
        <Box component="span" sx={{ fontWeight: 600, display: "block" }}>Replied to</Box>
        <Box component="span" sx={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", whiteSpace: "pre-wrap" }}>
          {snippet}
        </Box>
      </Typography>
    </Box>
  );
}

/** The in-scroll topic header: the overline rule of the reference — a real
 * title only, the live (last) group at full opacity. */
function TopicHeader({ title, active }) {
  if (!hasRealTitle(title)) return null;
  return (
    <Typography data-testid="topic-header" variant="overline" color="text.secondary"
      sx={{ display: "block", borderBottom: "1px solid", borderColor: "divider", pb: "6px", mb: "10px", opacity: active ? 1 : 0.6,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontWeight: 700, letterSpacing: "0.08em" }}>
      {title}
    </Typography>
  );
}

/** One rendered row: user right-aligned in the primary bubble (the
 * square-corner "tail" toward its own edge), agent left in the card
 * bubble; the timestamp line on both; the reply quote in the bubble; the
 * model chip under the answer riding the multiple-options gate. */
function MessageRow({ row, agent, showModelLine, onReply, onFileAction = null, onDraftAction = null, approval = null, onApprovalDecision = null }) {
  const entry = row.entry;
  // Tool rows and steered context rows carry their own anatomy (the
  // compact muted line / the dashed added-context treatment).
  if (entry.role === "tool") return <ToolRow entry={entry} onFileAction={onFileAction} onDraftAction={onDraftAction} approval={approval} onApprovalDecision={onApprovalDecision} />;
  if (entry.role === "user" && entry.steered) return <SteerRow text={entry.text} at={entry.at ?? null} />;
  // PORCH-211 (pair 9): the brief in-conversation notice — the agent's
  // audited profile write announces itself in the pane the turn it
  // happens (a centered plain-language line, never a store entry).
  if (entry.notice) {
    return (
      <Box data-testid="profile-notice" role="status" sx={{ alignSelf: "center", maxWidth: "85%", textAlign: "center" }}>
        <Typography variant="caption" sx={{ color: "text.secondary", border: "1px solid", borderColor: "divider", borderRadius: "8px", px: "10px", py: "4px", display: "inline-block", bgcolor: "var(--porch-surface)" }}>
          {entry.text}
        </Typography>
      </Box>
    );
  }
  // PORCH-300: the never-silent compose degradation — a compose-stage
  // failure renders NAMED in the scroll (the failure class + the hub's
  // plain-language line), never a silent empty settle (a centered
  // warning line, never a store entry).
  if (entry.degradation) {
    return (
      <Box data-testid="degradation-notice" role="alert" sx={{ alignSelf: "center", maxWidth: "85%", textAlign: "center" }}>
        <Typography variant="caption" sx={{ color: "warning.main", border: "1px solid", borderColor: "warning.main", borderRadius: "8px", px: "10px", py: "4px", display: "inline-block", bgcolor: "var(--porch-surface)", whiteSpace: "pre-wrap" }}>
          {entry.text}
        </Typography>
      </Box>
    );
  }
  const isUser = entry.role === "user";
  // PORCH-233 (pair 14): the message block's spacing of record — a 10px 0
  // vertical margin on every agent and user message block (Brian's
  // verified number), the same constant in all three render states (this
  // block element carries settle and history replay; the live streaming
  // state's block carries it on PendingBubble) and both forms (the value
  // is not breakpoint-gated). Render-layer only: nothing in the store
  // record moves, and the vertical-only margin never widens the message
  // column (the wide-table scroll-inside-the-block law rides unchanged).
  return (
    <Box data-testid={isUser ? "user-message-row" : "agent-message-row"}
      onDoubleClick={onReply ? () => onReply(row) : undefined}
      style={{ margin: "10px 0" }}
      sx={{ maxWidth: { xs: "90%", sm: "80%" }, alignSelf: isUser ? "flex-end" : "flex-start",
        display: "flex", flexDirection: "column", alignItems: isUser ? "flex-end" : "flex-start", width: "100%", minWidth: 0 }}>
      <TimestampLine at={entry.at ?? null} />
      {entry.role === "agent" && Array.isArray(entry.events) && entry.events.length > 0 && <TurnTimeline events={entry.events} />}
      <Box className={isUser ? "chat-bubble--user" : "chat-bubble--assistant"} sx={{
        position: "relative", width: "100%", minWidth: 0, px: { xs: "10px", sm: "14px" }, py: "8px",
        bgcolor: isUser ? "primary.main" : "var(--porch-surface)", color: isUser ? "primary.contrastText" : "text.primary",
        border: isUser ? "none" : "1px solid", borderColor: "divider",
        borderRadius: isUser ? "12px 12px 2px 12px" : "2px 12px 12px 12px",
      }}>
        {Boolean(entry.quote?.snippet) && <ReplyQuote snippet={entry.quote.snippet} />}
        {isUser
          ? <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "break-word" }}>{entry.text}</Typography>
          : <MessageHtml content={entry.text} />}
        {/* PORCH-242: a delivered automation post carries its attribution
            face — the member-ambient "posted by an automation" line, never
            the agent's own voice and never a human member's post. */}
        {entry.automationAttribution && (
          <Typography variant="caption" sx={{ display: "block", mt: "4px", color: "text.secondary" }} data-testid="automation-attribution">
            Posted by an automation
          </Typography>
        )}
        {!isUser && showModelLine && row.provenance?.modelId && (
          <Chip size="small" variant="outlined" data-testid="model-attribution" label={row.provenance.modelId}
            sx={{ mt: "4px", height: 18, fontSize: "0.65rem", maxWidth: "90%" }} />
        )}
      </Box>
    </Box>
  );
}

function pendingTextLength(pendings) {
  return pendings.reduce((sum, turn) => sum + turn.text.length, 0);
}

/** The live streaming bubble: the composing state before any token, the
 * streamed text while it composes, the provider's retry row beside it
 * (folded to one replacing notice, the reference's folding law). */
function PendingBubble({ turn, conversation, agent }) {
  const thinking = Boolean(conversation?.thinking?.[turn.turnId]);
  // PORCH-233 (pair 14): the live streaming state's agent message block
  // carries the same 10px 0 spacing of record — one renderer's constant
  // across all three states, not a per-state variant.
  const retries = Number(conversation?.retries?.[turn.turnId] ?? 0);
  return (
    <Box role="status" data-testid="pending-bubble"
      style={{ margin: "10px 0" }}
      sx={{ maxWidth: { xs: "90%", sm: "80%" }, alignSelf: "flex-start", display: "flex", flexDirection: "column", alignItems: "flex-start", width: "100%", minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary">{agent?.name ?? "Your agent"}</Typography>
      {thinking && !turn.text && retries === 0 && <Typography variant="body2" color="text.secondary">Thinking…</Typography>}
      {turn.text && <MessageHtml content={turn.text} />}
      {retries > 0 && (
        <Box data-testid="provider-trouble-notice" role="status" aria-live="polite"
          sx={{ display: "flex", alignItems: "center", mt: "4px", px: "10px", py: "6px", maxWidth: "90%", borderRadius: "4px",
            bgcolor: "action.hover", borderLeft: "3px solid", borderLeftColor: "warning.main", color: "text.secondary" }}>
          <Typography variant="caption" fontStyle="italic">
            Your agent&apos;s provider is having trouble — still trying.
            {` Retrying (attempt ${retries}).`}
          </Typography>
        </Box>
      )}
    </Box>
  );
}

/**
 * The message stream: grouped by topics, follow-mode bottom, the "New
 * response" pill for the suspended follow, load-earlier pagination, tool
 * and steer rows, pending streaming bubbles, timestamps and the gated
 * model line.
 */
export function MessageList({ agent, conversation, topics = null, showModelLine = false, onLoadEarlier = null, onReply = null, onFileAction = null, onDraftAction = null, onApprovalDecision = null, scrollToTopicId = null }) {
  const rows = Array.isArray(conversation?.entries) ? conversation.entries : [];
  const scrollRef = useRef(null);
  const followingRef = useRef(true);
  const [pendingNew, setPendingNew] = useState(false);
  // PORCH-330: the approval-control family — the interactive Approve/
  // Decline row resolves per tool entry from the approval state of
  // record (the ledger seed + the live fan-out), keyed by proposal id;
  // every other entry composes nothing.
  const approvalFor = (entry) => (entry?.role === "tool" ? approvalRowFor(entry, { state: conversation, entries: rows }) : null);

  const pendings = (conversation?.pendingOrder ?? [])
    .filter((turnId) => typeof conversation?.pending?.[turnId] === "string" && conversation.pending[turnId] !== "")
    .map((turnId) => ({ turnId, text: conversation.pending[turnId] }));
  const liveThinking = Object.keys(conversation?.thinking ?? {})
    .some((turnId) => (conversation.pending?.[turnId] ?? "") === "");

  const scrollToBottom = (smooth = false) => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  const onScroll = () => {
    const container = scrollRef.current;
    if (!container) return;
    const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
    const nowFollowing = distance < FOLLOW_THRESHOLD;
    if (nowFollowing === followingRef.current) return;
    followingRef.current = nowFollowing;
    if (nowFollowing) setPendingNew(false);
  };

  // The bottom law (Brian, Dec 13): the resting position is the very
  // bottom — entry opens at the bottom, the stream follows as turns land,
  // and send scrolls to the echoed member row. A member scrolled up
  // suspends the follow: the pill queues the re-entry, never yanking.
  useLayoutEffect(() => {
    if (followingRef.current) scrollToBottom();
    else setPendingNew(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length, rows.at(-1)?.entry?.id, (rows.at(-1)?.entry?.text ?? "").length, pendings.map((turn) => turn.text.length).join(","), liveThinking]);


  // Topic navigation: the selector's pick scrolls that group's header into
  // view without disturbing the follow state the member chose.
  useEffect(() => {
    if (!scrollToTopicId) return;
    const container = scrollRef.current;
    const anchor = container?.querySelector(`[data-topic-anchor="${CSS.escape(scrollToTopicId)}"]`);
    if (anchor) {
      anchor.scrollIntoView({ behavior: "smooth", block: "start" });
      followingRef.current = false;
    }
  }, [scrollToTopicId]);

  // The topic groups of record: consecutive rows share a topic; the
  // boundary moves only when the stream's own topic field moves.
  const groups = [];
  rows.forEach((row) => {
    const topic = row.entry?.topic ?? groups.at(-1)?.topic ?? null;
    const last = groups.at(-1);
    if (!last || (topic && topic !== last.topic)) groups.push({ topic, rows: [row] });
    else last.rows.push(row);
  });

  const topicTitleFor = (topicName) => {
    // The scope's topic store resolves as the topic-row array of record
    // (the same Array.isArray discipline topicRowsFor applies at this
    // file's entry): a keyset that is not the array (e.g. a settled
    // wrapper object) resolves to nothing — never a crash on the render.
    return (Array.isArray(topics) ? topics : []).find((row) => row.topic === topicName)?.title ?? null;
  };

  return (
    <Box data-testid="message-list-scroll" ref={scrollRef} onScroll={onScroll}
      sx={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: "auto", px: { xs: "8px", sm: "12px" }, py: "8px", position: "relative" }}>
      {conversation?.hasMore && (
        <Box sx={{ display: "flex", justifyContent: "center", pb: "8px" }}>
          <Button size="small" data-testid="load-earlier" onClick={onLoadEarlier} sx={{ textTransform: "none" }}>
            Load earlier
          </Button>
        </Box>
      )}
      {!rows.length && !pendings.length ? (
        <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "4px", px: "12px", py: "40px" }}>
          <Typography variant="h6" data-testid="chat-empty-state" sx={{ fontWeight: 600, textAlign: "center", color: "text.primary" }}>
            {`Message ${agent?.name ?? "your agent"}`}
          </Typography>
        </Box>
      ) : (
        <Box data-testid="message-list-content" sx={{ display: "flex", flexDirection: "column" }}>
          {groups.map((group, groupIndex) => {
            const title = topicTitleFor(group.topic);
            const groupGap = groupIndex === groups.length - 1 ? "8px" : "16px";
            return (
              <Box key={group.topic || `group-${groupIndex}`} data-topic-anchor={group.topic || undefined}
                sx={{ mb: groupGap, display: "flex", flexDirection: "column" }}>
                <TopicHeader title={title} active={groupIndex === groups.length - 1} />
                {group.rows.map((row) => (
                  <MessageRow key={row.entry.id} row={row} agent={agent} showModelLine={showModelLine} onReply={onReply} onFileAction={onFileAction} onDraftAction={onDraftAction}
                    approval={approvalFor(row.entry)} onApprovalDecision={onApprovalDecision} />
                ))}
              </Box>
            );
          })}
          {pendings.map((turn) => <PendingBubble key={turn.turnId} turn={turn} conversation={conversation} agent={agent} />)}
          {liveThinking && !pendings.length && (
            <Box role="status" data-testid="thinking-row" sx={{ maxWidth: "90%", display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
              <Typography variant="caption" color="text.secondary">{agent?.name ?? "Your agent"}</Typography>
              <Typography variant="body2" color="text.secondary">Thinking…</Typography>
            </Box>
          )}
        </Box>
      )}
      {pendingNew && (
        <Box sx={{ position: "sticky", bottom: "8px", display: "flex", justifyContent: "center", pointerEvents: "none" }}>
          <Button data-testid="new-response-indicator" variant="contained" size="small"
            onClick={() => { setPendingNew(false); followingRef.current = true; scrollToBottom(true); }}
            sx={{ pointerEvents: "auto", textTransform: "none" }}>
            New response
          </Button>
        </Box>
      )}
    </Box>
  );
}

export default MessageList;
