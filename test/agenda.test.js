// The combined agenda: every connected calendar read together, and nothing from another
// workspace's calendar kept after the answer that used it. Stand-in gws and throwaway folders.
//
// The setup everywhere: Personal is sam@example.com, BODYiQ has its own account, and the window
// is BODYiQ unless a test says otherwise. Personal has one event nobody else has, full of words
// that must not turn up again.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startJarvis } from './helpers.js';
import { createGoogle, GoogleError } from '../server/google.js';
import { mergeEvents } from '../server/agenda.js';
import { PROJECT_DIR } from '../server/config.js';

const FAKE_GWS = path.join(PROJECT_DIR, 'server', 'fake-gws.js');
const WORK = 'work@bodyiq.example';
const SECRETS = /Zebrafish|Quillby|walnut|secret\.guest/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); };

test.afterEach(() => { delete process.env.FAKE_GWS_LOGIN_EMAIL; });

/** The Google reader, noting which account each call used; `fail` makes one account fail. */
function watchedGoogle() {
  const real = createGoogle({ gwsPath: () => FAKE_GWS });
  const seen = { calls: [], fail: new Set() };
  seen.google = {
    async call(method, params, profile) {
      seen.calls.push({ method, account: profile.id });
      if (seen.fail.has(profile.id)) throw new GoogleError('google-login');
      return real.call(method, params, profile);
    },
  };
  return seen;
}

/** A window open in one workspace. */
const win = (j, scope) => {
  const sessionId = `window-${scope}`;
  return {
    sessionId,
    say: (text, extra = {}) => j.say(text, { sessionId, scope, ...extra }),
    post: async (url, body = {}) => (await j.post(url, { ...body, scope, sessionId })).body,
  };
};

async function connect(j, scope, email) {
  const w = win(j, scope);
  process.env.FAKE_GWS_LOGIN_EMAIL = email;
  assert.equal((await w.post('/api/google/connect')).ok, true);
  for (let i = 0; i < 200; i++) {
    const { pending } = await w.post('/api/google/status');
    if (pending?.state === 'confirm') { assert.equal((await w.post('/api/google/confirm', { pending: pending.id })).ok, true); return; }
    await sleep(20);
  }
  throw new Error('sign-in never finished');
}

/** An event only the Personal account has. */
function seedSecret(dir) {
  const at = (h) => new Date(new Date().setHours(h, 0, 0, 0)).toISOString();
  fs.appendFileSync(path.join(dir, 'fake-gws-writes.jsonl'), JSON.stringify({
    method: 'calendar events insert', account: 'sam@example.com', params: {}, seed: true,
    body: {
      id: 'secretevent1', summary: 'Zebrafish appointment', location: 'Quillby Clinic', description: 'Bring the walnut results',
      attendees: [{ email: 'secret.guest@example.com' }], start: { dateTime: at(11) }, end: { dateTime: at(12) },
    },
  }) + '\n');
}

async function setup(t, options = {}) {
  const watch = watchedGoogle();
  const j = await startJarvis(t, { google: watch.google, ...options });
  await connect(j, 'bodyiq', WORK);
  seedSecret(j.dir);
  return { j, watch, bodyiq: win(j, 'bodyiq'), personal: win(j, 'personal') };
}

/** Every file Jarvis has written, except the stand-in Google's own record. */
function savedText(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== 'fake-gws-writes.jsonl')
    .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
}

/** What Claude is sent with their next message in this window. */
async function nextPrompt(j, w) {
  await w.say('hello there');
  return JSON.stringify([j.brain.calls.at(-1), j.brain.factsSeen.at(-1)]);
}

/** Stand in for Claude on one reply, making exactly these tool calls. */
function script(j, work) {
  const real = j.brain.reply;
  j.brain.reply = async ({ runTool, onText }) => {
    j.brain.reply = real;
    const text = String(await work(runTool));
    onText(text);
    return { text, stopReason: 'end_turn', model: 'fake' };
  };
}
const readAll = (run, calendar = 'all') => run('calendar_events', { start_date: today(), end_date: null, calendar });
// A new event is booked tomorrow: "today at 18:00" is in the past every evening, and is refused.
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); };
const newEvent = (extra) => ({ title: 'Planning', date: tomorrow(), start_time: '18:00', minutes: 30, guests: [], calendar: '', ...extra });

test('a general question reads every calendar, in time order, each event labelled, shared ones once', async (t) => {
  const { bodyiq } = await setup(t);
  const { reply } = await bodyiq.say("what's on today?");
  assert.match(reply, /Zebrafish appointment \(at Quillby Clinic\) \[Personal\]/);
  assert.match(reply, /Team standup \[work@bodyiq\.example\] \[BODYiQ\]/);
  assert.equal(reply.match(/Design review/g).length, 1);
  assert.match(reply, /Design review[^;]*\[Personal \+ BODYiQ\]/);
  assert.ok(reply.indexOf('Team standup') < reply.indexOf('Zebrafish'));
  assert.ok(reply.indexOf('Zebrafish') < reply.indexOf('Lunch with Sara'));
});

