// PORCH-159: the Security surface — the new top-level day-use entry for the
// security items. The ruled IA keeps ONE screen per concern with two entry
// points: the exact components these tabs render are the ones Settings →
// Home Management mounts (Cameras ride the home domain's cameras surface,
// Overwatch and the merged registry their own components), never duplicates.
// PORCH-308: the merged People & Things registry replaces the standalone
// Watchlists tab — the trainable Things classes render inside the registry.
import React from "react";
import { Box, Tab, Tabs, Typography } from "@mui/material";
import { HomeDashboard } from "./home.jsx";
import { Overwatch } from "./overwatch.jsx";
import { Registry } from "./registry.jsx";

const SECURITY_TABS = [
  { id: 'cameras', label: 'Cameras' },
  { id: 'overwatch', label: 'Overwatch' },
  { id: 'registry', label: 'People & Things' },
];

/** The Security surface: deep-linkable /security/<item>, sub-navigation
 * across the ruled items, one component per concern. */
export function SecurityShell({ item, data, actions, navigate }) {
  const active = SECURITY_TABS.find((tab) => tab.id === item) ?? SECURITY_TABS[0];
  return <Box sx={{ pb: 4 }}>
    <Typography variant="h4" sx={{ mb: 1 }}>Security</Typography>
    <Tabs value={active.id} onChange={(event, next) => navigate(`/security/${next}`)} aria-label="Security sections" sx={{ borderBottom: 1, borderColor: 'divider', mb: 3 }}>
      {SECURITY_TABS.map((tab) => <Tab key={tab.id} value={tab.id} label={tab.label} id={`security-tab-${tab.id}`} aria-controls={`security-panel-${tab.id}`} />)}
    </Tabs>
    <Box role="tabpanel" id={`security-panel-${active.id}`} aria-labelledby={`security-tab-${active.id}`}>
      {active.id === 'cameras' && <HomeDashboard data={data} actions={actions} navigate={navigate} section="cameras" subNav={false} />}
      {active.id === 'overwatch' && <Overwatch data={data} actions={actions} navigate={navigate} />}
      {active.id === 'registry' && <Registry data={data} actions={actions} navigate={navigate} />}
    </Box>
  </Box>;
}

export default SecurityShell;
