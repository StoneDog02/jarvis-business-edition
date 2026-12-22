// Spending on screen (Step 4b, docs/wireframes/settings.html): the chip's look, the limit box's
// checks and the Settings wording. Pure, so it is tested in Node (tests/spend.test.js).
// The numbers and the chip's words come from the server (server/spend.js).

import { assistantName } from './identity.js';
export const LIMIT_MIN = 1;
export const LIMIT_MAX = 500;
export const LIMIT_ERROR = 'Enter an amount between $1 and $500.';

/** "$6.40"; whole dollars without cents ("$20"); tiny prices keep their digits ("$0.0065"). */
export function money(n) {
  const v = Math.max(0, Number(n) || 0);
  if (Number.isInteger(v)) return `$${v}`;
  return v < 0.01 ? `$${String(v)}` : `$${v.toFixed(2)}`;
}

/** The chip: its words and its look (the words change with the state, not just the colour). */
export function chipLook(view) {
  if (!view) return { text: '…', cls: '' };
  // Amber from 80%, and still amber when he chose to carry on past the limit.
  return { text: view.chip, cls: view.state === 'paused' ? 'paused' : view.state === 'warning' || view.state === 'override' ? 'warn' : '' };
}

/** The limit he typed, as a number, or the error to show under the box. */
export function checkLimit(text) {
  const t = String(text ?? '').trim().replace(/^\$/, '');
  const n = Number(t);
  if (!t || !Number.isFinite(n) || n < LIMIT_MIN || n > LIMIT_MAX) return { error: LIMIT_ERROR };
  return { value: Math.round(n * 100) / 100 };
}

/** "Jarvis warns you at 80% ($24) and pauses paid requests at $30. You've used $20.00 so far this month." */
export function limitHint(limit, used) {
  return `${assistantName()} warns you at 80% (${money(Math.round(limit * 80) / 100)}) and pauses paid requests at ${money(limit)}. You’ve used ${money(used)} so far this month.`;
}

/** The read-only safety cap line (AC-47), with the real number. */
export const safetyCapText = (n) => `If one request needs more than ${n} steps, ${assistantName()} stops and asks you first.`;

/** "Continuing this month anyway since 18 Dec, 14:05." */
export function overrideText(at) {
  const d = new Date(at);
  if (Number.isNaN(+d)) return '';
  return `Continuing this month anyway since ${d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. The limit applies again from the 1st.`;
}

/** The safety net (AC-48): plain steps, no links that need his login. Menu names from Anthropic's docs. */
export const CONSOLE_STEPS = [
  'In Chrome, go to platform.claude.com and sign in to the Anthropic Console.',
  'Open the Spend limits page (its address is platform.claude.com/spending/spend-limits).',
  'Next to Monthly spend limit, click Adjust limit (or Set limit).',
  `Enter an amount a little above ${assistantName()}’s own limit, for example 25, and save. Anthropic then refuses requests above it, even if ${assistantName()}’s count is wrong.`,
];

/**
 * Should the window reload to change voices? At the monthly limit the free voice and Chrome's
 * listening are used, and the paid ones again once he raises the limit or continues. The window
 * picks its voices when it opens, so it reloads, but only when nothing is going on.
 */
export function voicesNeedReload({ pausedAtLoad, paidKeys, view }) {
  if (!paidKeys || !view) return false;
  return (view.state === 'paused') !== !!pausedAtLoad;
}
