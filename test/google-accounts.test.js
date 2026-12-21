// Google accounts per workspace and project: which one is used, that nothing crosses between
// them, that approvals die with the account they were made for, and that sign-ins leave nothing
// behind. Everything runs against the stand-in gws and throwaway folders.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startJarvis, tempDir, fakeGwsDir } from './helpers.js';
import { createGoogle, createGoogleWriter, GoogleError } from '../server/google.js';
import { PROJECT_DIR } from '../server/config.js';
import { createGoogleProfiles } from '../server/google-profiles.js';

const FAKE_GWS = path.join(PROJECT_DIR, 'server', 'fake-gws.js');
const WORK = 'work@bodyiq.example';
const actions = (turn) => turn.events.filter((e) => e.type === 'action').map((e) => e.action);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A window open in one workspace. */
const win = (j, scope) => {
  const sessionId = `window-${scope}`;
  return {
    say: (text) => j.say(text, { sessionId, scope }),
    post: async (url, body = {}) => (await j.post(url, { ...body, scope, sessionId })).body,
    google: async (act = 'status', body = {}) => (await j.post(`/api/google/${act}`, { ...body, scope, sessionId })).body,
    approve: async (card) => (await j.post('/api/action', { sessionId, actionId: card.id, decision: 'approve' })),
    card: async () => actions(await j.say('book a call with Sara on Friday at 3', { sessionId, scope })).at(-1),
  };
};

async function until(fn, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    const out = await fn();
    if (out) return out;
  }
  throw new Error('timed out');
}

/** Sign in an account for a workspace, up to the "use this account?" question. */
async function signIn(w, email) {
  process.env.FAKE_GWS_LOGIN_EMAIL = email;
  const started = await w.google('connect');
  assert.equal(started.ok, true, started.kind);
  return until(async () => { const s = await w.google(); return s.pending?.state === 'confirm' && s.pending; });
}
async function connect(w, email) {
  const pending = await signIn(w, email);
  const out = await w.google('confirm', { pending: pending.id });
  assert.equal(out.ok, true, out.kind);
  return out;
}

/** Every file under a folder, with its contents and permissions. */
function snapshot(dir, base = dir) {
  if (!fs.existsSync(dir)) return {};
  return Object.assign({}, ...fs.readdirSync(dir, { withFileTypes: true }).map((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return snapshot(full, base);
    return { [path.relative(base, full)]: fs.readFileSync(full, 'utf8') };
  }));
}
const signInDirs = (dir) => { try { return fs.readdirSync(path.join(dir, 'google', '.signin')); } catch { return []; } };

test.afterEach(() => { delete process.env.FAKE_GWS_LOGIN_EMAIL; delete process.env.FAKE_GWS_LOGIN_MODE; });

test('the project’s account, else the workspace’s, else the default', async (t) => {
  const j = await startJarvis(t);
  for (const scope of ['personal', 'bodyiq', 'freelance', 'freelance/takeoffs']) {
    assert.equal((await win(j, scope).google()).account, 'sam@example.com', scope);
  }
  await connect(win(j, 'freelance'), 'free@example.org');
  assert.equal((await win(j, 'freelance/takeoffs').google()).account, 'free@example.org');
  assert.equal((await win(j, 'freelance/kava-training').google()).account, 'free@example.org');
  assert.equal((await win(j, 'bodyiq').google()).account, 'sam@example.com');
  await connect(win(j, 'freelance/takeoffs'), 'takeoffs@example.org');
  assert.equal((await win(j, 'freelance/takeoffs').google()).account, 'takeoffs@example.org');
  assert.equal((await win(j, 'freelance').google()).account, 'free@example.org');
  assert.ok(fs.existsSync(path.join(j.dir, 'google', 'projects', 'freelance--takeoffs', 'credentials.enc')));
  // A project may also point at an account that is already connected, with no new sign-in.
  await win(j, 'freelance/kava-training').google('assign', { profile: 'default' });
  assert.equal((await win(j, 'freelance/kava-training').google()).account, 'sam@example.com');
  await win(j, 'freelance/kava-training').google('assign', { profile: '' });
  assert.equal((await win(j, 'freelance/kava-training').google()).account, 'free@example.org');
});

