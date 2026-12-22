// Premium voice out: ElevenLabs audio fetched through Jarvis's server (the key stays there).
// The audio plays inside Chrome, so Chrome's echo cancellation can remove it from the
// microphone (AC-8), and its real loudness drives the presence while speaking (AC-12).

export function createPremiumMouth({ fetchSpeech, name = 'elevenlabs' }) {
  let handlers = {};
  let nextId = 1;
  let generation = 0;
  const queue = [];               // items waiting to play: { id, text, abort, audio: Promise<Blob> }
  let current = null;             // the item playing (or loading)
  let playing = false;
  const audio = new Audio();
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

  async function playNext() {
    const gen = generation;
    const item = queue.shift();
    if (!item) { playing = false; current = null; return; }
    playing = true;
    current = item;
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
    audio.onplaying = () => { if (gen === generation && current === item) handlers.start?.(item.id); };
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
      const abort = new AbortController();
      // Start fetching straight away, so the next sentence is ready when this one ends.
      const item = { id, text, abort, audio: fetchSpeech(text, abort.signal) };
      item.audio.catch(() => {});  // handled when the item comes up to play
      queue.push(item);
      if (!playing) playNext();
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
        const d = audio.duration;
        const fraction = Number.isFinite(d) && d > 0 ? Math.min(1, audio.currentTime / d) : 0;
        out = { id: current.id, chars: current.text.length * fraction };
        current.abort.abort();
      }
      generation++;
      audio.pause();
      for (const item of queue) item.abort.abort();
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
