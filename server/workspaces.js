// Workspaces and projects: which ones exist, which is open, and where each keeps its data.
//
//   <data>/workspaces.json                          the list and the last one picked
//   <data>/workspaces/<workspace>/                  memory/, conversations/, business/, instructions.json
//   <data>/workspaces/<workspace>/projects/<id>/    the same, for one project
//
// A "scope" is one of these places, named "personal", "bodyiq" or "freelance/takeoffs". Keeping
// each scope in its own folder is what keeps them apart: a store built on one folder can't see
// another. Only ids on the list are ever turned into a path.

import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from './logs.js';
import { writeJsonFile } from './reminders.js';
import { WORKSPACE_SEED } from './workspace-seed.js';

export const DEFAULT_SCOPE = 'personal';
export const BACKUP_DIR = 'pre-workspaces-backup';
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The saved list, with any entry newly added to the seed. Damaged entries are dropped. */
function merge(saved, seed) {
  const clean = (list) => (Array.isArray(list) ? list.filter((x) => x && ID.test(String(x.id)) && String(x.name || '').trim()) : []);
  const out = clean(saved).map((w) => ({ id: w.id, name: String(w.name), kind: w.kind === 'personal' ? 'personal' : 'business', projects: clean(w.projects).map((p) => ({ id: p.id, name: String(p.name) })) }));
  for (const s of seed) {
    const have = out.find((w) => w.id === s.id);
    if (!have) { out.push(structuredClone(s)); continue; }
    for (const p of s.projects) if (!have.projects.some((x) => x.id === p.id)) have.projects.push({ ...p });
  }
  return out;
}

/**
 * @param root  the data folder; null keeps everything in working memory (tests).
 */
export function createWorkspaceStore({ root = null, logs = null, seed = WORKSPACE_SEED, now = () => Date.now() } = {}) {
  const file = root ? path.join(root, 'workspaces.json') : null;
  let saved = null;
  if (file) {
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
      if (err.code !== 'ENOENT') {
        // Never written over: put aside so it can be recovered.
        logs?.error('workspaces', `workspaces.json could not be read (${err.code || 'not JSON'}); moved aside`);
        fs.renameSync(file, path.join(root, `workspaces.unreadable-${now()}.json`));
      }
    }
  }
  const workspaces = merge(saved?.workspaces, seed);
  let active = DEFAULT_SCOPE;

  /** The scope with this id, or null if there is no such workspace or project. */
  function resolve(id) {
    const [wsId, projectId, extra] = String(id ?? '').split('/');
    if (extra !== undefined) return null;
    const ws = workspaces.find((w) => w.id === wsId);
    if (!ws) return null;
    const project = projectId === undefined ? null : ws.projects.find((p) => p.id === projectId);
    if (projectId !== undefined && !project) return null;
    return {
      id: project ? `${ws.id}/${project.id}` : ws.id,
      workspaceId: ws.id,
      projectId: project?.id ?? null,
      name: project?.name ?? ws.name,
      label: project ? `${ws.name} / ${project.name}` : ws.name,
      kind: ws.kind,
      parentId: project ? ws.id : null,
      dir: root ? path.join(root, 'workspaces', ws.id, ...(project ? ['projects', project.id] : [])) : null,
    };
  }

  if (resolve(saved?.active)) active = saved.active;
  const save = () => writeJsonFile(root, file, { version: 1, active, workspaces }, logs, 'workspaces');
  if (root) { ensurePrivateDir(root); save(); }

  return {
    list: () => structuredClone(workspaces),
    resolve,
    label: (id) => resolve(id)?.label ?? '',
    active: () => active,
    setActive(id) {
      const s = resolve(id);
      if (!s) return false;
      const before = active;
      active = s.id;
      if (save()) return true;
      active = before;
      return false;
    },
    save,
  };
}

// ---------------------------------------------------------------- moving data from before workspaces

/** Every file under `dir`, as paths relative to it. */
function filesIn(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? filesIn(full, base) : [path.relative(base, full)];
  });
}

function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** Copy one file, never over a different one. Written under a temporary name first. */
function copyFile(from, to) {
  const data = fs.readFileSync(from);
  if (fs.existsSync(to)) {
    if (data.equals(fs.readFileSync(to))) return;
    throw new Error(`${to} already exists and is different from ${from}, so nothing was moved`);
  }
  privateDir(path.dirname(to));
  const tmp = `${to}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, to);
  if (!data.equals(fs.readFileSync(to))) throw new Error(`${to} did not copy correctly, so nothing was moved`);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`${file} could not be read, so nothing was moved`);
  }
}

/**
 * Data saved before workspaces existed goes into Personal. Runs before the workspace list is
 * first written, so a run that stops part way is simply run again. Copy, check, and only then
 * move the originals into pre-workspaces-backup/: nothing is deleted.
 */
export function migrateToWorkspaces(root, logs = null) {
  if (!root || fs.existsSync(path.join(root, 'workspaces.json'))) return { migrated: false };
  const sources = ['memory', 'conversations', 'business'].filter((n) => fs.existsSync(path.join(root, n)));
  const remindersFile = path.join(root, 'reminders', 'reminders.json');
  if (!sources.length && !fs.existsSync(remindersFile)) return { migrated: false };
  ensurePrivateDir(root);
  const dest = path.join(root, 'workspaces', DEFAULT_SCOPE);

  // owner.json held the owner (global) beside the website address (per workspace).
  const ownerFile = path.join(root, 'business', 'owner.json');
  const owner = readJson(ownerFile);
  let files = 0;
  for (const name of sources) {
    for (const rel of filesIn(path.join(root, name))) {
      const from = path.join(root, name, rel);
      if (from === ownerFile) continue;
      copyFile(from, path.join(dest, name, rel));
      files++;
    }
  }
  if (owner) {
    const profile = path.join(root, 'profile.json');
    if (!fs.existsSync(profile) && !writeJsonFile(root, profile, { name: owner.name || '', business: owner.business || '' }, logs, 'workspaces')) {
      throw new Error('the profile could not be saved, so nothing was moved');
    }
    const siteFile = path.join(dest, 'business', 'owner.json');
    if (owner.site && !fs.existsSync(siteFile) && !writeJsonFile(root, siteFile, { site: owner.site }, logs, 'workspaces')) {
      throw new Error('the website address could not be saved, so nothing was moved');
    }
  }

  const backup = path.join(root, BACKUP_DIR);
  if (fs.existsSync(remindersFile)) {
    const data = readJson(remindersFile);
    if (Array.isArray(data?.reminders)) {
      copyFile(remindersFile, path.join(backup, fs.existsSync(path.join(backup, 'reminders.json')) ? `reminders-${Date.now()}.json` : 'reminders.json'));
      data.reminders = data.reminders.map((r) => (r && !r.scope ? { ...r, scope: DEFAULT_SCOPE } : r));
      if (!writeJsonFile(root, remindersFile, data, logs, 'workspaces')) throw new Error('reminders could not be tagged');
    }
  }
  for (const name of sources) {
    privateDir(backup);
    const to = path.join(backup, name);
    fs.renameSync(path.join(root, name), fs.existsSync(to) ? `${to}-${Date.now()}` : to);
  }
  logs?.event?.({ type: 'workspaces', state: 'migrated', files });
  return { migrated: true, files };
}
