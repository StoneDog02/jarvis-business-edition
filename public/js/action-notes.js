// Wording for approval cards on the page (design-notes.md "Chat panel" and "Approval cards"):
// the one-line transcript notes and the quiet countdown. Pure, so it is tested in Node.
// The card's own words (titles, buttons, results) come from the server (server/approvals.js).

/** "4:51": minutes and seconds left, never below 0:00. */
export function countdownText(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The footer under the buttons: "Or say “yes, send it” · Cancels itself in 4:51". */
export function footerText(view, msLeft) {
  return `${view.footer} · Cancels itself in ${countdownText(msLeft)}`;
}

const NOTHING = { email: 'nothing was sent', 'event-add': 'nothing was added', 'event-move': 'nothing was changed', 'event-remove': 'nothing was removed', 'drive-save': 'nothing was saved' };

/**
 * The transcript's one-line note when a card appears or ends, or null when nothing new happened
 * (`before`: the state this card had last time, if any).
 */
export function actionNoteText(view, before = null) {
  if (view.state === before) return null;
  switch (view.state) {
    case 'waiting':
      if (before === 'failed') return `Ready again · needs your approval · ${view.summary}`;
      return view.replaces ? `Card updated · needs a fresh yes · ${view.summary}` : `Waiting for your approval · ${view.summary}`;
    case 'done': return `${view.status} · ${view.summary} · approved by you (${view.how === 'said' ? 'said' : 'clicked'})`;
    case 'cancelled': return `Cancelled · ${NOTHING[view.kind] || 'nothing was changed'}`;
    case 'failed': return `${view.status} · ${view.summary}`;
    case 'unknown': return `Not sure it went through · ${view.summary}`;
    default: return null;   // running, replaced: the new card's note says it
  }
}