test('connecting BODYiQ leaves Personal alone, and each sees only its own mail and calendar', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  const before = snapshot(j.gwsDir);
  await connect(win(j, 'bodyiq'), WORK);
  assert.deepEqual(snapshot(j.gwsDir), before);

  const mine = (await win(j, 'personal').say("what's on my personal calendar today?")).reply;
  const theirs = (await win(j, 'bodyiq').say("what's on my bodyiq calendar today?")).reply;
  assert.match(theirs, /Team standup \[work@bodyiq\.example\]/);
  assert.match(mine, /Team standup/);
  assert.doesNotMatch(mine, /bodyiq\.example/);
  assert.match((await win(j, 'bodyiq').say('anything important in my email?')).reply, /Ali Khan/);

  await j.close();
  const again = await startJarvis(t, { dir, gwsDir: j.gwsDir });
  assert.equal((await win(again, 'bodyiq').google()).account, WORK);
});

test('an approved event goes to the account of the workspace it was made in', async (t) => {
  const j = await startJarvis(t);
  await connect(win(j, 'bodyiq'), WORK);
  const card = await win(j, 'bodyiq').card();
  assert.equal(card.account, WORK);
  assert.equal((await win(j, 'bodyiq').approve(card)).status, 200);
  const personal = await win(j, 'personal').card();
  assert.equal(personal.account, 'sam@example.com');
  await win(j, 'personal').approve(personal);
  assert.deepEqual(j.googleWrites().map((w) => w.account), [WORK, 'sam@example.com']);
});

const CHANGES = {
  async connect(j) { await connect(win(j, 'bodyiq'), WORK); },
  async reconnect(j) { await connect(win(j, 'personal'), 'sam@example.com'); },
  async disconnect(j) { await win(j, 'personal').google('disconnect'); },
  async reassign(j) {
    await connect(win(j, 'freelance'), 'free@example.org');
    await win(j, 'bodyiq').google('assign', { profile: 'freelance' });
  },
  async 'reassign back to the same account'(j) {
    await win(j, 'bodyiq').google('assign', { profile: 'default' });
    await win(j, 'bodyiq').google('assign', { profile: '' });
  },
  async 'a sign-in done in Terminal'(j) { fs.writeFileSync(path.join(j.gwsDir, 'credentials.enc'), JSON.stringify({ email: 'sam@example.com', n: 2 })); },
};
for (const [name, change] of Object.entries(CHANGES)) {
  test(`a waiting approval is cancelled, not sent, after ${name}`, async (t) => {
    const j = await startJarvis(t);
    const card = await win(j, 'bodyiq').card();
    await change(j);
    const res = await win(j, 'bodyiq').approve(card);
    assert.equal(res.body.action?.state, 'cancelled');
    assert.equal(j.googleWrites().length, 0);
  });
}

test('a card that failed on the login is cancelled by a reconnect, not made ready again', async (t) => {
  let writes = 0;
  const googleWriter = { write: async () => { writes++; throw new GoogleError('google-login'); } };
  const j = await startJarvis(t, { googleWriter });
  const bodyiq = win(j, 'bodyiq');
  await connect(bodyiq, WORK);
  const card = await bodyiq.card();
  assert.equal((await bodyiq.approve(card)).body.action.state, 'failed');
  await connect(bodyiq, WORK);
  assert.deepEqual((await bodyiq.post('/api/google/check')).actions, []);
  assert.equal((await bodyiq.approve(card)).status, 409);
  assert.equal(writes, 1);
});

test('without an account change, a card that failed on the login is ready again', async (t) => {
  const googleWriter = { write: async () => { throw new GoogleError('google-login'); } };
  const j = await startJarvis(t, { googleWriter });
  const bodyiq = win(j, 'bodyiq');
  const card = await bodyiq.card();
  await bodyiq.approve(card);
  assert.equal((await bodyiq.post('/api/google/check')).actions[0].state, 'waiting');
});

