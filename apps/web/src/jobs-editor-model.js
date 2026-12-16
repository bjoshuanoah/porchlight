// PORCH-202 (the reopen, Brian, Dec 2026: "Fix the New Agent Job schedule
// editor"): the drawer pair 2's schedule editor model — the pure half of
// the class-controls editor. The schedule of record is the STRUCTURED
// recurrence spec the engine reads field by field ({tz, spec, nextRunAt};
// classes once / interval / daily / weekly / monthly-ordinal — modules/
// jobs schedule.js); this module maps the editor's controls onto it
// one-to-one and back, so the form invents no parallel schedule format
// and nothing here parses, computes, or guesses a schedule. The plain-
// language readback and the next run ride the engine's own preview
// (POST /jobs/schedule-preview — the scheduler's resolution, one source,
// never a client-side reimplementation); validation refusals land at the
// field through the engine's own field paths (schedule.weekday,
// schedule.at, …).
//
// Pure: no socket, no DOM, no React — node --test loads it without a
// loader. The delivery switches reuse the Automations builder's draft
// shape verbatim (automations-model.js deliveryBody) — delivery
// execution is PORCH-204's carrier; the editor edits the config object
// only.

/** The recurrence classes of record, in the segmented control's order —
 * the engine's own list, never a second enumeration. */
export const RECURRENCE_CLASSES = Object.freeze([
	{ value: "interval", label: "Every N hours" },
	{ value: "daily", label: "Daily" },
	{ value: "weekly", label: "Weekly" },
	{ value: "monthly-ordinal", label: "Monthly" },
]);

const WEEKDAY_WORDS = Object.freeze(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);

/** The weekday options of record — integer 0 (Sunday) … 6 (Saturday). */
export const WEEKDAY_OPTIONS = Object.freeze(WEEKDAY_WORDS.map((label, value) => ({ value, label })));

/** The monthly ordinals of record — the words the engine enumerates. */
export const ORDINAL_OPTIONS = Object.freeze([
	{ value: "first", label: "First" },
	{ value: "second", label: "Second" },
	{ value: "third", label: "Third" },
	{ value: "fourth", label: "Fourth" },
	{ value: "fifth", label: "Fifth" },
	{ value: "last", label: "Last" },
]);

/** The class's own fields of record (the fields that class renders). */
export const CLASS_FIELDS = Object.freeze({
	interval: ["hours"],
	daily: ["time"],
	weekly: ["weekday", "time"],
	"monthly-ordinal": ["ordinal", "weekday", "time"],
});

/**
 * A stored schedule (the engine's projection: schedule {tz, spec,
 * nextRunAt}) expanded into the editor's draft — the class's fields
 * populated from the spec, the rest present but empty so switching class
 * keeps only what that class renders (shared values — time, weekday —
 * carry over where classes share them because the draft keeps them).
 * Nothing is invented: a field the spec lacks sits empty.
 * @returns {object} the schedule draft
 */
export function editorDraftOfSpec(spec, timezone = null) {
	const classOf = spec && typeof spec === "object" && spec.class !== "once" && RECURRENCE_CLASSES.some((entry) => entry.value === spec.class)
		? spec.class
		: null;
	const time = spec && typeof spec.time === "string" && /^\d{2}:\d{2}$/.test(spec.time) ? spec.time : "";
	const weekday = spec && Number.isInteger(spec.weekday) && spec.weekday >= 0 && spec.weekday <= 6 ? spec.weekday : "";
	const at = spec && spec.class === "once" && typeof spec.at === "string" ? spec.at : "";
	return {
		kind: classOf == null && !at ? "recurring" : at ? "once" : "recurring",
		class: classOf ?? "daily",
		at,
		hours: spec && spec.class === "interval" && spec.hours != null ? String(spec.hours) : "",
		time,
		weekday,
		ordinal: spec && spec.class === "monthly-ordinal" && typeof spec.ordinal === "string" ? spec.ordinal : "first",
		timezone: typeof timezone === "string" && timezone ? timezone : null,
	};
}

/**
 * The editor draft resolved into the structured spec of record — the
 * shape the engine validates field by field and stores. Missing fields go
 * to the hub empty (the hub's refusals name the field and land at it —
 * the pre-save preview carries them before saving even fires). A draft
 * with no kind or class resolves to nothing (null) and the section's own
 * refusal covers it.
 * @returns {object | null} the spec of record, or null
 */
