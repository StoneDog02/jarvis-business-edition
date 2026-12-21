// Google Calendar and Gmail through the `gws` command-line tool that is already signed in on
// this computer. Jarvis never holds a Google key: gws keeps its own login.
//
// Each call names the Google account it is for, as a gws config folder (server/google-profiles.js
// picks it). gws is told to use that folder and nothing else: inherited tokens and credential files
// are removed, gcloud's login is blocked, and it runs in an empty folder so no .env is picked up.
// An account with no login in its folder is refused here; it never falls back to another one.
//
// Two separate runners, so reading can never turn into writing:
//   createGoogle        reads only: the methods in READ_METHODS. The tools get this one.
//   createGoogleWriter  writes only: the methods in WRITE_METHODS. Only server/approvals.js (the
//                       approval executor) gets this one, and it runs a write only after the owner's yes.
// Anything off a runner's list is refused here, before a process is started. gws is started with
// an argument list (never a shell), with a time limit and an output size limit. Nothing retries.
//
// Failures come back as a GoogleError with one of these plain kinds:
//   google-login       the Google login has expired or is missing (sign in again)
//   google-permission  signed in, but without Google's permission for this (403, insufficient scope)
//   google-missing     gws isn't installed where Jarvis looks
//   google-timeout  gws took too long
//   google-error    anything else (Google had a problem, odd output, no internet)
// Logs keep only the kind, the method, the exit code and the time taken: never what came back.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { PROJECT_DIR } from './config.js';

// The gws commands the tools may run. All of them only read.
export const READ_METHODS = Object.freeze([
  'calendar events list',
  'calendar events get',
  'gmail users messages list',
  'gmail users messages get',
]);

// The only gws commands that change anything, run only by the approval executor after the owner's yes
// (AC-31, AC-32). Nothing here deletes, trashes, forwards or archives email or changes settings.
// "calendar events delete" removes one event they approved removing, on their main calendar.
export const WRITE_METHODS = Object.freeze([
  'calendar events insert',
  'calendar events patch',
  'calendar events delete',
  'gmail users messages send',
  'gmail users drafts create',
  // Business Edition (Feature 7): save a quote as a new Google Doc. Only creates a new file;
  // never changes, shares or deletes an existing one.
  'drive files create',
]);
// The one write that carries a file: the quote's HTML, from the business's own data folder.
export const UPLOAD_METHODS = Object.freeze(['drive files create']);

export const GOOGLE_TIMEOUT_MS = 15_000;
export const GOOGLE_MAX_BYTES = 4 * 1024 * 1024;

// Anything here could make gws answer as a different account than the folder it was given.
const OTHER_LOGINS = [
  'GOOGLE_WORKSPACE_CLI_TOKEN', 'GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE', 'GOOGLE_WORKSPACE_CLI_CLIENT_ID',
  'GOOGLE_WORKSPACE_CLI_CLIENT_SECRET', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_WORKSPACE_PROJECT_ID',
];
export const LOGIN_FILES = Object.freeze(['credentials.enc', 'credentials.json']);

/** Is there a saved login in this gws config folder? */
export const hasLogin = (dir) => !!dir && LOGIN_FILES.some((f) => fs.existsSync(path.join(dir, f)));

/**
 * The environment gws runs with for one account. `keyring` keeps gws's own key setting from .env
 * (with the wrong one it can't read the login, and deletes it).
 */
export function gwsEnv(dir, { keyring = '', base = process.env } = {}) {
  const env = { ...base };
  for (const k of OTHER_LOGINS) delete env[k];
  env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR = dir;
  // A file that is never there: gws stops with "sign in" instead of using gcloud's login.
  env.GOOGLE_APPLICATION_CREDENTIALS = path.join(dir, 'no-other-login');
  if (keyring) env.GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND = keyring;
  return env;
}

let emptyDir = null;
/** An empty private folder for gws to run in (it reads any .env in its folder or above). */
export function gwsWorkDir() {
  if (!emptyDir || !fs.existsSync(emptyDir)) emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-gws-'));
  return emptyDir;
}

/** How to start gws: the program, and anything that goes before its arguments. */
export function gwsCommand(configured) {
  let bin = resolveGwsPath(configured);
  if (bin.includes(path.sep) && !path.isAbsolute(bin)) bin = path.resolve(PROJECT_DIR, bin);
  // A stand-in gws written in JavaScript (test mode) runs with this same Node, so it works
  // even when "node" isn't on the PATH.
  return bin.endsWith('.js') ? [process.execPath, [bin]] : [bin, []];
}

