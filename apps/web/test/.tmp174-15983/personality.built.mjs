// src/agent.jsx
import React2, { useEffect as useEffect2, useRef as useRef2, useState as useState2 } from "react";
import {
  Alert as Alert2,
  Box,
  Button as Button2,
  Dialog as Dialog2,
  DialogActions as DialogActions2,
  DialogContent as DialogContent2,
  DialogTitle as DialogTitle2,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack as Stack2,
  Switch,
  TextField as TextField2,
  Typography as Typography2
} from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import RefreshOutlined from "@mui/icons-material/RefreshOutlined";

// src/picker.jsx
import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ListItemText,
  Stack,
  TextField,
  Typography
} from "@mui/material";
import { jsx, jsxs } from "react/jsx-runtime";

// src/agent-conversation.js
var PERSONALITY_DRAFT_OPEN = "PERSONALITY-DRAFT-BEGINS";
var PERSONALITY_DRAFT_CLOSE = "PERSONALITY-DRAFT-ENDS";
function personalityDraftOf(text) {
  if (typeof text !== "string") return null;
  const spans = [...text.matchAll(new RegExp(`${PERSONALITY_DRAFT_OPEN}([\\s\\S]*?)${PERSONALITY_DRAFT_CLOSE}`, "g"))];
  const last = spans.at(-1)?.[1];
  return last ? last.trim() : null;
}
function stripPersonalityDrafts(text) {
  if (typeof text !== "string") return text;
  return text.replace(new RegExp(`${PERSONALITY_DRAFT_OPEN}[\\s\\S]*?${PERSONALITY_DRAFT_CLOSE}`, "g"), "").replace(new RegExp(`${PERSONALITY_DRAFT_OPEN}|${PERSONALITY_DRAFT_CLOSE}`, "g"), "").trim();
}
function toolRefusalCopy(entry) {
  if (entry?.role !== "tool" || typeof entry?.text !== "string") return null;
  try {
    const outcome = JSON.parse(entry.text);
    if (outcome?.ok === false && typeof outcome.error === "string" && outcome.error.length > 0) return outcome.error;
  } catch {
  }
  return null;
}

// src/stale-recovery.js
var STALE_RECOVERY_MAX_ATTEMPTS = 3;

// src/agent-model.js
function providerClassLabel(providerClass) {
  const labels = {
    "native-mlx": "Native on-device (MLX)",
    "openai-spec": "OpenAI-spec endpoint",
    "local-server": "Ollama-class server (local or Ollama Cloud)"
  };
  return labels[providerClass] ?? String(providerClass ?? "Unknown class");
}
function memberStateCopy(view) {
  const v = view ?? {};
  const state = v.state ?? "unavailable";
  if (state === "running") {
    return {
      tone: "success",
      line: `Running ${v.model?.modelId} \u2014 ${providerClassLabel(v.model?.providerClass)}`,
      reason: null
    };
  }
  if (state === "degraded") {
    return {
      tone: "warning",
      line: v.model?.modelId ? `Degraded \u2014 ${providerClassLabel(v.model?.providerClass)} could not answer` : "Degraded \u2014 the assigned profile's provider could not answer",
      reason: v.reason ?? null
    };
  }
  if (state === "parental-blocked") {
    return {
      tone: "info",
      line: "Family settings choose this agent's model",
      reason: v.reason ?? "Your family settings do not include this model profile."
    };
  }
  if (state === "unassigned") {
    return {
      tone: "info",
      line: "No model assigned yet",
      reason: v.reason ?? "No model profile is assigned \u2014 there is no silent default model."
    };
  }
  return {
    tone: "warning",
    line: "This agent's model is not available right now",
    reason: v.reason ?? null
  };
}

