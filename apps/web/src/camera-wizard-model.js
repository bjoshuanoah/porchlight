// PORCH-171: the camera bring-up wizard's pure view model — the stage of
// record the deep link resumes at (derived from the hub's actual state:
// engine paired → storage answered → first camera landed), the three
// steps' family-language copy, and the earned failure states. All copy
// lives here and stays family-read: the familyVocabularyOk rule is the
// sweep's of record, the same discipline as engine-model.js. No DOM, no
// React — the tests run these functions directly.
//
// Consuming contract (PORCH-I-008 TS 2): the wizard CONSUMES the engine
// pairing flow (PORCH-170), the validated storage setup question with its
// write-test (PORCH-136), and the discovery-first camera onboarding
// (PORCH-160/137) — it reimplements none of them. Resumability, earned
// failure states, and the family-copy sweep are contract clauses.
import { familyVocabularyOk, pairErrorModel, scanListModel } from "./engine-model.js";

export { familyVocabularyOk };

/** The wizard's three steps of record, in order. */
export const WIZARD_STEPS = ["engine", "storage", "cameras"];

export const STEP_TITLES = {
  engine: "Connect the camera engine",
  storage: "Choose where recordings are saved",
  cameras: "Add your first camera",
};

/**
 * The stage of record from the hub's actual state — the wizard resumes at
 * the same step on every open, deep link or banner (PORCH-I-008 TS 2:
 * resumability derives from state of record; confirmed work is never
 * re-asked). A degraded engine re-opens the engine step: the connection
 * exists but the engine isn't answering, so the honest next step is the
 * repair copy there — never a fake forward.
 * @param {{
 *   engine?: { state?: string } | null,
 *   storage?: { configured?: boolean } | null,
 *   cameras?: number | null,
 * }} state — the hub's reads: engine status, storage status, camera count.
 */
export function wizardStageModel({ engine, storage, cameras } = {}) {
  const engineState = String(engine?.state ?? "unpaired");
  if (engineState !== "connected") return { step: "engine", engineDegraded: engineState === "degraded" };
  if (storage?.configured !== true) return { step: "storage", engineDegraded: false };
  if (!(Number(cameras) > 0)) return { step: "cameras", engineDegraded: false };
  return { step: "done", engineDegraded: false };
}

/**
 * The unpaired banner's wizard door copy (ac-1): the fail-closed state
 * keeps its explanation and gains the one primary action — the wizard.
 */
export function wizardEntryModel() {
  return {
    actionLabel: "Set up your cameras",
    reasonSuffix: "The bring-up wizard walks you through it — three short steps, in plain language, nothing technical asked of you.",
  };
}

/** The per-step header copy; each step names its state before anything loads. */
export function stepIntroModel(step) {
  if (step === "engine") {
    return {
      title: STEP_TITLES.engine,
      body: "Every camera on this page — the live view, the recordings, the activity — gathers through the camera engine. Connect it to this home from here.",
    };
  }
  if (step === "storage") {
    return {
      title: STEP_TITLES.storage,
      body: "Video needs a spot to be saved to. Name a spot on this hub or a connected drive — Porchlight tests it can actually take video before saving anything.",
    };
  }
  return {
    title: STEP_TITLES.cameras,
    body: "Porchlight scans the home network for cameras and proposes what it finds — you confirm what joins, one camera at a time. Nothing joins without you.",
  };
}

/**
 * The storage step's status line: what the hub holds right now, in family
 * language. A raw saved spot is never echoed — the state is named, not the
 * path (family-copy law).
 */
export function storageStatusLine(storage) {
  if (storage?.configured === true) {
    return "An answer is already saved — recordings are saving to it. You can change it below.";
  }
  return "No answer saved yet — this is the missing piece before recordings can start.";
}

/** The write-test's verdict, family-read: the hub's reason verbatim where it's family-safe. */
export function storageTestResultModel(result) {
  if (result?.ok === true) {
    return { ok: true, copy: "Works — this spot can take video." };
  }
  return {
    ok: false,
    copy: wizardRefusalCopy(result?.reason, "That spot didn't pass the test — pick a different spot and try again."),
  };
}

/**
 * The storage answer saving's verdict — the same treatment for a refused
 * save (ac-3: plain language; ac-4: the state verbatim from the hub, with
 * the one next action).
 */
export function storageSaveResultModel({ ok, message } = {}) {
  if (ok) {
    return { ok: true, copy: "Saved. Recordings will live there from now on." };
  }
  return {
    ok: false,
    copy: wizardRefusalCopy(message, "The save didn't go through — check the spots and try again."),
  };
}

/**
 * Every wizard refusal reads through this one guard: the hub's own words
 * render verbatim when they're family-safe; anything else falls back to
 * the step's earned copy (family-copy law — the wire's raw detail never
 * reaches the viewport).
 */
export function wizardRefusalCopy(message, fallback) {
  const text = typeof message === "string" ? message.trim() : "";
  if (text && familyVocabularyOk(text)) return text;
  return fallback;
}

/**
 * The engine step's refusal — PORCH-170's earned copy, consumed (never
 * rewritten here): the pairing refusals ride pairErrorModel of record.
 */
export function enginePairRefusalCopy(code) {
  return pairErrorModel(code).copy;
}

/** The engine scan's rows and empty copy — scanListModel of record, consumed. */
export function engineScanModel({ scan } = {}) {
  return scanListModel({ scan });
}

/** The camera scan failure classes, family-read (ac-4). */
export function cameraScanFailureModel(message) {
  return {
    copy: wizardRefusalCopy(message, "The scan couldn't run — make sure the camera is powered on and joined to this home's network, then scan again."),
  };
}

/** A refused camera confirm — the hub's verdict verbatim (family-guarded). */
export function cameraConfirmFailureModel(message) {
  return {
    copy: wizardRefusalCopy(message, "That camera didn't join — check it, then confirm again."),
  };
}

/**
 * The wizard's completion: cameras are live on the surface, no help page,
 * the deep link's work is done (ac-2).
 */
export function wizardCompleteModel() {
  return {
    title: "Your cameras are live",
    body: "They appear on the Cameras page — the live view, the recordings, and the activity as it comes in. You can add more cameras anytime with Add camera.",
    actionLabel: "See your cameras",
  };
}