function isInstalled(configured) {
  const [file, pre] = gwsCommand(configured);
  if (pre.length) return fs.existsSync(pre[0]);
  if (file.includes(path.sep)) return fs.existsSync(file);
  return String(process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, file)));
}

export class GoogleError extends Error {
  constructor(kind, detail = '') {
    super(detail ? `${kind}: ${detail}` : kind);
    this.kind = kind;
  }
}

/**
 * Where gws is: GWS_PATH from settings, else ~/.local/bin/gws (where it is installed; a
 * double-clicked start doesn't have that folder on its PATH), else plain "gws" from the PATH.
 */
export function resolveGwsPath(configured, { home = os.homedir(), exists = fs.existsSync } = {}) {
  if (configured) return configured.startsWith('~/') ? path.join(home, configured.slice(2)) : configured;
  const local = path.join(home, '.local', 'bin', 'gws');
  return exists(local) ? local : 'gws';
}

// Signs that the problem is the login (expired, revoked or missing).
const LOGIN_SIGNS = /\b401\b|invalid_grant|unauthenticated|unauthori[sz]ed|invalid[_ ]credentials|token (has )?(expired|been expired|revoked)|not (signed|logged) in|no credentials|run [`'"]?gws auth login/i;
// Signs that they are signed in, but Google hasn't given permission for this (a missing scope).
const PERMISSION_SIGNS = /insufficient[\w ]{0,30}(permission|scope)|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions/i;

/** A failed gws run, as one plain kind (see the top of this file). */
export function failureKind(err, output = '') {
  if (err?.code === 'ENOENT' || err?.code === 'EACCES') return 'google-missing';
  if (err?.killed || err?.signal === 'SIGTERM') return 'google-timeout';
  if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'google-error';
  if (PERMISSION_SIGNS.test(output)) return 'google-permission';
  if (err?.code === 2) return 'google-login';          // gws's own exit code for "auth error"
  if (LOGIN_SIGNS.test(output)) return 'google-login';
  return 'google-error';
}

/**
 * gws's answer as JSON. An error object inside an answer counts as a failure too.
 * `allowEmpty`: a delete answers with nothing at all when it worked.
 */
export function parseAnswer(stdout, { allowEmpty = false } = {}) {
  const raw = String(stdout ?? '').trim();
  if (!raw && allowEmpty) return {};
  let data;
  try { data = JSON.parse(raw || 'null'); } catch { throw new GoogleError('google-error', 'output was not JSON'); }
  if (!data || typeof data !== 'object') throw new GoogleError('google-error', 'empty output');
  if (data.error) {
    const e = data.error;
    const code = Number(e.code);
    const text = `${e.status || ''} ${e.message || ''} ${JSON.stringify(e.errors || '')}`;
    if (code === 403 && PERMISSION_SIGNS.test(text)) throw Object.assign(new GoogleError('google-permission', `api ${code}`), { status: code });
    if (code === 401 || (code === 403 && LOGIN_SIGNS.test(text))) throw Object.assign(new GoogleError('google-login', `api ${code}`), { status: code });
    throw Object.assign(new GoogleError('google-error', `api ${Number.isFinite(code) ? code : 'error'}`), { status: Number.isFinite(code) ? code : null });
  }
  return data;
}

/**
 * One gws run: a method from `allowed`, its URL parameters and (for writes) a request body.
 * Resolves with gws's JSON answer, or rejects with a GoogleError. Logs only the kind, the method,
 * the exit code and the time taken.
 */
function runner({ allowed, list, gwsPath, keyring, logs, run, timeoutMs, maxBytes }) {
  return function call(method, params = {}, body = undefined, upload = undefined, profile = null) {
    if (!allowed.includes(method)) {
      logs?.error('google', `refused a method that is not on the ${list} list (${String(method).slice(0, 60)})`);
      return Promise.reject(new GoogleError('google-error', 'method not allowed'));
    }
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return Promise.reject(new GoogleError('google-error', 'params must be an object'));
    }
    if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body))) {
      return Promise.reject(new GoogleError('google-error', 'body must be an object'));
    }
    // A file upload: only for the methods that take one, only a .html file, given by full path.
    if (upload !== undefined && (!UPLOAD_METHODS.includes(method) || !upload || typeof upload.path !== 'string'
      || !path.isAbsolute(upload.path) || !/\.html$/i.test(upload.path) || upload.contentType !== 'text/html')) {
      return Promise.reject(new GoogleError('google-error', 'upload not allowed'));
    }
    const dir = profile?.dir;
    if (!hasLogin(dir)) {
      const kind = isInstalled(gwsPath()) ? 'google-login' : 'google-missing';
      logs?.error('google', `${kind} from "${method}" (no login saved for this account)`);
      return Promise.reject(new GoogleError(kind));
    }
    const [file, pre] = gwsCommand(gwsPath());
    // gws only uploads from the folder it runs in, so an upload is copied into one of its own.
    let cwd;
    let copy = null;
    try {
      cwd = gwsWorkDir();
      if (upload !== undefined) {
        cwd = fs.mkdtempSync(path.join(cwd, 'upload-'));
        copy = path.join(cwd, path.basename(upload.path));
        fs.copyFileSync(upload.path, copy);
        fs.chmodSync(copy, 0o600);
      }
    } catch (e) {
      logs?.error('google', `google-error from "${method}" (could not prepare, ${e.code || 'error'})`);
      return Promise.reject(new GoogleError('google-error', 'could not prepare'));
    }
    const tidy = () => { if (copy) fs.rmSync(cwd, { recursive: true, force: true }); };
    const args = [...pre, ...method.split(' '), '--params', JSON.stringify(params), ...(body !== undefined ? ['--json', JSON.stringify(body)] : []),
      ...(copy ? ['--upload', copy, '--upload-content-type', upload.contentType] : [])];
    const started = Date.now();
    return new Promise((resolve, reject) => {
      run(file, args, { timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true, cwd, env: gwsEnv(dir, { keyring: keyring() }) }, (err, stdout = '', stderr = '') => {
        tidy();
        const ms = Date.now() - started;
        if (err) {
          const kind = failureKind(err, `${stdout}\n${stderr}`);
          logs?.error('google', `${kind} from "${method}" (exit ${err.code ?? err.signal ?? '?'}, ${ms} ms)`);
          // Google's own answer, if it sent one (for example 404 or 409): a clear "no", not a lost connection.
          let status = null;
          try { status = Number(JSON.parse(String(stdout).trim()).error.code) || null; } catch { /* no answer */ }
          reject(Object.assign(new GoogleError(kind), { status }));
          return;
        }
        try {
          resolve(parseAnswer(stdout, { allowEmpty: method.endsWith(' delete') }));
        } catch (e) {
          logs?.error('google', `${e.kind} from "${method}" (${e.message.replace(/^[^:]*: /, '')}, ${ms} ms)`);
          reject(e);
        }
      });
    });
  };
}

/**
 * The reader the tools use: only the methods in READ_METHODS.
 * @param gwsPath   () => the configured GWS_PATH ('' for the default places); read on each call,
 *                  so a change in .env applies after "Check again" without a restart
 * @param keyring   () => GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND from settings, or ''
 * @param logs      Jarvis's logs (only kinds, methods, exit codes and times are written)
 * @param run       execFile, or a stand-in in tests
 */
export function createGoogle({ gwsPath = () => '', keyring = () => '', logs = null, run = execFile, timeoutMs = GOOGLE_TIMEOUT_MS, maxBytes = GOOGLE_MAX_BYTES } = {}) {
  const call = runner({ allowed: READ_METHODS, list: 'read', gwsPath, keyring, logs, run, timeoutMs, maxBytes });
  // Reads never carry a body.
  return { call: (method, params = {}, profile = null) => call(method, params, undefined, undefined, profile) };
}

/**
 * The writer: only the methods in WRITE_METHODS. Created in server/app.js and handed only to the
 * approval executor (server/approvals.js); the tools never receive it (tested).
 */
export function createGoogleWriter({ gwsPath = () => '', keyring = () => '', logs = null, run = execFile, timeoutMs = GOOGLE_TIMEOUT_MS, maxBytes = GOOGLE_MAX_BYTES } = {}) {
  const call = runner({ allowed: WRITE_METHODS, list: 'write', gwsPath, keyring, logs, run, timeoutMs, maxBytes });
  return { write: (method, params, body, upload, profile = null) => call(method, params, body, upload, profile) };
}
