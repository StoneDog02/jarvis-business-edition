// The only thing ATLAS keeps about the roadmap: the owner's pinned order and their confirmed
// launch and workstream links, as ids. No ticket titles, descriptions, statuses or roadmap.
//
//   <data>/sources/bodyiq/linear-roadmap.json
//
// Without a root (the tests), it stays in working memory.

import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from '../../logs.js';

/** The launch goals the owner approved (2026-12-22). `words` only ever suggest a link. */
export const SEED = Object.freeze([
  { id: 'partner-program', name: 'Partner Program', targetDate: '2026-12-27' },
  { id: 'd2d', name: 'D2D', targetDate: '2027-01-05' },
]);
export const ALIASES = Object.freeze({ 'partner-program': ['partner program', 'partner'], d2d: ['d2d', 'door to door', 'door-to-door'] });

const fresh = () => ({ pins: [], workstreams: SEED.map((w) => ({ ...w, projectIds: [], issues: [], excludedIssueIds: [] })) });

export function createRoadmapData({ root = null, logs = null, scope = 'bodyiq', now = () => Date.now() } = {}) {
  const file = root ? path.join(root, 'sources', scope, 'linear-roadmap.json') : null;
  let memory = fresh();

  function load() {
    if (!file) return structuredClone(memory);
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
      if (err.code === 'ENOENT') return fresh();
      throw Object.assign(new Error('roadmap data could not be read'), { kind: 'save' });
    }
    try {
      const data = JSON.parse(text);
      if (Array.isArray(data.pins) && Array.isArray(data.workstreams)) return data;
    } catch { /* damaged */ }
    // Never written over: put aside so it can be recovered.
    logs?.error('linear', 'linear-roadmap.json could not be read; moved aside');
    fs.renameSync(file, file.replace(/\.json$/, `.unreadable-${now()}.json`));
    return fresh();
  }

  function save(data) {
    if (!file) { memory = structuredClone(data); return; }
    try {
      ensurePrivateDir(root);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      logs?.error('linear', `could not save roadmap data (${err.code || 'error'})`);
      throw Object.assign(new Error('roadmap data could not be saved'), { kind: 'save' });
    }
  }

  /** Read, change, write. `work` returning false leaves the file alone. */
  function change(work) {
    const data = load();
    const out = work(data);
    if (out !== false) save(data);
    return out;
  }

  return { load, change };
}
