// Starts Jarvis: the local server on this Mac, then opens the window in Chrome (AC-49).
// Messages here are the ones designed in docs/wireframes/setup.html (frames 1 to 3).

import { assistantName, setIdentity } from '../public/js/identity.js';
import http from 'node:http';
import { fakeWebFetch, fakeCertInfo } from './business/fake-web.js';
import { renderWithChrome } from './business/web.js';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { PROJECT_DIR, DATA_DIR } from './config.js';
import { createApp, readSettings } from './app.js';
import { fakeLinearFetch } from './sources/linear/fake.js';
import fs from 'node:fs';
import { createFakeBrain } from './fake-brain.js';
import { openFakeDeepgram } from './fake-ears.js';
import { createGoogle, createGoogleWriter } from './google.js';
import { createActivity } from './activity.js';
import { createLogs, ensurePrivateDir } from './logs.js';
import { createReminderStore } from './reminders.js';
import { createSettingsStore, CALENDAR_EVERY_MS } from './alerts.js';
import { createClock } from './test-clock.js';
import { createSpendMeter } from './spend.js';
import { MAX_CALLS_PER_REPLY } from './brain.js';

// Test mode (JARVIS_FAKE_BRAIN=1) never reads or writes the real .env: it has its own settings
// file in business-data/test-mode/, so trying the setup screen can't change real keys.
const fakeMode = process.env.JARVIS_FAKE_BRAIN === '1';
const envFile = fakeMode ? path.join(DATA_DIR, 'test-mode', 'test-settings.env') : path.join(PROJECT_DIR, '.env');
const settings = readSettings(envFile);
const port = settings.port;
const url = `http://localhost:${port}`;

function openInBrowser() {
  if (!settings.openBrowser) return;
  if (process.platform !== 'darwin') { console.log(`Open this address in Chrome: ${url}`); return; }
  // Prefer Chrome (the voice features are built for it); fall back to the default browser.
  execFile('open', ['-a', 'Google Chrome', url], (err) => { if (err) execFile('open', [url], () => {}); });
}

async function alreadyRunning() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = await res.json();
    return body && body.app === 'jarvis';
  } catch {
    return false;
  }
}

