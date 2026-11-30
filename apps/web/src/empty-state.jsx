// PORCH-159: the explained empty state — title + one-line why + a link to
// the prerequisite path, never a blank panel (the Nov 28 work-review ruling:
// camera-dependent surfaces name the prerequisite and its path).
import React from "react";
import { Box, Button, Paper, Stack, Typography } from "@mui/material";

/**
 * Shared explained empty state.
 *
 * @param {string} title — the state's name ("Connect cameras to use this").
 * @param {string} [reason] — the one-line why.
 * @param {string} [to] — the prerequisite path; renders the action link when
 *   a navigate is provided.
 * @param {function} [navigate] — the shell's navigate.
 * @param {function} [onAction] — a direct action alternative to the link.
 * @param {string} [actionLabel] — the action button's label (defaults "Open it").
 */
export function ExplainedEmpty({ title, reason, to, navigate, onAction, actionLabel = "Open it", sx }) {
  const act = onAction ?? (to && navigate ? () => navigate(to) : null);
  return <Paper elevation={0} sx={{ p: 3, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)", ...sx }}>
    <Stack spacing={0.75}>
      <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{title}</Typography>
      {reason && <Typography variant="body2" sx={{ color: "text.secondary" }}>{reason}</Typography>}
      {act && <Box><Button size="small" variant="outlined" onClick={act}>{actionLabel}</Button></Box>}
    </Stack>
  </Paper>;
}

export default ExplainedEmpty;
