// Keyboard shortcuts in the window: Space talks or interrupts, Esc stops, C and / work the panel.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createKeyHandler } from '../public/js/keys.js';

function setup({ focus = null, blocked = false, interruptible = false } = {}) {
  const calls = [];
  const doc = { activeElement: focus };
  const controller = { interruptible, toggleTalk: () => calls.push('talk'), stop: () => calls.push('stop') };
  const ui = { cycleMode: () => calls.push('cycle'), setMode: (mode, o) => calls.push(`mode:${mode}:${!!o?.focusInput}`) };
  const keys = createKeyHandler({ doc, blocked: () => blocked, controller: () => controller, ui });
  const press = (key, extra = {}) => {
    let prevented = false;
    keys.keydown({ key, preventDefault: () => { prevented = true; }, ...extra });
    return prevented;
  };
  return { calls, press, keys };
}
const el = (tagName) => ({ tagName, blur() { this.blurred = true; } });

test('Space talks, and a held key counts once', () => {
  const k = setup();
  assert.equal(k.press(' '), true);
  k.press(' ', { repeat: true });
  assert.deepEqual(k.calls, ['talk']);
});

test('while typing, keys are just typing; Esc leaves the box and stops Jarvis', () => {
  const input = el('INPUT');
  const k = setup({ focus: input });
  k.press(' '); k.press('c'); k.press('/');
  assert.deepEqual(k.calls, []);
  k.press('Escape');
  assert.equal(input.blurred, true);
  assert.deepEqual(k.calls, ['stop']);
});

test('a focused button keeps Space for itself, unless Jarvis is speaking', () => {
  const quiet = setup({ focus: el('BUTTON') });
  assert.equal(quiet.press(' '), false);
  assert.deepEqual(quiet.calls, []);

  const speaking = setup({ focus: el('BUTTON'), interruptible: true });
  assert.equal(speaking.press(' '), true);
  assert.deepEqual(speaking.calls, ['talk']);
  let swallowed = false;
  speaking.keys.keyup({ key: ' ', preventDefault: () => { swallowed = true; } });
  assert.equal(swallowed, true, 'the button must not be clicked by the key release');
});

test('C changes the chat panel and / opens it to type', () => {
  const k = setup();
  k.press('c'); k.press('/');
  assert.deepEqual(k.calls, ['cycle', 'mode:open:true']);
});

test('nothing happens while a full-screen page is open', () => {
  const k = setup({ blocked: true });
  k.press(' '); k.press('Escape'); k.press('c');
  assert.deepEqual(k.calls, []);
});
