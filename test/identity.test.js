// The assistant's name: saved in settings, used in the window and by Claude, and still understood
// when the owner says it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { startJarvis, tempDir } from './helpers.js';
import {
  setIdentity, assistantName, cleanAssistantName, spokenName, withoutName,
} from '../public/js/identity.js';
import { systemPrompt } from '../server/brain.js';
import { isEndPhrase } from '../public/js/speech-text.js';
import { createBargeIn } from '../public/js/barge-in.js';

test.afterEach(() => setIdentity({}));

test('the name is ATLAS unless the owner changes it', async (t) => {
  const j = await startJarvis(t);
  const html = await (await fetch(`${j.origin}/`)).text();
  assert.match(html, /<title>ATLAS<\/title>/);
  assert.match(html, /class="brand" title="Autonomous Task Logistics &amp; Assistance System">ATLAS</);
  assert.match(html, /<span class="jname">ATLAS</);
  assert.doesNotMatch(html.replace(/<!--[\s\S]*?-->/g, '').replace(/Start Jarvis|jarvis[./ -]|class="jarvis/g, ''), /Jarvis|J\.A\.R|\{\{/);
});

test('a saved name replaces it everywhere and survives a restart', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  const res = await j.post('/api/settings/set', { changes: { assistantName: 'Friday', assistantFullName: '' } });
  assert.equal(res.status, 200);
  assert.match(await (await fetch(`${j.origin}/`)).text(), /<title>Friday<\/title>/);
  assert.match(systemPrompt(), /^You are Friday, the assistant/);
  setIdentity({});
  await startJarvis(t, { dir });
  assert.equal(assistantName(), 'Friday');
});

test('names that could not be shown or heard are refused', async (t) => {
  for (const bad of ['', '<script>', '123', 'x'.repeat(25)]) assert.equal(cleanAssistantName(bad), null, bad);
  const j = await startJarvis(t);
  const res = await j.post('/api/settings/set', { changes: { assistantName: '<b>' } });
  assert.equal(res.status, 400);
  assert.equal(assistantName(), 'ATLAS');
});

test('Claude is told its name and what it stands for', () => {
  assert.match(systemPrompt(), /^You are ATLAS \(Autonomous Task Logistics & Assistance System\), the assistant/);
  assert.doesNotMatch(systemPrompt(), /Jarvis/);
});

test('saying the name stops it, and is ignored in a goodbye', () => {
  const bargeIn = createBargeIn({ useLevel: false });
  bargeIn.setJarvisText('Your next meeting is at ten');
  assert.equal(bargeIn.onWords('atlas'), true);
  assert.equal(isEndPhrase("thanks Atlas, that's all"), true);
  assert.equal(withoutName('yes please atlas').trim(), 'yes please');
});

test('an all-capitals name is spoken as a word, at the same length', () => {
  assert.equal(spokenName('Hi, I am ATLAS.'), 'Hi, I am Atlas.');
});
