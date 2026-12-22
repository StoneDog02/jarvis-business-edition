// Reminders: what Done and Dismiss each record, Due and Overdue, Undo, history, and finishing one
// by voice without ever guessing. Stand-in brain and Google, throwaway folders, a test clock.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startJarvis, tempDir } from './helpers.js';
import { createReminderStore, stageOf } from '../server/reminders.js';
import { createClock } from '../server/test-clock.js';
import { alertAnswer } from '../server/alerts.js';
import { findReminder } from '../server/reminder-match.js';
import { remindersOn } from '../public/js/reminder-lists.js';
import { foldSummary } from '../public/js/alert-notes.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

async function setup(t, { scope = 'personal', dir = tempDir(t) } = {}) {
  const clock = createClock({ testMode: true });
  const reminders = createReminderStore({ root: dir, now: clock.now });
  const j = await startJarvis(t, { dir, scope, clock, reminders });
  const post = async (url, body = {}) => (await j.post(url, { scope, sessionId: 'w1', ...body })).body;
  const poll = () => post('/api/alerts/poll');
  const act = (id, action) => post('/api/alerts/act', { key: `rem|${id}`, action });
  const list = () => post('/api/reminders/list');
  const state = (id) => reminders.get(id).state;
  const say = (text, extra = {}) => j.say(text, { scope, sessionId: 'w1', ...extra });
  const add = (text, inMs, where = scope) => reminders.add(text, clock.now() + inMs, where);
  return { j, clock, reminders, post, poll, act, list, state, say, add };
}

test('due for 15 minutes, then overdue; a snoozed one counts from when it comes back', () => {
  const at = Date.parse('2027-03-01T10:00:00');
  const r = { state: 'showing', dueAt: at };
  assert.equal(stageOf(r, at - 1), 'upcoming');
  assert.equal(stageOf(r, at), 'due');
  assert.equal(stageOf(r, at + 15 * MIN - 1), 'due');
  assert.equal(stageOf(r, at + 15 * MIN), 'overdue');
  assert.equal(stageOf({ state: 'missed', dueAt: at }, at + 1), 'overdue', 'missed while closed');
  const snoozed = { state: 'snoozed', dueAt: at, snoozeUntil: at + 30 * MIN };
  assert.equal(stageOf(snoozed, at + 20 * MIN), 'upcoming');
  assert.equal(stageOf(snoozed, at + 31 * MIN), 'due');
  assert.equal(stageOf({ state: 'completed', dueAt: at }, at + DAY), 'completed');
});

test('spoken answers: done words complete, dismiss words only clear; meetings are unchanged', () => {
  for (const said of ['done', 'I did it', "I've done it", 'Jarvis, I’ve done that', 'mark it done']) assert.equal(alertAnswer(said, 'reminder'), 'complete', said);
  for (const said of ['dismiss', 'clear it', 'got it', 'dismiss that']) assert.equal(alertAnswer(said, 'reminder'), 'dismiss', said);
  assert.equal(alertAnswer('done', 'headsup'), 'dismiss');
  assert.equal(alertAnswer('done', 'spend'), 'dismiss');
  assert.equal(alertAnswer('snooze', 'reminder'), 'snooze');
});

test('Done records completed, Dismiss records dismissed, and Undo brings either back', async (t) => {
  const { add, poll, act, post, state, clock, list } = await setup(t);
  const a = add('Pay the rent', MIN);
  const b = add('Call Mum', MIN);
  clock.set({ addMs: 2 * MIN });
  const shown = await poll();
  assert.deepEqual(shown.alerts.find((v) => v.key === `rem|${a.id}`).buttons.map((x) => x[1]), ['complete', 'snooze', 'dismiss']);
  assert.equal((await act(a.id, 'complete')).state, 'completed');
  assert.equal((await act(b.id, 'dismiss')).state, 'dismissed');
  assert.deepEqual((await list()).history.map((r) => r.state).sort(), ['completed', 'dismissed']);
  assert.equal((await post('/api/reminders/resolve', { id: a.id, how: 'dismissed' })).kind, 'gone', 'one is never turned into the other');
  assert.equal(state(a.id), 'completed');
  await post('/api/reminders/reopen', { id: a.id });
  assert.equal(state(a.id), 'showing');
  const after = await poll();
  assert.equal(after.announce.filter((x) => x.key.startsWith('rem|')).length, 0, 'no second chime');
  assert.ok(after.alerts.some((v) => v.key === `rem|${a.id}`));
});