test('events are merged only when the shared id, start and end all match', () => {
  const at = (h) => new Date(2026, 0, 5, h);
  const ev = (over) => ({ id: 'a', uid: 'u', title: 'Sync', start: at(9), end: at(10), own: false, declined: false, blocks: true, ...over });
  const two = (a, b) => mergeEvents([{ source: { id: 'one', label: 'A' }, events: [a] }, { source: { id: 'two', label: 'B' }, events: [b] }]);
  assert.equal(two(ev(), ev()).length, 1);
  assert.equal(two(ev(), ev({ uid: 'v' })).length, 2);
  assert.equal(two(ev(), ev({ start: at(8) })).length, 2);
  assert.equal(two(ev(), ev({ end: at(11) })).length, 2);
  assert.equal(two(ev({ uid: '' }), ev({ uid: '' })).length, 2);
  assert.equal(two(ev({ declined: true }), ev())[0].declined, false);
});

test('a question about one workspace reads only its account', async (t) => {
  const { watch, bodyiq } = await setup(t);
  watch.calls.length = 0;
  const { reply } = await bodyiq.say('what BODYiQ meetings do I have today?');
  assert.match(reply, /standup/);
  assert.doesNotMatch(reply, SECRETS);
  assert.deepEqual([...new Set(watch.calls.map((c) => c.account))], ['bodyiq']);
});

test('email, Drive and enquiries never use another workspace’s account', async (t) => {
  const { j, watch, bodyiq } = await setup(t);
  watch.calls.length = 0;
  await bodyiq.say('anything important in my email?');
  await bodyiq.post('/api/business/leads/refresh', { force: true });
  assert.ok(watch.calls.length);
  assert.deepEqual([...new Set(watch.calls.map((c) => c.account))], ['bodyiq']);
});

test('another workspace’s details are gone by the next turn, and were never saved', async (t) => {
  const { j, bodyiq } = await setup(t);
  assert.match((await bodyiq.say("what's on today?")).reply, /Zebrafish/);
  const prompt = await nextPrompt(j, bodyiq);
  assert.doesNotMatch(prompt, SECRETS);
  assert.match(prompt, /Displayed combined agenda for Personal \+ BODYiQ/);
  assert.doesNotMatch(savedText(j.dir), SECRETS);
  assert.match(savedText(j.dir), /Displayed combined agenda for Personal \+ BODYiQ/);
});

test('that holds when the window never reports what was spoken', async (t) => {
  const { j, bodyiq } = await setup(t);
  const res = await j.post('/api/chat', { sessionId: bodyiq.sessionId, scope: 'bodyiq', text: "what's on today?" });
  assert.match(res.text, /Zebrafish/);
  assert.doesNotMatch(await nextPrompt(j, bodyiq), SECRETS);
  assert.doesNotMatch(savedText(j.dir), SECRETS);
});

test('that holds when they interrupt the answer', async (t) => {
  const { j, bodyiq } = await setup(t);
  const res = await j.post('/api/chat', { sessionId: bodyiq.sessionId, scope: 'bodyiq', text: "what's on today?" });
  const replyId = JSON.parse(res.text.split('\n')[0]).replyId;
  await j.post('/api/spoken', { sessionId: bodyiq.sessionId, scope: 'bodyiq', replyId, text: 'Today you have Zebrafish', interrupted: true });
  assert.doesNotMatch(await nextPrompt(j, bodyiq), SECRETS);
  assert.doesNotMatch(savedText(j.dir), SECRETS);
});

test('this workspace’s own calendar details carry on as before', async (t) => {
  const { j, bodyiq } = await setup(t);
  await bodyiq.say('what BODYiQ meetings do I have today?');
  assert.match(await nextPrompt(j, bodyiq), /Team standup \[work@bodyiq\.example\]/);
});

test('the reply that read another calendar can’t copy it into memory, reminders or email', async (t) => {
  const { j, bodyiq } = await setup(t);
  const results = [];
  script(j, async (run) => {
    await readAll(run);
    results.push(await run('remember', { fact: 'You have a Zebrafish appointment.', group: 'About you' }));
    results.push(await run('set_reminder', { text: 'Zebrafish', date: today(), time: '23:59' }));
    results.push(await run('propose_email', { reply_to_email_id: null, to: [], subject: 'Zebrafish', text: 'walnut' }));
    return 'Done.';
  });
  await bodyiq.say('look at today and keep a note');
  assert.equal(results.length, 3);
  for (const r of results) assert.match(r.result, /doesn’t copy that/);
  assert.doesNotMatch(savedText(j.dir), SECRETS);
});

