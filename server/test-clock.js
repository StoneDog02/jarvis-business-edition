// Jarvis's "now". Normally just the Mac's clock. In test mode (JARVIS_FAKE_BRAIN=1) the Settings
// page can move it (to try the morning brief or a due reminder without waiting); outside test mode
// moving it is refused, so this can never change real reminders or alerts.
//
// The stand-in gws (server/fake-gws.js) runs as its own process; it learns the offset from the
// environment it is started with, and its "meetings in a few minutes" from FAKE_GWS_SOON_AT.

export function createClock({ testMode = false, env = process.env } = {}) {
  let offset = 0;
  const now = () => Date.now() + offset;
  function tellFakeGws() {
    env.JARVIS_TEST_NOW_OFFSET_MS = String(offset);
    env.FAKE_GWS_SOON_AT = String(now());
  }
  if (testMode) tellFakeGws();
  return {
    now,
    testMode,
    get offsetMs() { return offset; },
    /**
     * Test mode only: { at: ms } jumps to that moment, { addMs } moves on, { real: true } goes back.
     * Returns false (and changes nothing) outside test mode.
     */
    set({ at, addMs, real } = {}) {
      if (!testMode) return false;
      if (real) offset = 0;
      else if (Number.isFinite(at)) offset = at - Date.now();
      else if (Number.isFinite(addMs)) offset += addMs;
      else return false;
      tellFakeGws();
      return true;
    },
  };
}
