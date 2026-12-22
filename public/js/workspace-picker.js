// The workspace and project menus in the controls bar. Picking one saves it, then reloads the
// window: the transcript, cards and half-filled pages of the last workspace all go with it.

import { setScope, storedScope } from './scope.js';
import { currentSessionId } from './api.js';

const post = async (path, body) => {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ok: res.ok, ...await res.json() };
};

/** The scope to open: this window's own if it still exists, else the last one picked. */
export function chooseScope(workspaces, stored, active) {
  const ids = workspaces.flatMap((w) => [w.id, ...w.projects.map((p) => `${w.id}/${p.id}`)]);
  return ids.includes(stored) ? stored : active;
}

function fill(select, rows, value) {
  select.textContent = '';
  for (const [id, name] of rows) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = name;
    select.appendChild(o);
  }
  select.value = value;
}

/**
 * Load the list and wire the menus. Resolves { id, kind, label, switchTo(scope) } for the open workspace,
 * or null if the server can't be asked (it then uses the last one picked).
 */
export async function setupWorkspacePicker({ workspaceSel, projectSel, projectPick, onProblem = () => {} }) {
  let out;
  try { out = await post('/api/workspaces/get', {}); } catch { return null; }
  if (!out.ok) return null;
  const id = chooseScope(out.workspaces, storedScope(), out.active);
  setScope(id);
  const [wsId, projectId = ''] = id.split('/');
  const ws = out.workspaces.find((w) => w.id === wsId);
  fill(workspaceSel, out.workspaces.map((w) => [w.id, w.name]), wsId);
  projectPick.hidden = !ws.projects.length;
  fill(projectSel, [['', 'General'], ...ws.projects.map((p) => [p.id, p.name])], projectId);

  async function pick(scope) {
    const done = await post('/api/workspaces/select', { scope, sessionId: currentSessionId() }).catch(() => ({ ok: false }));
    if (!done.ok) { workspaceSel.value = wsId; projectSel.value = projectId; onProblem(); return; }
    setScope(scope);
    location.reload();
  }
  workspaceSel.addEventListener('change', () => pick(workspaceSel.value));
  projectSel.addEventListener('change', () => pick(projectSel.value ? `${wsId}/${projectSel.value}` : wsId));

  const project = ws.projects.find((p) => p.id === projectId);
  return { id, kind: ws.kind, label: project ? `${ws.name} / ${project.name}` : ws.name, switchTo: pick };
}
