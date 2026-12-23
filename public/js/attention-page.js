// The Attention page: everything that needs doing, with the button that does it. It shows what
// dashboard-data.js already read, so opening or filtering it calls neither Claude nor Gmail; only
// "Check mail now" does, and only when pressed. There are no approve buttons here: "Review" takes
// you to the approval card in Jarvis's panel.

import { assistantName } from './identity.js';
import { el, button, tagFor } from './day-rows.js';
import { pageHead, contextName } from './page-frame.js';
import { RESTART_MESSAGE } from './dashboard-data.js';
import { FILTERS, GROUPS, filterOf, attentionList, actionsFor, ageText, ago } from './attention.js';

const EMPTY = {
  all: ['Nothing needs you right now', 'Approvals, overdue reminders, enquiries, and sign-in or website problems show up here.'],
  approval: ['No approvals waiting', `When ${assistantName()} wants to send or change something, it asks first and is listed here.`],
  reminder: ['No overdue reminders', 'A reminder appears here once its time has come, until you mark it done.'],
  enquiry: ['No enquiries waiting', 'Customer enquiries that are urgent, or unanswered for over a day, show up here.'],
  linear: ['Nothing new in development', 'Linear tickets show up here when they are assigned, blocked, unblocked, due, stale or a launch is at risk.'],
  issue: ['No problems', 'Google sign-in, website and connection problems show up here.'],
};

/**
 * @param root     the page element (#attention)
 * @param data     dashboard-data.js
 * @param claude   () => the status check's word
 * @param act      (name, item) => Promise<string | void>: does a row's button; a string is a problem to show
 * @param check    () => Promise<string | void>: "Check mail now"
 * @param blocked  () => why switching workspace must wait, or ''
 */
