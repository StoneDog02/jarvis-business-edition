// Small text helpers shared by the server and the memory store.

/**
 * Shorten text to at most `max` UTF-16 units (the same count the type box's maxlength uses)
 * without splitting an emoji or other two-unit character in half (BUG-4, BUG-34).
 */
export function cutText(value, max) {
  const t = String(value ?? '');
  if (t.length <= max) return t;
  let cut = t.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);   // a lone first half
  return cut;
}
