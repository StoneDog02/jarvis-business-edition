// Monitoring: the 9:00 and 16:00 Denver schedule, the quiet first check, what raises an Attention
// row, dismissing, retrying, and that a check never calls Claude. All against the stand-in Linear.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startJarvis } from './helpers.js';
import { fakeLinearFetch, fakeIssue, fakeRef, DONE, TODO, STARTED } from '../server/sources/linear/fake.js';
import { latestSlot, nextSlot, RETRY_MS, MAX_ROWS } from '../server/sources/linear/monitor.js';
import { PAGE_SIZE, MAX_PAGES, assignedIssues } from '../server/sources/linear/reads.js';
import { createLinearClient } from '../server/sources/linear/client.js';
import { attentionList, actionsFor, filterOf } from '../public/js/attention.js';

const KEY = 'lin_api_TESTONLY0000000000000000000000000000';
const at = (iso) => Date.parse(iso);
const DAY = 86_400_000;
const START = at('2026-12-22T17:00:00Z');                    // 10:00 in Denver
const RECENT = '2026-12-22T12:00:00.000Z';
const ticket = (id, extra = {}) => fakeIssue(id, { updatedAt: RECENT, ...extra });
const URGENT = { priority: 1, priorityLabel: 'Urgent' };
const HIGH = { priority: 2, priorityLabel: 'High' };

/** `world.issues` is what Linear holds now; `world.now` is the clock. */
async function start(t, issues = [ticket('BIQ-1'), ticket('BIQ-2')]) {
  const world = { issues, now: START, fault: null, gone: [] };
  const linear = fakeLinearFetch({ respond: (r) => {
    if (world.fault) return world.fault();
    return fakeLinearFetch({ issues: world.issues, others: world.gone })('https://x', { headers: { Authorization: r.key }, body: JSON.stringify({ query: r.query, variables: r.variables }) });
  } });
  const j = await startJarvis(t, { linearFetch: linear, clock: { now: () => world.now } });
  await j.post('/api/sources/connect', { scope: 'bodyiq', type: 'linear', key: KEY });
  const monitor = j.app.linearMonitor;
  const attention = async (scope = 'bodyiq', view) => (await j.post('/api/attention', { scope, view })).body.items.filter((i) => i.type === 'linear');
  const check = async (hours = 1) => { world.now += hours * 3_600_000; return monitor.check(); };
  const dismiss = (item) => j.post('/api/linear/dismiss', { scope: 'bodyiq', issueId: item.ref });
  const file = path.join(j.dir, 'sources', 'bodyiq', 'linear-monitor.json');
  const state = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return { j, world, linear, monitor, attention, check, dismiss, state, file };
}
const about = (items) => items.map((i) => `${i.title.split(' ')[0]}: ${i.detail}`);

test('slots are 9:00 and 16:00 in Denver, in winter and summer time', () => {
  assert.equal(latestSlot(at('2026-12-22T15:59:00Z')), '2026-12-21 16:00');     // 08:59
  assert.equal(latestSlot(at('2026-12-22T16:00:00Z')), '2026-12-22 09:00');
  assert.equal(latestSlot(at('2026-12-22T23:00:00Z')), '2026-12-22 16:00');
  assert.equal(latestSlot(at('2026-07-01T15:00:00Z')), '2026-07-01 09:00');     // daylight time
  assert.equal(nextSlot(at('2026-12-22T17:00:00Z')), '2026-12-22 16:00');
  assert.equal(nextSlot(at('2026-12-31T23:30:00Z')), '2027-01-01 09:00');
});

test('checks run once per slot, catch up once after sleep, and a manual refresh counts', async (t) => {
  const { world, linear, monitor, check } = await start(t);
  const reads = () => linear.requests.filter((r) => r.query.startsWith('query Assigned')).length;
  await monitor.tick();
  assert.equal(reads(), 1);                                  // the first check
  world.now += 3_600_000;
  await monitor.tick();
  assert.equal(reads(), 1);
  world.now = at('2026-12-22T23:00:00Z');                    // 16:00
  await monitor.tick();
  await monitor.tick();
  assert.equal(reads(), 2);
  world.now = at('2026-12-26T19:00:00Z');                    // asleep through seven slots
  await monitor.tick();
  await monitor.tick();
  assert.equal(reads(), 3);
  world.now = at('2026-12-26T23:30:00Z');                    // refreshed just after 16:00
  await check(0);
  await monitor.tick();
  assert.equal(reads(), 4);
  world.now = at('2026-12-27T15:30:00Z');                    // 08:30: doesn't count for 09:00
  await check(0);
  world.now = at('2026-12-27T16:00:00Z');
  await monitor.tick();
  assert.equal(reads(), 6);
});

