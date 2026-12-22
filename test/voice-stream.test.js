// The streamed voice player: plays before the audio has all arrived, stops at once when
// interrupted, and never records an unfinished sentence as heard. Audio, MediaSource and the
// stream are stand-ins.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createPremiumMouth } from '../public/js/voice/premium.js';
import { createDownload, heardChars } from '../public/js/voice/stream.js';
import { voiceFor } from '../public/js/voice/index.js';
import { spokenPart } from '../public/js/speech-text.js';
import { createConversation } from '../public/js/conversation.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const SENTENCE = 'Your next meeting is with the accountant at half past ten tomorrow.';

class FakeAudio {
  static last;
  currentTime = 0; duration = NaN; paused = true; src = '';
  constructor() { FakeAudio.last = this; }
  async play() { this.paused = false; }
  pause() { this.paused = true; }
  removeAttribute() { this.src = ''; }
  load() {}
}
class FakeMediaSource extends EventTarget {
  static isTypeSupported = () => true;
  static last;
  readyState = 'closed'; appended = []; ended = false;
  constructor() { super(); FakeMediaSource.last = this; queueMicrotask(() => { this.readyState = 'open'; this.dispatchEvent(new Event('sourceopen')); }); }
  addSourceBuffer() {
    const buffer = new EventTarget();
    buffer.updating = false;
    buffer.appendBuffer = (chunk) => { this.appended.push(chunk); queueMicrotask(() => buffer.dispatchEvent(new Event('updateend'))); };
    return buffer;
  }
  endOfStream() { this.ended = true; this.readyState = 'ended'; }
}

/** A voice service whose streams the test feeds by hand. */
function service() {
  const requests = [];
  const stream = async (text, signal) => {
    const req = { text, signal };
    requests.push(req);
    return new ReadableStream({
      start(c) {
        req.send = (s) => c.enqueue(new TextEncoder().encode(s));
        req.close = () => c.close();
        req.fail = () => c.error(Object.assign(new Error('broken'), { kind: 'service' }));
        signal.addEventListener('abort', () => { try { c.error(new Error('aborted')); } catch { /* closed */ } });
      },
    });
  };
  return { requests, stream };
}
function mouthWith(stream, extra = {}) {
  const log = [];
  const mouth = createPremiumMouth({ stream, name: 'fish', Audio: FakeAudio, MediaSource: FakeMediaSource, createUrl: () => 'blob:x', revokeUrl: () => {}, ...extra });
  mouth.setHandlers({ start: (id) => log.push(['start', id]), end: (id) => log.push(['end', id]), error: (id, kind) => log.push(['error', id, kind]) });
  return { mouth, log, audio: FakeAudio.last };
}

test('it starts playing on the first piece, and reports the start once', async () => {
  const s = service();
  const { mouth, log, audio } = mouthWith(s.stream);
  const id = mouth.speak(SENTENCE);
  await tick();
  s.requests[0].send('aaa');
  await tick();
  assert.deepEqual(FakeMediaSource.last.appended.length, 1);
  assert.equal(FakeMediaSource.last.ended, false);
  assert.equal(audio.paused, false);
  audio.onplaying(); audio.onplaying();
  s.requests[0].send('bbb'); s.requests[0].close();
  await tick();
  assert.equal(FakeMediaSource.last.ended, true);
  audio.onended();
  assert.deepEqual(log, [['start', id], ['end', id]]);
});

test('only the current and next sentences are requested', async () => {
  const s = service();
  const { mouth } = mouthWith(s.stream);
  for (const t of ['One two.', 'Three four.', 'Five six.']) mouth.speak(t);
  await tick();
  assert.deepEqual(s.requests.map((r) => r.text), ['One two.', 'Three four.']);
});

test('interrupting stops playback, cancels every request and records only what was heard', async () => {
  const s = service();
  const { mouth, audio } = mouthWith(s.stream);
  const id = mouth.speak(SENTENCE);
  mouth.speak('And another thing.');
  await tick();
  s.requests[0].send('aaa');
  await tick();
  audio.onplaying();
  audio.currentTime = 2.2;             // about 2 s of sound heard: 24 characters at most
  const out = mouth.stop();
  assert.equal(out.id, id);
  assert.equal(audio.paused, true);
  assert.deepEqual(s.requests.map((r) => r.signal.aborted), [true, true]);
  assert.equal(spokenPart(SENTENCE, out.chars), 'Your next meeting is');
});

