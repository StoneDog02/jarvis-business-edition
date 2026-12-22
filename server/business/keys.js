// Guided setup (Feature 1): keys pasted on the setup screen are written into .env on this
// computer. Only the lines for the keys pasted change; every other line and comment is kept.
// A copy of the old file is kept as .env.backup first. Key values are never logged, never
// returned to the browser, and never sent anywhere from here.

import fs from 'node:fs';
import path from 'node:path';
import { ENV_TEMPLATE } from '../env-template.js';

/**
 * The keys the setup screen accepts, with a light check of their shape so an obvious paste
 * mistake (a sentence, a web address) is caught before it is saved.
 */
export const PASTE_KEYS = {
  ANTHROPIC_API_KEY: { label: 'Claude key', test: (v) => /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(v) },
  ELEVENLABS_API_KEY: { label: 'ElevenLabs key', test: (v) => /^(sk_)?[A-Za-z0-9]{24,}$/.test(v) },
  ELEVENLABS_VOICE_ID: { label: 'ElevenLabs voice', test: (v) => /^[A-Za-z0-9]{10,40}$/.test(v) },
  FISH_API_KEY: { label: 'Fish Audio key', test: (v) => /^[A-Za-z0-9_-]{16,128}$/.test(v) },
  DEEPGRAM_API_KEY: { label: 'Deepgram key', test: (v) => /^[A-Za-z0-9]{32,64}$/.test(v) },
};

/** Remove what a copy-paste often brings along: spaces, line breaks, quotes, "KEY=". */
export function tidyKey(name, raw) {
  const quotes = /^["'`\u2018\u2019\u201c\u201d]+|["'`\u2018\u2019\u201c\u201d]+$/g;
  let v = String(raw ?? '').trim().replace(quotes, '').trim();
  v = v.replace(new RegExp(`^${name}\\s*=\\s*`), '');
  v = v.replace(quotes, '');
  return v.replace(/\s+/g, '');
}

/**
 * Check the pasted values. Returns { keys: {NAME: value}, problems: [{name, label, kind}] };
 * kind is 'shape' (doesn't look like that kind of key). Empty boxes are left out (unchanged).
 */
export function checkPasted(input) {
  const keys = {}; const problems = [];
  for (const [name, spec] of Object.entries(PASTE_KEYS)) {
    if (!input || !Object.hasOwn(input, name)) continue;
    const v = tidyKey(name, input[name]);
    if (!v) continue;
    if (v.length > 300 || !spec.test(v)) { problems.push({ name, label: spec.label, kind: 'shape' }); continue; }
    keys[name] = v;
  }
  return { keys, problems };
}

/**
 * Write `keys` into the env file at `envPath`. Lines for these keys are replaced in place (the
 * first one; later duplicates are removed so the new value wins); keys not in the file are
 * added at the end. Everything else is kept exactly. Returns { ok, saved: [names] } or
 * { ok: false, kind } with no file changed.
 */
export function saveKeys(envPath, keys, { template = ENV_TEMPLATE } = {}) {
  const names = Object.keys(keys).filter((k) => Object.hasOwn(PASTE_KEYS, k));
  if (!names.length) return { ok: true, saved: [] };
  for (const k of names) {
    // Belt and braces: a value can never add a line or a second setting.
    if (/[\s"'=#]/.test(keys[k])) return { ok: false, kind: 'shape' };
  }
  let before = null;
  try { before = fs.readFileSync(envPath, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') return { ok: false, kind: 'unreadable' }; }
  const lines = (before ?? template).split('\n');
  const done = new Set();
  const out = [];
  for (const line of lines) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/.exec(line);
    if (m && names.includes(m[1])) {
      if (done.has(m[1])) continue;            // a duplicate line would override the new value
      out.push(`${m[1]}=${keys[m[1]]}`);
      done.add(m[1]);
      continue;
    }
    out.push(line);
  }
  const missing = names.filter((k) => !done.has(k));
  if (missing.length) {
    if (out.length && out[out.length - 1] !== '') out.push('');
    for (const k of missing) out.push(`${k}=${keys[k]}`);
    out.push('');
  }
  const text = out.join('\n');
  const tmp = `${envPath}.${process.pid}.tmp`;
  try {
    if (before !== null) fs.writeFileSync(`${envPath}.backup`, before, { mode: 0o600 });
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, envPath);
    fs.chmodSync(envPath, 0o600);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to tidy */ }
    return { ok: false, kind: 'save', code: err.code || 'error' };
  }
  return { ok: true, saved: names };
}

/** Default place of the env file: the project folder. */
export function defaultEnvPath(projectDir) { return path.join(projectDir, '.env'); }
