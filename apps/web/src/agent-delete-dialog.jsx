// PORCH-319: the conversation delete confirm dialog of record — extracted
// from the member pane's composition so EVERY chat surface renders the SAME
// owner-class confirm (the member pane and Torch's standing interface
// render one dialog component; the bare click never deletes — the confirm
// button alone is the sole path to the hub's audited DELETE {confirm:true},
// and the hub's refusal renders verbatim in the error slot).
import React from "react";
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";

export function ConversationDeleteDialog({ intent = null, onClose = null, onConfirm = null }) {
  return (
    <Dialog data-testid="conversation-delete-dialog" open={Boolean(intent)} onClose={onClose}>
      <DialogTitle>Delete “{intent?.label ?? "this conversation"}”?</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary">
          This removes the conversation and its messages — for you and your agent.
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          This cannot be undone — the conversation does not come back.
        </Typography>
        {intent?.error && (
          <Typography data-testid="conversation-delete-error" variant="caption" color="error" sx={{ display: "block", mt: 1 }}>
            {intent.error}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button size="small" onClick={onClose} sx={{ textTransform: "none" }}>Cancel</Button>
        <Button size="small" color="error" data-testid="conversation-delete-confirm" onClick={onConfirm} disabled={Boolean(intent?.busy)} sx={{ textTransform: "none" }}>Delete</Button>
      </DialogActions>
    </Dialog>
  );
}

export default ConversationDeleteDialog;
