// Natural listening (Deepgram Flux), approved 2026-11-17. Streams the microphone to the local
// server (/api/listen), which passes it on to Deepgram; the key never comes to the page.
// Flux decides when The owner has finished (EndOfTurn), so Jarvis waits through thinking pauses.
//
// Same interface as Chrome's ear (browser.js): start(), stop(), commit(), setHandlers({ interim,
// final, error }), plus `decidesEndOfTurn`. Errors 'flux-key' / 'flux-service' mean "use
// Chrome's listening instead" (createEarWithFallback below does that).

export const FLUX_EAR = {
  chunkMs: 80,
  preRollMs: 1000,      // audio kept so the first word isn't lost when listening resumes
  dozeAfterMs: 20000,   // cost guard: stop streaming after this long with no voice on the mic
                        // (never while Jarvis is thinking or talking: see keepAwake)
  wakeLevel: 0.3,       // a sound this loud (IN meter scale, about -45 dB) resumes streaming:
                        // a soft speaking voice, well above a quiet room (lag fix)
  maxPendingMs: 2000,   // audio held while the connection opens
  openTimeoutMs: 5000,  // a connection that hasn't opened by then has failed
  reconnectWindowMs: 60000, // one reconnect per minute; a second drop switches to Chrome
  // Lag fix: never fall behind real time. A block this late (still on its way from the
  // microphone, or queued on the way to the server) is skipped if it is quiet...
  staleMs: 400,
  // ...and skipped even if it is speech once it is this late: late words are worse than lost ones.
  maxBehindMs: 1500,
  // If Deepgram itself is this far behind the audio it was sent, start a fresh connection
  // between turns rather than let every answer wait for it.
  maxBacklogMs: 3000,
};

const BYTES_PER_MS = 32;   // 16 kHz, 16-bit mono

/**
 * @param connect  () => WebSocket-like ({ send, close, onopen, onmessage, onclose }) to /api/listen
 * @param tap      { start(onChunk) -> Promise, stop() }: 80 ms PCM blocks with their level
 * @param clock    { now, setTimeout, clearTimeout }
 * @param report   (type, ms?) => void: doze / wake / reconnect / refresh events for the log (no words)
 */
