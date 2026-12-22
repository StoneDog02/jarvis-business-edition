// "Check my setup" (Feature 2): tests each key and connection and says plainly what's wrong.
// Every outside call is passed in, so the tests (and test mode) use stand-ins, never real keys.
// Results carry only a status word and a plain sentence: never a key, never technical text.

import { assistantName } from '../../public/js/identity.js';
import Anthropic from '@anthropic-ai/sdk';
import { modelOptions } from '../brain.js';

export const CHECK_TIMEOUT_MS = 10_000;
// The cheapest model, one token out: about a thousandth of a cent. A free key look-up can't tell
// "no credit" apart from "working", so this tiny request is the only honest check.
export const CREDIT_MODEL = 'claude-haiku-5-5';

/** Map an Anthropic SDK error to a status word. */
export function claudeErrorKind(err) {
  const body = err?.error?.error;
  const msg = String(body?.message || err?.message || '');
  if (err instanceof Anthropic.AuthenticationError) return 'invalid';
  if (/credit balance is too low|purchase credits|billing/i.test(msg)) return 'no-credit';
  if (body?.details?.error_code === 'enforced_spend_limit_reached' || /reached your specified (workspace )?API usage limits/i.test(msg)) return 'limit';
  if (err instanceof Anthropic.PermissionDeniedError) return 'invalid';
  if (err instanceof Anthropic.RateLimitError) return 'ok';          // the key works; it is just busy
  if (err instanceof Anthropic.APIConnectionError) return 'unreachable';
  return 'unreachable';
}

/** One tiny paid request (one token) to see whether the key works and has credit. */
export function makeClaudeCreditCheck(makeClient = (key) => new Anthropic({ apiKey: key, timeout: CHECK_TIMEOUT_MS, maxRetries: 0 })) {
  return async (key) => {
    if (!key) return 'missing';
    try {
      const opts = modelOptions(CREDIT_MODEL, 'low');
      await makeClient(key).messages.create({
        model: CREDIT_MODEL, max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }],
        ...(opts.thinking ? { thinking: opts.thinking } : {}),
      });
      return 'ok';
    } catch (err) {
      return claudeErrorKind(err);
    }
  };
}

/** ElevenLabs: the free account look-up; also says when the month's characters are used up. */
export function makeElevenCheck(fetchImpl = globalThis.fetch) {
  return async (key) => {
    if (!key) return 'missing';
    try {
      const res = await fetchImpl('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
      if (res.status === 401 || res.status === 403) return 'invalid';
      if (!res.ok) return 'unreachable';
      const sub = await res.json().catch(() => ({}));
      const used = Number(sub.character_count); const limit = Number(sub.character_limit);
      if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0 && used >= limit) return 'no-credit';
      return 'ok';
    } catch {
      return 'unreachable';
    }
  };
}

/** Never longer than the timeout, never throws. */
async function settle(promise, ms = CHECK_TIMEOUT_MS) {
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(() => promise), new Promise((r) => { timer = setTimeout(() => r('unreachable'), ms); })]);
  } catch {
    return 'unreachable';
  } finally {
    clearTimeout(timer);
  }
}

