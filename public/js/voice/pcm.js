// Microphone audio for natural listening (Deepgram Flux): 16 kHz, 16-bit, 80 ms blocks.
// The microphone stream is the one mic.js opened, with Chrome's echo cancellation, noise
// suppression and automatic gain on, so Jarvis's own voice is mostly removed before sending.

import { levelFromRms } from './mic.js';

/** Float samples (-1..1) to 16-bit little-endian PCM, the format Flux is told to expect. */
export function floatTo16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

/** The block's loudness on the same 0..1 scale as the IN meter (mic.js). */
export function levelOf(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return levelFromRms(Math.sqrt(sum / (samples.length || 1)));
}

/** How long a block waited between being recorded and being handled here, in ms (never < 0). */
export function blockLagMs(recordedAt, nowAudioTime) {
  const ms = (nowAudioTime - recordedAt) * 1000;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * Taps the open microphone and calls onChunk(pcmArrayBuffer, level, lagMs) every 80 ms; lagMs
 * is how late the block reached the page (normally a few ms; a busy page makes it grow).
 * Browser only (AudioContext + AudioWorklet); the listening logic is tested with a stand-in.
 */
export function createPcmTap(mic) {
  let ctx = null, source = null, node = null;
  let generation = 0;
  return {
    async start(onChunk) {
      const gen = ++generation;
      const stream = mic.stream;
      if (!stream) throw new Error('microphone not open');
      // Chrome resamples the microphone to 16 kHz for us.
      const c = new AudioContext({ sampleRate: 16000 });
      await c.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
      if (gen !== generation) { c.close().catch(() => {}); return; }   // stopped meanwhile
      ctx = c;
      source = ctx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(ctx, 'jarvis-pcm', { numberOfInputs: 1, numberOfOutputs: 0 });
      node.port.onmessage = (e) => {
        const { samples, at } = e.data;
        onChunk(floatTo16(samples).buffer, levelOf(samples), blockLagMs(at, c.currentTime));
      };
      source.connect(node);
      if (ctx.state === 'suspended') await ctx.resume();
    },
    stop() {
      generation++;
      if (!ctx) return;
      try { source.disconnect(); } catch { /* already */ }
      node.port.onmessage = null;
      ctx.close().catch(() => {});
      ctx = null; source = null; node = null;
    },
  };
}
