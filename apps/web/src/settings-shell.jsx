// PORCH-159: the settings side-navigated shell — the ruled IA of record
// (Platform / Social Network / Home Management / AI, Brian's Nov 28, 2026
// work review). Groups and their items ride the model in console-tabs.js;
// every deep link is /settings/<group>/<item> and renders ONE concern's
// re-hosted panels — the owner console tabs, the family organizer, and the
// home-management/security components all render here without a rebuild.
// PORCH-163: the mobile drawer form below the app's mobile breakpoint. The
// form of record per breakpoint ("Settings shell on mobile", Brian's IA pair
// amendment, Nov 28, 2026): below 900px the item view renders full-page and
// the side nav of record rides a temporary MUI Drawer with a settings header
// row; at 900px and above the persistent shell renders exactly as shipped.
// The shell itself never reads a viewport — main.jsx resolves the form on
// the same media-query line (the app's one mobile breakpoint) the compose
// surface rides and passes it in, so the drawer component tests render
// without a DOM.
import React, { useState } from "react";
import { Alert, Box, Drawer, FormControlLabel, IconButton, List, ListItemButton, ListItemText, Paper, Stack, Switch, Typography } from "@mui/material";
import MenuOutlined from "@mui/icons-material/MenuOutlined";
// The app shell's single mobile line (899.95px, the compose surface's
// max-width media query) is read one story up: main.jsx resolves the form
// on MOBILE_CLASS_MAX and passes it in; this file owns no viewport query.
import { settingsGroups, userSettingsGroups, visibleSettingsGroups } from "./console-tabs.js";
import { cssVars } from "./theme.js";
import { OwnerConsole, Settings } from "./identity.jsx";
import { viewerRole } from "./member-directory.js";
import { HomeDashboard, FamiliesOrganizer } from "./home.jsx";
import { Overwatch } from "./overwatch.jsx";
// PORCH-308: the ONE registry surface — People + Watchlists merge under it.
import { Registry } from "./registry.jsx";
import { Agent, MemberAgentSettings } from "./agent.jsx";
import { SetupDiagnosticsScreen } from "./setup-paths.jsx";
import { TorchConsoleScreen } from "./torch-console.jsx";
import ToolSettingsScreen from "./tools-settings.jsx";

function SurfaceVisibilitySettings({ data, actions }) {
  const [error, setError] = useState("");
  const settings = data?.surfaceVisibility ?? { home: false, security: false };
  const change = async (surface, enabled) => {
    setError("");
    try {
      await actions.setSurfaceVisibility(surface, enabled);
    } catch (cause) {
      setError(cause?.message || "The visibility setting could not be saved.");
    }
  };
  return <Stack spacing={2}>
    <Typography variant="h6">Surface visibility</Typography>
    <Typography color="text.secondary">These switches control who sees Home and Security entry points. They do not change access scopes.</Typography>
    {error && <Alert severity="error">{error}</Alert>}
    <FormControlLabel control={<Switch checked={settings.home === true} onChange={(_event, checked) => void change("home", checked)} />} label="Home" />
    <FormControlLabel control={<Switch checked={settings.security === true} onChange={(_event, checked) => void change("security", checked)} />} label="Security" />
  </Stack>;
}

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
    case 'home/homes':
      return <Stack spacing={2}>
        <HomeDashboard data={data} actions={actions} navigate={navigate} section="rooms" subNav={false} />
        <SurfaceVisibilitySettings data={data} actions={actions} />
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
    case 'home/devices':
      return <HomeDashboard data={data} actions={actions} navigate={navigate} section="devices" subNav={false} />;
    case 'home/camera':
      return <HomeDashboard data={data} actions={actions} navigate={navigate} section="cameras" subNav={false} />;
    case 'home/overwatch':
      return <Overwatch data={data} actions={actions} navigate={navigate} />;
    case 'home/registry':
      // PORCH-308: the merge ruling — the retired home/watchlists and
      // home/people items land here (main.jsx resolves their deep links).
      return <Registry data={data} actions={actions} navigate={navigate} />;
    case 'ai/agents':
      // Agent assignments: the member card plus the hub-admin assignment
      // surfaces. Model profiles (their own ruled item) ride LLM Settings.
      // PORCH-184: the plain personality editor's home is the member's user
      // settings agent block — the governance shell renders no member
      // personality surface.
      return <Agent data={data} actions={actions} navigate={navigate} scope="agents" />;
    case 'ai/llm-settings':
      return <Agent data={data} actions={actions} navigate={navigate} scope="llm" />;
    case 'ai/tools':
      // PORCH-200: the owner tool families — gate, dependency, Install.
      return <ToolSettingsScreen actions={actions} />;
    case 'ai/torch':
      // PORCH-312: the standing interface home — the standing chat, the
      // combined panel (Torch's own reads, hub-scoped), and the admin rows.
      return <TorchConsoleScreen data={data} actions={actions} navigate={navigate} />;
    case 'platform/setup':
      // PORCH-304: Setup & Diagnostics — the shared progress record's later
      // home (the same list both setup front doors render, from the same seam).
      return <SetupDiagnosticsScreen data={data} actions={actions} navigate={navigate} />;
    default:
      return <Typography color="text.secondary">This settings section is not available yet.</Typography>;
  }
}

