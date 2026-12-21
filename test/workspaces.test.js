// Workspaces and projects: nothing crosses between them, and everything survives a restart.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startJarvis, tempDir } from './helpers.js';
import { createWorkspaceStore, migrateToWorkspaces, BACKUP_DIR } from '../server/workspaces.js';

const SCOPES = ['personal', 'bodyiq', 'freelance', 'freelance/takeoffs', 'freelance/kava-training'];
/** A window open in one workspace. */
const win = (j, scope) => ({
  say: (text) => j.say(text, { sessionId: `window-${scope}`, scope }),
  post: (url, body = {}) => j.post(url, { ...body, scope, sessionId: `window-${scope}` }),
  memory: async () => (await j.post('/api/memory/list', { scope })).body,
});
/** Everything Claude was last sent. */
const sent = (j) => `${j.brain.factsSeen.at(-1)}\n${JSON.stringify(j.brain.calls.at(-1))}`;
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };

test('the starting list, and Personal is where it opens', async (t) => {
  const j = await startJarvis(t, { scope: null });
  const out = (await j.post('/api/workspaces/get')).body;
  assert.equal(out.active, 'personal');
  assert.deepEqual(out.workspaces.map((w) => w.name), ['Personal', 'BODYiQ', 'Freelance']);
  assert.deepEqual(out.workspaces[2].projects.map((p) => p.name), ['Takeoffs', 'Kava Training', 'Complete Trainer', 'Other Clients']);
});

test('the chosen project survives a restart', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir, scope: null });
  assert.equal((await j.post('/api/workspaces/select', { scope: 'freelance/takeoffs' })).status, 200);
  await j.close();
  const again = await startJarvis(t, { dir, scope: null });
  assert.equal((await again.post('/api/workspaces/get')).body.active, 'freelance/takeoffs');
});

test('names that are not on the list are refused and never become folders', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  for (const scope of ['nope', '../../etc', 'freelance/../personal', 'freelance/takeoffs/x', 'bodyiq/takeoffs']) {
    assert.equal((await j.post('/api/workspaces/select', { scope })).status, 400, scope);
    assert.equal((await j.post('/api/memory/list', { scope })).status, 400, scope);
    assert.equal((await j.post('/api/chat', { scope, text: 'hi', sessionId: 'x' })).status, 400, scope);
  }
  assert.equal(createWorkspaceStore({ root: dir }).resolve('freelance/..'), null);
});

test('memories, conversations and instructions stay in their own workspace, across restarts', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  for (const [i, scope] of SCOPES.entries()) {
    await win(j, scope).say(`remember that the secret word is zebra${i}x`);
    await win(j, scope).post('/api/context/save', { instructions: `instruction-${i}-end` });
  }
  await j.close();

  const again = await startJarvis(t, { dir });
  for (const [i, scope] of SCOPES.entries()) {
    const w = win(again, scope);
    const mem = await w.memory();
    assert.equal(mem.facts.length, 1, scope);
    assert.match(mem.facts[0].text, new RegExp(`zebra${i}x`));
    assert.equal(mem.conversations.length, 1, scope);
    await w.say('hello');
    const all = sent(again);
    for (const [other, name] of SCOPES.entries()) {
      // A project inherits Freelance's (index 2) facts and instructions, and nothing else.
      const expected = other === i || (scope.startsWith('freelance/') && name === 'freelance');
      assert.equal(all.includes(`zebra${other}x`), expected, `${scope} and the fact from ${name}`);
      assert.equal(all.includes(`instruction-${other}-end`), expected, `${scope} and the instructions from ${name}`);
    }
  }
});

