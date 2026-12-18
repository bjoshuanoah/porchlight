// PORCH-194/202: the member's jobs drawer — the swapped side panel of
// record (the conversations panel's own family), rebuilt on the compact
// list contract: two lines per job (line 1 the short, friendly, editable
// display title; line 2 the engine's plain-language schedule readback with
// the row's own state — "Daily at 11:00 PM · Paused"), row select expands
// the details, and Pause, Resume, and Delete live in the row's overflow
// menu. The full agent instructions stay in the editor, separate from the
// display title — the title never renders instruction text.
//
// PORCH-202 (the reopen, Brian, Dec 2026: "Fix the New Agent Job schedule
// editor"): the editor carries the Schedule section — the segmented One
// time / Recurring control with the recurrence class's own fields mapping
// one-to-one onto the structured recurrence spec of record (no free-text
// schedule field exists), the job's time zone beside the fields, and the
// pre-save Next run preview riding the engine's own preview vertical
// (POST /jobs/schedule-preview — the scheduler's resolution; one source).
// The two delivery switches (Notifications / Post to channel) edit the
// delivery config object only — delivery execution is PORCH-204's
// carrier. Server refusals land AT the field through the engine's field
// paths. Expanding an existing job opens this same editor populated from
// its stored spec. The collapsed row stays two lines.
//
// The panel manages the member's own jobs only (jobs assigned to their
// agent, from the ONE engine — modules/jobs); the server scopes every
// route, and a cross-member reference resolves NOTHING.
//
// PORCH-244 (silent runs are member-visible): the expanded job's details
// carry the run history the editor's "Runs are still logged" note
// corresponds to — a settled run's outcome, its work, its result or
// non-outcome, when it fired, and the delivery decision rows (a silent
// run reads as its configuration, never as loss). One read per expansion
// and per run envelope for the expanded job; a run that has not run yet
// says so.
//
// Live updates ride the jobs:subscribe stream (agent-jobs-stream.js) —
// the panel also keeps its explicit refresh as an affordance, never an
// instruction.
import React, { useEffect, useRef, useState } from "react";
import {
	Alert, Box, Button, Chip, CircularProgress, FormControl, FormControlLabel, IconButton, InputLabel,
	ListItemIcon, ListItemText, Menu, MenuItem, Select, Stack, Switch, TextField, ToggleButton,
	ToggleButtonGroup, Typography,
} from "@mui/material";
import AddTaskOutlined from "@mui/icons-material/AddTaskOutlined";
import AddOutlined from "@mui/icons-material/AddOutlined";
import ChevronRightOutlined from "@mui/icons-material/ChevronRightOutlined";
import MoreVertOutlined from "@mui/icons-material/MoreVertOutlined";
import PauseOutlined from "@mui/icons-material/PauseOutlined";
import PlayArrowOutlined from "@mui/icons-material/PlayArrowOutlined";
import EditOutlined from "@mui/icons-material/EditOutlined";
import DeleteOutlineOutlined from "@mui/icons-material/DeleteOutlineOutlined";
import { AddUserPicker, ChannelDestinationPicker } from "./picker.jsx";
import { jobsIsEmpty, nextRunCopy, whenCopy, jobEditRefusal, browserTimezone, jobRunsRowsFromRead, jobRunOutcomeCopy, jobRunWorkCopy, jobRunDeliveryCopy } from "./agent-jobs.js";
import { deliveryBody, deliveryFailureCopy } from "./automations-model.js";
import { relativeTime } from "./time.js";
import {
	RECURRENCE_CLASSES, WEEKDAY_OPTIONS, ORDINAL_OPTIONS,
	editorDraftOfSpec, specOfEditorDraft, editScheduleDraft, refusalFieldOf, draftErrorAfterEdit,
	previewCopy, zoneOptions, deliveryDraftOfDelivery, deliveryDraftEmpty, notifySwitchDraft,
} from "./jobs-editor-model.js";

/** The editor's refusal state: a field name (the engine's own path mapped
 * onto the control) plus the plain-language message. */
function errorOf(failure, fallback = "That did not work. Please try again.") {
	return { name: refusalFieldOf(failure?.body?.field), message: failure?.message || failure?.error || fallback };
}

/** The pre-save preview effect of record: the draft spec resolves through
 * the engine's own preview vertical every time the draft's schedule or
 * zone changes; the preview (readback + next run in the job's zone) and
 * the draft's refusals-at-the-field ride the result. Nothing here computes
 * a schedule — the hub is the ONE source. */
function useSchedulePreview({ scheduleDraft, onPreviewSchedule, setError }) {
	const [preview, setPreview] = useState(null);
	const [resolving, setResolving] = useState(false);
	const spec = specOfEditorDraft(scheduleDraft);
	const zone = scheduleDraft?.timezone ?? null;
	const specKey = spec ? JSON.stringify(spec) : null;
	useEffect(() => {
		if (!specKey || typeof onPreviewSchedule !== "function") {
			setPreview(null);
			setResolving(false);
			return undefined;
		}
		let stale = false;
		setResolving(true);
		void onPreviewSchedule({ schedule: JSON.parse(specKey), timezone: zone })
			.then((result) => {
				if (stale) return;
				setPreview(result?.schedule ?? null);
				setResolving(false);
				setError(null);
			})
			.catch((failure) => {
				if (stale) return;
				setPreview(null);
				setResolving(false);
				const field = refusalFieldOf(failure?.body?.field);
				setError({ name: field, message: failure?.message || "The schedule does not resolve yet." });
			});
		return () => { stale = true; };
	}, [specKey, zone, onPreviewSchedule]); // eslint-disable-line react-hooks/exhaustive-deps
	return { preview, previewResolving: resolving };
}

