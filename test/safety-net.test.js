// How Jarvis behaves today: chat, memory, setup, voice, Google and approvals. Written before
// workspaces were added, so that work can't quietly change any of it.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import WebSocket from 'ws';
import { startJarvis, tempDir } from './helpers.js';
import { needsSetup } from '../public/js/setup-steps.js';

const actions = (turn) => turn.events.filter((e) => e.type === 'action').map((e) => e.action);
const CLAUDE_KEY = `sk-ant-${'x'.repeat(30)}`;

test('only Jarvis’s own page may post', async (t) => {
  const j = await startJarvis(t);
  const res = await j.post('/api/chat', { text: 'hello' }, { Origin: 'http://evil.example' });
  assert.equal(res.status, 403);
});

test('a reply streams and only what was spoken is saved, surviving a restart', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  const turn = await j.say('hello there');
  assert.match(turn.reply, /You said: hello there/);
  await j.close();

  const again = await startJarvis(t, { dir });
  const list = (await again.post('/api/memory/list')).body;
  assert.equal(list.conversations.length, 1);
  const saved = (await again.post('/api/memory/conversation', { id: list.conversations[0].id })).body;
  assert.deepEqual(saved.turns.map((x) => x.role), ['user', 'assistant']);
  assert.equal(saved.turns[0].text, 'hello there');
});

test('the window’s earlier turns are sent with the next message', async (t) => {
  const j = await startJarvis(t);
  await j.say('first message');
  await j.say('second message');
  assert.match(JSON.stringify(j.brain.calls.at(-1)), /first message/);
});

test('a remembered fact is sent with later replies and survives a restart', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await j.say('remember that my band is called Northern Static');
  await j.close();

  const again = await startJarvis(t, { dir });
  await again.say('what is my band called?');
  assert.match(again.brain.factsSeen.at(-1), /Northern Static/);
});

test('forget removes the fact only after a yes', async (t) => {
  const j = await startJarvis(t);
  await j.say('remember that my band is called Northern Static');
  const ask = await j.say('forget my band');
  assert.ok(ask.events.some((e) => e.type === 'forget'));
  assert.equal((await j.post('/api/memory/list')).body.facts.length, 1);
  await j.say('yes');
  assert.equal((await j.post('/api/memory/list')).body.facts.length, 0);
});

test('a past conversation can be searched from a new window', async (t) => {
  const j = await startJarvis(t);
  await j.say('the boathouse booking is in December', { sessionId: 'a' });
  const turn = await j.say('what did we say about the boathouse?', { sessionId: 'b' });
  assert.match(turn.reply, /boathouse/);
});

test('the owner and the About page are saved and sent to Claude', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  assert.equal((await j.post('/api/business/owner/set', { name: 'Sam Taylor', business: 'Taylor Plumbing' })).status, 200);
  assert.equal((await j.post('/api/business/about/save', { sections: { prices: '- Boiler service: £85' }, site: 'example.com' })).status, 200);
  await j.close();

  const again = await startJarvis(t, { dir });
  assert.equal((await again.get('/api/status')).body.owner.name, 'Sam Taylor');
  const about = (await again.post('/api/business/about/get')).body;
  assert.match(about.about.sections.prices, /£85/);
  assert.equal(about.site, 'example.com');
  await again.say('hello');
  assert.match(again.brain.factsSeen.at(-1), /Sam Taylor/);
  assert.match(again.brain.factsSeen.at(-1), /Boiler service: £85/);
});

test('setup is needed until there is a name and a working Claude key', () => {
  const owner = { name: 'Sam', business: 'Taylor Plumbing' };
  assert.equal(needsSetup({ claude: 'ok', owner: { name: '', business: '' } }, { setupDone: false }), true);
  assert.equal(needsSetup({ claude: 'missing', owner }, { setupDone: true }), true);
  assert.equal(needsSetup({ claude: 'ok', owner }, { setupDone: true }), false);
});

test('pasted keys are saved to the env file and never returned', async (t) => {
  const j = await startJarvis(t);
  const res = await j.post('/api/business/keys/save', { keys: { ANTHROPIC_API_KEY: CLAUDE_KEY } });
  assert.equal(res.status, 200);
  assert.ok(!res.text.includes(CLAUDE_KEY));
  assert.ok(fs.readFileSync(j.envPath, 'utf8').includes(`ANTHROPIC_API_KEY=${CLAUDE_KEY}`));
  assert.ok(!(await j.get('/api/status?recheck=1')).body.claude.includes('sk-ant'));
});

test('premium voice audio is passed through', async (t) => {
  const voice = { enabled: true, checkKey: async () => 'ok', speak: async () => ({ ok: true, body: new Response('mp3-bytes').body }) };
  const j = await startJarvis(t, { makeVoice: () => voice });
  const res = await j.post('/api/tts', { text: 'hello' });
  assert.equal(res.status, 200);
  assert.equal(res.text, 'mp3-bytes');
});

