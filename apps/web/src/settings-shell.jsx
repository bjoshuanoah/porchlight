// PORCH-159: the settings side-navigated shell — the ruled IA of record
// (Platform / Social Network / Home Management / AI, Brian's Nov 28, 2026
// work review). Groups and their items ride the model in console-tabs.js;
// every deep link is /settings/<group>/<item> and renders ONE concern's
// re-hosted panels — the owner console tabs, the family organizer, and the
// home-management/security components all render here without a rebuild.
import React from "react";
import { Box, List, ListItemButton, ListItemText, Paper, Stack, Typography } from "@mui/material";
import { settingsGroups } from "./console-tabs.js";
import { OwnerConsole } from "./identity.jsx";
import { HomeDashboard, FamiliesOrganizer } from "./home.jsx";
import { Overwatch } from "./overwatch.jsx";
import { Watchlists } from "./watchlists.jsx";
import { People } from "./people.jsx";
import { Agent } from "./agent.jsx";

/** The Settings item renderer of record: one item, one concern. The owner
 * console re-hosts chromeless (its tab model lives on; the shell picks the
 * item's concern), the home domain re-hosts its own surfaces with the
 * everyday sub-nav off, and the security/registry components mount as-is. */
function SettingsItem({ group, item, data, actions, navigate }) {
  switch (`${group}/${item}`) {
    case 'platform/server':
      return <Stack spacing={2}>
        {/* The ruled Server item: the hub's own identity card plus the
            audited activity trail (the console's Activity panel re-hosted). */}
        <Paper elevation={0} sx={{ p: 2, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }}>
          <Typography variant="h6" gutterBottom>Server</Typography>
          <Typography>{data?.network?.name || data?.server?.name || "This family's hub"}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ wordBreak: "break-all", mt: 0.5 }}>
            {data?.server?.url || "The hub serving this page"}
          </Typography>
          {data?.offline && <Typography variant="body2" color="error" sx={{ mt: 1 }}>The hub is unreachable right now — saved moments may be out of date.</Typography>}
        </Paper>
        <OwnerConsole data={data} actions={actions} navigate={navigate} initialTab="activity" />
      </Stack>;
    case 'platform/storage':
      return <OwnerConsole data={data} actions={actions} navigate={navigate} initialTab="storage" />;
    case 'platform/updates':
      return <OwnerConsole data={data} actions={actions} navigate={navigate} initialTab="updates" />;
    case 'platform/address':
      return <OwnerConsole data={data} actions={actions} navigate={navigate} initialTab="address" />;
    case 'social/invitations':
      return <OwnerConsole data={data} actions={actions} navigate={navigate} initialTab="invitations" />;
    case 'social/members':
      return <OwnerConsole data={data} actions={actions} navigate={navigate} initialTab="members" />;
    case 'social/families':
      return <FamiliesOrganizer data={data} actions={actions} navigate={navigate} />;
    case 'home/homes':
      return <HomeDashboard data={data} actions={actions} navigate={navigate} section="rooms" subNav={false} />;
    case 'home/devices':
      return <HomeDashboard data={data} actions={actions} navigate={navigate} section="devices" subNav={false} />;
    case 'home/camera':
      return <HomeDashboard data={data} actions={actions} navigate={navigate} section="cameras" subNav={false} />;
    case 'home/overwatch':
      return <Overwatch data={data} actions={actions} navigate={navigate} />;
    case 'home/watchlists':
      return <Watchlists data={data} actions={actions} navigate={navigate} />;
    case 'home/people':
      return <People data={data} actions={actions} navigate={navigate} />;
    case 'ai/agents':
      // Agent assignments: the member card plus the hub-admin assignment
      // surfaces. Model profiles (their own ruled item) ride LLM Settings.
      return <Agent data={data} actions={actions} navigate={navigate} scope="agents" />;
    case 'ai/llm-settings':
      return <Agent data={data} actions={actions} navigate={navigate} scope="llm" />;
    default:
      return <Typography color="text.secondary">This settings section is not available yet.</Typography>;
  }
}

/** The side-navigated settings shell: deep-linkable, active-item state,
 * full-page surface (never a modal). */
export function SettingsShell({ group, item, data, actions, navigate }) {
  const activeGroup = settingsGroups.find((entry) => entry.id === group) ?? settingsGroups[0];
  const activeItem = activeGroup.items.find((entry) => entry.id === item) ?? activeGroup.items[0];
  return <Box sx={{ maxWidth: 1180, mx: 'auto' }}>
    <Stack direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 2, md: 4 }}>
      <Box sx={{ minWidth: { md: 210 }, flex: { md: '0 0 210px' } }} component="nav" aria-label="Settings groups">
        {settingsGroups.map((entry) => (
          <Box key={entry.id} sx={{ mb: 2 }}>
            <Typography variant="overline" color="text.secondary" sx={{ display: 'block' }}>{entry.label}</Typography>
            <List dense disablePadding>
              {entry.items.map((itemEntry) => (
                <ListItemButton key={itemEntry.id} dense disableRipple
                  aria-current={entry.id === activeGroup.id && itemEntry.id === activeItem.id ? "true" : undefined}
                  selected={entry.id === activeGroup.id && itemEntry.id === activeItem.id}
                  onClick={() => navigate(`/settings/${entry.id}/${itemEntry.id}`)}
                  sx={{ borderRadius: 1, minHeight: 44 }}>
                  <ListItemText primary={itemEntry.label} primaryTypographyProps={{ variant: 'body2', fontWeight: entry.id === activeGroup.id && itemEntry.id === activeItem.id ? 600 : 400 }} />
                </ListItemButton>
              ))}
            </List>
          </Box>
        ))}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }} component="section" aria-label={`Settings — ${activeItem.label}`}>
        <SettingsItem group={activeGroup.id} item={activeItem.id} data={data} actions={actions} navigate={navigate} />
      </Box>
    </Stack>
  </Box>;
}

export default SettingsShell;