test('an upcoming one can be done from the page, and Undo leaves it waiting', async (t) => {
  const { add, post, state, poll } = await setup(t);
  const r = add('Water the plants', DAY);
  await post('/api/reminders/resolve', { id: r.id, how: 'completed' });
  assert.equal(state(r.id), 'completed');
  await post('/api/reminders/reopen', { id: r.id });
  assert.equal(state(r.id), 'pending');
  assert.equal((await poll()).alerts.filter((v) => v.kind === 'reminder').length, 0);
});

test('“Got it” on While you were away resolves nothing: they stay overdue', async (t) => {
  const { add, poll, post, state, clock, list, j } = await setup(t);
  const r = add('Post the letter', 5 * MIN);
  await poll();
  clock.set({ addMs: 60 * MIN });
  assert.ok((await poll()).away);
  await post('/api/alerts/act', { key: 'away', action: 'gotit' });
  assert.equal(state(r.id), 'missed');
  assert.equal((await poll()).away, null);
  assert.equal((await list()).missed[0].stage, 'overdue');
  const item = (await post('/api/attention', { view: 'workspace' })).items.find((i) => i.ref === r.id);
  assert.equal(item.detail, 'Overdue');
  // New words only, without picking a new time.
  const was = (await list()).missed[0];
  assert.equal((await j.post('/api/reminders/change', { id: r.id, day: was.day, time: was.time, text: 'Post the parcel' })).status, 200);
  assert.equal(state(r.id), 'missed');
});

test('old records load unchanged; history lasts 90 days; clearing never touches unfinished ones', async (t) => {
  const dir = tempDir(t);
  const now = Date.now();
  fs.mkdirSync(path.join(dir, 'reminders'), { recursive: true });
  const old = (id, state, days) => ({ id, text: id, dueAt: now - days * DAY, doneAt: now - days * DAY, createdAt: now - days * DAY, state });
  fs.writeFileSync(path.join(dir, 'reminders', 'reminders.json'), JSON.stringify({ nextNo: 5, reminders: [old('r1', 'dismissed', 30), old('r2', 'dismissed', 91), old('r3', 'completed', 89), old('r4', 'missed', 200)] }));
  const { list, post, state, add } = await setup(t, { dir });
  const open = add('Still to do', DAY);
  const got = await list();
  assert.deepEqual(got.history.map((r) => [r.id, r.state]), [['r1', 'dismissed'], ['r3', 'completed']]);
  assert.equal(got.missed[0].id, 'r4');
  const out = await post('/api/reminders/clear-history', { ids: ['r1', 'r3', 'r4', open.id] });
  assert.equal(out.removed, 2);
  assert.equal(state('r4'), 'missed');
  assert.equal(state(open.id), 'pending');
});

// ---------------------------------------------------------------- by voice

test('“I’ve done the rent one” completes it; two that fit are asked about, then chosen', async (t) => {
  const { add, say, state } = await setup(t);
  const rent = add('Pay the rent', DAY);
  const call = add('Call Brian', DAY);
  const mail = add('Email Brian the quote', 2 * DAY);
  const first = await say("I've done the rent one");
  assert.equal(state(rent.id), 'completed');
  assert.match(first.reply, /marked “Pay the rent” as done/);
  assert.ok(first.events.some((e) => e.type === 'reminder' && e.kind === 'completed'));

  const asked = await say('mark the Brian reminder done');
  assert.match(asked.reply, /Which one/);
  assert.deepEqual([state(call.id), state(mail.id)], ['pending', 'pending']);
  await say('the quote one');
  assert.deepEqual([state(call.id), state(mail.id)], ['pending', 'completed']);
});

test('“that reminder” means the alert on top', async (t) => {
  const { add, say, state, poll, clock } = await setup(t);
  const a = add('Feed the cat', MIN);
  const b = add('Lock the shed', 2 * MIN);
  clock.set({ addMs: 3 * MIN });
  await poll();
  await say('I finished that reminder', { alertKey: `rem|${a.id}` });
  assert.deepEqual([state(a.id), state(b.id)], ['completed', 'showing']);
  await say("I've done it", { alertKey: `rem|${b.id}` });
  assert.equal(state(b.id), 'completed');
});

