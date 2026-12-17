// PORCH-203: the Home tab's jobs-engine Automations surface — the pure
// half. The same discipline the member jobs tab rides (agent-jobs.js): no
// socket, no DOM, no React — `node --test` loads it without a loader. Rows
// are the server's own projection fields only (jobId, houseId, kind
// ("scheduled"|"event"), title, instructions, action, schedule {tz, spec,
// readback, nextRunAt}, trigger, delivery, status, active, nextRunAt,
// lastRunAt, …) — nothing invented client-side, no client-side recompute
// of the next run (the hub's scheduler is the ONE computation of record),
// and no client-side re-derivation of the plain-language readback (the
// engine's own schedule.readback is the ONE readback of record).
import { parseScheduleCopy, whenCopy } from "./agent-jobs.js";
import { scheduleSpecOfCopy } from "./jobs-schedule.js";
import { destinationFamily, destinationRef } from "./jobs-editor-model.js";

/** One rule row as the surface renders it. Rows without a renderable id
 * or title are dropped, never guessed into shape. */
export function automationRuleRow(doc) {
  if (!doc || typeof doc.jobId !== "string" || !doc.jobId || typeof doc.title !== "string" || !doc.title) return null;
  if (doc.kind !== "scheduled" && doc.kind !== "event") return null;
  const action = doc.action && typeof doc.action === "object" && !Array.isArray(doc.action)
    ? doc.action
    : (typeof doc.action === "string" && doc.action ? { type: doc.action, payload: null } : null);
  return {
    jobId: doc.jobId,
    houseId: typeof doc.houseId === "string" ? doc.houseId : null,
    kind: doc.kind,
    title: doc.title,
    instructions: typeof doc.instructions === "string" && doc.instructions ? doc.instructions : null,
    action,
    schedule: doc.schedule && typeof doc.schedule === "object" && !Array.isArray(doc.schedule) ? doc.schedule : null,
    scheduleReadback: typeof doc.scheduleReadback === "string" && doc.scheduleReadback ? doc.scheduleReadback : null,
    timezone: typeof doc.timezone === "string" && doc.timezone ? doc.timezone : null,
    trigger: doc.trigger && typeof doc.trigger === "object" && !Array.isArray(doc.trigger) ? doc.trigger : null,
    delivery: doc.delivery && typeof doc.delivery === "object" && !Array.isArray(doc.delivery) ? doc.delivery : null,
    status: typeof doc.status === "string" && doc.status ? doc.status : null,
    active: doc.active === true,
    nextRunAt: typeof doc.nextRunAt === "string" && doc.nextRunAt ? doc.nextRunAt : null,
    lastRunAt: typeof doc.lastRunAt === "string" && doc.lastRunAt ? doc.lastRunAt : null,
    missedAt: typeof doc.missedAt === "string" && doc.missedAt ? doc.missedAt : null,
    consumedAt: typeof doc.consumedAt === "string" ? doc.consumedAt : null,
    createdAt: typeof doc.createdAt === "string" ? doc.createdAt : null,
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
  };
}

/** The list read (GET /automations) as the surface's rows — the server's
 * own `rules` envelope, nothing re-sorted here. */
export function automationRulesFromRead(read) {
  const source = Array.isArray(read?.rules) ? read.rules : [];
  return source.map((doc) => automationRuleRow(doc)).filter(Boolean);
}

/** Any empty shape renders the honest empty state (the never-silent law). */
export function automationsIsEmpty(rows) {
  return (Array.isArray(rows) ? rows : []).length === 0;
}

// ---------------------------------------------------------------------------
// Plain-language copies
// ---------------------------------------------------------------------------

const OP_WORDS = { eq: "is", ne: "is not", gt: "is above", gte: "is at least", lt: "is below", lte: "is at most" };
const CLASS_PHRASES = { vehicle: "a vehicle", person: "a person", animal: "an animal" };
const COMMAND_VERBS = { turn_on: "Turn on", turn_off: "Turn off" };

