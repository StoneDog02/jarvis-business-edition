// Wording for the memory notes in the conversation window (design-notes.md, Memory wording;
// conversation-states.html 6). Plain functions so they can be tested in Node.

const noStop = (s) => String(s || '').trim().replace(/[.]+$/, '');

/**
 * What changed, for "(was …)": the old fact without the words it shares with the new one at
 * the start. "You live in Manchester." -> "Manchester" when the new fact is "You live in Leeds."
 */
export function wasPart(newText, oldText) {
  const a = noStop(newText).split(/\s+/);
  const b = noStop(oldText).split(/\s+/);
  let i = 0;
  while (i < a.length - 1 && i < b.length - 1 && a[i].toLowerCase() === b[i].toLowerCase()) i++;
  return b.slice(i).join(' ') || noStop(oldText);
}

/** The note's words for a memory event from a reply. */
export function memoryNoteText(ev) {
  if (ev.kind === 'saved') return `Saved to memory: ${noStop(ev.text)}`;
  if (ev.kind === 'updated') return `Updated memory: ${noStop(ev.text)} (was ${wasPart(ev.text, ev.was)})`;
  if (ev.kind === 'undone') return 'Not saved';
  if (ev.kind === 'failed') return 'I couldn’t save that to memory. Your Mac may be low on space.';
  return '';
}

/** "Tuesday 10 November" for source lines and the Memory page. */
export function dayLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

/** The line under an answer that came from a past conversation (memory.html 12). */
export function sourceText(src) {
  return `From: ${src.title} · ${dayLabel(src.startedAt)}`;
}

/** "I’ll also remove it from 2 past conversations where it came up." (memory.html 10) */
export function forgetAlsoText(n) {
  if (!n) return '';
  return `I’ll also remove it from ${n} past conversation${n === 1 ? '' : 's'} where it came up.`;
}

// The facts file exists but can't be opened (for example its permissions changed): saving stops
// so it is never written over. Plain, with no promised fix (Step 2 fix round 2).
export const BLOCKED_MEMORY_TEXT = 'I couldn’t open my memory file, so I’m not saving anything new to it for now, to keep it safe. Nothing was deleted. The file is in the jarvis folder, under data → memory → facts.json.';
