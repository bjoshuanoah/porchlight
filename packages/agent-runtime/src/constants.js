// constants.js — provider classes of the engine's compute family
// (PORCH-I-009 TS 1; consumed by the runtime's inference seam, PORCH-147).
// PORCH-305 (the December 2026 rework, Brian): the family carries the third
// wave of record — "connected-oauth", the Big-3 connected providers (OpenAI
// Codex local-systems OAuth class, Anthropic, xAI Grok). The owner
// authenticates the hub through each provider's OAuth flow; tokens ride the
// hub's secrets handling as refs, never profile or endpoint text.
export const PROVIDER_CLASSES = Object.freeze(["native-mlx", "openai-spec", "local-server", "connected-oauth"]);
