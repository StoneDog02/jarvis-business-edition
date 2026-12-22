// The Attention page: what each row may do, the approval safeguards, and enquiries shared between
// workspaces that read one mailbox. Stand-in gws and throwaway folders.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startJarvis } from './helpers.js';
import { createGoogle, GoogleError } from '../server/google.js';
import { actionsFor, attentionList, filterOf, switchLabel, ageText } from '../public/js/attention.js';
import { PROJECT_DIR } from '../server/config.js';

const FAKE_GWS = path.join(PROJECT_DIR, 'server', 'fake-gws.js');
const HOUR = 60 * 60 * 1000;

async function setup(t, overrides = {}) {
  const calls = [];
  const real = createGoogle({ gwsPath: () => FAKE_GWS });
  const google = { async call(method, params, profile) { calls.push(method); return real.call(method, params, profile); } };
  const j = await startJarvis(t, { google, scope: 'personal', ...overrides });
  const post = async (url, scope, body = {}, sessionId = `w-${scope}`) => (await j.post(url, { ...body, scope, sessionId })).body;
  const attention = (scope, view = 'workspace', sessionId) => post('/api/attention', scope, { view }, sessionId);
  /** Saved enquiries, as a check would have left them. */
  const saveLeads = (scope, leads) => {
    const dir = path.join(j.dir, 'workspaces', ...scope.split('/').flatMap((p, i) => (i ? ['projects', p] : [p])), 'business');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'leads.json'), JSON.stringify({ checkedAt: Date.now(), seen: {}, leads }));
  };
  return { j, post, attention, saveLeads, calls };
}
const RECEIVED = Date.now() - 30 * HOUR;   // one time for all: the list is sorted by it
const lead = (id, extra = {}) => ({ id, name: 'Jordan Lee', what: 'a quote', subject: 'Boiler', address: 'jordan@example.org', receivedAt: RECEIVED, answered: false, urgent: false, ...extra });
const enquiries = (out) => out.items.filter((i) => i.type === 'enquiry').map((i) => `${i.scope} ${i.ref}`);

// ---------------------------------------------------------------- what a row offers

test('a row from another workspace only offers to switch, and says to which', () => {
  for (const type of ['reminder', 'enquiry', 'signin', 'website']) {
    const out = actionsFor({ type, here: false, context: 'Freelance / Takeoffs' });
    assert.deepEqual(out.primary, ['switch', 'Switch to Takeoffs'], type);
    assert.equal(out.secondary, null, type);
  }
  assert.equal(switchLabel('BODYiQ'), 'Switch to BODYiQ');
  assert.deepEqual(actionsFor({ type: 'reminder', here: true }).primary, ['done', 'Done']);
  assert.deepEqual(actionsFor({ type: 'enquiry', here: true }).secondary, ['not-enquiry', 'Not an enquiry']);
});

test('no row can approve anything: another window’s card offers nothing, or only Dismiss once failed', () => {
  const names = [];
  for (const mine of [true, false]) {
    for (const here of [true, false]) {
      for (const state of ['waiting', 'failed']) {
        const out = actionsFor({ type: 'approval', mine, here, state, context: 'BODYiQ', expiresAt: 5 * 60000 }, 0);
        names.push(`${mine} ${here} ${state}: ${out.primary?.[0] || '-'}`);
      }
    }
  }
  assert.deepEqual(names, [
    'true true waiting: review', 'true true failed: review', 'true false waiting: review', 'true false failed: review',
    'false true waiting: -', 'false true failed: dismiss-failed', 'false false waiting: -', 'false false failed: switch',
  ]);
  assert.match(actionsFor({ type: 'approval', state: 'waiting', expiresAt: 4 * 60000 }, 0).note, /cancels itself in 4 min/);
});

