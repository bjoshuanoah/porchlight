// PORCH-182: the member agent chat's composer — the reference composer's
// interactions rendered family-worded on the hub: Enter sends (Shift+Enter
// folds a newline), the Send button morphs into the Stop control while a
// turn is live (riding the live-loop's abort seam — a real stop, the
// partial preserved), a live turn makes the composer the Add Context lane
// (the member's note steers the open turn through the steering seam and
// shows as queued context until its entry confirms live), a quoted reply
// rides the quote chip, and the live turn rides the Add Context lane.
// Pinned to the pane's bottom edge (the last flex child of the column —
// never scrolled out of view). PORCH-228 (pair 1 status law of record):
// the composer-attached thinking indicator retired — the pane's one
// in-flight thinking status is the in-stream agent-state status beside
// the acting turn; nothing thinking renders here.
// PORCH-290 (pair 1's composer toolbar of record, Brian live use Dec 19,
// 2026): while the composer carries text, the attach affordance and the
// gauge donut ride a toolbar row ABOVE the input; an empty composer keeps
// the shipped inline composition (gauge immediately before the attach
// icon in the input row). Render-layer only — the flip is live with the
// draft, both forms ride the one shared render site.
import React, { useState, useRef } from "react";
import { Alert, Box, Button, IconButton, Stack, TextField, Typography } from "@mui/material";
import Close from "@mui/icons-material/Close";
import ReplyOutlined from "@mui/icons-material/ReplyOutlined";
import StopOutlined from "@mui/icons-material/StopOutlined";
import SendOutlined from "@mui/icons-material/SendOutlined";
import AddCommentOutlined from "@mui/icons-material/AddCommentOutlined";
import AttachFileOutlined from "@mui/icons-material/AttachFileOutlined";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
// PORCH-280 (pair 15): the context gauge — the 24px donut and the
// breakdown modal, rendered immediately before the attachments icon.
import ContextGauge from "./agent-context-gauge.jsx";
// PORCH-349: the draft-restore decision of record (a refused send re-arms
// the exact composed text).
import { restoredDraftAfterAck } from "./send-recovery.js";

/** The quoted-reply chip: the snippet the member is answering, clearable
 * before it ever leaves the composer. */
function ReplyChip({ snippet, onClear }) {
  return (
    <Stack data-testid="reply-quote-chip" direction="row" spacing={0.5} alignItems="center"
      sx={{ px: "8px", py: "4px", mx: "4px", bgcolor: "action.hover", borderRadius: "8px", minWidth: 0 }}>
      <ReplyOutlined sx={{ fontSize: "0.875rem", color: "text.secondary", flexShrink: 0 }} />
      <Box sx={{ minWidth: 0, overflow: "hidden" }}>
        <Typography variant="caption" sx={{ fontWeight: 600, display: "block" }}>Replied to</Typography>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", maxWidth: 320 }}>{snippet}</Typography>
      </Box>
      <IconButton size="small" aria-label="Remove quoted reply" onClick={onClear} sx={{ flexShrink: 0 }}>
        <Close sx={{ fontSize: "0.875rem" }} />
      </IconButton>
    </Stack>
  );
}

/** The pending-attachment chip: the file the member handed over in this —
 * still unsent — message, named and clearable before it rides the send. */
function AttachmentChip({ attachment, busy, onClear }) {
  return (
    <Stack data-testid="chat-attachment-chip" direction="row" spacing={0.5} alignItems="center"
      sx={{ px: "8px", py: "4px", mx: "4px", bgcolor: "action.hover", borderRadius: "8px", minWidth: 0 }}>
      <DescriptionOutlined sx={{ fontSize: "0.875rem", color: "text.secondary", flexShrink: 0 }} />
      <Box sx={{ minWidth: 0, overflow: "hidden" }}>
        <Typography variant="caption" sx={{ fontWeight: 600, display: "block" }}>
          {busy ? "Working on it…" : attachment?.name || "Attached file"}
        </Typography>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", maxWidth: 320 }}>
          Rides your next send
        </Typography>
      </Box>
      <IconButton size="small" data-testid="chat-attachment-clear" aria-label="Remove attached file" onClick={onClear} disabled={busy} sx={{ flexShrink: 0 }}>
        <Close sx={{ fontSize: "0.875rem" }} />
      </IconButton>
    </Stack>
  );
}

