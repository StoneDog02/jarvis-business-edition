// Starts a real Jarvis server on a spare port, wired like server/index.js in test mode: the
// stand-in brain, the stand-in Google and website, and a throwaway data folder. Nothing here
// reads or writes the real business-data/ or .env, and nothing leaves the computer.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_DIR } from '../server/config.js';
import { createApp, readSettings } from '../server/app.js';
import { createFakeBrain } from '../server/fake-brain.js';
import { openFakeDeepgram } from '../server/fake-ears.js';
import { createGoogle, createGoogleWriter } from '../server/google.js';
import { createActivity } from '../server/activity.js';
import { createLogs, ensurePrivateDir } from '../server/logs.js';
import { createReminderStore } from '../server/reminders.js';
import { createSettingsStore } from '../server/alerts.js';
import { createSpendMeter } from '../server/spend.js';
import { fakeWebFetch, fakeCertInfo } from '../server/business/fake-web.js';

const FAKE_GWS = path.join(PROJECT_DIR, 'server', 'fake-gws.js');

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A made-up ~/.config/gws with an account already signed in. */
export function fakeGwsDir(t, email = 'sam@example.com') {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'credentials.enc'), JSON.stringify({ email }));
  fs.writeFileSync(path.join(dir, 'client_secret.json'), JSON.stringify({ installed: { client_id: 'stand-in' } }));
  return dir;
}

/** The parts of createApp that keep data, built on `dir` the way server/index.js builds them. */
function stores(dir, logs) {
  const alertSettings = createSettingsStore({ root: dir, logs });
  return {
    dataRoot: dir,
    activity: createActivity({ root: dir }),
    reminders: createReminderStore({ root: dir, logs }),
    alertSettings,
    alertsRoot: dir,
    spend: createSpendMeter({ root: dir, settings: alertSettings, logs }),
  };
}

/**
 * @param t    the node:test context (the server is closed when the test ends)
 * @param dir  the data folder; pass the same one twice to act like a restart
 */
export async function startJarvis(t, { dir = tempDir(t), scope = 'bodyiq', ...overrides } = {}) {
  ensurePrivateDir(dir);
  process.env.FAKE_GWS_RECORD = path.join(dir, 'fake-gws-writes.jsonl');
  const logs = createLogs(path.join(dir, 'logs'));
  const envPath = path.join(dir, 'test-settings.env');
  const brain = createFakeBrain({ delayMs: 0 });
  // gws's own folder, holding the login from before workspaces had accounts. A stand-in: never
  // the real ~/.config/gws.
  const gwsDir = overrides.gwsDir || fakeGwsDir(t);
  delete overrides.gwsDir;
  let app;
  const server = http.createServer((req, res) => app(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  app = createApp({
    port,
    logs,
    ...stores(dir, logs),
    envPath,
    googleDefaultDir: gwsDir,
    loadSettings: () => ({ ...readSettings(envPath), gwsPath: FAKE_GWS, gwsConfigDir: '', gwsKeyring: '' }),
    makeBrain: () => brain,
    openUpstream: openFakeDeepgram,
    fakeEars: true,
    google: createGoogle({ gwsPath: () => FAKE_GWS, logs }),
    googleWriter: createGoogleWriter({ gwsPath: () => FAKE_GWS, logs }),
    webFetch: fakeWebFetch,
    certInfo: fakeCertInfo,
    fetchImpl: async () => new Response(''),
    openEnv: () => true,
    helpUrl: () => '',
    ...overrides,
  });
  server.on('upgrade', app.upgrade);
  // The business tests need a business workspace open; Personal has no business pages.
  if (scope) app.workspaces.setActive(scope);
  let closed = false;
  const close = () => new Promise((resolve) => {
    if (closed) { resolve(); return; }
    closed = true;
    server.closeAllConnections();
    server.close(() => resolve());
  });
  t.after(close);

  const origin = `http://localhost:${port}`;
  const base = `http://127.0.0.1:${port}`;

  async function post(url, body = {}, headers = {}) {
    const res = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a stream */ }
    return { status: res.status, body: json, text };
  }
  const get = async (url) => { const res = await fetch(base + url); return { status: res.status, body: await res.json() }; };

  /** One turn as the window does it: send the words, read the reply, report it as spoken. */
  async function say(text, { sessionId = 'window-1', ...extra } = {}) {
    const res = await post('/api/chat', { sessionId, text, ...extra });
    const events = res.text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const reply = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
    const replyId = events.find((e) => e.type === 'start')?.replyId;
    if (replyId && reply) await post('/api/spoken', { sessionId, replyId, text: reply, ...extra });
    return { status: res.status, events, reply, replyId };
  }

  /** What the stand-in Google was asked to change. */
  const googleWrites = () => {
    try { return fs.readFileSync(path.join(dir, 'fake-gws-writes.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
  };

  return { app, brain, dir, gwsDir, envPath, port, origin, post, get, say, googleWrites, close };
}