test('a sentence that hadn’t started counts as unheard, whatever the player last held', async () => {
  const s = service();
  const { mouth, audio } = mouthWith(s.stream);
  mouth.speak(SENTENCE);
  await tick();
  audio.currentTime = 4; audio.duration = 4;     // left over from the sentence before
  assert.equal(mouth.stop().chars, 0);
});

test('the same for ElevenLabs, between sentences', () => {
  const mouth = createPremiumMouth({ fetchSpeech: () => new Promise(() => {}), Audio: FakeAudio });
  mouth.setHandlers({});
  mouth.speak(SENTENCE);
  FakeAudio.last.currentTime = 4; FakeAudio.last.duration = 4;
  assert.equal(mouth.stop().chars, 0);
});

test('an unfinished sentence is never counted as whole', () => {
  for (const [played, duration] of [[60, 0], [3.99, 4], [4, 4]]) {
    assert.equal(spokenPart(SENTENCE, heardChars(SENTENCE, played, duration)), SENTENCE.replace(' tomorrow.', ''));
  }
  assert.equal(heardChars(SENTENCE, 0.1, 0), 0);
  assert.equal(heardChars('Done.', 3, 0), 0);
});

test('a stream that breaks, or never comes, is reported', async () => {
  const s = service();
  const { mouth, log } = mouthWith(s.stream);
  const id = mouth.speak(SENTENCE);
  await tick();
  s.requests[0].send('aaa');
  await tick();
  s.requests[0].fail();
  await tick();
  assert.deepEqual(log, [['error', id, 'service']]);

  const refused = mouthWith(async () => { throw Object.assign(new Error('401'), { kind: 'key' }); });
  const other = refused.mouth.speak('Hello there.');
  await tick();
  assert.deepEqual(refused.log, [['error', other, 'key']]);
});

test('silence from the service times out and cancels', async () => {
  let signal;
  const download = createDownload(async (s) => { signal = s; return new ReadableStream({}); }, { firstMs: 10 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(download.state.error.kind, 'service');
  assert.equal(signal.aborted, true);
});

test('a broken Fish voice stays Fish; a broken ElevenLabs voice uses the Mac’s, as before', () => {
  const status = (provider, state) => ({ voice: { premium: true, provider, status: state } });
  assert.equal(voiceFor(status('fish', 'invalid')), 'fish');
  assert.equal(voiceFor(status('elevenlabs', 'invalid')), 'browser');
  assert.equal(voiceFor(status('elevenlabs', 'ok')), 'elevenlabs');
  assert.equal(voiceFor({ voice: { premium: false, provider: 'browser' } }), 'browser');
});

test('changing voice part way through a reply shows the rest as text and uses the new one', async () => {
  const lines = [];
  const ui = new Proxy({ jarvisBegin: () => { const l = { text: '', append(x) { this.text += x; }, set() {}, done() {} }; lines.push(l); return l; } }, { get: (o, k) => o[k] || (() => {}) });
  const fake = () => { const m = { echoCancelled: true, said: [], stopped: 0, speak: (t) => m.said.push(t), stop: () => { m.stopped++; return { id: null, chars: 0 }; }, setHandlers: (h) => { m.handlers = h; } }; return m; };
  const first = fake(), second = fake();
  const c = createConversation({
    ui, mouth: first, mic: { start: async () => {}, stop() {}, level: () => 0 },
    ear: { start() {}, stop() {}, commit() {}, setHandlers() {} },
    brain: { chat: async (_t, { onStart, onText }) => { onStart(1); onText('All good here.'); return { stopReason: 'end_turn' }; }, spoken: async () => {} , timing() {} },
    clock: { now: () => 0, setTimeout: (f, ms) => (ms > 5000 ? 0 : setTimeout(f, 1)), clearTimeout }, settings: { muted: false },
  });
  c.sendTyped('Hello');
  await tick();
  c.setMouth(second);
  await tick();
  assert.equal(lines[0].text, 'All good here.');
  assert.equal(c.state, 'idle');
  assert.ok(first.stopped > 0);
  c.sendTyped('Again');
  await tick();
  assert.equal(second.said.length, 1);
});
