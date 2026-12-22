// Reads Jarvis's settings from environment variables (loaded from projects/jarvis/.env).
// Key *values* never leave this process: only "present / missing" is ever reported.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Business Edition keeps everything it stores in business-data/ (ignored by git), so it never
// reads, mixes with or deletes anything in data/ (the personal edition's folder on the same Mac).
export const DATA_DIR_NAME = 'business-data';
export const DATA_DIR = path.join(PROJECT_DIR, DATA_DIR_NAME);

function clean(value) {
  const v = (value || '').trim();
  // Treat obvious placeholders as "not set" so the setup screen can say so.
  if (!v || /^(your[-_ ]?key|paste|xxx|changeme)/i.test(v)) return '';
  return v;
}

// Defaults chosen for quick, natural voice replies. All can be changed in .env.
export const DEFAULTS = {
  // 8766, so the Business Edition can run beside the personal edition (8765) on the same Mac.
  port: 8766,
  // The owner chose speed for talking (2026-11-15): Claude Haiku 5.5 with thinking switched off.
  // JARVIS_MODEL=claude-opus-5-5 in .env switches back; the request adapts (server/brain.js).
  model: 'claude-haiku-5-5',
  // Low effort: short, quick replies (AC-3). Thinking can only be off at low/medium/high.
  effort: 'low',
  // Plenty for a short spoken reply (and for thinking, on models that keep it on).
  maxTokens: 8000,
  // ElevenLabs: fast model with ~100 ms median latency and the lower per-character price.
  elevenModel: 'eleven_flash_v2_5',
  // "George", one of ElevenLabs' ready-made voices (calm, warm). The owner can pick another.
  elevenVoiceId: 'JBFqnCBsd6RMkjVDRZzb',
  // Deepgram Flux listening (approved 2026-11-17): patient with thinking pauses. Flux's own
  // defaults are 0.7 and 5000 ms; Deepgram suggests higher values for people who pause a lot.
  eotThreshold: 0.8,
  eotTimeoutMs: 6000,
};

/** A number from .env, or the default when it is missing or outside the allowed range. */
function numberIn(value, min, max, fallback) {
  const n = Number(String(value ?? '').trim());
  return String(value ?? '').trim() !== '' && Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

// The talking models the owner can pick in the window (AC-55). Only these ids are ever accepted
// from the browser; anything else falls back to the .env / default model.
export const MODEL_CHOICES = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];

export function readConfig(env = process.env) {
  const port = Number.parseInt(env.JARVIS_PORT, 10);
  const maxTokens = Number.parseInt(env.JARVIS_MAX_TOKENS, 10);
  return {
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : DEFAULTS.port,
    anthropicKey: clean(env.ANTHROPIC_API_KEY),
    model: clean(env.JARVIS_MODEL) || DEFAULTS.model,
    effort: ['low', 'medium', 'high', 'xhigh', 'max'].includes(clean(env.JARVIS_EFFORT))
      ? clean(env.JARVIS_EFFORT) : DEFAULTS.effort,
    maxTokens: Number.isFinite(maxTokens) && maxTokens >= 1024 ? maxTokens : DEFAULTS.maxTokens,
    elevenKey: clean(env.ELEVENLABS_API_KEY),
    elevenVoiceId: clean(env.ELEVENLABS_VOICE_ID) || DEFAULTS.elevenVoiceId,
    elevenModel: clean(env.ELEVENLABS_MODEL) || DEFAULTS.elevenModel,
    fishKey: clean(env.FISH_API_KEY),
    deepgramKey: clean(env.DEEPGRAM_API_KEY),
    eotThreshold: numberIn(env.JARVIS_EOT_THRESHOLD, 0.5, 1, DEFAULTS.eotThreshold),
    eotTimeoutMs: Math.round(numberIn(env.JARVIS_EOT_TIMEOUT_MS, 500, 60000, DEFAULTS.eotTimeoutMs)),
    openBrowser: env.JARVIS_NO_BROWSER !== '1',
    // Where the Google Workspace command-line tool is ('' = ~/.local/bin/gws, then the PATH).
    gwsPath: clean(env.GWS_PATH),
    // gws's own settings, honoured when they are in .env (gws itself no longer reads that file for us).
    gwsConfigDir: clean(env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR),
    gwsKeyring: clean(env.GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND),
  };
}

// ---- Business Edition (Feature 9): the "Want help setting this up for your business?" link.
// Not secret, so it lives in business-edition.json beside the code, not in .env. Only an https
// address is used; anything else hides the link.
export const PLACEHOLDER_HELP_URL = 'https://example.com/replace-with-your-website';
export function readHelpUrl(file = path.join(PROJECT_DIR, 'business-edition.json')) {
  try {
    const url = String(JSON.parse(fs.readFileSync(file, 'utf8')).helpUrl || '').trim();
    return /^https:\/\/[^\s"'<>]+$/.test(url) ? url : '';
  } catch { return ''; }
}