test('one list for Home and Attention: the Claude problem counts, filters add up, ages are honest', () => {
  const attention = { items: [{ type: 'approval' }, { type: 'reminder' }, { type: 'enquiry' }, { type: 'signin' }, { type: 'website' }] };
  const items = attentionList(attention, 'bad-key');
  assert.equal(items.length, 6);
  assert.equal(items[0].type, 'claude');
  assert.equal(attentionList(attention, 'ok').length, 5);
  assert.equal(items.filter((i) => filterOf(i.type) === 'issue').length, 3);
  assert.equal(ageText({ type: 'reminder', at: HOUR }, 3 * HOUR), 'Due 2 h ago');
  assert.equal(ageText({ type: 'signin' }, 2 * HOUR), '', 'no start time is made up');
});

// ---------------------------------------------------------------- shared mailboxes

test('an email saved by several workspaces on one mailbox shows once; look-alikes stay apart', async (t) => {
  const { attention, saveLeads, post, calls } = await setup(t);
  // Freelance, Takeoffs and BODYiQ all read the default mailbox here. "same" is one email saved
  // three times; "other" looks exactly like it but is a different email.
  saveLeads('freelance', [lead('same00'), lead('other0')]);
  saveLeads('freelance/takeoffs', [lead('same00')]);
  saveLeads('bodyiq', [lead('same00')]);

  assert.deepEqual(enquiries(await attention('freelance')), ['freelance same00', 'freelance other0']);
  assert.deepEqual(enquiries(await attention('freelance/takeoffs')), ['freelance/takeoffs same00', 'freelance other0'], 'its own copy first');
  assert.equal(enquiries(await attention('personal', 'everything')).length, 2);
  calls.length = 0;

  assert.equal((await post('/api/business/leads/dismiss', 'freelance/takeoffs', { id: 'same00' })).ok, true);
  for (const scope of ['freelance', 'freelance/takeoffs', 'bodyiq']) {
    assert.ok(!enquiries(await attention(scope)).some((e) => e.endsWith('same00')), scope);
  }
  assert.deepEqual(enquiries(await attention('freelance')), ['freelance other0'], 'the look-alike is untouched');
  assert.deepEqual(calls.filter((m) => m.startsWith('gmail')), [], 'saved data only');
});

test('a copy already answered settles the pair', async (t) => {
  const { attention, saveLeads } = await setup(t);
  saveLeads('freelance', [lead('same00')]);
  saveLeads('freelance/takeoffs', [lead('same00', { answered: true })]);
  assert.deepEqual(enquiries(await attention('freelance')), []);
});

test('the same id in another mailbox is another email, and dismissing one leaves it', async (t) => {
  const { j, attention, saveLeads, post } = await setup(t);
  process.env.FAKE_GWS_LOGIN_EMAIL = 'work@bodyiq.example';
  t.after(() => { delete process.env.FAKE_GWS_LOGIN_EMAIL; });
  await post('/api/google/connect', 'bodyiq');
  let pending;
  for (let i = 0; i < 200 && pending?.state !== 'confirm'; i++) { await new Promise((r) => setTimeout(r, 20)); ({ pending } = await post('/api/google/status', 'bodyiq')); }
  await post('/api/google/confirm', 'bodyiq', { pending: pending.id });

  saveLeads('freelance', [lead('shared')]);
  saveLeads('bodyiq', [lead('shared')]);
  const bodyiqFile = path.join(j.dir, 'workspaces', 'bodyiq', 'business', 'leads.json');
  const saved = JSON.parse(fs.readFileSync(bodyiqFile, 'utf8'));
  fs.writeFileSync(bodyiqFile, JSON.stringify({ ...saved, google: { id: 'bodyiq', email: 'work@bodyiq.example' } }));

  const all = () => attention('personal', 'everything').then(enquiries);
  assert.deepEqual((await all()).sort(), ['bodyiq shared', 'freelance shared']);
  await post('/api/business/leads/dismiss', 'freelance', { id: 'shared' });
  assert.deepEqual(await all(), ['bodyiq shared']);
});

