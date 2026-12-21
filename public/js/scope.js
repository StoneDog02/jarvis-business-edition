// Which workspace this window is in. Every request names it (server/app.js), and each window keeps
// its own through a reload, so switching in another window doesn't move this one.

const KEY = 'jarvis.scope';
let current = '';

export const getScope = () => current;
export const storedScope = () => { try { return sessionStorage.getItem(KEY) || ''; } catch { return ''; } };
export function setScope(id) {
  current = id || '';
  try { sessionStorage.setItem(KEY, current); } catch { /* private window: the server's pick is used */ }
}
