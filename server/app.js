// Jarvis's local web server: serves the window and a few small endpoints.
// Keys stay here; the browser only ever learns whether a key is present and working.

import { cutText } from './text.js';
import { setIdentity, assistantName, assistantFullName, spokenName } from '../public/js/identity.js';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { PROJECT_DIR, readConfig, MODEL_CHOICES, readHelpUrl } from './config.js';
import { createBrain, classifyError, MAX_CALLS_PER_REPLY } from './brain.js';
import { createElevenLabs } from './voice-elevenlabs.js';
import { createFish } from './voice-fish.js';
import { redact } from './redact.js';
import { VOICE_PROVIDERS, PROVIDER_LABELS, FISH_MODELS } from '../public/js/voice/providers.js';
import { createSessions } from './conversation.js';
import { createLogs } from './logs.js';
import { ENV_TEMPLATE } from './env-template.js';
import { createListen, checkDeepgramKey, openDeepgram, FLUX_URL } from './listen.js';
import { createMemoryStore, REDACTED } from './memory.js';
import { findTool } from './tools/index.js';
import { createSources } from './sources/index.js';
import { createLinearAdapter } from './sources/linear/index.js';
import { createLinearRoadmap, SCOPE as LINEAR_SCOPE } from './sources/linear/service.js';
import { roadmapRequest } from './sources/linear/api.js';
import { createLinearMonitor } from './sources/linear/monitor.js';
import { handleMemoryApi, yesOrNo } from './memory-api.js';
import { createGoogle, createGoogleWriter, GoogleError } from './google.js';
import { createGoogleProfiles } from './google-profiles.js';
import { createAgenda } from './agenda.js';
import { createDashboard, mailboxOf } from './dashboard.js';
import { createApprovals, approvalAnswer, APPROVAL_MS, TIMED_OUT_LINE, KINDS } from './approvals.js';
import { createActivity, activityRow } from './activity.js';
import { notePeople, addressesIn } from './tools/people.js';
import { eventRef } from './tools/google.js';
import { createReminderStore, resolveWhen, reminderView, isOpen, isResolved } from './reminders.js';
import { createAlerts, createSettingsStore, alertAnswer } from './alerts.js';
import { createClock } from './test-clock.js';
import { createSpendMeter, PAUSED_REPLY, CAP_LINE } from './spend.js';
import { createBusinessStore } from './business/store.js';
import { createProfileStore, PROFILE_FIELDS } from './profile.js';
import { createWorkspaceStore, migrateToWorkspaces, DEFAULT_SCOPE } from './workspaces.js';
import { createBusinessApi } from './business/api.js';
import { createLeads } from './business/leads.js';
import { createWebsiteCheck } from './business/website-check.js';
import { createQuotes } from './business/quotes.js';
import { deleteData } from './business/privacy.js';
import { proposeEmailTool } from './tools/actions.js';
import { FAKE_CHECKS, makeClaudeCreditCheck, makeElevenCheck } from './business/setup-check.js';

const PUBLIC_DIR = path.join(PROJECT_DIR, 'public');
const MAX_BODY = 64 * 1024;
const MAX_TEXT = 4000;
// Parts of a voice turn's wait that the browser reports for the timing log (AC-3).
// fluxEotMs: how long Deepgram Flux waited after their last word before ending their turn.
export const TIMING_PARTS = ['endpointMs', 'waitMs', 'claudeMs', 'chunkMs', 'voiceMs', 'fluxEotMs',
  // Natural listening lag (see build notes, "Lag fix"): how far behind the audio was.
  'fluxBacklogMs', 'fluxPageLagMs', 'fluxRelayLagMs', 'fluxDroppedMs'];
// Which listening heard the turn: Deepgram Flux or Chrome's built-in recognition.
export const EARS = ['flux', 'chrome'];
// Barge-in events the page may report: lowered for sound, stopped by their words, stopped by Space/Talk.
export const EVENT_TYPES = ['duck', 'stop-by-words', 'stop-by-key',
  // Natural listening's stream: paused in a quiet room, resumed (ms = until Deepgram was ready),
  // reconnected after a drop, or restarted because Deepgram had fallen behind (lag fix).
  'flux-doze', 'flux-wake', 'flux-reconnect', 'flux-refresh'];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
};

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** index.html with the assistant's saved name in place of its {{...}} markers. */
function withIdentity(html) {
  const values = { assistantName: assistantName(), assistantFullName: assistantFullName() };
  return html.replace(/\{\{(assistantName|assistantFullName)\}\}/g, (_, k) => values[k].replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]));
}

/** Settings = the shell environment plus projects/jarvis/.env (re-read on "Check again"). */
export function readSettings(envPath = path.join(PROJECT_DIR, '.env')) {
  let fromFile = {};
  try {
    // Trailing spaces are removed first: Node's reader would otherwise read "KEY= " followed by
    // a line break as if the next line were KEY's value (BUG-5).
    if (fs.existsSync(envPath)) fromFile = parseEnv(fs.readFileSync(envPath, 'utf8').replace(/[ \t]+$/gm, ''));
  } catch {
    // An unreadable .env is reported as "key missing" on the setup screen.
  }
  // Lines left empty in .env (the template has many) don't wipe a value set elsewhere.
  const filled = Object.fromEntries(Object.entries(fromFile).filter(([, v]) => String(v).trim() !== ''));
  return readConfig({ ...process.env, ...filled });
}

// cutText lives in text.js (the memory store uses it too); exported here as before.
export { cutText };

/**
 * Setup helper: open projects/jarvis/.env in TextEdit so the owner can paste their key.
 * If the file doesn't exist yet, it is first copied from .env.example (key names only,
 * no values). Jarvis never reads the key values here; it only opens the file for them.
 */
function openInTextEdit(file) {
  if (process.platform === 'darwin') execFile('open', ['-e', file], () => {});
}

export function openEnvInTextEdit(dir = PROJECT_DIR, opener = openInTextEdit) {
  const envPath = path.join(dir, '.env');
  if (!fs.existsSync(envPath)) {
    const example = path.join(dir, '.env.example');
    const template = fs.existsSync(example) ? fs.readFileSync(example, 'utf8') : ENV_TEMPLATE;
    fs.writeFileSync(envPath, template, { flag: 'wx', mode: 0o600 }); // readable only by the owner's account
  }
  opener(envPath);
  return true;
}

/** "(Local time: Sunday 15 November 2026, 16:04)", in the Mac's own time zone and clock style. */
export function timeNote(date = new Date()) {
  const day = date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `(Local time: ${day}, ${time})`;
}

/**
 * Build the request handler. Everything outside (settings, Claude, voice, internet check)
 * can be swapped for stand-ins in tests.
 */
/** A "Forget this?" card stands for their very next message, or this long, whichever comes first. */
export const FORGET_CARD_MS = 2 * 60 * 1000;

