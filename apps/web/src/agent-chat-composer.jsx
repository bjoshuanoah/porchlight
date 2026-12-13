// PORCH-182: the member agent chat's composer — the reference composer's
// interactions rendered family-worded on the hub: Enter sends (Shift+Enter
// folds a newline), the Send button morphs into the Stop control while a
// turn is live (riding the live-loop's abort seam — a real stop, the
// partial preserved), a live turn makes the composer the Add Context lane
// (the member's note steers the open turn through the steering seam and
// shows as queued context until its entry confirms live), a quoted reply
// rides the quote chip, and the activity indicator names the working turn.
// Pinned to the pane's bottom edge (the last flex child of the column —
// never scrolled out of view).
import React, { useState } from "react";
import { Box, Button, IconButton, Stack, TextField, Typography, CircularProgress, Divider } from "@mui/material";
import Close from "@mui/icons-material/Close";
import ReplyOutlined from "@mui/icons-material/ReplyOutlined";
import StopOutlined from "@mui/icons-material/StopOutlined";
import SendOutlined from "@mui/icons-material/SendOutlined";
import AddCommentOutlined from "@mui/icons-material/AddCommentOutlined";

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

export function ChatComposer({ agent, responding = false, sendBusy = false, pendingSteers = [], replyTo = null, onSend, onStop, onClearReply }) {
  const [draft, setDraft] = useState("");

  const submit = (event) => {
    if (event) event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend?.(text);
    setDraft("");
  };

  const onKeyDown = (event) => {
    // Enter sends; Shift+Enter folds a newline (the reference composer's
    // key law). Any other combination stays plain editing.
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      submit();
    }
  };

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
      {responding && (
        <Stack data-testid="composer-activity" direction="row" spacing={0.5} alignItems="center" sx={{ mb: "2px", color: "text.secondary" }}>
          <CircularProgress size={12} color="primary" aria-label="Agent is responding" />
          <Typography variant="caption">Thinking…</Typography>
        </Stack>
      )}
      <Stack direction="row" spacing={1} alignItems="center" component="form" onSubmit={submit}>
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
          onChange={(event) => setDraft(event.target.value)}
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