export function createFluxEar({ connect, tap, clock, settings = FLUX_EAR, report = () => {} }) {
  const ringSize = Math.ceil(settings.preRollMs / settings.chunkMs);
  const maxPending = Math.ceil(settings.maxPendingMs / settings.chunkMs);
  let handlers = {};
  let started = false;
  let sock = null;
  let sockOpen = false;
  let generation = 0;
  let openTimer = null;
  // The last second of audio: { chunk, gen, seq } where seq is its place in connection gen's
  // stream (null if it was never sent), so a reconnect can tell what Deepgram already heard.
  let ring = [];
  let pending = [];
  let sentCount = 0;      // blocks sent on the current connection
  let heardChunks = -1;   // blocks of it that Deepgram has reported on (audioEnd; -1 = not said), BUG-24
  let lastVoiceAt = 0;
  let reconnectedAt = -Infinity;
  // The turn Flux is hearing now, and how many of its words were already taken or dropped
  // (commit). Turns up to doneTurn are over: their late events are ignored (BUG-14).
  let turn = { open: false, index: -1, words: 0, skip: 0, text: '' };
  let doneTurn = -1;
  // Lag diagnostics (numbers only): how far behind the audio was during the current turn, and
  // what the last finished turn looked like (read by the controller for the timing log).
  let lag = { behindMs: 0, droppedMs: 0 };
  let lastTurnStats = null;
  let wokeAt = null;      // when streaming resumed after a doze, until Deepgram is ready

  /** Open a connection; `replay` is audio to send first (ring entries). */
  function open(replay = []) {
    const gen = ++generation;
    sockOpen = false;
    // Each connection counts its turns, and its audio, from 0 again.
    turn = { open: false, index: -1, words: 0, skip: 0, text: '' };
    doneTurn = -1;
    sentCount = 0; heardChunks = -1;
    pending = [...replay];
    let s;
    try { s = connect(); } catch { lost(); return; }
    sock = s;
    s.onopen = () => {
      if (gen !== generation) return;
      clock.clearTimeout(openTimer);
      sockOpen = true;
      for (const entry of pending) sendNow(entry);
      pending = [];
    };
    s.onmessage = (e) => {
      if (gen !== generation) return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'ready' && wokeAt != null) {      // how long a wake took to be heard again
        report('flux-wake', Math.round(clock.now() - wokeAt));
        wokeAt = null;
      }
      onMessage(msg);
    };
    s.onclose = () => { if (gen === generation) lost(); };
    s.onerror = () => {};
    clock.clearTimeout(openTimer);
    openTimer = clock.setTimeout(() => { if (gen === generation && !sockOpen) lost(); }, settings.openTimeoutMs);
  }

  /** Close the connection on purpose (stop, doze or giving up): its late events are ignored. */
  function close() {
    generation++;
    clock.clearTimeout(openTimer);
    if (sock) { try { sock.close(); } catch { /* already closed */ } }
    sock = null; sockOpen = false; pending = [];
  }

  function sendNow(entry) {
    entry.gen = generation;
    entry.seq = sentCount++;
    sock.send(entry.chunk);
  }

  /**
   * Audio to send again after a drop: only what the lost connection never reported on, so no
   * words are heard twice (BUG-24). Blocks it never got at all are always resent. If Deepgram
   * never said how far it got, nothing it was sent is resent: the words passed on cover it.
   */
  function notYetHeard(deadGen) {
    return ring.filter((e) => e.seq == null || (heardChunks >= 0 && e.gen === deadGen && e.seq >= heardChunks));
  }

  /** The connection dropped by itself: reconnect once, then hand over to Chrome's listening. */
  function lost() {
    // Words he was in the middle of are kept: Deepgram's advice is to treat the last update
    // as final when a stream ends mid-turn.
    const unfinished = turn.open ? turn.text : '';
    const info = turn.open && turn.skip > 0 ? { continues: true } : {};
    const deadGen = generation;
    // Mid-turn, the words so far are passed on, so only audio Deepgram hadn't reported on is
    // resent. Between turns nothing was transcribed yet, so the whole last second is resent.
    const replay = turn.open ? notYetHeard(deadGen) : ring.slice();
    turn = { open: false, index: -1, words: 0, skip: 0, text: '' };
    close();
    if (!started) return;
    lastTurnStats = null;                                // no end of turn: no lag numbers for it
    if (unfinished) handlers.final?.(unfinished, info);
    const now = clock.now();
    if (now - reconnectedAt < settings.reconnectWindowMs) { giveUp('flux-service'); return; }
    reconnectedAt = now;
    report('flux-reconnect');
    for (const e of replay) e.seq = null;
    open(replay);
  }

  function giveUp(kind) {
    started = false;
    close();
    tap.stop();
    handlers.error?.(kind);
  }

  function onMessage(msg) {
    // 'paused': the monthly spending limit was reached (Step 4b), so Chrome's listening takes over.
    if (msg.type === 'error') { giveUp(msg.kind === 'key' ? 'flux-key' : msg.kind === 'paused' ? 'flux-paused' : 'flux-service'); return; }
    if (msg.type !== 'turn') return;
    const index = Number(msg.turnIndex);
    // How much of this connection's audio Deepgram has worked through (seconds from its start).
    if (typeof msg.audioEnd === 'number' && msg.audioEnd >= 0) {
      heardChunks = Math.max(heardChunks, Math.floor((msg.audioEnd * 1000) / settings.chunkMs));
    }
    if (!(index > doneTurn)) return;                     // a finished turn's late words (BUG-14)
    const all = String(msg.transcript || '').split(/\s+/).filter(Boolean);
    if (index !== turn.index) turn = { open: true, index, words: 0, skip: 0, text: '' };
    turn.words = all.length;
    const text = all.slice(turn.skip).join(' ');
    const skipped = turn.skip > 0;
    turn.text = text;
    if (msg.event === 'EndOfTurn') {
      doneTurn = index;
      noteTurnStats(msg);
      turn = { open: false, index, words: 0, skip: 0, text: '' };
      // continues: these words carry on a turn whose start was dropped as Jarvis's own voice
      // (commit), so the controller checks them against what Jarvis just said (BUG-25).
      if (text) handlers.final?.(text, { eotMs: msg.eotMs, confidence: msg.confidence, trigger: msg.trigger, continues: skipped });
      if (typeof msg.backlogMs === 'number' && msg.backlogMs > settings.maxBacklogMs && started && sock) refresh();
      return;
    }
    turn.open = true;
    if (text) handlers.interim?.(text, { continues: skipped });
  }

  /** Numbers for the timing log about the turn that just ended (lag fix). Never words. */
  function noteTurnStats(msg) {
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
    lastTurnStats = {
      fluxBacklogMs: num(msg.backlogMs),               // sent to Deepgram but not yet worked through
      fluxPageLagMs: Math.round(lag.behindMs),         // worst lateness on this page during the turn
      fluxRelayLagMs: num(msg.relayLagMs),             // worst queue on the server's way to Deepgram
      fluxDroppedMs: Math.round(lag.droppedMs + (num(msg.relayDroppedMs) || 0)),   // stale audio skipped
    };
    lag = { behindMs: 0, droppedMs: 0 };
  }

  /** Deepgram has fallen behind: a fresh connection, with the last second, catches up at once. */
  function refresh() {
    report('flux-refresh');
    close();
    for (const e of ring) e.seq = null;
    open(ring.slice());
  }

  /**
   * How late this block is: time since the microphone recorded it (lagMs, from the audio tap)
   * plus audio still queued on the page's socket. Late audio is skipped rather than queued, so
   * Deepgram always hears the present (lag fix): quiet blocks once they are a little late,
   * any block once it is very late.
   */
  function tooLate(level, lagMs) {
    const queuedMs = (Number(sock?.bufferedAmount) || 0) / BYTES_PER_MS;
    const behind = (Number(lagMs) || 0) + queuedMs;
    lag.behindMs = Math.max(lag.behindMs, behind);
    if (behind > settings.maxBehindMs) return true;
    return behind > settings.staleMs && level < settings.wakeLevel;
  }

  function onChunk(chunk, level, lagMs = 0) {
    if (!started) return;
    const entry = { chunk, gen: null, seq: null };
    ring.push(entry);
    if (ring.length > ringSize) ring.shift();
    const now = clock.now();
    if (level >= settings.wakeLevel) lastVoiceAt = now;
    if (!sock) {                                         // dozing: resume on his voice
      if (level >= settings.wakeLevel) {
        for (const e of ring) e.seq = null;
        wokeAt = now;
        open(ring.slice());                              // the last second goes first
      }
      return;
    }
    if (sockOpen) {
      if (tooLate(level, lagMs)) lag.droppedMs += settings.chunkMs;
      else sendNow(entry);
    } else { pending.push(entry); if (pending.length > maxPending) pending.shift(); }
    // Cost guard: a quiet room is not streamed (and paid for) for ever.
    if (!turn.open && now - lastVoiceAt >= settings.dozeAfterMs) { report('flux-doze'); close(); }
  }

  return {
    supported: true,
    decidesEndOfTurn: true,
    setHandlers(h) { handlers = h; },
    start() {
      if (started) return;
      started = true;
      ring = [];
      lastVoiceAt = clock.now();
      lag = { behindMs: 0, droppedMs: 0 };
      lastTurnStats = null; wokeAt = null;
      open();                                            // nothing from before (e.g. Jarvis's own voice)
      tap.start(onChunk).catch(() => { if (started) giveUp('flux-service'); });
    },
    stop() {
      if (!started) return;
      started = false;
      close();
      tap.stop();
    },
    /**
     * Forget everything heard so far; the next words start a new utterance (as in browser.js).
     * Flux may still be inside the same turn, so its words so far are skipped from now on.
     */
    commit() {
      if (turn.open) turn.skip = turn.words;
    },
    /**
     * Jarvis is thinking or talking: don't doze. With the premium voice the echo-cancelled
     * microphone is nearly silent while Jarvis talks, so without this a long reply would end
     * the stream, and the owner's answer or interruption would first have to wake it (lag fix).
     * Called every tick, so the 20 s countdown starts again when Jarvis finishes.
     */
    keepAwake() {
      if (started) lastVoiceAt = clock.now();
    },
    /** Lag numbers for the turn that just ended (timing log), or null. */
    turnStats() { return lastTurnStats; },
  };
}