/** The engine's device-control command ({capability, name}) in plain words. */
export function commandVerbCopy(command) {
  const name = typeof command?.name === "string" ? command.name.trim() : "";
  if (!name) return null;
  return COMMAND_VERBS[name] ?? name.replace(/[._-]+/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** The event trigger's own plain-language descriptor: "When a vehicle shows
 * up on the Guest driveway" / "When the porch light: on is false". A device
 * or camera name resolves through the caller's resolvers — an unresolvable
 * one falls to plain wording, never a did or an id. */
export function triggerCopy(trigger, resolvers = {}) {
  if (!trigger || typeof trigger !== "object" || (trigger.type !== "recognition" && trigger.type !== "device-state")) return null;
  if (trigger.type === "recognition") {
    const phrase = CLASS_PHRASES[trigger.class] ?? `a ${trigger.class}`;
    const refs = Array.isArray(trigger.cameraRefs) ? trigger.cameraRefs.filter((ref) => typeof ref === "string" && ref) : [];
    const names = refs.map((ref) => resolvers.cameraNameOf?.(ref)).filter(Boolean);
    const cams = names.length === 1
      ? `${names[0]} camera`
      : names.length > 1
        ? `${names.join(" and ")} cameras`
        : refs.length === 1 ? "the camera" : `${refs.length} cameras`;
    return `When ${phrase} shows up on ${cams}`;
  }
  const deviceName = resolvers.deviceNameOf?.(trigger.device) || "the device";
  const attribute = typeof trigger.attribute === "string" && trigger.attribute.trim() ? trigger.attribute.trim() : "";
  const condition = trigger.condition && typeof trigger.condition === "object" ? trigger.condition : null;
  if (!condition) return `When ${deviceName}'s ${attribute} changes`;
  const word = OP_WORDS[condition.op] ?? condition.op;
  const value = typeof condition.value === "boolean" ? String(condition.value) : String(condition.value ?? "");
  return `When ${deviceName}'s ${attribute} ${word} ${value}`;
}

/** The "what it does" line: the action's own summary — reminders carry their
 * message, agent-checks name the check, device controls name the control. */
export function actionCopy(rule, resolvers = {}) {
  const action = rule?.action;
  if (!action || typeof action !== "object" || !action.type) return null;
  if (action.type === "reminder") {
    const message = typeof action.payload?.message === "string" && action.payload.message ? action.payload.message : rule.instructions;
    return message ? `Sends a reminder: “${message}”` : "Sends a reminder.";
  }
  if (action.type === "agent-check") {
    return rule.instructions ? `Asks your agent to check: ${rule.instructions}` : "Asks your agent to check something.";
  }
  if (action.type === "device-control") {
    const payload = action.payload && typeof action.payload === "object" ? action.payload : {};
    const deviceName = resolvers.deviceNameOf?.(payload.deviceId) || "the device";
    const verb = commandVerbCopy(payload.command);
    return verb ? `${deviceName} — ${verb}` : `${deviceName} — a device control`;
  }
  return null;
}

/** The delivery summary from the rule's own config: who is notified, where
 * it posts — nothing renders when both switches sit off (a did count, never
 * a did). */
export function deliveryCopy(rule) {
  const delivery = rule?.delivery;
  if (!delivery || typeof delivery !== "object") return null;
  const notify = delivery.notify && typeof delivery.notify === "object" ? delivery.notify : null;
  const channel = delivery.channel && typeof delivery.channel === "object" ? delivery.channel : null;
  const parts = [];
  const recipients = Array.isArray(notify?.recipients) ? notify.recipients : [];
  if (notify?.enabled === true) parts.push(`Sends a notification to ${recipients.length} ${recipients.length === 1 ? "member" : "members"}`);
  if (channel?.enabled === true) {
    const family = destinationFamily(channel.destination);
    parts.push(family === "timeline" ? "Posts to the timeline"
      : family === "conversation" ? "Posts to a conversation"
        : family === "group" ? "Posts to the group"
          : "Posts to a destination");
  }
  return parts.length ? parts.join(" · ") : null;
}

/** The "when" caption line: a scheduled rule rides the drawer's own
 * rendering discipline (the engine's readback + zone + the state of record,
 * "· Paused" for a paused rule — agent-jobs.js whenCopy); an event rule
 * reads its trigger descriptor with the same state suffix. */
export function ruleWhenCopy(rule, resolvers = {}) {
  if (!rule) return "";
  if (rule.kind === "event") {
    const paused = rule.status === "paused" || rule.active !== true ? " · Paused" : "";
    return `${triggerCopy(rule.trigger, resolvers) ?? "Watches for something to happen"}${paused}`;
  }
  return whenCopy(rule);
}

/** One run row as the surface renders it. Rows without a run id drop.
 * The delivery results ride (PORCH-242: a failed channel delivery renders
 * its refusal honestly beside the run — never a silent or faked
 * success). */
export function runRow(doc) {
  if (!doc || typeof doc.runId !== "string" || !doc.runId) return null;
  return {
    runId: doc.runId,
    jobId: doc.jobId ?? null,
    firedAt: typeof doc.firedAt === "string" ? doc.firedAt : null,
    outcome: typeof doc.outcome === "string" && doc.outcome ? doc.outcome : null,
    log: typeof doc.log === "string" && doc.log ? doc.log : null,
    deliveryResults: Array.isArray(doc.deliveryResults)
      ? doc.deliveryResults.filter((row) => row && typeof row === "object")
      : [],
    settledAt: typeof doc.settledAt === "string" ? doc.settledAt : null,
  };
}

/** The plain-language line for one failed delivery row (ac-3's honest
 * face): the switch, the destination when it resolved, and the reason
 * the post or notification never landed. */
export function deliveryFailureCopy(row) {
  if (!row || row.status !== "failed") return null;
  const subject = row.kind === "channel" ? "Channel post"
    : row.kind === "notify" ? "Notification"
      : "Delivery";
  const destination = typeof row.destination === "string" && row.destination ? ` to ${row.destination}` : "";
  const reason = typeof row.error === "string" && row.error.trim() ? `: ${row.error}`
    : typeof row.reason === "string" && row.reason ? `: ${row.reason}` : "";
  return `${subject}${destination} failed${reason}`;
}

/** The run history read (GET …/runs) as the list's rows. */
export function runsFromRead(read) {
  const source = Array.isArray(read?.runs) ? read.runs : [];
  return source.map((doc) => runRow(doc)).filter(Boolean);
}

/** The engine's own verdict, in plain words — the engine's vocabulary is
 * the record (success/failure/skipped-forward); an unsettled run reads
 * honestly as not settled yet. */
export function runOutcomeCopy(outcome) {
  if (outcome === "success") return "Success";
  if (outcome === "failure") return "Failed";
  if (outcome === "skipped-forward") return "Skipped forward";
  return null;
}

// ---------------------------------------------------------------------------
// Live envelopes (the jobs:subscribe family)
// ---------------------------------------------------------------------------

/**
 * One live jobs envelope applied to the surface's rows in place (the same
 * discipline agent-jobs.js's `jobsRowsAfterEnvelope` rides): created and
 * updated merge their rule projection (a new row appends; the row key stays
 * the jobId), removed drops its rule — nothing is re-sorted or recomputed
 * client-side. Envelopes naming another house's rules leave the selected
 * house's rows untouched (the engine fans out every rule a member owns, the
 * surface renders one house); the run envelopes ride no rule projection,
 * the wire half answers them with the list read. Pure.
 * @returns {Array} the rows after the envelope (a new array when it applied)
 */
export function rulesAfterEnvelope(rows, envelope, houseId) {
  const list = Array.isArray(rows) ? rows : [];
  const type = typeof envelope?.type === "string" ? envelope.type : "";
  const merged = typeof envelope?.job === "object" && envelope.job !== null ? automationRuleRow(envelope.job) : null;
  const envelopeHouse = typeof envelope?.houseId === "string" && envelope.houseId ? envelope.houseId : merged?.houseId;
  if (houseId && envelopeHouse !== houseId) return list; // another house's rule never touches this list
  if (type === "jobs.job.removed") {
    const jobId = typeof envelope?.jobId === "string" && envelope.jobId ? envelope.jobId : merged?.jobId;
    if (!jobId) return list;
    return list.filter((row) => row.jobId !== jobId);
  }
  if (!merged || !merged.jobId) return list;
  if (type !== "jobs.job.created" && type !== "jobs.job.updated") return list;
  if (houseId && merged.houseId !== houseId) return list;
  const index = list.findIndex((row) => row.jobId === merged.jobId);
  if (index === -1) return [...list, merged];
  return [...list.slice(0, index), merged, ...list.slice(index + 1)];
}

// ---------------------------------------------------------------------------
// The builder's draft (the dialog's own resting shape, validated client-side)
// ---------------------------------------------------------------------------

/** The value a condition compares against, as the engine reads it: true and
 * false read as booleans, a number as a number, anything else as text. */
function conditionValue(value) {
  const raw = String(value ?? "").trim();
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw !== "" && !Number.isNaN(Number(raw))) return Number(raw);
  return raw;
}

/** The delivery body from the builder's switches — notify on names its
 * recipients, channel on names its destination (the resolved reference of
 * record: the timeline catch-all, "conversation:<id>" for a conversation
 * the member is part of, or a group id), never implicit, ever. Exported
 * for the jobs drawer's editors (PORCH-202's two independent switches ride
 * the ONE serialization). */
export function deliveryBody(draft) {
  const notify = Boolean(draft?.notifyEnabled);
  const channel = Boolean(draft?.channelEnabled);
  const destination = destinationRef(draft?.channelDestination, draft?.channelDestination === "conversation"
    ? draft?.channelConversationId
    : draft?.channelGroupId);
  return {
    notify: { enabled: notify, recipients: notify ? (Array.isArray(draft.notifyRecipients) ? draft.notifyRecipients : []) : [] },
    channel: { enabled: channel, destination: channel ? destination : null },
  };
}

/** The action body: a reminder carries its message (the instructions stand
 * in when the field rests), an agent-check rides the rule's instructions,
 * a device-control names its control in the rule's own house. */
function actionBody(draft, houseId) {
  if (draft.action === "reminder") {
    const message = typeof draft.reminderMessage === "string" && draft.reminderMessage.trim() ? draft.reminderMessage.trim() : null;
    return message ? { type: "reminder", payload: { message } } : "reminder";
  }
  if (draft.action === "device-control") {
    return {
      type: "device-control",
      payload: {
        homeId: houseId,
        deviceId: draft.controlDeviceId,
        command: { capability: draft.controlCapability, name: draft.controlCommand },
      },
    };
  }
  return "agent-check";
}

/** The trigger body for an event rule — recognition names its camera refs
 * and the tracked-object class; device-state names its device, the
 * attribute, and the condition (or none, to fire on any change). */
export function triggerBody(draft) {
  if (draft.triggerKind === "recognition") {
    return {
      type: "recognition",
      cameraRefs: (Array.isArray(draft.cameraRefs) ? draft.cameraRefs : []).filter((ref) => typeof ref === "string" && ref),
      class: draft.triggerClass,
    };
  }
  return {
    type: "device-state",
    device: String(draft.stateDeviceId ?? "").trim(),
    attribute: String(draft.stateAttribute ?? "").trim(),
    ...(draft.stateConditionEnabled
      ? { condition: { op: draft.stateConditionOp, value: conditionValue(draft.stateConditionValue) } }
      : { condition: null }),
  };
}

/** The rule builder's POST body of record: the house rides every write, the
 * schedule rides the browser timezone (the member's device is the zone of
 * record — the drawer's creation seam), an event rule carries its trigger.
 * The typed schedule copy resolves into the structured recurrence spec of
 * record (jobs-schedule.js scheduleSpecOfCopy — the ONE copy⇄spec seam;
 * the builder's refusal gate already refused an unresolvable copy). */
export function buildRuleBody(draft, houseId) {
  const body = {
    houseId,
    kind: draft.kind,
    title: String(draft.title ?? "").trim(),
    instructions: String(draft.instructions ?? "").trim(),
    action: actionBody(draft, houseId),
    delivery: deliveryBody(draft),
  };
  if (draft.kind === "scheduled") {
    body.schedule = scheduleSpecOfCopy(draft.schedule) ?? String(draft.schedule ?? "").trim();
    body.timezone = draft.timezone;
  } else {
    body.trigger = triggerBody(draft);
  }
  return body;
}

/**
 * The builder's validation of record (the same surface the hub's own
 * validation reads — the client refuses before a round trip, the hub
 * refuses authoritatively): a short display title, the instructions, a
 * schedule the hub reads (agent-jobs.js's parseScheduleCopy is the grammar
 * mirror of record), an event rule's trigger, a device-control's control,
 * and the delivery switches' explicit recipients and destination.
 * @returns {string | null} the refusal or null */
export function ruleDraftRefusal(draft = {}) {
  if (typeof draft.title !== "string" || !draft.title.trim()) {
    return "Every rule carries its short, friendly display title (“Lights off after midnight”) — separate from the full instructions.";
  }
  if (typeof draft.instructions !== "string" || !draft.instructions.trim()) {
    return "A rule carries what it does when it fires — the instructions are required.";
  }
  if (draft.kind === "scheduled") {
    if (typeof draft.schedule !== "string" || !parseScheduleCopy(draft.schedule)) {
      return "That schedule is not one this hub reads — say “every 6 hours”, “daily at 23:00”, “weekly at 18:00 on fri”, an ordinal rule (“the fourth Sunday of each month at 23:00”), or a one-time “YYYY-MM-DDTHH:mm”.";
    }
  }
  if (draft.kind === "event") {
    if (draft.triggerKind !== "recognition" && draft.triggerKind !== "device-state") {
      return "An event rule carries its trigger — watch a camera for what shows up, or watch a device attribute change.";
    }
    if (draft.triggerKind === "recognition") {
      const cameras = Array.isArray(draft.cameraRefs) ? draft.cameraRefs.filter(Boolean) : [];
      if (cameras.length === 0 || !(typeof draft.triggerClass === "string" && draft.triggerClass.trim())) {
        return "A camera trigger names at least one camera and what it watches for.";
      }
    }
    if (draft.triggerKind === "device-state" && (!(typeof draft.stateDeviceId === "string" && draft.stateDeviceId.trim()) || !(typeof draft.stateAttribute === "string" && draft.stateAttribute.trim()))) {
      return "A device trigger names its device and the attribute to watch — pick the device and the attribute it reports.";
    }
  }
  if (draft.action === "device-control" && (!(typeof draft.controlDeviceId === "string" && draft.controlDeviceId.trim()) || !(typeof draft.controlCapability === "string" && draft.controlCapability.trim()) || !(typeof draft.controlCommand === "string" && draft.controlCommand.trim()))) {
    return "A device-control rule names its control — pick the device, its capability, and the command to run.";
  }
  if (draft.notifyEnabled && !(Array.isArray(draft.notifyRecipients) && draft.notifyRecipients.length > 0)) {
    return "With notifications on, choose who receives them — no implicit recipients, ever.";
  }
  if (draft.channelEnabled && draft.channelDestination === "conversation" && !(typeof draft.channelConversationId === "string" && draft.channelConversationId.trim())) {
    return "With posting on, name where it lands — pick the conversation the job posts into.";
  }
  if (draft.channelEnabled && draft.channelDestination === "group" && !(typeof draft.channelGroupId === "string" && draft.channelGroupId.trim())) {
    return "With posting on, name where it lands — the timeline or one group.";
  }
  return null;
}

/** The device-control command names the house's devices advertise. */
export const CONTROL_COMMANDS = [
  { value: "turn_on", label: "Turn on" },
  { value: "turn_off", label: "Turn off" },
];

/** The conditions a device-state trigger compares with. */
export const CONDITION_OPS = [
  { value: "eq", label: "equals" },
  { value: "ne", label: "does not equal" },
  { value: "gt", label: "is above" },
  { value: "gte", label: "is at least" },
  { value: "lt", label: "is below" },
  { value: "lte", label: "is at most" },
];

/** The tracked-object classes a recognition trigger watches for. */
export const RECOGNITION_CLASSES = [
  { value: "vehicle", label: "A vehicle" },
  { value: "person", label: "A person" },
  { value: "animal", label: "An animal" },
];
