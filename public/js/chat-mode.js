// Chat panel modes (AC-54): Open (full transcript), Caption (latest line), Hidden (presence only).
// Saved settings: chat mode and voice mute (AC-10) are remembered on this Mac in Chrome's storage.

export const MODES = ['open', 'caption', 'hidden'];
export const KEYS = { chatMode: 'jarvis.chatMode', muted: 'jarvis.muted', setupDone: 'jarvis.setupDone' };

/** C cycles Open -> Caption -> Hidden -> Open. */
export function nextMode(mode) {
  const i = MODES.indexOf(mode);
  return MODES[(i < 0 ? 0 : i + 1) % MODES.length];
}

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
    get chatMode() { const m = get(KEYS.chatMode, 'open'); return MODES.includes(m) ? m : 'open'; }, // first run: Open
    set chatMode(m) { if (MODES.includes(m)) set(KEYS.chatMode, m); },
    get muted() { return get(KEYS.muted, '0') === '1'; },
    set muted(v) { set(KEYS.muted, v ? '1' : '0'); },
    get setupDone() { return get(KEYS.setupDone, '0') === '1'; },
    set setupDone(v) { set(KEYS.setupDone, v ? '1' : '0'); },
  };
}
