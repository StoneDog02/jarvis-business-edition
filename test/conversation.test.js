// The voice and text turn: the states the orb shows (idle, listening, thinking, speaking) and how
// Talk and Esc move between them. The screen, microphone, voice and server are stand-ins.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createConversation } from '../public/js/conversation.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup({ muted = false, reply = 'Here is the answer.', micFails = false } = {}) {
  const log = { states: [], user: [], jarvis: [], banners: [], sent: [] };
  const ui = {
    setState: (name) => log.states.push(name),
    liveUser: () => {}, userLine: (t) => log.user.push(t), note: () => {},
    jarvisBegin: () => { const line = { text: '', append(s) { this.text += s; }, set(s) { this.text = s; }, done() {} }; log.jarvis.push(line); return line; },
    banner: (kind) => log.banners.push(kind), clearBanner: () => {},
    replyStarting: () => {}, latency: () => {}, restoreTyped: () => {}, checkConnection: () => {}, setupNeeded: () => {},
  };
  let mouthHandlers, nextId = 0;
  const spoken = [];
  const mouth = {
    echoCancelled: false,
    speak: (text) => { const id = ++nextId; spoken.push({ id, text }); return id; },
    stop: () => ({ id: spoken.at(-1)?.id ?? null, chars: 4 }),
    setHandlers: (h) => { mouthHandlers = h; },
  };
  let earHandlers;
  const ear = { decidesEndOfTurn: true, start() {}, stop() {}, commit() {}, setHandlers: (h) => { earHandlers = h; } };
  const mic = {
    start: async () => { if (micFails) throw Object.assign(new Error('no'), { kind: 'blocked' }); },
    stop() {}, level: () => 0,
  };
  const brain = {
    chat: async (text, { onStart, onText }) => { log.sent.push(text); onStart(1); onText(reply); return { stopReason: 'end_turn' }; },
    spoken: async () => {}, timing() {}, warm() {}, event() {},
  };
  const clock = { now: () => 1000, setTimeout: () => 0, clearTimeout: () => {} };
  const c = createConversation({ ui, mic, ear, mouth, brain, clock, settings: { muted } });
  return {
    c, log,
    hear: (text) => earHandlers.final(text),
    speakAll: () => { for (const s of spoken.splice(0)) { mouthHandlers.start(s.id); mouthHandlers.end(s.id); } },
    startSpeaking: () => mouthHandlers.start(spoken[0].id),
  };
}

test('a typed message goes thinking, speaking, then idle', async () => {
  const s = setup();
  assert.equal(s.c.sendTyped('Hello'), true);
  await tick();
  s.speakAll();
  assert.deepEqual(s.log.states, ['thinking', 'speaking', 'idle']);
  assert.deepEqual(s.log.user, ['Hello']);
  assert.equal(s.log.jarvis[0].text, 'Here is the answer.');
});

test('a spoken turn is hands-free: listening, thinking, speaking, listening again', async () => {
  const s = setup();
  s.c.toggleTalk();
  await tick();
  s.hear('What is on today?');
  await tick();
  s.speakAll();
  assert.deepEqual(s.log.states, ['listening', 'thinking', 'speaking', 'listening']);
  assert.deepEqual(s.log.sent, ['What is on today?']);
});

test('Talk while Jarvis is speaking interrupts it and listens', async () => {
  const s = setup();
  s.c.toggleTalk();
  await tick();
  s.hear('Tell me something');
  await tick();
  s.startSpeaking();
  assert.equal(s.c.interruptible, true);
  s.c.toggleTalk();
  assert.equal(s.c.state, 'listening');
  assert.equal(s.c.inConversation, true);
});

test('Esc ends the conversation', async () => {
  const s = setup();
  s.c.toggleTalk();
  await tick();
  s.c.stop();
  assert.equal(s.c.state, 'idle');
  assert.equal(s.c.inConversation, false);
});

test('a blocked microphone says so and typing still works', async () => {
  const s = setup({ micFails: true });
  s.c.toggleTalk();
  await tick();
  assert.deepEqual(s.log.banners, ['mic-blocked']);
  assert.equal(s.c.sendTyped('Hello'), true);
});