test('project conversations are not shared, even with Freelance', async (t) => {
  const j = await startJarvis(t);
  await win(j, 'freelance').say('the boathouse booking is in December');
  await win(j, 'freelance/takeoffs').say('the scaffold drawing is on page nine');
  for (const [scope, words] of [['freelance/takeoffs', 'boathouse'], ['freelance', 'scaffold'], ['freelance/kava-training', 'scaffold'], ['bodyiq', 'boathouse']]) {
    const found = (await j.post('/api/memory/search', { scope, q: words })).body;
    assert.equal(found.conversations.length, 0, `${scope} must not find ${words}`);
    const turn = await j.say(`what did we say about the ${words}?`, { sessionId: `ask-${scope}`, scope });
    assert.match(turn.reply, /don't have anything/, scope);
  }
});

test('a project cannot forget or delete what belongs to Freelance', async (t) => {
  const j = await startJarvis(t);
  await win(j, 'freelance').say('remember that my band is called Northern Static');
  const project = win(j, 'freelance/takeoffs');
  await project.say('forget my band');
  await project.say('yes');
  await project.post('/api/memory/delete-all', { confirm: 'delete' });
  assert.equal((await win(j, 'freelance').memory()).facts.length, 1);
  assert.equal((await project.memory()).inherited.length, 1);
});

test('a chat cannot be moved into another workspace', async (t) => {
  const j = await startJarvis(t);
  await j.say('the boathouse booking is in December', { sessionId: 'one', scope: 'personal' });
  const res = await j.post('/api/chat', { sessionId: 'one', scope: 'bodyiq', text: 'hello' });
  assert.equal(res.status, 409);
  assert.equal(j.brain.calls.length, 1);
});

test('switching in one window does not move another window', async (t) => {
  const j = await startJarvis(t);
  const body = win(j, 'bodyiq');
  await body.say('hello');
  await j.post('/api/workspaces/select', { scope: 'personal' });
  await body.say('remember that the secret word is zebra');
  assert.equal((await body.memory()).facts.length, 1);
  assert.equal((await win(j, 'personal').memory()).facts.length, 0);
});

test('switching cancels the card that was waiting', async (t) => {
  const j = await startJarvis(t);
  const w = win(j, 'bodyiq');
  const turn = await w.say('book a call with Sara on Friday at 3');
  const card = turn.events.find((e) => e.type === 'action').action;
  await j.post('/api/workspaces/select', { scope: 'personal', sessionId: 'window-bodyiq' });
  assert.equal((await w.post('/api/action', { actionId: card.id, decision: 'approve' })).status, 409);
  assert.equal(j.googleWrites().length, 0);
});

test('each business has its own name, website, About page and quotes', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await win(j, 'bodyiq').post('/api/business/about/save', { business: 'BODYiQ Ltd', site: 'bodyiq.example', sections: { prices: '- Assessment: £90' } });
  await win(j, 'freelance/takeoffs').post('/api/business/about/save', { site: 'takeoffs.example', sections: { prices: '- Takeoff: £40' } });
  await win(j, 'bodyiq').post('/api/business/quotes/draft', { customer: 'Jordan', job: 'Assessment' });
  await j.close();

  const again = await startJarvis(t, { dir });
  const about = async (scope) => (await win(again, scope).post('/api/business/about/get')).body;
  assert.equal((await about('bodyiq')).site, 'bodyiq.example');
  assert.equal((await about('bodyiq')).business, 'BODYiQ Ltd');
  assert.equal((await about('freelance/takeoffs')).business, 'Takeoffs');
  assert.equal((await about('freelance')).about.sections.prices, '');
  assert.equal((await win(again, 'bodyiq').post('/api/business/quotes/list')).body.items.length, 1);
  assert.equal((await win(again, 'freelance/takeoffs').post('/api/business/quotes/list')).body.items.length, 0);
  await win(again, 'freelance/takeoffs').say('hello');
  assert.match(sent(again), /£40/);
  assert.doesNotMatch(sent(again), /£90|BODYiQ Ltd|bodyiq\.example/);
});

test('Personal has no business pages or business context', async (t) => {
  const j = await startJarvis(t);
  const w = win(j, 'personal');
  for (const name of ['about/get', 'about/save', 'website/check', 'quotes/list']) {
    assert.equal((await w.post(`/api/business/${name}`)).status, 409, name);
  }
  await w.say('hello');
  assert.doesNotMatch(sent(j), /about_business/);
});

test('the global profile reaches every workspace, and only the owner’s own edit fills it', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await win(j, 'personal').say('remember that I like to surf on Sundays');
  await win(j, 'personal').say('I prefer meetings after 10am');
  assert.equal((await j.post('/api/profile/get')).body.profile.work, '');
  await j.post('/api/profile/save', { changes: { name: 'Sam Taylor', communication: 'Be blunt with me' } });
  await j.close();

  const again = await startJarvis(t, { dir });
  for (const scope of SCOPES) {
    await win(again, scope).say('hello');
    assert.match(sent(again), /Sam Taylor/, scope);
    assert.match(sent(again), /Be blunt with me/, scope);
    if (scope !== 'personal') assert.doesNotMatch(sent(again), /surf|after 10am/, scope);
  }
});

