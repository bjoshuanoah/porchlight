import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@mui/material/styles";
import { AppBar, Alert, BottomNavigation, BottomNavigationAction, Box, Button, Container, CssBaseline, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Paper, Snackbar, Stack, Toolbar, Typography } from "@mui/material";
import HomeOutlined from "@mui/icons-material/HomeOutlined";
import PhotoLibraryOutlined from "@mui/icons-material/PhotoLibraryOutlined";
import GroupsOutlined from "@mui/icons-material/GroupsOutlined";
import AddOutlined from "@mui/icons-material/AddOutlined";
import LockOutlined from "@mui/icons-material/LockOutlined";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import { themeFor, tokenStyles, lightTokens, darkTokens } from "./theme.js";
import { identityOf } from "./feed-filter.js";
import { readStoredMode, writeStoredMode, resolveMode } from "./mode.js";
// PORCH-055: the signed-out marker and boot routing for the device front state.
import { bootRoute, readSignedOut, markSignedOut, clearSignedOut, routePathOf } from "./front-state.js";
import { fullName } from "./setup-state.js";
// PORCH-344: the deep-path re-home grant parse and the stranded-device
// recovery entry (never the join surface).
import { parseRehomeGrant } from "./frontdoor.js";
import { ReHomeScreen } from "./device-recovery.jsx";
import { request, loadFeeds, setUnauthorizedHandler, connectionForPostOrigin, markUnreachable } from "./api.js";
import { cachedTimeline, hiddenPosts, hidePost, connectionsStorageKey, readConnections, readLocal, saveConnections, saveTimeline, unhidePost, writeLocal, rehomeConnectionState } from "./store.js";
import { createCustody } from "./session-sync.js";
import { reCredentialPlanes, mergeSessionAdoptions } from "./session-credentials.js";
// PORCH-349: the member send's credential seam (mint-before-send when stale,
// one custody recovery and one retry on a refused ack — never the gate).
import { sendWithCredentialSeam } from "./send-recovery.js";
import { fetchHubState, rekeyConnectionFromHubState } from "./hub-state.js";
import { createDeviceRegistration, openDeviceSession, getDeviceKey, getDeviceJwk, signDeviceMessage, signDevicePayload, listAllDeviceBindings, rehomeVaultRow } from "./device.js";
import { sha256Hex } from "./device-crypto.js";
import { resolveStoredNames } from "./name-heal.js";
import { publishPost, publishReply, publishReaction, unpublishReaction, publishCommentReaction, unpublishCommentReaction, publishVote, unpublishVote, uploadOriginals, exportOriginals, bulkPostOriginals, mentionCandidates as fetchMentionCandidates, loadEmojiUsage as fetchEmojiUsage, resolvePreview, setGroupAvatar, setGroupColor, removeGroupPost, editPost as sendPostEdit, deletePost as sendPostDelete, editComment as sendCommentEdit, deleteComment as sendCommentDelete } from "./member-actions.js";
import { destinationCandidates } from "./jobs-editor-model.js";
import {
  snapshotPostRow, applyPostEditedRow, revertPostEditedRow,
  applyCommentEditedRow, applyCommentDeletedRows,
} from "./lifecycle.js";
import { firstUrlIn } from "./link-preview.js";
import { requestStagedShare, clearStagedShare, classifyStagedShare } from "./share-target.js";
import { endCardPlan, shareDeviceClass, shareFileCapable, shareFileSet, downloadBlob } from "./share-matrix.js";
import { mediaFileName } from "./media-rung.js";
import { waitUntilHubHealthy } from "./update.js";
import { applyEvent, readEventCursor, saveEventCursor, catchUpSince } from "./live.js";
import { openEventStream } from "./realtime.js";
import { publishMatterProgress } from "./matter-progress.js";
// PORCH-165: the member agent's conversation transport — one app-scope
// socket; views subscribe through the actions seam, never open sockets.
import { openConversationStream } from "./agent-chat.js";
// PORCH-202: the jobs drawer's live transport + the workspace panel's live
// transport — one app-scope socket each, the SAME seam discipline (views
// subscribe through the actions seam, never open sockets).
import { openJobsStream } from "./agent-jobs-stream.js";
import { openWorkspaceStream } from "./agent-workspace-stream.js";
// PORCH-264: the migration wizard's stage envelopes ride the roster stream
// (one app-scope socket; the wizard subscribes through the actions seam).
import { openRosterStream } from "./agent-roster-stream.js";
// PORCH-102: the bounded freshness-note auto-recovery driver — the
// beyond-window catch-up re-serves fresh over REST by itself, event-driven
// on reconnect, bounded retries with exponential backoff, never a cadence.
import { runStaleRecovery, STALE_RECOVERY_MAX_ATTEMPTS } from "./stale-recovery.js";
import { runBootSequence } from "./boot-sequence.js";
import { applyFeedCompensation, captureFeedAnchor, createScrollMemory } from "./scroll.js";
import { registerMediaTransport, syncMediaTransport, workerRegistration } from "./media-transport.js";
import { signalMediaRecovery } from "./media-recovery.js";
import { Timeline, Groups, PostDetail, Albums, Uploads, Search } from "./social.jsx";
import { Compose, ComposeSheet } from "./compose-sheet.jsx";
import { MOBILE_CLASS_MAX } from "./compose-sheet.js";
import { Join, Settings, Pair, DeviceLink, WhoIsHere, Setup, UserSwitcher, hasLocalPin, AUDIT_PAGE } from "./identity.jsx";
// PORCH-159: the settings side-nav shell and the Security surface — the
// ruled IA's two new shells; the settings shell re-hosts the owner console,
// the family organizer, and the home-management/security components.
import { SettingsShell, UserSettingsShell } from "./settings-shell.jsx";
import { SecurityShell } from "./security-shell.jsx";
import { MemberAgentEntry } from "./agent.jsx";
// PORCH-159 fix-up: the ruled settings shell is owner-class — the route
// branch reads the viewer's ladder role from the member directory.
import { viewerRole } from "./member-directory.js";
import { visiblePrimaryEntries } from "./surface-visibility.js";
import { createHomeActions } from "./home-actions.js";
// PORCH-159: the everyday Home surface keeps the route half in this ladder;
// the settings/Security shells mount their own HomeDashboard instances.
import { HomeDashboard } from "./home.jsx";
// PORCH-140/141/142/150 + PORCH-308: Overwatch and the merged People & Things
// registry (People + Watchlists under one surface) render inside the Security
// and settings shells (one screen per concern, two entry points); the wire
// half rides these actions spreads.
import { createOverwatchActions } from "./overwatch-actions.js";
import { createPeopleActions } from "./people-actions.js";
import { createWatchlistActions } from "./watchlists-actions.js";
import { createAgentActions } from "./agent-actions.js";
import { Lockup } from "./brand.jsx";
// PORCH-095: the boot surface (first paint, before route resolution) and
// the app-ready bus — readiness ends the boot, never a timer.
import { LanternBoot } from "./lantern.jsx";
import { markAppReady } from "./appready.js";
// PORCH-051: the Add to Home Screen machinery — the decision logic module
// and its two surfaces (the Android custom CTA, the iOS guided card).
import { advanceUsagePresence, consumeInstallPrompt, INSTALL_USAGE_GATE_MS, installSurfaceVisible, installSuppressed, isStandaloneLaunch, surfaceInstallKind, webkitClass } from "./install.js";
import { InstallCta } from "./install.jsx";
// PORCH-060: the notification settings card rides the Profile settings
// shell; the push subscription flow (explicit Enable tap → VAPID-scoped
// subscribe → hub-side registration) rides the pure module's injected flow.
import { enablePush, deepLinkedSession } from "./notifications.js";
import { agentDeepLinkOf } from "./agent-deeplink.js";
// PORCH-109: the installed-context turn-on-notifications banner rides the
// shell's content surface; its tap is the same walked enable flow.
import { NotificationsBanner } from "./notifications.jsx";
// PORCH-125 (Brian, Oct 22, 2026 — refresh on new versions): the update
// banner and the refresh flow — the cold open is the ONE automatic apply
// point, the banner tap is the in-session apply point, and no timer or
// automatic path ever applies an update or reloads under an active member.
import { UPDATE_BANNER_COPY, applyPendingUpdate, coldOpenRefresh, startUpdateWatch } from "./refresh.js";

// PORCH-042: both modes' custom properties land in one static <style> block
// before the first render — component CSS resolves from the token layer with
// no screen-level mode branch, and a mode switch needs no CSS rewrite.
document.head.appendChild(Object.assign(document.createElement("style"), { textContent: tokenStyles() }));

const origin = window.location.origin;
const stored = window.localStorage;
// Cross-tab token custody (PORCH-028): renewals publish through localStorage
// and 401s adopt the published set instead of racing a superseded token.
const custody = createCustody({ storage: stored, origin });
setUnauthorizedHandler(({ connection, error }) => custody.recover({ connection, error }));
// Token sets younger than half the renewal window live well inside the
// 10-minute access TTL, so no tab needs to supersede a sibling's fresh
// publication.
const renewFreshMs = 6 * 60 * 1000;
const initialConnections = readConnections(stored, origin);
// PORCH-074: the installed-app fact the boot route reads. The display-mode
// listener keeps the live state fresh for the install and notification
// surfaces; the boot route only ever needs the launch-time fact, resolved
// the same capability-first way (no user-agent sniffing).
const standaloneBoot = isStandaloneLaunch({
  navigatorStandalone: window.navigator.standalone,
  standaloneQuery: window.matchMedia("(display-mode: standalone)").matches,
});
const localIdentities = [...new Set(initialConnections.map((item) => item.identity?.id).filter(Boolean))];
// PORCH-159: the ruled top navigation (Brian's Nov 28, 2026 work-review
// nav of record): Timeline first, Groups, Compose (+), Home, Security, and
// the member agent by name. Settings and the admin surfaces leave the top
// level — Settings rides the avatar dropdown (User settings, Settings,
// Owner settings, Sign out), and the last entry IS the member agent:
// PORCH-166 retired the not-yet-available interstitial — the entry is the
// member's own named-agent conversation, and before creation the same
// surface carries the naming flow that lands right back in conversation.
const primary = ["/timeline", "/groups", "/compose", "/home", "/security", "/agent"];
const labels = ["Timeline", "Groups", "Compose", "Home", "Security", "Agent"];
// PORCH-165: the last item IS the member agent — its label is the member's
// own agent name once loaded (the member-chosen name of record), falling
// back to the plain "Agent" entry until the entity exists.
const AGENT_NAV_ITEM = labels.length - 1;
const icons = [<PhotoLibraryOutlined />, <GroupsOutlined />, <AddOutlined />, <HomeOutlined />, <LockOutlined />, <SmartToyOutlined />];
// The one day-use compose action rides index 2 (Compose) on both navs.
const COMPOSE_INDEX = 2;

/** A photo post's media ids — the same id-extraction the share surfaces use. */
function mediaRefIds(post) {
  const refs = Array.isArray(post?.mediaRefs) ? post.mediaRefs : [];
  return refs
    .map((ref) => (typeof ref === "string" ? ref : ref?.mediaId ?? ref?._id ?? ref?.id))
    .filter(Boolean);
}

function routeOf() {
  const next = bootRoute({
    pathname: window.location.pathname,
    search: window.location.search,
    connections: initialConnections,
    signedOut: readSignedOut(stored, origin),
    pinned: initialConnections.some(hasLocalPin),
    standalone: standaloneBoot,
  });
  // PORCH-076: the Settings rename sweep — a /profile deep link lands on the
  // renamed destination. PORCH-159: the destination of record is the member's
  // own settings (User settings); the ruled shell is /settings/<group>/<item>.
  return next === "/profile" ? "/settings/me" : next;
}
// PORCH-125: the in-session update banner. Renders on detection, never on
// failure (the error-display discipline is not this surface — an
// informational affordance, no error-state chrome). Slim, fixed at the top
// of the page, no content displacement, one instance app-wide (one render
// condition, one component), holds while the pending update exists with no
// timeout and never interrupts; click and touch are the same affordance.
function UpdateBanner({ onRefresh }) {
  return <Box
    role="status"
    sx={{
      position: "fixed", top: 0, left: 0, right: 0, zIndex: 1300,
      display: "flex", justifyContent: "center", pt: "env(safe-area-inset-top)",
      bgcolor: "var(--porch-appbar-bg)", backdropFilter: "blur(12px)",
      borderBottom: "1px solid", borderColor: "divider",
    }}
  >
    <Button
      onClick={onRefresh}
      disableRipple
      sx={{
        textTransform: "none", display: "block", px: 2, py: 0.5, minHeight: 0, minWidth: 0,
        fontFamily: "inherit", fontWeight: 600, color: "primary.main", textAlign: "center",
      }}
    >{UPDATE_BANNER_COPY}</Button>
  </Box>;
}

