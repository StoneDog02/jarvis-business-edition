// A free stand-in for Deepgram Flux, used with JARVIS_FAKE_BRAIN=1 so the window can be tried
// end to end without a key or any cost. It can't understand speech: it notices sound in the
// audio and "hears" a fixed test sentence, one word per quarter second of sound, then ends the
// turn after 0.8 s of quiet, like Flux's StartOfTurn / Update / EndOfTurn.

const WORDS = ['this', 'is', 'the', 'stand-in', 'listener', 'testing', 'one', 'two', 'three'];
const CHUNK_MS = 80;            // the page sends 80 ms of 16 kHz audio at a time
const QUIET_END_MS = 800;
const LOUD_LEVEL = 0.45;        // same scale as the page's level meter (-60 dB = 0, -10 dB = 1)

function levelOf(buf) {
  const samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 2));
  if (!samples.length) return 0;
  let sum = 0;
  for (const s of samples) sum += (s / 32768) ** 2;
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(rms) + 60) / 50)) : 0;
}

export function openFakeDeepgram() {
  const sock = { onopen: null, onmessage: null, onerror: null, onclose: null };
  let turn = 0, inTurn = false, loudMs = 0, quietMs = 0, audioMs = 0, lastLoudEnd = 0, closed = false;

  const emit = (obj) => { if (!closed) setImmediate(() => sock.onmessage?.({ data: JSON.stringify(obj) })); };
  const words = () => WORDS.slice(0, Math.max(1, Math.min(WORDS.length, Math.ceil(loudMs / 250))));
  const info = (event, extra = {}) => {
    const w = words();
    return {
      type: 'TurnInfo', event, turn_index: turn, audio_window_start: 0, audio_window_end: audioMs / 1000,
      transcript: w.join(' '), words: w.map((word, i) => ({ word, confidence: 0.9, start: i * 0.25, end: lastLoudEnd / 1000 })),
      end_of_turn_confidence: event === 'EndOfTurn' ? 0.9 : 0.1, ...extra,
    };
  };

  setTimeout(() => {
    if (closed) return;
    emit({ type: 'Connected', request_id: 'fake', sequence_id: 0 });
    sock.onopen?.();
  }, 20);

  sock.send = (data) => {
    if (closed || typeof data === 'string') return;      // control messages (CloseStream) need no answer
    audioMs += CHUNK_MS;
    if (levelOf(Buffer.from(data)) >= LOUD_LEVEL) {
      lastLoudEnd = audioMs;
      quietMs = 0;
      const before = words().length;
      loudMs += CHUNK_MS;
      if (!inTurn) { inTurn = true; emit(info('StartOfTurn')); }
      else if (words().length !== before) emit(info('Update'));
    } else if (inTurn) {
      quietMs += CHUNK_MS;
      if (quietMs >= QUIET_END_MS) {
        emit(info('EndOfTurn', { trigger: 'model' }));
        inTurn = false; loudMs = 0; quietMs = 0; turn++;
      }
    }
  };
  sock.close = () => {
    if (closed) return;
    closed = true;
    setImmediate(() => sock.onclose?.({ code: 1000 }));
  };
  return sock;
}