// src/agent.jsx
import { Fragment, jsx as jsx2, jsxs as jsxs2 } from "react/jsx-runtime";
var messageOf = (error) => error?.message || "That did not work. Please try again.";
var surface = { p: 2, mb: 1.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" };
function PersonalityDraftCard({ draft, saved = false, busy = false, agentName = "Your agent", onConfirm }) {
  return /* @__PURE__ */ jsxs2(Paper, { elevation: 0, sx: { p: 1.5, mt: 0.5, borderRadius: 3, bgcolor: "var(--porch-surface)", border: "1px solid", borderColor: "var(--porch-border)" }, children: [
    /* @__PURE__ */ jsxs2(Typography2, { variant: "body2", sx: { fontWeight: 600 }, children: [
      "Here's the personality ",
      agentName,
      " heard from you"
    ] }),
    /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { whiteSpace: "pre-wrap", mt: 0.5 }, children: draft }),
    saved ? /* @__PURE__ */ jsx2(Typography2, { variant: "caption", sx: { color: "text.muted", display: "block", mt: 1 }, children: "Saved \u2014 live from your next exchange, everywhere your agent talks." }) : /* @__PURE__ */ jsxs2(Stack2, { direction: "row", spacing: 1, sx: { alignItems: "center", mt: 1 }, children: [
      /* @__PURE__ */ jsx2(Button2, { size: "small", variant: "contained", disabled: busy, onClick: onConfirm, children: "Confirm this" }),
      /* @__PURE__ */ jsx2(Typography2, { variant: "caption", sx: { color: "text.muted" }, children: "Confirming applies it live \u2014 nothing restarts." })
    ] })
  ] });
}
function ConversationPane({ agent, model, conversation, streamState, degraded, sendBusy = false, onSend, onLoadEarlier, onRename, topicRemembered = null, onRemember = null, onSetDown = null, memoryBusy = false, personalitySaved = null, onConfirmPersonality = null, personalityConfirmBusy = false }) {
  const [draft, setDraft] = useState2("");
  const [renaming, setRenaming] = useState2(false);
  const [labelDraft, setLabelDraft] = useState2("");
  const [renameBusy, setRenameBusy] = useState2(false);
  const rows = conversation?.entries ?? [];
  const pendings = (conversation?.pendingOrder ?? []).filter((turnId) => typeof conversation?.pending?.[turnId] === "string" && conversation.pending[turnId] !== "").map((turnId) => ({ turnId, text: conversation.pending[turnId] }));
  const outaged = Boolean(streamState?.established === true && streamState?.connected === false && Number(streamState?.attempts ?? 0) >= STALE_RECOVERY_MAX_ATTEMPTS);
  const rearming = Boolean(streamState?.connected === false && !outaged);
  const degradedCopy = degraded ? memberStateCopy({ state: "degraded", reason: degraded.message || "Your agent's provider could not answer this time." }) : null;
  const provenanceOf = (row) => {
    if (row?.provenance?.modelId) return `${row.provenance.modelId} \xB7 ${providerClassLabel(row.provenance.providerClass)}`;
    const modelView = model?.model;
    if (!modelView) return null;
    return `${[modelView.name, modelView.modelId].filter(Boolean).join(" ")} \xB7 ${providerClassLabel(modelView.providerClass)}`;
  };
  const submit = (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend?.(text);
    setDraft("");
  };
  const startRename = () => {
    setLabelDraft(conversation?.label ?? "");
    setRenaming(true);
  };
  const saveRename = async () => {
    if (!labelDraft.trim()) return;
    setRenameBusy(true);
    try {
      await onRename?.(labelDraft.trim());
      setRenaming(false);
    } finally {
      setRenameBusy(false);
    }
  };
  const draftRow = [...rows].reverse().find((row) => row.entry.role === "agent" && personalityDraftOf(row.entry.text)) ?? null;
  const openDraft = draftRow ? draftRow.entry.text : null;
  const openDraftText = openDraft ? personalityDraftOf(openDraft) : null;
  return /* @__PURE__ */ jsxs2(Box, { sx: { mt: 2 }, children: [
    /* @__PURE__ */ jsxs2(Stack2, { direction: "row", spacing: 1, sx: { alignItems: "center" }, children: [
      /* @__PURE__ */ jsx2(Typography2, { variant: "subtitle2", sx: { fontWeight: 600 }, children: conversation?.label ?? "Conversation" }),
      renaming ? /* @__PURE__ */ jsxs2(Fragment, { children: [
        /* @__PURE__ */ jsx2(
          TextField2,
          {
            size: "small",
            label: "Name this conversation",
            value: labelDraft,
            autoFocus: true,
            onChange: (event) => setLabelDraft(event.target.value),
            sx: { minWidth: 220 }
          }
        ),
        /* @__PURE__ */ jsx2(Button2, { size: "small", variant: "outlined", onClick: () => void saveRename(), disabled: renameBusy || !labelDraft.trim(), children: "Save name" }),
        /* @__PURE__ */ jsx2(Button2, { size: "small", onClick: () => setRenaming(false), disabled: renameBusy, children: "Cancel" })
      ] }) : /* @__PURE__ */ jsx2(Button2, { size: "small", onClick: startRename, sx: { minWidth: 0 }, children: "Rename" }),
      (() => {
        const turns = conversation?.entries ?? [];
        const topic = turns.length ? turns[turns.length - 1]?.entry?.topic ?? "general" : null;
        if (!topic || !onRemember) return null;
        if (topicRemembered && !onSetDown) return null;
        return /* @__PURE__ */ jsx2(
          Button2,
          {
            size: "small",
            sx: { minWidth: 0 },
            disabled: memoryBusy,
            onClick: () => topicRemembered ? onSetDown?.(topic) : onRemember?.(topic),
            children: topicRemembered ? `Set \u201C${topic}\u201D down` : `Remember \u201C${topic}\u201D`
          }
        );
      })()
    ] }),
    rearming && /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { color: "text.muted", mt: 0.5 }, children: "Reconnecting\u2026" }),
    outaged && /* @__PURE__ */ jsxs2(Alert2, { severity: "warning", sx: { mt: 0.5 }, children: [
      /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { fontWeight: 600 }, children: "The conversation stream is unreachable right now" }),
      /* @__PURE__ */ jsx2(Typography2, { variant: "body2", children: "The hub cannot be re-reached from this device yet \u2014 the stream re-arms on its own; sending still works and lands in the record." })
    ] }),
    degradedCopy && /* @__PURE__ */ jsxs2(Alert2, { severity: degradedCopy.tone, sx: { mt: 0.5 }, children: [
      /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { fontWeight: 600 }, children: degradedCopy.line }),
      degradedCopy.reason && /* @__PURE__ */ jsx2(Typography2, { variant: "body2", children: degradedCopy.reason })
    ] }),
    /* @__PURE__ */ jsxs2(Stack2, { spacing: 1, sx: { mt: 1 }, children: [
      conversation?.hasMore && /* @__PURE__ */ jsx2(Button2, { size: "small", onClick: () => void onLoadEarlier?.(), sx: { alignSelf: "center" }, children: "Load earlier messages" }),
      rows.map((row) => row.entry.role === "tool" ? (() => {
        const refusal = toolRefusalCopy(row.entry);
        return refusal ? /* @__PURE__ */ jsxs2(Box, { sx: { alignSelf: "flex-start" }, children: [
          /* @__PURE__ */ jsx2(Typography2, { variant: "caption", sx: { color: "text.muted" }, children: agent?.name ?? "Your agent" }),
          /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { whiteSpace: "pre-wrap", color: "text.secondary" }, children: refusal })
        ] }, row.entry.id) : /* @__PURE__ */ jsx2(Typography2, { variant: "caption", sx: { color: "text.muted" }, children: "Tool used" }, row.entry.id);
      })() : /* @__PURE__ */ jsxs2(Box, { sx: { maxWidth: "85%", alignSelf: row.entry.role === "user" ? "flex-end" : "flex-start" }, children: [
        /* @__PURE__ */ jsx2(Typography2, { variant: "caption", sx: { color: "text.muted" }, children: row.entry.role === "user" ? "You" : agent?.name ?? "Your agent" }),
        /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { whiteSpace: "pre-wrap" }, children: row.entry.role === "agent" ? stripPersonalityDrafts(row.entry.text) : row.entry.text }),
        row.entry.role === "agent" && provenanceOf(row) && /* @__PURE__ */ jsxs2(Typography2, { variant: "caption", sx: { color: "text.muted" }, children: [
          "via ",
          provenanceOf(row)
        ] }),
        row.entry.id === draftRow?.entry?.id && openDraftText && /* @__PURE__ */ jsx2(
          PersonalityDraftCard,
          {
            draft: openDraftText,
            saved: personalitySaved === openDraftText,
            busy: personalityConfirmBusy,
            agentName: agent?.name ?? "Your agent",
            onConfirm: () => onConfirmPersonality?.(openDraftText)
          }
        )
      ] }, row.entry.id)),
      pendings.map((turn) => /* @__PURE__ */ jsxs2(Box, { role: "status", sx: { maxWidth: "85%", alignSelf: "flex-start" }, children: [
        /* @__PURE__ */ jsx2(Typography2, { variant: "caption", sx: { color: "text.muted" }, children: agent?.name ?? "Your agent" }),
        /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { whiteSpace: "pre-wrap" }, children: stripPersonalityDrafts(turn.text) })
      ] }, turn.turnId)),
      !rows.length && !pendings.length && /* @__PURE__ */ jsxs2(Typography2, { variant: "body2", sx: { color: "text.muted" }, children: [
        "Your conversation with ",
        agent?.name ?? "your agent",
        " opens here \u2014 the history is your agent's own memory of record."
      ] })
    ] }),
    /* @__PURE__ */ jsx2(Box, { component: "form", onSubmit: submit, sx: { mt: 1.5 }, children: /* @__PURE__ */ jsxs2(Stack2, { direction: "row", spacing: 1, sx: { alignItems: "center" }, children: [
      /* @__PURE__ */ jsx2(
        TextField2,
        {
          size: "small",
          fullWidth: true,
          label: `Message ${agent?.name ?? "your agent"}`,
          value: draft,
          onChange: (event) => setDraft(event.target.value)
        }
      ),
      /* @__PURE__ */ jsx2(Button2, { type: "submit", variant: "contained", disabled: sendBusy || !draft.trim(), children: "Send" })
    ] }) })
  ] });
}
function PersonalityEditor({ actions, navigate, initial = null }) {
  const [view, setView] = useState2(initial ? initial : void 0);
  const [description, setDescription] = useState2(initial?.personality?.description ?? "");
  const [guidance, setGuidance] = useState2((initial?.personality?.guidance ?? []).join("\n"));
  const [busy, setBusy] = useState2(false);
  const [error, setError] = useState2("");
  const [savedVersion, setSavedVersion] = useState2(null);
  const [readError, setReadError] = useState2("");
  useEffect2(() => {
    if (typeof actions?.loadPersonality !== "function") {
      setView({ personality: { description: null, guidance: [], version: 0, updatedAt: null } });
      return void 0;
    }
    let stale = false;
    void (async () => {
      try {
        const read = await actions.loadPersonality();
        if (stale) return;
        setView(read);
        setDescription(read?.personality?.description ?? "");
        setGuidance((read?.personality?.guidance ?? []).join("\n"));
      } catch (failure) {
        if (stale) return;
        setView({ personality: { description: null, guidance: [], version: 0, updatedAt: null } });
        setReadError(messageOf(failure));
      }
    })();
    return () => {
      stale = true;
    };
  }, [actions?.loadPersonality]);
  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await actions.savePersonality({
        description,
        guidance: guidance.split("\n").map((line) => line.trim()).filter(Boolean)
      });
      setView(result);
      setSavedVersion(result?.personality?.version ?? null);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };
  if (view === void 0) {
    return /* @__PURE__ */ jsxs2(Paper, { elevation: 0, sx: surface, children: [
      /* @__PURE__ */ jsx2(Typography2, { variant: "h6", gutterBottom: true, children: "Agent personality" }),
      /* @__PURE__ */ jsx2(Typography2, { variant: "body2", sx: { color: "text.secondary" }, children: "Reading your agent's personality\u2026" })
    ] });
  }
  const notShaped = !view?.personality?.description;
  return /* @__PURE__ */ jsxs2(Paper, { elevation: 0, sx: surface, children: [
    /* @__PURE__ */ jsx2(Typography2, { variant: "h6", gutterBottom: true, children: "Agent personality" }),
    notShaped && /* @__PURE__ */ jsxs2(Typography2, { variant: "body2", sx: { color: "text.secondary" }, children: [
      "Not shaped yet \u2014 ",
      navigate ? "open your agent and ask for help, or write it here in plain words." : "write it here in plain words."
    ] }),
    readError && /* @__PURE__ */ jsx2(Alert2, { severity: "warning", sx: { mt: 1 }, children: readError }),
    /* @__PURE__ */ jsxs2(Box, { component: "form", onSubmit: save, sx: { mt: 1.5 }, children: [
      /* @__PURE__ */ jsx2(
        TextField2,
        {
          fullWidth: true,
          multiline: true,
          minRows: 4,
          label: "How your agent talks \u2014 the plain description",
          value: description,
          onChange: (event) => setDescription(event.target.value)
        }
      ),
      /* @__PURE__ */ jsx2(
        TextField2,
        {
          fullWidth: true,
          multiline: true,
          minRows: 2,
          label: "Standing wishes \u2014 one per line",
          sx: { mt: 1.5 },
          value: guidance,
          onChange: (event) => setGuidance(event.target.value)
        }
      ),
      /* @__PURE__ */ jsxs2(Stack2, { direction: "row", spacing: 1, sx: { mt: 1.5, alignItems: "center" }, children: [
        /* @__PURE__ */ jsx2(Button2, { type: "submit", variant: "contained", disabled: busy || !String(description).trim(), children: "Save personality" }),
        navigate && typeof navigate === "function" && /* @__PURE__ */ jsx2(Button2, { variant: "outlined", onClick: () => navigate("/agent"), children: "Help me define my agent's personality" })
      ] }),
      error && /* @__PURE__ */ jsx2(Alert2, { severity: "warning", sx: { mt: 1.5 }, children: error }),
      /* @__PURE__ */ jsx2(Typography2, { variant: "caption", sx: { color: "text.muted", display: "block", mt: 1.5 }, children: savedVersion ? `Saved \u2014 live from your next exchange, everywhere your agent talks (instance ${savedVersion}).` : "Saving applies it live from your agent's next exchange \u2014 nothing restarts." })
    ] })
  ] });
}
export {
  ConversationPane,
  PersonalityDraftCard,
  PersonalityEditor
};