/** PORCH-163: the settings header row below 900px — the page title plus the
 * drawer-open control (accessible name "Open settings navigation"). The one
 * affordance that opens the ruled side nav on the mobile form. */
export function SettingsHeaderRow({ onOpen }) {
  return <Stack direction="row" alignItems="center" justifyContent="space-between" component="header" sx={{ mb: 1.5 }}>
    <Typography variant="h6">Settings</Typography>
    <IconButton aria-label="Open settings navigation" onClick={onOpen} sx={{ minWidth: 44, minHeight: 44 }}>
      <MenuOutlined />
    </IconButton>
  </Stack>;
}

/** PORCH-163: the ruled side nav riding a temporary MUI Drawer under the
 * Porchlight theme — the four ruled groups as section headers, their items
 * as rows at the 44px touch floor with the active-item state visible. It
 * carries the desktop nav's one data model (settingsGroups), re-presented
 * for touch: selecting an item writes the deep link and closes the drawer
 * in the same frame. Escape and the scrim tap land on the same one close
 * routine below (MUI Modal defaults — no disable flags), and the focus
 * trap while open is Modal's default behavior, released to the page on
 * close. The scrim rides the compose modal's warm backdrop token, never a
 * cold gray. */
export function SettingsDrawer({ open, onClose, activeGroup, activeItem, navigate, groups, itemRoute }) {
  return <Drawer
    open={open}
    onClose={onClose}
    ModalProps={{ keepMounted: false }}
    slotProps={{
      paper: {
        component: "nav", "aria-label": "Settings navigation",
        sx: { width: 300, pt: 2, px: 2, bgcolor: "var(--porch-surface)" },
      },
      backdrop: {
        sx: { backgroundColor: cssVars.composeBackdrop, backdropFilter: "blur(4px)", WebkitBackdropFilter: "blur(4px)" },
      },
    }}
  >
    <SettingsDrawerNav activeGroup={activeGroup} activeItem={activeItem} navigate={navigate} onClose={onClose} groups={groups} itemRoute={itemRoute} />
  </Drawer>;
}

/** The drawer's ruled nav body — the side-nav groups' data model of record
 * (the ruled owner groups by default; the user-settings shell passes its
 * own member groups), re-presented for touch. Exported so the DOM contract
 * (groups, order,
 * rows, active state) renders for the node --test sweep without a portal
 * (MUI Modal children are client-mounted, so the Drawer's own content
 * never server-renders). Its row pick runs the one same-frame routine:
 * write the deep link, close through the drawer's onClose. */
export function SettingsDrawerNav({ activeGroup, activeItem, navigate, onClose, groups, itemRoute }) {
  const entries = groups ?? settingsGroups;
  const routeOf = itemRoute ?? ((group, item) => `/settings/${group}/${item}`);
  return <>{entries.map((entry) => (
    <Box key={entry.id} sx={{ mb: 2.5 }}>
      <Typography variant="overline" color="text.secondary" sx={{ display: 'block' }}>{entry.label}</Typography>
      <List dense disablePadding>
        {entry.items.map((itemEntry) => (
          <ListItemButton key={itemEntry.id} dense disableRipple
            aria-current={entry.id === activeGroup && itemEntry.id === activeItem ? "true" : undefined}
            selected={entry.id === activeGroup && itemEntry.id === activeItem}
            onClick={() => { navigate(routeOf(entry.id, itemEntry.id)); onClose(); }}
            sx={{ borderRadius: 1, minHeight: 44 }}>
            <ListItemText primary={itemEntry.label} primaryTypographyProps={{ variant: 'body2', fontWeight: entry.id === activeGroup && itemEntry.id === activeItem ? 600 : 400 }} />
          </ListItemButton>
        ))}
      </List>
    </Box>
  ))}</>;
}

