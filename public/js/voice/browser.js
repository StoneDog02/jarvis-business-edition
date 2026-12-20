// Free voice provider: Chrome's built-in speech recognition (voice in) and the Mac's
// built-in voices through speechSynthesis (voice out). No key, no cost.

// ------------------------------------------------------------------ voice out
// Mac voices first: they report each word as it is spoken, so an interruption is recorded
// at the right word (AC-7). Chrome's online "Google" voices don't, so they come second.
const PREFERRED_VOICES = [/^Daniel/i, /^Serena/i, /^Samantha/i, /Google UK English Male/i, /Google UK English Female/i, /Google US English/i];

function pickVoice(voices) {
  for (const re of PREFERRED_VOICES) {
    const v = voices.find((x) => re.test(x.name));
    if (v) return v;
  }
  return voices.find((v) => /^en[-_]GB/i.test(v.lang)) || voices.find((v) => /^en/i.test(v.lang)) || null;
}

/** A believable speaking level. The Mac's voice plays outside Chrome, so its real loudness can't be read. */
export function createSyllableLevel(random = Math.random) {
  let syl = { start: 0, dur: 1, amp: 0 }, nextAt = 0;
  return function level(now) {
    if (now >= nextAt) {
      syl = random() < 0.14
        ? { start: now, dur: 300 + random() * 420, amp: 0 }
        : { start: now, dur: 110 + random() * 190, amp: 0.4 + random() * 0.6 };
      nextAt = now + syl.dur;
    }
    const u = Math.min(1, Math.max(0, (now - syl.start) / syl.dur));
    return syl.amp * Math.pow(Math.sin(Math.PI * u), 0.7);
  };
}

/**
 * @param synth   speechSynthesis (a stand-in in tests)
 * @param timers  { setTimeout, clearTimeout } and `startTimeoutMs`: how long a sentence may wait
 *                to start, with nothing else speaking, before the voice counts as not working
 */
export function createBrowserMouth(synth = window.speechSynthesis, {
  setTimeout: later = (fn, ms) => setTimeout(fn, ms), clearTimeout: cancelLater = (t) => clearTimeout(t), startTimeoutMs = 6000,
  stallMs = 10000,
} = {}) {
  let handlers = {};
  let nextId = 1;
  let generation = 0;              // bumps on stop(), so late events from cancelled speech are ignored
  let current = null;              // { id, text, startedAt, boundary }
  const keep = new Set();          // Chrome drops events for utterances it garbage-collects
  let voice = null;
  const RATE = 1.05;
  const CHARS_PER_SEC = 14.5 * RATE; // used to estimate how far it got when no word events arrive
  const simLevel = createSyllableLevel();

  const pending = [];              // spoken but not yet ended, in order
  let watchdog = null;

  // Chrome can report a failed sentence while speak() is still running (no voices, not
  // allowed yet), before the caller knows the sentence's id. Events are always passed on a
  // moment later, so the conversation never misses one and waits for ever ("Thinking").
  const tell = (name, ...args) => queueMicrotask(() => handlers[name]?.(...args));

  /**
   * Chrome's speech sometimes stalls and reports nothing at all: a sentence never starts, or
   * starts and never ends (its known long-speech stall, BUG-48). Then give up on the voice for
   * this reply: the conversation shows the rest as text, the same as for a voice error, and
   * carries on (it stops this voice, which clears Chrome's stuck queue).
   *  - nothing speaking while a sentence waits: `startTimeoutMs`;
   *  - a sentence speaking: `stallMs` since its last word, when the voice reports words as it
   *    goes (most Mac voices). That is progress, however slowly dates and times are read (BUG-50);
   *  - a voice that reports no words: a limit sized for very slow speech (see speakLimitMs).
   */
  function watch() {
    cancelLater(watchdog);
    watchdog = null;
    if (!pending.length) return;
    const gen = generation;
    const item = current;
    watchdog = later(() => {
      watchdog = null;
      if (gen !== generation || current !== item || !pending.length) return;
      const stuck = item || pending[0];
      current = null;
      done(stuck);
      tell('error', stuck.id, 'service');
    }, !item ? startTimeoutMs : (item.words ? stallMs : speakLimitMs(item.text)));
  }
  // Without word events: generous enough for dates and times read out at about 5 characters a
  // second (normal speech is about 15), so a sentence that is really speaking is never cut off.
  const SLOWEST_CHARS_PER_SEC = 4;
  const speakLimitMs = (text) => Math.max(10000, (text.length / SLOWEST_CHARS_PER_SEC) * 1000 + 5000);
  const done = (item) => { const i = pending.indexOf(item); if (i >= 0) pending.splice(i, 1); };

  function loadVoice() { voice = pickVoice(synth.getVoices()); }
  loadVoice();
  synth.addEventListener?.('voiceschanged', loadVoice);

  return {
    name: 'browser',
    echoCancelled: false,
    setHandlers(h) { handlers = h; },
    prime() { /* nothing to unlock */ },

    speak(text) {
      const id = nextId++;
      const gen = generation;
      const u = new SpeechSynthesisUtterance(text);
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      u.rate = RATE;
      const item = { id, text, startedAt: 0, boundary: 0 };
      u.onstart = () => { if (gen !== generation) return; item.startedAt = performance.now(); current = item; watch(); tell('start', id); };
      u.onboundary = (e) => {
        if (gen !== generation || e.name !== 'word') return;
        item.boundary = e.charIndex + (e.charLength || 0);
        item.words = true;
        if (current === item) watch();               // still speaking: the stall timer starts again
      };
      u.onend = () => {
        keep.delete(u);
        if (gen !== generation || !pending.includes(item)) return;   // or already given up on by the watchdog
        if (current === item) current = null;
        done(item);
        watch();
        tell('end', id);
      };
      u.onerror = (e) => {
        keep.delete(u);
        if (gen !== generation || e.error === 'interrupted' || e.error === 'canceled') return;
        if (current === item) current = null;
        if (!pending.includes(item)) return;          // already given up on by the watchdog
        done(item);
        watch();
        tell('error', id, 'service');
      };
      keep.add(u);
      pending.push(item);
      synth.speak(u);
      watch();
      return id;
    },

    /** Stop now and drop anything queued (AC-6). Returns how far the current sentence got (AC-7). */
    stop() {
      const out = current
        ? { id: current.id, chars: Math.max(current.boundary, ((performance.now() - current.startedAt) / 1000) * CHARS_PER_SEC) }
        : { id: null, chars: 0 };
      generation++;
      current = null;
      pending.length = 0;
      watch();
      synth.cancel();
      return out;
    },

    level(now) { return current ? simLevel(now) : 0; },
  };
}

