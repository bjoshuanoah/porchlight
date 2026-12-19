// PORCH-182: the topics control of record — the driftless reference's
// TopicDropdown rendered family-worded on the hub: a selector in the sticky
// header listing the conversation's topics, each row carrying the tri-state
// curation icon of record (the brain icon's color states: gray = not
// remembered, teal = remembered, red = retired; one click advances one
// state, and the member-only fourth click resets a retired topic). The
// demote path of record (PORCH-270) rides beside it on the remembered
// rows: the member's protected gray landing straight from the remembered
// state, never through retirement. The icon's tooltips are the copy of
// record verbatim; a curation click never navigates the row
// (stopPropagation). NO New Topic affordance renders
// anywhere — the Dec 13 ruling keeps topic drift LLM-determined and topic
// creation member-invisible.
import React from "react";
import { Box, Button, IconButton, Menu, Stack, Tooltip, Typography } from "@mui/material";
import Psychology from "@mui/icons-material/Psychology";
import PsychologyAlt from "@mui/icons-material/PsychologyAlt";
import DoNotDisturbOnOutlined from "@mui/icons-material/DoNotDisturbOnOutlined";
// The ruled color-to-state map of record lives as contract data
// (agent-chat-curation.js — the same discipline the group palette rides);
// this file only renders it.
import { CURATION_NOT_REMEMBERED, CURATION_REMEMBERED, CURATION_RETIRED } from "./agent-chat-curation.js";
// PORCH-215 (TS 6 title laws): the machinery/ghost classifier of record —
// the shared screen the write seams and the render seams both ride.
import { isMachineryTitle } from "@porchlight/shared/title-hygiene";

// The curation states of record rendered by icon color (the driftless
// shipped system): not remembered gray, remembered teal, retired red. The
// color carries the state; the tooltip names the action.
const STATE_GRAY = CURATION_NOT_REMEMBERED.color;
const STATE_TEAL = CURATION_REMEMBERED.color;
const STATE_RED = CURATION_RETIRED.color;

/**
 * The row's curation state: retired (deprecated) wins whenever both are
 * ever set; remembered next; the default is not remembered (gray).
 */
export function curationStateOf(row) {
  if (row?.deprecated) return "retired";
  if (row?.remembered) return "remembered";
  return "not-remembered";
}

function curationIconFor(state) {
  if (state === "retired") return { Icon: PsychologyAlt, color: STATE_RED, tooltip: CURATION_RETIRED.tooltip };
  if (state === "remembered") return { Icon: Psychology, color: STATE_TEAL, tooltip: CURATION_REMEMBERED.tooltip };
  return { Icon: PsychologyAlt, color: STATE_GRAY, tooltip: CURATION_NOT_REMEMBERED.tooltip };
}

/** One topic row's curation icon: the color IS the state; the click
 * advances one state and never navigates the row. */
