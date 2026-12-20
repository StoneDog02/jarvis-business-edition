// The swappable voice layer. Picks the providers from what the server reports:
// - voice out: premium (ElevenLabs) when ELEVENLABS_API_KEY is in .env and works, otherwise
//   the free built-in Mac voice;
// - voice in: natural listening (Deepgram Flux, through the local server) when
//   DEEPGRAM_API_KEY is in .env and works, with Chrome's built-in listening as the fallback;
//   otherwise Chrome's listening alone.

import { createBrowserMouth, createBrowserEar } from './browser.js';
import { createPremiumMouth } from './premium.js';
import { createMic } from './mic.js';
import { createFluxEar, createEarWithFallback } from './flux.js';
import { createPcmTap } from './pcm.js';
import { fetchSpeech, brain } from '../api.js';

/** Should natural listening be tried? Only with a key that hasn't been reported as wrong. */
export function wantsFlux(status) {
  const ears = status && status.voice && status.voice.ears;
  return !!(ears && ears.flux && ears.status !== 'invalid' && ears.status !== 'missing');
}

export function chooseVoice(status, { onEarsFallback } = {}) {
  const premium = !!(status && status.voice && status.voice.premium && status.voice.status !== 'invalid' && status.voice.status !== 'bad-voice');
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
    mouth: premium ? createPremiumMouth({ fetchSpeech }) : createBrowserMouth(),
    ear,
    mic,
    provider: premium ? 'elevenlabs' : 'browser',
  };
}
