// The pieces Home and the Agenda page share: times, workspace tags and one row of a day.

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
export function button(cls, text, onClick) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
export const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

const workspaceOf = (entry) => String((entry.kind === 'event' ? entry.workspace : entry.scope) || 'personal').split('/')[0];
/** Where it comes from: an event's calendar, or a reminder's workspace. */
export const tagFor = (entry) => el('span', `tag ws-${workspaceOf(entry)}`, entry.kind === 'event' ? entry.calendar : entry.context || 'Personal');

export function entryRow(entry) {
  const li = el('li', `ws-${workspaceOf(entry)}${entry.past ? ' past' : ''}`);
  const text = el('span', 'dtext', entry.kind === 'event' ? entry.title : entry.text);
  if (entry.place) text.appendChild(el('span', 'dplace', entry.place));
  if (entry.kind === 'reminder') text.appendChild(el('span', 'dplace', 'Reminder'));
  li.append(el('span', 'dwhen', entry.allDay ? 'All day' : clock(entry.at)), text, tagFor(entry));
  return li;
}

/** Calendars that couldn't be read, in plain words. */
export function calendarProblems(agenda) {
  const words = { 'signed-out': 'not signed in', 'google-login': 'sign-in has expired', 'google-permission': 'needs permission' };
  return (agenda?.calendars || []).filter((c) => c.problem).map((c) => `${c.name}: ${words[c.problem] || 'Google didn’t answer'}`);
}