console.log(`Starting ${assistantName()}…`);
// JARVIS_FAKE_BRAIN=1 swaps Claude for a free stand-in (for testing the window without a key).
const fake = process.env.JARVIS_FAKE_BRAIN === '1';
if (fake) console.log('(Test mode: using the stand-in brain, not Claude.)');
// The stand-in brain comes with stand-in ears (server/fake-ears.js): nothing is sent to Deepgram.
// Memory (Step 2) lives in data/, on this Mac only. Test mode keeps its own, so stand-in
// chats never mix with real memory.
const dataRoot = path.join(DATA_DIR, ...(fake ? ['test-mode'] : []));
// The Activity record (AC-35): what Jarvis proposed and did, on this Mac only.
const activity = createActivity({ root: dataRoot });
// Test mode reads made-up calendar and email from a stand-in gws (server/fake-gws.js), never the
// real Google, unless GWS_PATH is set in the shell that starts it. Writes in test mode always go to
// the stand-in, whatever GWS_PATH says: approved "sends" and calendar changes are only written into
// data/test-mode/fake-gws-writes.jsonl.
const logs = createLogs();
// Step 4a: reminders (data/reminders/) and alert settings (data/settings.json), on this Mac only.
// In test mode Jarvis's "now" can be moved from the Settings page; otherwise it is the Mac's clock.
const clock = createClock({ testMode: fake });
const reminders = createReminderStore({ root: dataRoot, now: clock.now, logs });
const alertSettings = createSettingsStore({ root: dataRoot, logs });
setIdentity(alertSettings.get());
// Step 4b: this month's estimated spend (data/spend/YYYY-MM.json): counts and amounts only.
const spend = createSpendMeter({ root: dataRoot, settings: alertSettings, now: clock.now, logs, safetyCap: MAX_CALLS_PER_REPLY });
if (fake && !process.env.FAKE_GWS_RECORD) process.env.FAKE_GWS_RECORD = path.join(dataRoot, 'fake-gws-writes.jsonl');
const fakeGwsPath = () => process.env.GWS_PATH || path.join(PROJECT_DIR, 'server', 'fake-gws.js');
// The default Google account is the login gws already has, used where it is. Test mode has a
// made-up one of its own, so it never touches the real one.
const standIn = fake && !process.env.GWS_PATH;
const fakeAccountDir = path.join(dataRoot, 'google', 'stand-in-default');
const googleDefaultDir = standIn ? fakeAccountDir : (config) => config.gwsConfigDir || path.join(os.homedir(), '.config', 'gws');
if (standIn) {
  fs.mkdirSync(fakeAccountDir, { recursive: true, mode: 0o700 });
  for (const [name, text] of [['credentials.enc', '{"email":"sam@example.com"}'], ['client_secret.json', '{}']]) {
    if (!fs.existsSync(path.join(fakeAccountDir, name))) fs.writeFileSync(path.join(fakeAccountDir, name), text, { mode: 0o600 });
  }
}
// Business Edition: the owner's details and the About your business page (business-data/business/).
// business-data/ gets its own .gitignore ("*") before anything is saved in it.
ensurePrivateDir(DATA_DIR);
if (fakeMode) fs.mkdirSync(path.dirname(envFile), { recursive: true, mode: 0o700 });
// Checked before anything is set up: an older Jarvis still running must not have its data moved.
if (await alreadyRunning()) {
  console.log(`${assistantName()} is already running. Opening it in your browser.`);
  console.log('You can close this extra window.');
  openInBrowser();
  process.exit(0);
}
let app;
try {
  app = createApp({
    port, dataRoot, logs, activity, clock, reminders, alertSettings, alertsRoot: dataRoot, spend,
    // Keys pasted on the setup screen go into this project's .env (a copy of the old one is kept as .env.backup).
    envPath: envFile,
    googleDefaultDir,
    // Test mode: a made-up Linear (server/sources/linear/fake.js), so no real key is ever sent.
    linearFetch: fake ? fakeLinearFetch() : globalThis.fetch,
    // With the stand-in, signing in and asking who is signed in use it too, never the real gws.
    loadSettings: () => ({ ...readSettings(envFile), ...(standIn ? { gwsPath: fakeGwsPath() } : {}) }),
    setupChecks: fake ? 'fake' : 'real',
    // Test mode: a stand-in website, certificate and domain registry, so nothing leaves this computer.
    // Real use: sites built with JavaScript are read through Chrome in the background.
    ...(fake ? { webFetch: fakeWebFetch, certInfo: fakeCertInfo } : { webRender: (url) => renderWithChrome(url) }),
    ...(fake ? {
      makeBrain: () => createFakeBrain(), openUpstream: openFakeDeepgram, fakeEars: true,
      google: createGoogle({ gwsPath: fakeGwsPath, logs }), googleWriter: createGoogleWriter({ gwsPath: () => path.join(PROJECT_DIR, 'server', 'fake-gws.js'), logs }),
    } : {}),
  });
} catch (err) {
  // Most likely moving older data into Personal failed. Nothing was deleted.
  console.log('');
  console.log(`${assistantName()} couldn’t start: it couldn’t set up your workspaces.`);
  console.log(err.message);
  process.exit(1);
}
const server = http.createServer(app);
// Meeting heads-ups (AC-41): the main calendar is read every few minutes while Jarvis runs (read only).
setInterval(() => { app.alerts.refreshCalendar().catch(() => {}); }, CALENDAR_EVERY_MS).unref();
// Linear (BODYiQ): checks at 9:00 and 16:00 Denver time, catching up after sleep (read only).
const watchLinear = () => { app.linearMonitor.tick().catch((err) => logs.error('linear', err)); };
setInterval(watchLinear, 60 * 1000).unref();
server.on('upgrade', app.upgrade);

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE' && await alreadyRunning()) {
    console.log(`${assistantName()} is already running. Opening it in your browser.`);
    console.log('You can close this extra window.');
    openInBrowser();
    process.exit(0);
  }
  console.log('');
  console.log(`${assistantName()} couldn’t start.`);
  if (err.code === 'EADDRINUSE') {
    console.log(`Something else on your Mac is using the address ${assistantName()} needs (port ${port}).`);
  } else {
    console.log(`Something went wrong while starting (${err.code || err.message}).`);
  }
  console.log('');
  console.log('What to do:');
  console.log(`1. Close any other ${assistantName()} windows.`);
  console.log('2. Double-click Start Jarvis again.');
  console.log('3. If that doesn’t work, restart your Mac and try once more.');
  process.exit(1);
});

// Listen on this Mac only: nothing on the network can reach Jarvis.
server.listen(port, '127.0.0.1', () => {
  console.log(`Ready. ${assistantName()} is open in your browser.`);
  console.log(`If it didn’t open, go to: ${url}`);
  console.log('');
  console.log(`Keep this window open while you use ${assistantName()}.`);
  console.log(`To stop ${assistantName()}, close this window.`);
  openInBrowser();
  watchLinear();
});

// A sign-in left half done is stopped and its folder removed.
function shutdown() { app.google.cancel(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref(); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // the Terminal window was closed