test('a missing or disconnected account never falls back to Personal', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  const bodyiq = win(j, 'bodyiq');
  await connect(bodyiq, WORK);
  const out = await bodyiq.google('disconnect');
  assert.equal(out.connected, false);
  assert.equal(fs.existsSync(path.join(dir, 'google', 'bodyiq')), false);
  assert.doesNotMatch((await bodyiq.say("what's on my bodyiq calendar today?")).reply, /standup/i);
  const card = await bodyiq.card();
  if (card) await bodyiq.approve(card);
  assert.equal(j.googleWrites().length, 0);
  assert.equal((await bodyiq.post('/api/google/check')).kind, 'google-login');

  await j.close();
  const again = await startJarvis(t, { dir, gwsDir: j.gwsDir });
  assert.equal((await win(again, 'bodyiq').google()).connected, false);
  // Going back to inheriting is a choice they make.
  assert.equal((await win(again, 'bodyiq').google('assign', { profile: '' })).account, 'sam@example.com');
});

test('disconnecting Personal only unlinks it, and it can be used again without signing in', async (t) => {
  const j = await startJarvis(t);
  const before = snapshot(j.gwsDir);
  const personal = win(j, 'personal');
  assert.equal((await personal.google('disconnect')).connected, false);
  assert.deepEqual(snapshot(j.gwsDir), before);
  assert.equal((await win(j, 'bodyiq').google()).connected, false);
  const back = await personal.google('relink');
  assert.equal(back.connected, true);
  assert.equal(back.account, 'sam@example.com');
});

test('a workspace can only disconnect its own account', async (t) => {
  const j = await startJarvis(t);
  const out = await win(j, 'bodyiq').google('disconnect');
  assert.equal(out.ok, false);
  assert.equal((await win(j, 'personal').google()).connected, true);
});

test('changing account starts the conversation afresh', async (t) => {
  const j = await startJarvis(t);
  const bodyiq = win(j, 'bodyiq');
  await bodyiq.say('the old account secret is walrus');
  await connect(bodyiq, WORK);
  await bodyiq.say('hello there');
  assert.doesNotMatch(JSON.stringify(j.brain.calls.at(-1)), /walrus/);
});

test('an answer that arrives after the account changed is thrown away', async (t) => {
  let during = null;
  const real = createGoogle({ gwsPath: () => FAKE_GWS });
  const google = { call: async (m, p, profile) => { const out = await real.call(m, p, profile); await during?.(); return out; } };
  const j = await startJarvis(t, { google });
  during = async () => { during = null; await win(j, 'bodyiq').google('assign', { profile: 'default' }); };
  assert.doesNotMatch((await win(j, 'bodyiq').say("what's on today?")).reply, /standup/i);
});

test('enquiries from one mailbox are dropped when the workspace changes account', async (t) => {
  const j = await startJarvis(t);
  const bodyiq = win(j, 'bodyiq');
  assert.ok((await bodyiq.post('/api/business/leads/refresh', { force: true })).items.length >= 2);
  await connect(bodyiq, WORK);
  assert.equal((await bodyiq.post('/api/business/leads/list')).items.length, 0);
});

test('heads-ups and the brief cover every connected account', async (t) => {
  const j = await startJarvis(t);
  await connect(win(j, 'bodyiq'), WORK);
  await j.post('/api/settings/set', { changes: { briefTime: '00:00' } });
  await j.post('/api/alerts/poll', { scope: 'personal' });
  const brief = JSON.stringify(await win(j, 'personal').post('/api/alerts/brief', { action: 'show' }));
  assert.match(brief, /Team standup · Personal/);
  assert.match(brief, /bodyiq\.example\] · BODYiQ/);
  const theirs = JSON.stringify(await win(j, 'bodyiq').post('/api/alerts/brief', { action: 'show' }));
  assert.match(theirs, /bodyiq\.example/);
});

test('heads-ups are labelled with the account they came from', async () => {
  const { createAlerts, createSettingsStore } = await import('../server/alerts.js');
  const { createReminderStore } = await import('../server/reminders.js');
  const at = new Date(2026, 11, 21, 14, 55).getTime();
  const reader = (title) => ({ call: async (m) => (m === 'calendar events list'
    ? { items: [{ id: 'same-id', summary: title, start: { dateTime: new Date(at + 5 * 60000).toISOString() }, end: { dateTime: new Date(at + 35 * 60000).toISOString() } }] }
    : {}) });
  let list = [{ id: 'default', label: 'Personal', stamp: '1', reader: reader('Dentist') }, { id: 'bodyiq', label: 'BODYiQ', stamp: '1', reader: reader('Client call') }];
  const alerts = createAlerts({ reminders: createReminderStore({ now: () => at }), settings: createSettingsStore(), accounts: () => list, now: () => at });
  const out = await alerts.poll('personal');
  const headings = out.alerts.filter((a) => a.kind === 'headsup').map((a) => `${a.heading} ${a.title}`).sort();
  assert.equal(headings.length, 2);
  assert.ok(headings.some((h) => /BODYiQ Client call/.test(h)));
  assert.ok(headings.some((h) => /Personal Dentist/.test(h)));
  list = [list[0]];
  alerts.accountsChanged();
  assert.doesNotMatch(JSON.stringify((await alerts.poll('personal')).alerts), /Client call/);
});