/** The Schedule section of record (shared by the create and the row
 * editor — the SAME editor on expansion): the segmented One time /
 * Recurring control, the recurrence class's own fields mapping one-to-one
 * onto the structured spec, the job's time zone beside the fields, and
 * the pre-save Next run preview (the engine's readback + next run — the
 * preview copy derives from the hub's own resolution, never a client-side
 * reimplementation). */
export function ScheduleEditor({ draft, onDraft, error = null, preview = null, previewResolving = false }) {
	const zones = zoneOptions(browserTimezone(), draft?.timezone ?? null);
	const fieldError = (name) => (error && error.name === name ? error.message : null);
	// PORCH-260: the refusal's field law — the refusal renders at the
	// control it names; a refusal naming a field this class does not
	// render (the hub refused the schedule.at write while the editor
	// shows the daily class, say) falls back to the Schedule section —
	// never an invisible refusal.
	const renderedFields = draft.kind === "once" ? ["at"]
		: draft.class === "interval" ? ["hours"]
		: draft.class === "daily" ? ["time"]
		: draft.class === "weekly" ? ["weekday", "time"]
		: draft.class === "monthly-ordinal" ? ["ordinal", "weekday", "time"]
		: [];
	const sectionError = error && (error.name == null || !renderedFields.includes(error.name)) ? error : null;
	const helper = (name) => fieldError(name) ?? undefined;
	const timeField = (
		<TextField
			size="small" type="time" label="Pick a time" data-testid="jobs-editor-time"
			value={draft.time ?? ""} error={Boolean(fieldError("time"))} helperText={helper("time")}
			onChange={(event) => onDraft(editScheduleDraft(draft, { time: event.target.value }))}
		/>
	);
	const weekdayField = (
		<FormControl size="small" sx={{ minWidth: 150 }}>
			<InputLabel>Day of the week</InputLabel>
			<Select
				data-testid="jobs-editor-weekday" label="Day of the week" value={draft.weekday === "" ? "" : Number(draft.weekday)}
				error={Boolean(fieldError("weekday"))}
				onChange={(event) => onDraft(editScheduleDraft(draft, { weekday: event.target.value }))}
			>
				{WEEKDAY_OPTIONS.map((entry) => <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>)}
			</Select>
			{/* PORCH-260: the refusal's caption slot is RESERVED — an appearing
			    or disappearing refusal never inserts a layout line that moves
			    the control the member is typing into (the observed defect: the
			    weekly class's weekday caption displaced the time field
			    mid-edit). The slot holds the caption's height while clean and
			    renders the hub's refusal copy at the control when refusing. */}
			<Box
				component="div" aria-live="polite"
				data-testid={fieldError("weekday") ? "jobs-editor-field-error" : "jobs-editor-field-error-slot"}
				sx={{ minHeight: 20, lineHeight: "20px", fontSize: "0.75rem", color: fieldError("weekday") ? "error.main" : undefined }}
			>
				{fieldError("weekday") ?? ""}
			</Box>
		</FormControl>
	);
	return (
		<Box data-testid="jobs-editor-schedule" sx={{ mt: 0.5 }}>
			<Typography variant="subtitle2">Schedule</Typography>
			<ToggleButtonGroup
				exclusive size="small" sx={{ my: 1 }}
				value={draft.kind ?? "recurring"}
				onChange={(event, next) => { if (next) onDraft(editScheduleDraft(draft, { kind: next })); }}
			>
				<ToggleButton value="once" data-testid="jobs-editor-kind-once">One time</ToggleButton>
				<ToggleButton value="recurring" data-testid="jobs-editor-kind-recurring">Recurring</ToggleButton>
			</ToggleButtonGroup>
			{sectionError && <Alert severity="warning" data-testid="jobs-editor-schedule-error" sx={{ borderRadius: 0 }}>{sectionError.message}</Alert>}
			<Stack direction={{ xs: "column", sm: "row" }} spacing={1} sx={{ flexWrap: "wrap", rowGap: 1 }}>
				{draft.kind === "recurring" && (
					<FormControl size="small" sx={{ minWidth: 150 }}>
						<InputLabel>Repeats</InputLabel>
						<Select
							data-testid="jobs-editor-class" label="Repeats" value={draft.class ?? "daily"}
							onChange={(event) => onDraft(editScheduleDraft(draft, { class: event.target.value }))}
						>
							{RECURRENCE_CLASSES.map((entry) => <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>)}
						</Select>
					</FormControl>
				)}
				{draft.kind === "once" && (
					<TextField
						size="small" type="datetime-local" label="Pick a date and time" data-testid="jobs-editor-at"
						value={draft.at ?? ""} error={Boolean(fieldError("at"))} helperText={helper("at")}
						onChange={(event) => onDraft(editScheduleDraft(draft, { at: event.target.value }))}
					/>
				)}
				{draft.kind === "recurring" && draft.class === "interval" && (
					<TextField
						size="small" type="number" label="Hours" data-testid="jobs-editor-hours"
						value={draft.hours ?? ""} error={Boolean(fieldError("hours"))} helperText={helper("hours")}
						slotProps={{ htmlInput: { min: 1 } }}
						onChange={(event) => onDraft(editScheduleDraft(draft, { hours: event.target.value }))}
					/>
				)}
				{draft.kind === "recurring" && draft.class === "daily" && timeField}
				{draft.kind === "recurring" && draft.class === "weekly" && (
					<React.Fragment>
						{weekdayField}
						{timeField}
					</React.Fragment>
				)}
				{draft.kind === "recurring" && draft.class === "monthly-ordinal" && (
					<React.Fragment>
						<FormControl size="small" sx={{ minWidth: 130 }}>
							<InputLabel>Ordinal</InputLabel>
							<Select
								data-testid="jobs-editor-ordinal" label="Ordinal" value={draft.ordinal ?? "first"}
								error={Boolean(fieldError("ordinal"))}
								onChange={(event) => onDraft(editScheduleDraft(draft, { ordinal: event.target.value }))}
							>
								{ORDINAL_OPTIONS.map((entry) => <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>)}
							</Select>
							{/* PORCH-260: the same reserved refusal slot as the weekday
							    control — an appearing ordinal refusal never displaces the
							    weekday and time controls the member edits beside it. */}
							<Box
								component="div" aria-live="polite"
								data-testid={fieldError("ordinal") ? "jobs-editor-field-error" : "jobs-editor-field-error-slot"}
								sx={{ minHeight: 20, lineHeight: "20px", fontSize: "0.75rem", color: fieldError("ordinal") ? "error.main" : undefined }}
							>
								{fieldError("ordinal") ?? ""}
							</Box>
						</FormControl>
						{weekdayField}
						{timeField}
					</React.Fragment>
				)}
			</Stack>
			{/* The job's time zone beside the schedule fields (the zone the
			    hub schedules in — the engine refuses an unknown zone). */}
			<Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1 }}>
				{zones.length > 0 ? (
					<FormControl size="small" sx={{ minWidth: 220 }}>
						<InputLabel>Time zone</InputLabel>
						<Select
							data-testid="jobs-editor-timezone" label="Time zone"
							value={draft.timezone ?? ""}
							onChange={(event) => onDraft(editScheduleDraft(draft, { timezone: event.target.value }))}
						>
							{zones.map((zone) => <MenuItem key={zone} value={zone}>{zone}</MenuItem>)}
						</Select>
					</FormControl>
				) : (
					<Typography variant="caption" sx={{ color: "text.secondary" }} data-testid="jobs-editor-timezone-copy">
						{draft.timezone ? `Time zone: ${draft.timezone}` : "Time zone: this browser's"}
					</Typography>
				)}
				{previewResolving && <CircularProgress size={16} data-testid="jobs-editor-preview-busy" />}
			</Stack>
			{/* The pre-save Next run preview: the engine's own readback and
			    next occurrence, resolved through the scheduler's ONE source. */}
			{preview && previewCopy(preview, { timezone: draft.timezone ?? preview.tz ?? null }) && (
				<Typography variant="caption" sx={{ display: "block", mt: 0.5, color: "text.secondary" }} data-testid="jobs-editor-preview">
					{`Next run: ${previewCopy(preview, { timezone: draft.timezone ?? preview.tz ?? null })}`}
				</Typography>
			)}
		</Box>
	);
}

