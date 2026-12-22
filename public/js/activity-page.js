// The Activity page (AC-35, docs/wireframes/activity.html): every email, event or change Jarvis
// proposed, with the time, what it was in plain words, who approved it and how, and the result.
// Read-only: nothing here can be edited or deleted. Stored only on this Mac (data/activity/).
// Opened from "Activity" in the controls bar; Esc or Close goes back.
// The row wording (title, how, tag) comes from the server (server/activity.js activityRow).

import { assistantName } from './identity.js';
import { pageHead, contextName } from './page-frame.js';


const PAGE = 50;              // rows shown at a time, then "Show older"
export const FILTERS = [
  ['all', 'All', () => true],
  ['done', 'Done', (r) => r.tag === 'Done'],
  ['cancelled', 'Cancelled', (r) => r.tag === 'Cancelled' || r.tag === 'Replaced'],
  ['failed', 'Didn’t work', (r) => r.tag === 'Didn’t work' || r.tag === 'Not sure'],
];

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
const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const dayKey = (ms) => new Date(ms).toDateString();

/** "Today · Friday 18 December", "Yesterday · …", or the day. */
export function dayHeading(ms, now = Date.now()) {
  const d = new Date(ms), n = new Date(now);
  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
  const name = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  if (d.toDateString() === n.toDateString()) return `Today · ${name}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday · ${name}`;
  return name;
}

const TAG_CLASS = { Done: 'ok', 'Didn’t work': 'bad', 'Not sure': 'amber', Waiting: 'amber' };

/**
 * @param root  the overlay element (#activity)
 * @param list  () => Promise<{ rows } | { error }>   (api.js activityList)
 */
export function createActivityPage({ root, list, onClose = () => {} }) {
  let rows = [];
  let filter = 'all';
  let shown = PAGE;
  let opener = null;
  const open = new Set();      // rows with "Show details" open

  const sheet = el('div', 'sheet ticks actpage');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'actTitle');
  const frame = pageHead({ title: 'Activity', titleId: 'actTitle', everywhere: true, onClose: () => close() });
  const lead = el('p', 'lead', `Everything ${assistantName()} has done, or was asked to do and didn’t. Stored only on this Mac.`);
  const tabs = el('div', 'mtabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Show');
  const tabButtons = FILTERS.map(([key, label]) => {
    const b = button(label, 'mtab', () => { filter = key; shown = PAGE; render(); });
    b.setAttribute('role', 'tab');
    return [key, b];
  });
  tabs.append(...tabButtons.map(([, b]) => b));
  const content = el('div', 'mcontent');
  content.setAttribute('aria-live', 'polite');
  const foot = el('p', 'foot', 'Read only. Rows can’t be edited or deleted, so this record stays trustworthy. Deleting all memory doesn’t clear it.');
  sheet.append(frame.head, lead, tabs, content, foot);
  root.appendChild(sheet);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    close();
  }, true);

  function render() {
    for (const [key, b] of tabButtons) b.setAttribute('aria-selected', String(key === filter));
    content.textContent = '';
    if (!rows.length) {
      const empty = el('div', 'mempty');
      empty.append(el('h3', '', 'Nothing yet'), el('div', '', `When ${assistantName()} sends, books or changes anything for you, it will be listed here, along with anything you cancelled.`));
      content.appendChild(empty);
      return;
    }
    const test = FILTERS.find(([k]) => k === filter)[2];
    const picked = rows.filter(test);
    if (!picked.length) {
      const empty = el('div', 'mempty');
      empty.append(el('h3', '', 'Nothing here'), el('div', '', filter === 'failed' ? `Everything ${assistantName()} tried has worked.` : 'Nothing in this list yet.'),
        button('Show all', 'btn xs', () => { filter = 'all'; render(); }));
      content.appendChild(empty);
      return;
    }
    let lastDay = null;
    let listBox = null;
    for (const r of picked.slice(0, shown)) {
      if (dayKey(r.at) !== lastDay) {
        lastDay = dayKey(r.at);
        content.appendChild(el('h2', 'mgroup', dayHeading(r.at)));
        listBox = el('div', 'mlist');
        content.appendChild(listBox);
      }
      listBox.appendChild(rowEl(r));
    }
    if (picked.length > shown) content.appendChild(button('Show older', 'btn', () => { shown += PAGE; render(); }));
  }

  function rowEl(r) {
    const row = el('div', 'mrow arow');
    row.appendChild(el('span', 'atime num', clock(r.at)));
    const grow = el('div', 'grow');
    grow.appendChild(el('div', 'atitle', r.title));
    const how = el('div', 'meta');
    how.append(r.how, ' · ');
    const isOpen = open.has(r.id);
    const toggle = button(isOpen ? 'Hide details' : 'Show details', 'linkbtn', () => { if (open.has(r.id)) open.delete(r.id); else open.add(r.id); render(); });
    toggle.setAttribute('aria-expanded', String(isOpen));
    how.appendChild(toggle);
    grow.appendChild(how);
    if (isOpen) grow.appendChild(detailsEl(r.card));
    row.appendChild(grow);
    if (r.context) row.appendChild(el('span', 'tag wstag', contextName(r.context)));
    row.appendChild(el('span', `tag ${TAG_CLASS[r.tag] || ''}`, r.tag));
    return row;
  }

  /** Exactly what was on the approval card. */
  function detailsEl(card) {
    const box = el('div', 'adetails');
    box.appendChild(el('div', 'small dim', card.title));
    const dl = el('dl', 'alines');
    for (const l of card.lines || []) { dl.appendChild(el('dt', '', l.label)); dl.appendChild(el('dd', '', l.value + (l.note ? ` ${l.note}` : ''))); }
    box.appendChild(dl);
    if (card.text != null) box.appendChild(el('pre', 'atext', card.text));
    return box;
  }

  async function refresh() {
    const out = await list();
    if (out.error) { content.textContent = ''; content.appendChild(el('p', 'err', 'I couldn’t open the Activity record just now. Try again in a moment.')); return; }
    rows = out.rows || [];
    render();
  }

  async function openPage() {
    opener = document.activeElement;
    filter = 'all'; shown = PAGE; open.clear();
    root.hidden = false;
    frame.show();
    await refresh();
  }
  function close() {
    root.hidden = true;
    opener?.focus?.();
    opener = null;
    onClose();
  }

  return { open: openPage, close, get visible() { return !root.hidden; } };
}