test('a quote is uploaded through the workspace’s account', async (t) => {
  const j = await startJarvis(t);
  const bodyiq = win(j, 'bodyiq');
  await connect(bodyiq, WORK);
  const { quote } = await bodyiq.post('/api/business/quotes/draft', { customer: 'Jordan', job: 'Assessment' });
  const card = (await bodyiq.post('/api/business/quotes/drive', { id: quote.id })).actions.at(-1);
  assert.equal(card.account, WORK);
  assert.equal((await bodyiq.approve(card)).body.action.state, 'done');
  const [write] = j.googleWrites();
  assert.equal(write.account, WORK);
  assert.equal(fs.existsSync(write.upload.path), false, 'the copy made for gws is removed');
});

test('gws is given one account folder and nothing that could point anywhere else', async (t) => {
  const dir = fakeGwsDir(t);
  const names = ['GOOGLE_WORKSPACE_CLI_TOKEN', 'GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_WORKSPACE_CLI_CLIENT_SECRET'];
  for (const n of names) process.env[n] = 'leak';
  t.after(() => { for (const n of names) delete process.env[n]; });
  const seen = [];
  const run = (file, args, options, done) => { seen.push(options); done(null, '{}', ''); };
  const reader = createGoogle({ gwsPath: () => FAKE_GWS, keyring: () => 'file', run });
  await reader.call('calendar events list', {}, { dir });
  const { env, cwd } = seen[0];
  assert.equal(env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR, dir);
  assert.equal(env.GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND, 'file');
  assert.equal(env.GOOGLE_WORKSPACE_CLI_TOKEN, undefined);
  assert.equal(env.GOOGLE_WORKSPACE_CLI_CREDENTIALS_FILE, undefined);
  assert.equal(env.GOOGLE_WORKSPACE_CLI_CLIENT_SECRET, undefined);
  assert.equal(fs.existsSync(env.GOOGLE_APPLICATION_CREDENTIALS), false);
  assert.ok(!cwd.startsWith(PROJECT_DIR), 'run away from the project and its .env');
});

test('with no login in the folder, gws is not started at all', async (t) => {
  let started = 0;
  const run = () => { started++; };
  const reader = createGoogle({ gwsPath: () => FAKE_GWS, run });
  const writer = createGoogleWriter({ gwsPath: () => FAKE_GWS, run });
  for (const profile of [null, { dir: null }, { dir: tempDir(t) }]) {
    await assert.rejects(reader.call('calendar events list', {}, profile), { kind: 'google-login' });
    await assert.rejects(writer.write('calendar events insert', {}, {}, undefined, profile), { kind: 'google-login' });
  }
  assert.equal(started, 0);
});