export function ChatComposer({ agent, contextSummary = null, responding = false, sendBusy = false, pendingSteers = [], draft: controlledDraft, onDraftChange, replyTo = null, attachment = null, intakeBusy = false, intakeError = "", onSend, onStop, onClearReply, onAttach = null, onClearAttachment = null }) {
  const [draftState, setDraft] = useState("");
  // PORCH-290: the draft rides controlled when the pane (or a test harness)
  // passes a value; otherwise the composer keeps its own internal draft —
  // one text source of record for the chrome's live state either way.
  const draft = controlledDraft !== undefined ? controlledDraft : draftState;
  const setDraftValue = (value) => {
    if (onDraftChange) onDraftChange(value);
    else setDraft(value);
  };
  // The live draft read for the restore decision (one ref per render covers
  // both the internal and the controlled draft).
  const draftNowRef = useRef(draft);
  draftNowRef.current = draft;

  // PORCH-349 (ac-2): the composer's draft survives a refused send. The
  // submit clears optimistically (the echo law still renders the words at
  // send), and when the send's promise resolves refused, the exact text is
  // re-armed in the composer — never dropped, never retyped. A draft the
  // member composed while the send was settling is never clobbered.
  const submit = async (event) => {
    if (event) event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const outcome = onSend?.(text);
    setDraft("");
    if (outcome && typeof outcome.then === "function") {
      try {
        const restored = restoredDraftAfterAck(await outcome, draftNowRef.current, text);
        if (restored !== null) setDraftValue(restored);
      } catch {
        // The send promise never rejects; a transport failure surfaces
        // through the pane's own never-silent states.
      }
    }
  };

  const onKeyDown = (event) => {
    // Enter sends; Shift+Enter folds a newline (the reference composer's
    // key law). Any other combination stays plain editing.
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      submit();
    }
  };

  // PORCH-290 (pair 1's composer toolbar of record, Brian live use Dec 19,
  // 2026): while the composer carries text, the attach affordance and the
  // gauge donut relocate together into a toolbar row ABOVE the input —
  // donut immediately before the attach affordance (pair 15's adjacency
  // rides whichever site resolves), no icon beside the input, the input
  // spans its full available width while typing. An empty composer keeps
  // the shipped inline composition. The SAME two chrome elements render at
  // whichever site resolves, so the breakdown modal and the attach
  // behaviors are identical from both sites — one element, one seam, the
  // flip is live with the draft. A whitespace-only draft holds the idle
  // composition (a stray space never flinches the chrome).
  const toolbarVisible = draft.trim().length > 0;
  const gaugeChrome = <ContextGauge summary={contextSummary} />;
  const attachChrome = (
    <IconButton size="small" component="label" data-testid="workspace-intake"
      aria-label="Attach a file for your agent" disabled={intakeBusy} sx={{ flexShrink: 0 }}>
      <AttachFileOutlined fontSize="small" />
      <input hidden type="file" data-testid="workspace-intake-input"
        onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ""; if (chosen) onAttach?.(chosen); }} />
    </IconButton>
  );

  return (
    <Box data-testid="chat-composer" sx={{ borderTop: "1px solid", borderColor: "divider", bgcolor: "background.paper", px: { xs: "8px", sm: "12px" }, pt: "4px", pb: "8px" }}>
      {pendingSteers.length > 0 && (
        <Stack spacing={0.5} sx={{ mb: "4px" }}>
          {pendingSteers.map((row) => (
            <Box key={row.id} data-testid="add-context-pending" sx={{ px: "8px", py: "2px", border: "1px dashed", borderColor: "primary.main", borderRadius: "8px" }}>
              <Typography variant="caption" color="text.secondary">Added context (queued)</Typography>
              <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>{row.text}</Typography>
            </Box>
          ))}
        </Stack>
      )}
      {replyTo && <ReplyChip snippet={replyTo} onClear={onClearReply} />}
      {/* PORCH-190: the intake of record. A refused hand-over renders the
          hub's plain language inline near the composer and sends nothing;
          a landed file rides the named chip until the send consumes it. */}
      {intakeError && (
        <Alert severity="warning" data-testid="chat-intake-error" sx={{ mx: "4px", my: "4px", py: 0 }}>
          <Typography variant="body2">{intakeError}</Typography>
        </Alert>
      )}
      {intakeBusy && <Typography data-testid="chat-intake-progress" variant="caption" color="text.secondary" sx={{ mx: "8px" }}>Handing the file over…</Typography>}
      {attachment && <AttachmentChip attachment={attachment} busy={intakeBusy} onClear={() => onClearAttachment?.()} />}
      {/* PORCH-228 (pair 1 status law of record, Dec 16, 2026): the
          composer-attached thinking status retires — the pane's ONE
          in-flight thinking indicator is the in-stream agent-state status
          beside the acting turn; no second thinking indicator renders
          attached to or beside the composer in any state (source pin:
          data-testid="composer-activity" renders nowhere). */}
      {/* PORCH-290 (pair 1's composer toolbar of record): while the
          composer carries text, the gauge donut + attach affordance ride
          this toolbar row ABOVE the input; the input row below carries no
          icon beside the field, so the field spans its full available
          width while typing. The donut renders immediately before the
          attach affordance here (pair 15's adjacency inside the toolbar). */}
      {toolbarVisible && (
        <Stack data-testid="chat-composer-toolbar" direction="row" spacing={1} alignItems="center" sx={{ mb: "4px" }}>
          {gaugeChrome}
          {attachChrome}
        </Stack>
      )}
      <Stack direction="row" spacing={1} alignItems="center" component="form" onSubmit={submit}>
        {/* PORCH-280 (pair 15): the context gauge of record — the 24px
            donut rides the composer chrome IMMEDIATELY BEFORE the
            attachments icon on both forms while the composer is EMPTY
            (the shipped inline composition; one shared composer render
            site; one DOM order everywhere). The percentage and band ride
            the cached last-turn summary; the click opens the breakdown
            modal (counts and labels only — no prompt content renders in
            the gauge family, the source pin). While the composer carries
            text, both controls live in the toolbar row above. */}
        {!toolbarVisible && gaugeChrome}
        {!toolbarVisible && attachChrome}
        <TextField
          fullWidth
          size="small"
          multiline
          maxRows={6}
          slotProps={{ htmlInput: { "data-testid": "chat-input" } }}
          inputProps={{ "data-testid": "chat-input" }}
          aria-label={`Message ${agent?.name ?? "your agent"}`}
          placeholder={`Message ${agent?.name ?? "your agent"}`}
          value={draft}
          onChange={(event) => setDraftValue(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {responding ? (
          <>
            {/* The morph of record: while a turn is live the send rides as
                Stop (the abort seam — a real stop, the partial preserved). */}
            <Button type="button" variant="contained" color="error" data-testid="stop-button"
              startIcon={<StopOutlined />} disabled={sendBusy} onClick={onStop} sx={{ textTransform: "none", flexShrink: 0 }}>
              Stop
            </Button>
            {/* The Add Context lane: the member's note queues as pending-
                steer and drains at the loop's boundary; its entry confirms
                live on the stream. */}
            <IconButton type="submit" data-testid="steer-send-button" aria-label="Add context to the running turn"
              disabled={!draft.trim()} sx={{ bgcolor: "action.hover" }}>
              <AddCommentOutlined />
            </IconButton>
          </>
        ) : (
          <Button type="submit" variant="contained" data-testid="send-button"
            startIcon={<SendOutlined />} disabled={sendBusy || !draft.trim()} sx={{ textTransform: "none", flexShrink: 0 }}>
            Send
          </Button>
        )}
      </Stack>
    </Box>
  );
}

export default ChatComposer;