function App() {
  const [route, setRoute] = useState(routeOf);
  // PORCH-207: the agent-message class's deep link — the conversation
  // holding the message. The cold open carries it in the surface's own
  // query ("?session=…"; the boot route resolves the pathname, the query
  // rides); a focused client receives the porchlight-open-agent-session
  // message and seeds the same state. The surface resolves it member-scoped
  // against the open identity's conversations of record and clears it once
  // consumed — a foreign or stale id falls through to the entry law.
  const [agentSessionOpen, setAgentSessionOpen] = useState(() => deepLinkedSession(window.location.search));
  // PORCH-235: the deep link's topic pointer — the second shape of the
  // same entry law. Scoped to its session; a topic that resolves rides
  // the scoped entries read (the session's current state anchored at the
  // topic of record), a contradicting or foreign one falls through with
  // the session (never a blank pane, never an error state).
  const [agentTopicOpen, setAgentTopicOpen] = useState(() => agentDeepLinkOf(window.location.search).topic);
  // PORCH-042: mode is a device-level display setting held in this origin's
  // browser-local storage (never a server write); System follows the device's
  // prefers-color-scheme live, so the resolved mode re-renders in place —
  // the switch is one paint frame, never a reload.
  const [modePref, setModePref] = useState(() => readStoredMode(stored));
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const displayMode = resolveMode(modePref, systemDark);
  const muiTheme = themeFor(displayMode);
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event) => setSystemDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    // Sync the pre-paint state (html[data-theme], the pre-paint background,
    // theme-color meta) with the running app after every resolved change.
    const page = displayMode === "dark" ? darkTokens.page : lightTokens.page;
    document.documentElement.dataset.theme = displayMode;
    document.documentElement.style.backgroundColor = page;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", page);
  }, [displayMode]);
  const [connections, setConnections] = useState(initialConnections);
  const [posts, setPosts] = useState(() => localIdentities.length === 1 && !initialConnections.some(hasLocalPin) ? cachedTimeline(stored, `${origin}:${localIdentities[0]}`) : []);
  // The river's live mirror (PORCH-081): socket arrivals merge against this
  // ref so an event never re-renders a view it does not touch — a no-op
  // arrival (media.attached, a deduped replay) touches no state at all.
  const postsRef = useRef(posts);
  const [hidden, setHidden] = useState(() => localIdentities.length === 1 ? hiddenPosts(stored, `${origin}:${localIdentities[0]}`) : new Set());
  const [offline, setOffline] = useState(false);
  // PORCH-119 ac-11: the boot surface's failure state. The ref backs the
  // settle decision (set synchronously inside the chain's earned-failure
  // callback, read by settleBoot after it); the state drives the failure
  // render on LanternBoot. Both clear when the boot chain re-runs.
  const [bootFailed, setBootFailed] = useState(false);
  const bootFailedRef = useRef(false);
  // PORCH-117 (Brian, Oct 21 2026 — error display discipline): errors are
  // earned states, and loading is not failure. The boot holds the lantern
  // surface while the connect / session-open / first-fetch sequence works:
  // during the hold, connection trouble renders loading only, and every
  // offline setter gates on the hold. The chain below owns the settle: the
  // boot ends when the sequence ends (success or exhaustion), never at
  // mount, so a failure that resolves mid-load never renders an error at
  // any frame and an earned error lands only after the app surface mounts.
  const bootHoldRef = useRef(true);
  const settleBoot = useCallback(() => {
    if (!bootHoldRef.current) return;
    // PORCH-119 ac-11 (Brian, Oct 21, 2026 — the dusk boot, boot
    // continuity): when the chain exhausted into an earned unreachable
    // failure, the boot surface HOLDS that state — failure copy plus a
    // retry action, never a flash-then-vanish banner — so readiness is
    // withheld until retry resolves the chain. The app surface still
    // mounts beneath the layer (the covered-mount invariant of PORCH-117
    // stands); a dead credential (401-only outcome) never reaches here —
    // it settles and names its own state per PORCH-050.
    if (bootFailedRef.current) return;
    bootHoldRef.current = false;
    markAppReady();
  }, []);
  // A failed serve inside a bounded chain (boot settle, stale recovery) is
  // deferred: the chain's exhaustion — not the first failed round-trip —
  // is what earns the offline render. A success mid-chain discards it.
  const deferredFeedsFailure = useRef(null);
  const takeDeferredFeedsFailure = useCallback(() => {
    const deferred = deferredFeedsFailure.current;
    deferredFeedsFailure.current = null;
    return deferred;
  }, []);
  // PORCH-081 ac-4: a catch-up replay older than the hub's retained window
  // reads `stale` server-side; the REST catch-up note is a rendered state,
  // never a silent skip — and never a returning poll cycle.
  const [behind, setBehind] = useState(false);
  // PORCH-050 ac-4: a genuinely dead credential (401 after recovery tried) is
  // NOT an unreachable hub — it names its own state and recovery route
  // instead of masquerading as an outage while the polls keep failing.
  const [membershipEnded, setMembershipEnded] = useState(false);
  const membershipEndedRef = useRef(false);
  // The live transport's per-origin connected fact (PORCH-116): media
  // recovery fires only on an outage-to-connected transition.
  const liveConnectedRef = useRef(new Map());
  // PORCH-165: the conversation stream's reader registry — the ONE
  // app-scope socket's events fan to subscribed surfaces; no view opens
  // sockets. `state` holds the last stream fact for late subscribers.
  const conversationRegistryRef = useRef({ listeners: new Set(), state: null });
  // PORCH-202: the jobs drawer's and the workspace panel's reader
  // registries — the SAME app-scope seam shape (one socket per family,
  // no view opens sockets, late subscribers get the last fact).
  const jobsRegistryRef = useRef({ listeners: new Set(), state: null });
  const workspaceRegistryRef = useRef({ listeners: new Set(), state: null });
  // PORCH-264: the migration wizard's stage envelopes ride ONE app-scope
  // roster stream (the same no-view-opens-a-socket law).
  const rosterRegistryRef = useRef({ listeners: new Set(), state: null });
  const jobsStreamRef = useRef(null);
  const workspaceStreamRef = useRef(null);
  const rosterStreamRef = useRef(null);
  // The nav label's name of record: the member agent's own name once read
  // (the pane reports creations live), the plain "Agent" fallback before.
  const [agentNavName, setAgentNavName] = useState(null);
  // PORCH-306 (follow-up): the nav's own Lux fact — the open identity's
  // composed /agent/me/lux state of record. undefined = not read yet or no
  // lux-bearing hub (read failure): the entry keeps rendering, never a
  // guessed close.
  const [agentNavLux, setAgentNavLux] = useState(undefined);
  // PORCH-182: chat mode — the member agent surface itself reports when the
  // member is in conversation; the main navigation drops while it holds
  // (the main-nav-drop ruling) and the chat's own controls are the nav.
  const [agentChatActive, setAgentChatActive] = useState(false);
  const identityEndedRef = useRef(false);
  const [notice, setNotice] = useState("");
  const [composeOpen, setComposeOpen] = useState(false);
  // PORCH-144: the compose surface resolver — the mobile bottom sheet below
  // 900px (the composer of record there), the existing desktop modal at
  // ≥900px. The variant freezes while the composer is open: crossing the
  // breakpoint mid-draft never remounts the surface under the member's
  // draft, and it re-resolves on the next open. The breakpoint machinery
  // rides the shell (the same matchMedia layer the mode switcher uses);
  // the sheet component itself never branches on a viewport or mode query.
  const [composeVariant, setComposeVariant] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(`(max-width: ${MOBILE_CLASS_MAX}px)`).matches ? "mobile" : "desktop" : "desktop");
  const composeOpenRef = useRef(composeOpen);
  useEffect(() => {
    composeOpenRef.current = composeOpen;
  }, [composeOpen]);
  useEffect(() => {
    const query = window.matchMedia(`(max-width: ${MOBILE_CLASS_MAX}px)`);
    const sync = () => {
      if (!composeOpenRef.current) setComposeVariant(query.matches ? "mobile" : "desktop");
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  // PORCH-163: the settings breakpoint form — the drawer form below 900px
  // (the app shell's mobile line, the same MOBILE_CLASS_MAX query the compose
  // surface reads), the shipped persistent shell at 900px and above. The
  // form re-resolves live (the drawer holds no draft, so the compose
  // freeze rule has nothing here to protect) and rides down into the shell;
  // the settings shell itself never reads a viewport.
  const [settingsForm, setSettingsForm] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(`(max-width: ${MOBILE_CLASS_MAX}px)`).matches ? "mobile" : "desktop" : "desktop");
  useEffect(() => {
    const query = window.matchMedia(`(max-width: ${MOBILE_CLASS_MAX}px)`);
    const sync = () => setSettingsForm(query.matches ? "mobile" : "desktop");
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  // PORCH-096 (Brian, Oct 16 2026, compose pre-population ruling): the
  // compose card pre-populates its location control from context — the
  // surface the member composes from pre-sets the target. A group page's
  // surface carries that group (the AppBar/mobile compose and the group's
  // own "+ New post" entry alike); everywhere else opens on the general
  // timeline. The target is always visible and pre-set, never implicit.
  const [composeTarget, setComposeTarget] = useState('');
  // /groups/<id> is the one route where the open surface names a group.
  const composeTargetOfRoute = (path) => {
    const match = /^\/groups\/([^/?#]+)/.exec(path ?? '');
    return match ? decodeURIComponent(match[1]) : '';
  };
  const openCompose = () => { setComposeTarget(composeTargetOfRoute(route)); setComposeOpen(true); };
  // PORCH-051: the Add to Home Screen machinery. The captured
  // beforeinstallprompt is stored, never discarded; the dismissal window and
  // the standalone launch check ride this origin's browser-local storage
  // and display-mode capability — never a server write.
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installDismissedAt, setInstallDismissedAt] = useState(() => readLocal(stored, origin, "install-dismissed-at", 0));
  // PORCH-109: the banner's own dismissal key — the same established
  // suppression window class, keyed separately from the install surfaces
  // (a banner "Not now" never hides the install CTA or the iOS handoff).
  const [bannerDismissedAt, setBannerDismissedAt] = useState(() => readLocal(stored, origin, "notifications-banner-dismissed-at", 0));
  const [standaloneLaunch, setStandaloneLaunch] = useState(() => isStandaloneLaunch({
    navigatorStandalone: window.navigator.standalone,
    standaloneQuery: window.matchMedia("(display-mode: standalone)").matches,
  }));
  // PORCH-110: install surfaces wait for real use (Brian, Oct 19, 2026).
  // The Android CTA and the iOS guidance card hold until the member has
  // used the app for at least two minutes in this browsing session —
  // in-app presence ticks client-side per origin (visible-tab time only;
  // a hidden tab advances nothing) and never touches the server.
  const [installUsageMs, setInstallUsageMs] = useState(0);
  useEffect(() => {
    // Presence tick: a visible interval seconds the elapsed total toward
    // the gate; the accumulator caps at the gate, so once open the state
    // stops changing and React bails out of the tick entirely. A
    // backgrounded tab throttles the interval and advances nothing — real
    // in-app presence, never wall-clock while hidden.
    let lastTick = Date.now();
    const id = setInterval(() => {
      const now = Date.now();
      setInstallUsageMs((ms) => {
        if (ms >= INSTALL_USAGE_GATE_MS) return ms;
        const visible = document.visibilityState !== "hidden";
        return advanceUsagePresence(ms, visible ? now - lastTick : 0);
      });
      lastTick = now;
    }, 1000);
    return () => clearInterval(id);
  }, []);
  const [identity, setIdentity] = useState(() => localIdentities.length === 1 && !initialConnections.some(hasLocalPin) ? initialConnections[0].identity || null : null);
  const [groups, setGroups] = useState([]);
  // Lifecycle event merges (PORCH-094) read the viewer's delivery facts —
  // the open identity and the served group roster — through refs so an
  // arrival merge never depends on (or re-fires) the stream effect when a
  // group read or an identity touch re-renders.
  const identityRef = useRef(identity);
  const groupsRef = useRef(groups);
  identityRef.current = identity;
  groupsRef.current = groups;
  const [owner, setOwner] = useState({ members: [], invites: [], devices: [], allDevices: null, deviceLinks: null, settings: {}, audit: [], disk: null, update: null, mediaRoot: null, surfaceVisibility: { home: false, security: false }, availability: {} });
  const [network, setNetwork] = useState(null);
  const [networkLoaded, setNetworkLoaded] = useState(false);
  // PORCH-070: the open identity's own account read (avatar rungs, legacy
  // profile photo). Held in React state so a commit or clear repaints the
  // face everywhere without a re-login; surfaces read it beside the other
  // own-account fields.
  const [identityAccount, setIdentityAccount] = useState(null);
  const [newDevices, setNewDevices] = useState([]);
  const active = identity ? connections.find((item) => item.identity?.id === identity.id) : null;
  const activeIdentityId = active?.identity?.id ?? null;
  const identityConnections = identity ? connections.filter((item) => item.identity?.id === identity.id && item.token) : [];
  const renewRef = useRef(null);
  const signedOut = useRef(false);
  useEffect(() => {
    custody.setRenew((args) => renewRef.current?.(args));
    // Recovered tokens must land in React state immediately: the next read
    // or socket handshake (tokens ride the realtime auth callback, read at
    // every handshake) presents the published one instead of 401ing into
    // recovery again (the wake-after-throttle case, no storage event).
    custody.setOnAdopt((live) => {
      if (!signedOut.current) setConnections(live);
    });
    return () => {
      custody.setRenew(null);
      custody.setOnAdopt(null);
    };
  }, []);
  useEffect(() => {
    const onStorage = (event) => {
      custody.notify(event);
      if (event.key !== connectionsStorageKey(origin)) return;
      // A sibling tab's renewal published here: adopt its token set in one
      // cycle, before any of our requests can present the superseded one.
      if (!signedOut.current) setConnections(readConnections(stored, origin));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const observeDevices = useCallback((rows, current) => {
    if (!current?.identity?.id) return;
    const field = `seen-devices:${current.identity.id}`;
    const previous = readLocal(stored, origin, field, null);
    const ids = rows.map((row) => row._id).filter(Boolean);
    if (previous) {
      const additions = rows.filter((row) => row.status === "active" && row.deviceId !== current.deviceId && !previous.includes(row._id));
      if (additions.length) setNewDevices((pending) => [...pending, ...additions.filter((row) => !pending.some((item) => item._id === row._id))]);
    }
    writeLocal(stored, origin, field, [...new Set([...(previous || []), ...ids])]);
  }, []);

  // Feed context preservation (PORCH-046 ac-3): leaving a route notes the
  // reading offset; returning to it — through navigation, Back, or the
  // conversation dismiss-and-return path — recalls the exact position.
  const scrollMemoryRef = useRef(createScrollMemory());
  const restoreScroll = useCallback((targetRoute) => {
    const saved = scrollMemoryRef.current.recall(targetRoute);
    if (saved !== null) {
      // Two frames: the first commit mounts the new surface; the second
      // scrolls once the feed's layout-reserved height exists again.
      requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, saved)));
    } else window.scrollTo(0, 0);
  }, []);
  const navigate = useCallback((path) => {
    const next = path.startsWith("/") ? path : `/${path}`;
    if (next === "/compose") {
      // PORCH-096: the compose entry captures the surface it was opened
      // from — a group page pre-sets that group, anywhere else the general
      // timeline. window.location.pathname is the surface at open time
      // (the dialog itself never navigates).
      setComposeTarget(composeTargetOfRoute(window.location.pathname));
      setComposeOpen(true);
      return;
    }
    if (window.location.pathname !== next) scrollMemoryRef.current.note(window.location.pathname, window.scrollY);
    // PORCH-234: the address carries the full tracked href (the query is
    // the surface's own deep-link vocabulary — the reading position —
    // written here and by the surface's replaceState tracker), but the
    // route state stays pathname-shaped, exactly what bootRoute produced
    // at boot and popstate re-derives: the dispatch's path matching never
    // sees the query and never falls through to the timeline page.
    const routeHref = routePathOf(next);
    window.history.pushState({}, "", next);
    setRoute(routeHref);
    restoreScroll(routeHref);
  }, [restoreScroll]);
  // PORCH-095: readiness ends the boot. PORCH-117 amends WHEN the app
  // announces it: boots that run a connect/session-open/first-fetch
  // sequence settle when that sequence ends (settleBoot inside the boot
  // chain), so the loading surface covers all connection trouble; boots
  // with no sequence settle here, exactly as before. The announcement is
  // still readiness-driven, never a timer, never an artificial hold.
  useEffect(() => { if (!activeIdentityId || signedOut.current) settleBoot(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => {
    const pop = () => {
      const next = routeOf();
      setRoute(next);
      restoreScroll(window.location.pathname);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [restoreScroll]);
  useEffect(() => {
    request({ url: origin }, "social/network").then((result) => setNetwork(result.network || null)).catch(() => {}).finally(() => setNetworkLoaded(true));
  }, []);
  // Silent renewal (PORCH-028): reads live storage, never a stale state
  // snapshot, and serializes through the per-origin renewal slot inside
  // custody.renew so two tabs can never race supersessions past each other.
  const renew = useCallback(async ({ did = null, force = false } = {}) => {
    const live = readConnections(stored, origin);
    const target = live.find((item) => item.identity?.id === (did || identity?.id));
    if (!target?.deviceId || !target.identity?.id) return false;
    // Cross-tab freshness gate: another tab's renewal younger than half the
    // gate window keeps every presented token inside the 10-minute TTL, so
    // skip the supersession and let that tab's publication ride adoption.
    // The gate guards only the tab-initiated renewal's TTL speculation
    // (interval, visibility wake). Recovery carries at-rest 401 evidence the
    // speculation cannot hold: its adopt pass already found no sibling
    // publication, so a presented-and-rejected stored token re-credentials
    // immediately — waiting out the gate was PORCH-061's dead social plane
    // (a superseded identity token unrecoverable for six minutes).
    if (!force && Date.now() - (target.renewedAt || 0) < renewFreshMs) return false;
    const next = { ...target };
    // PORCH-050: refresh first, restore on failure — a dead membership
    // credential re-credentials with the freshly minted identity token
    // instead of leaving `token` expired (and every recovery pass unstamping
    // renewedAt while the feed, devices poll, and renditions 401 in a loop).
    let membershipFailed = false;
    try {
      const { connection: reCredentialed, membershipFailed: failed } = await reCredentialPlanes(next, request, { openDeviceSession });
      Object.assign(next, reCredentialed);
      membershipFailed = failed;
      // Mid-renewal supersession guard (the custody slot is a lease, not a
      // lock): a sibling renewal overlapping ours supersedes this mint before
      // its first presentation. Present the mint once BEFORE committing it —
      // a dead token must never reach storage, because a dead stored token is
      // the at-rest 401 evidence every recover() trusts, and trusting it is
      // what re-arms the mint → supersede → 401 → force-renew oscillator.
      try {
        await request({ url: origin, token: next.identityToken }, "identity/accounts/me");
      } catch (mintFailure) {
        if (mintFailure?.status !== 401) throw mintFailure;
        const sibling = readConnections(stored, origin).find((item) =>
          item.identity?.id === target.identity.id && item.identityToken && item.identityToken !== next.identityToken);
        if (sibling?.identityToken) {
          // The sibling's publication is the newest custody state: adopt it.
          Object.assign(next, sibling);
        } else {
          // Nobody newer published — re-mint once through the same flow; a
          // second dead mint returns false and the surfaces name the state.
          const retry = await reCredentialPlanes(next, request, { openDeviceSession });
          await request({ url: origin, token: retry.connection.identityToken }, "identity/accounts/me");
          Object.assign(next, retry.connection);
          membershipFailed = retry.membershipFailed;
        }
      }
    } catch {
      // PORCH-117: while the boot hold is up, connection trouble renders
      // the loading surface only — the first-fetch chain owns the earned
      // offline render. After the boot, a renewal failure no longer earns
      // the state on a single failed attempt (Brian, Oct 22, 2026 — the
      // flash-at-load class: the app-open event burst rides visibility and
      // online into this catch, one failed renew earned the banner
      // instantly, and the next connected handshake cleared it a second
      // later). The failure re-proves the hub on the standing bounded
      // re-serve chain; only that chain's exhaustion renders the state.
      if (!bootHoldRef.current) startConnectivityRecovery();
      return false;
    }
    // PORCH-307: a device that successfully contacts the hub reads its
    // stored-state update — the /.well-known/porchlight-hub-state record —
    // and re-keys the stored hub address to the current one when the instance
    // identity matches. Sessions survive (server-side; nothing to invalidate);
    // the restart case reads the same record and writes nothing. A failed
    // read never fails the renewal.
    const hubStateDoc = await fetchHubState(next.url);
    if (hubStateDoc) {
      const rekey = rekeyConnectionFromHubState(next, hubStateDoc);
      if (rekey.rekeyed || rekey.adopted) Object.assign(next, rekey.row);
    }
    next.renewedAt = membershipFailed ? undefined : Date.now();
    const revised = live.map((item) => item.identity?.id === target.identity.id ? next : item);
    saveConnections(stored, origin, revised);
    setConnections(revised);
    if (!membershipFailed) { setMembershipEnded(false); membershipEndedRef.current = false; identityEndedRef.current = false; }
    return true;
  }, [identity]);
  useEffect(() => { renewRef.current = renew; }, [renew]);
  useEffect(() => {
    if (!active?.identity?.id) return undefined;
    const timer = setInterval(() => void custody.renew(), 8 * 60 * 1000);
    const visible = () => { if (document.visibilityState === "visible") void custody.renew(); };
    document.addEventListener("visibilitychange", visible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [active]);

  // Reads never ride a stale connections closure: renewal saves new tokens to
  // browser storage BEFORE state settles, so reads take the storage copy —
  // always exactly what the vault last issued.
  // Live arrival application (PORCH-046 ac-1): every feed apply — initial
  // load, member-write reconcile, or arrival refresh — captures the reading
  // anchor before the replace and compensates scrollTop exactly once after
  // the merge paints, so arriving content never repositions the reader.
  const applyFeeds = useCallback((result) => {
    const before = captureFeedAnchor();
    // PORCH-050: a 401 that survives custody recovery is a genuinely dead
    // credential — its own honest state, never an "unreachable" claim. A
    // non-401 failure (fetch throw: hub unreachable, TLS, DNS) stays offline.
    const deadSession = result.failures.some((failure) => failure.status === 401);
    const unreachable = result.failures.some((failure) => failure.status !== 401);
    setOffline(unreachable);
    setMembershipEnded(deadSession);
    membershipEndedRef.current = deadSession;
    if (!result.failures.length) {
      // The one river replace (PORCH-081): full reads and hydrates ride
      // replacePosts so the live mirror (postsRef) never diverges from
      // state; socket arrivals merge against the mirror between reads.
      postsRef.current = result.posts;
      setPosts(result.posts);
      setBehind(false);
      saveTimeline(stored, `${origin}:${identity?.id}`, result.posts);
    }
    // PORCH-117: the unreachable outcome is the offline state's own earned
    // render — the offline Alert carries the verbatim copy of record and
    // clears on state. No parallel notice exists: a Snackbar flash after
    // the boot is exactly the defect this ruling bans.
    if (before) {
      requestAnimationFrame(() => {
        applyFeedCompensation(before, captureFeedAnchor());
      });
    }
  }, [identity]);
  const reload = useCallback(async ({ deferFailure = false } = {}) => {
    // PORCH-102: reload resolves true exactly when the feeds read served
    // fresh — the same condition applyFeeds uses to clear the freshness
    // note — so the auto-recovery driver knows when recovery is done.
    // A signed-out identity or a missing connection is a failed attempt.
    // PORCH-117: with deferFailure a failed serve is recorded, never
    // rendered — the bounded chain owning this attempt (boot settle, stale
    // recovery) applies the last failure only after its attempts are spent
    // (runBootSequence), so no error element exists while a fetch is
    // pending or retrying. Without it the standing degrade law applies the
    // failure immediately: one attempt, spent, is an earned state.
    if (!identity?.id) return false;
    const live = readConnections(stored, origin);
    const liveActive = live.find((item) => item.identity?.id === identity.id) || null;
    if (!liveActive) return false;
    const identityConnections = live.filter((item) => item.identity?.id === identity.id && item.token);
    const result = identityConnections.length ? await loadFeeds(identityConnections) : { posts: [], failures: [] };
    const feedsServed = !result.failures.length;
    if (deferFailure && !feedsServed) deferredFeedsFailure.current = result;
    else applyFeeds(result);
    const [groupResult, memberResult, inviteResult, limitResult, diskResult, auditResult, deviceResult, allDevicesResult, linksResult, updateResult, mediaRootResult, reauthResult, visibilityResult] = await Promise.allSettled([
      // Member-plane groups (PORCH-030): the Groups page reads the group
      // containers the member's own token can read — creation is open to
      // every member, so an owner-gated console read would leave every
      // plain member an empty Groups page.
      request(liveActive, "social/groups"), request(liveActive, "social/console/members"),
      request(liveActive, "social/console/invites"), request(liveActive, "social/console/limits"),
      request(liveActive, "social/console/disk"), request(liveActive, "social/console/audit"),
      request({ ...liveActive, token: liveActive.identityToken }, "identity/devices"),
      request(liveActive, "social/console/devices"),
      request(liveActive, "social/console/device-links"),
      // Owner-initiated release check (PORCH-040): the registry is consulted
      // server-side ONLY because the owner opened the console's update card.
      request(liveActive, "social/console/update"),
      // Media-root setting (PORCH-054): the read behind the Storage tab's
      // media-root card (PORCH-057); the hub endpoint is unchanged, a
      // non-owner's 403 degrades to the availability flag like every other
      // console read.
      request(liveActive, "social/console/media-root"),
      // Address change (PORCH-066): the panel reads the same status surface
      // the CLI's reauth command reads (serving origin, last re-point);
      // owner-session guard server-side, availability flag on the client.
      request(liveActive, "reauth/status"),
      request(liveActive, "social/console/surface-visibility"),
    ]);
    const value = (result, fallback) => result.status === "fulfilled" ? result.value : fallback;
    setGroups(value(groupResult, {}).groups || []);
    setOwner({
      members: value(memberResult, {}).members || [], invites: value(inviteResult, {}).invites || [],
      settings: value(limitResult, {}), disk: value(diskResult, null),
      audit: value(auditResult, {}).events || [], devices: value(deviceResult, {}).registrations || [],
      allDevices: value(allDevicesResult, {}).devices || null,
      deviceLinks: value(linksResult, {}).deviceLinks || null,
      update: value(updateResult, null)?.release || null,
      mediaRoot: value(mediaRootResult, null),
      surfaceVisibility: value(visibilityResult, {}).surfaceVisibility ?? { home: false, security: false },
      reauth: value(reauthResult, null),
      availability: {
        groups: groupResult.status === "fulfilled", members: memberResult.status === "fulfilled",
        invites: inviteResult.status === "fulfilled", settings: limitResult.status === "fulfilled",
        disk: diskResult.status === "fulfilled", audit: auditResult.status === "fulfilled",
        devices: deviceResult.status === "fulfilled",
        allDevices: allDevicesResult.status === "fulfilled", deviceLinks: linksResult.status === "fulfilled",
        update: updateResult.status === "fulfilled", mediaRoot: mediaRootResult.status === "fulfilled",
        reauth: reauthResult.status === "fulfilled",
        surfaceVisibility: visibilityResult.status === "fulfilled",
      },
    });
    if (deviceResult.status === "fulfilled") observeDevices(deviceResult.value.registrations || [], liveActive);
    return feedsServed;
  }, [identity, observeDevices, applyFeeds]);
  useEffect(() => {
    // First load waits for the silent renewal: an expired access token must
    // re-credential BEFORE reads, or the page would render failure states.
    // PORCH-050 ac-3: this effect keys on the active identity's ID, not the
    // connections object — a token renewal adopts fresh credentials in state
    // without re-running a full feed reload, so a renewal cannot cadence the
    // timeline into a loading loop.
    // PORCH-117: this effect owns the boot hold for boots that open with a
    // session — the lantern holds while renew + the bounded first-fetch
    // chain work, and the earned offline render (if the chain exhausts)
    // lands on the settle, never mid-flight. Boots with no sequence (front
    // door, WhoIsHere, signed-out) settle immediately, as before.
    if (signedOut.current || !activeIdentityId) { settleBoot(); return; }
    runBootChain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdentityId, renew]);
  // PORCH-119 ac-11: the boot chain itself, re-runnable — the declared
  // effect runs it on identity change, the boot surface's retry action
  // re-runs it after an earned failure (same connect / first-fetch
  // sequence, no page reload). A re-run releases any held failure first:
  // the new chain owns the outcome, and the surface returns to the dusk
  // loading scene until readiness or another earned failure.
  const runBootChain = useCallback(() => {
    bootFailedRef.current = false;
    setBootFailed(false);
    void (async () => {
      await runBootSequence({
        connect: () => custody.renew(),
        attempt: () => reloadRef.current?.({ deferFailure: true }),
        lastFailure: takeDeferredFeedsFailure,
        // PORCH-117 stays: applyFeeds remains the one apply path. ac-11
        // adds the failure hold for the unreachable class only — a
        // 401-only outcome (dead credential) settles and names its own
        // state on the app surface per PORCH-050, never masquerades as an
        // unreachable hub.
        onEarnedFailure: (result) => {
          applyFeeds(result);
          if (result.failures.some((failure) => failure.status !== 401)) {
            bootFailedRef.current = true;
            setBootFailed(true);
          }
        },
        onSettle: settleBoot,
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chain deps ride the boot effect's keys (identity change re-runs)
  }, [activeIdentityId, renew]);
  const retryBoot = useCallback(() => runBootChain(), [runBootChain]);
  // reload is read through the renewRef pattern's ref for both the boot
  // chain and the PORCH-102 driver: the attempt never waits out a stale
  // closure. The assignment flushes with the same commit as the boot
  // chain's effect, and the first attempt only resumes after the connect
  // step resolves — it can never see an unset ref.
  const reloadRef = useRef(null);
  useEffect(() => { reloadRef.current = reload; }, [reload]);
  // PORCH-102: the standing bounded re-serve chain. Brian's Oct 21, 2026
  // error-display ruling names the original trigger (the reconnect replay
  // resolving beyond the server's retained window, the stale event in
  // catchUpOrigin) and PORCH-117's follow-up generalizes the trigger class
  // to every post-boot connectivity-loss event: a failed re-credential
  // (the app-open event burst), a failed catch-up resolve, a browser
  // online re-serve that fails. Each event rides THIS chain —
  // event-driven, exactly the trigger class PORCH-081 ac-1 mandates; a
  // bounded backoff chain while recovery is active is not a cadence,
  // nothing here re-arms after exhausting, and no interval exists on this
  // path. reload is read through a ref (the renewRef pattern) so recovery
  // never waits out a stale closure, and a second concurrent event never
  // stacks a second driver run.
  const staleRecoveryBusy = useRef(false);
  const startConnectivityRecovery = useCallback(() => {
    if (staleRecoveryBusy.current) return;
    staleRecoveryBusy.current = true;
    void (async () => {
      try {
        // One attempt = the exact refetch the Check again CTA runs today
        // (actions.refreshFeeds); success means fresh state landed, which
        // clears the note in applyFeeds. A thrown attempt is a failed
        // attempt in the driver. Past the bound the note and its Check
        // again CTA persist as the manual path — no unbounded loop.
        // PORCH-117: the bound is what earns the offline render — each
        // failed attempt defers into the chain's slot (no error element
        // exists while a recovery attempt is pending or retrying), and
        // exhaustion applies the last failure once.
        const outcome = await runStaleRecovery({ attempt: () => reloadRef.current?.({ deferFailure: true }) });
        if (!outcome.recovered) {
          const deferred = takeDeferredFeedsFailure();
          if (deferred) applyFeeds(deferred);
        }
      } finally {
        staleRecoveryBusy.current = false;
      }
    })();
  }, []);
  // The browser's own connectivity event re-proves the network through the
  // same bounded chain: the immediate re-serve (attempt one) runs at once,
  // and a failed re-serve no longer earns the offline render on a single
  // attempt — the chain's exhaustion owns the earned state (PORCH-117).
  useEffect(() => {
    const online = () => void startConnectivityRecovery();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [startConnectivityRecovery]);
  // Live consumption (PORCH-081 ac-1): the socket feed replaces the deleted
  // fixed-interval degrade cadence. One app-scope subscription per live
  // origin connection of the open identity — websocket-only transport with
  // backoff reconnection, the current credential read at every handshake.
  // Arrivals merge in place through the cached river (postsRef); the
  // reading anchor compensates once post-paint (PORCH-046). Every
  // successful (re)connect resolves the stored per-origin cursor's delta
  // against the catch-up endpoint (ac-4) — no polling cycle exists on this
  // path, and a no-op arrival re-renders nothing (ac-2).
  const mergeArrival = useCallback((envelope, connection) => {
    if (envelope?.type === "surface.visibility.updated") {
      void request(connection, "social/console/surface-visibility").then((result) => {
        setOwner((current) => ({ ...current, surfaceVisibility: result.surfaceVisibility }));
      }).catch(() => {});
      return;
    }
    // PORCH-185: the hub's commissioning progress rides the same live
    // channel; the add-device dialog subscribes to the carrier, the rest of
    // the timeline ignores these envelopes (they are never feed content).
    if (envelope?.type === "matter.commission.progress") {
      publishMatterProgress(envelope.content);
      return;
    }
    if (membershipEndedRef.current) return;
    let eventUrl = null;
    try { eventUrl = new URL(connection.url).origin; } catch { return; }
    const context = { origin: eventUrl, network: connection.name || eventUrl, log: console, viewerDid: identityRef.current?.id ?? null, viewerGroups: groupsRef.current };
    const before = captureFeedAnchor();
    const merged = applyEvent(postsRef.current, envelope, context);
    if (merged === postsRef.current) return;
    postsRef.current = merged;
    setPosts(merged);
    if (identity?.id) saveTimeline(stored, `${origin}:${identity.id}`, merged);
    if (before) requestAnimationFrame(() => applyFeedCompensation(before, captureFeedAnchor()));
  }, [identity]);
  // Reconnect delta resolve (PORCH-081 ac-4): GET /api/social/events?since=
  // with the stored per-origin cursor; the replayed envelopes apply through
  // the same idempotent in-place merge, the returned cursor is stored, and
  // a beyond-the-window replay renders the REST catch-up note (behind).
  // PORCH-102: that beyond-window resolve is also the event that closes the
  // note — the auto-recovery re-serves fresh over REST without the tap.
  const catchUpOrigin = useCallback(async (eventUrl, identityId) => {
    const live = readConnections(stored, origin);
    const connection = live.find((item) => item.identity?.id === identityId
      && new URL(item.url).origin === eventUrl && item.token);
    if (!connection) return;
    const before = captureFeedAnchor();
    let changed = false;
    try {
      const result = await catchUpSince(request, connection, readEventCursor(stored, origin));
      for (const envelope of result.events) {
        const merged = applyEvent(postsRef.current, envelope, {
          origin: eventUrl, network: connection.name || eventUrl, log: console,
          viewerDid: identityRef.current?.id ?? null, viewerGroups: groupsRef.current,
        });
        if (merged !== postsRef.current) {
          postsRef.current = merged;
          changed = true;
        }
      }
      if (changed) {
        setPosts(postsRef.current);
        saveTimeline(stored, `${origin}:${identityId}`, postsRef.current);
      }
      saveEventCursor(stored, origin, result.cursor);
      setBehind(result.stale);
      // PORCH-102: beyond the retained window the member never has to tap —
      // the recovery re-serves fresh over REST automatically (bounded, see
      // startConnectivityRecovery); fresh state landing clears the note in
      // applyFeeds. Past the recovery bound the note and its Check again CTA
      // persist as the manual path.
      if (result.stale) startConnectivityRecovery();
      setOffline(false);
    } catch {
      // Named outage class: the delta could not be resolved; the alert
      // surfaces stay visible until a successful (re)connect resolves it.
      // PORCH-117: during the boot hold the loading surface owns the
      // state — the first-fetch chain earns the offline render. After the
      // boot one failed resolve no longer earns the banner (Brian,
      // Oct 22, 2026 — the flash-at-load class: a first connected
      // handshake fired the resolve, one failure earned the banner, and
      // the next connected handshake's success cleared it a moment
      // later); the failure rides the standing bounded re-serve chain and
      // only exhausted attempts render the state.
      if (!bootHoldRef.current) startConnectivityRecovery();
    }
    if (before) requestAnimationFrame(() => applyFeedCompensation(before, captureFeedAnchor()));
  }, [startConnectivityRecovery]);
  const liveSig = identityConnections
    .map((connection) => `${new URL(connection.url).origin}#${connection.networkId ?? ""}`)
    .join("|");
  useEffect(() => {
    if (!identity?.id || membershipEnded || signedOut.current) return undefined;
    const handles = identityConnections.map((connection) => {
      const eventUrl = new URL(connection.url).origin;
      return openEventStream({
        url: eventUrl,
        identityId: identity.id,
        // The credential is read at every (re)handshake, never a closure:
        // a renewed token presents itself, a dead one is refused upstream.
        getAuth: () => {
          const live = readConnections(stored, origin);
          const match = live.find((item) => item.identity?.id === identity.id
            && new URL(item.url).origin === eventUrl && item.token);
          return match ? { networkId: match.networkId ?? null, token: match.token } : null;
        },
        onEvent: (envelope) => mergeArrival(envelope, connection),
        onState: ({ connected, established, attempts = 0 }) => {
          // The connection fact renders visibly (ac-4): a realtime outage
          // shows the outage state and serves the cached river; a dead
          // credential keeps its own honest state instead of masquerading
          // as an outage (PORCH-050). Recovering: the catch-up resolve.
          const was = liveConnectedRef.current.get(eventUrl);
          liveConnectedRef.current.set(eventUrl, connected);
          // PORCH-116 restart-window recovery: the transport's reconnect
          // fact (an outage that came back) re-arms the failed-retryable
          // media slots — a first connect is not a recovery.
          if (connected && was === false) signalMediaRecovery();
          if (!connected) {
            // PORCH-117: during the boot hold the loading surface is the
            // connection state — the first-fetch chain owns the earned
            // offline render, so a transport flap mid-boot never banners.
            // PORCH-117 (Brian Oct 22, "is it socket errors?"): the
            // establishment itself is loading, never an error — only an
            // established-then-lost outage earns the state.
            // PORCH-117 (Brian Oct 22, "still getting it on load"): the
            // loss event alone still earns nothing — the transport's
            // re-establishment backoff is working the state just like any
            // fetch retry. The banner renders only when those attempts
            // are spent (the standing bound of record, the PORCH-102
            // exhaustion law); a success at any attempt clears the count
            // and the state, so a flap that resolves inside the bound
            // rendered no error element at any frame.
            if (established && attempts >= STALE_RECOVERY_MAX_ATTEMPTS
              && !membershipEndedRef.current && !bootHoldRef.current) setOffline(true);
            return;
          }
          setOffline(false);
          // Every successful (re)connect re-resolves the stored cursor's
          // delta (the first connect replays the bounded window once).
          void catchUpOrigin(eventUrl, identity.id);
        },
      });
    });
    return () => handles.forEach((handle) => handle.close());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the subscriptions ride the identity's live connections, not the snapshot objects
  }, [identity?.id, liveSig, membershipEnded, mergeArrival, catchUpOrigin]);
  // PORCH-165: the member agent's conversation stream — ONE socket at app
  // scope, riding the SAME open identity's hub and the SAME re-arm law as
  // the event plane above (websocket-only, RECONNECT_CONFIG, the current
  // credential at every (re)handshake; transients re-arm silently and no
  // error copy renders while the attempts gate is unspent).
  const conversationOrigin = active?.url ? new URL(active.url).origin : origin;
  // PORCH-181: the conversation stream's handle lives app-scope — the pane
  // sends through it (the socket plane carries the member turn 100%: the
  // send, the live envelopes, and the settle on one live channel), never
  // through a socket of its own and never through the retired REST send.
  const conversationStreamRef = useRef(null);
  useEffect(() => {
    const registry = conversationRegistryRef.current;
    if (!identity?.id || membershipEnded || signedOut.current) {
      registry.state = null;
      conversationStreamRef.current = null;
      return undefined;
    }
    const stream = openConversationStream({
      url: conversationOrigin,
      identityToken: active?.identityToken ?? null,
      // The credential is read at every (re)handshake and (re)subscription,
      // never a closure — a renewed token presents itself, a dead one is
      // refused server-side with its own code.
      getAuth: () => {
        const live = readConnections(stored, origin);
        const match = live.find((item) => item.identity?.id === identity.id
          && new URL(item.url).origin === conversationOrigin && item.identityToken);
        return match ? { token: match.identityToken } : null;
      },
      onEvent: (envelope) => {
        for (const listener of registry.listeners) listener.onEvent?.(envelope);
      },
      onState: (state) => {
        registry.state = state;
        for (const listener of registry.listeners) listener.onState?.(state);
      },
    });
    conversationStreamRef.current = stream;
    return () => {
      stream.close();
      if (conversationStreamRef.current === stream) conversationStreamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the stream rides the open identity's hub, not the snapshot objects
  }, [identity?.id, membershipEnded, conversationOrigin]);
  // PORCH-202: the jobs drawer's and the workspace panel's live transports
  // — ONE socket each at app scope, riding the SAME open identity's hub and
  // the SAME re-arm law as the conversation stream above (websocket-only,
  // RECONNECT_CONFIG, the current credential at every (re)handshake; the
  // token rides each family's subscribe message, never the handshake).
  // Envelopes fan to subscribed surfaces through the registries; no view
  // ever opens a socket. The jobs envelopes carry their owner did as
  // `ownerId` (the engine's fan-out key); the workspace envelopes carry
  // `did`.
  useEffect(() => {
    const jobsRegistry = jobsRegistryRef.current;
    const workspaceRegistry = workspaceRegistryRef.current;
    const rosterRegistry = rosterRegistryRef.current;
    if (!identity?.id || membershipEnded || signedOut.current) {
      jobsRegistry.state = null;
      jobsStreamRef.current = null;
      workspaceRegistry.state = null;
      workspaceStreamRef.current = null;
      rosterRegistry.state = null;
      rosterStreamRef.current = null;
      return undefined;
    }
    const streamOrigin = active?.url ? new URL(active.url).origin : origin;
    const readAuth = () => {
      const live = readConnections(stored, origin);
      const match = live.find((item) => item.identity?.id === identity.id
        && new URL(item.url).origin === streamOrigin && item.identityToken);
      return match ? { token: match.identityToken } : null;
    };
    const jobs = openJobsStream({
      url: streamOrigin,
      identityToken: active?.identityToken ?? null,
      getAuth: readAuth,
      onEvent: (envelope) => {
        for (const listener of jobsRegistry.listeners) listener.onEvent?.(envelope);
      },
      onState: (state) => {
        jobsRegistry.state = state;
        for (const listener of jobsRegistry.listeners) listener.onState?.(state);
      },
    });
    const workspace = openWorkspaceStream({
      url: streamOrigin,
      identityToken: active?.identityToken ?? null,
      getAuth: readAuth,
      onEvent: (envelope) => {
        for (const listener of workspaceRegistry.listeners) listener.onEvent?.(envelope);
      },
      onState: (state) => {
        workspaceRegistry.state = state;
        for (const listener of workspaceRegistry.listeners) listener.onState?.(state);
      },
    });
    jobsStreamRef.current = jobs;
    workspaceStreamRef.current = workspace;
    // PORCH-264: the roster stream (the migration wizard's stage envelopes)
    // rides the SAME app-scope discipline as the jobs/workspace streams.
    const roster = openRosterStream({
      url: streamOrigin,
      identityToken: active?.identityToken ?? null,
      getAuth: readAuth,
      onEvent: (envelope) => {
        for (const listener of rosterRegistry.listeners) listener.onEvent?.(envelope);
      },
      onState: (state) => {
        rosterRegistry.state = state;
        for (const listener of rosterRegistry.listeners) listener.onState?.(state);
      },
    });
    rosterStreamRef.current = roster;
    return () => {
      jobs.close();
      if (jobsStreamRef.current === jobs) jobsStreamRef.current = null;
      workspace.close();
      if (workspaceStreamRef.current === workspace) workspaceStreamRef.current = null;
      roster.close();
      if (rosterStreamRef.current === roster) rosterStreamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the streams ride the open identity's hub, not the snapshot objects
  }, [identity?.id, membershipEnded]); // eslint-disable-line react-hooks/exhaustive-deps
  // Media transport (PORCH-044): the rendition worker registers once at
  // boot; member surfaces render rendition URLs directly (srcset/sizes,
  // video poster/src) once it is live, and fall back to the authorized-
  // fetch blob loader where a worker can't register (insecure origins).
  const [mediaTransport, setMediaTransport] = useState(false);
  useEffect(() => {
    // PORCH-051: Android/Chrome — prevent the default install banner and
    // store the deferred prompt so the custom CTA can fire it (once); the
    // surfaces retire when the app installs (appinstalled or the
    // display-mode standalone check — an installed surface is never
    // asked again). No second service worker is involved anywhere: the
    // single registration stays in media-transport.js.
    const onPrompt = (event) => { event.preventDefault(); setInstallPrompt(event); };
    const onInstalled = () => { setInstallPrompt(null); setStandaloneLaunch(true); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    const modeQuery = window.matchMedia("(display-mode: standalone)");
    const onMode = (event) => setStandaloneLaunch(event.matches || Boolean(window.navigator.standalone));
    modeQuery.addEventListener("change", onMode);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      modeQuery.removeEventListener("change", onMode);
    };
  }, []);
  useEffect(() => {
    void registerMediaTransport().then((ready) => setMediaTransport(ready));
  }, []);
  // PORCH-125: the applied-worker epoch — a claim from an applied update
  // makes a FRESH worker control this page; the token relay re-posts so
  // the rendition auth set is never lost on a silent worker activation.
  const [workerEpoch, setWorkerEpoch] = useState(0);
  // PORCH-125: the in-session update banner's pending-update fact. Set only
  // on the waiting-worker detection signal; cleared only by the tap's
  // apply. No timeout, no auto-dismiss, no timer-driven apply anywhere.
  const [updatePending, setUpdatePending] = useState(false);
  useEffect(() => {
    if (!navigator.serviceWorker) return undefined;
    let stale = false;
    void (async () => {
      // The single registration rides media-transport only; this waits for
      // its registration (or the browser-held one) and never re-registers.
      await registerMediaTransport().catch(() => false);
      const registration = workerRegistration() || await navigator.serviceWorker.getRegistration("/");
      if (!registration || stale) return;
      // The cold open (ac-3): the ONE automatic apply point — the boot path
      // applies a waiting worker before the first content paint, no banner
      // on this path; a newer hub marker over a stale shell reloads once,
      // bound to the boot hold, guarded to one automatic reload per session.
      const cold = await coldOpenRefresh({
        registration,
        ownBuild: typeof __PORCHLIGHT_BUILD__ === "undefined" ? null : __PORCHLIGHT_BUILD__,
        readHubScript: () => fetch("/sw.js").then((script) => script.text()),
        sessionStorageLike: window.sessionStorage,
        reload: () => window.location.reload(),
        stillBooting: () => bootHoldRef.current,
        onControlled: () => setWorkerEpoch((epoch) => epoch + 1),
      });
      if (!stale && cold.pending) setUpdatePending(true);
      // The in-session detector (ac-1): the waiting-worker signal, one
      // instance app-wide; apply stays member-owned (the banner tap).
      startUpdateWatch(registration, () => setUpdatePending(true));
    })();
    return () => { stale = true; };
  }, []);
  // PORCH-105 (share target, ac-1): a share-target launch leaves its staged
  // payload in the worker's own staging store. Compose opens pre-populated
  // the moment an identity is open — a launch with a session already open
  // stages straight into the dialog; a front-state launch waits behind the
  // WhoIsHere flow (join or face tap) and resumes after the member opens.
  // Identity gates everything: a share never bypasses the session model,
  // and the boundary stands — no /api request is ever served from or
  // written to a cache on this path.
  const [composeStaging, setComposeStaging] = useState(null);
  // PORCH-193: the share-card handoff — the agent's social draft opens
  // THE compose surface pre-populated (the same levers the share-target
  // launch rides: the group target + the staged text; the group lands
  // through the composer's own preset-location law, which falls back to
  // the general timeline when the target is outside the author's reach).
  // The member's finger does the posting; no publish path, no draft
  // store — the staged text lives only in this dialog state, the handoff
  // entry lives only in the conversation.
  const openDraftHandoffCompose = useCallback((handoff) => {
    if (!handoff || typeof handoff.text !== "string" || handoff.text.trim().length === 0) return;
    setComposeTarget(typeof handoff.groupId === "string" ? handoff.groupId : "");
    setComposeStaging({ type: "text", files: [], text: handoff.text });
    setComposeOpen(true);
  }, []);
  useEffect(() => {
    if (!mediaTransport || !identity) return undefined;
    let live = true;
    void requestStagedShare(workerRegistration()).then(async (payload) => {
      if (!live || !payload) return;
      const staged = classifyStagedShare(payload);
      if (Array.isArray(staged.files)) {
        // Staged bytes arrive as blobs from the worker; the composer uploads
        // Files (the same objects the photo chooser produces).
        staged.files = staged.files.map((row) => new File([row.blob], row.name, { type: row.type }));
      }
      setComposeTarget('');
      setComposeStaging(staged);
      setComposeOpen(true);
      await clearStagedShare(workerRegistration());
    }).catch(() => { /* app behaves as a plain launch: nothing broke */ });
    return () => { live = false; };
  }, [identity, mediaTransport]);
  // The token set rides every renewal: relay it to the rendition worker so
  // its authenticated cache never presents a superseded token (a stale
  // token just 401s into the next relay, the rendition set is untouched).
  const mediaTokenSignature = identityConnections.map((c) => `${new URL(c.url).origin}:${c.token}`).join("|");
  useEffect(() => {
    syncMediaTransport(Object.fromEntries(identityConnections.map((c) => [new URL(c.url).origin, c.token])));
    // workerEpoch (PORCH-125): the apply's claim swaps the controlling
    // worker; the relay re-posts so the fresh worker's rendition auth set
    // is never empty while this session keeps running.
  }, [mediaTokenSignature, workerEpoch]);
  // Devices load on demand (PORCH-081 ac-1): when the identity opens or its
  // credential re-credentials after a renewal or a membership write — never
  // a timed refetch of device state (the V1 event vocabulary is
  // content-only; no identity event stream exists for this surface).
  const checkDevices = useCallback(async () => {
    if (!active?.identityToken || !active?.identity?.id) return;
    // PORCH-050: a revoked registration or genuinely dead identity session
    // cannot be fixed by a re-read — recovery runs through the owner-routed
    // device link. A dead credential names its state instead of writing the
    // same 401 every tick; a successful renewal (fresh mint) or an identity
    // switch clears the flag and the next on-demand load resumes.
    if (identityEndedRef.current) return;
    try {
      const result = await request({ ...active, token: active.identityToken }, "identity/devices");
      observeDevices(result.registrations || [], active);
      setOwner((current) => ({ ...current, devices: result.registrations || [], availability: { ...current.availability, devices: true } }));
    } catch (error) {
      if (error?.status === 401) identityEndedRef.current = true;
      setOwner((current) => ({ ...current, availability: { ...current.availability, devices: false } }));
    }
  }, [active, observeDevices]);
  useEffect(() => {
    void checkDevices();
  }, [checkDevices]);
  // PORCH-070: the open identity's own account read feeds the Profile photo
  // block (hub rungs or the legacy profile photo). It rides the identity
  // plane's own credential and keys on the active identity — renewals and
  // switches re-read it; commits and clears repaint it directly above.
  useEffect(() => {
    if (!(active?.identityToken && active?.identity?.id)) { setIdentityAccount(null); return undefined; }
    let alive = true;
    void (async () => {
      try {
        const account = await actions.readAccount();
        if (alive) setIdentityAccount(account ?? null);
      } catch {
        if (alive) setIdentityAccount(null);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the read rides the active identity's credential, not the actions memo
  }, [activeIdentityId, active?.identityToken]);

  const bindDevice = async (route, grant) => {
    const hub = { url: origin };
    const registration = await createDeviceRegistration(origin, (device) =>
      request(hub, route, {
        method: "POST",
        body: JSON.stringify(route === "identity/pair" ? { code: grant, device } : { token: grant, device }),
      }));
    const session = await openDeviceSession(hub, registration, request);
    // PORCH-034 follow-up: the device label ("Browser") describes the
    // hardware only — the person's name arrives from the hub with the
    // restored membership, and the device-local identity never masquerades
    // as its device.
    const next = {
      url: origin, name: network?.name || "Your family",
      identity: { id: registration.did, name: "Family member" },
      identityToken: session.accessToken, identityRefreshToken: session.refreshToken,
      deviceId: registration.deviceId, token: null, refreshToken: null, networkId: null,
      renewedAt: Date.now(),
    };
    // Membership sessions ride LIVE rows only (never admission): a re-bound
    // device restores its network tokens silently so the timeline lands
    // with content intact.
    try {
      const restored = await request(hub, "social/session/restore", {
        method: "POST",
        body: JSON.stringify({ identityAccessToken: session.accessToken, deviceId: registration.deviceId }),
      });
      const first = restored?.sessions?.[0];
      if (first) {
        next.token = first.accessToken;
        next.refreshToken = first.refreshToken;
        next.networkId = first.networkId;
        if (first.name) next.identity.name = first.name;
      }
    } catch { /* no membership row yet: the plain notice below names it */ }
    const revised = connections.filter((item) => item.identity?.id !== registration.did).concat(next);
    saveConnections(stored, origin, revised);
    setConnections(revised);
    if (readSignedOut(stored, origin)) {
      // PORCH-055 ac-4: grant consumption wins over the chooser state but
      // never opens the identity turn — the refreshed registration joins
      // the face row and the device returns to the front state.
      navigate("/who-is-here");
      return registration;
    }
    setIdentity(next.identity);
    postsRef.current = cachedTimeline(stored, `${origin}:${registration.did}`);
    setPosts(postsRef.current);
    setHidden(hiddenPosts(stored, `${origin}:${registration.did}`));
    navigate("/timeline");
    if (!next.token) setNotice("This device is connected. Ask your family's owner to finish membership on this hub before moments appear.");
    return registration;
  };
  const finishJoin = async ({ url, code, did, deviceId, identityName }) => {
    const hub = { url };
    const session = await openDeviceSession(hub, { did, deviceId }, request);
    const jwk = await getDeviceJwk(url, did, deviceId);
    if (!jwk) throw new Error("This device cannot finish connecting. Ask for a fresh device link.");
    const privateKey = await getDeviceKey(url, did, deviceId);
    const signature = await signDeviceMessage(privateKey, `porchlight-join:${code}`);
    const admitted = await request(hub, "social/join/admit", {
      method: "POST",
      body: JSON.stringify({ code, identityAccessToken: session.accessToken, deviceId, devicePublicKeyJwk: jwk, signature }),
    });
    const next = {
      url, name: network?.name || "Your family",
      identity: { id: did, name: admitted.name || identityName || "Family member" },
      identityToken: session.accessToken, identityRefreshToken: session.refreshToken,
      deviceId, token: admitted.accessToken, refreshToken: admitted.refreshToken, networkId: admitted.networkId,
      renewedAt: Date.now(),
    };
    const revised = connections.filter((item) => item.identity?.id !== did).concat(next);
    saveConnections(stored, origin, revised);
    setConnections(revised);
    if (readSignedOut(stored, origin)) {
      // PORCH-055 ac-4: joining from the front state closes on the chooser —
      // the new face joins the row, no identity turn opens. Join's done
      // stage routes back through data.frontState.
      return admitted;
    }
    setIdentity(next.identity);
    postsRef.current = cachedTimeline(stored, `${origin}:${did}`);
    setPosts(postsRef.current);
    setHidden(hiddenPosts(stored, `${origin}:${did}`));
    return admitted;
  };
  const unsupported = () => { throw new Error("Your family server does not offer this action yet. No change was made."); };
  // PORCH-042/337: the dropdown's appearance segment writes the device-level
  // mode choice client-side only; removing the override stores nothing.
  const chooseMode = (next) => {
    writeStoredMode(stored, next);
    setModePref(readStoredMode(stored));
  };
  // Card- and detail-level writes resolve the post's own origin connection
  // through the shared resolver (PORCH-038 ac-4); card and detail ride one
  // routing rule, so a card write lands in the same conversation detail loads.
  // Reaction, reply, and vote writes are optimistic in the surfaces
  // (PORCH-046 ac-2; vote display PORCH-104): the card reflects immediately
  // and rolls back on failure. A vote still reconciles — the count and the
  // member's own self-state re-derive from the served read (the ruled two
  // values), and prominence order is the server's own computation.
  const connectionForPost = (post) => connectionForPostOrigin(post, identityConnections, active);
  const actions = useMemo(() => ({
    chooseMode,
    isHidden: (post) => hidden.has(`${post.origin || origin}:${post._id || post.id}`),
    hide: (post) => setHidden(hidePost(stored, `${origin}:${identity?.id}`, `${post.origin || origin}:${post._id || post.id}`)),
    hiddenItems: () => [...hidden],
    showPost: (key) => setHidden(unhidePost(stored, `${origin}:${identity?.id}`, key)),
    loadReactions: async (post) => {
      const result = await request(connectionForPost(post), `social/posts/${encodeURIComponent(post._id || post.id)}/reactions`);
      // The client renders only emoji values. Per-member reaction rows do
      // cross the wire (memberDid per row); memberDid is used exclusively to
      // mark the member's own reaction for the warm highlight — never
      // rendered as a who-reacted inspection surface (PORCH-036).
      return (result.reactions || []).filter((row) => row.emoji);
    },
    getMedia: async (mediaId, kind = "feed-thumb", postOrigin = active?.url, version = null) => {
      const connection = identityConnections.find((item) => new URL(item.url).origin === postOrigin);
      if (!connection?.token) throw new Error("Connect to that family server to see this moment.");
      // Rendition requests carry the content address (PORCH-044 ac-3): the
      // `v` sha256 pins the immutable pixels; the browser cache answers
      // repeats without touching the network.
      const path = kind === "original"
        ? `media/${encodeURIComponent(mediaId)}/original`
        : `media/${encodeURIComponent(mediaId)}/renditions/${encodeURIComponent(kind)}${version ? `?v=${encodeURIComponent(version)}` : ""}`;
      // PORCH-116: rendition attempts are bounded — a hung connection the
      // tunnel never closes resolves to the retryable class instead of
      // resting in pending forever. Originals (the explicit archive
      // action) never carry the attempt cap: big downloads ride slow
      // tunnels.
      const attemptSignal = kind !== "original" && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(30000) : undefined;
      const response = await fetch(new URL(`/api/social/${path}`, connection.url), { headers: { authorization: `Bearer ${connection.token}` }, signal: attemptSignal });
      if (!response.ok) {
        // The slot machine classifies by the response class (PORCH-116):
        // the status rides the failure — 404/410 terminal, the rest the
        // retryable-transient class.
        const failure = new Error(`This moment could not be loaded (${response.status}).`);
        failure.status = response.status;
        throw failure;
      }
      return response.blob();
    },
    // The front door: verification first (plain states), then either the
    // invited member's identity birth or a connect for an identity already
    // registered on this device. Membership rides social/join/admit with the
    // device signature — verification alone never grants anything.
    // Required names (PORCH-024): first and last ride every creation; the
    // display name is composed from them.
    joinNew: async ({ url, code, firstName, lastName }) => {
      const hub = { url };
      const registration = await createDeviceRegistration(url, (device) =>
        request(hub, "bootstrap/join-member", { method: "POST", body: JSON.stringify({ code, firstName, lastName, device }) }));
      const session = await openDeviceSession(hub, registration, request);
      return finishJoin({ url, code, did: registration.did, deviceId: registration.deviceId, identityName: fullName(firstName, lastName) });
    },
    joinDevice: async ({ url, code, did, deviceId, name }) => {
      return finishJoin({ url, code, did, deviceId, identityName: name });
    },
    verifyJoin: async ({ url, code }) => {
      const response = await request({ url }, `social/join/verify?code=${encodeURIComponent(code)}`);
      if (!("valid" in response)) {
        const error = new Error("This hub does not offer the Porchlight front door.");
        error.code = "E_NOT_PORCHLIGHT";
        throw error;
      }
      if (!response.valid) {
        const error = new Error(response.message || "This invitation cannot be used.");
        error.code = response.code;
        throw error;
      }
      return response;
    },
    switchIdentity: async (id) => {
      const next = connections.find((item) => item.identity?.id === id);
      if (!next) throw new Error("This person is not connected on this device.");
      const session = await openDeviceSession(next, { did: id, deviceId: next.deviceId }, request);
      // The turn is open again: the forever-logged-in silent reopen resumes.
      signedOut.current = false;
      clearSignedOut(stored, origin);
      identityEndedRef.current = false;
      // PORCH-034 follow-up: the hub resolves the member's family-facing
      // name at re-credential, healing any device-local stale naming.
      let hubName = null;
      let hubTokens = null;
      try {
        const restored = await request({ url: next.url, token: session.accessToken }, "social/session/restore", {
          method: "POST",
          body: JSON.stringify({ identityAccessToken: session.accessToken, deviceId: next.deviceId }),
        });
        hubName = restored?.sessions?.[0]?.name || null;
        hubTokens = restored?.sessions?.[0] ?? null;
      } catch { /* membership state unchanged on this device */ }
      const updated = connections.map((item) => item === next ? {
        ...item,
        identity: hubName ? { ...item.identity, name: hubName } : item.identity,
        identityToken: session.accessToken, identityRefreshToken: session.refreshToken, renewedAt: Date.now(),
        ...(hubTokens ? { token: hubTokens.accessToken, refreshToken: hubTokens.refreshToken, networkId: hubTokens.networkId } : {}),
      } : item);
      saveConnections(stored, origin, updated);
      setConnections(updated);
      setIdentity(updated.find((item) => item.identity?.id === id)?.identity ?? next.identity);
      postsRef.current = cachedTimeline(stored, `${origin}:${id}`);
      setPosts(postsRef.current);
      setHidden(hiddenPosts(stored, `${origin}:${id}`));
      navigate("/timeline");
    },
    // Explicit sign-out / Switch (PORCH-055): the turn closes here and the
    // next open renders the WhoIsHere front state, never a half-open app.
    signOut: () => {
      signedOut.current = true;
      markSignedOut(stored, origin);
      setIdentity(null);
      postsRef.current = [];
      setPosts([]);
      setHidden(new Set());
      navigate("/who-is-here");
    },
    createPairingCode: async () => {
      if (!active?.identityToken || !identity?.id) throw new Error("Open your connected identity on this device first.");
      return request({ ...active, token: active.identityToken }, "identity/pairing-code", { method: "POST", body: JSON.stringify({ did: identity.id }) });
    },
    removeDevice: async (registrationId) => {
      if (!active?.identityToken) throw new Error("Open your connected identity on this device first.");
      await request({ ...active, token: active.identityToken }, "identity/devices/revoke", { method: "POST", body: JSON.stringify({ registrationId }) });
      setOwner((current) => ({ ...current, devices: current.devices.filter((row) => (row._id || row.id) !== registrationId) }));
      await reload();
    },
    // PORCH-070 identity-plane avatar actions. All ride the open
    // connection's identity token — session-bound to the opened identity,
    // never the membership plane — and surface the hub's plain refusals
    // verbatim. The ingest carries raw image bytes with the declaration in
    // headers (device-signed); commit and clear are JSON device-signed
    // writes on the same route.
    readAccount: async (connection = active) => {
      const conn = connection || active;
      if (!conn?.identityToken) throw new Error("Open your connected identity on this device first.");
      return request({ ...conn, token: conn.identityToken }, "identity/accounts/me");
    },
    loadAvatarRendition: async ({ did, kind, version = null, pendingToken = null, connection = null } = {}) => {
      const conn = connection || active;
      const token = conn?.identityToken;
      if (!did || !kind || !token) throw new Error("Open your connected identity on this device first.");
      const target = new URL(`/api/identity/avatars/${encodeURIComponent(did)}/renditions/${encodeURIComponent(kind)}`, conn.url);
      target.searchParams.set("v", version ?? "");
      if (pendingToken) target.searchParams.set("pending", pendingToken);
      // Pending previews are fetched once, authorized and never cached —
      // committed rungs ride the content address, so the browser's own
      // cache answers repeats.
      let response;
      try {
        response = await fetch(target, { headers: { authorization: `Bearer ${token}` }, cache: pendingToken ? "no-store" : "default" });
      } catch (cause) {
        throw markUnreachable(cause);
      }
      if (!response.ok) {
        const refused = await response.json().catch(() => ({}));
        const error = new Error(refused.error || `The family server returned ${response.status}.`);
        error.code = refused.code;
        error.status = response.status;
        error.body = refused;
        throw error;
      }
      return response.blob();
    },
    uploadAvatar: async (file) => {
      if (!active?.identityToken || !active.identity?.id || !active.deviceId) throw new Error("Open your connected identity on this device first.");
      if (!file) throw new Error("Choose a photo to set.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.byteLength) {
        const empty = new Error("That file is empty. Choose an image.");
        empty.code = "E_AVATAR_UNDECODABLE";
        throw empty;
      }
      const contentType = file.type || "application/octet-stream";
      const payload = { scope: "identity-avatar", action: "ingest", size: bytes.byteLength, sha256: await sha256Hex(bytes), contentType };
      const signature = await signDevicePayload(new URL(active.url).origin, active.identity.id, active.deviceId, payload);
      let response;
      try {
        response = await fetch(new URL("/api/identity/accounts/me/avatar", active.url), {
          method: "POST",
          headers: {
            "content-type": contentType,
            authorization: `Bearer ${active.identityToken}`,
            "x-porchlight-avatar-payload": JSON.stringify(payload),
            "x-porchlight-signature": signature,
          },
          body: bytes,
        });
      } catch (cause) {
        throw markUnreachable(cause);
      }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(result.error || `The family server returned ${response.status}.`);
        error.code = result.code;
        error.status = response.status;
        error.body = result;
        throw error;
      }
      return result;
    },
    commitAvatar: async (token) => {
      if (!active?.identityToken || !active.identity?.id || !active.deviceId) throw new Error("Open your connected identity on this device first.");
      const payload = { scope: "identity-avatar", action: "commit", token };
      const signature = await signDevicePayload(new URL(active.url).origin, active.identity.id, active.deviceId, payload);
      const result = await request({ ...active, token: active.identityToken }, "identity/accounts/me/avatar", {
        method: "POST", body: JSON.stringify({ payload, signature }),
      });
      // The face updates in state on the spot: the Profile shows the new
      // photo without a re-login and every surface renders it on the next
      // feed read.
      if (result) setIdentityAccount((current) => ({ ...(current ?? {}), ...result }));
      return result;
    },
    clearAvatar: async () => {
      if (!active?.identityToken || !active.identity?.id || !active.deviceId) throw new Error("Open your connected identity on this device first.");
      const payload = { scope: "identity-avatar", action: "clear" };
      const signature = await signDevicePayload(new URL(active.url).origin, active.identity.id, active.deviceId, payload);
      const result = await request({ ...active, token: active.identityToken }, "identity/accounts/me/avatar", {
        method: "POST", body: JSON.stringify({ payload, signature }),
      });
      // The cleared face disappears from state immediately; the legacy
      // profile photo (if the hub kept serving it) takes over again.
      if (result) setIdentityAccount((current) => ({ ...(current ?? {}), ...(result ?? {}) }));
      return result ?? { avatar: null };
    },
    issueInvite: async () => { const result = await request(active, "social/console/invites", { method: "POST", body: JSON.stringify({ role: "member", maxUses: 1 }) }); await reload(); return result; },
    // PORCH-159: the audited identity reveal — the only surface that shows a
    // DID (Settings → Social Network → Members) asks the hub first; the hub
    // records the reveal in the network's audit trail, then answers. The
    // actor saw the DID only after the audit row existed.
    revealMemberDid: (member) => request(active, "social/console/members/reveal-did", { method: "POST", body: JSON.stringify({ memberId: member._id || member.id }) }),
    // PORCH-159: the shared identity name-search the standard add-user
    // picker rides on every membership surface — the hub resolves names to
    // identities; no surface collects or renders the DID.
    loadMemberNames: (q = "", opts = {}) => fetchMentionCandidates(active, typeof q === "string" ? q : "", opts).then((result) => ({ members: result?.candidates ?? [] })),
    // PORCH-242: the channel-destination enumeration the Automations
    // builder's picker rides — the member's own conversations plus the
    // groups they hold, the exact families the write path can deliver to
    // live (destinationCandidates is the ONE mapping of record client-side).
    loadDestinations: async () => {
      const [conversationsRead, groupsRead] = await Promise.all([
        request(active, "agent/me/conversations").catch(() => null),
        request(active, "social/groups").catch(() => null),
      ]);
      return destinationCandidates(conversationsRead, groupsRead);
    },
    // Paginated activity read (PORCH-058 ac-3): a newer/older page turn
    // fetches directly from the paginated endpoint — no console reload.
    loadAuditPage: (offset = 0) => request(active, `social/console/audit?limit=${AUDIT_PAGE}&offset=${offset}`),
    revokeInvite: async (id) => { const result = await request(active, "social/console/invites/revoke", { method: "POST", body: JSON.stringify({ inviteId: id }) }); await reload(); return result; },
    // Shared update path (PORCH-040): the apply POST returns once npm has
    // installed the release and the hub is restarting; after the restarted
    // release answers, the console refresh shows the new version at the
    // same address.
    applyUpdate: async () => {
      const result = await request(active, "social/console/update", { method: "POST", body: JSON.stringify({}) });
      if (result?.status === "applied") await waitUntilHubHealthy(active?.url || origin);
      await reload();
      return result;
    },
    updateSettings: async (settings) => { const result = await request(active, "social/console/limits", { method: "PUT", body: JSON.stringify(settings) }); await reload(); return result; },
    setSurfaceVisibility: async (surface, enabled) => {
      const result = await request(active, "social/console/surface-visibility", {
        method: "PUT", body: JSON.stringify({ surface, enabled }),
      });
      setOwner((current) => ({ ...current, surfaceVisibility: result.surfaceVisibility }));
      return result.surfaceVisibility;
    },
    // Media-root edit (PORCH-054's hub surface, rendered by PORCH-057's Storage
    // tab): a failing path is refused with the check's named reason and the
    // surface carries it verbatim; media never moves on its own.
    editMediaRoot: async (root) => { const result = await request(active, "social/console/media-root", { method: "PUT", body: JSON.stringify({ root }) }); await reload(); return result; },
    // Register the new domain (PORCH-066): the address action rides the
    // owner's live session (the same class as Send device link). The server
    // verifies, re-points, and mints the self-grant; the caller follows the
    // returned redirectUrl. No reload here: success leaves this origin, and
    // every refusal leaves zero mutation.
    changeAddress: (host) => request(active, "social/console/address", { method: "POST", body: JSON.stringify({ host }) }),
    revokeMember: async (member) => {
      const result = await request(active, "social/console/members/revoke", {
        method: "POST", body: JSON.stringify({ memberId: member._id || member.id }),
      });
      await reload();
      return result;
    },
    // Role ladder (PORCH-053): promote/demote member↔delegate, owner-only
    // at the hub; the server's plain-language refusals surface verbatim.
    setMemberRole: async (member, role) => {
      const result = await request(active, "social/console/members/role", {
        method: "PATCH", body: JSON.stringify({ memberId: member._id || member.id, role }),
      });
      await reload();
      return result;
    },
    // The destructive path (PORCH-053): permanent deletion behind the typed
    // member-name confirmation; the confirmation rides the DELETE body.
    purgeMember: async (member, confirmName) => {
      const result = await request(active, `social/console/members/${encodeURIComponent(member._id || member.id)}`, {
        method: "DELETE", body: JSON.stringify({ confirmName }),
      });
      await reload();
      return result;
    },
    // Owner-routed device continuity (PORCH-010): mint the one-time,
    // identity-scoped device link for a member, list grant states, revoke.
    sendDeviceLink: async (did) => {
      const result = await request(active, "social/console/device-links", {
        method: "POST", body: JSON.stringify({ did }),
      });
      await reload();
      return result;
    },
    listDeviceLinks: () => request(active, "social/console/device-links"),
    revokeDeviceGrant: async (grantId) => {
      const result = await request(active, "social/console/device-links/revoke", {
        method: "POST", body: JSON.stringify({ grantId }),
      });
      await reload();
      return result;
    },
    revokeAnyDevice: async (registrationId) => {
      const result = await request(active, "social/console/devices/revoke", {
        method: "POST", body: JSON.stringify({ registrationId }),
      });
      await reload();
      return result;
    },
    // PORCH-344 device recovery: the owner-class re-home mint — one
    // one-time, short-TTL link per existing registration, audited at the
    // hub. The returned linkUrl carries THIS hub's current address; the
    // stranded device learns its new home by opening it.
    mintRehomeLink: async (registrationId) => request(active, "social/console/re-home-links", {
      method: "POST", body: JSON.stringify({ registrationId }),
    }),
    // Every keyed binding this device's vault holds — each row names the
    // origin it was saved under, which is exactly the dead address in the
    // stranded shape.
    reHomeBindings: async () => (await listAllDeviceBindings()).filter((row) => row.origin !== origin),
    // The stranded device's consume round: prove possession of the
    // binding's own key over the hub's challenge, then re-key the
    // browser-local rows in place — the vault registration row and the
    // stored connection state both move with their contents untouched, the
    // same stored-address seam the hub-state record re-key uses. The moved
    // connection reopens exactly as a bound device does (the timeline with
    // its membership feed, or the chooser when signed out); a binding that
    // never held a connection row re-keys silently.
    rehomeDevice: async ({ origin: fromOrigin, did, deviceId, token }) => {
      const hub = { url: origin };
      const challenge = await request(hub, "identity/re-home/challenge", {
        method: "POST", body: JSON.stringify({ token, did, deviceId }),
      });
      const signature = await signDevicePayload(fromOrigin, did, deviceId, challenge.nonce);
      await request(hub, "identity/re-home/consume", {
        method: "POST", body: JSON.stringify({ token, did, deviceId, nonce: challenge.nonce, signature }),
      });
      await rehomeVaultRow(fromOrigin, origin, did, deviceId);
      const moved = rehomeConnectionState(stored, fromOrigin, origin, did);
      const revised = readConnections(stored, origin);
      setConnections(revised);
      const row = moved?.to?.find((item) => item.identity?.id === did) ?? null;
      if (row?.identityToken) {
        setIdentity(row.identity);
        postsRef.current = cachedTimeline(stored, `${origin}:${did}`);
        setPosts(postsRef.current);
        setHidden(hiddenPosts(stored, `${origin}:${did}`));
        navigate("/timeline");
      } else {
        navigate("/who-is-here");
      }
      return { rehomed: true, did, deviceId };
    },
    // Owner bootstrap drives the hub's public setup ledger; every step is
    // re-readable, so a closed browser resumes exactly where setup paused.
    setupState: () => request({ url: origin }, "bootstrap/state"),
    accountState: () => request({ url: origin }, "identity/account").catch(() => null),
    createOwnerAccount: async ({ firstName, lastName, avatar }) => {
      const hub = { url: origin };
      const registration = await createDeviceRegistration(origin, (device) =>
        request(hub, "identity/bootstrap/account", { method: "POST", body: JSON.stringify({ firstName, lastName, device }) }));
      const session = await openDeviceSession(hub, registration, request);
      const next = {
        url: origin, name: "Your family",
        identity: { id: registration.did, name: fullName(firstName, lastName) },
        identityToken: session.accessToken, identityRefreshToken: session.refreshToken,
        deviceId: registration.deviceId, token: null, refreshToken: null, networkId: null,
      };
      // Required names persist as first/last fields on the account row at
      // creation (PORCH-024); the display name is composed from them. The
      // photo is optional and misses nothing if the profile write fails.
      if (avatar) {
        try {
          await request({ url: origin, token: session.accessToken }, "identity/account/profile", {
            method: "POST", body: JSON.stringify({ did: registration.did, profile: { avatar } }),
          });
        } catch { /* the photo is optional; the account itself is complete */ }
      }
      const revised = connections.filter((item) => item.identity?.id !== registration.did).concat(next);
      saveConnections(stored, origin, revised);
      setConnections(revised);
      setIdentity(next.identity);
      return { registration, session };
    },
    startNetwork: async ({ name, ownerDid }) => {
      const hub = { url: origin };
      const result = await request(hub, "social/bootstrap/network", {
        method: "POST", body: JSON.stringify({ name, ownerDid }),
      });
      setNetwork(result.network || null);
      // Founder binding (PORCH-018): network creation binds the owner's
      // membership server-side (role: owner, no invite consumed); this
      // device re-credentials silently right after so the owner lands in
      // setup already holding network tokens — no manual binding step.
      const ownerConnection = connections.find((item) => item.identity?.id === ownerDid);
      if (ownerDid && ownerConnection?.deviceId) {
        try {
          const registration = { did: ownerDid, deviceId: ownerConnection.deviceId };
          const session = await openDeviceSession(hub, registration, request);
          // PORCH-061: every mint supersedes the stored identity token by
          // design (PORCH-028). Persist the fresh identity session BEFORE the
          // restore attempt: a refused restore (the founder row not yet
          // visible, E_NOT_A_MEMBER) must never leave the landed connection
          // presenting the token this re-credential just superseded.
          const withIdentity = mergeSessionAdoptions(connections, [{
            id: ownerDid,
            identityToken: session.accessToken,
            identityRefreshToken: session.refreshToken,
          }]);
          saveConnections(stored, origin, withIdentity);
          setConnections(withIdentity);
          let landed = withIdentity;
          try {
            const restored = await request(hub, "social/session/restore", {
              method: "POST", body: JSON.stringify({ identityAccessToken: session.accessToken, deviceId: registration.deviceId }),
            });
            const first = restored?.sessions?.[0];
            if (first) {
              landed = mergeSessionAdoptions(landed, [{
                id: ownerDid,
                token: first.accessToken, refreshToken: first.refreshToken, networkId: first.networkId,
              }]).map((item) => item.identity?.id === ownerDid
                ? { ...item, name: result.network?.name || item.name }
                : item);
              saveConnections(stored, origin, landed);
              setConnections(landed);
            }
          } catch { /* PORCH-061: the identity plane stays live; binding stays server-side and the next silent re-credential binds */ }
          // PORCH-061: a refused (or memberless) restore right after the
          // founder write was the dead landing itself — the freshly minted
          // identity session persisted above, but every member surface rode
          // a connection with token:null until the custody interval happened
          // to re-credential. One spaced forced re-credential retries the
          // binding through the shared renewal slot — gate bypassed (a
          // connection without a membership token has nothing for the gate
          // to protect), no sign-out cycle, no custody-window wait.
          if (!landed.find((item) => item.identity?.id === ownerDid)?.token) {
            try {
              await new Promise((resolve) => setTimeout(resolve, 1500));
              await custody.renew({ did: ownerDid, force: true });
            } catch { /* the surfaces name the refused binding */ }
          }
        } catch { /* binding stays server-side; the next silent re-credential binds */ }
      }
      return result;
    },
    exportData: async () => {
      const blob = await exportOriginals(active);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "porchlight-archive.zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return blob;
    },
    // Bulk original hand-off (PORCH-105 ac-3, the Oct 19 platform matrix) —
    // the shipped bulk-original archive route (PORCH-083) is the only zip
    // carrier: every zip path fetches it via bulkPostOriginals, untouched;
    // zero new zip machinery and zero new endpoints ever exist.
    //   - Android, ≤10 photos: the set shares through the native sheet as
    //     individual full-resolution files;
    //   - iOS (any Android beyond 10): the zip rides the shipped route and
    //     hands to the sheet — never saved to Files unless the member
    //     chooses it there;
    //   - desktop: the zip downloads exactly as ruled Oct 15.
    // A platform refusal (a sheet that cannot take the payload or the set's
    // sizes) falls back to the plain download behavior — never an error
    // path family.
    bulkOriginals: async (post) => {
      const connection = connectionForPost(post);
      if (!connection?.token) throw new Error("Connect to that family server to see this moment.");
      const plan = endCardPlan({
        deviceClass: shareDeviceClass(),
        photos: mediaRefIds(post).length,
        shareCapable: shareFileCapable(),
      });
      const zipName = `porchlight-originals-${post._id || post.id}.zip`;
      const fetchOriginal = async (mediaId) => {
        const target = new URL(`/api/social/media/${encodeURIComponent(mediaId)}/original`, connection.url);
        const response = await fetch(target, { headers: { authorization: `Bearer ${connection.token}` } });
        if (!response.ok) throw new Error(`This moment could not be shared (${response.status}).`);
        return response.blob();
      };
      if (plan.kind === "share-files") {
        const ids = mediaRefIds(post);
        const blobs = [];
        for (const mediaId of ids) blobs.push(await fetchOriginal(mediaId));
        const result = await shareFileSet(blobs, { names: ids.map((mediaId, index) => mediaFileName(mediaId, blobs[index])) });
        if (result.mode === "shared" || result.mode === "shared-dismissed") return result;
        // The set refused: the zip carrier answers instead.
      }
      const blob = await bulkPostOriginals(connection, post);
      if (plan.kind !== "zip-download") {
        const result = await shareFileSet([blob], { names: [zipName] });
        if (result.mode === "shared" || result.mode === "shared-dismissed") return result;
      }
      downloadBlob(blob, zipName);
      return blob;
    },
    pair: (code) => bindDevice("identity/pair", code),
    linkDevice: (grant) => bindDevice("identity/device-link/consume", grant),
    // No server-side origin confirmation event exists yet. Never dismiss by pretending.
    confirmDevice: unsupported,
    vote: async (post, value) => {
      // Every click resolves a well-defined server write (PORCH-114): a
      // vote direction is the signed cast/change write; any other click
      // (a held button) is the un-vote clear ride — the signed DELETE on
      // the vote path.
      const result = value === "up" || value === "down"
        ? await publishVote(connectionForPost(post), post, value)
        : await unpublishVote(connectionForPost(post), post);
      await reload();
      return result;
    },
    react: async (post, emoji) => publishReaction(connectionForPost(post), post, emoji),
    unreact: async (post, emoji) => unpublishReaction(connectionForPost(post), post, emoji),
    // Comment-subject reactions (PORCH-101): the same optimistic-discipline
    // write contract as the post reactions — no reload cycle; the bar's rows
    // settle from the write's confirm and every later read. The subject
    // rides the payload per PORCH-098.
    reactComment: async (post, comment, emoji) => publishCommentReaction(connectionForPost(post), post, comment, emoji),
    unreactComment: async (post, comment, emoji) => unpublishCommentReaction(connectionForPost(post), post, comment, emoji),
    // Frequently Used (PORCH-120): the picker's account-level usage read —
    // the member's own identity-scoped list at the post's origin hub,
    // fetched at every picker open (never a device-local guess).
    emojiUsage: async (post) => fetchEmojiUsage(connectionForPost(post)),
    // Publish flow (PORCH-114 ac-1): the create response's member view —
    // upCount with the author's self-vote counted, the author's myVote = up
    // — is served truth for the author's own card. The arriving
    // post.created envelope carries no per-viewer myVote (the privacy law:
    // broadcast envelopes never carry one), so the created row reconciles
    // with the response's member view in place; the envelope's later echo
    // dedupes against the row and the reload re-derives the wholesale
    // river. The composer adds nothing: one signed creation write, no
    // separate vote write.
    submitPost: async (payload) => {
      const result = await publishPost(active, payload);
      if (result?.post && identityOf(result.post)) {
        const createdId = identityOf(result.post);
        postsRef.current = postsRef.current?.some((row) => identityOf(row) === createdId)
          ? postsRef.current.map((row) => (identityOf(row) === createdId ? result.post : row))
          : [result.post, ...(postsRef.current ?? [])];
        setPosts(postsRef.current);
      }
      await reload();
      return result;
    },
    // Post + comment lifecycle (PORCH-094): the edit merges the changed
    // fields into the river optimistically (same instance, stable key — the
    // card re-renders its fields in place, no full-card remount) and reverts
    // the exact pre-action row when the signed write fails. The delete
    // tombstones at the card itself (the confirming member's card leaves in
    // the same frame; the pre-action card restores on a failed write); the
    // river reconciles through the post-confirm reload and the other
    // members' cards through the post.deleted event.
    editPost: async (post, fields) => {
      const postId = post._id || post.id;
      const snapshot = snapshotPostRow(postsRef.current, postId, null);
      const optimistic = applyPostEditedRow(postsRef.current, {
        postId, fields, viewerDid: identity?.id ?? null, groups,
      });
      postsRef.current = optimistic;
      setPosts(optimistic);
      try {
        const result = await sendPostEdit(connectionForPost(post), post, fields);
        await reload();
        return result;
      } catch (failure) {
        if (snapshot) {
          const next = revertPostEditedRow(postsRef.current, { postId, snapshot });
          postsRef.current = next;
          setPosts(next);
        }
        throw failure;
      }
    },
    deletePost: async (post) => {
      const result = await sendPostDelete(connectionForPost(post), post);
      await reload();
      return result;
    },
    // Comment edits and deletes ride the same optimistic discipline at row
    // scale: the row (and the deleted row's rendered subtree) swaps or
    // leaves the card slice in place, and a failed write restores the exact
    // pre-action rows.
    editComment: async (post, commentId, body) => {
      const postId = post._id || post.id;
      const snapshot = snapshotPostRow(postsRef.current, postId, null);
      const optimistic = applyCommentEditedRow(postsRef.current, {
        postId, comment: { _id: commentId, body },
      });
      postsRef.current = optimistic;
      setPosts(optimistic);
      try {
        const result = await sendCommentEdit(connectionForPost(post), post, commentId, body);
        await reload();
        return result;
      } catch (failure) {
        if (snapshot) {
          const next = revertPostEditedRow(postsRef.current, { postId, snapshot });
          postsRef.current = next;
          setPosts(next);
        }
        throw failure;
      }
    },
    deleteComment: async (post, commentId) => {
      const postId = post._id || post.id;
      const snapshot = snapshotPostRow(postsRef.current, postId, null);
      const optimistic = applyCommentDeletedRows(postsRef.current, {
        postId, rootId: commentId, cascadeIds: [],
      });
      postsRef.current = optimistic;
      setPosts(optimistic);
      try {
        const result = await sendCommentDelete(connectionForPost(post), post, commentId);
        await reload();
        return result;
      } catch (failure) {
        if (snapshot) {
          const next = revertPostEditedRow(postsRef.current, { postId, snapshot });
          postsRef.current = next;
          setPosts(next);
        }
        throw failure;
      }
    },
    submitReply: async (post, body, parentId, mentions = []) => {
      // Link previews (PORCH-052): a reply body carrying a URL resolves at
      // submit time, hub-side and device-signed; a failed or degraded
      // resolution never blocks the reply (the URL rides the text plainly).
      let previewId = null;
      const url = firstUrlIn(body);
      if (url) {
        try {
          const resolved = await resolvePreview(connectionForPost(post), url);
          previewId = resolved?.preview?.id ?? null;
        } catch { previewId = null; }
      }
      return publishReply(connectionForPost(post), post, body, parentId, mentions, previewId);
    },
    resolvePreview: (url) => resolvePreview(active, url),
    // Mention roster (PORCH-037): same-origin members by name, fetched at
    // the post's own origin so candidates never ride another connection.
    mentionCandidates: (post, q = "") => fetchMentionCandidates(connectionForPost(post), q),
    upload: (files) => uploadOriginals(active, files),
    loadPost: async (id) => {
      const cached = posts.find((item) => (item._id || item.id) === id);
      const candidates = cached ? [connectionForPost(cached)] : identityConnections;
      if (!candidates.length) throw new Error("Connect to your family server to see this conversation.");
      return Promise.any(candidates.map(async (connection) => {
        const result = await request(connection, `social/posts/${encodeURIComponent(id)}`);
        return { ...result, post: { ...result.post, origin: new URL(connection.url).origin, network: connection.name } };
      }));
    },
    loadComments: (post) => request(connectionForPost(post), `social/posts/${encodeURIComponent(post._id || post.id)}/comments`),
    // Group management (PORCH-030, Oct 14 follow-up): the Members view reads
    // group detail (roster + read-time names via /social/groups/:id) and its
    // timeline from the origin-scoped group feed; creation and member adds
    // ride the member plane — no elevation, the creator manages their group.
    loadGroup: async (id) => {
      const [detail, timeline] = await Promise.all([
        request(active, `social/groups/${encodeURIComponent(id)}`),
        request(active, `social/timeline/groups/${encodeURIComponent(id)}`),
      ]);
      const origin = active?.url ? new URL(active.url).origin : undefined;
      const annotate = (post) => origin ? { ...post, origin } : post;
      return { group: { ...detail.group, ...timeline.group }, posts: (timeline.posts ?? []).map(annotate) };
    },
    createGroup: async (name, visibility) => {
      const result = await request(active, "social/groups", { method: "POST", body: JSON.stringify({ name, visibility }) });
      await reload();
      return result;
    },
    addGroupMembers: async (groupId, dids) => {
      const result = await request(active, `social/groups/${encodeURIComponent(groupId)}/members`, {
        method: "POST", body: JSON.stringify({ dids }),
      });
      await reload();
      return result;
    },
    // Visibility change (PORCH-068 ac-1): the managing member flips a group
    // between private (invite-only) and public (the network views it).
    updateGroupVisibility: async (groupId, visibility) => {
      const result = await request(active, `social/groups/${encodeURIComponent(groupId)}/visibility`, {
        method: "POST", body: JSON.stringify({ visibility }),
      });
      await reload();
      return result;
    },
    // Membership lifecycle (PORCH-068, Brian's Oct 14 rulings): self-serve
    // join rides the member's own act on a public group (no authorization
    // step; delivery turns on immediately); removal and unblock are the
    // managing member's acts at the group's Members view.
    joinGroup: async (groupId) => {
      const result = await request(active, `social/groups/${encodeURIComponent(groupId)}/join`, {
        method: "POST", body: JSON.stringify({}),
      });
      await reload();
      return result;
    },
    removeGroupMember: async (groupId, did) => {
      const result = await request(active, `social/groups/${encodeURIComponent(groupId)}/members/remove`, {
        method: "POST", body: JSON.stringify({ did }),
      });
      await reload();
      return result;
    },
    unblockGroupMember: async (groupId, did) => {
      const result = await request(active, `social/groups/${encodeURIComponent(groupId)}/unblock`, {
        method: "POST", body: JSON.stringify({ did }),
      });
      await reload();
      return result;
    },
    // Group settings menu (PORCH-089): the presentation writes, the owner
    // moderation act, and the per-group notifications toggle. The menu's
    // server half merged with PORCH-088 on the main line; every write is
    // device-signed and re-checked for authority at the hub.
    // Presentation detail for the menu's own entry decisions — the menu
    // contract's detail read alone (flags + notifications + presentation).
    loadGroupDetail: (id) => request(active, `social/groups/${encodeURIComponent(id)}`),
    setGroupAvatar: async (groupId, file) => {
      const result = await setGroupAvatar(active, groupId, file);
      await reload();
      return result;
    },
    setGroupColor: async (groupId, color) => {
      const result = await setGroupColor(active, groupId, color);
      await reload();
      return result;
    },
    removeGroupPost: async (post) => {
      const result = await removeGroupPost(active, post);
      await reload();
      return result;
    },
    // The per-group toggle writes the member's own settings row in full
    // (full-row-replace rules): the persisted row is read first, the
    // entry merged, and the row written whole — an unsent groups member
    // would ride the persisted entries, but the read-merge-write here is
    // single-threaded member state and carries every other group's entry.
    setGroupNotification: async (groupId, on) => {
      const current = await request(active, "social/push/settings");
      const row = current?.settings ?? {};
      const result = await request(active, "social/push/settings", {
        method: "PUT",
        body: JSON.stringify({
          enabled: row.enabled === true,
          events: row.events ?? {},
          mutes: Array.isArray(row.mutes) ? row.mutes : [],
          groups: { ...(row.groups ?? {}), [groupId]: on === true },
        }),
      });
      return result;
    },
    // The group face's avatar rung (content-addressed, hub origin only):
    // the bytes fetch through the member's authorized call and land in the
    // shared blob cache keyed avatar:group:<groupId> (the group's did in
    // the faces cache key vocabulary).
    loadGroupAvatarRendition: async ({ did, kind, version } = {}) => {
      if (!active?.token || typeof did !== "string" || !did.startsWith("group:")) return null;
      const groupId = did.slice("group:".length);
      const target = new URL(`/api/social/groups/${encodeURIComponent(groupId)}/avatar/${encodeURIComponent(kind)}`, active.url);
      if (version) target.searchParams.set("v", version);
      let response;
      try {
        response = await fetch(target, { headers: { authorization: `Bearer ${active.token}` } });
      } catch (cause) {
        throw markUnreachable(cause);
      }
      if (!response.ok) return null;
      return response.blob();
    },
    groupMemberCandidates: (q = "") => fetchMentionCandidates(active, q),
    search: (query) => request(active, `social/search?q=${encodeURIComponent(query)}`),
    // Notification settings (PORCH-060): the open identity's membership
    // token authorizes the reads and writes; the hub stores the settings
    // per identity and enforces them at send time (PORCH-059).
    loadNotificationSettings: () => request(active, "social/push/settings"),
    saveNotificationSettings: (settings) => request(active, "social/push/settings", {
      method: "PUT", body: JSON.stringify({ enabled: settings.enabled, events: settings.events, mutes: settings.mutes }),
    }),
    // The Enable flow (PORCH-060 ac-3): the browser prompt can fire ONLY
    // here, from the explicit tap — pushManager.subscribe is the prompt;
    // nothing calls Notification.requestPermission at load or on
    // navigation. The hub's VAPID public key scopes the subscription, and
    // the descriptor registers hub-side under the open identity's session
    // (the worker is the one already-registered rendition worker).
    enableNotifications: async () => {
      if (typeof window.PushManager !== "function") throw new Error("This browser cannot receive notifications.");
      const registration = workerRegistration() || (navigator.serviceWorker ? await navigator.serviceWorker.getRegistration("/") : null);
      if (!registration) throw new Error("Porchlight's notification channel is still starting up. Try again in a moment.");
      const vapid = await request(active, "social/push/vapid");
      if (!vapid?.available || !vapid?.publicKey) throw new Error("The hub is not sending notifications yet. Try again later.");
      return enablePush({
        pushManager: registration.pushManager,
        vapidPublicKey: vapid.publicKey,
        register: (descriptor) => request(active, "social/push/subscriptions", { method: "POST", body: JSON.stringify(descriptor) }),
      });
    },
    // The iOS-not-installed handoff dismissal (ac-4) rides the install
    // flow's established suppression window — same key, same period.
    notificationsHandoffDismissed: () => installSuppressed(readLocal(stored, origin, "install-dismissed-at", 0)),
    dismissNotificationsHandoff: () => {
      const dismissedAt = Date.now();
      writeLocal(stored, origin, "install-dismissed-at", dismissedAt);
      setInstallDismissedAt(dismissedAt);
    },
    // PORCH-109: the installed-context banner's dismissal window — the
    // established class (14 days), client-local, its own key.
    notificationsBannerDismissed: () => installSuppressed(readLocal(stored, origin, "notifications-banner-dismissed-at", 0)),
    dismissNotificationsBanner: () => {
      const dismissedAt = Date.now();
      writeLocal(stored, origin, "notifications-banner-dismissed-at", dismissedAt);
      setBannerDismissedAt(dismissedAt);
    },
    // Rendition transport readiness (PORCH-044): true once the auth-relaying
    // rendition worker is live — surfaces then load rendition URLs directly
    // (srcset/sizes, video poster/src) and the browser cache answers repeats.
    mediaTransport,
    // PORCH-137: the Home tab's actions ride the same factory spread — one
    // request per action, signed writes via the device key.
    ...createHomeActions(active, { navigate }),
    // PORCH-140: the Overwatch tab's actions (owner-only REST plane; the
    // routes carry plain contract bodies, no device-signing envelope).
    ...createOverwatchActions({ active, navigate }),
    // PORCH-141: the People & Things registry's actions (owner-only REST
    // plane; the routes carry plain contract bodies, no signing envelope).
    ...createPeopleActions({ active, navigate }),
    // PORCH-142: the Watchlists trained-class actions (owner-only REST
    // plane; the routes carry plain contract bodies, no signing envelope).
    ...createWatchlistActions({ active, navigate }),
    // PORCH-150: the agent model-profile surfaces (member + admin) and the
    // family organizer's narrowing control — the identity session token, no
    // signing envelope; every enforceable rule stays hub-side.
    ...createAgentActions({ active, navigate }),
    // PORCH-165: the conversation seam — the app-scope stream registry (the
    // ONE socket) hands events and the stream fact to subscribing surfaces;
    // no view ever opens a socket. Late subscribers get the last fact.
    subscribeConversation: (listener) => {
      const registry = conversationRegistryRef.current;
      registry.listeners.add(listener);
      if (registry.state) listener.onState?.(registry.state);
      return () => registry.listeners.delete(listener);
    },
    // PORCH-202: the jobs drawer's live seam — the SAME app-scope registry
    // shape (the ONE jobs stream hands the engine's envelopes and the
    // stream fact to subscribing surfaces; no view opens a socket. Late
    // subscribers get the last fact).
    subscribeJobs: (listener) => {
      const registry = jobsRegistryRef.current;
      registry.listeners.add(listener);
      if (registry.state) listener.onState?.(registry.state);
      return () => registry.listeners.delete(listener);
    },
    // PORCH-202: the workspace panel's live seam — the workspace stream's
    // change envelopes fan to the surface; no view opens a socket.
    subscribeWorkspace: (listener) => {
      const registry = workspaceRegistryRef.current;
      registry.listeners.add(listener);
      if (registry.state) listener.onState?.(registry.state);
      return () => registry.listeners.delete(listener);
    },
    // PORCH-264: the migration wizard's live seam — the roster stream's
    // migration.stage envelopes fan to the wizard; no view opens a socket.
    subscribeRoster: (listener) => {
      const registry = rosterRegistryRef.current;
      registry.listeners.add(listener);
      if (registry.state) listener.onState?.(registry.state);
      return () => registry.listeners.delete(listener);
    },
    // PORCH-181: the member turn's socket plane — the send (steer-aware:
    // a send while a turn runs acks the steer fact) and the stop, riding
    // the ONE app-scope stream. The REST message-send route carries no
    // member sends: this is the send transport of record.
    // PORCH-349: the send rides the credential seam of record — a stale
    // (or refused) identity credential never interposes the gate on a live
    // session: mint before the send when the set is stale; on a refused
    // ack, one custody recovery and one retry; what survives is the hub's
    // honest refusal for a genuinely unconnected device.
    conversationSend: (message = {}) => sendWithCredentialSeam({
      message,
      send: (msg) => conversationStreamRef.current?.sendConversation(msg) ?? Promise.resolve(null),
      renew: (args = {}) => custody.renew(args),
      recover: (args) => custody.recover(args),
      readConnection: () => {
        const live = readConnections(stored, origin);
        const streamOrigin = active?.url ? new URL(active.url).origin : origin;
        return live.find((item) => item.identity?.id === identity?.id
          && new URL(item.url).origin === streamOrigin && item.identityToken) ?? null;
      },
    }),
    conversationStop: (message = {}) => conversationStreamRef.current?.stopTurn(message) ?? Promise.resolve(null),
    // The member-chosen name is the nav label of record (the pane's write
    // path reports it; the standing read below covers the app boot).
    onAgentNamed: (agentName) => setAgentNavName(String(agentName ?? "").trim() || null),
    // PORCH-081 ac-4: the catch-up note's resolve — one member-initiated
    // refresh when the replay window was exceeded, never a poll cycle.
    refreshFeeds: () => reload(),
  }), [hidden, connections, active, identity, navigate, reload, posts, network, mediaTransport]);

  // PORCH-165: the member agent's name of record for the nav — one
  // identity-scoped read at boot; creations and updates are reported live
  // through onAgentNamed (no second read, no new socket).
  useEffect(() => {
    if (!identity?.id || membershipEnded || signedOut.current) {
      setAgentNavName(null);
      setAgentNavLux(undefined);
      return undefined;
    }
    let stale = false;
    void (async () => {
      try {
        const read = await actions.loadMyAgent();
        if (!stale) setAgentNavName(read?.agent?.name ?? null);
      } catch {
        if (!stale) setAgentNavName(null);
      }
      // PORCH-306 (follow-up): the composed Lux read rides the same boot
      // pass — the nav's /agent entry hides when the viewer's own verdict
      // is closed. A failed or absent read (an older hub without the lux
      // route) keeps the entry: never a guessed close.
      if (typeof actions.loadMyLux === "function") {
        try {
          const lux = await actions.loadMyLux();
          if (!stale) setAgentNavLux(lux ?? null);
        } catch {
          if (!stale) setAgentNavLux(undefined);
        }
      }
    })();
    return () => { stale = true; };
  }, [identity?.id, membershipEnded]); // eslint-disable-line react-hooks/exhaustive-deps

  // PORCH-306 (follow-up): the nav's live Lux seam — every flip's
  // `lux.changed` fan-out rides the SAME app-scope roster stream this app
  // already opens (owner global, owner per-member, the member's own
  // self-toggle); the compose verdict re-reads from the record of record
  // and the nav re-renders live. Events, never polling.
  useEffect(() => {
    if (typeof actions?.subscribeRoster !== "function" || typeof actions?.loadMyLux !== "function") return undefined;
    return actions.subscribeRoster({
      onEvent: (envelope) => {
        if (envelope?.type !== "lux.changed") return;
        void actions.loadMyLux()
          .then((lux) => setAgentNavLux(lux ?? null))
          .catch(() => setAgentNavLux(undefined));
      },
    });
  }, [actions]); // eslint-disable-line react-hooks/exhaustive-deps

  // The nav ladder labels itself: the member agent's item carries the
  // member-chosen name once loaded, "Agent" before that — never a generic
  // label once the fact exists.
  const isOwner = viewerRole({ members: owner.members, identity }) === "owner";
  const visibility = owner.surfaceVisibility ?? { home: false, security: false };
  // PORCH-306 (follow-up): the agent entry drops only on a READ closed
  // verdict (agentNavLux.enabled === false — global, member, or self layer
  // decided it); an unread or unavailable fact never guesses the close.
  const luxNavOpen = agentNavLux === undefined || agentNavLux?.enabled === true;
  const navEntries = visiblePrimaryEntries(primary, visibility, luxNavOpen);
  const navLabels = agentNavName
    ? labels.map((label, index) => (index === AGENT_NAV_ITEM ? agentNavName : label))
    : labels;


  const data = {
    posts, groups, albums: [], connections, network: { name: active?.name || network?.name || null, id: active?.networkId || network?._id },
    identity, members: owner.members, devices: owner.devices, settings: owner.settings,
    // PORCH-070: the open identity's own account read (avatar rungs + the
    // legacy profile photo) rides beside the other own-account fields.
    identityAccount,
    invites: owner.invites, audit: owner.audit, disk: owner.disk, availability: owner.availability,
    allDevices: owner.allDevices, deviceLinks: owner.deviceLinks, update: owner.update,
    mediaRoot: owner.mediaRoot,
    surfaceVisibility: owner.surfaceVisibility,
    reauth: owner.reauth,
    server: { name: active?.name || "Your family's Porchlight", url: active?.url || origin }, offline, membershipEnded,
    // PORCH-081 ac-4: the REST catch-up note's state — a replay older than
    // the hub's retained event window. Rendered, never silent; resolving
    // rides the next catch-up or the member's own refresh action.
    behind,
    // PORCH-060: the home-screen display-mode fact (capability-first
    // detection for the notification settings states; screen files never
    // matchMedia — the mode-branch guardrail carries).
    standalone: standaloneLaunch,
    // PORCH-055: the grant screens route consumption back to the front
    // state while this device is signed out — never into a half-open app.
    frontState: readSignedOut(stored, origin),
  };
  // The dropdown's appearance segment (UserSwitcher) is bound to the stored
  // *preference* (modePref), never the resolved mode: choosing System must
  // stick as the selected choice even when the resolved mode is identical to
  // the override it just cleared; the resolved mode drives the theme, not the
  // control.
  const props = { data, actions, navigate, mode: modePref };
  const sharedDevice = new Set(connections.map((item) => item.identity?.id).filter(Boolean)).size > 1;
  const setupRoute = route === "/setup";
  const deviceLinkRoute = route === "/device-link" || route.startsWith("/device-link/");
  // PORCH-344: the stranded device's own door — the owner-minted re-home
  // link opens here, never into the join surface.
  const rehomeRoute = route === "/re-home" || route.startsWith("/re-home/");
  const chooseIdentity = (sharedDevice || connections.some(hasLocalPin)) && !identity;
  const frontDoor = setupRoute || route === "/join" || route.startsWith("/join/") || route === "/pair" || deviceLinkRoute || rehomeRoute || route === "/who-is-here" || chooseIdentity || !connections.length;
  useEffect(() => {
    // PORCH-060 tap-through: the service worker's notificationclick focuses
    // the existing client and hands it the payload's post reference; the
    // app navigates to the origin-contained post detail under the identity
    // already open on this device. No open identity: nothing navigates —
    // the device's standard open flow (front state) governs who is
    // speaking, exactly as any other open does.
    if (!navigator.serviceWorker) return undefined;
    const onWorkerMessage = (event) => {
      // PORCH-207: the agent-message class's tap-through — seed the holding
      // conversation and land on the agent surface under the open identity.
      if (event?.data?.type === "porchlight-open-agent-session") {
        const sessionId = typeof event.data.sessionId === "string" && event.data.sessionId ? event.data.sessionId : null;
        if (sessionId && identity) {
          setAgentSessionOpen(sessionId);
          if (route !== "/agent" && !route.startsWith("/agent/")) navigate("/agent");
        }
        return;
      }
      const postId = event?.data?.type === "porchlight-open-post" ? event.data.postId : null;
      if (postId && identity) navigate(`/posts/${encodeURIComponent(String(postId))}`);
    };
    navigator.serviceWorker.addEventListener("message", onWorkerMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onWorkerMessage);
  }, [identity, navigate, route]);
  useEffect(() => {
    // PORCH-034 second round, once per app open: every device-connected
    // identity re-credentials quietly and its stored name heals to the
    // hub-resolved family-facing name — no rebind, no manual step, shared
    // devices included (the WhoIsHere chooser reads these rows). Rows that
    // fail stay untouched and heal on the next open.
    if (initialConnections.length === 0) return undefined;
    let stale = false;
    void (async () => {
      const live = readConnections(stored, origin);
			const updates = await resolveStoredNames(live, { openDeviceSession, request, renew: renewRef.current });
      if (stale || !updates.length) return;
      // PORCH-061: the sweep adopts what it mints — the healed name AND the
      // freshly minted identity session (plus the restored membership tokens
      // when the hub answered), merged through the shared adoption merge.
      const current = readConnections(stored, origin);
      const revised = mergeSessionAdoptions(current, updates);
      saveConnections(stored, origin, revised);
      setConnections(revised);
    })();
    return () => { stale = true; };
  }, []);
  useEffect(() => {
    // PORCH-055: a signed-out device is marked client-locally; its fresh
    // open rides the WhoIsHere front state (routeOf) and the turn only
    // reopens through an explicit face tap. The forever-logged-in device
    // (no open session, no marker) re-credentials silently into the
    // timeline when the sole registration is unpinned.
    if (signedOut.current || identity || frontDoor) { settleBoot(); return; }
    const solo = connections.length === 1 && connections[0]?.identity?.id && !connections.some(hasLocalPin);
    if (!solo) { settleBoot(); return; }
    // PORCH-117: the silent reopen is a session-open attempt. The boot
    // holds while it works — connection trouble renders the loading
    // surface and its honest status lines — and the reopen rides the
    // standing bounded backoff (runStaleRecovery), never a bare
    // setOffline-on-first-failure. Only exhaustion earns the error, and
    // it lands on the settle decision, after the loading surface stops
    // working the state; a success mid-chain never renders an error.
    const target = connections[0].identity.id;
    void (async () => {
      const outcome = await runStaleRecovery(
        { attempt: () => actions.switchIdentity(target).then(() => true) });
      if (!outcome.recovered) {
        settleBoot();
        setOffline(true);
      }
      // A recovered reopen hands to the boot-fetch chain (identity is
      // open now), which settles the boot from its own sequence.
    })();
  }, [identity, connections, frontDoor, actions.switchIdentity, settleBoot]);
  useEffect(() => {
    // A hub with no identity at all is mid-bootstrap or fresh: its visitors
    // land on the owner setup, never a bare join form.
    if (!frontDoor || setupRoute || route.startsWith("/join/") || route === "/pair" || deviceLinkRoute) return;
    let stale = false;
    void (async () => {
      try {
        const account = await request({ url: origin }, "identity/account").catch(() => null);
        if (!stale && account && account.exists === false) navigate("/setup");
      } catch { /* hub unreachable: the join screen stays */ }
    })();
    return () => { stale = true; };
  }, [frontDoor, route, setupRoute, deviceLinkRoute, navigate]);
  let page;
  if (chooseIdentity && !["/join", "/pair", "/device-link", "/setup"].includes(route) && !route.startsWith("/join/") && !deviceLinkRoute && !rehomeRoute) page = <WhoIsHere {...props} />;
  else
  if (setupRoute) page = <Setup {...props} />;
  else if (rehomeRoute) page = <ReHomeScreen token={parseRehomeGrant(route)} actions={props.actions} navigate={navigate} />;
  else if (route === "/join" || route.startsWith("/join/")) page = <Join {...props} />;
  else if (route === "/pair") page = <Pair {...props} />;
  else if (deviceLinkRoute) page = <DeviceLink {...props} />;
  else if (route === "/who-is-here") page = <WhoIsHere {...props} />;
  // PORCH-159: /settings/me is the member's own settings (User settings);
  // /settings/<group>/<item> is the ruled side-nav shell's deep link, and
  // bare /settings/me opens the member's main personal settings first.
  else if (route === "/settings/me" || route.startsWith("/settings/me/")) {
    const parts = route.split("/").filter(Boolean);
    page = <UserSettingsShell {...props} form={settingsForm}
      group="you" item={parts[2] ?? "personal"} />;
  }
  else if (route === "/settings" || route.startsWith("/settings/")) {
    const parts = route.split("/").filter(Boolean); // ["settings", group?, item?]
    // PORCH-308: the standalone people/watchlist deep links retire — the
    // merge ruling's old item names land on the merged registry item.
    const settingsItem = parts[1] === "home" && ["people", "watchlists"].includes(parts[2])
      ? "registry"
      : parts[2];
    // Brian's Nov 29, 2026 ruling: the ruled shell is owner-class — only the
    // owner and delegate (the roles the hub's console capability admits)
    // render it. A member deep-linking here lands on the explained empty in
    // family language; the server-refused console reads behind the panels
    // never render for them.
    page = ['owner', 'delegate'].includes(viewerRole(data))
      ? <SettingsShell {...props} form={settingsForm} group={parts[1]} item={settingsItem} />
      : <Box sx={{ maxWidth: 720, mx: "auto", mt: 4, px: 2 }}>
        <Paper elevation={0} sx={{ p: 3, borderRadius: 3, border: "1px solid", borderColor: "var(--porch-border)" }}>
          <Typography variant="h6" gutterBottom>Settings</Typography>
          <Typography color="text.secondary">The network's settings belong to your family's owner. Ask them if something needs changing.</Typography>
        </Paper>
      </Box>;
  }
  // PORCH-159: the ruled Security surface — /security/<item>, Cameras first.
  // PORCH-308: the standalone watchlists tab retires — old deep links land
  // on the merged registry tab.
  else if (route === "/security" || route.startsWith("/security/")) {
    const parts = route.split("/").filter(Boolean);
    page = <SecurityShell {...props} item={parts[1] === "watchlists" ? "registry" : parts[1]} />;
  }
  else if (route === "/groups" || route.startsWith("/groups/")) page = <Groups {...props} id={route.split("/")[2]} />;
  else if (route.startsWith("/posts/")) page = <PostDetail {...props} id={route.split("/")[2]} />;
  else if (route === "/albums" || route.startsWith("/albums/")) page = <Albums {...props} id={route.split("/")[2]} />;
  else if (route === "/search") page = <Search {...props} />;
  // PORCH-137: the everyday Home tab with its ruled sub-navigation deep
  // links (/home defaults to Rooms and Areas; /home/<section> for the rest).
  // PORCH-171: /home/cameras/wizard is the bring-up wizard's own deep link —
  // it opens the Cameras surface with the wizard already up, resuming at the
  // step of record.
  else if (route === "/home" || route.startsWith("/home/")) {
    const wizardDeepLink = route.startsWith("/home/cameras/wizard");
    const homeSection = wizardDeepLink ? "cameras" : (route.split("/")[2] || "rooms");
    page = <HomeDashboard {...props} section={homeSection} wizardOpen={wizardDeepLink} />;
  }
  // PORCH-159 + PORCH-308: the Overwatch surface and the merged People &
  // Things registry leave the top level (Settings / Security host them); the
  // top-level agent item
  // IS the member agent experience.
  // PORCH-162: that surface is the member's OWN named agent — the member-
  // chosen name at the top level, and before any agent exists the same
  // surface carries the real creation path (naming persists hub-side).
  // PORCH-166: creation lands in conversation — after naming (either path)
  // the conversation with the named agent is the next surface, and the
  // interstitial of record retires with it (source pins hold in CI).
  // PORCH-190: the /agent/workspace deep link — the chat surface entered
  // with the workspace panel active. The same route family: refresh
  // preserves the panel (the URL is the panel's state of record), and the
  // header's own back button still exits to the main app. Chrome rules
  // ride the chatSurface fact below.
  // PORCH-194: the /agent/jobs deep link — the chat surface entered with
  // the jobs panel active, the same route family and the same refresh
  // law (the URL is the panel's state of record).
  // PORCH-212: the /agent/projects deep link — the ruled projects tab's
  // entry, the same route family (the URL is the tab's state of record;
  // the exit affordance still exits to the main app).
  else if (route === "/agent" || route.startsWith("/agent/workspace") || route.startsWith("/agent/jobs") || route.startsWith("/agent/projects")) {
    page = <MemberAgentEntry actions={actions} navigate={navigate} workspaceActive={route.startsWith("/agent/workspace")} jobsActive={route.startsWith("/agent/jobs")} projectsActive={route.startsWith("/agent/projects")} onSurfaceMode={setAgentChatActive} onDraftHandoff={openDraftHandoffCompose} openSession={agentSessionOpen} onOpenSessionConsumed={() => setAgentSessionOpen(null)} openTopic={agentTopicOpen} onTopicConsumed={() => setAgentTopicOpen(null)} scopeKey={activeIdentityId ?? ""} />;
  }
  else if (!connections.length) page = <Join {...props} />;
  else page = <Timeline {...props} />;
  // PORCH-051: which install surface this device earns — capability checks
  // only (standalone outranks everything; a captured prompt marks the
  // Android/Chrome class; otherwise touch-capable WebKit is the iOS class,
  // iPadOS included, since it presents as desktop Mac). A dismissal inside
  // the suppression window hides both surfaces.
  const installKind = surfaceInstallKind({
    standalone: standaloneLaunch,
    canPrompt: Boolean(installPrompt),
    touchCapable: window.navigator.maxTouchPoints > 0,
    webkit: webkitClass(window.navigator.userAgent),
  });
  // PORCH-110: the render decision stacks the 2-minute usage gate beneath
  // the existing checks — the dismissal suppression window and the
  // already-installed retirement still win at any elapsed use (a surface
  // dismissed or installed in an earlier session never returns on elapsed
  // use; the suppression window AND a fresh session gate both apply).
  const installVisible = installSurfaceVisible({
    installKind,
    suppressed: installSuppressed(installDismissedAt),
    usageElapsedMs: installUsageMs,
  });
  const dismissInstall = () => {
    const dismissedAt = Date.now();
    writeLocal(stored, origin, "install-dismissed-at", dismissedAt);
    setInstallDismissedAt(dismissedAt);
  };
  const installNow = () => {
    void consumeInstallPrompt(installPrompt).then((choice) => {
      // The deferred prompt is consumed exactly once; the CTA retires
      // either way, and only the dismissed outcome enters the suppression
      // window (accepting installs — appinstalled retires the surfaces).
      setInstallPrompt(null);
      if (!choice || choice.outcome !== "accepted") dismissInstall();
    });
  };
  // PORCH-125: the banner tap — the in-session apply point. The tap clears
  // the banner first (so it never re-renders on this path), applies the
  // waiting worker (the apply message is the worker's ONLY skipWaiting
  // entry), and reloads exactly once into the fresh shell.
  const applyUpdateNow = () => {
    setUpdatePending(false);
    void applyPendingUpdate({
      registration: workerRegistration(),
      serviceWorker: navigator.serviceWorker,
      reload: () => window.location.reload(),
      onControlled: () => setWorkerEpoch((epoch) => epoch + 1),
    });
  };

  // The member agent chat's own full-viewport mode: with the member in
  // conversation, the app chrome drops (the main-nav-drop ruling). The
  // /agent/workspace deep link rides the SAME chat surface (the workspace
  // panel is the chat's own side panel — PORCH-190). PORCH-194: the
  // /agent/jobs deep link rides the same surface the same way (the jobs
  // panel is the jobs icon's panel in the chrome of record).
  const chatSurface =
    (route === "/agent" || route.startsWith("/agent/workspace") || route.startsWith("/agent/jobs") || route.startsWith("/agent/projects")) && agentChatActive;

  return <ThemeProvider theme={muiTheme}><CssBaseline />
        {/* PORCH-095: the boot surface — the app's first paint, before route
            resolution. Readiness ends it: the first surface's commit is the
            app-ready event, and the crossfade fires the moment it lands, even
            mid-sequence, with no artificial hold. PORCH-119 ac-11: the
            earned boot failure holds on this surface with a retry that
            re-runs the boot chain (never a flash-then-vanish banner). */}
    <LanternBoot failure={bootFailed} onRetry={retryBoot} />
    {/* PORCH-125: the in-session update banner — the only in-session
        refresh surface. Renders on detection, never on failure; fixed at
        the top of the page, no content displacement, exactly one instance
        app-wide, holds while the pending update exists (no timeout, no
        timer-driven apply); the tap applies the waiting worker and reloads
        once into the fresh shell. */}
    {updatePending && <UpdateBanner onRefresh={applyUpdateNow} />}
    {/* PORCH-182: chat mode drops the main navigation — the chat's own
        controls are the nav in conversation, and the surface's exit icon
        is the way out. */}
    {!frontDoor && !chatSurface && <AppBar position="sticky" color="inherit" elevation={0} sx={{ borderBottom: "1px solid", borderColor: "divider", backdropFilter: "blur(12px)", background: `var(--porch-appbar-bg)` }}>
      <Toolbar sx={{ minHeight: { xs: 56, lg: 64 }, maxWidth: 1180, width: "100%", mx: "auto", px: { xs: 2, lg: 4 }, pt: "env(safe-area-inset-top)" }}>
        {/* Brand lockup (PORCH-032): the new lamp mark plus the navy wordmark. */}
        <Lockup onClick={() => navigate("/timeline")} size={30} sx={{ cursor: "pointer", flex: { xs: 1, lg: 0 }, minWidth: { lg: 180 } }} />
        <Stack direction="row" spacing={3} alignItems="center" sx={{ display: { xs: "none", lg: "flex" }, flex: 1, justifyContent: "center" }}>
          {navEntries.map(({ path, index }) => index === COMPOSE_INDEX
            ? <IconButton key={path} aria-label="Compose" onClick={openCompose} sx={{ bgcolor: "secondary.main", color: "var(--porch-amber-ink)", boxShadow: "var(--porch-shadow-compose)", "&:hover": { bgcolor: "secondary.dark" } }}><AddOutlined /></IconButton>
            : <Button key={path} onClick={() => navigate(path)} sx={{ color: route.startsWith(path) ? "primary.main" : "text.secondary" }}>{navLabels[index]}</Button>)}
        </Stack>
        {/* PORCH-076: the header user switcher rides the shell header's top
            right on every breakpoint — the one page control added to the
            trimmed headers. The component renders nothing without an opened
            identity, so the front states carry no switcher anywhere. */}
        <UserSwitcher {...props} />
      </Toolbar>
    </AppBar>}
    <Container maxWidth={false} sx={{ maxWidth: 1180, px: chatSurface ? 0 : { xs: 2, lg: 4 }, pt: chatSurface ? 0 : 4, pb: chatSurface ? 0 : (frontDoor ? 4 : { xs: 13, lg: 6 }) }}>
      {offline && <Alert severity="warning" sx={{ mb: 2 }}>A family server is unreachable. Saved moments may be out of date.</Alert>}
      {!offline && membershipEnded && <Alert severity="warning" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => navigate("/settings/me")}>Open Settings</Button>}>
        This device's connection ended. Saved moments remain on this device. Ask your family's owner for a device link — opening it here reconnects this device.
      </Alert>}
      {!frontDoor && networkLoaded && !network && identity && <Alert severity="info" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => navigate("/setup")}>Continue</Button>}>Porch setup is not finished on this hub yet.</Alert>}
      {/* PORCH-109: the installed-context banner rides the content surface;
          its own gate (installed context, open session, notifications off)
          renders it or nothing. */}
      {!frontDoor && <NotificationsBanner {...props} />}
      {page}
    </Container>
    {!frontDoor && !chatSurface && <Paper elevation={0} sx={{ display: { xs: "block", lg: "none" }, position: "fixed", left: 0, bottom: 0, right: 0, zIndex: 10, borderTop: "1px solid", borderColor: "divider", pb: "env(safe-area-inset-bottom)" }}>
      <BottomNavigation showLabels value={navEntries.findIndex(({ path }) => route.startsWith(path))} onChange={(_event, value) => {
        const selected = navEntries[value];
        if (!selected) return;
        selected.index === COMPOSE_INDEX ? openCompose() : navigate(selected.path);
      }} sx={{ minHeight: 68 }}>
        {navEntries.map(({ path, index }) => <BottomNavigationAction key={path} label={navLabels[index]} icon={icons[index]}
          sx={{ ...(index === COMPOSE_INDEX
            ? { "& .MuiSvgIcon-root": { bgcolor: "secondary.main", color: "var(--porch-amber-ink)", width: 52, height: 52, p: 1.5, borderRadius: "50%", transform: "translateY(-8px)", boxShadow: "var(--porch-shadow-compose)" } }
            : { minWidth: 44 }), ...(route.startsWith(path) ? { "&::before": { content: '""', position: "absolute", top: 6, left: "50%", transform: "translateX(-50%)", width: 24, height: 2, borderRadius: 1, bgcolor: "secondary.main" } } : {}) }} />)}
      </BottomNavigation>
    </Paper>}
    {/* PORCH-144: the compose surface resolves per class — the mobile
        bottom sheet below 900px, the desktop modal at ≥900px. The variant
        freezes while open, never remounting under a live draft. */}
    {composeVariant === "mobile"
      ? <ComposeSheet open={composeOpen} onClose={() => { setComposeOpen(false); setComposeStaging(null); }} target={composeTarget} staged={composeStaging} {...props} />
      : <Compose open={composeOpen} onClose={() => { setComposeOpen(false); setComposeStaging(null); }} target={composeTarget} staged={composeStaging} {...props} />}
    <Dialog open={newDevices.length > 0 && newDevices[0]?.did === identity?.id} onClose={() => setNewDevices((pending) => pending.slice(1))}>
      <DialogTitle>A new device was just connected</DialogTitle>
      <DialogContent><Typography>{newDevices[0]?.label || "A device"} was connected to your place in this family. If you do not recognize it, remove it now.</Typography></DialogContent>
      <DialogActions>
        <Button onClick={() => setNewDevices((pending) => pending.slice(1))}>This was me</Button>
        <Button color="error" onClick={async () => {
          try {
            await actions.removeDevice(newDevices[0]._id);
            setNewDevices((pending) => pending.slice(1));
          } catch { setNotice("The hub could not remove this device. Try again from Settings."); }
        }}>No, remove it</Button>
      </DialogActions>
    </Dialog>
    <InstallCta kind={installVisible ? installKind : null} onInstall={installNow} onDismiss={dismissInstall} />
    {/* PORCH-117 ac-4: an error surface's disappearance follows a state
        change or the member's own dismissal, never a timer alone — no
        autoHide exists here; these notices stay until dismissed. */}
    <Snackbar open={Boolean(notice)} onClose={() => setNotice("")} message={notice}
      action={<Button color="inherit" size="small" onClick={() => setNotice("")}>Dismiss</Button>} />
  </ThemeProvider>;
}

createRoot(document.getElementById("root")).render(<App />);
