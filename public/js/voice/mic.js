// The microphone, with Chrome's echo cancellation, noise suppression and automatic gain on.
// Used for the IN meter, for noticing when the owner stops talking (AC-13), and, with the
// premium voice, for noticing quickly when he talks over Jarvis (AC-6).
// Opened only while a conversation is on: Jarvis never listens in the background.

/** Map a raw RMS value to 0..1 on a decibel scale (-60 dB = 0, -10 dB = 1). */
export function levelFromRms(rms) {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db + 60) / 50));
}

export function createMic() {
  let stream = null, ctx = null, analyser = null, samples = null;
  let opening = null;      // the request in progress while Chrome asks for permission
  let generation = 0;      // bumps on stop(), so a request that finishes after End is closed at once

  async function open() {
    const gen = generation;
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no getUserMedia'), { kind: 'no-mic' });
    let s;
    try {
      s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      const kind = err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError' || err.name === 'NotReadableError') ? 'no-mic' : 'blocked';
      throw Object.assign(new Error(err?.message || 'microphone'), { kind });
    }
    if (gen !== generation) {               // stopped while Chrome was asking: don't keep it open
      s.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = s;
    ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    samples = new Float32Array(analyser.fftSize);
    source.connect(analyser);   // not connected to the speakers: nothing is played back
  }

  return {
    /** The open microphone stream (null when closed), shared with natural listening (pcm.js). */
    get stream() { return stream; },
    /** Open the microphone. Calling again while it opens, or once open, reuses it (BUG-1). */
    start() {
      if (stream) return Promise.resolve();
      if (!opening) opening = open().finally(() => { opening = null; });
      return opening;
    },
    stop() {
      generation++;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (ctx) ctx.close().catch(() => {});
      stream = null; ctx = null; analyser = null;
    },
    level() {
      if (!analyser) return 0;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      return levelFromRms(Math.sqrt(sum / samples.length));
    },
  };
}

/** 'granted', 'denied', 'prompt' or 'unknown', without asking. */
export async function microphonePermission() {
  try {
    const p = await navigator.permissions.query({ name: 'microphone' });
    return p.state;
  } catch {
    return 'unknown';
  }
}
