// Fish Audio text to speech, streamed through the local server so the key stays on the Mac and
// never reaches the browser. API checked 2026-12-21 (docs.fish.audio, "Text to Speech"):
//   POST https://api.fish.audio/v1/tts   Authorization: Bearer <key>   header `model: <name>`
//   body { text, reference_id, format, sample_rate, mp3_bitrate, latency }
//   answer: raw audio bytes, sent in chunks
//   free checks: GET /apikey/self (the key), GET /model/{id} (the voice)

import { redact } from './redact.js';
import { FISH_MODELS, DEFAULT_FISH_MODEL } from '../public/js/voice/providers.js';

const API = 'https://api.fish.audio';
const HEADERS_TIMEOUT_MS = 15000;

/** What went wrong, from Fish's status code and message. */
function kindOf(status, detail) {
  if (status === 401 || status === 403) return 'key';
  if (status === 402) return 'allowance';
  if (status === 429) return 'busy';
  if (status === 404 || (status === 400 && /reference/i.test(detail))) return 'bad-voice';
  return 'service';
}

/**
 * @param config  { fishKey }
 * @param prefs   () => { voiceId, model }: the saved settings, read at each request
 */
export function createFish(config, prefs, fetchImpl = globalThis.fetch, { headersTimeoutMs = HEADERS_TIMEOUT_MS } = {}) {
  const key = config.fishKey;
  const enabled = !!key;
  const auth = { Authorization: `Bearer ${key}` };
  // Fish quietly serves an unrecognised model name as the paid s3-pro, so only known names are sent.
  const model = () => (FISH_MODELS.includes(prefs().model) ? prefs().model : DEFAULT_FISH_MODEL);
  const get = (path) => fetchImpl(`${API}${path}`, { headers: auth, signal: AbortSignal.timeout(8000) });

  /** { status, title }: status is 'ok', 'missing', 'no-voice', 'invalid', 'bad-voice' or 'unreachable'. */
  async function check() {
    if (!enabled) return { status: 'missing' };
    try {
      const me = await get('/apikey/self');
      if (me.status === 401 || me.status === 403) return { status: 'invalid' };
      if (!me.ok) return { status: 'unreachable' };
      const id = prefs().voiceId;
      if (!id) return { status: 'no-voice' };
      const res = await get(`/model/${encodeURIComponent(id)}`);
      if (res.status === 404 || res.status === 403 || res.status === 400 || res.status === 422) return { status: 'bad-voice' };
      if (!res.ok) return { status: 'unreachable' };
      const voice = await res.json().catch(() => ({}));
      return { status: 'ok', title: String(voice.title || '').slice(0, 80) };
    } catch {
      return { status: 'unreachable' };
    }
  }

  return {
    enabled,
    model,
    check,
    async checkKey() { return (await check()).status; },

    /**
     * Start speaking `text`. Resolves with { ok, status, kind, body } where body is a web
     * ReadableStream of MP3 audio when ok. Aborting `signal` cancels the request and the stream.
     */
    async speak(text, signal) {
      if (!enabled) return { ok: false, kind: 'key' };
      const voiceId = prefs().voiceId;
      if (!voiceId) return { ok: false, kind: 'bad-voice' };
      // A time limit for Fish to start answering; the audio itself may take as long as it needs.
      const slow = new AbortController();
      const timer = setTimeout(() => slow.abort(), headersTimeoutMs);
      try {
        const res = await fetchImpl(`${API}/v1/tts`, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json', model: model() },
          body: JSON.stringify({ text, reference_id: voiceId, format: 'mp3', sample_rate: 44100, mp3_bitrate: 128, latency: 'low' }),
          signal: signal ? AbortSignal.any([signal, slow.signal]) : slow.signal,
        });
        if (res.ok) return { ok: true, status: res.status, body: res.body };
        let detail = '';
        try { detail = redact((await res.text()).slice(0, 500), [key]); } catch { /* no detail */ }
        return { ok: false, status: res.status, kind: kindOf(res.status, detail), detail };
      } catch (err) {
        if (signal?.aborted) return { ok: false, kind: 'aborted' };
        return { ok: false, kind: 'offline', error: redact(String(err.message || err), [key]) };
      } finally {
        clearTimeout(timer);
      }
    },

    /** Warm-up: open the connection before the first sentence is ready (free). */
    async warm() {
      if (!enabled) return;
      try { await get('/apikey/self'); } catch { /* only a warm-up */ }
    },
  };
}