/**
 * Natural listening first, Chrome's listening if it fails (bad key, credit used up, Deepgram
 * down, or the connection keeps dropping). Once switched, it stays on Chrome until the page is
 * reloaded. onFallback(kind) lets the window show a short notice.
 */
export function createEarWithFallback({ primary, backup, onFallback }) {
  let active = primary;
  let running = false;
  let handlers = {};
  const route = (src) => ({
    interim(text, info) { if (active === src) handlers.interim?.(text, info); },
    final(text, info) { if (active === src) handlers.final?.(text, info); },
    error(kind) {
      if (active !== src) return;
      if (src === primary && (kind === 'flux-key' || kind === 'flux-service' || kind === 'flux-paused')) {
        active = backup;
        onFallback?.(kind);
        handlers.switched?.();
        if (running) backup.start();
        return;
      }
      handlers.error?.(kind);
    },
  });
  primary.setHandlers(route(primary));
  backup.setHandlers(route(backup));
  return {
    get supported() { return primary.supported || backup.supported; },
    /** Which listening is in use, for the timing log. */
    get name() { return active === primary ? 'flux' : 'chrome'; },
    get decidesEndOfTurn() { return !!active.decidesEndOfTurn; },
    setHandlers(h) { handlers = h; },
    start() { running = true; active.start(); },
    stop() { running = false; active.stop(); },
    commit() { active.commit(); },
    keepAwake() { active.keepAwake?.(); },
    turnStats() { return active === primary ? primary.turnStats?.() ?? null : null; },
  };
}