export function createApp({
  loadSettings = readSettings,
  makeBrain = (cfg) => createBrain(cfg),
  makeVoice = (cfg) => createElevenLabs(cfg),
  makeFish = (cfg, prefs) => createFish(cfg, prefs),
  logs: rawLogs = createLogs(),
  fetchImpl = globalThis.fetch,
  openEnv = openEnvInTextEdit,
  port = 8766,
  // Natural listening: the connection to Deepgram (or a stand-in), and its key check.
  openUpstream = openDeepgram,
  checkEarsKey = (key) => checkDeepgramKey(key, fetchImpl),
  fakeEars = false,
  fluxBase = FLUX_URL,
  // Where workspaces, memory, conversations and business pages are kept. server/index.js passes
  // business-data/; null (the default) keeps everything in working memory.
  dataRoot = null,
  // How long a "Forget this?" card waits for their yes or no (BUG-32). Any other message ends it sooner.
  forgetCardMs = FORGET_CARD_MS,
  // Reading Google Calendar and Gmail (Step 3a) through gws. Default: the gws set in settings
  // (GWS_PATH) or ~/.local/bin/gws; test mode and the tests pass a stand-in.
  google = null,
  // Changing the calendar and sending email (Steps 3b, 3c): the writer goes only to the approval
  // executor. With a stand-in reader (tests) and no writer given, every write is refused, so a
  // test can never reach the real Google by accident.
  googleWriter = null,
  // gws's own config folder, holding the default account. server/index.js passes the real one;
  // null (the default) means no default account, so a test can never use the real login.
  googleDefaultDir = null,
  // Starting `gws auth login` (tests may watch it).
  googleSignInMs,
  // Linear (server/sources/linear). server/index.js passes the real fetch; null (the default)
  // reaches nothing, so a test can never call the real Linear.
  linearFetch = null,
  // The Activity record (AC-35). server/index.js passes the one in data/; the default keeps it in
  // working memory, so tests never touch data/.
  activity = createActivity(),
  approvalMs = APPROVAL_MS,
  recheckMs,                       // tests only: shorter waits before searching Gmail again (BUG-59)
  // Step 4a: reminders, alerts and their settings. server/index.js passes the ones in data/; the
  // defaults keep everything in working memory, so tests never touch data/. `clock` is Jarvis's
  // "now": the Mac's clock, or in test mode one the Settings page can move.
  clock = createClock(),
  reminders = createReminderStore({ now: clock.now }),
  alertSettings = createSettingsStore(),
  alertsRoot = null,
  // Step 4b: the spending meter. server/index.js passes the one in data/spend/; the default keeps
  // its counts in working memory, so tests never touch data/.
  spend = createSpendMeter({ settings: alertSettings, now: clock.now, logs, safetyCap: MAX_CALLS_PER_REPLY }),
  // Where pasted keys are written. null (the default, and every test that doesn't set it) means
  // keys can't be saved, so a test can never change a real .env by accident.
  envPath = null,
  // "Check my setup": 'real' (server/index.js) makes the real checks; anything else uses stand-ins
  // that make no request at all.
  setupChecks = 'fake',
  // Later business features add their handlers here (name -> async (body) => [status, body]).
  businessFeatures = {},
  // Reading the business's own website (About page, Website check): GET and HEAD only.
  webFetch = globalThis.fetch,
  // Website check stand-ins (tests): the certificate and domain-renewal look-ups.
  certInfo = undefined, domainExpiry = undefined,
  // Reading sites built with JavaScript through Chrome in the background (index.js turns it on
  // for real use); null, the default, keeps it off in tests and test mode.
  webRender = null,
  // Feature 9: () => the help link's web address ('' hides it). From business-edition.json.
  helpUrl = () => readHelpUrl(),
} = {}) {
  setIdentity(alertSettings.get());
  let services = null;
  // Keys never reach the error log, whatever a service puts in its message.
  let sources = null;
  const secrets = () => { const c = services?.config || {}; return [c.anthropicKey, c.elevenKey, c.fishKey, c.deepgramKey, ...(sources?.secrets() || [])]; };
  const logs = { ...rawLogs, error: (where, err) => rawLogs.error(where, redact(err?.stack || err, secrets())) };
  const fishPrefs = () => { const s = alertSettings.get(); return { voiceId: s.fishVoiceId, model: s.fishModel }; };
  const fishFingerprint = () => { const p = fishPrefs(); return `${p.voiceId}|${p.model}`; };
  /** The saved choice: 'mac', 'elevenlabs' or 'fish'. Never worked out from which keys exist. */
  const voiceChoice = () => alertSettings.get().voiceProvider || 'mac';
  function reload() {
    const config = loadSettings();
    const voices = {
      elevenlabs: meteredVoice(makeVoice(config), (text) => spend.addVoiceChars(text.length)),
      fish: meteredVoice(makeFish(config, fishPrefs), (text, fish) => { if (fish.model() !== 's3-pro-free') spend.addFishBytes(Buffer.byteLength(text)); }),
    };
    // Only the chosen provider is ever called: a failure never moves on to another paid one.
    services = { config, brain: meteredBrain(makeBrain(config)), voices, get voice() { return voices[voiceChoice() === 'fish' ? 'fish' : 'elevenlabs']; }, checked: null };
    // Once, for a copy that has never saved a choice: keep the voice it has been using.
    if (!alertSettings.get().voiceProvider) alertSettings.set({ voiceProvider: voices.elevenlabs.enabled ? 'elevenlabs' : 'mac' });
    return services;
  }
  /**
   * The monthly limit is enforced here, where the paid requests are made (AC-46): at 100% (and no
   * override) no Claude call starts, and each call's token counts go to the meter.
   */
  function meteredBrain(inner) {
    return {
      get ready() { return inner.ready; },
      warm: () => inner.warm?.(),                 // a free model look-up
      checkKey: () => inner.checkKey(),           // free too
      /** Business Edition's written jobs: the same limit and the same meter. */
      async complete(opts) {
        if (spend.blocked()) throw Object.assign(new Error('monthly limit reached'), { kind: 'paused' });
        if (!inner.complete) throw Object.assign(new Error('not available'), { kind: 'service' });
        return inner.complete({ ...opts, onUsage: (model, usage) => spend.addClaude(model, usage) });
      },
      async reply(opts) {
        if (spend.blocked()) throw Object.assign(new Error('monthly limit reached'), { kind: 'paused' });
        return inner.reply({ ...opts, onUsage: (model, usage) => spend.addClaude(model, usage) });
      },
    };
  }
  /** A paid voice: refused at 100% (the page then uses the Mac's voice); usage counted otherwise. */
  function meteredVoice(inner, count) {
    return {
      get enabled() { return inner.enabled; },
      warm: () => inner.warm?.(),
      checkKey: () => inner.checkKey(),
      check: () => inner.check?.(),
      model: () => inner.model?.(),
      async speak(text, signal) {
        if (spend.blocked()) return { ok: false, kind: 'paused' };
        const out = await inner.speak(text, signal);
        if (out.ok) count(text, inner);
        return out;
      },
    };
  }
  reload();
  migrateToWorkspaces(dataRoot, logs);
  const workspaces = createWorkspaceStore({ root: dataRoot, logs });
  const profile = createProfileStore({ root: dataRoot, logs });
  const gwsSettings = { gwsPath: () => services.config.gwsPath, keyring: () => services.config.gwsKeyring, logs };
  const googleReader = google || createGoogle(gwsSettings);
  const writer = googleWriter || (google
    ? { write: async () => { throw new GoogleError('google-missing', 'no writer in this setup'); } }
    : createGoogleWriter(gwsSettings));
  // Which Google account each workspace uses (server/google-profiles.js).
  const accounts = createGoogleProfiles({
    root: dataRoot, defaultDir: () => (typeof googleDefaultDir === 'function' ? googleDefaultDir(services.config) : googleDefaultDir) || '',
    workspaces, ...gwsSettings, ...(googleSignInMs ? { signInMs: googleSignInMs } : {}),
  });
  /**
   * The reader for one workspace's account. An answer that arrives after the account changed is
   * thrown away. `stamp`: also refuse if it has changed since then.
   */
  const readerFor = (scope, stamp = null) => ({
    async call(method, params) {
      const account = accounts.resolve(scope);
      if (stamp && account.stamp !== stamp) throw new GoogleError('google-error', 'account changed');
      const out = await googleReader.call(method, params, account);
      if (accounts.resolve(scope).stamp !== account.stamp) throw new GoogleError('google-error', 'account changed');
      return out;
    },
  });
  void accounts.identify('default');
  // Connected sources (server/sources): each belongs to one workspace.
  const linear = createLinearAdapter({ fetchImpl: linearFetch });
  sources = createSources({ root: dataRoot, logs, adapters: [linear], now: clock.now });
  const roadmap = createLinearRoadmap({ sources, client: linear.client, root: dataRoot, logs, now: clock.now });
  // Quiet 9:00 and 16:00 Denver checks (server/index.js calls tick every minute).
  const monitor = createLinearMonitor({ roadmap, sources, root: dataRoot, logs, now: clock.now });
  // Every calendar together (server/agenda.js). Email and Drive never go through this.
  const agenda = createAgenda({ accounts, workspaces, readerFor });
  /** Kept in a chat in place of a reply that used another workspace's calendar. */
  const marker = (labels, what) => (what === 'change' ? `(Prepared a change on the ${labels.join(' + ')} calendar.)` : `(Displayed combined agenda for ${labels.join(' + ')}.)`);
  /** Tools that would copy what a reply has read into memory, reminders or an email. */
  const COPIES = ['remember', 'update_memory', 'forget', 'set_reminder', 'change_reminder', 'propose_email'];
  const sessions = createSessions();
  /** A line for Claude, sent with their next message (what happened on the card meanwhile). */
  function noteFor(sessionId, text) {
    const meta = sessions.get(sessionId).meta;
    (meta.actionNotes ||= []).push(text);
    if (meta.actionNotes.length > 10) meta.actionNotes.shift();
  }
  let dashboard = null;
  const approvals = createApprovals({
    onRan: (a) => { if (a.kind.startsWith('event-')) dashboard?.agendaChanged(); },
    writer, reader: googleReader, activity, logs, labelOf: (id) => workspaces.label(id || DEFAULT_SCOPE), accountFor: (scope) => accounts.resolve(scope || DEFAULT_SCOPE), timeoutMs: approvalMs, ...(recheckMs ? { recheckMs } : {}),
    onNote: noteFor,
    onDone(a, answer) {
      // A new event gets a ref, so "move it to 4" can find it.
      if (a.kind !== 'event-add' || a.elsewhere) return;
      const account = accounts.resolve(a.scope || DEFAULT_SCOPE).id;
      const ref = eventRef(sessions.get(a.sessionId).meta, a.plan.send.body.id, { account, scope: a.scope });
      noteFor(a.sessionId, `The event "${a.facts.title}" is now on their calendar (${a.facts.when}); its ref is ${ref}.`);
    },
  });
  let lastWarm = 0;
  let proposalNo = 0;
  // Reminders coming due, meeting heads-ups and the morning brief (server/alerts.js). The spoken
  // brief is Claude's, in one reply with no tools; if Claude can't be reached, code says it instead.
  const alerts = createAlerts({
    root: alertsRoot, reminders, settings: alertSettings, now: clock.now, logs, spend,
    accounts: () => accounts.inUse().map((a) => ({ ...a, reader: readerFor(a.scope) })),
    briefAccount: (scope) => {
      const here = scope || workspaces.active();
      // The brief's calendar is every account's, so a change to any of them makes a new one.
      const stamp = [accounts.resolve(here), ...accounts.everyAccount()].map((a) => a.stamp).join(',');
      return { stamp, reader: readerFor(here), events: async (from, to) => { const view = agenda.forScope(here); return { ...await view.read(view.pick('all').sources, from, to), several: view.several() }; } };
    },
    // Business Edition: the brief starts with customer enquiries waiting for a reply, those of
    // the workspace whose window asked (they are saved there and nowhere else).
    getLeads: async (scopeId) => { const { leads } = contextFor(scopeId || workspaces.active()); return services.brain.ready ? leads.refresh() : leads.view(); },
    labelOf: (id) => workspaces.label(id),
    speakBrief: async (request) => (await services.brain.reply({ messages: [{ role: 'user', content: request }], model: services.config.model })).text,
  });
  const nowNote = () => timeNote(new Date(clock.now()));

  /** Saving the transcript must never break the conversation; problems go to the log, without words. */
  function keep(fn) {
    try { return fn(); } catch (err) { logs.error('memory', err.kind === 'save' ? err.message : 'could not update memory'); return null; }
  }

  /**
   * "Forget this?" answered (by voice, typing or the card): delete for good, everywhere (AC-20).
   * `factIds` / `passageIds`: what is ticked on the card. Default: what the card pre-ticks (the
   * facts and the passages that mention the subject, never the "Also nearby?" ones).
   */
  function forget(meta, proposal, factIds = proposal.factIds, passageIds = null) {
    const { memory } = contextFor(meta.scope);
    const here = () => sessions.all().filter((c) => c.meta.scope === meta.scope);
    const ids = factIds.filter((id) => proposal.factIds.includes(id));
    const listed = [...proposal.passages, ...(proposal.nearby || [])];
    const passages = passageIds ? listed.filter((p) => passageIds.includes(p.id)) : proposal.passages;
    const close = () => { for (const c of here()) if (c.meta.pendingForget?.id === proposal.id) c.meta.pendingForget = null; };
    // They unticked everything: nothing is deleted, not even here, and they hear "OK, I'll keep it."
    if (!ids.length && !passages.length) { close(); return { facts: 0, passages: 0, kept: true }; }
    const out = memory.applyForget({ factIds: ids, passages, phrases: proposal.phrases, currentId: proposal.currentId });
    // Open windows stop carrying it too: exactly the turns removed on disk, nothing more (BUG-46).
    const gone = new Map();
    for (const { conversationId, turn } of out.removedTurns) {
      if (!gone.has(conversationId)) gone.set(conversationId, new Set());
      gone.get(conversationId).add(turn);
    }
    for (const c of here()) {
      const turns = c.meta.conversationId && gone.get(c.meta.conversationId);
      if (turns) c.redactSaved(turns, REDACTED);
    }
    close();
    return { facts: out.facts, passages: out.passages };
  }
  /** Is this window's "Forget this?" card still waiting for an answer? */
  const cardOpen = (meta) => !!meta.pendingForget && Date.now() - meta.pendingForget.at < forgetCardMs;
  /** The note about a damaged facts file goes to the log (without its content) and to the owner, once. */
  const noticeSent = new Set();
  function memoryNotice(memory) {
    const n = memory.notice;
    if (!n || noticeSent.has(memory)) return null;
    noticeSent.add(memory);
    logs.error('memory', `facts.json could not be read; ${n.error ? `it could not be moved aside (${n.error}), so memory will not be saved` : `moved aside as ${n.file}`}`);
    return { type: 'memory', kind: 'unreadable', file: n.file, blocked: !!n.blocked };
  }
  /** The Memory page's view of one workspace. A project also sees (read only) its workspace's facts. */
  const memoryApiFor = (scope) => {
    const { memory, parent } = contextFor(scope.id);
    return { memory, scope, sessions, forget, logs, cardOpen, notice: () => memory.notice, inherited: () => parent?.memory.listFacts() ?? [] };
  };

  // ---- Internet link check (AC-52): any answer from Anthropic's address means we're online.
  let link = { online: true, at: 0 };
  async function isOnline() {
    if (Date.now() - link.at < 4000) return link.online;
    try {
      await fetchImpl('https://api.anthropic.com/', { method: 'HEAD', signal: AbortSignal.timeout(3000) });
      link = { online: true, at: Date.now() };
    } catch {
      link = { online: false, at: Date.now() };
    }
    return link.online;
  }

  // ---- Key checks (AC-50). Cached; "Check again" re-reads .env and checks afresh.
  async function status(recheck) {
    if (recheck) reload();
    const s = services;
    const choice = voiceChoice();
    if (!s.checked) {
      const [claude, voice, ears] = await Promise.all([
        s.brain.checkKey(), choice === 'mac' ? 'missing' : s.voice.checkKey(), fakeEars ? 'ok' : s.config.deepgramKey ? checkEarsKey(s.config.deepgramKey) : 'missing',
      ]);
      s.checked = { claude, voice, ears };
    }
    // At the monthly limit the window opens with the free voice and Chrome's listening (AC-46);
    // `paidKeys` tells it whether that will change once paid requests are allowed again.
    const paused = spend.blocked();
    const fluxKey = fakeEars || !!s.config.deepgramKey;
    // Fish stays selected even when it isn't working, so the page can say so and offer the Mac voice.
    const premium = !paused && (choice === 'fish' || (choice === 'elevenlabs' && s.voice.enabled));
    return {
      claude: s.checked.claude,
      model: s.config.model,
      voice: {
        premium, status: s.checked.voice, provider: premium ? choice : 'browser', selected: choice,
        // Voice in: natural listening (Deepgram Flux) when its key is there, Chrome's otherwise.
        ears: { flux: fluxKey && !paused, status: s.checked.ears },
        paidKeys: (choice !== 'mac' && s.voice.enabled) || fluxKey,
      },
      spend: spend.view(),
      keyNames: { claude: 'ANTHROPIC_API_KEY', voice: choice === 'fish' ? 'FISH_API_KEY' : 'ELEVENLABS_API_KEY' },
      // Business Edition: the setup screen asks for these first.
      owner: (({ name, business }) => ({ name, business }))(profile.get()),
      canSaveKeys: !!envPath,
    };
  }

  const allowedOrigins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

  const listen = createListen({
    getServices: () => services,
    logs,
    allowedOrigins,
    allowedHosts,
    openUpstream,
    checkKey: fakeEars ? async () => 'ok' : checkEarsKey,
    fluxBase,
    enabled: () => fakeEars || !!services.config.deepgramKey,
    // Step 4b: no new streams at the monthly limit (the page uses Chrome's listening), and the
    // seconds of audio streamed are counted.
    paused: () => spend.blocked(),
    onAudioSeconds: (sec) => spend.addListenSeconds(sec),
  });

  // ---- Business Edition endpoints (/api/business/...)
  const googleStatus = async (scope) => {
    try {
      await readerFor(scope || workspaces.active()).call('calendar events list', { calendarId: 'primary', maxResults: 1, timeMin: new Date().toISOString(), fields: 'items(id)' });
      return 'ok';
    } catch (err) {
      return ['google-login', 'google-permission', 'google-missing'].includes(err.kind) ? err.kind : 'unreachable';
    }
  };
  const realChecks = (scope) => ({
    claude: makeClaudeCreditCheck(),
    claudeModel: () => services.brain.checkKey(),
    voice: makeElevenCheck(fetchImpl),
    voiceModel: () => services.voice.checkKey(),
    fish: () => services.voices.fish.checkKey(),
    ears: (key) => checkEarsKey(key),
    google: () => googleStatus(scope),
  });
  // ---- Workspaces: each has its own memory, business pages, leads, website report and quotes,
  // all built on its own folder (server/workspaces.js). Made when first needed.
  const contexts = new Map();
  function contextFor(id) {
    const scope = workspaces.resolve(id) || workspaces.resolve(DEFAULT_SCOPE);
    let c = contexts.get(scope.id);
    if (c) return c;
    const root = scope.dir;
    const parent = scope.parentId ? contextFor(scope.parentId) : null;
    const memory = createMemoryStore({ root });
    const business = createBusinessStore({ root, profile, scope, parent: parent?.business, logs, now: clock.now });
    c = {
      scope, parent, memory, business,
      // The lead spotter reads with the read-only runner; a reply is only ever proposed, as the
      // usual email approval card, and sent only after the owner's yes on it.
      leads: createLeads({ root, google: readerFor(scope.id), account: () => accounts.resolve(scope.id), brain: () => services.brain, business, now: clock.now, logs }),
      // The website check only looks (GET/HEAD, certificate, public registry). Not for Personal.
      website: scope.kind === 'personal' ? null : createWebsiteCheck({ root, business, fetchImpl: webFetch, certInfo, expiry: domainExpiry, render: webRender, now: clock.now, logs }),
      quotes: createQuotes({ root, business, brain: () => services.brain, now: clock.now, logs }),
    };
    contexts.set(scope.id, c);
    return c;
  }
  dashboard = createDashboard({ accounts, workspaces, readerFor, reminders, approvals, contextFor, clock, logs, linear: monitor });
  /** What Claude gets after the fixed instructions: this workspace only, plus inherited facts. */
  function factsFor(ws) {
    const inherited = ws.parent?.memory.listFacts() ?? [];
    const shared = inherited.length
      ? `\n\nSaved memory for all of ${ws.parent.scope.label} (read only here; the memory tools can't change these):\n${inherited.map((f) => `- (${f.group}) ${f.text}`).join('\n')}`
      : '';
    const calendars = agenda.forScope(ws.scope.id).several()
      ? `\n\nCalendars they can ask about: ${workspaces.list().flatMap((w) => [`${w.id} (${w.name})`, ...w.projects.map((p) => `${w.id}/${p.id} (${p.name})`)]).join(', ')}. This window is ${ws.scope.id} (${ws.scope.label}).`
      : '';
    const connected = sources.promptFor(ws.scope.id);
    return `${ws.business.contextForPrompt()}\n\n${ws.memory.factsForPrompt()}${shared}${calendars}${connected ? `\n\n${connected}` : ''}`;
  }
  /**
   * The workspace a request came from. The page names it, so a second window that switches
   * can't redirect this one's saves. Unnamed: the one last picked. Unknown: null.
   */
  const scopeOf = (body) => workspaces.resolve(body?.scope || workspaces.active());
  /** A chat stays in the workspace it started in. Null if the request names a different one. */
  function pin(sessionId, scope) {
    const convo = sessions.get(sessionId);
    const meta = convo.meta;
    meta.scope ||= scope.id;
    if (meta.scope !== scope.id) return null;
    // A different Google account: the chat starts afresh, so nothing read from the old one carries over.
    const { stamp } = accounts.resolve(scope.id);
    if (meta.google && meta.google !== stamp) {
      convo.clear();
      for (const k of ['people', 'eventRefs', 'eventIds', 'nextEventRef', 'actionNotes']) delete meta[k];
      meta.conversationId = null;
      meta.pendingForget = null;
    }
    meta.google = stamp;
    return convo;
  }

  const leadProblem = (err) => ({ ok: false, kind: err.kind === 'paused' ? 'paused' : err.kind === 'key' ? 'key' : String(err.kind || '').startsWith('google') ? err.kind : 'claude' });
  const websiteHandlers = {
    'website/get': async (_body, ws) => [200, { ok: true, report: ws.website.last(), site: ws.business.site() }],
    'website/check': async (body, ws) => {
      if (typeof body.site === 'string' && body.site.trim()) ws.business.setSite(body.site);
      const out = await ws.website.check({ auto: body.auto === true });
      return [200, out];
    },
  };
  // ---- Feature 7: quotes. Saving to Google Drive is only ever an approval card.
  const quoteHandlers = {
    'quotes/list': async (_body, { quotes }) => [200, { ok: true, items: quotes.list(), template: quotes.template() }],
    'quotes/get': async (body, { quotes }) => { const q = quotes.get(body.id); return q ? [200, { ok: true, quote: q }] : [409, { ok: false, kind: 'gone' }]; },
    'quotes/template': async (body, { quotes }) => { const out = quotes.setTemplate(body.template); return [out.ok ? 200 : 500, out]; },
    'quotes/draft': async (body, { quotes }) => {
      if (!services.brain.ready) return [409, { ok: false, kind: 'key' }];
      try {
        const out = await quotes.draft({ customer: body.customer, email: body.email, job: body.job });
        return [out.ok ? 200 : 400, out];
      } catch (err) {
        logs.error('quotes', `draft failed (${err.kind || 'error'})`);
        return [502, { ok: false, kind: err.kind === 'paused' ? 'paused' : 'claude' }];
      }
    },
    'quotes/save': async (body, { quotes }) => { const out = quotes.update(String(body.id || ''), body.quote || {}); return [out.ok ? 200 : 409, out]; },
    'quotes/drive-text': async (body, { quotes }) => { const q = quotes.get(body.id); return q ? [200, { ok: true, text: quotes.text(q.id) }] : [409, { ok: false, kind: 'gone' }]; },
    'quotes/remove': async (body, { quotes }) => { const out = quotes.remove(String(body.id || '')); return [out.ok ? 200 : 409, out]; },
    'quotes/drive': async (body, { quotes, scope }) => {
      // Only a card: the Drive file is made by the approval executor after the owner's yes.
      const sessionId = String(body.sessionId || '');
      if (!sessionId) return [400, { ok: false, kind: 'bad' }];
      await accounts.identify(accounts.resolve(scope.id).id);
      const out = quotes.driveDraft(String(body.id || ''));
      if (!out.ok) return [409, out];
      if (!pin(sessionId, scope)) return [409, { ok: false, kind: 'scope' }];
      const made = approvals.propose(sessionId, { ...out.draft, scope: scope.id });
      if (made.busy) return [409, { ok: false, kind: 'busy' }];
      return [200, { ok: true, actions: made.views }];
    },
  };
  // ---- Feature 8: Delete everything, in every workspace. Only the data folder, only after the
  // owner's "are you sure" (the exact words below come from that card). Keys, settings, the spend
  // total and the list of workspaces stay.
  const privacyHandlers = {
    'privacy/delete-all': async (body) => {
      if (body.confirm !== 'delete everything') return [400, { ok: false, kind: 'confirm' }];
      if (!dataRoot) return [409, { ok: false, kind: 'no-folder' }];
      const out = deleteData(dataRoot);
      contexts.clear();
      accounts.cancel();
      for (const s of [profile, reminders, alerts]) s.reset();
      workspaces.save();
      sessions.clear();
      logs.event?.({ type: 'privacy', state: 'deleted-everything', files: out.deleted, failed: out.failed });
      return [out.failed ? 500 : 200, { ok: !out.failed, kind: out.failed ? 'partly' : undefined }];
    },
  };
  const leadHandlers = {
    'leads/list': async (_body, { leads }) => [200, { ok: true, ...leads.view() }],
    'leads/refresh': async (body, { leads }) => {
      if (!services.brain.ready) return [409, { ok: false, kind: 'key', ...leads.view() }];
      const out = await leads.refresh({ force: body.force === true });
      return [200, out];
    },
    'leads/draft': async (body, { leads }) => {
      try {
        const out = await leads.draft(String(body.id || ''));
        return [out.ok ? 200 : 409, out];
      } catch (err) {
        logs.error('leads', `draft failed (${err.kind || 'error'})`);
        return [502, leadProblem(err)];
      }
    },
    'leads/save': async (body, { leads }) => { const out = leads.saveDraft(String(body.id || ''), body.text); return [out.ok ? 200 : 409, out]; },
    'leads/dismiss': async (body, { leads, scope }) => {
      const id = String(body.id || '');
      const out = leads.dismiss(id);
      // The same email in the same mailbox, saved by another workspace or project, goes too. Matched
      // on the mailbox and the email's own id, never on who it is from or what it is called.
      if (out.ok) {
        const mailbox = mailboxOf(accounts, scope.id);
        for (const other of workspaces.list().flatMap((w) => [w.id, ...w.projects.map((x) => `${w.id}/${x.id}`)])) {
          const ctx = contextFor(other);
          if (other !== scope.id && ctx.scope.kind !== 'personal' && mailboxOf(accounts, other) === mailbox) ctx.leads.dismiss(id);
        }
      }
      return [out.ok ? 200 : 409, out];
    },
    'leads/send': async (body, { leads, scope }) => {
      // Puts the approval card up in this window, exactly like "reply to ..." by voice. Nothing is sent here.
      const target = leads.replyTarget(String(body.id || ''));
      if (!target) return [409, { ok: false, kind: 'gone' }];
      if (!target.address) return [409, { ok: false, kind: 'no-address' }];
      const sessionId = String(body.sessionId || '');
      if (!sessionId) return [400, { ok: false, kind: 'bad' }];
      const convo = pin(sessionId, scope);
      if (!convo) return [409, { ok: false, kind: 'scope' }];
      const meta = convo.meta;
      await accounts.identify(accounts.resolve(scope.id).id);
      const account = accounts.resolve(scope.id);
      if (target.viaForm) notePeople(meta, [{ address: target.address, name: target.name }]);
      const input = target.viaForm
        ? { reply_to_email_id: null, to: [target.address], subject: /^re:/i.test(target.subject) ? target.subject : `Re: ${target.subject}`, text: String(body.text || '') }
        : { reply_to_email_id: target.emailId, to: [], subject: null, text: String(body.text || '') };
      try {
        const out = await proposeEmailTool.run(input, {
          google: readerFor(scope.id, account.stamp), session: meta, now: clock.now,
          propose: ({ target, ...draft }) => approvals.propose(sessionId, { ...draft, scope: scope.id, account }),
        });
        const views = (out.events || []).filter((e) => e.type === 'action').map((e) => e.action);
        if (!views.length) return [409, { ok: false, kind: 'card', problem: String(out.result || '').slice(0, 300) }];
        return [200, { ok: true, actions: views }];
      } catch (err) {
        return [502, leadProblem(err)];
      }
    },
  };
  const businessApi = createBusinessApi({
    profile, envPath, logs, reload: () => reload(),
    voiceChoice,
    onKeysSaved: (saved) => {
      if (saved.includes('FISH_API_KEY')) alertSettings.set({ fishTested: '' });
      // Adding an ElevenLabs key while on the Mac voice chooses ElevenLabs, and that choice is saved.
      if (saved.includes('ELEVENLABS_API_KEY') && voiceChoice() === 'mac') { alertSettings.set({ voiceProvider: 'elevenlabs' }); forgetChecks(); }
    }, brain: () => services.brain, webFetch, webRender, helpUrl,
    config: () => services.config,
    checks: (ws) => (setupChecks === 'real' ? realChecks(ws?.scope.id) : (setupChecks && typeof setupChecks === 'object' ? setupChecks : FAKE_CHECKS)),
    features: { ...leadHandlers, ...websiteHandlers, ...quoteHandlers, ...privacyHandlers, ...businessFeatures },
  });

  function send(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  // Documents for the About page (PDFs) need more room than ordinary requests.
  const BIG_BODY = { '/api/business/about/draft': 24 * 1024 * 1024 };
  function readJson(req, max = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) { reject(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
        catch { reject(Object.assign(new Error('bad json'), { code: 400 })); }
      });
      req.on('error', reject);
    });
  }

  function serveStatic(req, res, urlPath) {
    const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { send(res, 404, { error: 'not found' }); return; }
    fs.readFile(file, (err, data) => {
      if (err) { send(res, 404, { error: 'not found' }); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(rel === 'index.html' ? withIdentity(data.toString('utf8')) : data);
    });
  }

  // ---- POST /api/chat: stream one reply as newline-delimited JSON events.
  async function chat(req, res, body) {
    const text = cutText(String(body.text || '').trim(), MAX_TEXT);
    if (!text) { send(res, 400, { error: 'empty' }); return; }
    const { brain } = services;
    if (!brain.ready) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ type: 'error', kind: 'key' }) + '\n');
      return;
    }

    const scope = scopeOf(body);
    if (!scope) { send(res, 400, { error: 'scope' }); return; }
    const convo = pin(body.sessionId, scope);
    if (!convo) { send(res, 409, { error: 'scope' }); return; }
    const meta = convo.meta;
    meta.turnNo = (meta.turnNo || 0) + 1;
    const ws = contextFor(scope.id);
    const { memory } = ws;
    // A plain yes or no as their very next message after "Forget this?": answered here, with no
    // Claude call (AC-20). Anything else, or a late answer, ends the card: a later "yes" to some
    // other question must never delete memory (BUG-32).
    const card = meta.pendingForget;
    const answer = card && cardOpen(meta) ? yesOrNo(text) : null;
    if (answer) { answerForgetLocally(res, convo, text, answer, body.forgetTicks); return; }
    meta.pendingForget = null;

    // Addresses they type themselves may be used (an address is never invented).
    notePeople(meta, addressesIn(text));
    // An approval card is up: their words are judged here, in code, never by Claude (AC-32).
    const before = [];      // card changes to show before Claude's reply
    const action = approvals.waitingFor(body.sessionId);
    if (action) {
      if (await answerCard(res, convo, body.sessionId, text, action, before, body.maybeEcho === true)) return;
    } else if (approvalAnswer(text, null) === 'yes' && approvals.takeTimedOut(body.sessionId)) {
      // "yes" just after a card timed out: say so, and let Claude set it up again if they want.
      await answerLocally(res, convo, text, async () => TIMED_OUT_LINE);
      return;
    } else {
      approvals.forgetTimedOut(body.sessionId);
    }
    // An alert on top of the screen ("done", "snooze", "yes" to the brief): judged here, in code.
    const alertKind = !action && body.alertKey ? alerts.showingKind(body.alertKey) : null;
    const alertSaid = alertKind ? alertAnswer(text, alertKind) : null;
    if (alertSaid) { await answerAlert(res, convo, text, String(body.alertKey), alertSaid); return; }
    // Monthly limit reached (AC-46): answered here, with no Claude call, and the page shows why.
    if (spend.blocked()) {
      await answerLocally(res, convo, text, async (emit) => { emit({ type: 'spend', view: spend.view() }); return PAUSED_REPLY; });
      return;
    }

    if (!meta.conversationId) meta.conversationId = memory.newConversationId();
    const saved = keep(() => memory.addTurn(meta.conversationId, { role: 'user', text }));   // saved on the Mac (AC-17)
    // What happened on a card since their last message (a click, a timeout) travels with this one.
    const notes = (meta.actionNotes || []).splice(0).map((n) => `(Note for the assistant, from the approval card: ${n})`);
    const replyId = convo.begin(text, [nowNote(), ...notes].join('\n'), saved);
    const messages = convo.toMessages();
    const abort = new AbortController();
    // Cards made during this reply. If the reply is stopped, the page may never have shown them,
    // so they are cancelled: only a card they have seen can be approved (BUG-58).
    const madeHere = [];
    const dropUnseen = () => {
      for (const id of madeHere) void approvals.decide(body.sessionId, id, 'cancel', { by: 'system', reason: 'interrupted' });
    };
    // The owner interrupted (the browser cancels its request): stop Claude too, so we don't pay for unspoken words.
    res.on('close', () => { if (!res.writableFinished) { abort.abort(); dropUnseen(); } });

    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const emit = (obj) => { if (!res.destroyed) res.write(JSON.stringify(obj) + '\n'); };
    emit({ type: 'start', replyId });
    if (card) emit({ type: 'memory', kind: 'expired', proposalId: card.id });   // the page closes the card
    for (const ev of before) emit(ev);
    const notice = memoryNotice(memory);
    if (notice) emit(notice);

    let written = '';
    // The account this reply reads from, and that any card it makes is tied to.
    await accounts.identify(accounts.resolve(scope.id).id);
    const account = accounts.resolve(scope.id);
    try {
      // AC-55: the model picked in the window, but only from the allow-list (never a free string).
      const model = MODEL_CHOICES.includes(body.model) ? body.model : services.config.model;
      // Tools run here on the Mac; what they changed or found is shown on the page (pill, card,
      // source, email list). A Google look-up first tells the page what it is checking, and
      // whether anything has been said yet this turn (if not, the page says "Let me check.", AC-4).
      // Another workspace's calendar was used: only a marker is kept of this reply.
      const combinedFrom = new Set();
      const combined = (labels, what) => {
        for (const l of labels) combinedFrom.add(l);
        const already = convo.markerOf(replyId);
        if (!already || !what) convo.seal(replyId, marker([...combinedFrom], what));
      };
      const sourceTools = sources.toolsFor(scope.id);
      // Linear was read in this reply: nothing from it may be saved to memory.
      let ticketsRead = false;
      const runTool = async (name, input) => {
        // Stopped: the rest of this reply's tool calls don't run (BUG-58).
        if (abort.signal.aborted) return { result: 'Stopped: The owner interrupted.', isError: true };
        const tool = findTool(name) || sourceTools.find((t) => t.definition.name === name);
        if (!tool) return { result: `There is no tool called ${name}.`, needsReply: true, isError: true };
        if (combinedFrom.size && COPIES.includes(name)) {
          return { result: 'Not done: another workspace’s calendar was read in this reply, and the app doesn’t copy that into notes, reminders or emails. Tell the owner: "Ask me that again as its own request."', needsReply: true, isError: true };
        }
        if (ticketsRead && ['remember', 'update_memory'].includes(name)) {
          return { result: 'Not saved: Linear was read in this reply, and ticket details are never copied into memory, because Linear keeps them up to date. If the owner asked you to remember something of their own, ask them to say it again as its own request.', needsReply: true, isError: true };
        }
        if (name.startsWith('linear_')) ticketsRead = true;
        if (tool.lookup) emit({ type: 'lookup', what: tool.lookup, quiet: !written.trim() });
        // Tools get the Google reader, a way to put up a card, and the Activity record to read:
        // never the writer, and never a way to approve.
        const out = await tool.run(input, {
          store: memory, session: meta, newId: () => `p${++proposalNo}`, google: readerFor(scope.id, account.stamp),
          reminders, now: clock.now, scope: scope.id, labelOf: (id) => workspaces.label(id),
          said: text, alertKey: body.alertKey || '', turn: meta.turnNo,
          agenda: agenda.forScope(scope.id), combined,
          propose: ({ target, ...draft }) => {
            // The card belongs to the calendar it changes: that account, its record and its name.
            const made = approvals.propose(body.sessionId, target?.foreign
              ? { ...draft, scope: target.scope, account: accounts.resolve(target.scope), elsewhere: target.label }
              : { ...draft, scope: scope.id, account });
            if (made.action) madeHere.push(made.action.id);
            return made;
          },
          // Only what was done in this workspace (older entries count as Personal).
          activity: { list: (o) => activity.list(o).filter((e) => (e.scope || DEFAULT_SCOPE) === scope.id) },
          business: { leads: ws.leads, website: ws.website },
          // Only a workspace with Linear connected has these tools at all.
          linear: scope.id === LINEAR_SCOPE ? roadmap : null,
          linearMonitor: scope.id === LINEAR_SCOPE ? monitor : null,
        });
        if (abort.signal.aborted) { dropUnseen(); return { result: 'Stopped: The owner interrupted.', isError: true }; }
        for (const ev of out.events || []) emit(ev);
        return out;
      };
      const result = await brain.reply({
        model,
        messages,
        signal: abort.signal,
        onText: (delta) => { written += delta; emit({ type: 'text', text: delta }); },
        facts: factsFor(ws),        // changes apply from the very next reply (AC-19)
        runTool,
        extraTools: sourceTools.map((t) => t.definition),
      });
      let said = result.text;
      if (result.stopReason === 'tool_limit') {
        // Safety cap (AC-47): Jarvis says plainly that it stopped; nothing carries on by itself.
        const piece = said && !/\s$/.test(said) ? ` ${CAP_LINE}` : CAP_LINE;
        said += piece;
        emit({ type: 'text', text: piece });
        logs.event?.({ type: 'safety-cap', calls: result.calls ?? null });
      }
      convo.written(replyId, said);
      emit({ type: 'done', stopReason: result.stopReason, model: result.model });
      // Per reply: how fast Claude started, and whether the prompt cache was used (AC-3).
      const u = result.usage || {};
      logs.claude?.({
        model: result.model, firstTextMs: result.firstTextMs ?? null,
        inputTokens: u.input_tokens ?? null, cacheReadTokens: u.cache_read_input_tokens ?? null,
        cacheWriteTokens: u.cache_creation_input_tokens ?? null, outputTokens: u.output_tokens ?? null,
      });
    } catch (err) {
      const kind = err.kind || classifyError(err);
      if (written) convo.written(replyId, written);
      else { convo.abandon(replyId); keep(() => memory.dropLastUserTurn(meta.conversationId)); }
      if (kind === 'paused') emit({ type: 'spend', view: spend.view() });   // the limit was reached just now
      if (kind !== 'aborted') {
        if (kind !== 'paused') logs.error('chat', err);
        emit({ type: 'error', kind });
      }
    }
    res.end();
  }

  /**
   * Their words while an approval card waits (AC-32), judged in code:
   *   clear yes        -> it runs, once, and Jarvis says the result (from code)
   *   "save as draft"  -> saved as a draft (email)
   *   clear no         -> Cancelled
   *   "hmm, maybe"     -> asked once: "Send it, or not?"; anything but a clear yes after that -> Cancelled
   *   anything else    -> goes to Claude; the card stays up (Claude may propose a changed card)
   * A bare "yes" after other talk might answer something else, so it is first asked about.
   * `maybeEcho`: the page heard one word that is how Jarvis's own words just ended (BUG-57).
   * Returns true when answered here. `before`: card changes to show if Claude answers instead.
   */
  async function answerCard(res, convo, sessionId, text, action, before, maybeEcho = false) {
    const k = KINDS[action.kind];
    // Jarvis's words about another calendar's card aren't kept either.
    const seal = action.elsewhere ? `(Answered an approval card for the ${action.elsewhere} calendar.)` : null;
    // A spoken one-word yes that is also the last word Jarvis just said may be its own voice
    // coming back (the page flags it): it is asked about, never taken as a yes (BUG-57).
    const heard = approvalAnswer(text, action.kind);
    const said = maybeEcho && (heard === 'yes' || heard === 'draft') ? 'unclear' : heard;
    const go = said === 'yes' || said === 'draft';
    if (go && (action.fresh || action.asked)) {
      await answerLocally(res, convo, text, async (emit) => {
        emit({ type: 'lookup', what: action.kind === 'email' ? 'send' : 'calendar-change', quiet: false });
        const running = approvals.decide(sessionId, action.id, said === 'draft' ? 'draft' : 'approve', { by: 'said', words: cutText(text, 200) });
        emit({ type: 'action', action: approvals.view(action) });   // "Sending…": locked at once
        const out = await running;
        if (out.stale) return out.view?.state === 'cancelled' ? TIMED_OUT_LINE : 'That card has already been answered.';
        emit({ type: 'action', action: out.view });
        if (action.failure === 'google-login') emit({ type: 'google', kind: 'login' });
        if (action.failure === 'google-permission') emit({ type: 'google', kind: 'permission' });
        return out.say;
      }, seal);
      return true;
    }
    if (go) {
      // Other things were said since the card came up: make sure this yes is meant for it.
      approvals.asked(action);
      await answerLocally(res, convo, text, async () => `Do you mean ${approvals.aboutText(action)}? ${k.ask}`, seal);
      return true;
    }
    if (action.asked || ((said === 'no' || said === 'unclear') && action.fresh)) {
      if (said === 'unclear' && !action.asked) {
        approvals.asked(action);
        await answerLocally(res, convo, text, async () => k.ask, seal);
        return true;
      }
      const reason = said === 'no' ? 'no' : said === 'unclear' ? 'unclear' : 'moved-on';
      const out = await approvals.decide(sessionId, action.id, 'cancel', { by: 'said', words: cutText(text, 200), reason });
      if (said === 'no' || said === 'unclear') {
        await answerLocally(res, convo, text, async (emit) => { emit({ type: 'action', action: out.view }); return out.say; }, seal);
        return true;
      }
      // After "Send it, or not?" they moved on to something else: Cancelled, and Claude answers them.
      before.push({ type: 'action', action: out.view });
      noteFor(sessionId, `The owner didn't give a clear yes, so the approval card for ${approvals.noted(action)} was cancelled and ${k.nothing}.`);
      return false;
    }
    approvals.stale(sessionId);
    return false;
  }

  /**
   * Their spoken answer to the alert on top (AC-43): dismiss or snooze it, or open the morning brief
   * ("yes" plays it: the brief is then this reply, so it is in the record like anything Jarvis says).
   */
  async function answerAlert(res, convo, text, key, said) {
    await answerLocally(res, convo, text, async (emit, sealAs) => {
      if (said === 'play' || said === 'show') {
        const out = await alerts.openBrief(said, convo.meta.scope);
        if (!out.ok) return 'That brief has already gone.';
        emit({ type: 'alert', kind: 'brief', view: out.view });
        if (said === 'play' && out.combined) sealAs(marker(out.combined));
        return said === 'play' ? out.say : 'Here it is.';
      }
      const out = alerts.act(key, said);
      emit({ type: 'alert', kind: 'acted', result: out });
      if (!out.ok) return 'That one has already gone.';
      if (said === 'complete') return 'Nice one, marked as done.';
      return said === 'snooze' ? out.say : 'OK, dismissed.';
    });
  }

  /**
   * A reply written here, not by Claude, recorded like any reply. `work(emit)` may show card
   * changes, and returns what Jarvis says.
   */
  async function answerLocally(res, convo, text, work, seal = null) {
    const meta = convo.meta;
    const { memory } = contextFor(meta.scope);
    if (!meta.conversationId) meta.conversationId = memory.newConversationId();
    const saved = keep(() => memory.addTurn(meta.conversationId, { role: 'user', text }));
    const replyId = convo.begin(text, nowNote(), saved);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const emit = (obj) => { if (!res.destroyed) res.write(JSON.stringify(obj) + '\n'); };
    emit({ type: 'start', replyId });
    if (seal) convo.seal(replyId, seal);
    let reply;
    try {
      reply = await work(emit, (m) => convo.seal(replyId, m));
    } catch (err) {
      logs.error('approval', err);
      reply = 'Something went wrong on my side, so I didn’t do it.';
    }
    convo.written(replyId, reply);
    emit({ type: 'text', text: reply });
    emit({ type: 'done', stopReason: 'end_turn', model: 'local' });
    res.end();
  }

  /**
   * The local answer to "Forget this?": no Claude call, but recorded like any reply.
   * `ticks` is what the page's card has ticked right now ({proposalId, factIds, passageIds}):
   * a spoken or typed yes does exactly what the Forget button would (BUG-44).
   */
  function answerForgetLocally(res, convo, text, answer, ticks) {
    const meta = convo.meta;
    const proposal = meta.pendingForget;
    let reply;
    let event;
    try {
      if (answer === 'yes') {
        const t = ticks && ticks.proposalId === proposal.id ? ticks : null;
        const strs = (a, n) => (Array.isArray(a) ? a.map((x) => String(x).slice(0, n)) : null);
        const out = forget(meta, proposal, strs(t?.factIds, 20) || proposal.factIds, strs(t?.passageIds, 80));
        reply = out.kept ? 'OK, I’ll keep it.' : 'Done, I’ve forgotten it. I won’t bring it up again.';
        event = { type: 'memory', kind: out.kept ? 'kept' : 'forgotten', proposalId: proposal.id };
      } else {
        meta.pendingForget = null;
        reply = 'OK, I’ll keep it.';
        event = { type: 'memory', kind: 'kept', proposalId: proposal.id };
      }
    } catch (err) {
      logs.error('memory', err.kind === 'save' ? err.message : 'could not forget');
      reply = 'I couldn’t change my memory just now. Your Mac may be low on space.';
      event = { type: 'memory', kind: 'failed' };
    }
    const { memory } = contextFor(meta.scope);
    if (!meta.conversationId) meta.conversationId = memory.newConversationId();
    const saved = keep(() => memory.addTurn(meta.conversationId, { role: 'user', text }));
    const replyId = convo.begin(text, nowNote(), saved);
    convo.written(replyId, reply);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
    for (const obj of [{ type: 'start', replyId }, event, { type: 'text', text: reply }, { type: 'done', stopReason: 'end_turn', model: 'local' }]) {
      res.write(JSON.stringify(obj) + '\n');
    }
    res.end();
  }

  // ---- POST /api/tts: premium voice audio (MP3), streamed as it arrives.
  /** Send one provider's audio to the page. `done` runs only when all of it was passed on. */
  async function sendSpeech(res, voice, label, text, done) {
    const abort = new AbortController();
    // The page stopping (an interruption) cancels the request to the voice service too.
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    const out = await voice.speak(text, abort.signal);
    if (!out.ok) {
      if (out.kind === 'paused') { send(res, 409, { kind: 'paused' }); return; }   // monthly limit (AC-46)
      if (out.kind !== 'aborted') {
        logs.error('tts', `${label} ${out.status || ''} ${out.kind}: ${out.detail || out.error || ''}`);
        send(res, 502, { kind: out.kind });
      }
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
    let bytes = 0;
    Readable.fromWeb(out.body)
      .on('data', (chunk) => { bytes += chunk.length; })
      .on('end', () => { if (bytes && !abort.signal.aborted) done?.(); })
      .on('error', (err) => { if (!abort.signal.aborted) logs.error('tts', `${label} stream broke: ${err.message}`); res.destroy(); })
      .pipe(res);
  }

  async function tts(req, res, body) {
    const text = cutText(String(body.text || '').trim(), MAX_TEXT);
    const choice = voiceChoice();
    const { voice } = services;
    if (choice === 'mac' || (choice === 'elevenlabs' && !voice.enabled)) { send(res, 409, { kind: 'off' }); return; }
    if (!text) { send(res, 400, { kind: 'empty' }); return; }
    await sendSpeech(res, voice, PROVIDER_LABELS[choice], text);
  }

  // ---- /api/voice/...: the Voice section of Settings. Keys are only ever reported as present.
  const voiceView = () => ({
    provider: voiceChoice(),
    elevenlabs: { hasKey: !!services.config.elevenKey },
    fish: {
      hasKey: !!services.config.fishKey, voiceId: alertSettings.get().fishVoiceId, model: alertSettings.get().fishModel, models: FISH_MODELS,
      tested: alertSettings.get().fishTested === fishFingerprint(),
    },
  });
  const forgetChecks = () => { services.checked = null; };

  async function voiceApi(name, req, res, body) {
    if (name === 'get') { send(res, 200, voiceView()); return; }
    if (name === 'fish') {
      const changes = {};
      if (typeof body.voiceId === 'string') changes.fishVoiceId = body.voiceId.trim();
      if (typeof body.model === 'string') changes.fishModel = body.model;
      const out = alertSettings.set(changes);
      forgetChecks();
      send(res, out.ok ? 200 : 400, { ok: out.ok, ...(out.field ? { field: out.field } : {}), ...voiceView() });
      return;
    }
    if (name === 'check') { send(res, 200, await services.voices.fish.check()); return; }
    // A short sentence with the saved Fish settings, whichever voice is selected.
    if (name === 'test') {
      const tried = fishFingerprint();
      await sendSpeech(res, services.voices.fish, PROVIDER_LABELS.fish, `Hi, I’m ${spokenName(assistantName())}. This is how I’ll sound.`,
        () => alertSettings.set({ fishTested: tried }));
      return;
    }
    if (name === 'select') {
      if (!VOICE_PROVIDERS.includes(body.provider)) { send(res, 400, { ok: false, kind: 'bad' }); return; }
      // Fish can be chosen once its key and voice are in and a test has played.
      if (body.provider === 'fish') {
        const kind = !services.config.fishKey ? 'key' : !alertSettings.get().fishVoiceId ? 'bad-voice'
          : alertSettings.get().fishTested !== fishFingerprint() ? 'untested' : '';
        if (kind) { send(res, 409, { ok: false, kind, ...voiceView() }); return; }
      }
      const out = alertSettings.set({ voiceProvider: body.provider });
      forgetChecks();
      send(res, out.ok ? 200 : 500, { ok: out.ok, ...voiceView() });
      return;
    }
    send(res, 404, { error: 'not found' });
  }

  async function handle(req, res) {
    // Jarvis's page is never shown inside a frame of another page, so no other website can trick a
    // click onto one of its buttons (for example Send on an approval card).
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      // Only this computer's own Jarvis page may use the server: blocks other websites from
      // quietly making paid requests through it.
      if (req.headers.host && !allowedHosts.has(req.headers.host)) { send(res, 403, { error: 'forbidden' }); return; }

      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) { serveStatic(req, res, url.pathname); return; }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        send(res, 200, { ok: true, app: 'jarvis', online: await isOnline() });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/status') {
        send(res, 200, await status(url.searchParams.get('recheck') === '1'));
        return;
      }

      if (req.method === 'POST') {
        const origin = req.headers.origin;
        const isJson = /^application\/json\b/i.test(req.headers['content-type'] || '');
        // Chrome always sends Origin on a POST, so a request without one isn't from Jarvis's page.
        if (!origin || !allowedOrigins.has(origin) || !isJson) { send(res, 403, { error: 'forbidden' }); return; }
        const body = await readJson(req, BIG_BODY[url.pathname]);
        switch (url.pathname) {
          case '/api/chat': await chat(req, res, body); return;
          case '/api/tts': await tts(req, res, body); return;
          case '/api/voice/get': case '/api/voice/fish': case '/api/voice/check': case '/api/voice/test': case '/api/voice/select':
            await voiceApi(url.pathname.slice('/api/voice/'.length), req, res, body); return;
          case '/api/spoken': {
            const convo = sessions.get(body.sessionId);
            const replyId = Number(body.replyId);
            // Saved where the chat started, whatever the request says.
            const { memory } = contextFor(convo.meta.scope);
            if (body.discard) {
              convo.abandon(replyId);
              keep(() => memory.dropLastUserTurn(convo.meta.conversationId));
              send(res, 200, { ok: true });
              return;
            }
            const said = cutText(body.text || '', 20000);
            const sealed = convo.markerOf(replyId);
            const ok = convo.spoken(replyId, said, !!body.interrupted);
            // Only what was actually said is saved (AC-7).
            if (ok && convo.meta.conversationId) {
              convo.savedAs(replyId, keep(() => memory.addTurn(convo.meta.conversationId, { role: 'assistant', text: sealed ?? said, interrupted: !sealed && !!body.interrupted })));
            }
            send(res, 200, { ok });
            return;
          }
          case '/api/event': {
            // Only known names are logged, never free text (AC-57 diagnostics).
            if (EVENT_TYPES.includes(body.type)) {
              const ms = body.ms;
              const timed = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms < 120000;
              logs.event?.(timed ? { type: body.type, ms: Math.round(ms) } : { type: body.type });
            }
            send(res, 200, { ok: true });
            return;
          }
          case '/api/warm': {
            // The owner has started talking: get the connections to Claude and the voice service
            // ready so the real requests don't wait for a fresh secure connection. Free lookups,
            // at most once every few seconds.
            if (Date.now() - lastWarm > 3000) {
              lastWarm = Date.now();
              services.brain.warm?.();
              services.voice.warm?.();
            }
            send(res, 200, { ok: true });
            return;
          }
          case '/api/google/check': {
            // "Check again" after signing in to Google (AC-30): one tiny read, nothing shown.
            try {
              const scope = scopeOf(body);
              if (!scope) { send(res, 400, { ok: false, kind: 'scope' }); return; }
              await readerFor(scope.id).call('calendar events list', { calendarId: 'primary', maxResults: 1, timeMin: new Date().toISOString(), fields: 'items(id)' });
              void alerts.refreshCalendar({ force: true });   // heads-ups can come again
              // Cards that failed on the login are "Ready again": they need a fresh approval.
              dashboard.agendaChanged();
              send(res, 200, { ok: true, actions: approvals.readyAgain(String(body.sessionId || '')) });
            } catch (err) {
              send(res, 200, { ok: false, kind: err.kind || 'google-error' });
            }
            return;
          }
          // ---- Google accounts, one workspace or project at a time (server/google-profiles.js)
          case '/api/google/status':
          case '/api/google/connect':
          case '/api/google/confirm':
          case '/api/google/cancel':
          case '/api/google/disconnect':
          case '/api/google/relink':
          case '/api/google/assign': {
            const scope = scopeOf(body);
            if (!scope) { send(res, 400, { ok: false, kind: 'scope' }); return; }
            const act = url.pathname.slice('/api/google/'.length);
            // Never swap a login while an approved change is being made with it.
            if (['confirm', 'disconnect', 'assign', 'relink'].includes(act) && approvals.anyRunning()) { send(res, 409, { ok: false, kind: 'busy-action' }); return; }
            const out = act === 'connect' ? accounts.begin(scope.id)
              : act === 'confirm' ? accounts.confirm(String(body.pending || ''))
                : act === 'cancel' ? accounts.cancel()
                  : act === 'disconnect' ? accounts.disconnect(scope.id)
                    : act === 'relink' ? accounts.relink()
                      : act === 'assign' ? accounts.assign(scope.id, String(body.profile || ''))
                        : { ok: true };
            if (['confirm', 'disconnect', 'assign', 'relink'].includes(act)) {
              approvals.dropStale();
              alerts.accountsChanged();
              dashboard.agendaChanged();
            }
            send(res, out.ok ? 200 : 409, { ...out, ...await accounts.view(scope.id) });
            return;
          }
          // ---- Connected sources (server/sources). The key only ever comes in; it is never sent back.
          case '/api/sources/status':
          case '/api/sources/connect':
          case '/api/sources/check':
          case '/api/sources/disconnect': {
            const scope = scopeOf(body);
            if (!scope) { send(res, 400, { ok: false, kind: 'scope' }); return; }
            const act = url.pathname.slice('/api/sources/'.length);
            const type = String(body.type || '');
            const out = act === 'connect' ? await sources.connect(scope.id, type, body.key)
              : act === 'check' ? await sources.check(scope.id, type)
                : act === 'disconnect' ? sources.disconnect(scope.id, type)
                  : { ok: true };
            // Disconnecting ends the watching. After connecting, the next tick takes the first (quiet) check.
            if (type === 'linear' && out.ok && act === 'disconnect') monitor.forget();
            send(res, out.ok ? 200 : 409, { ...out, source: sources.view(scope.id, type), ...(type === 'linear' && scope.id === LINEAR_SCOPE ? { monitoring: monitor.status() } : {}) });
            return;
          }
          // ---- The Roadmap tab: read and drawn by code, no Claude. Pins and links are the owner's own clicks.
          case '/api/linear/roadmap':
          case '/api/linear/pin':
          case '/api/linear/workstream':
          case '/api/linear/refresh':
          case '/api/linear/dismiss': {
            const scope = scopeOf(body);
            if (scope?.id !== LINEAR_SCOPE) { send(res, 409, { ok: false, kind: 'unavailable' }); return; }
            const out = await roadmapRequest(roadmap, url.pathname.slice('/api/linear/'.length), body, monitor);
            send(res, out.ok ? 200 : 409, out);
            return;
          }
          case '/api/action': {
            // A click on an approval card (AC-32). Only from Jarvis's own page (checked above),
            // only for this window's card, and only once: a second click finds it already running.
            const decision = ['approve', 'draft', 'retry', 'cancel'].includes(body.decision) ? body.decision : null;
            if (!decision) { send(res, 400, { kind: 'bad' }); return; }
            const out = await approvals.decide(String(body.sessionId || ''), String(body.actionId || ''), decision, { by: 'click' });
            if (out.stale) { send(res, 409, { kind: 'stale', action: out.view || null }); return; }
            const a = out.action;
            send(res, 200, { ok: true, action: out.view, say: out.say, google: a.failure === 'google-login' ? 'login' : a.failure === 'google-permission' ? 'permission' : null });
            return;
          }
          case '/api/activity/list': {
            // The Activity page (AC-35): read only.
            const rows = activity.list().slice(0, 1000).map((e) => ({ id: e.id, kind: e.kind, at: e.proposedAt, ...activityRow(e), card: e.card, context: workspaces.label(e.scope || DEFAULT_SCOPE) }));
            send(res, 200, { rows });
            return;
          }
          // ---- Step 4a: alerts, reminders and settings (all on this computer)
          case '/api/alerts/poll': {
            // The spend chip is kept up to date by the same regular ask.
            send(res, 200, { ...await alerts.poll(scopeOf(body)?.id), spend: spend.view() });
            return;
          }
          case '/api/alerts/act': {
            const act = ['complete', 'dismiss', 'snooze', 'join', 'gotit'].includes(body.action) ? body.action : null;
            if (!act) { send(res, 400, { kind: 'bad' }); return; }
            const out = alerts.act(String(body.key || '').slice(0, 200), act);
            send(res, out.ok ? 200 : 409, out);
            return;
          }
          case '/api/alerts/brief': {
            const act = ['play', 'show'].includes(body.action) ? body.action : null;
            if (!act) { send(res, 400, { kind: 'bad' }); return; }
            const out = await alerts.openBrief(act, scopeOf(body)?.id);
            send(res, out.ok ? 200 : 409, out);
            return;
          }
          // ---- Home and the Agenda page: no Claude, no Gmail (server/dashboard.js)
          case '/api/attention/dismiss-failed': {
            // Clears a card that didn't go through, from a window that isn't its own. Cancel only:
            // nothing here can approve or retry. Only for this workspace's own cards.
            const scope = scopeOf(body);
            if (!scope) { send(res, 400, { kind: 'scope' }); return; }
            const ok = approvals.dismissFailed(String(body.actionId || ''), scope.id);
            send(res, ok ? 200 : 409, ok ? { ok: true } : { kind: 'gone' });
            return;
          }
          case '/api/agenda':
          case '/api/attention': {
            const scope = scopeOf(body);
            if (!scope) { send(res, 400, { kind: 'scope' }); return; }
            const view = body.view === 'everything' ? 'everything' : 'workspace';
            send(res, 200, await dashboard[url.pathname.slice('/api/'.length)](scope.id, view, String(body.sessionId || '')));
            return;
          }
          case '/api/reminders/list': {
            send(res, 200, reminderLists());
            return;
          }
          case '/api/reminders/change': {
            // The Reminders page's Edit (AC-38): a day, a time and the text, checked like Claude's.
            const r = reminders.get(String(body.id || ''));
            if (!r || !isOpen(r)) { send(res, 409, { kind: 'gone' }); return; }
            const text = String(body.text ?? '').trim();
            if (!text) { send(res, 400, { kind: 'no-text' }); return; }
            // New words only (the time left as it was, even one that has passed): it stays as it is.
            const was = reminderView(r, clock.now());
            let dueAt = null;
            if (String(body.day || '') !== was.day || String(body.time || '') !== was.time) {
              const w = resolveWhen({ date: String(body.day || ''), time: String(body.time || '') }, clock.now());
              if (w.error) { send(res, 400, { kind: w.code || 'bad' }); return; }
              dueAt = w.at;
            }
            const out = reminders.change(r.id, { text, dueAt });
            send(res, 200, { ok: true, reminder: reminderView(out, clock.now()) });
            return;
          }
          case '/api/reminders/resolve':      // Done or Dismiss, for any unresolved one
          case '/api/reminders/reopen': {     // their Undo
            const id = String(body.id || '');
            const how = ['completed', 'dismissed'].includes(body.how) ? body.how : null;
            const out = url.pathname.endsWith('/reopen') ? reminders.reopen(id) : reminders.resolve(id, how);
            send(res, out ? 200 : 409, out ? { ok: true, reminder: reminderView(out, clock.now()) } : { kind: 'gone' });
            return;
          }
          case '/api/reminders/clear-history': {
            const ids = Array.isArray(body.ids) ? body.ids.slice(0, 5000) : [];
            send(res, 200, { ok: true, removed: reminders.clearHistory(ids) });
            return;
          }
          case '/api/reminders/delete':
          case '/api/reminders/undo': {
            const id = String(body.id || '');
            const out = url.pathname.endsWith('/undo') ? reminders.undoRemove(id) : reminders.remove(id);
            send(res, out ? 200 : 409, out ? { ok: true, reminder: reminderView(out, clock.now()) } : { kind: 'gone' });
            return;
          }
          case '/api/settings/get': {
            send(res, 200, { settings: alertSettings.get(), spend: spend.view(), testMode: clock.testMode, ...(clock.testMode ? { now: clock.now(), offsetMs: clock.offsetMs } : {}) });
            return;
          }
          case '/api/settings/set': {
            const changes = { ...(body.changes && typeof body.changes === 'object' ? body.changes : {}) };
            for (const k of ['voiceProvider', 'fishVoiceId', 'fishModel', 'fishTested']) delete changes[k];
            const out = alertSettings.set(changes);
            setIdentity(alertSettings.get());
            send(res, out.ok ? 200 : 400, { ...out, spend: spend.view() });
            return;
          }
          // ---- Step 4b: spending (all on this computer)
          case '/api/spend/get': {
            send(res, 200, { spend: spend.view() });
            return;
          }
          case '/api/spend/continue': {
            // "Continue this month anyway" (AC-46): only from their click on Jarvis's own page (checked above).
            const out = spend.continueAnyway();
            send(res, out.ok ? 200 : 409, { ...out, spend: spend.view() });
            return;
          }
          case '/api/test/spend': {
            // Test mode only (JARVIS_FAKE_BRAIN=1): pretend an amount was spent, to try the chip,
            // the 80% card and Paused. Refused otherwise.
            if (!clock.testMode) { send(res, 404, { error: 'not found' }); return; }
            const d = Number(body.dollars);
            if (!Number.isFinite(d) || d < 0 || d > 1000) { send(res, 400, { kind: 'bad' }); return; }
            spend.setTestDollars(d);
            send(res, 200, { ok: true, spend: spend.view() });
            return;
          }
          case '/api/test/clock': {
            // Test mode only (JARVIS_FAKE_BRAIN=1): move Jarvis's "now". Refused otherwise.
            if (!clock.testMode) { send(res, 404, { error: 'not found' }); return; }
            const before = clock.now();
            const ok = clock.set({ at: Number(body.at), addMs: Number(body.addMs), real: body.real === true });
            if (ok) { alerts.clockMoved(before); void alerts.refreshCalendar({ force: true }); }
            send(res, ok ? 200 : 400, { ok, now: clock.now(), offsetMs: clock.offsetMs });
            return;
          }
          case '/api/open-env': {
            send(res, 200, { ok: !!openEnv() });
            return;
          }
          case '/api/timing': {
            // Only real numbers count: a missing time (null) must not be logged as 0 ms (BUG-6).
            const ms = body.ms;
            if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms < 120000) {
              const entry = { ms: Math.round(ms), kind: String(body.kind || 'voice').slice(0, 20), voice: String(body.voice || '').slice(0, 20) };
              if (EARS.includes(body.ears)) entry.ears = body.ears;
              const conf = body.parts?.fluxEotConfidence;
              if (typeof conf === 'number' && conf >= 0 && conf <= 1) entry.fluxEotConfidence = Math.round(conf * 100) / 100;
              // Where the time went (AC-3): each part is kept only if it is a real number.
              for (const k of TIMING_PARTS) {
                const v = body.parts?.[k];
                if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 120000) entry[k] = Math.round(v);
              }
              logs.timing(entry);
            }
            send(res, 200, { ok: true });
            return;
          }
          case '/api/log': {
            logs.error(`browser:${String(body.where || '').slice(0, 40)}`, String(body.message || '').slice(0, 2000));
            send(res, 200, { ok: true });
            return;
          }
          case '/api/workspaces/get': {
            send(res, 200, { workspaces: workspaces.list(), active: workspaces.active() });
            return;
          }
          case '/api/workspaces/select': {
            // The window reloads after this, so an unapproved card there is cancelled first.
            const scope = workspaces.resolve(body.scope);
            if (!scope) { send(res, 400, { ok: false, kind: 'scope' }); return; }
            const card = approvals.waitingFor(body.sessionId);
            if (card) await approvals.decide(String(body.sessionId), card.id, 'cancel', { by: 'system', reason: 'switched' });
            const ok = workspaces.setActive(scope.id);
            send(res, ok ? 200 : 500, { ok, active: workspaces.active() });
            return;
          }
          case '/api/context/get':
          case '/api/context/save': {
            const scope = scopeOf(body);
            if (!scope) { send(res, 400, { ok: false, kind: 'scope' }); return; }
            const { business, parent } = contextFor(scope.id);
            if (url.pathname.endsWith('/save') && !business.setInstructions(body.instructions)) { send(res, 500, { ok: false, kind: 'save' }); return; }
            send(res, 200, { ok: true, label: scope.label, instructions: business.instructions(), inherited: parent?.business.instructions() ?? '', parent: parent?.scope.label ?? '' });
            return;
          }
          case '/api/profile/get': {
            send(res, 200, { ok: true, profile: profile.get(), fields: PROFILE_FIELDS });
            return;
          }
          case '/api/profile/save': {
            const out = profile.set(body.changes && typeof body.changes === 'object' ? body.changes : {});
            send(res, out.ok ? 200 : 500, out);
            return;
          }
          default: {
            const isMemory = url.pathname.startsWith('/api/memory/');
            if (!isMemory && !url.pathname.startsWith('/api/business/')) break;
            const scope = scopeOf(body);
            if (!scope) { send(res, 400, { ok: false, kind: 'scope' }); return; }
            // The Memory page (AC-19, AC-21): /api/memory/...
            if (isMemory) { handleMemoryApi(url.pathname, body, res, memoryApiFor(scope), send); return; }
            {
              const [code, out] = await businessApi(url.pathname.slice('/api/business/'.length), body, contextFor(scope.id));
              send(res, code, out);
              return;
            }
          }
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (err) {
      if (err.code === 400 || err.code === 413) { send(res, err.code, { error: 'bad request' }); return; }
      logs.error('server', err);
      if (!res.headersSent) send(res, 500, { error: 'server' });
      else res.end();
    }
  }

  /**
   * The Reminders page (AC-38): coming up, soonest first; missed while closed; and the history
   * (completed and dismissed, 90 days), most recently resolved first.
   */
  function reminderLists() {
    const t = clock.now();
    const all = reminders.all();
    const view = (r) => ({ ...reminderView(r, t), context: workspaces.label(r.scope) });
    const coming = all.filter((r) => ['pending', 'snoozed', 'showing'].includes(r.state)).sort((a, b) => a.dueAt - b.dueAt);
    const missed = all.filter((r) => r.state === 'missed').sort((a, b) => a.dueAt - b.dueAt);
    const history = all.filter(isResolved).sort((a, b) => (b.doneAt || b.dueAt) - (a.doneAt || a.dueAt));
    return { coming: coming.map(view), missed: missed.map(view), history: history.map(view) };
  }

  // WebSocket upgrades: only /api/listen (natural listening), from Jarvis's own page.
  handle.upgrade = listen.upgrade;
  // server/index.js reads the calendar every few minutes while Jarvis runs (meeting heads-ups).
  handle.alerts = alerts;
  handle.google = accounts;
  handle.reminders = reminders;     // tests
  handle.spend = spend;
  handle.linearMonitor = monitor;
  handle.workspaces = workspaces;
  return handle;
}