test('the first check floods nothing with old changes, but what is urgent now still shows', async (t) => {
  const { attention, check, j } = await start(t, [
    ticket('BIQ-1', URGENT), ticket('BIQ-2', { blockedBy: [fakeRef('BIQ-9', 'x', STARTED)] }), ticket('BIQ-3', { dueDate: '2026-12-23' }),
  ]);
  assert.deepEqual(await attention(), []);                   // nothing before a check
  await check();
  assert.deepEqual(about(await attention()), ['BIQ-3: Due in 1 day']);
  assert.equal(j.brain.calls.length, 0);
});

test('newly assigned urgent or high, and raised to urgent; ordinary changes are quiet', async (t) => {
  const { world, attention, check } = await start(t);
  await check();
  world.issues = [ticket('BIQ-1', { title: 'Renamed', state: STARTED, priority: 4 }), ticket('BIQ-2', URGENT), ticket('BIQ-3', HIGH), ticket('BIQ-4')];
  await check();
  const items = await attention();
  assert.deepEqual(about(items), ['BIQ-2: Raised to urgent', 'BIQ-3: Newly assigned to you']);
  assert.equal(items[1].why, 'High priority');
  assert.ok(items[1].next && items[1].url.startsWith('https://linear.app/'));
  world.issues = world.issues.map((i) => (i.identifier === 'BIQ-3' ? { ...i, state: STARTED } : i));
  await check();
  assert.deepEqual(about(await attention()), ['BIQ-2: Raised to urgent']);      // started: no longer news
  await check(24 * 3);
  assert.deepEqual(await attention(), []);
});

test('blocked, then unblocked; a new blocker brings a dismissed one back', async (t) => {
  const { world, attention, check, dismiss } = await start(t);
  await check();
  const blockedBy = (...ids) => ticket('BIQ-1', { blockedBy: ids.map((x) => fakeRef(x, 'b', STARTED)) });
  world.issues = [blockedBy('BIQ-8'), ticket('BIQ-2')];
  await check();
  let [row] = await attention();
  assert.equal(row.detail, 'Became blocked');
  assert.match(row.why, /blocked by BIQ-8/);
  assert.equal(row.next, 'Look at BIQ-8');
  await dismiss(row);
  await check();
  assert.deepEqual(await attention(), []);
  world.issues = [blockedBy('BIQ-8', 'BIQ-9'), ticket('BIQ-2')];
  await check();
  assert.equal((await attention())[0].detail, 'Became blocked');
  world.issues = [ticket('BIQ-1', { blockedBy: [fakeRef('BIQ-8', 'b', DONE)] }), ticket('BIQ-2', { labels: ['Blocked'] })];
  await check();
  assert.deepEqual(about(await attention()), ['BIQ-2: Became blocked', 'BIQ-1: No longer blocked']);
  [, row] = await attention();
  assert.equal(row.why, 'BIQ-8 finished');
});

test('due soon, then overdue: dismissed until it changes', async (t) => {
  const { world, attention, check, dismiss } = await start(t, [ticket('BIQ-1', { dueDate: '2026-12-25' }), ticket('BIQ-2', { dueDate: '2026-12-26' })]);
  await check();
  const [row] = await attention();
  assert.equal(row.detail, 'Due in 3 days');
  await dismiss(row);
  assert.deepEqual(about(await attention()), []);            // BIQ-2 is four days off
  await check(24);
  assert.deepEqual(about(await attention()), ['BIQ-2: Due in 3 days']);
  world.now = at('2026-12-26T17:00:00Z');
  await check(0);
  assert.deepEqual(about(await attention()), ['BIQ-1: Overdue by 1 day', 'BIQ-2: Due today']);
});

