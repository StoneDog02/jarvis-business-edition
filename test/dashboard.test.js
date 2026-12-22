// /api/agenda and /api/attention: what each window may see, one calendar per Google account, and
// nothing that costs money or reads email. Stand-in gws and throwaway folders.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { startJarvis } from './helpers.js';
import { createGoogle, GoogleError } from '../server/google.js';
import { CACHE_MS, visible } from '../server/dashboard.js';
import { PROJECT_DIR } from '../server/config.js';

const FAKE_GWS = path.join(PROJECT_DIR, 'server', 'fake-gws.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test.afterEach(() => { delete process.env.FAKE_GWS_LOGIN_EMAIL; });

/** The Google reader, noting every call; `fail` makes one account's sign-in expired. */
function watched() {
  const real = createGoogle({ gwsPath: () => FAKE_GWS });
  const seen = { calls: [], fail: new Set() };
  seen.google = {
    async call(method, params, profile) {
      seen.calls.push({ method, account: profile.id });
      if (seen.fail.has(profile.id)) throw new GoogleError('google-login');
      return real.call(method, params, profile);
    },
  };
  seen.lists = () => seen.calls.filter((c) => c.method === 'calendar events list');
  return seen;
}

async function setup(t) {
  const watch = watched();
  const j = await startJarvis(t, { google: watch.google, scope: 'personal' });
  const post = async (url, scope, body = {}) => (await j.post(url, { ...body, scope, sessionId: `w-${scope}` })).body;
  const agenda = (scope, view = 'workspace') => post('/api/agenda', scope, { view });
  const attention = (scope, view = 'workspace') => post('/api/attention', scope, { view });
  const connect = async (scope, email) => {
    process.env.FAKE_GWS_LOGIN_EMAIL = email;
    assert.equal((await post('/api/google/connect', scope)).ok, true);
    for (let i = 0; i < 200; i++) {
      const { pending } = await post('/api/google/status', scope);
      if (pending?.state === 'confirm') { assert.equal((await post('/api/google/confirm', scope, { pending: pending.id })).ok, true); return; }
      await sleep(20);
    }
    throw new Error('sign-in never finished');
  };
  return { j, watch, post, agenda, attention, connect };
}
const standups = (a) => a.events.filter((e) => /^Team standup/.test(e.title) && new Date(e.start).toDateString() === new Date().toDateString());

test('a project sees its workspace, never a sibling; a workspace sees its projects', () => {
  assert.equal(visible('freelance', 'freelance/takeoffs', 'workspace'), true);
  assert.equal(visible('freelance/kava-training', 'freelance/takeoffs', 'workspace'), false);
  assert.equal(visible('personal', 'freelance/takeoffs', 'workspace'), false);
  assert.equal(visible('freelance/takeoffs', 'freelance', 'workspace'), true);
  assert.equal(visible('bodyiq', 'personal', 'workspace'), false);
  assert.equal(visible(null, 'personal', 'workspace'), true);
  assert.equal(visible('bodyiq', 'personal', 'everything'), true);
});

test('one account shared by a workspace and its projects is read once, and labelled as shared', async (t) => {
  const { watch, agenda } = await setup(t);
  const out = await agenda('freelance');
  assert.deepEqual(out.calendars.map((c) => c.name), ['Personal calendar (shared)']);
  assert.equal(watch.lists().length, 1);
  assert.equal(standups(out).length, 1);
  assert.equal(standups(out)[0].calendar, 'Personal calendar (shared)');
  assert.deepEqual((await agenda('personal')).calendars.map((c) => c.name), ['Personal calendar']);
  assert.equal((await agenda('freelance/takeoffs', 'everything')).calendars.length, 1);
});

test('a project with its own account adds it to its workspace view, and a sibling never sees it', async (t) => {
  const { agenda, connect } = await setup(t);
  await connect('freelance/takeoffs', 'takeoffs@example.org');
  const freelance = await agenda('freelance');
  assert.deepEqual(freelance.calendars.map((c) => c.name), ['Personal calendar (shared)', 'Freelance / Takeoffs calendar']);
  assert.ok(freelance.events.some((e) => e.title.includes('[takeoffs@example.org]')));
  for (const scope of ['freelance/kava-training', 'personal', 'bodyiq']) {
    assert.doesNotMatch(JSON.stringify(await agenda(scope)), /takeoffs@example\.org/, scope);
  }
  assert.ok((await agenda('personal', 'everything')).events.some((e) => e.title.includes('[takeoffs@example.org]')));
});

test('a workspace with its own account shows only that, and a failing account never hides the others', async (t) => {
  const { agenda, attention, connect } = await setup(t);
  await connect('bodyiq', 'work@bodyiq.example');
  const own = await agenda('bodyiq');
  assert.deepEqual(own.calendars.map((c) => c.name), ['BODYiQ calendar']);
  assert.ok(own.events.every((e) => !e.title.includes('Team standup') || e.title.includes('[work@bodyiq.example]')));

  const t2 = await setup(t);
  await t2.connect('bodyiq', 'work@bodyiq.example');
  t2.watch.fail.add('bodyiq');
  const all = await t2.agenda('personal', 'everything');
  assert.deepEqual(all.calendars.map((c) => c.problem), [null, 'google-login']);
  assert.ok(all.events.length > 0);
  const items = (await t2.attention('bodyiq')).items;
  assert.equal(items.find((i) => i.type === 'signin').detail, 'Google sign-in has expired');
  assert.equal((await attention('personal')).items.filter((i) => i.type === 'signin').length, 0);
});

test('the agenda is kept a few minutes, and dropped when Jarvis changes a calendar or an account', async (t) => {
  const { j, watch, post, agenda, connect } = await setup(t);
  await agenda('personal');
  await agenda('personal');
  await agenda('freelance');
  assert.equal(watch.lists().length, 1);
  assert.ok(CACHE_MS >= 60_000);

  const said = await j.say('book a call with Sara on Friday at 3', { scope: 'personal', sessionId: 'w-personal' });
  const card = said.events.find((e) => e.type === 'action').action;
  const before = (await agenda('personal')).events.length;
  assert.equal((await post('/api/action', 'personal', { actionId: card.id, decision: 'approve' })).ok, true);
  assert.equal((await agenda('personal')).events.length, before + 1);

  const reads = watch.lists().length;
  await connect('bodyiq', 'work@bodyiq.example');
  await agenda('personal');
  assert.equal(watch.lists().length, reads + 1);
  await post('/api/google/disconnect', 'bodyiq');
  const gone = await agenda('bodyiq');
  assert.deepEqual(gone.calendars.map((c) => c.problem), ['signed-out']);
  assert.equal(gone.events.length, 0);
});

test('loading a dashboard never calls Claude, never reads Gmail and saves no event details', async (t) => {
  const { j, watch, agenda, attention } = await setup(t);
  for (const scope of ['personal', 'bodyiq', 'freelance/takeoffs']) {
    for (const view of ['workspace', 'everything']) { await agenda(scope, view); await attention(scope, view); }
  }
  assert.equal(j.brain.calls.length, 0);
  assert.equal(watch.calls.filter((c) => !c.method.startsWith('calendar')).length, 0);
  const saved = fs.readdirSync(j.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
  assert.doesNotMatch(saved, /Team standup|Lunch with Sara|Design review/);
});

test('needs attention: overdue reminders, waiting cards, enquiries and website problems, each where it belongs', async (t) => {
  const { j, post, attention } = await setup(t);
  const day = (ms) => ms - 24 * 60 * 60 * 1000;
  const write = (scope, file, data) => {
    const dir = path.join(j.dir, 'workspaces', ...scope.split('/').flatMap((p, i) => (i ? ['projects', p] : [p])), 'business');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
  };
  const lead = (id, name) => ({ id, name, what: 'a quote', subject: 's', address: 'a@example.com', receivedAt: day(day(Date.now())), answered: false, urgent: false });
  write('bodyiq', 'leads.json', { checkedAt: day(Date.now()), seen: {}, leads: [lead('one', 'Jordan')] });
  write('freelance', 'leads.json', { checkedAt: Date.now(), seen: {}, leads: [lead('two', 'Priya')] });
  write('freelance/kava-training', 'leads.json', { checkedAt: Date.now(), seen: {}, leads: [lead('three', 'Chris')] });
  write('bodyiq', 'website.json', { site: 'x', checkedAt: Date.now(), bad: 1, warn: 0, rows: [], summary: 'Your website has 1 problem to fix.' });
  j.app.reminders.add('Pay the rent', Date.now() - 60_000, 'bodyiq');
  j.app.reminders.add('Send the drawings', Date.now() - 60_000, 'freelance/kava-training');
  j.app.reminders.add('Later', Date.now() + 3_600_000, 'bodyiq');

  const titles = async (scope, view) => (await attention(scope, view)).items.map((i) => i.title);
  // What wants doing now comes before an ordinary enquiry that is waiting.
  assert.deepEqual(await titles('bodyiq'), ['Your website has 1 problem to fix.', 'Pay the rent', 'Jordan: a quote']);
  assert.deepEqual(await titles('personal'), []);
  assert.deepEqual(await titles('freelance/takeoffs'), ['Priya: a quote']);          // the workspace's, not a sibling's
  assert.deepEqual(await titles('freelance'), ['Send the drawings', 'Priya: a quote', 'Chris: a quote']);
  assert.equal((await titles('personal', 'everything')).length, 6);
  const out = await attention('bodyiq');
  assert.equal(out.enquiries.length, 1);
  assert.equal(out.enquiries[0].here, true);
  assert.deepEqual((await attention('freelance/takeoffs')).enquiries.map((e) => [e.here, !!e.checkedAt]), [[false, true], [true, false]]);

  await j.say('book a call with Sara on Friday at 3', { scope: 'bodyiq', sessionId: 'w-bodyiq' });
  const first = (await attention('bodyiq')).items[0];
  assert.deepEqual([first.type, first.detail], ['approval', 'Waiting for your approval']);
  assert.doesNotMatch(JSON.stringify(first), /sara/i);
  assert.equal((await post('/api/attention', 'nowhere')).kind, 'scope');
});

// The dashboard must reach Google exactly as chat does: same program, same account folder, same
// calendar request. Recorded below the profile-aware layer, where the environment is real.
test('the dashboard reads each calendar with the same account folder and request as chat', async (t) => {
  const ran = [];
  const google = createGoogle({
    gwsPath: () => FAKE_GWS,
    run: (bin, args, options, done) => {
      const params = JSON.parse(args[args.indexOf('--params') + 1] || '{}');
      const { timeMin, timeMax, ...request } = params;
      ran.push({ bin, method: args.slice(1, args.indexOf('--params')).join(' '), dir: options.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR, request });
      return execFile(bin, args, options, done);
    },
  });
  const j = await startJarvis(t, { google, scope: 'personal' });
  const post = async (url, scope, body = {}) => (await j.post(url, { ...body, scope, sessionId: `w-${scope}` })).body;
  process.env.FAKE_GWS_LOGIN_EMAIL = 'work@bodyiq.example';
  await post('/api/google/connect', 'bodyiq');
  let pending;
  for (let i = 0; i < 200 && pending?.state !== 'confirm'; i++) { await sleep(20); ({ pending } = await post('/api/google/status', 'bodyiq')); }
  await post('/api/google/confirm', 'bodyiq', { pending: pending.id });

  for (const scope of ['personal', 'bodyiq']) {
    const reads = () => ran.filter((c) => c.method === 'calendar events list');
    ran.length = 0;
    await j.say('what is on my calendar today', { scope, sessionId: `w-${scope}` });
    const chat = reads().filter((c) => c.request.maxResults === 250);
    assert.ok(chat.length, 'chat read the calendar');
    ran.length = 0;
    await post('/api/agenda', scope);
    const dash = reads();
    assert.equal(dash.length, 1, scope);
    const same = chat.find((c) => c.dir === dash[0].dir);
    assert.ok(same, `${scope}: chat never read from ${dash[0].dir}`);
    assert.deepEqual([dash[0].bin, dash[0].request], [same.bin, same.request]);
    assert.equal(dash[0].dir.endsWith(path.join('google', 'bodyiq')), scope === 'bodyiq');
  }
});
