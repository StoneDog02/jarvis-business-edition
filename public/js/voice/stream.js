// Streamed voice audio (Fish Audio): collect it as it arrives, play it before it has all arrived,
// and work out, cautiously, how much of a sentence was heard if it is cut off.

// Silence this long means the stream has stalled. The first wait is longer: the server itself
// gives the voice service up to 15 s to start answering.
export const FIRST_AUDIO_MS = 17000;
export const STALL_MS = 10000;

// While the audio is still arriving its length isn't known, so the words heard are estimated from
// the time played. Deliberately slower than most speech (about 15 characters a second).
export const HEARD_CHARS_PER_SEC = 12;
// Sound takes a moment to get from the player to the speakers.
export const OUTPUT_LAG_S = 0.2;

/** Start reading `open(signal)` (a promise of a ReadableStream) straight away. */
export function createDownload(open, { timers = globalThis, firstMs = FIRST_AUDIO_MS, stallMs = STALL_MS } = {}) {
  const abort = new AbortController();
  const listeners = new Set();
  const state = { chunks: [], done: false, error: null };
  let timer = null;
  const tell = () => { for (const fn of listeners) fn(); };
  const finish = (error) => {
    if (state.done || state.error) return;
    timers.clearTimeout(timer);
    if (error) state.error = error; else state.done = true;
    tell();
  };
  const wait = (ms) => {
    timers.clearTimeout(timer);
    timer = timers.setTimeout(() => { finish(Object.assign(new Error('voice stalled'), { kind: 'service' })); abort.abort(); }, ms);
  };

  async function run() {
    wait(firstMs);
    const reader = (await open(abort.signal)).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done || state.error) break;
      if (!value?.byteLength) continue;
      state.chunks.push(value);
      wait(stallMs);
      tell();
    }
    finish(state.chunks.length ? null : Object.assign(new Error('no audio'), { kind: 'service' }));
  }
  run().catch((err) => finish(err));

  return {
    state,
    /** Called whenever more audio, the end or an error arrives. Returns the way to stop listening. */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    cancel() { timers.clearTimeout(timer); listeners.clear(); abort.abort(); },
  };
}

/** Feed a download into `audio` through a MediaSource, piece by piece. Returns { url, complete }. */
export function playDownload(audio, download, { MediaSource, createUrl, onError }) {
  const media = new MediaSource();
  const url = createUrl(media);
  const out = { url, complete: false, detach: () => {} };
  media.addEventListener('sourceopen', () => {
    let buffer;
    try { buffer = media.addSourceBuffer('audio/mpeg'); } catch (err) { onError(err); return; }
    let next = 0;
    const pump = () => {
      if (media.readyState !== 'open' || buffer.updating) return;
      try {
        if (next < download.state.chunks.length) buffer.appendBuffer(download.state.chunks[next++]);
        else if (download.state.error) onError(download.state.error);
        else if (download.state.done) { media.endOfStream(); out.complete = true; }
      } catch (err) { onError(err); }
    };
    buffer.addEventListener('updateend', pump);
    out.detach = download.subscribe(pump);
    pump();
  }, { once: true });
  audio.src = url;
  return out;
}

/**
 * How many characters of `text` to count as heard. Only whole words, and never the whole
 * sentence: a sentence that didn't finish playing is never recorded as if it had.
 * @param played    seconds played
 * @param duration  the audio's length in seconds, or 0 while it is still arriving
 */
export function heardChars(text, played, duration) {
  const t = String(text || '');
  const seconds = Math.max(0, played - OUTPUT_LAG_S);
  const estimate = duration > 0 ? t.length * Math.min(1, seconds / duration) : seconds * HEARD_CHARS_PER_SEC;
  // Back to the end of the last word wholly inside the estimate, and always short of the last word.
  const upTo = Math.min(Math.floor(estimate), t.trimEnd().length - 1);
  const space = upTo > 0 ? t.lastIndexOf(' ', upTo) : -1;
  return space > 0 ? space : 0;
}
