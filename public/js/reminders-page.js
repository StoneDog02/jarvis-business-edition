// The Reminders page (AC-38, docs/wireframes/alerts.html 5 and 6): what's coming up, soonest first,
// each with Edit (time and text in place) and Delete (straight away, with Undo); then the earlier
// ones. Stored only on this Mac (data/reminders/). Opened from "Reminders" in the controls bar;
// Esc or Close goes back. The same works by voice ("move the rent one to 10").

import { pageHead, contextName } from './page-frame.js';

export const CHANGE_ERRORS = {
  past: 'That time has already passed. Pick a later time.',
  'clock-change': 'That time doesn’t exist that day, because the clocks go forward. Pick another time.',
  far: 'That’s more than a year ahead. Pick a nearer day.',
  'no-text': 'Type what you’d like to be reminded of.',
  bad: 'Pick a day and a time.',
  gone: 'That reminder has already gone.',
};
export const changeError = (kind) => CHANGE_ERRORS[kind] || 'Jarvis didn’t answer. Try again in a moment.';
const TAGS = { dismissed: 'Dismissed', missed: 'Missed', showing: 'On screen now' };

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
 * @param root  the overlay element (#reminders)
 * @param api   remindersApi (api.js)
 */
export function createRemindersPage({ root, api, onClose = () => {} }) {
  let lists = { coming: [], earlier: [] };
  let editing = null;          // id being edited
  let only = '';               // show one workspace's reminders ('' = all)
  let opener = null;
  let undoTimer = null;

  const sheet = el('div', 'sheet ticks rempage');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'remTitle');
  const frame = pageHead({ title: 'Reminders', titleId: 'remTitle', everywhere: true, onClose: () => close() });
  const content = el('div', 'mcontent');
  content.setAttribute('aria-live', 'polite');
  const toasts = el('div', 'mtoasts');
  const foot = el('p', 'foot', 'Kept only on this Mac. When one is due, Jarvis shows it with a soft chime and says it (silently in quiet hours).');
  const filter = el('select', 'rfilter');
  filter.setAttribute('aria-label', 'Show reminders from');
  filter.addEventListener('change', () => { only = filter.value; editing = null; render(); });
  sheet.append(frame.head, filter, content, foot, toasts);
  root.appendChild(sheet);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    if (editing) { editing = null; render(); return; }
    close();
  }, true);

  function render() {
    content.textContent = '';
    const contexts = [...new Set([...lists.coming, ...lists.earlier].map((r) => r.context).filter(Boolean))].sort();
    if (!contexts.includes(only)) only = '';
    filter.textContent = '';
    for (const [value, name] of [['', 'All workspaces'], ...contexts.map((c) => [c, c])]) {
      const o = el('option', '', name); o.value = value; filter.appendChild(o);
    }
    filter.value = only;
    filter.hidden = !contexts.length;
    frame.chip.textContent = contextName(only) || 'All workspaces';   // says what the list is showing
    const shown = (rows) => (only ? rows.filter((r) => r.context === only) : rows);
    if (!lists.coming.length && !lists.earlier.length) {
      const empty = el('div', 'mempty');
      empty.append(el('h3', '', 'No reminders'), el('div', '', 'Just say “remind me at 4 to call Mum”, or “in 20 minutes”, and it will show up here.'));
      content.appendChild(empty);
      return;
    }
    group('Coming up', shown(lists.coming), true);
    group('Earlier', shown(lists.earlier), false);
  }

  function group(name, rows, canEdit) {
    if (!rows.length) return;
    content.appendChild(el('h2', 'mgroup', name));
    const box = el('div', 'mlist');
    for (const r of rows) box.appendChild(editing === r.id ? editRow(r) : row(r, canEdit));
    content.appendChild(box);
  }

  function row(r, canEdit) {
    const line = el('div', 'mrow rrow');
    line.appendChild(el('span', 'rtime num', r.when));
    const grow = el('div', 'grow');
    grow.appendChild(el('div', '', r.text));
    line.appendChild(grow);
    if (r.context) line.appendChild(el('span', 'tag', r.context));
    const tag = r.state === 'snoozed' ? `Snoozed until ${hhmm(r.snoozeUntil)}` : TAGS[r.state];
    if (tag) line.appendChild(el('span', `tag${r.state === 'missed' ? ' amber' : ''}`, tag));
    if (canEdit) {
      line.appendChild(button('Edit', 'btn xs', () => { editing = r.id; render(); content.querySelector('.rtext')?.focus(); }));
      line.appendChild(button('Delete', 'btn xs dangerq', () => remove(r)));
    }
    return line;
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
      await refresh();
    });
    return form;
  }

  async function remove(r) {
    const out = await api.remove(r.id);
    if (out.error) { toast(changeError(out.error)); return; }
    await refresh();
    toast('Deleted.', async () => { await api.undo(r.id); await refresh(); });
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

  async function refresh() {
    const out = await api.list();
    if (out.error) { content.textContent = ''; content.appendChild(el('p', 'err', 'I couldn’t open your reminders just now. Try again in a moment.')); return; }
    lists = { coming: out.coming || [], earlier: out.earlier || [] };
    render();
  }

  async function openPage() {
    opener = document.activeElement;
    editing = null;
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