test('the matching rule never guesses', () => {
  const now = Date.parse('2027-03-01T10:00:00');
  const rem = (id, text, scope, inMs = DAY, state = 'pending') => ({ id, text, scope, state, dueAt: now + inMs });
  const open = [rem('r1', 'call Brian', 'personal'), rem('r2', 'pay the rent', 'personal'), rem('r3', 'send Kai the plan', 'bodyiq')];
  const find = (said, reference, extra = {}) => findReminder({ open, canSee: (r) => r.scope === 'personal', said, reference, now, ...extra });
  assert.equal(find("I've done the rent one", 'rent').match.id, 'r2');
  assert.equal(find('I finished calling Brian', 'calling Brian').match.id, 'r1');
  assert.ok(find("I've done the Brian invoice", 'Brian invoice').ask, 'a word that doesn’t fit means ask');
  assert.ok(find("I've done the dentist one", 'dentist').none);
  assert.ok(find("I've done it", 'rent').refused, 'words they never said');
  assert.ok(find("I haven't done the rent one", 'rent').refused);
  assert.ok(find('I finished that reminder', '').ask, 'nothing due and no alert: ask');
  assert.equal(find("I've done the Kai plan", 'Kai plan').elsewhere.id, 'r3', 'another workspace’s is not completed');
  assert.ok(find('that one, the rent, is done', '', { topId: 'r1' }).ask, 'they named a different one from the alert');
  assert.equal(find('yes', '', { offered: ['r1'] }).match.id, 'r1');
  assert.ok(find('yes', '', {}).ask);
});

test('a finished reminder is never matched again, and a workspace never finishes another’s by name', async (t) => {
  const { add, say, state, reminders } = await setup(t, { scope: 'freelance/takeoffs' });
  const parent = add('Invoice the builder', DAY, 'freelance');
  const sibling = add('Order the timber', DAY, 'freelance/kava-training');
  await say("I've done the invoice one");
  assert.equal(state(parent.id), 'completed');
  const again = await say("I've done the invoice one");
  assert.match(again.reply, /no unresolved reminder/);
  await say("I've done the timber one");
  assert.equal(state(sibling.id), 'pending');
  assert.equal(reminders.open().length, 1);
});

// ---------------------------------------------------------------- the page

test('the tabs: what is on each, the counts, and older history behind “Show older”', () => {
  const now = Date.parse('2027-03-15T12:00:00');
  const row = (id, state, stage, at, extra = {}) => ({ id, state, stage, at, context: 'Personal', ...extra });
  const lists = {
    coming: [row('u', 'pending', 'upcoming', now + DAY), row('d', 'showing', 'due', now - MIN)],
    missed: [row('o', 'missed', 'overdue', now - DAY)],
    history: [row('c', 'completed', 'completed', now, { doneAt: now }), row('x', 'dismissed', 'dismissed', now - DAY, { doneAt: now - DAY }), row('old', 'completed', 'completed', now - 20 * DAY, { doneAt: now - 20 * DAY, context: 'BodyIQ' })],
  };
  const tab = (name, extra) => remindersOn(name, lists, { now, ...extra });
  assert.deepEqual(tab('active').groups.map((g) => [g.title, g.rows.map((r) => r.id)]), [['Overdue', ['o']], ['Due', ['d']], ['Upcoming', ['u']]]);
  assert.deepEqual(tab('active').counts, { active: 3, overdue: 1, completed: 2, all: 6 });
  assert.deepEqual(tab('overdue').groups.map((g) => g.title), ['Overdue']);
  assert.deepEqual([tab('completed').groups.map((g) => g.title), tab('completed').older], [['Today'], 1]);
  assert.equal(tab('completed', { showOlder: true }).groups.length, 2);
  assert.deepEqual(tab('completed').clearIds, ['c', 'old']);
  assert.deepEqual(tab('all').groups.map((g) => g.title), ['Overdue', 'Due', 'Upcoming', 'Today', 'Yesterday']);
  assert.deepEqual(tab('all', { only: 'BodyIQ' }).counts, { active: 0, overdue: 0, completed: 1, all: 1 });
});

test('the folded count calls a just-due reminder due, not overdue', () => {
  assert.equal(foldSummary([{ kind: 'reminder', stage: 'due' }, { kind: 'reminder', stage: 'overdue' }]), '2 more · 1 overdue');
});