// ---------------------------------------------------------------- approvals

test('another window can never approve a card, and can dismiss it only once it has failed', async (t) => {
  let fail = true;
  const writes = [];
  const googleWriter = { async write(method) { writes.push(method); if (fail) throw new GoogleError('google-login'); return {}; } };
  const { j, post, attention } = await setup(t, { googleWriter });
  const turn = await j.say('book a call with Sara on Friday at 3', { scope: 'bodyiq', sessionId: 'w-one' });
  const card = turn.events.find((e) => e.type === 'action').action;
  const item = async (scope, sessionId) => (await attention(scope, 'workspace', sessionId)).items.find((i) => i.type === 'approval');

  assert.equal((await item('bodyiq', 'w-one')).mine, true);
  const theirs = await item('bodyiq', 'w-two');
  assert.deepEqual([theirs.mine, theirs.ref, theirs.state], [false, card.id, 'waiting']);
  assert.ok(theirs.at && theirs.expiresAt > theirs.at);
  assert.equal(JSON.stringify(theirs).includes('w-one'), false, 'another window’s id is never sent out');

  assert.equal((await post('/api/action', 'bodyiq', { actionId: card.id, decision: 'approve' }, 'w-two')).kind, 'stale');
  assert.equal((await post('/api/attention/dismiss-failed', 'bodyiq', { actionId: card.id }, 'w-two')).kind, 'gone', 'a waiting card is left alone');
  assert.equal(writes.length, 0);

  await post('/api/action', 'bodyiq', { actionId: card.id, decision: 'approve' }, 'w-one');   // fails: sign-in
  assert.equal((await item('bodyiq', 'w-two')).state, 'failed');
  assert.equal((await post('/api/attention/dismiss-failed', 'personal', { actionId: card.id })).kind, 'gone', 'not from another workspace');
  assert.equal((await post('/api/attention/dismiss-failed', 'bodyiq', { actionId: card.id }, 'w-two')).ok, true);
  assert.equal(await item('bodyiq', 'w-two'), undefined);
  fail = false;
  await post('/api/action', 'bodyiq', { actionId: card.id, decision: 'retry' }, 'w-one');
  assert.equal(writes.length, 1, 'a dismissed card can’t be run again');
});

// ---------------------------------------------------------------- reminders

test('a reminder that has just come due can be marked done or snoozed; a future one can’t', async (t) => {
  const { j, post, attention } = await setup(t);
  j.app.reminders.add('Pay the rent', Date.now() - 1000, 'bodyiq');
  j.app.reminders.add('Ring the bank', Date.now() - 1000, 'bodyiq');
  j.app.reminders.add('Later', Date.now() + HOUR, 'bodyiq');
  const due = (await attention('bodyiq')).items.filter((i) => i.type === 'reminder');
  assert.equal(due.length, 2);
  assert.equal((await post('/api/alerts/act', 'bodyiq', { key: `rem|${due[0].ref}`, action: 'dismiss' })).state, 'dismissed');
  assert.equal((await post('/api/alerts/act', 'bodyiq', { key: `rem|${due[1].ref}`, action: 'snooze' })).state, 'snoozed');
  assert.equal((await attention('bodyiq')).items.length, 0);
  const later = j.app.reminders.all().find((r) => r.text === 'Later');
  assert.equal((await post('/api/alerts/act', 'bodyiq', { key: `rem|${later.id}`, action: 'dismiss' })).ok, false);
});

test('a sign-in problem points at the workspace or project that owns the account', async (t) => {
  const { post, attention } = await setup(t);
  await post('/api/google/disconnect', 'personal');
  const item = (await attention('bodyiq')).items.find((i) => i.type === 'signin');
  assert.deepEqual([item.scope, item.here], ['personal', false]);
  assert.deepEqual(actionsFor(item).primary, ['switch', 'Switch to Personal']);
});