test('a sign-in in progress is private and leaves nothing behind, however it ends', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir, googleSignInMs: 1500 });
  const bodyiq = win(j, 'bodyiq');
  const before = snapshot(j.gwsDir);

  // Success: the folder is private while it waits for the yes, without the copied app settings.
  const pending = await signIn(bodyiq, WORK);
  const [name] = signInDirs(dir);
  const staging = path.join(dir, 'google', '.signin', name);
  assert.equal(fs.statSync(staging).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, 'google', '.signin')).mode & 0o777, 0o700);
  assert.equal(fs.existsSync(path.join(staging, 'client_secret.json')), false);
  assert.equal((await bodyiq.google()).account, 'sam@example.com', 'nothing changes before the yes');
  await bodyiq.google('confirm', { pending: pending.id });
  assert.deepEqual(signInDirs(dir), []);
  assert.equal(fs.existsSync(path.join(dir, 'google', 'bodyiq', 'client_secret.json')), false);
  assert.equal(fs.statSync(path.join(dir, 'google', 'bodyiq', 'credentials.enc')).mode & 0o777, 0o600);
  const good = snapshot(path.join(dir, 'google', 'bodyiq'));

  // Cancel, while waiting and at the question.
  process.env.FAKE_GWS_LOGIN_MODE = 'hang';
  await bodyiq.google('connect');
  const waiting = await until(async () => { const s = await bodyiq.google(); return s.pending?.url && s.pending; });
  assert.match(waiting.url, /^https:\/\/accounts\.google\.com\//);
  assert.equal(fs.statSync(path.join(dir, 'google', '.signin', signInDirs(dir)[0], 'client_secret.json')).mode & 0o777, 0o600);
  await bodyiq.google('cancel');
  assert.deepEqual(signInDirs(dir), []);
  delete process.env.FAKE_GWS_LOGIN_MODE;
  await signIn(bodyiq, 'other@example.org');
  await bodyiq.google('cancel');
  assert.deepEqual(signInDirs(dir), []);

  // Timeout.
  process.env.FAKE_GWS_LOGIN_MODE = 'hang';
  await bodyiq.google('connect');
  await until(async () => (await bodyiq.google()).pending?.kind === 'timeout');
  assert.deepEqual(signInDirs(dir), []);

  // Refused at Google.
  process.env.FAKE_GWS_LOGIN_MODE = 'fail';
  await bodyiq.google('connect');
  await until(async () => (await bodyiq.google()).pending?.state === 'failed');
  assert.deepEqual(signInDirs(dir), []);

  assert.deepEqual(snapshot(path.join(dir, 'google', 'bodyiq')), good, 'the working login was never touched');
  assert.deepEqual(snapshot(j.gwsDir), before);
  const logs = JSON.stringify(snapshot(path.join(dir, 'logs')));
  assert.doesNotMatch(logs, /signin|accounts\.google\.com|client_secret|stand-in|bodyiq\.example|example\.org/);
});

test('cancelling a sign-in also stops the program under the gws launcher', async (t) => {
  // The installed gws is a small launcher that starts the real program and waits for it.
  const tools = tempDir(t);
  const pidFile = path.join(tools, 'pid');
  fs.writeFileSync(path.join(tools, 'program.js'), `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000);`);
  fs.writeFileSync(path.join(tools, 'launcher.js'), `require('child_process').spawnSync(process.execPath, [${JSON.stringify(path.join(tools, 'program.js'))}], { stdio: 'inherit' });`);
  const profiles = createGoogleProfiles({ root: tempDir(t), defaultDir: () => fakeGwsDir(t), gwsPath: () => path.join(tools, 'launcher.js') });
  assert.equal(profiles.begin('bodyiq').ok, true);
  const pid = Number(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')));
  profiles.cancel();
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
});

test('a sign-in cut off by a crash is removed at the next start', async (t) => {
  const dir = tempDir(t);
  const left = path.join(dir, 'google', '.signin', 'abc');
  fs.mkdirSync(left, { recursive: true });
  fs.writeFileSync(path.join(left, 'client_secret.json'), '{}');
  await startJarvis(t, { dir });
  assert.deepEqual(signInDirs(dir), []);
});

test('it says which address a new sign-in replaces or repeats', async (t) => {
  const j = await startJarvis(t);
  const repeat = await signIn(win(j, 'bodyiq'), 'sam@example.com');
  assert.deepEqual(repeat.alsoUsedBy, ['Personal']);
  await win(j, 'bodyiq').google('cancel');
  const replace = await signIn(win(j, 'personal'), 'new@example.org');
  assert.equal(replace.replaces, 'sam@example.com');
});

test('delete everything keeps the sign-ins, and nothing in the data folder can reach git', async (t) => {
  const dir = tempDir(t);
  const j = await startJarvis(t, { dir });
  await connect(win(j, 'bodyiq'), WORK);
  assert.equal((await j.post('/api/business/privacy/delete-all', { confirm: 'delete everything' })).status, 200);
  assert.equal((await win(j, 'bodyiq').google()).account, WORK);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\*$/m);
  assert.match(fs.readFileSync(path.join(PROJECT_DIR, '.gitignore'), 'utf8'), /^business-data\/$/m);
});