// ------------------------------------------------------------------ voice in
const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;

export const browserEarSupported = !!Recognition;

export function createBrowserEar(lang = navigator.language || 'en-GB') {
  let handlers = {};
  let rec = null;
  let active = false;
  let base = 0;                       // where the current utterance starts in the results list
  let lastResults = null;
  let restarts = [];
  let retiring = null;                // a recognizer being replaced by a fresh one (see commit)

  function textFrom(results) {
    const parts = [];
    for (let i = base; i < results.length; i++) parts.push(results[i][0].transcript);
    // Chrome usually starts a new result with a space, but not always: join with one.
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  // Errors that mean listening can't work at all. Others (a network blip, silence) only
  // end the current session, and onend starts a new one, so a hands-free conversation
  // carries on by itself (AC-2).
  const FATAL = { 'not-allowed': 'blocked', 'service-not-allowed': 'blocked', 'audio-capture': 'no-mic', 'language-not-supported': 'service' };

  /**
   * Count a failed or immediately-ended session. Returns false (and tells the owner once) when
   * listening keeps failing straight away: 8 failures within 10 s.
   */
  function noteFailure() {
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 10000);
    restarts.push(now);
    if (restarts.length > 8) { active = false; rec = null; handlers.error?.('service'); return false; }
    return true;
  }

  /** Start a new recognizer now; used when the old one has ended or been retired. */
  function startFresh() {
    if (!active) return;
    base = 0; lastResults = null;
    const r = create();
    rec = r;
    try {
      r.start();
    } catch {
      // Chrome refused to start (BUG-19): counts as a failure, so it can't retry forever.
      if (rec !== r) return;
      try { r.abort(); } catch { /* never started */ }
      rec = null;
      if (noteFailure()) setTimeout(() => { if (active && !rec) startFresh(); }, 300);
    }
  }

  function create() {
    const r = new Recognition();
    r.continuous = true;
    r.interimResults = true;
    r.lang = lang;
    r.onresult = (e) => {
      if (r !== rec || !active) return;             // a stopped recognizer's late results are dropped
      lastResults = e.results;
      const text = textFrom(e.results);
      if (!text) return;
      // Everything since the last commit is reported as words so far, including what Chrome
      // calls "final": Chrome finalises on short thinking pauses, and that alone must never
      // send his words (AC-56). The controller decides when his turn is over.
      handlers.interim?.(text);
    };
    r.onerror = (e) => {
      if (r !== rec || !FATAL[e.error]) return;
      active = false;
      handlers.error?.(FATAL[e.error]);
    };
    r.onend = () => {
      if (r === retiring) { retiring = null; startFresh(); return; }
      // Chrome ends recognition now and then (silence, time limits, network blips). Keep
      // listening while the conversation is on, but give up if it keeps failing straight away.
      if (r !== rec || !active) return;
      if (!noteFailure()) return;
      // Back off a little after a quick failure, so a short network blip doesn't use up the retries.
      setTimeout(() => { if (rec === r) startFresh(); }, restarts.length > 2 ? 500 : 0);
    };
    return r;
  }

  return {
    supported: !!Recognition,
    setHandlers(h) { handlers = h; },
    start() {
      if (!Recognition) { handlers.error?.('service'); return; }
      if (active) return;
      active = true;
      restarts = []; retiring = null;
      startFresh();
    },
    stop() {
      active = false;
      retiring = null;
      if (rec) { try { rec.abort(); } catch { /* not running */ } rec = null; }
    },
    /**
     * Forget everything heard so far; the next words start a new utterance. If Chrome is still
     * working on a result, its remaining words must never arrive later as a new message
     * (BUG-14), but his next words mustn't be lost inside that result either: so that
     * recognizer is retired and a fresh one takes over as soon as it has stopped.
     */
    commit() {
      if (!lastResults || !lastResults.length) return;
      const last = lastResults[lastResults.length - 1];
      if (last.isFinal || !active || !rec) { base = lastResults.length; return; }
      retiring = rec;
      rec = null;
      lastResults = null;
      try { retiring.abort(); } catch { /* already ending */ }
      const r = retiring;
      setTimeout(() => { if (retiring === r) { retiring = null; startFresh(); } }, 300);   // if onend never comes
    },
  };
}
