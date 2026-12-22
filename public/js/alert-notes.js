// Alert wording and rules on the page (alerts.html, settings.html "Alerts"). Pure, so it is tested
// in Node. The cards' own words (headings, titles, buttons, spoken lines) come from the server
// (server/alerts.js); this file only decides what the page does with them.

/** Browser notifications in Settings: the word, how to fix it, and whether a click can ask. */
export const NOTIFY_HELP = 'To turn them on: click the small icon at the left of the web address, then next to Notifications choose Allow. '
  + 'If they still don’t appear, check Apple menu → System Settings → Notifications → Google Chrome.';
export function notificationStatus(permission) {
  if (permission === 'granted') return { word: 'Allowed', help: '', canAsk: false };
  if (permission === 'denied') return { word: 'Not allowed', help: NOTIFY_HELP, canAsk: false };
  if (permission === 'default') return { word: 'Not turned on yet', help: '', canAsk: true };
  return { word: 'Not available in this browser', help: '', canAsk: false };
}

/**
 * What an alert that has just come up does (AC-37, AC-42):
 *   chime   a soft sound, unless silent (quiet hours, or "While you were away")
 *   voice   Jarvis says it, unless silent or Voice is muted
 *   notify  a browser notification when the Jarvis tab isn't in front and they're allowed;
 *           in quiet hours too, but silent then
 */
export function alertPlan({ silent }, { muted = false, inFront = true, permission = 'default' } = {}) {
  return {
    chime: !silent,
    voice: !silent && !muted,
    notify: !inFront && permission === 'granted',
    notifySilent: !!silent,
  };
}

/** The card's first line: "Reminder · 23:15 · Quiet hours · shown silently" when silent (alerts.html 13). */
export function headingText(view) {
  return view.quiet && view.kind !== 'away' ? `${view.heading} · Quiet hours · shown silently` : view.heading;
}

/** The folded line for an older alert under the newest one (alerts.html 12). */
export const foldedText = (view) => [view.heading, view.title].filter(Boolean).join(' · ');

/**
 * The one row standing for every alert under the top one: "3 more · 2 overdue". A reminder is overdue
 * 15 minutes after its time, or at once if it was missed while Jarvis was closed.
 */
export function foldSummary(rest) {
  let total = 0, overdue = 0;
  for (const v of rest) {
    if (v.kind === 'away') {
      total += v.rows.length;
      overdue += v.rows.filter((r) => r.key.startsWith('rem|')).length;
    } else {
      total += 1;
      if (v.kind === 'reminder' && v.stage !== 'due') overdue += 1;
    }
  }
  return [`${total} more`, ...(overdue ? [`${overdue} overdue`] : [])].join(' · ');
}

/** The transcript note after a reminder tool ran (alerts.html 1): "Reminder set · Call Mum · today 16:00". */
export function reminderNoteText(ev) {
  const r = ev.reminder || {};
  const when = String(r.when || '').replace(/^(Today|Tomorrow|Yesterday)\b/, (w) => w.toLowerCase());
  if (ev.kind === 'cancelled') return `Reminder cancelled · ${r.text}`;
  if (ev.kind === 'completed') return `Reminder done · ${r.text}`;
  if (ev.kind === 'dismissed') return `Reminder dismissed · ${r.text}`;
  return `${ev.kind === 'changed' ? 'Reminder changed' : 'Reminder set'} · ${r.text} · ${when}`;
}

/** The morning brief's slim banner: "Morning brief ready · 3 events · 2 important emails". */
export function briefLine(view) {
  const counts = String(view.lines?.[0] || '').replace(/\.$/, '').split(', ').filter(Boolean);
  return ['Morning brief ready', ...counts, ...(view.quiet ? ['Quiet hours'] : [])].join(' · ');
}