/** The side-navigated settings shell: deep-linkable, active-item state,
 * full-page surface (never a modal). PORCH-163: the breakpoint form splits
 * here — below 900px the item view renders full-page under the settings
 * header row and the side nav of record rides the overlay drawer (closed
 * by default, so deep links resolve drawer-closed); at 900px and above the
 * persistent side-nav shell renders exactly as shipped. The form arrives
 * resolved from main.jsx on the app's one mobile media-query line. */
export function SettingsShell({ group, item, data, actions, navigate, form = "desktop" }) {
  // PORCH-184 (ac-3/ac-4): the shell's groups filter through the existing
  // capability family — the owner rides every ruled surface; the delegate
  // rides exactly the items the capability ladder grants (the ONE table the
  // hub's API guards refuse through) and nothing more; a plain member never
  // reaches the shell (the route gate). The deep-link resolution below runs
  // against the VISIBLE groups only, so a delegate's route to a non-granted
  // item resolves to their first granted surface — a refused panel never
  // renders half-armed.
  const roleOfViewer = viewerRole(data) ?? "member";
  const groups = visibleSettingsGroups(roleOfViewer);
  const activeGroup = groups.find((entry) => entry.id === group) ?? groups[0];
  const activeItem = activeGroup.items.find((entry) => entry.id === item) ?? activeGroup.items[0];
  const [drawerOpen, setDrawerOpen] = useState(false);
  const openDrawer = () => setDrawerOpen(true);
  const closeDrawer = () => setDrawerOpen(false);
  return <Box sx={{ maxWidth: 1180, mx: 'auto' }}>
    {form === "mobile"
      ? <>
        <SettingsHeaderRow onOpen={openDrawer} />
        <Box component="section" aria-label={`Settings — ${activeItem.label}`}>
          <SettingsItem group={activeGroup.id} item={activeItem.id} data={data} actions={actions} navigate={navigate} />
        </Box>
        <SettingsDrawer open={drawerOpen} onClose={closeDrawer} activeGroup={activeGroup.id} activeItem={activeItem.id} navigate={navigate} groups={groups} />
      </>
      : <Stack direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 2, md: 4 }}>
      <Box sx={{ minWidth: { md: 210 }, flex: { md: '0 0 210px' } }} component="nav" aria-label="Settings groups">
        {groups.map((entry) => (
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
    </Stack>}
  </Box>;
}

/** Member settings use the same grouped, full-page and mobile-drawer shell
 * form as owner settings, but contain only the member's own settings. */
export function UserSettingsShell({ group, item, data, actions, navigate, form = "desktop", mode }) {
  const groups = userSettingsGroups;
  const activeGroup = groups.find((entry) => entry.id === group) ?? groups[0];
  const activeItem = activeGroup.items.find((entry) => entry.id === item) ?? activeGroup.items[0];
  const [drawerOpen, setDrawerOpen] = useState(false);
  const itemRoute = (_group, key) => `/settings/me/${key}`;
  const content = activeItem.id === "agent"
    ? <MemberAgentSettings actions={actions} />
    : <Settings data={data} actions={actions} navigate={navigate} mode={mode} />;
  return <Box sx={{ maxWidth: 1180, mx: "auto" }}>
    {form === "mobile"
      ? <>
        <SettingsHeaderRow onOpen={() => setDrawerOpen(true)} />
        <Box component="section" aria-label={`Settings — ${activeItem.label}`}>{content}</Box>
        <SettingsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
          activeGroup={activeGroup.id} activeItem={activeItem.id}
          navigate={navigate} groups={groups} itemRoute={itemRoute} />
      </>
      : <Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 2, md: 4 }}>
        <Box minWidth={{ md: 210 }} flex={{ md: "0 0 210px" }} component="nav" aria-label="Settings groups">
          {groups.map((entry) => <Box key={entry.id} sx={{ mb: 2 }}>
            <Typography variant="overline" color="text.secondary" sx={{ display: "block" }}>{entry.label}</Typography>
            <List dense disablePadding>{entry.items.map((row) => (
              <ListItemButton key={row.id} selected={row.id === activeItem.id}
                aria-current={row.id === activeItem.id ? "true" : undefined}
                onClick={() => navigate(itemRoute(entry.id, row.id))} sx={{ borderRadius: 1, minHeight: 44 }}>
                <ListItemText primary={row.label} />
              </ListItemButton>
            ))}</List>
          </Box>)}
        </Box>
        <Box flex={1} minWidth={0} component="section" aria-label={`Settings — ${activeItem.label}`}>{content}</Box>
      </Stack>}
  </Box>;
}

export default SettingsShell;
