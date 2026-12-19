// PORCH-280 (pair 15): the context gauge — the 24px donut in the composer
// chrome immediately before the attachments icon (BOTH forms; the composer
// is the one shared render site, so one DOM order everywhere), and the
// breakdown modal its click opens. The gauge is the member-side diagnostic
// of record: percentage and band per settled response, counts and labels
// only — no prompt content string renders anywhere in the gauge family
// (the source pin; the sweep family extends). No click-through to content;
// no tooltip beyond the percentage. The modal is a projection over the
// turn's measurement summary — no new data store. Ink rides the theme
// tokens only (the mode system's law): the bands are the palette's
// success/warning/error, the track the divider, the label the disabled
// text.
import React, { useState } from "react";
import { Dialog, DialogContent, DialogTitle, IconButton, Stack, Tooltip, Typography, useTheme } from "@mui/material";

/** The band palette of record — working bands green ≤ 50%, yellow ≤ 80%,
 * red > 80%, rendered as the theme's success/warning/error tokens. */
export function bandColorOf(theme, band) {
  const palette = theme.palette;
  return band === "green" ? palette.success.main : band === "yellow" ? palette.warning.main : palette.error.main;
}

/** The 24px donut of record: the percentage arc around the budget's
 * circle, rendered from the cached last-turn summary (the pane's cache;
 * nothing computes here). Percentage-only tooltip: no content, no more. */
function Donut({ summary }) {
  const theme = useTheme();
  const percent = Number(summary?.percent ?? 0);
  const band = summary ? bandColorOf(theme, summary.band) : theme.palette.action.disabled;
  const empty = theme.palette.divider;
  const ink = theme.palette.text.disabled;
  const radius = 10;
  const circumference = 2 * Math.PI * radius;
  const arc = (Math.min(Math.max(percent, 0), 100) / 100) * circumference;
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" data-testid="context-gauge-donut" role="img" aria-label={`Context: ${percent}% of budget`}>
      <circle cx="12" cy="12" r={radius} fill="none" stroke={empty} strokeWidth="3" />
      {percent > 0 && (
        <circle
          cx="12" cy="12" r={radius} fill="none"
          stroke={band}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={`${arc} ${circumference - arc}`}
          transform="rotate(-90 12 12)"
        />
      )}
      <text x="12" y="15" textAnchor="middle" fontSize="7" fill={ink}>
        {percent ? `${percent}%` : ""}
      </text>
    </svg>
  );
}

/** The breakdown modal's body of record: one row per component of record,
 * each with its token count and its cap or budget share; over-cap blocks
 * render flagged. Counts and labels only. (A plain export so the render
 * proof carries under react-dom/server — the Dialog's portal renders
 * body-less in SSR.) */
export function BreakdownBody({ summary }) {
  const budget = Number(summary?.budget ?? 0);
  return (
    <>
      <DialogTitle data-testid="context-breakdown-title">Context breakdown</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" data-testid="context-breakdown-total">
          {`Your conversation's context rides ${summary ? summary.total.toLocaleString("en") : 0} of ${budget.toLocaleString("en")} tokens (${summary ? summary.percent : 0}%).`}
        </Typography>
        <Stack spacing={0.5} sx={{ mt: 1 }}>
          {(summary?.rows ?? []).map((row) => (
            <Stack key={row.id} data-testid="context-breakdown-row" direction="row" alignItems="center" spacing={1} sx={{ borderTop: "1px solid", borderColor: "divider", py: "4px" }}>
              <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>{row.label}</Typography>
              {row.flagged === true && (
                <Typography variant="caption" data-testid="context-breakdown-flag" sx={{ color: "warning.main" }}>
                  {/* The honest flag of record: a member-authored block composed
                      WHOLE past its allotment renders OVER CAP with its true
                      numbers (nothing was held); a clamped copy renders its
                      honest held-at-cap line. */}
                  {row.cap != null && Number(row.tokens) > Number(row.cap)
                    ? `over cap (${Number(row.tokens).toLocaleString("en")}/${Number(row.cap).toLocaleString("en")})`
                    : "held at its cap"}
                </Typography>
              )}
              <Typography variant="body2" data-testid="context-breakdown-tokens" sx={{ fontVariantNumeric: "tabular-nums" }}>
                {Number(row.tokens ?? 0).toLocaleString("en")}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ width: 88, textAlign: "right", flexShrink: 0 }}>
                {row.cap != null ? `cap ${Number(row.cap).toLocaleString("en")}` : `of ${summary ? Number(summary.budget).toLocaleString("en") : 0}`}
              </Typography>
            </Stack>
          ))}
        </Stack>
      </DialogContent>
    </>
  );
}

/** The breakdown modal of record: the dialog wrapper around the body —
 * opened by the gauge's click, closed by the backdrop or the call. */
export function ContextBreakdown({ summary, onClose }) {
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <BreakdownBody summary={summary} />
    </Dialog>
  );
}

/** The chrome control of record: the donut, immediately before the
 * attachments icon, opening the breakdown on click. */
export function ContextGauge({ summary = null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip title={summary ? `Context: ${summary.percent}%` : "Context"}>
        <IconButton
          size="small"
          data-testid="context-gauge"
          aria-label={summary ? `Context: ${summary.percent}%` : "Context"}
          sx={{ flexShrink: 0, p: "2px" }}
          onClick={() => setOpen((value) => !value)}
        >
          <Donut summary={summary} />
        </IconButton>
      </Tooltip>
      {open && <ContextBreakdown summary={summary} onClose={() => setOpen(false)} />}
    </>
  );
}

export default ContextGauge;
