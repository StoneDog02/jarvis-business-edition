// Connected sources (Linear first): which workspace has which account connected, and its key.
//
//   <data>/sources/<workspace>/<type>.json   the source record: no secrets
//   <data>/sources/<workspace>/<type>.key    the key, readable by this Mac account only (0600)
//
// business-data/ is ignored by git. A key is never logged and never sent back to the browser:
// view() is the only thing the page sees, and it is built from the record alone.
// The key file is not encrypted (the same protection as the keys in .env).
//
// `revision` goes up whenever a key is connected, replaced or removed, so anything read or
// prepared under the old one can be thrown away.
//
// Without a root (the tests), everything stays in working memory.

import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from '../logs.js';

const TYPE = /^[a-z][a-z0-9-]{0,30}$/;

export function createSourceStore({ root = null, logs = null } = {}) {
  const memory = new Map();   // without a root: "scope:type" -> { record, key }
  let revisions = 0;

  const dirOf = (scope) => path.join(root, 'sources', ...scope.split('/'));
  const fileOf = (scope, type, ext) => path.join(dirOf(scope), `${type}.${ext}`);
  const id = (scope, type) => `${scope}:${type}`;

  function writePrivate(file, text) {
    ensurePrivateDir(root);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(file), 0o700);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

  /** The record, or null when nothing is connected. */
  function get(scope, type) {
    if (!TYPE.test(type)) return null;
    if (!root) return memory.get(id(scope, type))?.record ?? null;
    try {
      const record = JSON.parse(read(fileOf(scope, type, 'json')));
      return record && record.scope === scope && record.type === type ? record : null;
    } catch { return null; }
  }

  /** The key, for server code only. */
  function keyOf(scope, type) {
    if (!get(scope, type)) return '';
    if (!root) return memory.get(id(scope, type))?.key ?? '';
    return (read(fileOf(scope, type, 'key')) || '').trim();
  }

  /** Save a tested connection. Returns the record, or null if it couldn't be written. */
  function connect(scope, type, key, details) {
    if (!TYPE.test(type)) return null;
    // Never reused, even across restarts: the time, plus a counter for two in the same millisecond.
    const revision = `${Date.now()}.${++revisions}`;
    const record = { ...details, id: id(scope, type), scope, type, revision, credentialRef: `sources/${scope}/${type}.key` };
    if (!root) { memory.set(record.id, { record, key }); return record; }
    try {
      writePrivate(fileOf(scope, type, 'key'), `${key}\n`);
      writePrivate(fileOf(scope, type, 'json'), JSON.stringify(record, null, 1));
      return record;
    } catch (err) {
      logs?.error('sources', `could not save a connection (${err.code || 'error'})`);
      return null;
    }
  }

  /** Note how the last request went. Only the health changes. */
  function setHealth(scope, type, health) {
    const record = get(scope, type);
    if (!record) return;
    const next = { ...record, health };
    if (!root) { memory.get(record.id).record = next; return; }
    try { writePrivate(fileOf(scope, type, 'json'), JSON.stringify(next, null, 1)); } catch (err) {
      logs?.error('sources', `could not save a connection's health (${err.code || 'error'})`);
    }
  }

  /** Forget the key and the record. */
  function disconnect(scope, type) {
    if (!TYPE.test(type)) return false;
    if (!root) { memory.delete(id(scope, type)); return true; }
    try {
      for (const ext of ['key', 'json']) fs.rmSync(fileOf(scope, type, ext), { force: true });
      return true;
    } catch (err) {
      logs?.error('sources', `could not remove a connection (${err.code || 'error'})`);
      return false;
    }
  }

  return { get, keyOf, connect, setHealth, disconnect };
}
