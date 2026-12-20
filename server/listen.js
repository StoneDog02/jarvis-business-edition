// Natural listening (Deepgram Flux), approved 2026-11-17. The browser streams microphone audio
// to this local server over a WebSocket (/api/listen); the server passes it on to Deepgram with
// the key, which never leaves this Mac, and sends back only what the page needs: turn events
// with the words heard. Nothing heard is ever logged; errors are logged without words or keys.
//
// Flux streaming API: https://developers.deepgram.com/reference/speech-to-text/listen-flux

import { WebSocketServer } from 'ws';

export const FLUX_URL = 'wss://api.deepgram.com/v2/listen';
const KEY_CHECK_URL = 'https://api.deepgram.com/v1/projects';
// About 2 s of 16 kHz 16-bit audio, held while the connection to Deepgram opens.
const MAX_PENDING_BYTES = 64000;
// Lag fix: if more than 2 s of audio is still queued on the way to Deepgram (a slow upload), new
// audio is skipped until the queue drains, so Deepgram always hears the present. 2 s, because
// the audio held while connecting (up to 2 s) is sent in one go when the connection opens.
const MAX_UPSTREAM_QUEUE_BYTES = MAX_PENDING_BYTES;
const BYTES_PER_MS = 32;        // 16 kHz, 16-bit mono
// Spending (Step 4b): streamed audio is counted in steps of about 5 s (and when a stream ends).
const COUNT_EVERY_BYTES = 5000 * BYTES_PER_MS;
const MAX_FRAME_BYTES = 64 * 1024;
const TURN_EVENTS = new Set(['StartOfTurn', 'Update', 'EagerEndOfTurn', 'TurnResumed', 'EndOfTurn']);


/** The Flux address with Jarvis's settings: English, raw 16 kHz audio, patient end of turn. */
export function fluxAddress(config, base = FLUX_URL) {
  const q = new URLSearchParams({
    model: 'flux-general-en',
    encoding: 'linear16',
    sample_rate: '16000',
    eot_threshold: String(config.eotThreshold),
    eot_timeout_ms: String(config.eotTimeoutMs),
  });
  return `${base}?${q}`;
}

/**
 * Is the Deepgram key there and working? Listing the key's projects is a free lookup
 * (Deepgram charges for audio, not for this). Returns 'ok', 'missing', 'invalid' or 'unreachable'.
 */
