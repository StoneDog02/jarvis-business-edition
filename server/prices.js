// What Jarvis's paid services cost, for its own spending estimate (Step 4b, AC-44 to AC-46).
// These are estimates: Anthropic, ElevenLabs and Deepgram bill from their own counts.
//
// Claude: the official price list, https://platform.claude.com/docs/en/about-claude/pricing,
// checked 2026-12-18. US dollars per million tokens. Jarvis's prompt cache is the 5-minute one
// (cache_control "ephemeral"), so cache writes use the 5-minute price.
export const CLAUDE_PRICES_CHECKED = '2026-12-18';

export const CLAUDE_PRICES = {
  // Haiku 5.5 is priced by prompt length: a call whose prompt (input + cache reads + cache writes)
  // is over 100,000 tokens pays the higher prices for that whole call.
  'claude-haiku-5-5': { input: 0.10, cacheWrite: 0.125, cacheRead: 0.01, output: 0.50,
    long: { over: 100_000, input: 0.50, cacheWrite: 0.625, cacheRead: 0.05, output: 2.50 } },
  'claude-sonnet-5-5': { input: 2, cacheWrite: 2.50, cacheRead: 0.10, output: 10 },
  'claude-opus-5-5': { input: 4, cacheWrite: 5, cacheRead: 0.20, output: 20 },
  // Not chosen by Jarvis, but the server-side fallback (refusals) can answer on these.
  'claude-sonnet-5': { input: 2, cacheWrite: 2.50, cacheRead: 0.20, output: 10 },
  'claude-opus-5': { input: 5, cacheWrite: 6.25, cacheRead: 0.50, output: 25 },
};
// Any other model id (a new name in .env, say): counted at the dearest price above, so the
// estimate errs on the side of stopping early rather than late.
export const UNKNOWN_MODEL_PRICE = CLAUDE_PRICES['claude-opus-5'];

// The voice services' prices depend on the owner's plan, so these are only defaults he can change in
// Settings. Checked 2026-12-18 on the public price pages:
// - ElevenLabs (https://elevenlabs.io/pricing/api): Flash / Turbo voices, $0.04 per 1,000 characters.
//   Jarvis uses eleven_flash_v2_5 by default.
// - Deepgram (https://deepgram.com/pricing): Flux English streaming, $0.0065 per minute
//   (pay as you go; Deepgram marks it as promotional pricing).
export const VOICE_PRICES_CHECKED = '2026-12-18';
export const DEFAULT_VOICE_PER_1K_CHARS = 0.04;
export const DEFAULT_LISTEN_PER_MINUTE = 0.0065;
// - Fish Audio (docs.fish.audio pricing, checked 2026-12-21): s3-pro $15 per million UTF-8 bytes
//   of text; s3-pro-free costs nothing (fair-use limits).
export const FISH_PER_1M_BYTES = 15;

/** The prices for one Claude call: by model, and for Haiku 5.5 by how long the prompt was. */
export function claudePrice(model, promptTokens = 0) {
  const p = CLAUDE_PRICES[model] || UNKNOWN_MODEL_PRICE;
  return p.long && promptTokens > p.long.over ? p.long : p;
}

/**
 * Dollars for one Claude call, from the API's usage numbers. `input_tokens` counts only the
 * uncached part of the prompt; cache reads and writes are counted (and priced) separately.
 */
export function claudeCost(model, usage = {}) {
  const n = (k) => (Number.isFinite(usage?.[k]) && usage[k] > 0 ? usage[k] : 0);
  const input = n('input_tokens'), read = n('cache_read_input_tokens'), write = n('cache_creation_input_tokens'), output = n('output_tokens');
  const p = claudePrice(model, input + read + write);
  return (input * p.input + read * p.cacheRead + write * p.cacheWrite + output * p.output) / 1e6;
}

/** Dollars for speaking `chars` characters with ElevenLabs. */
export const voiceCost = (chars, per1k = DEFAULT_VOICE_PER_1K_CHARS) => (Math.max(0, chars) / 1000) * per1k;
/** Dollars for speaking `bytes` of text with Fish Audio's paid model. */
export const fishCost = (bytes) => (Math.max(0, bytes) / 1e6) * FISH_PER_1M_BYTES;
/** Dollars for streaming `seconds` of audio to Deepgram. */
export const listenCost = (seconds, perMinute = DEFAULT_LISTEN_PER_MINUTE) => (Math.max(0, seconds) / 60) * perMinute;