test('stale: in progress only, and dismissed until it is updated and goes quiet again', async (t) => {
  const old = new Date(START - 6 * DAY).toISOString();
  const { world, attention, check, dismiss } = await start(t, [
    ticket('BIQ-1', { state: STARTED, updatedAt: old }), ticket('BIQ-2', { ...HIGH, state: TODO, updatedAt: new Date(START - 40 * DAY).toISOString() }),
  ]);
  await check();
  const [row, ...rest] = await attention();
  assert.match(row.detail, /No update for 6 days/);
  assert.deepEqual(rest, []);
  await dismiss(row);
  await check(48);
  assert.deepEqual(await attention(), []);
  const updated = new Date(world.now).toISOString();
  world.issues = [ticket('BIQ-1', { state: STARTED, updatedAt: updated })];
  await check(1);
  await check(24 * 6);
  assert.match((await attention())[0].detail, /No update for 6 days/);
});

test('launch risk: confirmed links only, one row per ticket, back when it gets closer', async (t) => {
  const { j, world, attention, check, dismiss } = await start(t, [ticket('BIQ-1', { title: 'Partner Program form', labels: ['Blocked'], dueDate: '2026-12-22' })]);
  await check();
  assert.deepEqual((await attention()).map((i) => i.detail), ['Due today']);      // words alone link nothing
  await j.post('/api/linear/workstream', { scope: 'bodyiq', workstream: 'partner-program', identifier: 'BIQ-1', action: 'link' });
  const items = await attention();
  assert.equal(items.length, 1);
  assert.equal(items[0].detail, 'At risk for Partner Program: is blocked');
  assert.equal(items[0].why, '5 days to its target');
  assert.deepEqual(items[0].also, ['Due today']);
  await dismiss(items[0]);
  assert.deepEqual(await attention(), []);
  world.issues = [ticket('BIQ-1', { title: 'Partner Program form', labels: ['Blocked'], dueDate: '2026-12-22' })];
  world.now = at('2026-12-24T17:00:00Z');                    // three days out
  await check(0);
  assert.match((await attention())[0].detail, /At risk for Partner Program/);
});

test('at most five rows, strongest first, and the rest counted', async (t) => {
  const many = Array.from({ length: 8 }, (_, i) => ticket(`BIQ-${i + 1}`, { dueDate: '2026-12-23' }));
  const { j, check } = await start(t, [...many, ticket('BIQ-20', { dueDate: '2026-12-01' })]);
  await check();
  const res = (await j.post('/api/attention', { scope: 'bodyiq' })).body;
  const rows = res.items.filter((i) => i.type === 'linear');
  assert.equal(rows.length, MAX_ROWS);
  assert.equal(res.linearMore, 4);
  assert.match(rows[0].title, /^BIQ-20 /);
});

test('a failed or partial read changes nothing and is retried after 15 minutes', async (t) => {
  const { world, monitor, linear, attention, check, state, j } = await start(t);
  await check();
  const before = state();
  world.issues = [ticket('BIQ-1'), ticket('BIQ-2'), ticket('BIQ-3', URGENT)];
  const faults = [() => new Response('{}', { status: 429 }), () => Response.json({ data: {}, errors: [{ message: 'partial' }] })];
  for (const fault of faults) {
    world.fault = fault;
    assert.equal((await check(8)).ok, false);
    const now = state();
    assert.deepEqual([now.tickets, now.lastCheckAt, now.lastSlot], [before.tickets, before.lastCheckAt, before.lastSlot]);
    assert.equal(now.lastProblem.retryAt, world.now + RETRY_MS);
  }
  const status = (await j.post('/api/linear/roadmap', { scope: 'bodyiq' })).body.monitoring;
  assert.equal(status.lastCheckAt, before.lastCheckAt);
  assert.ok(status.problem.retryAt);
  world.fault = null;
  const tried = linear.requests.length;
  world.now += RETRY_MS - 1000;
  await monitor.tick();
  assert.equal(linear.requests.length, tried);
  world.now += 1000;
  await monitor.tick();
  assert.equal(state().lastProblem, null);
  assert.deepEqual(about(await attention()), ['BIQ-3: Newly assigned to you']);

  world.issues = Array.from({ length: PAGE_SIZE * MAX_PAGES + 1 }, (_, i) => ticket(`BIQ-${i + 1}`));
  assert.equal((await check()).kind, 'partial');
  assert.equal(Object.keys(state().tickets).length, 3);
});