export function createAttentionPage({ root, data, claude, act, check, blocked = () => '' }) {
  let filter = 'all';
  let opener = null;
  let checking = false;
  let problem = '';
  let drawn = '';
  const busy = new Set();      // rows whose button is being done

  const sheet = el('div', 'sheet attpage');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'attTitle');
  const frame = pageHead({ title: 'Attention', titleId: 'attTitle', onClose: () => close() });
  const tabs = el('div', 'mtabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Show');
  const tabButtons = FILTERS.map(([key, label]) => {
    const b = button('mtab', label, () => { filter = key; render(); });
    b.setAttribute('role', 'tab');
    return [key, label, b];
  });
  tabs.append(...tabButtons.map(([, , b]) => b));
  const alert = el('p', 'err');
  alert.setAttribute('role', 'alert');
  const content = el('div', 'mcontent');
  const enquiries = el('div', 'attcheck');
  sheet.append(frame.head, tabs, alert, content, enquiries);
  root.appendChild(sheet);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    close();
  }, true);

  async function run(name, item) {
    problem = '';
    busy.add(item.id);
    render();
    const out = await Promise.resolve(act(name, item)).catch(() => `${assistantName()} didn’t answer. Try again in a moment.`);
    busy.delete(item.id);
    problem = typeof out === 'string' ? out : '';
    render();
  }

  function row(item, view, now) {
    const { primary, secondary, note } = actionsFor(item, now);
    const line = el('div', `mrow attrow`);
    line.appendChild(el('i', `att k-${item.type}`));
    const grow = el('div', 'grow');
    grow.appendChild(el('div', 'attname', item.title));
    const meta = el('div', 'attmeta');
    if (item.context && (view === 'everything' || !item.here)) meta.appendChild(tagFor({ scope: item.scope, context: contextName(item.context) }));
    const age = ageText(item, now);
    const detail = item.type === 'reminder' && item.detail === 'Due now' && age ? '' : item.detail;   // "Due 2 h ago" says it
    meta.appendChild(el('span', '', [detail, age].filter(Boolean).join(' · ')));
    grow.appendChild(meta);
    if (item.type === 'enquiry') grow.appendChild(el('div', 'meta', [item.address && `${item.from} <${item.address}>`, item.subject].filter(Boolean).join(' · ')));
    if (item.type === 'linear') {
      grow.appendChild(el('div', 'meta', `Why it matters: ${item.why}`));
      grow.appendChild(el('div', 'meta', `Next: ${item.next}`));
      if (item.also?.length) grow.appendChild(el('div', 'meta', `Also: ${item.also.join('; ')}`));
    }
    if (note) grow.appendChild(el('div', 'meta', note));
    const wait = primary?.[0] === 'switch' ? blocked() : '';
    if (wait) grow.appendChild(el('div', 'meta warnline', wait));
    line.appendChild(grow);
    const buttons = el('div', 'btns');
    for (const [pair, cls] of [[secondary, 'btn xs'], [primary, 'btn xs primary']]) {
      if (!pair) continue;
      const [name, label] = pair;
      const b = button(cls, label, () => { void run(name, item); });
      b.dataset.key = `${item.id}|${name}`;
      b.disabled = busy.has(item.id) || (name === 'switch' && !!wait);
      buttons.appendChild(b);
    }
    line.appendChild(buttons);
    return line;
  }

  function drawEnquiries(s, now) {
    enquiries.textContent = '';
    const checks = s.attention?.enquiries || [];
    enquiries.hidden = !checks.length || !['all', 'enquiry'].includes(filter);
    if (enquiries.hidden) return;
    const lines = el('div', 'grow');
    for (const c of checks) {
      lines.appendChild(el('div', 'meta', `${contextName(c.context)}: ${c.checkedAt ? `enquiries last checked ${ago(c.checkedAt, now)}` : 'enquiries not checked yet'}`));
    }
    enquiries.appendChild(lines);
    if (!checks.some((c) => c.here)) return;
    const right = el('div', 'attchecknow');
    const b = button('btn', checking ? 'Checking mail…' : 'Check mail now', async () => {
      checking = true; problem = ''; render();
      const out = await Promise.resolve(check()).catch(() => `${assistantName()} didn’t answer. Try again in a moment.`);
      checking = false;
      problem = typeof out === 'string' ? out : '';
      render();
      void data.refresh();
    });
    b.dataset.key = 'check';
    b.disabled = checking;
    right.append(b, el('span', 'meta', 'Reads recent email and may use Claude (API spend).'));
    enquiries.appendChild(right);
  }

  function render() {
    if (root.hidden) return;
    const s = data.get();
    const now = Date.now();
    const items = attentionList(s.attention, claude());
    const where = s.view === 'everything' ? 'All workspaces' : contextName();
    frame.chip.textContent = where;
    frame.chip.hidden = !where;
    for (const [key, label, b] of tabButtons) {
      const n = items.filter((i) => key === 'all' || filterOf(i.type) === key).length;
      b.textContent = s.attention ? `${label} ${n}` : label;
      b.setAttribute('aria-selected', String(key === filter));
    }
    alert.textContent = problem;
    alert.hidden = !problem;

    // Redrawn only when something on it changed, keeping a keyboard user on the same button.
    const sig = JSON.stringify([items, filter, s.view, s.restart, !!s.attention, s.failed.attention, [...busy], checking, problem, blocked(), Math.floor(now / 60000), s.attention?.enquiries, s.attention?.linearMore]);
    if (sig === drawn) return;
    drawn = sig;
    const had = sheet.contains(document.activeElement) ? document.activeElement.dataset.key : '';

    content.textContent = '';
    const shown = items.filter((i) => filter === 'all' || filterOf(i.type) === filter);
    if (!shown.length) {
      if (!s.attention) content.appendChild(el('p', s.failed.attention ? 'err' : 'dim', s.restart ? RESTART_MESSAGE : s.failed.attention ? 'I couldn’t check just now.' : 'Checking…'));
      else {
        const empty = el('div', 'mempty');
        empty.append(el('h3', '', EMPTY[filter][0]), el('div', '', EMPTY[filter][1]));
        content.appendChild(empty);
      }
    }
    for (const [level, name] of GROUPS) {
      const group = shown.filter((i) => i.level === level);
      if (!group.length) continue;
      const list = el('div', 'mlist');
      list.append(...group.map((i) => row(i, s.view, now)));
      content.append(el('h2', 'mgroup', name), list);
    }
    if (s.attention?.linearMore && ['all', 'linear'].includes(filter)) content.appendChild(el('p', 'meta', `${s.attention.linearMore} more development items aren’t shown. The Roadmap tab has everything.`));
    drawEnquiries(s, now);
    if (had) sheet.querySelector(`[data-key="${CSS.escape(had)}"]`)?.focus();
  }

  data.on(render);
  setInterval(render, 30_000);      // ages and countdowns move on

  function open() {
    opener = document.activeElement;
    filter = 'all'; problem = ''; drawn = '';
    root.hidden = false;
    render();
    frame.title.focus();
    void data.refresh();           // saved data and the calendar, as Home: no Claude, no Gmail
  }
  function close() {
    root.hidden = true;
    opener?.focus?.();
    opener = null;
  }
  return { open, close, refresh: render, get visible() { return !root.hidden; } };
}