function CurationIcon({ row, busy, onCurate }) {
  const state = curationStateOf(row);
  const { Icon, color, tooltip } = curationIconFor(state);
  return (
    <Tooltip title={tooltip}>
      <IconButton size="small" data-testid="topic-curation-toggle" data-topic-state={state}
        aria-label={tooltip} disabled={busy}
        onClick={(event) => { event.stopPropagation(); onCurate?.(row); }}
        sx={{ color, flexShrink: 0 }} aria-disabled={busy}>
        <Icon fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}

/** The demote path of record (PORCH-270): the member's demote on a
 * REMEMBERED (teal) topic. One small control beside the curation icon,
 * riding the ONE runtime curation path (the same wire the icon's advance
 * rides) — the member's protected gray landing straight from the
 * remembered state, never the recorded advance through retirement. The
 * landing state is the family label of record (pair 7); the click never
 * navigates the row. */
function DemoteControl({ row, busy, onDemote }) {
  return (
    <Tooltip title="Not remembered">
      <IconButton size="small" data-testid="topic-demote" aria-label="Not remembered" disabled={busy}
        onClick={(event) => { event.stopPropagation(); onDemote?.(row); }}
        sx={{ color: "text.disabled", flexShrink: 0 }} aria-disabled={busy}>
        <DoNotDisturbOnOutlined fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}

/** A real topic title: the runtime's placeholder stages (the untitled
 * generation steps) never render as topic headers or selector rows, and —
 * PORCH-215 (TS 6, the render exclusion) — a stored machinery or
 * positional-ghost title ("later in this conversation", "PERSONALITY SETUP
 * AND TESTING") presents nothing either: where it would show, the neutral
 * placeholder renders instead while no content-derived title exists. The
 * store row stays byte-identical; this is a render-only screen. */
export function hasRealTitle(title) {
  if (typeof title !== "string") return false;
  const normalized = title.trim().toLowerCase();
  if (!normalized) return false;
  if (["new topic", "untitled topic", "untitled"].includes(normalized)) return false;
  if (isMachineryTitle(title)) return false;
  return true;
}

/**
 * The topics selector: renders the active topic's real title when it
 * exists, otherwise simply "Topics"; the menu lists this conversation's
 * topics (each carrying its title, summary line, and curation icon) and a
 * row tap scrolls the conversation to that topic's header. A topic without
 * a real title reads by its subject line (the runtime's derived name).
 *
 * PORCH-254 (mobile): the title renders smaller and binds to a PERCENTAGE
 * max-width of the available header space (resolved against the real
 * header width — never a fixed pixel guess) with hidden overflow; the
 * ellipsis is the truncation marker. An overflowing title never spills
 * onto the agent name and never widens or pushes the header.
 */
export function TopicSelector({ topics, busy = false, onPick, onCurate, mobile = false }) {
  const [anchorEl, setAnchorEl] = React.useState(null);
  const rows = Array.isArray(topics) ? topics : [];
  const activeRow = rows.find((row) => row.active) ?? rows.at(-1) ?? null;
  const activeLabel = activeRow && hasRealTitle(activeRow.title) ? activeRow.title : null;
  return (
    <>
      <Button data-testid="topic-selector" size="small" onClick={(event) => setAnchorEl(event.currentTarget)}
        sx={{ textTransform: "none", minWidth: 0, ...(mobile ? { maxWidth: "45%", flex: "0 1 auto", overflow: "hidden" } : { maxWidth: 260, flexShrink: 1 }) }}>
        <Typography variant={mobile ? "body2" : "subtitle2"} noWrap>{activeLabel ?? "Topics"}</Typography>
      </Button>
      <Menu data-testid="topic-dropdown" anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }} PaperProps={{ sx: { width: 320, maxHeight: "60vh" } }}>
        <TopicMenuBody topics={rows} busy={busy} onPick={(topic) => { setAnchorEl(null); onPick?.(topic); }} onCurate={onCurate} />
      </Menu>
    </>
  );
}

/** The topics menu's body of record (exported for direct rendering — the
 * same markup the open menu carries): the conversation's topic rows, each
 * with its title, summary line, and tri-state curation icon; the empty
 * state names itself plainly. */
export function TopicMenuBody({ topics, busy = false, onPick, onCurate }) {
  const rows = Array.isArray(topics) ? topics : [];
  if (rows.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ p: 2 }} data-testid="topic-menu-empty">
        Topics gather as the conversation moves on.
      </Typography>
    );
  }
  return (
    <>
      {rows.map((row) => {
        // PORCH-215: the label reads the real title, else the topic's
        // derived name, else the neutral placeholder — a machinery or ghost
        // string never renders as the row's label.
        const label = hasRealTitle(row.title) ? row.title : hasRealTitle(row.topic) ? row.topic : "New topic";
        if (!label) return null;
        const state = curationStateOf(row);
        return (
          <Stack key={row.topic} data-testid="topic-row" direction="row" alignItems="center" spacing={1}
            onClick={() => onPick?.(row.topic)}
            sx={{ px: 2, py: 1, cursor: "pointer", "&:hover": { bgcolor: "action.hover" } }}>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="body2" noWrap sx={{ fontWeight: 500 }}>{label}</Typography>
              {row.summary && (
                <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>{row.summary}</Typography>
              )}
            </Box>
            {state === "remembered" && (
              <DemoteControl row={row} busy={busy} onDemote={(picked) => { onCurate?.(picked, true); }} />
            )}
            <CurationIcon row={row} busy={busy} onCurate={(picked) => { onCurate?.(picked); }} />
          </Stack>
        );
      })}
    </>
  );
}

export default TopicSelector;
