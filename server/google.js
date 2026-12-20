// Google Calendar and Gmail through the `gws` command-line tool that is already signed in on
// this computer. Jarvis never holds a Google key: gws keeps its own login.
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
function runner({ allowed, list, gwsPath, logs, run, timeoutMs, maxBytes }) {
  return function call(method, params = {}, body = undefined, upload = undefined) {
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
    const bin = resolveGwsPath(gwsPath());
    // A stand-in gws written in JavaScript (test mode) runs with this same Node, so it works
    // even when "node" isn't on the PATH.
    const [file, pre] = bin.endsWith('.js') ? [process.execPath, [bin]] : [bin, []];
    const args = [...pre, ...method.split(' '), '--params', JSON.stringify(params), ...(body !== undefined ? ['--json', JSON.stringify(body)] : []),
      ...(upload !== undefined ? ['--upload', upload.path, '--upload-content-type', upload.contentType] : [])];
    const started = Date.now();
    return new Promise((resolve, reject) => {
      run(file, args, { timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true }, (err, stdout = '', stderr = '') => {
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
 * @param logs      Jarvis's logs (only kinds, methods, exit codes and times are written)
 * @param run       execFile, or a stand-in in tests
 */
export function createGoogle({ gwsPath = () => '', logs = null, run = execFile, timeoutMs = GOOGLE_TIMEOUT_MS, maxBytes = GOOGLE_MAX_BYTES } = {}) {
  const call = runner({ allowed: READ_METHODS, list: 'read', gwsPath, logs, run, timeoutMs, maxBytes });
  // Reads never carry a body.
  return { call: (method, params = {}) => call(method, params) };
}

/**
 * The writer: only the methods in WRITE_METHODS. Created in server/app.js and handed only to the
 * approval executor (server/approvals.js); the tools never receive it (tested).
 */
export function createGoogleWriter({ gwsPath = () => '', logs = null, run = execFile, timeoutMs = GOOGLE_TIMEOUT_MS, maxBytes = GOOGLE_MAX_BYTES } = {}) {
  const call = runner({ allowed: WRITE_METHODS, list: 'write', gwsPath, logs, run, timeoutMs, maxBytes });
  return { write: (method, params, body, upload) => call(method, params, body, upload) };
}
