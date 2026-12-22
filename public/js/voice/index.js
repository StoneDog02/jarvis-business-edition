// The swappable voice layer. Picks the providers from what the server reports:
// - voice out: the provider saved in Settings (Built-in Mac, ElevenLabs or Fish Audio);
// - voice in: natural listening (Deepgram Flux, through the local server) when
//   DEEPGRAM_API_KEY is in .env and works, with Chrome's built-in listening as the fallback;
//   otherwise Chrome's listening alone.

import { createBrowserMouth, createBrowserEar } from './browser.js';
import { createPremiumMouth } from './premium.js';
import { createMic } from './mic.js';
import { createFluxEar, createEarWithFallback } from './flux.js';
import { createPcmTap } from './pcm.js';
import { fetchSpeech, streamSpeech, brain } from '../api.js';

/** Should natural listening be tried? Only with a key that hasn't been reported as wrong. */
export function wantsFlux(status) {
  const ears = status && status.voice && status.voice.ears;
  return !!(ears && ears.flux && ears.status !== 'invalid' && ears.status !== 'missing');
}

/**
 * Which voice the window should use: 'browser', 'elevenlabs' or 'fish', from the saved choice.
 * A broken ElevenLabs voice uses the Mac's (as before). A broken Fish voice stays Fish: the
 * conversation says so, and the owner can switch to the Mac voice themselves.
 */
export function voiceFor(status) {
  const v = status?.voice;
  if (!v?.premium) return 'browser';
  if (v.provider === 'fish') return 'fish';
  return v.status === 'invalid' || v.status === 'bad-voice' ? 'browser' : 'elevenlabs';
}

/** The speaking half for a provider from voiceFor(). */
export function createMouth(provider) {
  if (provider === 'browser') return createBrowserMouth();
  return createPremiumMouth({ fetchSpeech, stream: provider === 'fish' ? streamSpeech : null, name: provider });
}

export function chooseVoice(status, { onEarsFallback } = {}) {
  const provider = voiceFor(status);
  const mic = createMic();
  let ear = createBrowserEar();
  if (wantsFlux(status)) {
    const flux = createFluxEar({
      connect: () => {
        const ws = new WebSocket(`ws://${location.host}/api/listen`);
        ws.binaryType = 'arraybuffer';
        return ws;
      },
      tap: createPcmTap(mic),
      clock: { now: () => performance.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) },
      report: (type, ms) => brain.event(type, ms),   // doze / wake / reconnect, to events.jsonl
    });
    ear = createEarWithFallback({ primary: flux, backup: ear, onFallback: onEarsFallback });
  }
  return {
    mouth: createMouth(provider),
    ear,
    mic,
    provider,
  };
}
