// Premium voice out: ElevenLabs text to speech, streamed through Jarvis's local server so the
// key stays on the Mac and never reaches the browser. Switches on when ELEVENLABS_API_KEY is set.

const API = 'https://api.elevenlabs.io/v1';

export function createElevenLabs(config, fetchImpl = globalThis.fetch) {
  const enabled = !!config.elevenKey;
  const headers = { 'xi-api-key': config.elevenKey, 'Content-Type': 'application/json' };

  return {
    enabled,

    /**
     * Start speaking `text`. Resolves with { ok, status, kind, body } where body is a web
     * ReadableStream of MP3 audio when ok. kind is 'key', 'allowance', 'offline' or 'service'.
     */
    async speak(text, signal) {
      const url = `${API}/text-to-speech/${encodeURIComponent(config.elevenVoiceId)}/stream?output_format=mp3_44100_128`;
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ text, model_id: config.elevenModel }),
          signal,
        });
      } catch (err) {
        if (err.name === 'AbortError') return { ok: false, kind: 'aborted' };
        return { ok: false, kind: 'offline', error: err };
      }
      if (res.ok) return { ok: true, status: res.status, body: res.body };
      let detail = '';
      try { detail = await res.text(); } catch { /* ignore */ }
      // ElevenLabs reports a used-up monthly allowance as quota_exceeded.
      if (/quota_exceeded/i.test(detail)) return { ok: false, status: res.status, kind: 'allowance', detail };
      if (res.status === 401 || res.status === 403) return { ok: false, status: res.status, kind: 'key', detail };
      return { ok: false, status: res.status, kind: 'service', detail };
    },

    /** Warm-up: open the connection to ElevenLabs before the first sentence is ready (free). */
    async warm() {
      if (!enabled) return;
      try { await fetchImpl(`${API}/voices/${encodeURIComponent(config.elevenVoiceId)}`, { headers }); } catch { /* only a warm-up */ }
    },

    /** Free check that the key works and the chosen voice exists: 'ok', 'invalid', 'bad-voice', 'unreachable'. */
    async checkKey() {
      if (!enabled) return 'missing';
      try {
        const res = await fetchImpl(`${API}/voices/${encodeURIComponent(config.elevenVoiceId)}`, { headers });
        if (res.ok) return 'ok';
        if (res.status === 401 || res.status === 403) return 'invalid';
        if (res.status === 404 || res.status === 400 || res.status === 422) return 'bad-voice';
        return 'unreachable';
      } catch {
        return 'unreachable';
      }
    },
  };
}
