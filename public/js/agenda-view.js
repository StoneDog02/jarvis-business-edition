// The Agenda page: today and the next 7 days, shown in place of Home. Events from every calendar the
// view allows, with the reminders that are still to come.

import { comingReminders, dayEntries, dayName } from './context.js';
import { RESTART_MESSAGE } from './dashboard-data.js';
import { el, entryRow, calendarProblems } from './day-rows.js';

const $ = (id) => document.getElementById(id);
const DAYS = 7;

export function createAgendaView({ data, scope }) {
  let tab = 'today';

  function draw() {
    if ($('agendaView').hidden) return;
    const s = data.get();
    const now = Date.now();
    const box = $('agendaDays');
    box.textContent = '';
    const { mine } = comingReminders(s.reminders?.coming, { scope: scope(), view: s.view, now });
    const sources = (s.agenda?.calendars || []).filter((c) => !c.problem).map((c) => c.name);
    $('agendaSources').textContent = sources.length ? sources.join(' · ') : '';
    if (!s.agenda) box.appendChild(el('p', 'dim', s.restart ? RESTART_MESSAGE : s.failed.agenda ? 'I couldn’t read your calendar just now. It will try again in a minute.' : 'Reading your calendar…'));
    for (const line of calendarProblems(s.agenda)) box.appendChild(el('p', 'warnline', line));

    const today = new Date(now).setHours(0, 0, 0, 0);
    let shown = 0;
    for (let i = tab === 'today' ? 0 : 1; i < (tab === 'today' ? 1 : DAYS); i++) {
      const start = new Date(today).setDate(new Date(today).getDate() + i);
      const rows = dayEntries(start, { events: s.agenda?.events, reminders: mine, now });
      if (!rows.length) continue;
      shown += rows.length;
      const card = el('section', 'dcard');
      const head = el('div', 'dhead');
      head.appendChild(el('h2', '', dayName(start, now)));
      const list = el('ul', 'dlist');
      list.append(...rows.map(entryRow));
      const body = el('div', 'dbody');
      body.appendChild(list);
      card.append(head, body);
      box.appendChild(card);
    }
    if (!shown && s.agenda) box.appendChild(el('p', 'dim', tab === 'today' ? 'Nothing on today.' : 'Nothing in the next 7 days.'));
  }

  for (const b of document.querySelectorAll('#agendaTabs button')) {
    b.addEventListener('click', () => {
      tab = b.dataset.tab;
      for (const x of document.querySelectorAll('#agendaTabs button')) x.setAttribute('aria-pressed', String(x === b));
      draw();
    });
  }
  data.on(draw);

  /** Swap Home and the Agenda page; the sidebar shows which one is open. */
  function show(open) {
    $('agendaView').hidden = !open;
    $('home').hidden = open;
    document.querySelector('.hello').hidden = open;
    for (const [id, on] of [['homeBtn', !open], ['agendaBtn', open]]) {
      if (on) $(id).setAttribute('aria-current', 'page');
      else $(id).removeAttribute('aria-current');
    }
    if (open) { draw(); void data.refresh(); }
  }

  return { show };
}
