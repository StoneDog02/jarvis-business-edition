// The global profile: the few things true of the owner in every workspace (<data>/profile.json).
// Only the owner changes it, on the Profile tab or the setup screen. No tool writes to it and
// nothing is copied into it from any workspace's memory.

import fs from 'node:fs';
import path from 'node:path';
import { writeJsonFile } from './reminders.js';
import { cleanLine, cleanBlock } from './business/store.js';

export const PROFILE_FIELDS = [
  { id: 'timezone', title: 'Timezone' },
  { id: 'communication', title: 'How to communicate with me' },
  { id: 'work', title: 'How I like to work' },
  { id: 'other', title: 'Anything else that is always true' },
];
export const MAX_PROFILE_FIELD = 1500;

const empty = () => ({ name: '', business: '', timezone: '', communication: '', work: '', other: '' });

export function createProfileStore({ root = null, logs = null } = {}) {
  const file = root ? path.join(root, 'profile.json') : null;
  let data = empty();
  try { if (file) data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (err) {
    if (err.code !== 'ENOENT') logs?.error('profile', `profile.json could not be read (${err.code || 'not JSON'})`);
  }

  function write(next) {
    if (!writeJsonFile(root, file, next, logs, 'profile')) return false;
    data = next;
    return true;
  }

  return {
    get: () => ({ ...data }),
    /** The setup screen's two boxes. `business` is a global label only; workspaces name themselves. */
    setOwner({ name, business }) {
      const next = { ...data, name: cleanLine(name), business: cleanLine(business) };
      if (!next.name || !next.business) return { ok: false, kind: 'missing' };
      return write(next) ? { ok: true, owner: { name: next.name, business: next.business } } : { ok: false, kind: 'save' };
    },
    set(changes = {}) {
      const next = { ...data };
      if (typeof changes.name === 'string') next.name = cleanLine(changes.name);
      for (const f of PROFILE_FIELDS) if (typeof changes[f.id] === 'string') next[f.id] = cleanBlock(changes[f.id], MAX_PROFILE_FIELD);
      return write(next) ? { ok: true, profile: { ...data } } : { ok: false, kind: 'save' };
    },
    forPrompt() {
      const filled = PROFILE_FIELDS.filter((f) => data[f.id]);
      if (!filled.length) return '';
      return `About the owner, true in every workspace (written by them):\n${filled.map((f) => `${f.title}: ${data[f.id]}`).join('\n')}`;
    },
    reset() { data = empty(); },
  };
}