// The plain sentences (design notes: plain English, say what to do next).
const WORDS = {
  claude: {
    ok: 'Claude key: working.',
    missing: 'Claude key: missing. Paste it in the Claude key box above, then click Save keys.',
    invalid: 'Claude key: not working, the key is wrong or has been turned off. Copy it again from the Anthropic Console and paste it above.',
    'no-credit': 'Claude key: not working, it has no credit. Add credit in the Anthropic Console (Billing), then check again.',
    limit: 'Claude key: paused, it has reached the monthly spend limit set in the Anthropic Console. Raise the limit there, then check again.',
    'bad-model': 'Claude key: working, but the model name in your settings isn’t one Claude knows. Remove it to use the recommended one.',
    unreachable: 'Claude: couldn’t be reached. Check the internet connection, then try again in a few minutes.',
  },
  google: {
    get ok() { return `Google: connected. ${assistantName()} can read your calendar and email.`; },
    'google-login': 'Google: signed out. Follow the Google steps below to sign in again.',
    'google-permission': 'Google: connected, but permission is missing for calendar or email. Sign in again and tick every box Google shows.',
    'google-missing': 'Google: not set up yet. Follow the Google steps below.',
    unreachable: 'Google: didn’t answer. Check the internet connection, then try again.',
  },
  voice: {
    ok: 'Voice (ElevenLabs): working.',
    missing: 'Voice (ElevenLabs): not set up. That’s fine: it’s optional, and your Mac’s own voice is used.',
    invalid: 'Voice (ElevenLabs): not working, the key is wrong. Copy it again from your ElevenLabs account. Your Mac’s voice is used meanwhile.',
    'bad-voice': 'Voice (ElevenLabs): the key works, but the chosen voice wasn’t found. Clear the voice box to use the default voice.',
    'no-credit': 'Voice (ElevenLabs): this month’s characters are used up. Your Mac’s voice is used until they renew or you upgrade.',
    unreachable: 'Voice (ElevenLabs): couldn’t be reached. Your Mac’s voice is used meanwhile.',
  },
  fish: {
    ok: 'Voice (Fish Audio): working.',
    missing: 'Voice (Fish Audio): the key is missing. Add it in Settings, under Voice, or choose another voice.',
    'no-voice': 'Voice (Fish Audio): no voice ID yet. Add one in Settings, under Voice.',
    invalid: 'Voice (Fish Audio): not working, the key is wrong. Replace it in Settings, under Voice.',
    'bad-voice': 'Voice (Fish Audio): the key works, but the voice ID wasn’t found. Check it in Settings, under Voice.',
    unreachable: 'Voice (Fish Audio): couldn’t be reached. Replies show as text meanwhile.',
  },
  ears: {
    ok: 'Listening (Deepgram): working.',
    missing: 'Listening (Deepgram): not set up. That’s fine: it’s optional, and Chrome’s own listening is used.',
    invalid: 'Listening (Deepgram): not working, the key is wrong. Copy it again from the Deepgram Console. Chrome’s listening is used meanwhile.',
    unreachable: 'Listening (Deepgram): couldn’t be reached. Chrome’s listening is used meanwhile.',
  },
};
const LEVEL = {
  claude: (s) => (s === 'ok' ? 'good' : 'problem'),
  google: (s) => (s === 'ok' ? 'good' : 'problem'),
  voice: (s) => (s === 'ok' ? 'good' : s === 'missing' ? 'optional' : 'problem'),
  fish: (s) => (s === 'ok' ? 'good' : 'problem'),
  ears: (s) => (s === 'ok' ? 'good' : s === 'missing' ? 'optional' : 'problem'),
};

/** One row for the screen: { id, status, level: good|optional|problem, text }. */
export function checkRow(id, status) {
  const words = WORDS[id];
  const s = Object.hasOwn(words, status) ? status : 'unreachable';
  return { id, status: s, level: LEVEL[id](s), text: words[s] };
}

/**
 * Run every check at once. `checks` = { claude(key), claudeModel(), voice(key), voiceModel(), ears(key), google() };
 * each returns a status word. Required: Claude and Google. Optional: voice and listening.
 */
export async function checkSetup(config, checks, { voice: chosen } = {}) {
  const [credit, model, voiceKey, voiceSel, ears, google] = await Promise.all([
    settle(checks.claude(config.anthropicKey)),
    config.anthropicKey ? settle(checks.claudeModel()) : 'missing',
    settle(checks.voice(config.elevenKey)),
    config.elevenKey ? settle(checks.voiceModel()) : 'missing',
    settle(checks.ears(config.deepgramKey)),
    settle(checks.google()),
  ]);
  // Credit first; with credit, a wrong model name is still worth saying.
  const claude = credit === 'ok' && model === 'bad-model' ? 'bad-model' : credit;
  // The voice key works but the chosen voice doesn't exist: say that.
  const voice = voiceKey === 'ok' && voiceSel === 'bad-voice' ? 'bad-voice' : voiceKey;
  const rows = [checkRow('claude', claude), checkRow('google', google), chosen === 'fish' ? { ...checkRow('fish', await settle(checks.fish())), id: 'voice' } : checkRow('voice', voice), checkRow('ears', ears)];
  const ready = rows.filter((r) => r.id === 'claude' || r.id === 'google').every((r) => r.level === 'good');
  return {
    ready,
    rows,
    summary: ready ? `Everything ${assistantName()} needs is working.` : `Something needs fixing before ${assistantName()} can do everything. See the lines marked “Needs fixing”.`,
  };
}

/** Stand-ins for test mode: no real request is made. */
export const FAKE_CHECKS = {
  claude: async () => 'ok', claudeModel: async () => 'ok',
  voice: async () => 'missing', voiceModel: async () => 'missing', fish: async () => 'missing',
  ears: async () => 'ok', google: async () => 'ok',
};
