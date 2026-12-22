// The secondary pages (Reminders, Activity, Memory, Workspace, Settings) sit in the middle of the
// window, in Home's place: the top bar, the sidebar, alerts and Jarvis's panel stay in view. Only
// one is open at a time. Pure enough to be tested in Node (test/pages.test.js).

/**
 * @param pages  { name: { open(), close(), visible } }: each page's `open` is wrapped, so opening
 *               one (from anywhere) closes whichever other one is up
 * @param doc    the page's document (for activeElement)
 */
export function onePageAtATime(pages, { doc }) {
  const all = Object.values(pages);
  const closeOthers = (keep) => { for (const p of all) if (p !== keep && p.visible) p.close(); };
  for (const page of all) {
    const open = page.open;
    page.open = (...args) => {
      const pressed = doc.activeElement;
      closeOthers(page);
      // Closing hands focus back to where that page was opened from; this one must remember what
      // was just pressed instead, so Close returns there.
      pressed?.focus?.();
      return open.apply(page, args);
    };
  }
  return {
    closeAll: () => closeOthers(null),
    openName: () => Object.keys(pages).find((name) => pages[name].visible) || null,
  };
}