/** The delivery section of record: the two INDEPENDENT switches —
 * Notifications (with its recipients) and Post to channel (with its
 * explicit destination). Both off = the job still runs and records its
 * work in Run history (delivery execution is PORCH-204's carrier; this
 * edits the config object only). */
export function DeliveryEditor({ delivery, onDelivery, actions = null }) {
	const [pickOpen, setPickOpen] = useState(false);
	const recipients = Array.isArray(delivery?.notifyRecipients) ? delivery.notifyRecipients : [];
	const names = Array.isArray(delivery?.notifyNames) ? delivery.notifyNames : [];
	// PORCH-243: the configuring member's own row (resolved once per open
	// editor through the same delivery-mode candidate read the picker
	// rides) — a notify switch turned on over an empty set sensibly
	// defaults them on (their own job may notify its own user). A failed
	// or unwired read claims nothing: the picker still carries self.
	const [selfRow, setSelfRow] = useState(null);
	useEffect(() => {
		if (typeof actions?.loadMemberNames !== "function") return undefined;
		let alive = true;
		actions.loadMemberNames("", { delivery: true })
			.then((result) => {
				if (!alive) return;
				const self = (Array.isArray(result?.members) ? result.members : []).find((row) => row?.self === true) ?? null;
				setSelfRow(self?.did ? { did: self.did, name: self.name ?? null } : null);
			})
			.catch(() => { /* no default is claimed — the picker remains self-complete */ });
		return () => { alive = false; };
	}, []);
	// PORCH-242 (ac-1): the destination candidates load once per open
	// editor — the offered options are the conversations + groups this
	// member is part of, the exact families the write path can deliver to
	// live; an option that cannot deliver never renders as an option.
	const [destinations, setDestinations] = useState({ loading: true, error: null, conversations: [], groups: [] });
	useEffect(() => {
		let alive = true;
		if (typeof actions?.loadDestinations !== "function") {
			setDestinations({ loading: false, error: null, conversations: [], groups: [] });
			return undefined;
		}
		actions.loadDestinations()
			.then((read) => { if (alive) setDestinations({ loading: false, error: null, conversations: read?.conversations ?? [], groups: read?.groups ?? [] }); })
			.catch((failure) => { if (alive) setDestinations({ loading: false, error: failure?.message ?? "The destinations could not be read.", conversations: [], groups: [] }); });
		return () => { alive = false; };
	}, []);
	return (
		<Box data-testid="jobs-editor-delivery" sx={{ mt: 1 }}>
			<Stack direction="row" justifyContent="space-between" alignItems="center">
				<Typography variant="subtitle2">Notifications</Typography>
				<Switch
					data-testid="jobs-editor-notify-switch" checked={Boolean(delivery?.notifyEnabled)}
					onChange={(event) => onDelivery(notifySwitchDraft(delivery, selfRow))}
				/>
			</Stack>
			{delivery?.notifyEnabled && (
				<Stack spacing={0.5}>
					<Stack direction="row" spacing={1} alignItems="center" sx={{ flexWrap: "wrap", rowGap: 1 }}>
						<Typography variant="body2" sx={{ color: "text.secondary", flex: 1 }} data-testid="jobs-editor-notify-summary">
							{recipients.length ? `Notifying ${recipients.length} ${recipients.length === 1 ? "member" : "members"}.` : "Choose who receives the notification."}
						</Typography>
						{typeof actions?.loadMemberNames === "function" && (
							<Button size="small" variant="outlined" data-testid="jobs-editor-notify-pick" onClick={() => setPickOpen(true)}>
								{recipients.length ? "Choose again" : "Choose members…"}
							</Button>
						)}
					</Stack>
					<Stack direction="row" spacing={0.5} sx={{ flexWrap: "wrap", rowGap: 1 }}>
						{recipients.map((did, index) => (
							<Chip
								key={`${did}-${index}`}
								size="small" variant="outlined"
								label={names[index] || "A family member"}
								onDelete={() => onDelivery({
									...delivery,
									notifyRecipients: recipients.filter((_, i) => i !== index),
									notifyNames: names.filter((_, i) => i !== index),
								})}
							/>
						))}
					</Stack>
				</Stack>
			)}
			<Stack direction="row" justifyContent="space-between" alignItems="center">
				<Typography variant="subtitle2">Post to channel</Typography>
				<Switch
					data-testid="jobs-editor-channel-switch" checked={Boolean(delivery?.channelEnabled)}
					onChange={(event) => onDelivery({
						...delivery,
						channelEnabled: event.target.checked,
						...(event.target.checked && !delivery?.channelDestination ? { channelDestination: "timeline" } : {}),
					})}
				/>
			</Stack>
			{delivery?.channelEnabled && (
				<ChannelDestinationPicker
					destinations={destinations}
					family={delivery.channelDestination ?? "timeline"}
					conversationId={delivery.channelConversationId ?? ""}
					groupId={delivery.channelGroupId ?? ""}
					onPick={({ family, conversationId, groupId }) => onDelivery({
						...delivery,
						channelDestination: family,
						channelConversationId: conversationId ?? delivery.channelConversationId ?? "",
						channelGroupId: groupId ?? delivery.channelGroupId ?? "",
					})}
					testPrefix="jobs-editor-channel"
				/>
			)}
			<Typography variant="caption" sx={{ display: "block", mt: 0.5, color: "text.secondary" }} data-testid="jobs-editor-silent">
				Runs are still logged — with both switches off, the job runs silently and every run's outcome shows in Run history, here in the job's details.
			</Typography>
			{typeof actions?.loadMemberNames === "function" && (
				<AddUserPicker
					open={pickOpen}
					onClose={() => setPickOpen(false)}
					title="Who receives the notification"
					subtitle="Search the hub's identities by name."
					confirmLabel="Notify these members"
					loadCandidates={async (q) => {
						// PORCH-243: the delivery-target option mode — self rides
						// the candidates (never omitted again) and every row
						// carries its honest delivery-route state.
						const result = await actions.loadMemberNames(typeof q === "string" ? q : "", { delivery: true });
						return { candidates: (Array.isArray(result?.members) ? result.members : []).map((row) => ({ did: row.did, name: row.name, role: row.role })) };
					}}
					onConfirm={(rows) => {
						onDelivery({
							...delivery,
							notifyRecipients: (Array.isArray(rows) ? rows : []).map((row) => row.did),
							notifyNames: (Array.isArray(rows) ? rows : []).map((row) => row.name),
						});
						setPickOpen(false);
					}}
				/>
			)}
		</Box>
	);
}

