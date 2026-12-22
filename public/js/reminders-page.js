// The Reminders page (AC-38, docs/wireframes/alerts.html 5 and 6): tabs for what is Active, Overdue,
// Completed and All. Done (they did it) and Dismiss (cleared without saying so) have Undo; Snooze
// appears once one is due; Edit and Delete as before; old ones stay 90 days and can be cleared.
// Stored only on this Mac (data/reminders/). Esc or Close goes back. The same works by voice.

import { assistantName } from './identity.js';
import { pageHead, contextName } from './page-frame.js';
import { TABS, remindersOn } from './reminder-lists.js';

export const CHANGE_ERRORS = {
  past: 'That time has already passed. Pick a later time.',
  'clock-change': 'That time doesn’t exist that day, because the clocks go forward. Pick another time.',
  far: 'That’s more than a year ahead. Pick a nearer day.',
  'no-text': 'Type what you’d like to be reminded of.',
  bad: 'Pick a day and a time.',
  gone: 'That reminder has already gone.',
};
export const changeError = (kind) => CHANGE_ERRORS[kind] || `${assistantName()} didn’t answer. Try again in a moment.`;
const TAGS = { completed: 'Completed', dismissed: 'Dismissed' };
const EMPTY = { active: 'Nothing to do', overdue: 'Nothing overdue', completed: 'Nothing completed yet', all: 'No reminders' };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(label, cls, onClick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
const hhmm = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * @param root      the overlay element (#reminders)
 * @param api       remindersApi (api.js)
 * @param onChange  something here changed: Home, Attention and the alerts read again
 */
export function createRemindersPage({ root, api, onClose = () => {}, onChange = () => {} }) {
  let lists = { coming: [], missed: [], history: [] };
  let tab = 'active';
  let editing = null;          // id being edited
  let confirming = false;      // "Clear history?" is on screen
  let showOlder = false;
  let only = '';               // show one workspace's reminders ('' = all)
  let shownSig = '';
  let opener = null;
  let undoTimer = null;

  const sheet = el('div', 'sheet ticks rempage');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'remTitle');
  const frame = pageHead({ title: 'Reminders', titleId: 'remTitle', everywhere: true, onClose: () => close() });
  const tabs = el('div', 'mtabs');
  tabs.setAttribute('role', 'tablist');
  const content = el('div', 'mcontent');
  content.setAttribute('aria-live', 'polite');
  const toasts = el('div', 'mtoasts');
  const foot = el('p', 'foot', 'Kept only on this Mac. Completed and dismissed reminders stay for 90 days.');
  const filter = el('select', 'rfilter');
  filter.setAttribute('aria-label', 'Show reminders from');
  filter.addEventListener('change', () => { only = filter.value; editing = null; confirming = false; render(); });
  const bar = el('div', 'rbar');
  bar.append(tabs, filter);
  sheet.append(frame.head, bar, content, foot, toasts);
  root.appendChild(sheet);

  const tabButtons = new Map(TABS.map(([id, label]) => {
    const b = button(label, 'mtab', () => select(id));
    b.setAttribute('role', 'tab');
    tabs.appendChild(b);
    return [id, b];
  }));
  function select(id) { tab = id; editing = null; confirming = false; showOlder = false; render(); }
  tabs.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const ids = TABS.map(([id]) => id);
    select(ids[(ids.indexOf(tab) + step + ids.length) % ids.length]);
    tabButtons.get(tab).focus();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    if (editing || confirming) { editing = null; confirming = false; render(); return; }
    close();
  }, true);

  function render() {
    const held = content.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    content.textContent = '';
    const contexts = [...new Set([...lists.coming, ...lists.missed, ...lists.history].map((r) => r.context).filter(Boolean))].sort();
    if (!contexts.includes(only)) only = '';
    filter.textContent = '';
    for (const [value, name] of [['', 'All workspaces'], ...contexts.map((c) => [c, c])]) {
      const o = el('option', '', name); o.value = value; filter.appendChild(o);
    }
    filter.value = only;
    filter.hidden = !contexts.length;
    frame.chip.textContent = contextName(only) || 'All workspaces';   // says what the list is showing

    const view = remindersOn(tab, lists, { only, showOlder });
    for (const [id, label] of TABS) {
      const b = tabButtons.get(id);
      b.textContent = view.counts[id] ? `${label} ${view.counts[id]}` : label;
      b.setAttribute('aria-selected', String(id === tab));
      b.tabIndex = id === tab ? 0 : -1;
    }
    if (view.empty) {
      const empty = el('div', 'mempty');
      empty.append(el('h3', '', EMPTY[tab]), el('div', '', 'Just say “remind me at 4 to call Mum”, or “in 20 minutes”, and it will show up here.'));
      content.appendChild(empty);
      return;
    }
    for (const g of view.groups) {
      content.appendChild(el('h2', 'mgroup', g.title));
      const box = el('div', 'mlist');
      for (const r of g.rows) box.appendChild(g.past ? pastRow(r) : editing === r.id ? editRow(r) : row(r));
      content.appendChild(box);
    }
    if (view.older && !view.groups.some((g) => g.past)) content.appendChild(el('p', 'small dim', 'Nothing finished in the last 7 days.'));
    if (view.older) content.appendChild(action(`Show older (${view.older})`, 'btn xs', 'older', () => { showOlder = true; render(); }));
    if (view.clearIds.length) content.appendChild(clearControl(view.clearIds));
    if (held) content.querySelector(`[data-key="${held}"]`)?.focus();
  }

  /** A button that keeps the keyboard's place when the list is redrawn. */
  function action(label, cls, key, onClick) {
    const b = button(label, cls, onClick);
    b.dataset.key = key;
    return b;
  }

  function line(r, when, past) {
    const node = el('div', `mrow rrow${past ? ' past' : ''}`);
    node.appendChild(el('span', 'rtime num', when));
    const grow = el('div', 'grow');
    grow.appendChild(el('div', '', r.text));
    node.appendChild(grow);
    if (r.context) node.appendChild(el('span', 'tag', r.context));
    return node;
  }

  function row(r) {
    const node = line(r, r.when, false);
    if (r.state === 'snoozed' && r.snoozeUntil > Date.now()) node.appendChild(el('span', 'tag', `Snoozed until ${hhmm(r.snoozeUntil)}`));
    if (r.stage === 'overdue') node.appendChild(el('span', 'tag amber', 'Overdue'));
    if (r.stage === 'due') node.appendChild(el('span', 'tag amber', 'Due now'));
    const acts = el('span', 'ract');
    acts.appendChild(action('Done', 'btn xs primary', `done-${r.id}`, () => resolve(r, 'completed')));
    if (r.stage !== 'upcoming') acts.appendChild(action('Snooze 10 min', 'btn xs', `snooze-${r.id}`, () => snooze(r)));
    acts.appendChild(action('Dismiss', 'btn xs', `dismiss-${r.id}`, () => resolve(r, 'dismissed')));
    acts.appendChild(action('Edit', 'btn xs', `edit-${r.id}`, () => { editing = r.id; render(); content.querySelector('.rtext')?.focus(); }));
    acts.appendChild(action('Delete', 'btn xs dangerq', `del-${r.id}`, () => remove(r)));
    node.appendChild(acts);
    return node;
  }

  function pastRow(r) {
    const node = line(r, hhmm(r.doneAt), true);
    node.appendChild(el('span', 'tag', TAGS[r.state]));
    const acts = el('span', 'ract');
    acts.appendChild(action('Undo', 'btn xs', `undo-${r.id}`, () => reopen(r)));
    acts.appendChild(action('Delete', 'btn xs dangerq', `del-${r.id}`, () => remove(r)));
    node.appendChild(acts);
    return node;
  }

  function clearControl(ids) {
    const name = tab === 'completed' ? 'Clear completed' : 'Clear history';
    const box = el('div', 'rclear');
    if (!confirming) {
      box.appendChild(action(name, 'btn xs dangerq', 'clear', () => { confirming = true; render(); content.querySelector('[data-key="keep"]')?.focus(); }));
      return box;
    }
    const what = `${ids.length} ${tab === 'completed' ? 'completed' : 'finished'} reminder${ids.length === 1 ? '' : 's'}`;
    box.appendChild(el('span', '', `Remove ${what}${only ? ` from ${contextName(only)}` : ''} for good? Unfinished ones are kept.`));
    box.appendChild(action('Cancel', 'btn xs', 'keep', () => { confirming = false; render(); }));
    box.appendChild(action('Remove', 'btn xs dangerq', 'wipe', async () => {
      const out = await api.clearHistory(ids);
      confirming = false;
      if (out.error) { render(); toast(changeError(out.error)); return; }
      await changed();
    }));
    return box;
  }

  function editRow(r) {
    const form = el('form', 'mrow rrow redit');
    const day = el('input'); day.type = 'date'; day.value = r.day; day.setAttribute('aria-label', 'Day');
    const time = el('input'); time.type = 'time'; time.value = r.time; time.setAttribute('aria-label', 'Time');
    const text = el('input', 'rtext'); text.value = r.text; text.maxLength = 200; text.setAttribute('aria-label', 'Reminder');
    const err = el('div', 'err small'); err.hidden = true; err.setAttribute('role', 'alert');
    const fields = el('div', 'grow rfields');
    const when = el('div', 'rwhen'); when.append(day, time);
    fields.append(when, text, err);
    form.append(fields, button('Cancel', 'btn xs', () => { editing = null; render(); }));
    const save = el('button', 'btn xs primary', 'Save'); save.type = 'submit';
    form.appendChild(save);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      save.disabled = true;
      const out = await api.change(r.id, day.value, time.value, text.value);
      save.disabled = false;
      if (out.error) { err.textContent = changeError(out.error); err.hidden = false; return; }
      editing = null;
      await changed();
    });
    return form;
  }

  async function changed() {
    onChange();
    await refresh();
  }

  async function run(request, done, undo) {
    const out = await request;
    if (out.error) { toast(changeError(out.error)); await refresh(); return; }
    await changed();
    toast(done, undo);
  }
  const resolve = (r, how) => run(api.resolve(r.id, how), how === 'completed' ? 'Marked done.' : 'Dismissed.', () => reopen(r));
  const snooze = (r) => run(api.snooze(r.id), 'Snoozed for 10 minutes.');
  const remove = (r) => run(api.remove(r.id), 'Deleted.', async () => { await api.undo(r.id); await changed(); });
  async function reopen(r) {
    const out = await api.reopen(r.id);
    if (out.error) toast(changeError(out.error));
    await changed();
  }

  function toast(text, onUndo) {
    toasts.textContent = '';
    clearTimeout(undoTimer);
    const t = el('div', 'mtoast', text);
    t.setAttribute('role', 'status');
    if (onUndo) t.appendChild(button('Undo', 'btn xs', () => { toasts.textContent = ''; onUndo(); }));
    toasts.appendChild(t);
    undoTimer = setTimeout(() => { toasts.textContent = ''; }, 8000);
  }

  async function refresh({ quietly = false } = {}) {
    const out = await api.list();
    if (out.error) {
      if (quietly) return;
      shownSig = '';
      content.textContent = '';
      content.appendChild(el('p', 'err', 'I couldn’t open your reminders just now. Try again in a moment.'));
      return;
    }
    lists = { coming: out.coming || [], missed: out.missed || [], history: out.history || [] };
    const sig = JSON.stringify(lists);
    if (quietly && sig === shownSig) return;
    shownSig = sig;
    // A form being filled in is never redrawn under their hands.
    if (!(quietly && (editing || confirming))) render();
  }

  // Upcoming turns Due, then Overdue, and another window may change things.
  const timer = setInterval(() => { if (!root.hidden) void refresh({ quietly: true }); }, 30 * 1000);
  timer.unref?.();

  async function openPage() {
    opener = document.activeElement;
    editing = null;
    confirming = false;
    showOlder = false;
    tab = 'active';
    root.hidden = false;
    frame.show();
    await refresh();
  }
  function close() {
    root.hidden = true;
    toasts.textContent = '';
    opener?.focus?.();
    opener = null;
    onClose();
  }

  return { open: openPage, close, refresh: () => (root.hidden ? null : refresh()), get visible() { return !root.hidden; } };
}
