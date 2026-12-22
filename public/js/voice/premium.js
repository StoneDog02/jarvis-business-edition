// Premium voice out: ElevenLabs or Fish Audio, fetched through the local server (the key stays there).
// The audio plays inside Chrome, so Chrome's echo cancellation can remove it from the
// microphone (AC-8), and its real loudness drives the presence while speaking (AC-12).

// Given `stream` (Fish Audio), playback starts while the audio is still arriving. Without it
// (ElevenLabs), each sentence is downloaded whole, then played.

import { createDownload, playDownload, heardChars } from './stream.js';

// Streamed requests open at once: the sentence playing and the next one (Fish limits how many).
const AHEAD = 2;

export function createPremiumMouth({
  fetchSpeech, stream = null, name = 'elevenlabs',
  Audio: Player = globalThis.Audio, MediaSource: Media = globalThis.MediaSource,
  createUrl = (x) => URL.createObjectURL(x), revokeUrl = (u) => URL.revokeObjectURL(u), timers = globalThis,
}) {
  let handlers = {};
  let nextId = 1;
  let generation = 0;
  const queue = [];               // items waiting to play: { id, text, abort, audio: Promise<Blob> }
  let current = null;             // the item playing (or loading)
  let playing = false;
  const audio = new Player();
  audio.preload = 'auto';
  let ctx = null, analyser = null, samples = null, gain = null;
  const DUCK_VOLUME = 0.28;   // AC-57: lowered voice while checking whether the owner is talking

  function connectAnalyser() {
    if (analyser) return;
    try {
      ctx = new AudioContext();
      const source = ctx.createMediaElementSource(audio);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      samples = new Float32Array(analyser.fftSize);
      gain = ctx.createGain();
      // The level for the presence is read before the volume control, so ducking doesn't
      // make the presence look quieter.
      source.connect(analyser);
      analyser.connect(gain);
      gain.connect(ctx.destination);
    } catch {
      analyser = null;            // still plays; the presence just gets a gentler level
    }
  }

  // Browsers that can't play MP3 as it arrives get each streamed sentence whole instead.
  const live = !!stream && !!Media?.isTypeSupported?.('audio/mpeg');
  const download = (text) => createDownload((signal) => stream(text, signal), { timers });

  /** Start the requests for the sentence playing and the one after it. */
  function fetchAhead() {
    if (!stream) return;
    for (const item of [current, ...queue].filter(Boolean).slice(0, AHEAD)) item.download ||= download(item.text);
  }

  function failed(item, gen, kind) {
    if (gen !== generation || current !== item) return;
    current = null; playing = false;
    release(item);
    handlers.error?.(item.id, kind || 'service');
  }
  /** Let go of a streamed item's request and audio. */
  function release(item) {
    item.download?.cancel();
    item.media?.detach();
    if (item.media) revokeUrl(item.media.url);
  }

  async function playStreamed(item, gen) {
    fetchAhead();
    let url = null;
    audio.onplaying = () => {
      if (gen !== generation || current !== item || item.started) return;
      item.started = true;                         // 'playing' fires again after a pause to buffer
      handlers.start?.(item.id);
    };
    audio.onended = () => {
      if (gen !== generation || current !== item) return;
      release(item);
      if (url) revokeUrl(url);
      current = null;
      handlers.end?.(item.id);
      playNext();
    };
    audio.onerror = () => failed(item, gen, item.download.state.error?.kind);
    if (live) {
      item.media = playDownload(audio, item.download, { MediaSource: Media, createUrl, onError: (err) => failed(item, gen, err?.kind) });
    }
    // Any failure is reported as soon as it happens, even before a player is ready for the audio.
    const check = () => { if (item.download.state.error) failed(item, gen, item.download.state.error.kind); };
    item.download.subscribe(check);
    if (!live) {
      await new Promise((resolve) => {
        const ready = () => { if (item.download.state.done || item.download.state.error) resolve(); };
        item.download.subscribe(ready);
        ready();
      });
      if (gen !== generation || current !== item || item.download.state.error) { check(); return; }
      url = createUrl(new Blob(item.download.state.chunks, { type: 'audio/mpeg' }));
      item.complete = true;
      audio.src = url;
    }
    check();
    if (current !== item) return;
    try {
      if (ctx && ctx.state === 'suspended') await ctx.resume();
      await audio.play();
    } catch {
      failed(item, gen, item.download.state.error?.kind);
    }
  }

  async function playNext() {
    const gen = generation;
    const item = queue.shift();
    if (!item) { playing = false; current = null; return; }
    playing = true;
    current = item;
    if (stream) { await playStreamed(item, gen); return; }
    let blob;
    try {
      blob = await item.audio;
    } catch (err) {
      if (gen !== generation) return;
      current = null; playing = false;
      handlers.error?.(item.id, err.kind || 'service');
      return;
    }
    if (gen !== generation) return;
    const url = URL.createObjectURL(blob);
    audio.src = url;
    audio.onplaying = () => { if (gen === generation && current === item) { item.started = true; handlers.start?.(item.id); } };
    audio.onended = () => {
      URL.revokeObjectURL(url);
      if (gen !== generation) return;
      handlers.end?.(item.id);
      playNext();
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
      if (gen !== generation) return;
      current = null; playing = false;
      handlers.error?.(item.id, 'service');
    };
    try {
      if (ctx && ctx.state === 'suspended') await ctx.resume();
      await audio.play();
    } catch {
      if (gen === generation) { current = null; playing = false; handlers.error?.(item.id, 'service'); }
    }
  }

  return {
    name,
    echoCancelled: true,
    setHandlers(h) { handlers = h; },
    /** Call from a click or key press: browsers only allow sound after one. */
    prime() { connectAnalyser(); if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); },

    speak(text) {
      const id = nextId++;
      const item = { id, text, started: false };
      if (!stream) {
        item.abort = new AbortController();
        // Start fetching straight away, so the next sentence is ready when this one ends.
        item.audio = fetchSpeech(text, item.abort.signal);
        item.audio.catch(() => {});  // handled when the item comes up to play
      }
      queue.push(item);
      if (!playing) playNext(); else fetchAhead();
      return id;
    },

    /**
     * Lower (true) or restore (false) the voice smoothly: a short glide, not a jump, so there
     * are no clicks. Calling it again with the same value changes nothing.
     */
    duck(on) {
      const target = on ? DUCK_VOLUME : 1;
      if (gain && ctx) {
        const t = ctx.currentTime;
        gain.gain.cancelScheduledValues(t);
        gain.gain.setValueAtTime(gain.gain.value, t);
        gain.gain.setTargetAtTime(target, t, on ? 0.04 : 0.15);   // ~0.12 s down, ~0.45 s back up
      } else {
        audio.volume = target;                     // no Web Audio: plain volume change
      }
    },

    stop() {
      if (gain && ctx) { gain.gain.cancelScheduledValues(ctx.currentTime); gain.gain.setValueAtTime(1, ctx.currentTime); }
      else audio.volume = 1;
      let out = { id: null, chars: 0 };
      if (current) {
        // Nothing of a sentence still loading has been heard (the player may hold the last one).
        let chars = 0;
        if (current.started) {
          const d = audio.duration;
          const known = Number.isFinite(d) && d > 0 ? d : 0;
          if (stream) chars = heardChars(current.text, audio.currentTime, (current.complete || current.media?.complete) ? known : 0);
          else chars = current.text.length * (known ? Math.min(1, audio.currentTime / known) : 0);
        }
        out = { id: current.id, chars };
      }
      generation++;
      audio.pause();
      const dropped = [current, ...queue].filter(Boolean);
      for (const item of dropped) { item.abort?.abort(); release(item); }
      if (stream && current) { audio.removeAttribute?.('src'); audio.load?.(); }
      queue.length = 0;
      current = null;
      playing = false;
      return out;
    },

    level() {
      if (!current || audio.paused) return 0;
      if (!analyser) return 0.5;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / samples.length);
      return Math.min(1, rms * 4.5);
    },
  };
}