export function specOfEditorDraft(draft) {
	if (!draft || typeof draft !== "object") return null;
	if (draft.kind === "once") return { class: "once", at: String(draft.at ?? "").slice(0, 16) };
	if (draft.kind !== "recurring" || !RECURRENCE_CLASSES.some((entry) => entry.value === draft.class)) return null;
	if (draft.class === "interval") return { class: "interval", hours: String(draft.hours ?? "") };
	if (draft.class === "daily") return { class: "daily", time: String(draft.time ?? "") };
	if (draft.class === "weekly") return { class: "weekly", weekday: emptyToNull(draft.weekday), time: String(draft.time ?? "") };
	return {
		class: "monthly-ordinal",
		ordinal: draft.ordinal || null,
		weekday: emptyToNull(draft.weekday),
		time: String(draft.time ?? ""),
	};
}

function emptyToNull(value) {
	return value === "" || value == null ? null : Number(value);
}

/**
 * The next draft after a control edit. Switching kind seeds recursion
 * defaults (Recurring falls to Daily); switching class swaps only that
 * class's visible fields — time and weekday persist in the draft and
 * carry over wherever the classes share them.
 * @returns {object} the next schedule draft
 */
export function editScheduleDraft(draft, patch = {}) {
	const next = { ...(draft ?? {}), ...patch };
	if (next.kind === "recurring" && !next.class) next.class = "daily";
	if (patch.time != null && /^\d{2}:\d{2}/.test(String(patch.time))) {
		next.time = String(patch.time).slice(0, 5);
	}
	return next;
}

/**
 * The engine's refusal field path ("schedule.weekday") mapped onto the
 * editor's control — the refused field renders the refusal AT that
 * control; an unmapped path rides the section.
 * @returns {string | null} the control's field name, or null
 */
export function refusalFieldOf(field) {
	const paths = { "schedule.at": "at", "schedule.hours": "hours", "schedule.time": "time", "schedule.weekday": "weekday", "schedule.ordinal": "ordinal" };
	return (field != null && Object.prototype.hasOwnProperty.call(paths, field)) ? paths[field] : null;
}

/**
 * The preview's copy: the engine's own plain-language readback, plus —
 * for a recurring class — the concrete next occurrence rendered in the
 * job's zone (the stored stamp is the truth; this reads it back, never
 * recomputes). A one-time readback already carries its date.
 * @returns {string | null} the "Next run:" line, or null while nothing resolves
 */
export function previewCopy(preview, { timezone = null } = {}) {
	if (!preview || typeof preview !== "object") return null;
	const readback = typeof preview.readback === "string" && preview.readback ? preview.readback : null;
	if (!readback) return null;
	if (preview.spec?.class === "once" || typeof preview.nextRunAt !== "string" || !preview.nextRunAt) return readback;
	const at = new Date(preview.nextRunAt);
	if (Number.isNaN(at.getTime())) return readback;
	const zone = typeof timezone === "string" && timezone ? timezone : (typeof preview.tz === "string" && preview.tz ? preview.tz : "UTC");
	const stamp = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(at);
	return `${readback} — ${stamp}`;
}

/** The timezone options of record: the device's own Intl zone list — the
 * user-settings timezone controller's seam (agent.jsx) — with a stored
 * zone the list lacks (a legacy alias the hub still resolves) riding in
 * front. Nothing invented client-side: a zone the hub refuses is the
 * hub's own refusal. */
export function zoneOptions(browserZone = null, storedZone = null) {
	let zones = [];
	try {
		zones = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [];
	} catch {
		zones = [];
	}
	const head = [storedZone, browserZone]
		.filter((zone) => typeof zone === "string" && zone)
		.filter((zone) => !zones.includes(zone));
	return [...head, ...zones];
}

/** The delivery draft from a stored job's delivery config — the two
 * independent switches of record (notify + recipients, channel +
 * destination), the same shape the Automations builder edits. */
export function deliveryDraftOfDelivery(delivery) {
	const notify = delivery && typeof delivery === "object" ? delivery.notify : null;
	const channel = delivery && typeof delivery === "object" ? delivery.channel : null;
	const destination = channel && typeof channel === "object" && typeof channel.destination === "string" ? channel.destination : null;
	return {
		notifyEnabled: Boolean(notify && notify.enabled === true),
		notifyRecipients: Array.isArray(notify?.recipients) ? notify.recipients : [],
		notifyNames: [],
		channelEnabled: Boolean(channel && channel.enabled === true),
		channelDestination: destination && destination !== "timeline" ? "group" : "timeline",
		channelGroupId: destination && destination !== "timeline" ? destination : "",
	};
}

/** A fresh delivery draft: both switches off — the job still runs and
 * logs its work (run history is the contract, not delivery). */
export function deliveryDraftEmpty() {
	return deliveryDraftOfDelivery(null);
}