test('enquiries are saved only in the workspace that looked', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  const takeoffs = win(j, 'freelance/takeoffs');
  const found = (await takeoffs.post('/api/business/leads/refresh', { force: true })).body;
  assert.ok(found.items.length);
  await takeoffs.post('/api/business/leads/save', { id: found.items[0].id, text: 'takeoffs draft' });
  for (const scope of ['personal', 'bodyiq', 'freelance', 'freelance/kava-training']) {
    const list = (await win(j, scope).post('/api/business/leads/list')).body;
    assert.equal(list.items.length, 0, scope);
    assert.equal((await win(j, scope).post('/api/business/leads/draft', { id: found.items[0].id })).status, 409, scope);
  }
  await j.close();
  const again = await startJarvis(t, { dir });
  assert.equal((await win(again, 'freelance/takeoffs').post('/api/business/leads/list')).body.items.length, found.items.length);
});

test('“what have you done today” only reports this workspace', async (t) => {
  const j = await startJarvis(t);
  await win(j, 'bodyiq').say('book a call with Sara on Friday at 3');
  await win(j, 'bodyiq').say('yes');
  assert.match((await win(j, 'bodyiq').say('what have you done today?')).reply, /Sara/);
  assert.match((await win(j, 'personal').say('what have you done today?')).reply, /Nothing yet today/);
  // The Activity page is the overall record, labelled.
  assert.equal((await j.post('/api/activity/list')).body.rows[0].context, 'BODYiQ');
});

test('reminders are shared, labelled, and all in the morning brief', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await j.post('/api/settings/set', { changes: { briefTime: '00:00' } });
  await win(j, 'personal').say('remind me in 1 minute to water the plants');
  await win(j, 'bodyiq').say('remind me in 1 minute to invoice the clinic');
  await j.close();

  const again = await startJarvis(t, { dir });
  const list = (await again.post('/api/reminders/list')).body.coming;
  assert.deepEqual(list.map((r) => r.context).sort(), ['BODYiQ', 'Personal']);
  await again.post('/api/alerts/poll', { scope: 'personal' });
  const brief = JSON.stringify((await again.post('/api/alerts/brief', { action: 'show', scope: 'personal' })).body);
  assert.match(brief, /Water the plants · Personal/);
  assert.match(brief, /Invoice the clinic · BODYiQ/);
});

test('the morning brief never shows another workspace’s enquiries', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await j.post('/api/settings/set', { changes: { briefTime: '00:00' } });
  await j.post('/api/alerts/poll', { scope: 'bodyiq' });
  const before = fs.existsSync(path.join(dir, 'workspaces', 'personal', 'business', 'leads.json'));
  assert.equal(before, false);
  const bodyiq = readJson(path.join(dir, 'workspaces', 'bodyiq', 'business', 'leads.json'));
  assert.ok(bodyiq.leads.length);
  // A BODYiQ-only enquiry (made distinct) must not appear when Personal asks.
  bodyiq.leads[0].name = 'Only In Bodyiq';
  write(path.join(dir, 'workspaces', 'bodyiq', 'business', 'leads.json'), bodyiq);
  await j.close();
  const again = await startJarvis(t, { dir });
  const brief = JSON.stringify((await again.post('/api/alerts/brief', { action: 'show', scope: 'personal' })).body);
  assert.doesNotMatch(brief, /Only In Bodyiq/);
});

test('two open windows each get their own morning brief', async (t) => {
  const dir = tempDir(t);
  write(path.join(dir, 'workspaces', 'bodyiq', 'business', 'leads.json'), {
    checkedAt: Date.now(), seen: {},
    leads: [{ id: 'abcdef1', threadId: 'abcdef1', receivedAt: Date.now(), name: 'Only In Bodyiq', what: 'a price', answered: false }],
  });
  const j = await startJarvis(t, { dir });
  await j.post('/api/settings/set', { changes: { briefTime: '00:00' } });
  const poll = async (scope) => JSON.stringify((await j.post('/api/alerts/poll', { scope })).body.alerts);
  const open = async (scope) => JSON.stringify((await j.post('/api/alerts/brief', { action: 'show', scope })).body);
  await poll('bodyiq');
  assert.match(await open('bodyiq'), /Only In Bodyiq/);
  assert.doesNotMatch(await open('personal'), /Only In Bodyiq/);
  assert.doesNotMatch(await poll('personal'), /Only In Bodyiq/);
  assert.match(await poll('bodyiq'), /Only In Bodyiq/);
});

