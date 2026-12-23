// Privacy (Feature 8): "Delete everything" wipes this business's data on this computer: memory,
// past conversations, reminders, the Activity record, the About page, leads, quotes, website
// reports and logs. It keeps only what Jarvis needs to keep working and protecting the owner:
// the keys (.env files), the Google sign-ins (google/), connected sources such as Linear (sources/), the settings (quiet hours, brief time, spending limit) and this month's
// spending total, so the limit still holds. It never touches anything in Google or on the website,
// and never anything outside the data folder it is given.

import { assistantName } from '../../public/js/identity.js';
import fs from 'node:fs';
import path from 'node:path';

/** Kept, by their place inside the data folder. */
export function isKept(rel) {
  const p = rel.split(path.sep).join('/');
  return /\.env$/i.test(p) || p === '.gitignore' || p === 'google' || p.startsWith('google/') || p === 'test-mode/google' || p.startsWith('test-mode/google/')
    // Connections and their keys stay; pins and launch links (…-roadmap.json) are deleted.
    || /^(test-mode\/)?sources\/[a-z0-9/-]+\/[a-z0-9]+\.(json|key)$/.test(p)
    || p === 'settings.json' || p === 'spend' || p.startsWith('spend/')
    || /^test-mode\/(settings\.json|spend(\/|$)|\.gitignore$)/.test(p);
}

/**
 * Delete every file under `root` that isn't kept, then the folders left empty. Resolves
 * { deleted: count, failed: count }. Never follows a link out of the folder.
 */
export function deleteData(root) {
  let deleted = 0; let failed = 0;
  const base = path.resolve(root);
  function walk(dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = path.relative(base, full);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (isKept(rel)) continue;
      if (e.isDirectory() && !e.isSymbolicLink()) {
        walk(full);
        try { if (!fs.readdirSync(full).length) fs.rmdirSync(full); } catch { /* still has kept files */ }
      } else {
        try { fs.rmSync(full, { force: true }); deleted++; } catch { failed++; }
      }
    }
  }
  if (fs.existsSync(base)) walk(base);
  return { deleted, failed };
}

export const PRIVACY_FACTS = Object.freeze({
  get stays() { return `Everything ${assistantName()} keeps is in one folder on this computer (business-data): what it remembers, past conversations, reminders, the Activity record, your About page, leads, quotes and website reports.`; },
});
