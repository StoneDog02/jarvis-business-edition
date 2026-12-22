// The secondary pages and the compact alert stack: one page at a time, the header's workspace chip,
// which alert a spoken "done" or "yes" reaches, and the workspace named on an approval card.

import test from 'node:test';
import assert from 'node:assert/strict';
import { onePageAtATime } from '../public/js/pages.js';
import { chipText } from '../public/js/page-frame.js';
import { foldSummary } from '../public/js/alert-notes.js';
import { startJarvis } from './helpers.js';

/** Just enough of a page: elements with children, classes, attributes and clicks. */
function fakeElement(tag) {
  let text = '';
  const node = {
    tag, className: '', children: [], dataset: {}, attrs: {}, listeners: {}, parentNode: null,
    get textContent() { return text + node.children.map((c) => c.textContent ?? c).join(''); },
    set textContent(v) { text = String(v); node.children = []; },
    classList: { add: (c) => { node.className += ` ${c}`; } },
    append(...kids) { for (const k of kids) node.appendChild(k); },
    appendChild(k) { if (typeof k === 'object') k.parentNode = node; node.children.push(k); return k; },
    prepend(k) { k.parentNode = node; node.children.unshift(k); },
    remove() { const p = node.parentNode; if (p) p.children = p.children.filter((c) => c !== node); node.parentNode = null; },
    setAttribute(k, v) { node.attrs[k] = v; },
    addEventListener(type, fn) { node.listeners[type] = fn; },
    querySelector: () => null,
    blur() {}, focus() {},
  };
  return node;
}
const all = (node) => [node, ...node.children.filter((c) => typeof c === 'object').flatMap(all)];
const byClass = (root, name) => all(root).filter((n) => n.className.split(' ').includes(name));
const click = (node) => node.listeners.click({ detail: 1 });

test('opening a page closes the one that was up, and Close goes back to what was pressed', () => {
  const doc = { activeElement: null };
  const thing = (name) => ({ name, focus() { doc.activeElement = this; } });
  const page = () => {
    const p = { visible: false, opener: null,
      open() { p.opener = doc.activeElement; p.visible = true; },
      close() { p.visible = false; p.opener?.focus(); } };
    return p;
  };
  const reminders = page(), settings = page();
  const pages = onePageAtATime({ reminders, settings }, { doc });
  assert.equal(pages.openName(), null);

  const remBtn = thing('remindersBtn'), setBtn = thing('settingsBtn');
  remBtn.focus(); reminders.open();
  setBtn.focus(); settings.open();
  assert.deepEqual([reminders.visible, settings.visible, pages.openName()], [false, true, 'settings']);
  assert.equal(settings.opener, setBtn);

  pages.closeAll();
  assert.equal(pages.openName(), null);
  assert.equal(doc.activeElement, setBtn);
});

test('the chip names this workspace, or says the page shows them all', () => {
  assert.equal(chipText(false, 'Freelance / Takeoffs'), 'Freelance › Takeoffs');
  assert.equal(chipText(false, 'BODYiQ'), 'BODYiQ');
  assert.equal(chipText(true, 'BODYiQ'), 'All workspaces');
});

test('the folded row counts what is under the top alert, and how much of it is overdue', () => {
  const rem = { kind: 'reminder' }, meeting = { kind: 'headsup' };
  const away = { kind: 'away', rows: [{ key: 'rem|1' }, { key: 'meet|2' }] };
  assert.equal(foldSummary([meeting]), '1 more');
  assert.equal(foldSummary([rem, meeting, away]), '4 more · 2 overdue');
});

test('alerts stack with the newest open, the rest folded, and spoken answers on the visible top one', async (t) => {
  const saved = { window: globalThis.window, document: globalThis.document };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.window = { addEventListener() {} };
  globalThis.document = { createElement: fakeElement, hidden: false, hasFocus: () => true };
  const { createAlertCards } = await import('../public/js/alerts.js');

  const view = (key, title) => ({ key, kind: 'reminder', heading: `Reminder · ${title}`, title, lines: [], buttons: [['Done', 'dismiss', true]] });
  let answer = { alerts: [view('rem|b', 'Newest'), view('rem|a', 'Older'), view('rem|c', 'Oldest')], away: null };
  const notices = fakeElement('div');
  const cards = createAlertCards({
    notices, api: { poll: async () => answer, act: async (key) => ({ key, state: 'dismissed' }) },
    controller: () => null, settings: { muted: true, get: () => '1', set() {} }, ui: {}, stage: { layout() {} },
  });
  await cards.refresh();
  const open = () => byClass(notices, 'alert').map((c) => c.dataset.key);
  const [summary] = byClass(notices, 'alsum');
  assert.deepEqual(open(), ['rem|b']);
  assert.equal(summary.textContent, '2 more · 2 overdue');
  assert.equal(summary.attrs['aria-expanded'], 'false');
  assert.equal(byClass(notices, 'alrow').length, 0);
  assert.equal(cards.topKey(), 'rem|b');

  click(summary);                                        // listing the rest changes nothing about the target
  assert.equal(byClass(notices, 'alrow').length, 2);
  assert.equal(cards.topKey(), 'rem|b');

  click(byClass(notices, 'alrow')[1].children.find((c) => c.tag === 'button'));   // Show the oldest
  assert.deepEqual(open(), ['rem|c']);
  assert.equal(cards.topKey(), 'rem|c');
  assert.equal(byClass(notices, 'alrow').length, 0, 'folded again');

  answer = { alerts: [view('rem|b', 'Newest')], away: null };
  await cards.refresh();
  assert.deepEqual(open(), ['rem|b']);
  assert.equal(byClass(notices, 'alsum').length, 0, 'one alert needs no summary row');
});

test('an approval card names the workspace or project it belongs to', async (t) => {
  for (const [scope, name] of [['bodyiq', 'BODYiQ'], ['freelance/takeoffs', 'Freelance / Takeoffs']]) {
    const j = await startJarvis(t, { scope });
    const turn = await j.say('book a call with Sara on Friday at 3');
    const card = turn.events.find((e) => e.type === 'action')?.action;
    assert.equal(card?.context, name);
  }
});
