// Small rules the window relies on: how each state looks on the orb, and which workspace a
// window opens in.

import test from 'node:test';
import assert from 'node:assert/strict';
import { lookFor, toneFor, LOOKS } from '../public/js/orb.js';
import { chooseScope } from '../public/js/workspace-picker.js';
import { inView, googleLine, comingReminders, dayEntries, nextUp, untilText } from '../public/js/context.js';
import { orbLayout } from '../public/js/layout.js';
import { createSettings, nextMode, readMode } from '../public/js/chat-mode.js';
import { briefLine } from '../public/js/alert-notes.js';
import { createDashboardData } from '../public/js/dashboard-data.js';

test('every state has an orb look of its own colour', () => {
  for (const state of ['idle', 'listening', 'thinking', 'speaking', 'approval', 'offline', 'problem', 'paused']) {
    assert.ok(LOOKS[lookFor(state)], state);
  }
  assert.equal(toneFor(lookFor('speaking')), 'cyan');
  assert.equal(toneFor(lookFor('approval')), 'amber');
  assert.equal(toneFor(lookFor('offline')), 'grey');
});

test('a window keeps its own workspace through a reload, if it still exists', () => {
  const list = [{ id: 'personal', projects: [] }, { id: 'freelance', projects: [{ id: 'takeoffs' }] }];
  assert.equal(chooseScope(list, 'freelance/takeoffs', 'personal'), 'freelance/takeoffs');
  assert.equal(chooseScope(list, 'gone', 'personal'), 'personal');
  assert.equal(chooseScope(list, '', 'freelance'), 'freelance');
});

test('a workspace view shows its own things and its projects’, never another workspace’s', () => {
  assert.equal(inView('freelance/takeoffs', 'freelance', 'workspace'), true);
  assert.equal(inView('freelance', 'freelance/takeoffs', 'workspace'), true, 'a project sees its workspace’s');
  assert.equal(inView('freelance/kava-training', 'freelance/takeoffs', 'workspace'), false, 'but never a sibling’s');
  assert.equal(inView('personal', 'freelance/takeoffs', 'workspace'), false);
  assert.equal(inView('personal', 'bodyiq', 'workspace'), false);
  assert.equal(inView(undefined, 'personal', 'workspace'), true, 'older entries count as Personal');
  assert.equal(inView(undefined, 'bodyiq', 'workspace'), false);
  assert.equal(inView('personal', '', 'workspace'), false, 'unknown workspace shows nothing');
  assert.equal(inView('personal', 'bodyiq', 'everything'), true);
});

test('the top bar says whose Google account is used, including when it is inherited', () => {
  assert.equal(googleLine({ own: true, connected: true, account: 'sam@example.com' }), 'sam@example.com');
  assert.equal(googleLine({ own: false, connected: true, account: 'sam@example.com', profileLabel: 'Personal' }), 'Personal Google inherited · sam@example.com');
  assert.equal(googleLine({ own: false, connected: false, profileLabel: 'Freelance' }), 'Freelance Google inherited · signed out');
  assert.equal(googleLine({ own: true, connected: false }), 'Google not connected');
  assert.equal(googleLine(null), 'Google account unknown');
});

test('the orb stays inside its box, and goes when there is no room', () => {
  const l = orbLayout({ x: 0, y: 0, w: 380, h: 240 });
  assert.equal(l.cx, 190);
  assert.equal(l.reach, 120);
  assert.ok(l.R > 0 && l.R * 1.5 < l.reach);
  assert.equal(orbLayout({ x: 0, y: 0, w: 380, h: 10 }).R, 0);
});

test('the panel is open at first, remembers the rail, and reads the old choices as the rail', () => {
  const box = new Map();
  const settings = createSettings({ getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) });
  assert.equal(settings.chatMode, 'open');
  settings.chatMode = nextMode(settings.chatMode);
  assert.equal(settings.chatMode, 'rail');
  for (const old of ['caption', 'hidden']) assert.equal(readMode(old), 'rail');
});

test('Next up is the event now or next, and a reminder only when there is none', () => {
  const now = new Date(2026, 11, 21, 12, 0).getTime();
  const at = (h, d = 21) => new Date(2026, 11, d, h, 0).getTime();
  const ev = (id, start, end, extra = {}) => ({ id, start, end, title: id, ...extra });
  const reminders = [{ id: 'r', at: at(13), text: 'r' }];
  const events = [ev('gym', at(9), at(10)), ev('meeting', at(15), at(16)), ev('holiday', at(0), at(0, 22), { allDay: true }), ev('friday', at(9, 25), at(10, 25))];
  assert.equal(nextUp({ events, reminders, now }).id, 'meeting');
  const current = nextUp({ events: [...events, ev('call', at(11), at(13))], reminders, now });
  assert.deepEqual([current.id, current.now], ['call', true]);
  assert.equal(nextUp({ events: [events[0], events[3]], reminders, now }).id, 'r');       // nothing till Friday
  assert.equal(nextUp({ events: [events[3]], reminders: [], now }).id, 'friday');
  assert.equal(nextUp({ events: [], reminders: [], now }), null);

  const day = dayEntries(new Date(now).setHours(0, 0, 0, 0), { events, reminders, now });
  assert.deepEqual(day.map((e) => e.id), ['holiday', 'gym', 'r', 'meeting']);
  assert.equal(day[1].past, true);
});

test('due and missed reminders are not part of the schedule, and a project sees its workspace’s', () => {
  const now = 1000;
  const r = (id, at, state = 'pending', extra = {}) => ({ id, at, state, ...extra });
  const out = comingReminders([
    r('due', 500, 'showing'), r('soon', 2000, 'pending', { scope: 'freelance/takeoffs' }), r('parent', 3000, 'pending', { scope: 'freelance' }),
    r('sibling', 4000, 'pending', { scope: 'freelance/kava-training' }), r('snoozed', 100, 'snoozed', { snoozeUntil: 5000, scope: 'freelance' }),
  ], { scope: 'freelance/takeoffs', view: 'workspace', now });
  assert.deepEqual(out.mine.map((x) => x.id), ['soon', 'parent', 'snoozed']);
  assert.equal(out.elsewhere, 1);
  const at = (h, d = 21) => new Date(2026, 11, d, h, 0).getTime();
  assert.equal(untilText(at(14) + 5 * 60000, at(12)), 'in 2 h 5 min');
  assert.equal(untilText(at(9, 22), at(12)), 'tomorrow');
});

test('the morning brief banner is one line of counts', () => {
  assert.equal(briefLine({ lines: ['3 events, 2 important emails, 0 reminders.'] }), 'Morning brief ready · 3 events · 2 important emails · 0 reminders');
  assert.equal(briefLine({ lines: [], quiet: true }), 'Morning brief ready · Quiet hours');
});

test('a server that needs restarting is named as that, not as a calendar problem', async () => {
  const missing = async () => ({ error: 'not found' });      // what an older server answers
  const lines = [];
  const data = createDashboardData({ reminders: async () => ({ coming: [], earlier: [] }), agenda: missing, attention: missing, report: (l) => lines.push(l) });
  await data.refresh();
  await data.refresh();
  assert.equal(data.get().restart, true);
  assert.deepEqual([...lines].sort(), ['agenda request failed (not found)', 'attention request failed (not found)']);

  const down = createDashboardData({ reminders: async () => ({ coming: [] }), agenda: async () => ({ error: 'server-down' }), attention: async () => ({ items: [] }) });
  await down.refresh();
  assert.equal(down.get().restart, false);
});