/** One job row: the compact two lines (the title, the when line), row
 * select expanding the details (the next run and the row's instruction
 * contract), the overflow menu carrying pause/resume, edit, and delete,
 * and the editor surface — the title field and the full instructions are
 * separate fields by law, and expanding opens the SAME schedule editor
 * populated from the row's stored spec. */
export function JobsRow({ row, busy, expanded = false, runs = null, onExpand = null, onToggle = null, onEdit = null, onDelete = null, onCloseEdit = null, onEditDraftChange = null, actions = null, onPreviewSchedule = null }) {
	const editing = busy?.editing === row.jobId;
	const [draft, setDraft] = useState(null);
	const [draftError, setDraftError] = useState(null);
	const [menuAnchor, setMenuAnchor] = useState(null);
	// The editor's prefill: the row's own stored spec expanded into the
	// class controls (the same editor expanded populated from the stored
	// schedule + the stored delivery config), never an invented stand-in.
	// The explicit draft (a member who already typed) wins; the derivation
	// keeps the editor deterministic whenever the row is in its editing
	// state.
	const activeDraft = draft ?? (editing
		? {
			title: row.title ?? "",
			instructions: row.instructions ?? "",
			schedule: editorDraftOfSpec(row?.schedule?.spec, row?.timezone),
			delivery: deliveryDraftOfDelivery(row?.delivery),
		}
		: null);
	// The preview rides only while the editor is open: the member's own
	// draft (the activeDraft) resolves through the engine's preview seam,
	// and its refusals land at the field.
	const previewState = useSchedulePreview({
		scheduleDraft: activeDraft?.schedule ?? null,
		onPreviewSchedule,
		setError: setDraftError,
	});
	// PORCH-260: any editor activity runs the live-revalidation law — the
	// editor's own refusal state folds through draftErrorAfterEdit (and
	// the surface's onEditDraftChange seam folds the refused-save fact the
	// same way), so no refusal lingers past the fix; the seams that own a
	// still-invalid draft re-refuse within a beat (the schedule preview
	// for schedule edits, the pre-write check on the next save attempt).
	const editDraft = (patch, scope) => {
		setDraft({ ...activeDraft, ...patch });
		setDraftError((prev) => draftErrorAfterEdit(prev, scope));
		onEditDraftChange?.();
	};
	const setSchedule = (next) => editDraft({ schedule: next }, "schedule");
	const setDelivery = (next) => editDraft({ delivery: next }, "delivery");
	const startEdit = () => {
		setDraft({
			title: row.title ?? "",
			instructions: row.instructions ?? "",
			schedule: editorDraftOfSpec(row?.schedule?.spec, row?.timezone),
			delivery: deliveryDraftOfDelivery(row?.delivery),
		});
		setDraftError(null);
		setMenuAnchor(null);
		onEdit?.(row.jobId, null);
	};
	const commitEdit = async () => {
		const working = { title: activeDraft?.title, instructions: activeDraft?.instructions, schedule: activeDraft?.schedule, delivery: activeDraft?.delivery };
		const refusal = jobEditRefusal(working);
		if (refusal) {
			setDraftError({ name: null, message: refusal });
			return;
		}
		if (!activeDraft) return;
		try {
			await onEdit?.(row.jobId, {
				title: activeDraft.title,
				instructions: activeDraft.instructions,
				schedule: specOfEditorDraft(activeDraft.schedule),
				timezone: activeDraft.schedule?.timezone ?? null,
				delivery: deliveryBody(activeDraft.delivery),
			});
			setDraft(null);
			setDraftError(null);
		} catch (failure) {
			setDraftError(errorOf(failure, "The edit was refused."));
		}
	};
	const missed = Boolean(row.missedAt);
	// PORCH-259: two distinct facts. The overflow and the row affordances
	// stay guarded while ANY jobs busy state is live (an open editor, an
	// in-flight write, a refusal) — the editor-open state no longer counts
	// as an action, so Save is pressable the whole time the member
	// configures notifications and reads "Saving…" only while the write is
	// really in flight.
	const editorBusy = busy != null;
	const actionBusy = Boolean(busy?.action);
	return (
		<Box data-testid="jobs-row" sx={{ py: "8px", borderBottom: "1px solid", borderColor: "divider", minWidth: 0 }}>
			<Stack direction="row" spacing={0.5} alignItems="flex-start" sx={{ minWidth: 0 }}>
				<Box
					data-testid="jobs-row-select"
					role="button"
					tabIndex={0}
					aria-label={(expanded ? "Hide" : "Show") + " details for " + (row.title || "this job")}
					sx={{ flex: 1, minWidth: 0, cursor: "pointer", py: "2px", "&:hover": { bgcolor: "action.hover" }, borderRadius: 1 }}
					onClick={() => onExpand?.()}
					onKeyDown={(event) => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							onExpand?.();
						}
					}}
				>
					<Typography variant="body2" sx={{ fontWeight: 600, color: row.active ? "text.primary" : "text.secondary" }} data-testid="jobs-row-title">
						{row.title}
					</Typography>
					<Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="jobs-row-when">
						{whenCopy(row)}
					</Typography>
				</Box>
				<IconButton
					size="small"
					data-testid="jobs-row-menu"
					aria-label="Job actions"
					sx={{ flexShrink: 0 }}
					disabled={editorBusy}
					onClick={(event) => setMenuAnchor(event.currentTarget)}
				>
					<MoreVertOutlined fontSize="small" />
				</IconButton>
				<ChevronRightOutlined
					data-testid="jobs-row-chevron"
					fontSize="small"
					sx={{ flexShrink: 0, mt: "6px", color: "text.disabled", transform: expanded ? "rotate(90deg)" : "none", transition: "transform 150ms" }}
				/>
				<Menu
					anchorEl={menuAnchor}
					open={Boolean(menuAnchor)}
					onClose={() => setMenuAnchor(null)}
					anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
					transformOrigin={{ vertical: "top", horizontal: "right" }}
				>
					{row.active ? (
						<MenuItem
							data-testid="jobs-row-pause"
							disabled={actionBusy || missed}
							onClick={() => { setMenuAnchor(null); onToggle?.(row); }}
						>
							<ListItemIcon><PauseOutlined fontSize="small" /></ListItemIcon>
							<ListItemText>Pause</ListItemText>
						</MenuItem>
					) : (
						<MenuItem
							data-testid="jobs-row-resume"
							disabled={actionBusy || missed}
							onClick={() => { setMenuAnchor(null); onToggle?.(row); }}
						>
							<ListItemIcon><PlayArrowOutlined fontSize="small" /></ListItemIcon>
							<ListItemText>Resume</ListItemText>
						</MenuItem>
					)}
					<MenuItem data-testid="jobs-row-edit" disabled={editorBusy} onClick={startEdit}>
						<ListItemIcon><EditOutlined fontSize="small" /></ListItemIcon>
						<ListItemText>Edit</ListItemText>
					</MenuItem>
					<MenuItem
						data-testid="jobs-row-delete"
						disabled={editorBusy}
						onClick={() => { setMenuAnchor(null); if (window.confirm("Delete this scheduled job? This cannot be undone.")) onDelete?.(row.jobId); }}
					>
						<ListItemIcon><DeleteOutlineOutlined fontSize="small" /></ListItemIcon>
						<ListItemText>Delete</ListItemText>
					</MenuItem>
				</Menu>
			</Stack>
			{expanded && !editing && (
				<Stack spacing={0.5} sx={{ mt: 1, pl: 1, borderLeft: "2px solid", borderColor: "divider" }} data-testid="jobs-row-details">
					<Typography variant="caption" sx={{ display: "block", color: row.active ? "text.secondary" : "text.disabled" }} data-testid="jobs-row-next">
						{row.active && !row.consumedAt ? "Next: " : ""}{nextRunCopy(row)}
					</Typography>
					<Typography variant="caption" sx={{ display: "block", color: "text.secondary", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="jobs-row-instructions">
						{row.instructions}
					</Typography>
					{/* PORCH-244: the run history the editor's "Runs are still
					    logged" note corresponds to — a settled run's outcome,
					    its work (the tools the engine recorded), its result or
					    non-outcome in the log, when it fired, and the delivery
					    decision rows (a silent run reads as its configuration,
					    never as loss). The same engine runs read the Automations
					    surface serves; a run that has not run yet says so. */}
					<Box data-testid="jobs-row-runs" sx={{ mt: 0.5 }}>
						<Typography variant="caption" sx={{ display: "block", color: "text.secondary", fontWeight: 600 }}>Run history</Typography>
						{runs?.loading && (
							<Stack direction="row" spacing={1} alignItems="center" sx={{ py: 0.5 }} data-testid="jobs-run-loading">
								<CircularProgress size={14} />
								<Typography variant="caption" sx={{ color: "text.secondary" }}>Reading the run history…</Typography>
							</Stack>
						)}
						{!runs?.loading && runs?.error && (
							<Alert severity="warning" sx={{ borderRadius: 0 }} data-testid="jobs-run-error">{runs.error}</Alert>
						)}
						{!runs?.loading && !runs?.error && (runs?.rows ?? []).length === 0 && (
							<Typography variant="caption" sx={{ display: "block", color: "text.secondary" }} data-testid="jobs-run-empty">
								It has not run yet.
							</Typography>
						)}
						{(runs?.rows ?? []).map((run) => (
							<Stack key={run.runId} spacing={0} sx={{ py: "2px", minWidth: 0 }} data-testid="jobs-run">
								<Stack direction="row" spacing={1} alignItems="baseline" sx={{ minWidth: 0 }}>
									<Typography variant="caption" sx={{ fontWeight: 600, minWidth: 92, flexShrink: 0 }} data-testid="jobs-run-outcome">
										{jobRunOutcomeCopy(run.outcome) ?? "Not settled yet"}
									</Typography>
									<Typography variant="caption" sx={{ color: "text.secondary", flexShrink: 0 }} data-testid="jobs-run-fired">
										{run.firedAt ? relativeTime(run.firedAt) : "—"}
									</Typography>
									<Typography variant="caption" sx={{ color: "text.muted", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="jobs-run-log">
										{run.log || "No note from this run."}
									</Typography>
								</Stack>
								{jobRunWorkCopy(run) && (
									<Typography variant="caption" sx={{ display: "block", color: "text.secondary", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="jobs-run-work">
										{jobRunWorkCopy(run)}
									</Typography>
								)}
								{jobRunDeliveryCopy(run.deliveryResults) && (
									<Typography variant="caption" sx={{ display: "block", color: "text.secondary", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="jobs-run-delivery">
										{jobRunDeliveryCopy(run.deliveryResults)}
									</Typography>
								)}
								{/* A refused delivery renders its refusal beside the
								    run — never a silent miss, never a faked success. */}
								{(run.deliveryResults ?? []).map((deliveryRow, index) => {
									const failureCopy = deliveryFailureCopy(deliveryRow);
									return failureCopy ? (
										<Typography key={index} variant="caption" sx={{ display: "block", color: "error.main", whiteSpace: "pre-wrap", wordBreak: "break-word" }} data-testid="jobs-run-delivery-failure">
											{failureCopy}
										</Typography>
									) : null;
								})}
							</Stack>
						))}
					</Box>
				</Stack>
			)}
			{editing && activeDraft != null && (
				<Stack spacing={1} sx={{ mt: 1 }} data-testid="jobs-row-editor">
					<TextField
						size="small"
						label="Title"
						data-testid="jobs-row-edit-title"
						value={activeDraft.title}
						onChange={(event) => editDraft({ title: event.target.value }, "copy")}
					/>
					<TextField
						size="small"
						label="What your agent runs"
						data-testid="jobs-row-edit-instructions"
						value={activeDraft.instructions}
						multiline
						onChange={(event) => editDraft({ instructions: event.target.value }, "copy")}
					/>
					<ScheduleEditor
						draft={activeDraft.schedule}
						onDraft={setSchedule}
						error={draftError?.name ? draftError : null}
						preview={previewState.preview}
						previewResolving={previewState.previewResolving}
					/>
					<DeliveryEditor delivery={activeDraft.delivery} onDelivery={setDelivery} actions={actions} />
					{draftError?.name == null && draftError?.message && (
						<Alert severity="warning" data-testid="jobs-row-editor-error" sx={{ borderRadius: 0 }}>{draftError.message}</Alert>
					)}
					{typeof busy?.refused === "string" && busy?.editing === row.jobId && (
						<Alert severity="warning" data-testid="jobs-row-editor-refused" sx={{ borderRadius: 0 }}>{busy.refused}</Alert>
					)}
					<Stack direction="row" spacing={1}>
						<Button size="small" variant="contained" data-testid="jobs-row-save" disabled={actionBusy} onClick={() => void commitEdit()}>
							{actionBusy ? "Saving…" : "Save changes"}
						</Button>
						<Button size="small" onClick={() => { setDraft(null); setDraftError(null); onCloseEdit?.(); }}>Cancel</Button>
					</Stack>
				</Stack>
			)}
		</Box>
	);
}

/**
 * The jobs drawer: the swapped panel content (the same panel family the
 * conversation sidebar rides — the chat's header row and conversation
 * stream stay where they are). Desktop it renders in the sidebar slot;
 * mobile it renders inside the surface's jobs drawer. New jobs, edits, and
 * run events land live in the list (the jobs:subscribe stream) — the
 * explicit refresh stays an affordance, never an instruction. The "+ New
 * job" affordance (Brian's screenshot; the ownership law — members create
 * and manage their own agent jobs from their agent's Jobs drawer) opens
 * the create editor: the SAME contract the row editor rides — the
 * Schedule section with its class controls, the browser timezone as the
 * new job's zone of record, and the two delivery switches.
 */
export function JobsPanel({ jobs = [], loading = false, error = "", busy = null, onReload = null, onToggle = null, onEdit = null, onDelete = null, onCreate = null, onCloseEdit = null, onEditDraftChange = null, actions = null, onPreviewSchedule = null }) {
	const empty = jobsIsEmpty(jobs);
	const [expandedId, setExpandedId] = useState(null);
	const [creating, setCreating] = useState(false);
	// PORCH-259: the create editor's Save states its own in-flight fact —
	// its write is real during flight (no double submit) and the button
	// never grays silently after a refusal (the refusal renders at
	// jobs-create-error and the button re-arms in the finally).
	const [saving, setSaving] = useState(false);
	const [draft, setDraft] = useState(null);
	const [draftError, setDraftError] = useState(null);
	// PORCH-244: the expanded job's run history — one read per expansion
	// and per run envelope naming the expanded job (the live refill, never
	// a poll), through the engine's own runs vertical.
	const [runs, setRuns] = useState({});
	const expandedIdRef = useRef(null);
	const reloadRuns = async (jobId) => {
		if (!jobId || typeof actions?.loadJobRuns !== "function") return;
		setRuns((current) => ({ ...current, [jobId]: { ...(current[jobId] ?? { rows: [] }), loading: true, error: "" } }));
		try {
			const read = await actions.loadJobRuns(jobId);
			setRuns((current) => ({ ...current, [jobId]: { rows: jobRunsRowsFromRead(read), loading: false, error: "" } }));
		} catch (failure) {
			setRuns((current) => ({ ...current, [jobId]: { rows: [], loading: false, error: failure?.message || failure?.error || "The run history could not be read." } }));
		}
	};
	const expand = (jobId) => {
		setExpandedId((current) => {
			const next = current === jobId ? null : jobId;
			if (next && next !== current) void reloadRuns(jobId);
			return next;
		});
	};
	// PORCH-244: the run-history refill of record — the same app-scope
	// jobs stream the row list rides (no view opens a socket): a fired or
	// settled envelope naming the expanded job re-reads its runs, and a
	// re-established stream re-reads the expanded job's history once so
	// nothing missed while the socket was down sits unseen.
	useEffect(() => {
		if (typeof actions?.subscribeJobs !== "function") return undefined;
		return actions.subscribeJobs({
			onEvent: (envelope) => {
				const type = typeof envelope?.type === "string" ? envelope.type : "";
				if ((type === "jobs.run.fired" || type === "jobs.run.settled" || type === "jobs.run.delivered")
					&& typeof envelope?.jobId === "string" && envelope.jobId === expandedIdRef.current) {
					void reloadRuns(envelope.jobId);
				}
			},
			onState: (state) => {
				if (state?.connected && state?.established && Number(state?.attempts ?? 0) > 0 && expandedIdRef.current) {
					void reloadRuns(expandedIdRef.current);
				}
			},
		});
	}, [typeof actions?.subscribeJobs]); // eslint-disable-line react-hooks/exhaustive-deps
	expandedIdRef.current = expandedId;
	const previewState = useSchedulePreview({
		scheduleDraft: creating ? draft?.schedule ?? null : null,
		onPreviewSchedule,
		setError: setDraftError,
	});
	const startCreate = () => {
		setCreating(true);
		setDraft({
			title: "",
			instructions: "",
			schedule: editorDraftOfSpec(null, browserTimezone()),
			delivery: deliveryDraftEmpty(),
		});
		setDraftError(null);
	};
	const commitCreate = async () => {
		const working = { title: draft?.title, instructions: draft?.instructions, schedule: draft?.schedule, delivery: draft?.delivery };
		const refusal = jobEditRefusal(working);
		if (refusal) {
			setDraftError({ name: null, message: refusal });
			return;
		}
		setSaving(true);
		try {
			await onCreate?.({
				title: draft.title,
				instructions: draft.instructions,
				schedule: specOfEditorDraft(draft.schedule),
				timezone: draft.schedule?.timezone ?? null,
				delivery: deliveryBody(draft.delivery),
			});
			setCreating(false);
			setDraft(null);
			setDraftError(null);
		} catch (failure) {
			setDraftError(errorOf(failure, "The create was refused."));
		} finally {
			setSaving(false);
		}
	};
	return (
		<Box data-testid="jobs-panel" sx={{ width: "100%", display: "flex", flexDirection: "column", bgcolor: "background.paper", overflowY: "auto" }}>
			<Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1.5, py: 1, borderBottom: "1px solid", borderColor: "divider" }}>
				<Typography variant="subtitle2" sx={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 0.5 }}>
					<AddTaskOutlined sx={{ fontSize: "1.1rem" }} /> Jobs
				</Typography>
				<Stack direction="row" spacing={0.5}>
					{typeof onCreate === "function" && (
						<Button size="small" startIcon={<AddOutlined />} data-testid="jobs-new" disabled={busy != null} onClick={startCreate}>New job</Button>
					)}
					<Button size="small" data-testid="jobs-reload" onClick={onReload}>Refresh</Button>
				</Stack>
			</Stack>
			{loading && (
				<Stack direction="row" alignItems="center" spacing={1} sx={{ p: 2 }} data-testid="jobs-loading">
					<CircularProgress size={18} />
					<Typography variant="body2" sx={{ color: "text.secondary" }}>Reading your jobs…</Typography>
				</Stack>
			)}
			{!loading && error && <Alert severity="warning" data-testid="jobs-error" sx={{ borderRadius: 0 }}>{error}</Alert>}
			{!loading && !error && (
				<Box sx={{ px: 1.5, py: 1 }}>
					{creating && draft != null && (
						<Stack spacing={1} sx={{ mb: 1 }} data-testid="jobs-create-editor">
							<Typography variant="caption" sx={{ color: "text.secondary" }}>New agent job</Typography>
							<TextField
								size="small"
								label="Title"
								data-testid="jobs-new-title"
								value={draft.title}
								onChange={(event) => { setDraft({ ...draft, title: event.target.value }); setDraftError((prev) => draftErrorAfterEdit(prev, "copy")); }}
							/>
							<TextField
								size="small"
								label="What your agent runs"
								data-testid="jobs-new-instructions"
								value={draft.instructions}
								multiline
								onChange={(event) => { setDraft({ ...draft, instructions: event.target.value }); setDraftError((prev) => draftErrorAfterEdit(prev, "copy")); }}
							/>
							<ScheduleEditor
								draft={draft.schedule}
								onDraft={(next) => { setDraft({ ...draft, schedule: next }); setDraftError((prev) => draftErrorAfterEdit(prev, "schedule")); }}
								error={draftError?.name ? draftError : null}
								preview={previewState.preview}
								previewResolving={previewState.previewResolving}
							/>
							<DeliveryEditor delivery={draft.delivery} onDelivery={(next) => { setDraft({ ...draft, delivery: next }); setDraftError((prev) => draftErrorAfterEdit(prev, "delivery")); }} actions={actions} />
							{draftError?.name == null && draftError?.message && (
								<Alert severity="warning" data-testid="jobs-create-error" sx={{ borderRadius: 0 }}>{draftError.message}</Alert>
							)}
							<Stack direction="row" spacing={1}>
								<Button size="small" variant="contained" data-testid="jobs-create-save" disabled={saving || busy != null} onClick={() => void commitCreate()}>
									{saving ? "Saving…" : "Save job"}
								</Button>
								<Button size="small" onClick={() => { setCreating(false); setDraft(null); setDraftError(null); }}>Cancel</Button>
							</Stack>
						</Stack>
					)}
					{empty ? (
						<Typography variant="body2" sx={{ color: "text.secondary" }} data-testid="jobs-empty">
							You have no jobs yet. Create one with the New job button — or ask your agent in conversation (“remind me to…”, the job_schedule seam) and its jobs land here to pause, edit, or delete.
						</Typography>
					) : (
						<Stack>{(Array.isArray(jobs) ? jobs : []).map((row) => (
							<JobsRow
								key={row.jobId}
								row={row}
								busy={busy}
								expanded={expandedId === row.jobId}
								runs={expandedId === row.jobId ? (runs[row.jobId] ?? null) : null}
								onExpand={() => expand(row.jobId)}
								onToggle={onToggle}
								onEdit={onEdit}
								onDelete={onDelete}
								onCloseEdit={onCloseEdit}
								onEditDraftChange={onEditDraftChange}
								actions={actions}
								onPreviewSchedule={onPreviewSchedule}
							/>
						))}</Stack>
					)}
				</Box>
			)}
		</Box>
	);
}

export default JobsPanel;