test('natural listening accepts Jarvis’s page and refuses others', async (t) => {
  const j = await startJarvis(t);
  const open = (origin) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${j.port}/api/listen`, { origin });
    ws.on('open', () => { ws.terminate(); resolve(true); });
    ws.on('error', () => resolve(false));
  });
  assert.equal(await open(j.origin), true);
  assert.equal(await open('http://evil.example'), false);
});

test('Google calendar and email can be read', async (t) => {
  const j = await startJarvis(t);
  assert.match((await j.say("what's on today?")).reply, /Team standup/i);
  assert.match((await j.say('anything important in my email?')).reply, /Ali Khan/);
  assert.equal((await j.post('/api/google/check', { sessionId: 'window-1' })).body.ok, true);
});

test('a proposed event is added only after a click, and only once', async (t) => {
  const j = await startJarvis(t);
  const card = actions(await j.say('book a call with Sara on Friday at 3')).at(-1);
  assert.equal(card.state, 'waiting');
  assert.equal(j.googleWrites().length, 0);
  const body = { sessionId: 'window-1', actionId: card.id, decision: 'approve' };
  assert.equal((await j.post('/api/action', body)).status, 200);
  assert.equal((await j.post('/api/action', body)).status, 409);
  assert.equal(j.googleWrites().length, 1);
  const rows = (await j.post('/api/activity/list')).body.rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tag, 'Done');
});

test('a spoken yes approves, a spoken no cancels', async (t) => {
  const j = await startJarvis(t);
  await j.say('book a call with Sara on Friday at 3');
  await j.say('no');
  assert.equal(j.googleWrites().length, 0);
  await j.say('book a call with Sara on Friday at 3');
  await j.say('yes');
  assert.equal(j.googleWrites().length, 1);
});

test('another window cannot approve a card', async (t) => {
  const j = await startJarvis(t);
  const card = actions(await j.say('book a call with Sara on Friday at 3')).at(-1);
  const res = await j.post('/api/action', { sessionId: 'window-2', actionId: card.id, decision: 'approve' });
  assert.equal(res.status, 409);
  assert.equal(j.googleWrites().length, 0);
});

test('reminders are set, listed and survive a restart', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await j.say('remind me in 20 minutes to check the oven');
  await j.close();
  const again = await startJarvis(t, { dir });
  const list = (await again.post('/api/reminders/list')).body;
  assert.deepEqual(list.coming.map((r) => r.text), ['Check the oven']);
  assert.match((await again.say('what reminders do I have')).reply, /check the oven/i);
});

test('the morning brief includes enquiries and reminders', async (t) => {
  const j = await startJarvis(t);
  await j.post('/api/settings/set', { changes: { briefTime: '00:00' } });
  await j.say('remind me in 1 minute to check the oven');
  await j.post('/api/alerts/poll');
  const res = await j.post('/api/alerts/brief', { action: 'show' });
  assert.equal(res.status, 200);
  const text = JSON.stringify(res.body);
  assert.match(text, /check the oven/i);
  assert.match(text, /Jordan Lee/);
});

test('leads, quotes and the website check work and are saved', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await j.post('/api/business/owner/set', { name: 'Sam Taylor', business: 'Taylor Plumbing' });
  await j.post('/api/business/about/save', { sections: { prices: '- Boiler service: £85' } });
  const leads = (await j.post('/api/business/leads/refresh', { force: true })).body;
  assert.ok(leads.items.length >= 2);
  const quote = (await j.post('/api/business/quotes/draft', { customer: 'Jordan Lee', job: 'Boiler service' })).body;
  assert.equal(quote.quote.total, 85);
  assert.equal((await j.post('/api/business/website/check', { site: 'example.com' })).body.ok, true);
  await j.close();

  const again = await startJarvis(t, { dir });
  assert.equal((await again.post('/api/business/leads/list')).body.items.length, leads.items.length);
  assert.equal((await again.post('/api/business/quotes/list')).body.items.length, 1);
  assert.ok((await again.post('/api/business/website/get')).body.report);
});

test('a quote goes to Drive only after approval', async (t) => {
  const j = await startJarvis(t);
  await j.post('/api/business/about/save', { sections: { prices: '- Boiler service: £85' } });
  const { quote } = (await j.post('/api/business/quotes/draft', { customer: 'Jordan', job: 'Boiler service' })).body;
  const card = (await j.post('/api/business/quotes/drive', { id: quote.id, sessionId: 'window-1' })).body.actions.at(-1);
  assert.equal(j.googleWrites().length, 0);
  await j.post('/api/action', { sessionId: 'window-1', actionId: card.id, decision: 'approve' });
  assert.equal(j.googleWrites()[0].method, 'drive files create');
});

test('the spending limit stops paid replies', async (t) => {
  const j = await startJarvis(t);
  await j.post('/api/settings/set', { changes: { monthlyLimit: 1 } });
  j.app.spend.setTestDollars(5);
  const turn = await j.say('hello');
  assert.match(turn.reply, /paused/i);
  assert.equal(j.brain.calls.length, 0);
});

test('Delete everything removes the data and keeps settings', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await j.post('/api/settings/set', { changes: { monthlyLimit: 33 } });
  await j.post('/api/business/owner/set', { name: 'Sam', business: 'Taylor Plumbing' });
  await j.say('remember that my band is called Northern Static');
  await j.say('remind me in 20 minutes to check the oven');
  assert.equal((await j.post('/api/business/privacy/delete-all', { confirm: 'delete everything' })).status, 200);
  assert.equal((await j.post('/api/memory/list')).body.facts.length, 0);
  assert.equal((await j.post('/api/memory/list')).body.conversations.length, 0);
  assert.equal((await j.post('/api/reminders/list')).body.coming.length, 0);
  assert.equal((await j.get('/api/status')).body.owner.name, '');
  assert.equal((await j.post('/api/settings/get')).body.settings.monthlyLimit, 33);
});
