// The Jarvis panel is either open (orb, cards and transcript) or a narrow rail (orb, status and
// Talk). That choice and voice mute (AC-10) are remembered on this Mac in Chrome's storage.

export const MODES = ['open', 'rail'];
export const KEYS = { chatMode: 'jarvis.chatMode', muted: 'jarvis.muted', setupDone: 'jarvis.setupDone' };

/** C switches between the two. */
export const nextMode = (mode) => (mode === 'open' ? 'rail' : 'open');

/** What was saved, including the old "caption" and "hidden" choices, which are now the rail. */
export const readMode = (saved) => (saved === 'rail' || saved === 'caption' || saved === 'hidden' ? 'rail' : 'open');

/** Small wrapper so a blocked or missing storage never breaks Jarvis. */
export function createSettings(storage) {
  function get(key, fallback) {
    try { const v = storage.getItem(key); return v === null ? fallback : v; } catch { return fallback; }
  }
  function set(key, value) {
    try { storage.setItem(key, value); } catch { /* storage switched off: the choice just isn't remembered */ }
  }
  return {
    get, set,
    get chatMode() { return readMode(get(KEYS.chatMode, 'open')); },   // first run: open
    set chatMode(m) { if (MODES.includes(m)) set(KEYS.chatMode, m); },
    get muted() { return get(KEYS.muted, '0') === '1'; },
    set muted(v) { set(KEYS.muted, v ? '1' : '0'); },
    get setupDone() { return get(KEYS.setupDone, '0') === '1'; },
    set setupDone(v) { set(KEYS.setupDone, v ? '1' : '0'); },
  };
}
