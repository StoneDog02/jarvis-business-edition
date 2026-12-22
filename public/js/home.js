// Home: the greeting, Next up, Needs attention and Today, drawn from dashboard-data.js. Loading it
// never calls Claude. "Check now" for enquiries does, and only when pressed.

import { comingReminders, dayEntries, nextUp, untilText, dayName } from './context.js';
import { RESTART_MESSAGE } from './dashboard-data.js';
import { el, button, clock, tagFor, entryRow, calendarProblems } from './day-rows.js';

const $ = (id) => document.getElementById(id);
const SHOWN = 3;            // things on the Needs attention card
const TODAY_SHOWN = 8;

export function greeting(date = new Date()) {
  const h = date.getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

const ago = (ms, now) => {
  const mins = Math.max(0, Math.round((now - ms) / 60000));
  if (mins < 60) return mins < 2 ? 'just now' : `${mins} min ago`;
  return mins < 1440 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
};

/**
 * @param data           dashboard-data.js
 * @param scope          () => the open workspace or project id
 * @param onOpen         (what: 'reminders' | 'agenda' | 'google' | 'setup' | 'approval' | 'leads' | 'website') => {}
 * @param checkEnquiries () => Promise: the one thing here that asks Claude
 */
export function createHome({ data, scope, onOpen, checkEnquiries }) {
  let name = '';
  let claude = '';
  let checking = false;
  const all = $('attDialog');

  function greet() {
    const now = new Date();
    $('greeting').textContent = `${greeting(now)}${name ? `, ${name.split(' ')[0]}` : ''}`;
    $('today').textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  }

  function drawNext(s, coming, now) {
    const box = $('homeNext');
    box.textContent = '';
    const next = s.agenda || s.failed.agenda ? nextUp({ events: s.agenda?.events, reminders: coming, now }) : null;
    if (!next) {
      box.appendChild(el('p', 'dim', s.agenda ? 'Nothing coming up.' : s.restart ? RESTART_MESSAGE : s.failed.agenda ? 'I couldn’t read your calendar just now.' : 'Reading your calendar…'));
      return;
    }
    const today = new Date(next.at).toDateString() === new Date(now).toDateString();
    const when = el('span', 'nexttime', next.now ? 'Now' : clock(next.at));
    const sub = next.now ? `until ${clock(next.end)}` : today ? untilText(next.at, now) : dayName(next.at, now);
    const body = el('div', 'nextbody');
    body.append(el('p', 'nexttext', next.kind === 'event' ? next.title : next.text), el('p', 'nextin ic', sub));
    if (next.kind === 'reminder') body.appendChild(el('p', 'dim small', 'Reminder · no event coming up'));
    else if (next.place) body.appendChild(el('p', 'dim small', next.place));
    const go = button('go ic', '', () => onOpen(next.kind === 'event' ? 'agenda' : 'reminders'));
    go.setAttribute('aria-label', next.kind === 'event' ? 'Open the agenda' : 'Open reminders');
    const line = el('div', 'nextrow');
    line.append(when, tagFor(next), body, go);
    box.appendChild(line);
  }

  /** One thing that needs doing. Those this window can act on are buttons. */
  function item(i, view) {
    const target = { reminder: 'reminders', approval: 'approval', signin: 'google', enquiry: 'leads', website: 'website', claude: 'setup' }[i.type];
    const can = i.here || i.type === 'reminder';
    const node = can ? button(`att ${i.type}`, '', () => { all.close(); onOpen(target); }) : el('div', `att ${i.type}`);
    node.append(el('span', 'attwhat', i.detail), el('span', 'atttext', i.title));
    // Said when it isn't this window's own, so it is clear where to go.
    if (i.context && (view === 'everything' || !i.here)) node.appendChild(el('span', `tag ws-${String(i.scope).split('/')[0]}`, i.context));
    node.title = can ? i.title : `${i.title} — switch to ${i.context} to open it`;
    return node;
  }

  function things(s) {
    const items = [...(s.attention?.items || [])];
    if (claude && claude !== 'ok') items.unshift({ type: 'claude', detail: 'Claude', title: 'Jarvis can’t reach Claude with this key.', here: true });
    return items;
  }

  function drawAttention(s, now) {
    const box = $('homeAttention');
    box.textContent = '';
    const items = things(s);
    if (!items.length) box.appendChild(el('p', 'dim', s.attention ? 'Nothing needs you right now.' : s.restart ? RESTART_MESSAGE : s.failed.attention ? 'I couldn’t check just now.' : 'Checking…'));
    else box.append(...items.slice(0, SHOWN).map((i) => item(i, s.view)));
    if (items.length > SHOWN) box.appendChild(button('quiet more', `View all ${items.length}`, () => all.showModal()));
    const list = $('attList');
    list.textContent = '';
    list.append(...items.map((i) => item(i, s.view)));
    if (!items.length && all.open) all.close();

    // Enquiries are only as fresh as the last check, so say when that was.
    const note = $('enquiryNote');
    note.textContent = '';
    const checks = s.attention?.enquiries || [];
    note.hidden = !checks.length;
    if (!checks.length) return;
    const times = checks.map((c) => c.checkedAt).filter(Boolean);
    const last = times.length ? `Enquiries last checked ${ago(Math.min(...times), now)}` : 'Enquiries not checked yet';
    note.appendChild(el('span', '', checking ? 'Checking enquiries…' : last));
    if (!checking && checks.some((c) => c.here)) {
      const b = button('quiet', 'Check now', async () => {
        checking = true; draw();
        await checkEnquiries().catch(() => null);
        checking = false; void data.refresh();
      });
      b.title = 'Reads recent email and asks Claude which are enquiries';
      note.appendChild(b);
    }
  }

  function drawToday(s, coming, elsewhere, now) {
    const box = $('homeToday');
    const count = $('homeAgendaOpen');
    box.textContent = '';
    const start = new Date(now).setHours(0, 0, 0, 0);
    const rows = dayEntries(start, { events: s.agenda?.events, reminders: coming, now });
    const events = rows.filter((r) => r.kind === 'event').length;
    const rest = rows.length - events;
    count.textContent = rows.length
      ? [events ? `${events} ${events === 1 ? 'event' : 'events'}` : '', rest ? `${rest} ${rest === 1 ? 'reminder' : 'reminders'}` : ''].filter(Boolean).join(' · ')
      : 'Open agenda';
    if (rows.length) {
      // A long day keeps what is still to come in sight.
      const from = Math.max(0, Math.min(rows.findIndex((r) => !r.past), rows.length - TODAY_SHOWN));
      const list = el('ul', 'dlist');
      list.append(...rows.slice(from, from + TODAY_SHOWN).map(entryRow));
      box.appendChild(list);
      if (rows.length > TODAY_SHOWN) box.appendChild(el('p', 'dim small', `${rows.length - TODAY_SHOWN} more on the agenda page`));
    } else box.appendChild(el('p', 'dim', s.agenda ? 'Nothing on today.' : s.restart ? RESTART_MESSAGE : s.failed.agenda ? 'I couldn’t read your calendar just now.' : 'Reading your calendar…'));
    if (!s.agenda && rows.length) box.appendChild(el('p', 'dim small', s.failed.agenda ? 'Calendar not read just now.' : 'Reading your calendar…'));
    for (const line of calendarProblems(s.agenda)) box.appendChild(el('p', 'small warnline', line));
    // Other workspaces' reminders are only counted here, never named or shown.
    if (s.view === 'workspace' && elsewhere) box.appendChild(el('p', 'dim small', `${elsewhere} ${elsewhere === 1 ? 'reminder' : 'reminders'} in other workspaces`));
  }

  function draw() {
    greet();
    const s = data.get();
    const now = Date.now();
    const { mine, elsewhere } = comingReminders(s.reminders?.coming, { scope: scope(), view: s.view, now });
    drawNext(s, mine, now);
    drawAttention(s, now);
    drawToday(s, mine, elsewhere, now);
  }

  data.on(draw);
  $('attClose').addEventListener('click', () => all.close());

  return {
    start: draw,
    setOwner(n) { name = n || ''; greet(); },
    setClaude(status) { claude = status; draw(); },
  };
}
