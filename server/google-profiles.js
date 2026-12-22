// Which Google account each workspace and project uses, and signing accounts in and out.
//
//   <gws's own folder, ~/.config/gws>   the "default" account: the login from before this existed,
//                                       used where it is, never copied or moved
//   <data>/google/profiles.json         who uses which account, email addresses, revisions
//   <data>/google/<workspace>/          a workspace's own login (only gws's encrypted files)
//   <data>/google/projects/<ws>--<p>/   a project's own login
//   <data>/google/.signin/<random>/     a sign-in in progress; removed however it ends
//
// Order: the project's choice, then its workspace's, then the default. A chosen account that is
// signed out or disconnected stays chosen: nothing ever falls back to another account.
//
// Every account and every choice carries a revision. `stamp` sums them up (with the login file
// itself, so a sign-in done in Terminal counts too): anything prepared under one stamp, such as an
// approval card, is void once the stamp changes.
//
// Nothing here logs what gws printed, sign-in addresses or folder names: only kinds and codes.

import { assistantName } from '../public/js/identity.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn as spawnProcess } from 'node:child_process';
import { writeJsonFile } from './reminders.js';
import { ensurePrivateDir } from './logs.js';
import { gwsCommand, gwsEnv, gwsWorkDir, hasLogin, LOGIN_FILES } from './google.js';

export const DEFAULT_PROFILE = 'default';
export const DEFAULT_OWNER = 'personal';        // the scope that looks after the default account
export const SIGN_IN_MS = 5 * 60 * 1000;        // to finish signing in, and again to confirm
const LOGIN_ARGS = ['auth', 'login', '-s', 'drive,gmail,sheets,docs,calendar'];
const SIGN_IN_ADDRESS = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/;
const EMAIL = /^[^\s@<>"']{1,100}@[^\s@<>"']{1,100}$/;
const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,90}$/;
const STATUS_MS = 15_000;
const STALE_CACHES = ['token_cache.json', 'sa_token_cache.json'];

/** The account name a scope's own login is kept under. */
export const ownProfileId = (scopeId) => (scopeId === DEFAULT_OWNER ? DEFAULT_PROFILE : scopeId.replace('/', '--'));

/**
 * @param root        the data folder, or null (nothing saved; no new sign-ins)
 * @param defaultDir  () => gws's own config folder, or '' for none
 * @param workspaces  the workspace store (labels, and which scopes exist)
 */
