// PORCH-215 (PORCH-I-012 TS 6, the Dec 15, 2026 title laws): the
// machinery-vocabulary and positional-ghost classifier of record. Titles
// are content, never machinery — the write seams refuse a matching
// candidate and the render seams present the neutral placeholder instead.

import { test } from "node:test";
import assert from "node:assert/strict";

import { isMachineryTitle, isMachineryVocabulary } from "../src/title-hygiene.js";

test("the machinery-vocabulary class of record refuses: the setup exemplar, the wake's machinery names", () => {
	// The regression exemplar of record ("PERSONALITY SETUP AND TESTING").
	assert.equal(isMachineryTitle("Personality Setup and Testing"), true);
	assert.equal(isMachineryTitle("PERSONALITY SETUP AND TESTING"), true);
	assert.equal(isMachineryTitle("personality setup"), true);
	// Flow labels, the wake's envelope vocabulary, trigger machinery.
	assert.equal(isMachineryTitle("Setup & Testing"), true);
	assert.equal(isMachineryTitle("Todo Review"), true);
	assert.equal(isMachineryTitle("TODO_REVIEW"), true);
	assert.equal(isMachineryTitle("Heartbeat wake"), true);
	assert.equal(isMachineryTitle("Trigger envelope turn"), true);
});

test("the positional-ghost class of record refuses: structure phrases, never subjects", () => {
	// The regression exemplar of record ("later in this conversation").
	assert.equal(isMachineryTitle("Later in this conversation"), true);
	assert.equal(isMachineryTitle("later in this conversation"), true);
	assert.equal(isMachineryTitle("In this conversation"), true);
	assert.equal(isMachineryTitle("mentioned in this chat"), true);
	assert.equal(isMachineryTitle("covered in this topic"), true);
	assert.equal(isMachineryTitle("raised in this thread"), true);
});

test("content-derived titles pass — any real subject, including the member's own words", () => {
	assert.equal(isMachineryTitle("Porch lights plan"), false);
	assert.equal(isMachineryTitle("Weekend plans"), false);
	assert.equal(isMachineryTitle("Thermostat schedule"), false);
	assert.equal(isMachineryTitle("Lux's personality"), false, "a content title ABOUT the agent's personality is the member's subject, never machinery");
	assert.equal(isMachineryTitle("Defining the family agent"), false);
	assert.equal(isMachineryTitle("what time is it, though?"), false);
	// Non-strings and emptiness are not the machinery class — the caller's
	// own emptiness rules apply.
	assert.equal(isMachineryTitle(null), false);
	assert.equal(isMachineryTitle(undefined), false);
	assert.equal(isMachineryTitle(""), false);
	assert.equal(isMachineryTitle("   "), false);
	assert.equal(isMachineryTitle(42), false);
});

// PORCH-263 (the migration's landed-history composition): the vocabulary
// class alone classifies SESSION content — the positional-ghost phrases are
// title-render refinements, not session machinery, and a member's own
// phrase carrying one is still content.
test("isMachineryVocabulary classifies the vocabulary class alone, without the positional-ghost class", () => {
	assert.equal(isMachineryVocabulary("PERSONALITY SETUP AND TESTING"), true, "the setup-flow exemplar rides the vocabulary class");
	assert.equal(isMachineryVocabulary("Todo review"), true);
	assert.equal(isMachineryVocabulary("Trigger envelope"), true);
	assert.equal(isMachineryVocabulary("Later in this conversation"), false, "the positional-ghost class is not session machinery");
	assert.equal(isMachineryVocabulary("in this chat"), false);
	assert.equal(isMachineryVocabulary("Mentioned in this topic"), false);
	assert.equal(isMachineryVocabulary("what time is it, though?"), false);
	assert.equal(isMachineryVocabulary(""), false);
	assert.equal(isMachineryVocabulary(null), false);
});