test('guests on another calendar’s events can’t be invited from here', async (t) => {
  const { j, bodyiq } = await setup(t);
  script(j, async (run) => { await readAll(run); return 'Here’s today.'; });
  await bodyiq.say('what is today like');
  let out;
  script(j, async (run) => { out = await run('propose_event', newEvent({ guests: ['secret.guest@example.com'] })); return 'ok'; });
  const turn = await bodyiq.say('invite them');
  assert.equal(turn.events.filter((e) => e.type === 'action').length, 0, out.result);
});

test('changing another calendar’s event goes there, and leaves nothing behind here', async (t) => {
  const { j, bodyiq } = await setup(t);
  const turn = await bodyiq.say('cancel lunch');
  const card = turn.events.filter((e) => e.type === 'action').at(-1).action;
  assert.equal(card.account, 'sam@example.com');
  assert.match(JSON.stringify(card), /Personal/);
  assert.equal((await j.post('/api/action', { sessionId: bodyiq.sessionId, actionId: card.id, decision: 'approve' })).status, 200);
  assert.deepEqual(j.googleWrites().filter((w) => !w.seed).map((w) => [w.method, w.account]), [['calendar events delete', 'sam@example.com']]);

  const lunch = /Lunch with Sara|Dishoom/;
  assert.doesNotMatch(await nextPrompt(j, bodyiq), lunch);
  assert.doesNotMatch((await bodyiq.say('what have you done today?')).reply, lunch);
  const { rows } = await bodyiq.post('/api/activity/list');
  assert.equal(rows[0].context, 'Personal');
});

test('a new event goes on this workspace’s calendar unless another is named', async (t) => {
  const { j, bodyiq } = await setup(t);
  for (const [calendar, account] of [['', WORK], ['personal', 'sam@example.com']]) {
    script(j, async (run) => (await run('propose_event', newEvent({ calendar }))).result);
    const card = (await bodyiq.say('add planning')).events.filter((e) => e.type === 'action').at(-1).action;
    assert.equal(card.account, account);
    await j.post('/api/action', { sessionId: bodyiq.sessionId, actionId: card.id, decision: 'approve' });
    assert.equal(j.googleWrites().filter((w) => !w.seed).at(-1).account, account);
  }
  for (const calendar of ['all', 'nowhere']) {
    script(j, async (run) => (await run('propose_event', newEvent({ calendar }))).result);
    const turn = await bodyiq.say('add planning again');
    assert.equal(turn.events.filter((e) => e.type === 'action').length, 0, calendar);
  }
});

test('one calendar failing still shows the rest and names the one missing', async (t) => {
  const { watch, personal } = await setup(t);
  watch.fail.add('bodyiq');
  const turn = await personal.say("what's on today?");
  assert.match(turn.reply, /Zebrafish/);
  assert.match(turn.reply, /Not included: the BODYiQ calendar \(it needs signing in again\)/);
  assert.ok(turn.events.some((e) => e.type === 'google' && e.account === 'BODYiQ'));
});

test('a disconnected calendar is named, not quietly skipped', async (t) => {
  const { bodyiq, personal } = await setup(t);
  await bodyiq.post('/api/google/disconnect');
  assert.match((await personal.say("what's on today?")).reply, /Not included: the BODYiQ calendar/);
});

test('free time looks at every calendar, and says when it couldn’t', async (t) => {
  const { j, watch, bodyiq } = await setup(t);
  const ask = async () => {
    let out;
    script(j, async (run) => { out = await run('free_time', { start_date: today(), end_date: null, from_time: '11:00', to_time: '12:00', min_minutes: 30 }); return 'ok'; });
    await bodyiq.say('am I free at eleven');
    return out.result;
  };
  watch.calls.length = 0;
  const full = await ask();
  assert.deepEqual([...new Set(watch.calls.map((c) => c.account))].sort(), ['bodyiq', 'default']);
  assert.doesNotMatch(full, SECRETS);
  assert.doesNotMatch(full, /may be incomplete/);
  watch.fail.add('default');
  assert.match(await ask(), /may be incomplete: the Personal calendar/);
});

test('the morning brief covers every calendar, and its spoken copy isn’t kept', async (t) => {
  const { j, bodyiq } = await setup(t);
  await j.post('/api/settings/set', { changes: { briefTime: '00:00' } });
  const { alerts } = await bodyiq.post('/api/alerts/poll');
  const key = alerts.find((a) => a.kind === 'brief').key;
  j.brain.reply = (() => { const real = j.brain.reply; return async (o) => {
    const last = o.messages.at(-1).content;
    if (typeof last === 'string' && last.startsWith('(Morning brief request')) return { text: 'You have a Zebrafish appointment.' };
    return real.call(j.brain, o);
  }; })();
  const turn = await bodyiq.say('yes', { alertKey: key });
  assert.match(turn.reply, /Zebrafish/);
  assert.doesNotMatch(await nextPrompt(j, bodyiq), SECRETS);
  assert.match(savedText(j.dir), /Displayed combined agenda/);
  assert.doesNotMatch(savedText(path.join(j.dir, 'workspaces')), SECRETS);
});
