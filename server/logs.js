// Local log files in projects/jarvis/data/logs/ (git-ignored, never uploaded).
// - timing.jsonl: end-of-speech to first-sound times, used to check AC-3.
// - errors.log:   technical details of problems. The screen only ever shows plain English.
//
// Size cap: when a log file reaches MAX_LOG_BYTES it is renamed to "<name>.old" (replacing any
// older .old copy) and a fresh file is started. So each log uses at most about twice the cap,
// and the most recent history is always kept.

import { assistantName } from '../public/js/identity.js';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

/**
 * Create a data folder that git always ignores (AC-22): it gets its own .gitignore saying "*",
 * so nothing in it can be committed even if the project's ignore rules change.
 */
export function ensurePrivateDir(root) {
  fs.mkdirSync(root, { recursive: true });
  const ignore = path.join(root, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, `# ${assistantName()} keeps this business's data here, on this computer only. Never in git.\n*\n`);
}

export const MAX_LOG_BYTES = 1024 * 1024; // 1 MB per file: years of normal use, still easy to open.

/** If the file has reached the cap, move it aside to "<file>.old" so a fresh one starts. */
function rotateIfFull(filePath, maxBytes) {
  let size;
  try {
    size = fs.statSync(filePath).size;
  } catch {
    return; // No file yet: nothing to rotate.
  }
  if (size < maxBytes) return;
  try {
    fs.renameSync(filePath, filePath + '.old');
  } catch (err) {
    // If the old copy can't be replaced, keep writing to the current file rather than losing
    // new entries; the file just grows past the cap until the problem is fixed.
    console.warn(`(${assistantName()} couldn't start a fresh log file, so it will keep adding to ${path.basename(filePath)}: ${err.message})`);
  }
}

export function createLogs(
  dir = path.join(DATA_DIR, 'logs'),
  root = path.dirname(dir),
  { maxBytes = MAX_LOG_BYTES } = {},
) {
  function append(file, line) {
    try {
      ensurePrivateDir(root);
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, file);
      rotateIfFull(filePath, maxBytes);
      fs.appendFileSync(filePath, line + '\n');
    } catch (err) {
      // Logging must never break a conversation; say so on the Terminal instead.
      console.warn(`(${assistantName()} couldn't write to its log file: ${err.message})`);
    }
  }
  return {
    dir,
    timing(entry) {
      append('timing.jsonl', JSON.stringify({ at: new Date().toISOString(), ...entry }));
    },
    // events.jsonl: what lowered or stopped Jarvis's voice (AC-57), by name only.
    event(entry) {
      append('events.jsonl', JSON.stringify({ at: new Date().toISOString(), ...entry }));
    },
    // claude.jsonl: per reply, time to Claude's first text and prompt-cache use (no message text).
    claude(entry) {
      append('claude.jsonl', JSON.stringify({ at: new Date().toISOString(), ...entry }));
    },
    error(where, err) {
      const detail = err && err.stack ? err.stack : String(err);
      append('errors.log', `${new Date().toISOString()} [${where}] ${detail}`);
    },
  };
}