export function createGoogleProfiles({ root = null, defaultDir = () => '', workspaces, gwsPath = () => '', keyring = () => '', logs = null,
  run = execFile, spawn = spawnProcess, signInMs = SIGN_IN_MS } = {}) {
  const home = root ? path.join(root, 'google') : null;
  const file = home ? path.join(home, 'profiles.json') : null;
  const signIns = home ? path.join(home, '.signin') : null;

  let state = { version: 1, revision: 0, profiles: {}, bindings: {}, assigned: {} };
  if (file) {
    try { state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (err) {
      // Never guess: with a damaged list, every scope but Personal could silently change account.
      if (err.code !== 'ENOENT') throw new Error(`business-data/google/profiles.json could not be read, so ${assistantName()} can’t tell which Google account each workspace uses. Move that file aside, start ${assistantName()}, and choose the accounts again.`);
    }
    // A sign-in interrupted by a crash leaves nothing behind.
    fs.rmSync(signIns, { recursive: true, force: true });
  }

  function privateDir(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  function save() {
    if (!file) return true;
    ensurePrivateDir(root);
    privateDir(home);
    return writeJsonFile(root, file, state, logs, 'google');
  }
  const bump = () => ++state.revision;
  const record = (id) => (state.profiles[id] ||= { rev: 0 });

  function dirOf(id) {
    if (id === DEFAULT_PROFILE) return defaultDir() || null;
    if (!home || !PROFILE_ID.test(id)) return null;
    return id.includes('--') ? path.join(home, 'projects', id) : path.join(home, id);
  }
  const usable = (id) => !state.profiles[id]?.off && hasLogin(dirOf(id));

  /** Changes whenever the saved login does, however it was changed. */
  function loginMark(id) {
    const dir = dirOf(id);
    for (const name of dir ? LOGIN_FILES : []) {
      try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex').slice(0, 16); } catch { /* not this one */ }
    }
    return 'none';
  }
  /** The address, only if it was read from the login that is there now. */
  const emailOf = (id) => { const p = state.profiles[id]; return p?.email && p.mark === loginMark(id) ? p.email : ''; };

  const ownerScope = (id) => (id === DEFAULT_PROFILE ? DEFAULT_OWNER : id.replace('--', '/'));
  const labelOf = (id) => workspaces?.label(ownerScope(id)) || id;

  /** The account a workspace or project uses now. */
  function resolve(scopeId) {
    const scope = String(scopeId || DEFAULT_OWNER);
    const ws = scope.split('/')[0];
    const chosen = Object.hasOwn(state.bindings, scope) ? scope : Object.hasOwn(state.bindings, ws) ? ws : null;
    const id = chosen ? state.bindings[chosen] : DEFAULT_PROFILE;
    const connected = usable(id);
    return {
      id, connected, label: labelOf(id), email: emailOf(id), chosenBy: chosen,
      dir: connected ? dirOf(id) : null,
      // A project with its own choice isn't affected when its workspace's choice changes.
      stamp: [id, state.profiles[id]?.rev || 0, state.assigned[scope] || 0, chosen === scope ? 0 : state.assigned[ws] || 0, connected ? loginMark(id) : 'off'].join(':'),
    };
  }

  /** Ask gws who a saved login belongs to (once per login). */
  const asking = new Map();
  const unanswered = new Map();   // login -> when gws last couldn't say (offline): not asked again at once
  function identify(id) {
    if (!usable(id) || emailOf(id)) return Promise.resolve(emailOf(id));
    if (asking.has(id)) return asking.get(id);
    const dir = dirOf(id);
    const mark = loginMark(id);
    if (Date.now() - (unanswered.get(mark) ?? -Infinity) < 60_000) return Promise.resolve('');
    const [bin, pre] = gwsCommand(gwsPath());
    const job = new Promise((done) => {
      run(bin, [...pre, 'auth', 'status'], { timeout: STATUS_MS, maxBuffer: 1024 * 1024, cwd: gwsWorkDir(), env: gwsEnv(dir, { keyring: keyring() }) }, (err, stdout = '') => {
        let email = '';
        try { email = String(JSON.parse(String(stdout).slice(String(stdout).indexOf('{'))).user || ''); } catch { /* unknown */ }
        if (err) logs?.error('google', `could not read which account is signed in (exit ${err.code ?? err.signal ?? '?'})`);
        if (EMAIL.test(email) && loginMark(id) === mark) { Object.assign(record(id), { email, mark }); save(); }
        if (!emailOf(id)) unanswered.set(mark, Date.now());
        done(emailOf(id));
      });
    }).finally(() => asking.delete(id));
    asking.set(id, job);
    return job;
  }

  /**
   * Every account some workspace or project has chosen, signed in or not (for the combined
   * agenda, which names the ones it couldn't read). `scope`: one that uses it.
   */
  function everyAccount() {
    const scopes = (workspaces?.list() || []).flatMap((w) => [w.id, ...w.projects.map((p) => `${w.id}/${p.id}`)]);
    const seen = new Map();
    for (const scope of [DEFAULT_OWNER, ...scopes]) {
      const a = resolve(scope);
      if (!seen.has(a.id)) seen.set(a.id, { ...a, scope });
    }
    // The same address connected twice is one calendar.
    const byEmail = new Map();
    for (const a of seen.values()) {
      const key = (a.connected && a.email) || a.id;
      if (!byEmail.has(key)) byEmail.set(key, a);
    }
    return [...byEmail.values()];
  }

  /** Every connected account that some workspace or project uses (for meeting heads-ups). */
  function inUse() {
    const scopes = (workspaces?.list() || []).flatMap((w) => [w.id, ...w.projects.map((p) => `${w.id}/${p.id}`)]);
    const seen = new Map();
    for (const scope of [DEFAULT_OWNER, ...scopes]) {
      const a = resolve(scope);
      if (a.connected && !seen.has(a.id)) seen.set(a.id, { ...a, scope });
    }
    // The same address connected twice is one calendar.
    const byEmail = new Map();
    for (const a of seen.values()) if (!byEmail.has(a.email || a.id)) byEmail.set(a.email || a.id, a);
    return [...byEmail.values()];
  }

  // ---------------------------------------------------------------- signing in

  let pending = null;   // one sign-in at a time

  /** Stop only the sign-in Jarvis started: the launcher and the program under it share a group. */
  function stop(p) {
    const child = p.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform === 'win32') child.kill();
      else process.kill(-child.pid, 'SIGKILL');
    } catch { /* already gone */ }
  }
  function discard(p) {
    clearTimeout(p.timer);
    stop(p);
    p.url = '';
    try { fs.rmSync(p.dir, { recursive: true, force: true }); } catch (err) { logs?.error('google', `could not remove a sign-in folder (${err.code || 'error'})`); }
  }
  function end(p, result, kind) {
    discard(p);
    p.state = result;
    p.kind = kind;
    logs?.event?.({ type: 'google-sign-in', state: result });
  }
  function expireIn(p, ms) {
    clearTimeout(p.timer);
    p.timer = setTimeout(() => end(p, 'failed', 'timeout'), ms);
    p.timer.unref?.();
  }

  /** Start signing in an account for this scope. Nothing changes until confirm(). */
  function begin(scopeId) {
    if (!home) return { ok: false, kind: 'unavailable' };
    if (pending && (pending.state === 'waiting' || pending.state === 'confirm')) return { ok: false, kind: 'busy' };
    const client = defaultDir() ? path.join(defaultDir(), 'client_secret.json') : '';
    if (!client || !fs.existsSync(client)) return { ok: false, kind: 'no-client' };
    const id = crypto.randomBytes(12).toString('hex');
    const p = { id, scope: scopeId, profile: ownProfileId(scopeId), dir: path.join(signIns, id), state: 'waiting', url: '', email: '', child: null, timer: null };
    let out = '';
    let err = '';
    try {
      ensurePrivateDir(root);
      privateDir(home);
      privateDir(signIns);
      privateDir(p.dir);
      fs.copyFileSync(client, path.join(p.dir, 'client_secret.json'));
      fs.chmodSync(path.join(p.dir, 'client_secret.json'), 0o600);
      const [bin, pre] = gwsCommand(gwsPath());
      p.child = spawn(bin, [...pre, ...LOGIN_ARGS], {
        cwd: gwsWorkDir(), env: gwsEnv(p.dir, { keyring: keyring() }), stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32', windowsHide: true,
      });
    } catch (e) {
      discard(p);
      logs?.error('google', `sign-in could not start (${e.code || 'error'})`);
      return { ok: false, kind: 'failed' };
    }
    pending = p;
    expireIn(p, signInMs);
    p.child.stdout.on('data', (c) => { out = (out + c).slice(-65536); });
    p.child.stderr.on('data', (c) => {
      err = (err + c).slice(-65536);
      // Only a complete line, so half an address is never offered.
      const found = SIGN_IN_ADDRESS.exec(err.slice(0, err.lastIndexOf('\n') + 1));
      if (found && p.state === 'waiting') p.url = found[0];
    });
    p.child.on('error', (e) => { if (p.state === 'waiting') end(p, 'failed', e.code === 'ENOENT' ? 'missing' : 'failed'); });
    p.child.on('close', (code) => {
      if (p.state !== 'waiting') return;
      let email = '';
      try { email = String(JSON.parse(out.slice(out.indexOf('{'))).account || ''); } catch { /* no answer */ }
      // The copy of the app's own settings is only needed while signing in.
      fs.rmSync(path.join(p.dir, 'client_secret.json'), { force: true });
      if (code !== 0 || !EMAIL.test(email) || !hasLogin(p.dir)) { end(p, 'failed', 'failed'); return; }
      p.email = email;
      p.url = '';
      p.state = 'confirm';
      expireIn(p, signInMs);
    });
    return { ok: true };
  }

  /** The owner said yes to the address shown: the new login takes the old one's place. */
  function confirm(pendingId) {
    const p = pending;
    if (!p || p.id !== pendingId || p.state !== 'confirm') return { ok: false, kind: 'gone' };
    const target = dirOf(p.profile);
    if (!target) return { ok: false, kind: 'unavailable' };
    try {
      privateDir(target);
      const tmp = path.join(target, `credentials.enc.${process.pid}.tmp`);
      fs.copyFileSync(path.join(p.dir, 'credentials.enc'), tmp);
      fs.chmodSync(tmp, 0o600);
      // gws keeps old access tokens through a new sign-in; they must go first.
      for (const name of STALE_CACHES) fs.rmSync(path.join(target, name), { force: true });
      fs.renameSync(tmp, path.join(target, 'credentials.enc'));
    } catch (e) {
      logs?.error('google', `could not save a sign-in (${e.code || 'error'})`);
      end(p, 'failed', 'save');
      return { ok: false, kind: 'save' };
    }
    const rev = bump();
    state.profiles[p.profile] = { rev, email: p.email, mark: loginMark(p.profile) };
    if (p.profile !== DEFAULT_PROFILE) { state.bindings[p.scope] = p.profile; state.assigned[p.scope] = rev; }
    end(p, 'done');
    pending = null;
    return save() ? { ok: true } : { ok: false, kind: 'save' };
  }

  function cancel() {
    if (pending) { discard(pending); pending = null; }
    return { ok: true };
  }

  // ---------------------------------------------------------------- disconnecting and choosing

  /** Forget a scope's own login. The default one is only unlinked: its files are not Jarvis's to delete. */
  function disconnect(scopeId) {
    const id = ownProfileId(scopeId);
    if (resolve(scopeId).id !== id) return { ok: false, kind: 'not-yours' };
    if (pending?.profile === id) cancel();
    if (id !== DEFAULT_PROFILE) {
      try { fs.rmSync(dirOf(id), { recursive: true, force: true }); } catch (e) {
        logs?.error('google', `could not remove a login (${e.code || 'error'})`);
        return { ok: false, kind: 'save' };
      }
    }
    state.profiles[id] = { rev: bump(), off: true };
    return save() ? { ok: true } : { ok: false, kind: 'save' };
  }

  /** Use the default login again after disconnecting it, without signing in. */
  function relink() {
    if (!state.profiles[DEFAULT_PROFILE]?.off || !hasLogin(dirOf(DEFAULT_PROFILE))) return { ok: false, kind: 'gone' };
    state.profiles[DEFAULT_PROFILE] = { rev: bump() };
    return save() ? { ok: true } : { ok: false, kind: 'save' };
  }

  /** Choose an existing account for a scope; '' goes back to inheriting. */
  function assign(scopeId, profileId) {
    if (scopeId === DEFAULT_OWNER) return { ok: false, kind: 'bad' };
    if (profileId && profileId !== DEFAULT_PROFILE && !Object.hasOwn(state.profiles, profileId)) return { ok: false, kind: 'gone' };
    if (profileId) state.bindings[scopeId] = profileId;
    else delete state.bindings[scopeId];
    state.assigned[scopeId] = bump();
    return save() ? { ok: true } : { ok: false, kind: 'save' };
  }

  // ---------------------------------------------------------------- what the window shows

  async function view(scopeId) {
    const own = ownProfileId(scopeId);
    const known = [...new Set([DEFAULT_PROFILE, ...Object.keys(state.profiles)])];
    await Promise.all(known.map((id) => identify(id)));
    const a = resolve(scopeId);
    const parent = scopeId.includes('/') ? resolve(scopeId.split('/')[0]) : resolve(DEFAULT_OWNER);
    return {
      connected: a.connected, account: a.email, profile: a.id, profileLabel: a.label,
      own: a.id === own,
      choice: Object.hasOwn(state.bindings, scopeId) ? state.bindings[scopeId] : '',
      canChoose: scopeId !== DEFAULT_OWNER,
      inherited: { label: parent.label, account: parent.email, from: scopeId.includes('/') ? workspaces?.label(scopeId.split('/')[0]) : 'the default' },
      canRelink: scopeId === DEFAULT_OWNER && !!state.profiles[DEFAULT_PROFILE]?.off && hasLogin(dirOf(DEFAULT_PROFILE)),
      choices: known.filter((id) => usable(id) || id === state.bindings[scopeId]).map((id) => ({ id, label: labelOf(id), account: emailOf(id), connected: usable(id) })),
      pending: pending && pending.scope === scopeId ? {
        id: pending.id, state: pending.state, kind: pending.kind || '', url: pending.url, account: pending.email,
        replaces: pending.state === 'confirm' && usable(pending.profile) ? emailOf(pending.profile) : '',
        alsoUsedBy: pending.state === 'confirm' ? known.filter((id) => id !== pending.profile && emailOf(id) === pending.email).map(labelOf) : [],
      } : null,
      busyElsewhere: !!pending && pending.scope !== scopeId && (pending.state === 'waiting' || pending.state === 'confirm') ? workspaces?.label(pending.scope) || pending.scope : '',
    };
  }

  return { resolve, identify, everyAccount, inUse, view, begin, confirm, cancel, disconnect, relink, assign };
}
