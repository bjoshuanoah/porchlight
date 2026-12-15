// PORCH-200: the owner Tools view — Settings, AI family, beside Agents.
// One row per tool family: the family name, the plain-language capability
// line, the gate control (riding the pair-1 gate write path — no new gate
// semantics), the dependency reason line, the Install button when the
// dependency is not provisioned, and the recent-activity line (last
// flips/installs with actor and time). The provision trigger posts ONE
// dependency to the hub's own runtime-setup provisioning (the ONE wiring
// surface); this screen is the poll: while a run is in flight it re-reads
// the surface (whose `provision` status and family states are live), so a
// completed run enables its families with no restart and a failed run
// stays disabled with the reason. Owner-only: members never reach this
// item (the shell's grant) and the hub refuses their calls plain.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Box, Button, Chip, CircularProgress, Paper, Stack, Switch, Typography } from "@mui/material";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import RefreshOutlined from "@mui/icons-material/RefreshOutlined";
import {
	activityLine,
	dependencyLine,
	installDependencyOf,
	provisionStatusLine,
	toolRowState,
} from "./tools-settings.js";

const surface = { p: 2, mb: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" };

const FAMILY_LABELS = {
	workspace: "Workspace",
	search: "Search",
	fetch: "Fetch",
	reader: "Reader",
	pdf: "PDF",
	image: "Images",
	social: "Social",
	jobs: "Jobs",
};

/** One tool-family row: the three truths in plain language, the gate
 * control, and the Install affordance when the dependency is not
 * provisioned (disabled while any run is in flight — one provisioning run
 * per hub). */
function ToolRow({ row, busy, provisionRunning, onFlip, onInstall }) {
	const state = toolRowState(row);
	const installDependency = installDependencyOf(row);
	const showInstall = installDependency && state.state !== "none" && state.state !== "provisioned";
	const flip = async (_event, checked) => {
		try {
			await onFlip(row, checked);
		} catch (failure) {
			// The row error renders from the parent's refresh: the hub's own
			// refusal rides the surface error line (never a silent revert).
			void failure;
		}
	};
	return (
		<Box data-testid="tool-family-row" data-toolkey={row?.toolKey} sx={{ py: 1.5, borderBottom: "1px solid", borderColor: "var(--porch-border)" }}>
			<Stack direction={{ xs: "column", md: "row" }} spacing={{ xs: 1, md: 2 }} alignItems={{ md: "center" }}>
				<Box sx={{ minWidth: { md: 260 }, flex: 1 }}>
					<Stack direction="row" spacing={1} alignItems="center">
						<Typography variant="body1" sx={{ fontWeight: 600 }}>{FAMILY_LABELS[row?.toolKey] ?? row?.toolKey}</Typography>
						{!state.runnable && (
							<Chip size="small" variant="outlined" data-testid="tool-family-disabled-chip" color={state.severity === "error" ? "error" : "warning"}
								label={state.state === "failed" ? "Dependency failed" : state.state === "missing" ? "Not installed" : "Switched off"} />
						)}
					</Stack>
					<Typography variant="body2" color="text.secondary">{row?.capabilityLine ?? ""}</Typography>
					<Typography variant="caption" color="text.secondary" data-testid="tool-family-activity">
						{(row?.recentActivity ?? []).map((activity) => activityLine(activity)).join(" · ")}
					</Typography>
				</Box>
				<Typography variant="body2" sx={{ color: state.severity === "error" ? "error.main" : state.severity === "warning" ? "warning.main" : "text.secondary", flex: 1 }}
					data-testid="tool-family-dependency">
					{dependencyLine(row)}
				</Typography>
				<Stack direction="row" spacing={1} alignItems="center">
					{showInstall && (
						<Button size="small" variant="outlined" startIcon={provisionRunning ? <CircularProgress size={14} /> : <DownloadOutlined />}
							data-testid="tool-family-install" disabled={provisionRunning || busy}
							onClick={() => onInstall?.(row, installDependency)}>
							{provisionRunning ? "Provisioning…" : "Install"}
						</Button>
					)}
					<FormControlGate row={row} state={state} busy={busy} onFlip={flip} />
				</Stack>
			</Stack>
		</Box>
	);
}

function FormControlGate({ row, state, busy, onFlip }) {
	return (
		<Stack direction="row" spacing={0.5} alignItems="center" sx={{ minWidth: 150 }}>
			<Switch size="small" data-testid="tool-gate-switch" checked={state.gateEnabled}
				disabled={busy} onChange={onFlip} />
			<Typography variant="body2" color="text.secondary">{state.gateEnabled ? "On" : "Off"}</Typography>
		</Stack>
	);
}

/** The Tools view: the surface read, the poll while a provisioning run is
 * in flight, and the two writes (the gate flip and the provision
 * trigger). */
export function ToolSettingsScreen({ actions = null, error: externalError = "" }) {
	const [families, setFamilies] = useState(null);
	const [provision, setProvision] = useState(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const pollRef = useRef(null);

	const read = useCallback(async () => {
		if (!actions?.loadToolSurface) return;
		try {
			const surfaceRead = await actions.loadToolSurface();
			setFamilies(Array.isArray(surfaceRead?.families) ? surfaceRead.families : []);
			setProvision(surfaceRead?.provision ?? null);
			setError("");
			return surfaceRead;
		} catch (failure) {
			setError(failure?.message || "The tool surface could not be read.");
			return null;
		}
	}, [actions]);

	useEffect(() => {
		void read();
	}, [read]);

	// The poll of record: while a provisioning run is in flight, re-read the
	// surface every second (the run flips the manifest live; the read is the
	// poll). It stops when the run settles.
	useEffect(() => {
		if (provision?.running !== true) return undefined;
		const timer = setInterval(() => void read(), 1000);
		pollRef.current = timer;
		return () => clearInterval(timer);
	}, [provision?.running, read]);

	const flip = async (row, checked) => {
		setBusy(true);
		setError("");
		try {
			await actions.setToolGate(row.toolKey, checked);
			await read();
		} catch (failure) {
			setError(failure?.message || "The gate flip did not land.");
			await read();
		} finally {
			setBusy(false);
		}
	};

	const install = async (row, dependency) => {
		setBusy(true);
		setError("");
		try {
			await actions.provisionToolDependency(dependency);
			await read();
		} catch (failure) {
			setError(failure?.message || "The provisioning run refused.");
			await read();
		} finally {
			setBusy(false);
		}
	};

	const loading = families === null;
	const statusLine = provisionStatusLine(provision);
	return (
		<Paper elevation={0} sx={surface} data-testid="tools-surface">
			<Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
				<Typography variant="h6" sx={{ flex: 1 }}>Tools</Typography>
				<Button size="small" data-testid="tools-refresh" startIcon={<RefreshOutlined />} onClick={() => void read()} disabled={busy}>Refresh</Button>
			</Stack>
			<Typography variant="body2" sx={{ color: "text.secondary", mb: 1.5 }}>
				Every tool family the household's agents use: the switch decides whether a family exists for the agents at all, and the dependency line
				names whether its machinery is installed. Members never see this surface — turning a family on or off here applies to their agents' very
				next turn.
			</Typography>
			{(error || externalError) && <Alert severity="warning" sx={{ mb: 1.5 }} data-testid="tools-error">{error || externalError}</Alert>}
			{statusLine && <Alert severity={provision?.running === true ? "info" : provision?.state === "ok" ? "success" : "error"} sx={{ mb: 1.5 }} data-testid="tools-provision-status">{statusLine}</Alert>}
			{loading && <Typography color="text.secondary">Reading the tool families…</Typography>}
			{(families ?? []).map((row) => (
				<ToolRow key={row.toolKey} row={row} busy={busy} provisionRunning={provision?.running === true} onFlip={flip} onInstall={install} />
			))}
		</Paper>
	);
}

export default ToolSettingsScreen;