test('Refresh Linear is a check that never calls Claude; only checks move the baseline', async (t) => {
  const { j, world, state } = await start(t);
  const refresh = () => j.post('/api/linear/refresh', { scope: 'bodyiq' });
  assert.ok((await refresh()).body.monitoring.lastCheckAt);
  world.issues = [ticket('BIQ-1', { labels: ['Blocked'] })];
  world.gone = [ticket('BIQ-2', { state: DONE })];
  world.now += 3_600_000;

  let said;
  j.brain.reply = async ({ runTool, onText }) => { said = await runTool('linear_my_issues', { show: 'changed' }); onText('Done.'); return { text: 'Done.', stopReason: 'end_turn', model: 'fake' }; };
  const before = state();
  await j.say('what changed since the last check?');
  assert.match(said.result, /BIQ-1 .*became blocked/);
  assert.match(said.result, /BIQ-2: finished/);
  assert.match(said.result, /first check/);
  assert.deepEqual(state(), before);

  await refresh();
  j.brain.calls.length = 0;
  await j.say('and now?');
  assert.match(said.result, /Changed since the last check[^\n]*\nnothing\./);
  assert.match(said.result, /What that last check found[\s\S]*BIQ-1 /);
});

test('only ids and fingerprints are kept, and disconnecting removes them', async (t) => {
  const { j, check, file } = await start(t, [ticket('BIQ-1', { title: 'Secret roadmap words', description: 'private detail', state: STARTED, labels: ['Blocked'] })]);
  await check();
  const text = fs.readFileSync(file, 'utf8');
  for (const word of ['Secret roadmap', 'private detail', 'In Progress', 'Medium', 'sam@example.com', 'Example Co']) assert.ok(!text.includes(word), word);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  await j.post('/api/sources/disconnect', { scope: 'bodyiq', type: 'linear' });
  assert.ok(!fs.existsSync(file));
  assert.equal(await j.app.linearMonitor.tick(), null);
});

test('rows belong to BODYiQ, and are dismissed or opened only there', async (t) => {
  const { j, check, attention } = await start(t, [ticket('BIQ-1', { dueDate: '2026-12-22' })]);
  await check();
  for (const scope of ['personal', 'freelance', 'freelance/takeoffs']) {
    assert.deepEqual(await attention(scope), []);
    assert.equal((await j.post('/api/linear/dismiss', { scope, issueId: 'id-BIQ-1' })).body.kind, 'unavailable');
  }
  const [everywhere] = await attention('personal', 'everything');
  assert.deepEqual(actionsFor({ ...everywhere, here: false }).primary[0], 'switch');
  const [here] = await attention();
  assert.equal(filterOf(here.type), 'linear');
  assert.deepEqual([actionsFor(here).primary[1], actionsFor(here).secondary[1]], ['Open in Linear', 'Dismiss']);
  assert.equal(attentionList({ items: [here] }, 'ok').length, 1);
});

test('a ticket with many links has them all read, so a late blocker still counts', async () => {
  const relatedThenBlocker = ticket('BIQ-1', {
    blockedBy: [...Array.from({ length: 120 }, (_, i) => fakeRef(`A-${i}`, 'x', DONE)), fakeRef('BIQ-9', 'late', STARTED)],
  });
  relatedThenBlocker.inverseRelations.pageInfo = { hasNextPage: true };
  const linear = fakeLinearFetch({ issues: [relatedThenBlocker] });
  // As Linear does, the list query carries only the first page of links.
  const fetchImpl = async (url, init) => {
    const res = await linear(url, init);
    if (!/query AssignedIssues/.test(JSON.parse(init.body).query)) return res;
    const body = await res.json();
    for (const n of body.data.viewer.assignedIssues.nodes) n.inverseRelations.nodes = n.inverseRelations.nodes.slice(0, 15);
    return Response.json(body);
  };
  const { issues } = await assignedIssues(createLinearClient({ fetchImpl }), KEY);
  assert.deepEqual(issues[0].blockedBecause, ['blocked by BIQ-9 (In Progress) in Linear']);
  assert.equal(issues[0].moreLinks, false);
});