export async function checkDeepgramKey(key, fetchImpl = globalThis.fetch) {
  if (!key) return 'missing';
  try {
    const res = await fetchImpl(KEY_CHECK_URL, { headers: { Authorization: `Token ${key}` }, signal: AbortSignal.timeout(5000) });
    if (res.ok) return 'ok';
    return res.status === 401 || res.status === 403 ? 'invalid' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

/** The slim turn message the page gets: no audio window details, no per-word data. */
export function slimTurn(msg) {
  const words = Array.isArray(msg.words) ? msg.words : [];
  const lastEnd = words.length ? Number(words[words.length - 1].end) : NaN;
  const windowEnd = Number(msg.audio_window_end);
  const out = {
    type: 'turn',
    event: msg.event,
    turnIndex: Number(msg.turn_index) || 0,
    transcript: String(msg.transcript || ''),
  };
  // How far into the stream Deepgram has got: lets the page resend only unheard audio after a drop.
  if (Number.isFinite(windowEnd) && windowEnd >= 0) out.audioEnd = windowEnd;
  if (msg.event === 'EndOfTurn') {
    // How long Flux waited after his last word before deciding he had finished (for the timing log).
    if (Number.isFinite(lastEnd) && Number.isFinite(windowEnd) && windowEnd >= lastEnd) out.eotMs = Math.round((windowEnd - lastEnd) * 1000);
    const c = Number(msg.end_of_turn_confidence);
    if (Number.isFinite(c)) out.confidence = Math.round(c * 100) / 100;
    if (msg.trigger === 'timeout' || msg.trigger === 'model' || msg.trigger === 'manual') out.trigger = msg.trigger;
  }
  return out;
}

/** The real connection to Deepgram, using Node's built-in WebSocket (it can send the key header). */
export function openDeepgram(url, key) {
  const ws = new WebSocket(url, { headers: { Authorization: `Token ${key}` } });
  ws.binaryType = 'arraybuffer';
  return ws;
}

/**
 * Handles upgrades to /api/listen.
 * @param getServices   () => ({ config }) with the current settings (re-read on "Check again")
 * @param openUpstream  (url, key) => a WebSocket-like object (Deepgram, or a stand-in)
 * @param checkKey      (key) => 'ok' | 'invalid' | ..., used to tell a bad key from a service problem
 */
export function createListen({ getServices, logs, allowedOrigins, allowedHosts, openUpstream = openDeepgram, checkKey = checkDeepgramKey, fluxBase = FLUX_URL, enabled,
  paused = () => false, onAudioSeconds = () => {} }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  function refuse(socket, code, text) {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  /** Only Jarvis's own page on this Mac: browsers don't apply their usual cross-site rules to
   *  WebSockets, so without this any website could stream through the owner's key. */
  function upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/api/listen') { refuse(socket, 404, 'Not Found'); return; }
    if (!allowedHosts.has(req.headers.host) || !allowedOrigins.has(req.headers.origin)) { refuse(socket, 403, 'Forbidden'); return; }
    if (!enabled()) { refuse(socket, 409, 'Conflict'); return; }
    // Monthly limit reached (AC-46): nothing is streamed to Deepgram; the page uses Chrome's listening.
    if (paused()) { refuse(socket, 409, 'Conflict'); return; }
    wss.handleUpgrade(req, socket, head, (page) => relay(page));
  }

  function relay(page) {
    const { config } = getServices();
    const key = config.deepgramKey;
    let upstream;
    let open = false;
    let closed = false;
    let pending = [];
    let pendingBytes = 0;
    // Lag numbers for the timing log (never words): audio handed to Deepgram on this connection,
    // and, since the last end of turn, the longest queue towards it and the audio skipped.
    let sentBytes = 0;
    let lag = { queuedMs: 0, droppedBytes: 0 };
    let uncounted = 0;     // bytes sent to Deepgram but not yet added to the spending meter

    /** Add the audio sent so far to the meter; at the monthly limit the stream stops (AC-46). */
    function count() {
      if (!uncounted) return;
      onAudioSeconds(uncounted / BYTES_PER_MS / 1000);
      uncounted = 0;
      if (paused() && !closed) {
        closed = true;
        toPage({ type: 'error', kind: 'paused' });
        try { page.close(1011, 'paused'); } catch { /* already closing */ }
        shutUpstream();
      }
    }

    const toPage = (obj) => { if (page.readyState === page.OPEN) page.send(JSON.stringify(obj)); };

    async function fail(where, detail) {
      if (closed) return;
      closed = true;
      // A bad key and a service problem need different words on screen; credit running out
      // shows up as a service problem (Deepgram doesn't say which at connection time).
      const status = await checkKey(key).catch(() => 'unreachable');
      const kind = status === 'invalid' ? 'key' : 'service';
      logs.error('listen', `${where}: ${detail}`);
      toPage({ type: 'error', kind });
      try { page.close(1011, kind); } catch { /* already closing */ }
      shutUpstream();
    }

    function shutUpstream() {
      if (!upstream) return;
      try {
        if (open) upstream.send(JSON.stringify({ type: 'CloseStream' }));
        upstream.close();
      } catch { /* already closed */ }
    }

    try {
      upstream = openUpstream(fluxAddress(config, fluxBase), key);
    } catch (err) {
      fail('connect', err.message);
      return;
    }

    function sendUp(chunk) {
      upstream.send(chunk);
      sentBytes += chunk.length;
      uncounted += chunk.length;
      if (uncounted >= COUNT_EVERY_BYTES) count();
    }

    /** Live audio from the page: skipped while too much is still queued for Deepgram. */
    function relayLive(chunk) {
      const queued = Number(upstream.bufferedAmount) || 0;
      lag.queuedMs = Math.max(lag.queuedMs, queued / BYTES_PER_MS);
      if (queued > MAX_UPSTREAM_QUEUE_BYTES) { lag.droppedBytes += chunk.length; return; }
      sendUp(chunk);
    }

    /**
     * End of turn: add how far behind things were. backlogMs is audio handed to Deepgram that it
     * had not yet worked through (its audio_window_end) when it decided the turn was over.
     */
    function withLag(out, msg) {
      const heardMs = Number(msg.audio_window_end) * 1000;
      if (Number.isFinite(heardMs)) out.backlogMs = Math.max(0, Math.round(sentBytes / BYTES_PER_MS - heardMs));
      out.relayLagMs = Math.round(lag.queuedMs);
      out.relayDroppedMs = Math.round(lag.droppedBytes / BYTES_PER_MS);
      lag = { queuedMs: 0, droppedBytes: 0 };
      return out;
    }

    upstream.onopen = () => {
      open = true;
      for (const chunk of pending) sendUp(chunk);
      pending = []; pendingBytes = 0;
    };
    upstream.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')); } catch { return; }
      if (msg.type === 'Connected') toPage({ type: 'ready' });
      else if (msg.type === 'TurnInfo' && TURN_EVENTS.has(msg.event)) {
        toPage(msg.event === 'EndOfTurn' ? withLag(slimTurn(msg), msg) : slimTurn(msg));
      }
      else if (msg.type === 'Error') fail('deepgram error', String(msg.code || 'unknown'));
      else if (msg.type === 'Warning') logs.error('listen', `deepgram warning: ${String(msg.code || 'unknown')}`);
    };
    upstream.onerror = () => { if (!open) fail('connect', 'could not open the Deepgram connection'); };
    upstream.onclose = (e) => {
      if (closed) return;
      if (!open) { fail('connect', `closed before opening (${e.code})`); return; }
      // Deepgram ended the stream by itself: the page reconnects or falls back.
      closed = true;
      logs.error('listen', `Deepgram closed the stream (${e.code})`);
      try { page.close(1011, 'upstream closed'); } catch { /* already closing */ }
    };

    page.on('message', (data, isBinary) => {
      if (closed || !isBinary) return;           // the page only ever sends audio
      if (open) { relayLive(data); return; }
      pending.push(data); pendingBytes += data.length;
      while (pendingBytes > MAX_PENDING_BYTES) pendingBytes -= pending.shift().length;
    });
    page.on('close', () => {
      // The page stopped listening (End, a pause in a quiet room, or closed): stop paying.
      count();
      if (closed) return;
      closed = true;
      shutUpstream();
    });
    page.on('error', () => {});
  }

  return { upgrade };
}