test('Delete everything covers every workspace and the pre-workspaces backup', async (t) => {
  const dir = tempDir(t);
  write(path.join(dir, BACKUP_DIR, 'memory', 'facts.json'), '{}');
  const j = await startJarvis(t, { dir });
  for (const scope of SCOPES) await win(j, scope).say('remember that the secret word is zebra');
  await j.post('/api/profile/save', { changes: { work: 'mornings' } });
  assert.equal((await j.post('/api/business/privacy/delete-all', { confirm: 'delete everything' })).status, 200);
  for (const scope of SCOPES) {
    assert.equal((await win(j, scope).memory()).facts.length, 0, scope);
  }
  assert.equal((await j.post('/api/profile/get')).body.profile.work, '');
  assert.equal(fs.existsSync(path.join(dir, BACKUP_DIR)), false);
  assert.equal((await j.post('/api/workspaces/get')).body.active, 'bodyiq');
});

// ---------------------------------------------------------------- migration

const CONVERSATION = '2026-12-01-101500-ab12';
function oldData(dir) {
  write(path.join(dir, 'memory', 'facts.json'), { nextId: 2, items: [{ id: 'f1', text: 'You like zebras.', group: 'Other', learnedAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' }] });
  write(path.join(dir, 'conversations', `${CONVERSATION}.json`), { id: CONVERSATION, startedAt: '2026-12-01T10:15:00Z', updatedAt: '2026-12-01T10:15:00Z', turns: [{ role: 'user', text: 'old chat', at: '2026-12-01T10:15:00Z' }] });
  write(path.join(dir, 'business', 'owner.json'), { name: 'Sam Taylor', business: 'Sam - Everything', site: 'sam.example' });
  write(path.join(dir, 'reminders', 'reminders.json'), { nextNo: 2, reminders: [{ id: 'r1', text: 'ring Ali', dueAt: Date.now() + 3600_000, createdAt: Date.now(), state: 'pending' }] });
}

test('existing data moves into Personal, with the originals kept as a backup', async (t) => {
  const dir = tempDir(t);
  oldData(dir);
  const original = fs.readFileSync(path.join(dir, 'conversations', `${CONVERSATION}.json`));
  const j = await startJarvis(t, { dir, scope: null });

  const mem = await win(j, 'personal').memory();
  assert.equal(mem.facts[0].text, 'You like zebras.');
  assert.equal(mem.conversations[0].id, CONVERSATION);
  assert.equal((await win(j, 'bodyiq').memory()).facts.length, 0);
  assert.equal((await j.get('/api/status')).body.owner.name, 'Sam Taylor');
  assert.equal(readJson(path.join(dir, 'workspaces', 'personal', 'business', 'owner.json')).site, 'sam.example');
  assert.equal((await j.post('/api/reminders/list')).body.coming[0].context, 'Personal');
  for (const name of ['memory', 'conversations', 'business']) {
    assert.equal(fs.existsSync(path.join(dir, name)), false, name);
    assert.ok(fs.existsSync(path.join(dir, BACKUP_DIR, name)), name);
  }
  assert.deepEqual(fs.readFileSync(path.join(dir, BACKUP_DIR, 'conversations', `${CONVERSATION}.json`)), original);
  await j.close();

  // A second start changes nothing.
  const again = await startJarvis(t, { dir, scope: null });
  assert.equal((await win(again, 'personal').memory()).facts.length, 1);
});

test('a migration that stopped part way finishes on the next run', (t) => {
  const dir = tempDir(t);
  oldData(dir);
  const copied = path.join(dir, 'workspaces', 'personal', 'memory', 'facts.json');
  write(copied, fs.readFileSync(path.join(dir, 'memory', 'facts.json'), 'utf8'));
  assert.equal(migrateToWorkspaces(dir).migrated, true);
  assert.equal(readJson(copied).items.length, 1);
  assert.ok(fs.existsSync(path.join(dir, 'workspaces', 'personal', 'conversations', `${CONVERSATION}.json`)));
});

test('a migration never overwrites a different file, and leaves the originals where they are', (t) => {
  const dir = tempDir(t);
  oldData(dir);
  const there = path.join(dir, 'workspaces', 'personal', 'memory', 'facts.json');
  write(there, { nextId: 9, items: [] });
  assert.throws(() => migrateToWorkspaces(dir), /nothing was moved/);
  assert.equal(readJson(there).nextId, 9);
  assert.ok(fs.existsSync(path.join(dir, 'memory', 'facts.json')));
  assert.equal(fs.existsSync(path.join(dir, 'workspaces.json')), false);
});

test('a damaged workspace list is put aside, not written over', (t) => {
  const dir = tempDir(t);
  write(path.join(dir, 'workspaces.json'), 'not json{');
  createWorkspaceStore({ root: dir, now: () => 42 });
  assert.equal(fs.readFileSync(path.join(dir, 'workspaces.unreadable-42.json'), 'utf8'), 'not json{');
  assert.equal(readJson(path.join(dir, 'workspaces.json')).active, 'personal');
});
