// Jarvis main window: wires the orb, the screen, the voice layer and the conversation.

import { assistantName } from './identity.js';
import { HudEngine } from './orb.js';
import { shownStats, loadStats } from './hud-stats.js';
import { createStage } from './stage.js';
import { fillStatsCard } from './key-numbers.js';
import { createHome } from './home.js';
import { createAttentionPage } from './attention-page.js';
import { attentionList } from './attention.js';
import { createDashboardData } from './dashboard-data.js';
import { createAgendaView } from './agenda-view.js';
import { googleLine } from './context.js';
import { createStatsEditor } from './stats-editor.js';
import { createSettings } from './chat-mode.js';
import { createUI } from './ui.js';
import { createGoogleTab, googleStatus } from './google-tab.js';
import { createSourcesTab } from './sources-tab.js';
import { createRoadmapTab } from './roadmap-tab.js';
import { createConversation } from './conversation.js';
import { chooseVoice, createMouth, voiceFor, wantsFlux } from './voice/index.js';
import { createVoiceSettings } from './voice-settings.js';
import { browserEarSupported } from './voice/browser.js';
import { brain, getStatus, getHealth, logProblem, setModel, onMemoryEvent, onGoogleEvent, onActionEvent, setForgetTicks, memoryApi, checkGoogle, decideAction, activityList, onAlertEvent, setAlertTop, alertsApi, remindersApi, settingsApi, onSpendEvent, spendApi, dashboardApi, voiceApi } from './api.js';
import { chipLook, voicesNeedReload } from './spend-notes.js';
import { createMemoryPage } from './memory-page.js';
import { createActivityPage } from './activity-page.js';
import { createRemindersPage } from './reminders-page.js';
import { createSettingsPage } from './settings-page.js';
import { createAlertCards } from './alerts.js';
import { reminderNoteText } from './alert-notes.js';
import { modelMenu, MODEL_HINT, MODEL_KEY } from './models.js';
import { createSetup } from './setup.js';
import { createBusinessPage, bizPost, writeError } from './business-page.js';
import { createLeadsTab } from './leads-tab.js';
import { createWebsiteTab } from './website-tab.js';
import { createQuotesTab } from './quotes-tab.js';
import { createPrivacyTab } from './privacy-tab.js';
import { currentSessionId } from './api.js';
import { needsSetup } from './setup-steps.js';
import { createKeyHandler } from './keys.js';
import { setupWorkspacePicker } from './workspace-picker.js';
import { createInstructionsTab, createProfileTab } from './context-tabs.js';
import { getScope } from './scope.js';
import { onePageAtATime } from './pages.js';
import { setWorkspaceLabel } from './page-frame.js';

const $ = (id) => document.getElementById(id);
const settings = createSettings(window.localStorage);
const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => reducedQuery.matches;          // Reduce motion: the Mac's setting
const engine = HudEngine($('hud'));
const stage = createStage({ engine });
const dashboard = createDashboardData({
  reminders: () => remindersApi.list(), agenda: dashboardApi.agenda, attention: dashboardApi.attention,
  report: (line) => logProblem('dashboard', line),
});
const home = createHome({
  data: dashboard,
  scope: getScope,
  onOpen: (what, item) => {
    if (what === 'agenda') agendaView.show(true);
    else if (what === 'reminders') remindersPage.open();
    else if (what === 'attention') attentionPage.open();
    else openItem(item);
  },
  checkEnquiries: () => checkMail().then((problem) => { if (problem) ui.toast(problem); }),
});
const agendaView = createAgendaView({ data: dashboard, scope: getScope });
/** A card on screen. When one appears or ends, the dashboard is read again. */
const cardStates = new Map();
function showCard(view) {
  ui.actionCard(view);
  if (cardStates.get(view.id) === view.state) return;
  cardStates.set(view.id, view.state);
  void dashboard.refresh();
}
const EXAMPLES = ['What’s on my agenda today?', 'Check my important emails', 'Help me plan a calm morning'];

// Technical problems go to the log file on the Mac, never on screen.
window.addEventListener('error', (e) => logProblem('page', `${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => logProblem('promise', e.reason && (e.reason.stack || e.reason)));

let controller = null;
let voice = null;
let provider = null;
let fluxWanted = false;    // natural listening (Deepgram Flux) was chosen when the window opened

const ui = createUI({
  engine, stage,
  settings,
  onAction(action, arg) {
    if (!controller) return;
    if (action === 'talk') controller.toggleTalk();
    else if (action === 'retry') controller.retry();
    else if (action === 'wait') controller.keepWaiting();
    else if (action === 'example') controller.sendTyped(arg);
    else if (action === 'setup') openSetup(true);
    else if (action === 'check-connection') checkConnection();
    else if (action === 'open-conversation') memoryPage.open({ conversationId: arg });
    else if (action === 'google-check') checkGoogleAgain();
    else if (action === 'mac-voice') void useMacVoice();
    else if (action === 'google-open') businessPage.open('google');
    // Step 4b, the Paused notice (AC-46). Continuing past the limit always needs this second click.
    else if (action === 'spend-raise') settingsPage.open({ limit: true });
    // The question takes the Paused notice's place (one amber notice at a time), and Cancel puts it back.
    else if (action === 'spend-continue') { ui.clearBanner('spend-paused'); ui.banner('spend-confirm', lastSpend || {}); }
    else if (action === 'spend-confirm-cancel') { ui.clearBanner('spend-confirm'); if (lastSpend?.state === 'paused') ui.banner('spend-paused', lastSpend); }
    else if (action === 'spend-continue-yes') continueAnyway();
  },
});

// ---------------------------------------------------------------- calendar and email (Step 3a)
// The email list for "anything important?" (AC-25), and the Google login notice (AC-30).
onGoogleEvent((ev) => {
  if (ev.type === 'emails') ui.emailList(ev);
  else if (ev.type === 'google' && ev.kind === 'login') ui.banner('google-login', { account: ev.account });
  else if (ev.type === 'google' && ev.kind === 'permission') ui.banner('google-permission');
});
/** "Check again" on the Google notice: no restart needed, the next question just works. */
async function checkGoogleAgain() {
  const out = await checkGoogle();
  void showGoogle();
  if (out.ok) {
    ui.clearBanner('google-login'); ui.clearBanner('google-permission'); ui.toast('Google is connected again.');
    // A card that failed on the login is "Ready again": it needs a fresh approval (approval.html K).
    for (const v of out.actions || []) showCard(v);
  }
  else if (out.kind === 'google-login') ui.toast('Google’s still signed out.');
  else ui.toast('Google didn’t respond. Try again in a minute.');
}

// ---------------------------------------------------------------- approval cards (Steps 3b, 3c)
// The card comes with a reply; its buttons go straight to the server, which runs it once. Jarvis
// then says the result in the words the server chose.
onActionEvent((view) => showCard(view));
ui.onActionButton(async (actionId, decision) => {
  if (decision === 'google-signin') { ui.banner('google-login'); return; }
  if (decision === 'google-permission') { ui.banner('google-permission'); return; }
  const out = await decideAction(actionId, decision);
  if (out.error) {
    if (out.action) ui.actionCard(out.action);       // it had already been answered, or timed out
    // No answer from Jarvis's helper: it may or may not have run, so don't guess. Activity will show it.
    else ui.toast(`${assistantName()} didn’t answer, so I can’t tell yet whether that went through. The Activity page will show it.`);
    return;
  }
  showCard(out.action);
  if (out.google === 'login') ui.banner('google-login');
  if (out.google === 'permission') ui.banner('google-permission');
  if (out.say) controller?.sayLine(out.say);
});

// ---------------------------------------------------------------- Activity page (AC-35)
const activityPage = createActivityPage({ root: $('activity'), list: activityList });
$('activityBtn').addEventListener('click', () => activityPage.open());

// ---------------------------------------------------------------- reminders and alerts (Step 4a)
// Alert cards sit above Home; the server decides what is due and words them (server/alerts.js).
/** A reminder changed (a click or their voice): every place that shows reminders reads again. */
function remindersChanged() {
  void remindersPage.refresh();
  void dashboard.refresh();
  void alertCards.refresh();
}
const remindersPage = createRemindersPage({
  root: $('reminders'), api: remindersApi, onClose: () => { void dashboard.refresh(); },
  onChange: () => { void dashboard.refresh(); void alertCards.refresh(); },
});
const leadsTab = createLeadsTab({ sessionId: currentSessionId, onCards: (views) => views.forEach((v) => showCard(v)) });
// Business Edition: the Business page (About your business, Setup, and the business tabs).
const businessPage = createBusinessPage({
  root: $('business'),
  // Accounts, enquiries or the website may have changed in there.
  onClose: () => { void showGoogle(); void dashboard.refresh(); },
  tabs: [
    createInstructionsTab({ scope: getScope }),
    createProfileTab(),
    // "Send…" on a lead closes the page and shows the usual email approval card under Jarvis.
    leadsTab,
    createWebsiteTab(),
    createQuotesTab({ sessionId: currentSessionId, onCards: (views) => views.forEach((v) => showCard(v)) }),
    createGoogleTab({ scope: getScope }),
    createRoadmapTab({ scope: getScope }),
    createSourcesTab({ scope: getScope }),
    createPrivacyTab(),
  ],
});
// Feature 9: a small "Want help setting this up for your business?" link at the foot of the
// Business page. The address comes from business-edition.json; no address, no link.
bizPost('owner/get').then((out) => {
  const url = /^https:\/\//.test(out.helpUrl || '') ? out.helpUrl : '';
  businessPage.setHelpLink((sheet) => {
    const a = sheet.querySelector('.helplink');
    if (!a || !url) return;
    a.href = url;
    a.textContent = 'Want help setting this up for your business?';
    a.hidden = false;
  });
}).catch(() => { /* no link */ });
$('businessBtn').addEventListener('click', () => businessPage.open());

// Feature 6: the website check runs by itself when Jarvis opens (the server keeps it to about once
// a day). Only problems are mentioned, as one line in the transcript.
async function autoWebsiteCheck() {
  try {
    const out = await bizPost('website/check', { auto: true });
    if (out.ok && !out.reused && (out.bad || out.warn)) ui.note(`Website check: ${out.summary} Open Workspace, then Website, for what to do.`);
  } catch { /* the Website tab can still run it */ }
}
$('remindersBtn').addEventListener('click', () => remindersPage.open());
const alertCards = createAlertCards({
  notices: $('notices'),
  // Done, Dismiss and Snooze change what needs attention, and the Reminders page.
  api: { ...alertsApi, act: async (key, action) => { const out = await alertsApi.act(key, action); void dashboard.refresh(); void remindersPage.refresh(); return out; } }, controller: () => controller, settings, ui, stage,
  onSpend: (v) => showSpend(v), openSettings: () => settingsPage.open({ limit: true }),
});
setAlertTop(() => alertCards.topKey());
const settingsPage = createSettingsPage({
  voice: createVoiceSettings({
    api: voiceApi, onSelected: () => applyVoice(),
    busy: () => !!controller && (controller.inConversation || controller.busy),
  }),
  root: $('settings'), api: settingsApi, onChange: () => { void alertCards.refresh(); remindersPage.refresh(); },
  onSpend: (v) => showSpend(v), onClose: () => showSpend(lastSpend),
});
$('settingsBtn').addEventListener('click', () => settingsPage.open());
$('tuneBtn').addEventListener('click', () => settingsPage.open());

// ---------------------------------------------------------------- spending (Step 4b, AC-44 to AC-46)
// The chip in the top bar is always visible and opens Settings at Spending. At the monthly limit the
// presence says "Paused" and a notice explains why, with Raise the limit / Continue this month anyway.
// The server enforces the limit itself; this is what the owner sees.
let lastSpend = null;
let pausedAtLoad = false;  // the window chose the free voices because the limit was reached
let paidKeys = false;      // ElevenLabs or Deepgram is set up, so the voices differ when paused
let pausedNoticeUp = false;
$('spendChip').addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); settingsPage.open(); });
onSpendEvent((v) => showSpend(v));
function showSpend(v) {
  if (!v) return;
  lastSpend = v;
  const chip = chipLook(v);
  const b = $('spendChip');
  b.textContent = chip.text;
  b.className = `spendchip ${chip.cls}`.trim();
  b.setAttribute('aria-label', `Spending this month: ${chip.text}. Opens Settings.`);
  const paused = v.state === 'paused';
  ui.setPaused(paused);
  // Shown once when paused (not redrawn by every regular ask), gone once paid requests are allowed.
  if (paused && !pausedNoticeUp) ui.banner('spend-paused', v);
  else if (!paused && pausedNoticeUp) { ui.clearBanner('spend-paused'); ui.clearBanner('spend-confirm'); }
  pausedNoticeUp = paused;
  // Voices are picked when the window opens: change them by reloading, but only when nothing is going on.
  if (voicesNeedReload({ pausedAtLoad, paidKeys, view: v }) && controller && !controller.busy && !controller.inConversation
    && !attentionPage.visible && !settingsPage.visible && !businessPage.visible && !setup.visible && !memoryPage.visible && !activityPage.visible && !remindersPage.visible && !statsEditor.visible) location.reload();
}
async function continueAnyway() {
  const out = await spendApi.continue();
  ui.clearBanner('spend-confirm');
  if (out.error && !out.spend) { ui.toast(`${assistantName()} didn’t answer. Try again in a moment.`); return; }
  showSpend(out.spend);
  if (!out.error) ui.toast('OK. I’ll carry on until the month ends.');
}
onAlertEvent((ev) => {
  if (ev.type === 'reminder') { ui.reminderNote(reminderNoteText(ev), ev.kind === 'cancelled' ? null : () => remindersPage.open()); remindersChanged(); }
  else if (ev.type === 'alert') {
    alertCards.fromReply(ev);
    if (ev.kind === 'acted') { void remindersPage.refresh(); void dashboard.refresh(); }   // answered by voice
  }
});

// ---------------------------------------------------------------- memory (Step 2, AC-15 to AC-22)
const memoryPage = createMemoryPage({ root: $('memory'), api: memoryApi });
$('memoryBtn').addEventListener('click', () => memoryPage.open());

// ---------------------------------------------------------------- Attention
let claudeWord = '';         // the status check's word, for the one item only the window knows about
let switchTo = null;         // set once the workspace menus are ready
const GOTO_KEY = 'jarvis.goto';

/** "Check mail now": the one thing on Home or Attention that reads email and may cost money. */
async function checkMail() {
  const out = await bizPost('leads/refresh', { force: true }).catch(() => null);
  if (out?.ok) return '';
  if (!out) return MAIL_PROBLEMS.server;
  if (['key', 'paused', 'claude', 'unreadable'].includes(out.kind)) return writeError(out.kind);
  return MAIL_PROBLEMS[out.kind] || MAIL_PROBLEMS.other;
}
const MAIL_PROBLEMS = {
  'google-login': 'I couldn’t check your mail: the Google sign-in has expired. Reconnect it in Workspace, then Google.',
  'google-permission': 'I couldn’t check your mail: Google hasn’t given permission to read it. Reconnect and tick every box.',
  'google-missing': 'I couldn’t check your mail: Google isn’t set up yet.',
  server: `${assistantName()} didn’t answer. Try again in a moment.`,
  other: 'I couldn’t check your mail just now. Try again in a minute.',
};

/** Why switching workspace must wait: a card here would be left behind, unanswerable. */
function switchBlocked() {
  const card = $('actionCard');
  return !card.hidden && ['waiting', 'running'].includes(card.dataset.state) ? `Answer the approval in ${assistantName()}’s panel first: switching would leave it behind.` : '';
}

/** Go to where one thing is dealt with. Something of another workspace's is only listed, never acted on. */
function openItem(item) {
  if (item.type === 'reminder') remindersPage.open();
  else if (item.type === 'approval') { if (!item.mine || !ui.reviewCard(item.ref)) attentionPage.open(); }
  else if (!item.here) attentionPage.open();
  else if (item.type === 'linear') { if (item.url) window.open(item.url, '_blank', 'noopener'); else businessPage.open('roadmap'); }
  else if (item.type === 'claude') openSetup(true);
  else if (item.type === 'signin') businessPage.open('google');
  else if (item.type === 'website') businessPage.open('website');
  else { leadsTab.show(item.ref); businessPage.open('leads'); }
}

async function onAttention(name, item) {
  if (name === 'review') return ui.reviewCard(item.ref) ? '' : 'That card isn’t on screen any more.';
  if (name === 'open') { openItem(item); return ''; }
  if (name === 'switch') {
    if (switchBlocked()) return switchBlocked();
    // Only ever from this press. After the reload, the window opens where the thing is dealt with.
    sessionStorage.setItem(GOTO_KEY, JSON.stringify({ scope: item.scope, type: item.type, ref: item.ref }));
    await switchTo?.(item.scope);
    return '';
  }
  let out;
  if (name === 'done' || name === 'snooze') {
    out = name === 'done' ? await remindersApi.resolve(item.ref, 'completed') : await alertsApi.act(`rem|${item.ref}`, 'snooze');
    void alertCards.refresh();
    void remindersPage.refresh();
  } else if (name === 'not-enquiry') out = await bizPost('leads/dismiss', { id: item.ref });
  else if (name === 'dismiss-failed') out = await dashboardApi.dismissFailed(item.ref);
  else if (name === 'dismiss-linear') out = await bizLinear('dismiss', { scope: item.scope, issueId: item.ref });
  await dashboard.refresh();
  return out && !out.error && out.ok !== false ? '' : 'That didn’t work. It may already have been dealt with.';
}

const bizLinear = async (name, body) => (await fetch(`/api/linear/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();

/** After "Switch to …": finish the journey in the workspace just opened. */
function arrive(scope) {
  let goto = null;
  try { goto = JSON.parse(sessionStorage.getItem(GOTO_KEY)); sessionStorage.removeItem(GOTO_KEY); } catch { /* nothing to do */ }
  if (!goto || goto.scope !== scope) return;
  if (['enquiry', 'signin', 'website'].includes(goto.type)) openItem({ ...goto, here: true });
  else attentionPage.open();
}

const attentionPage = createAttentionPage({
  root: $('attention'), data: dashboard, claude: () => claudeWord, act: onAttention, check: checkMail, blocked: switchBlocked,
});
$('attentionBtn').addEventListener('click', () => attentionPage.open());
// The sidebar's count is the same list Home and the page show.
function countAttention() {
  const { attention } = dashboard.get();
  const n = attention ? attentionList(attention, claudeWord).length : 0;
  $('attCount').textContent = String(n);
  $('attCount').hidden = !n;
}
dashboard.on(countAttention);

// ---------------------------------------------------------------- one secondary page at a time
const NAV = { attention: 'attentionBtn', memory: 'memoryBtn', activity: 'activityBtn', reminders: 'remindersBtn', settings: 'settingsBtn', business: 'businessBtn' };
const pages = onePageAtATime({ attention: attentionPage, memory: memoryPage, activity: activityPage, reminders: remindersPage, settings: settingsPage, business: businessPage }, { doc: document });
// The sidebar marks where you are: the open page, else Agenda or Home.
function markNav() {
  const open = pages.openName();
  const current = open ? NAV[open] : $('agendaView').hidden ? 'homeBtn' : 'agendaBtn';
  for (const id of ['homeBtn', 'agendaBtn', ...Object.values(NAV)]) {
    if (id === current) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
}
const navWatch = new MutationObserver(markNav);
for (const id of Object.keys(NAV)) navWatch.observe($(id), { attributes: true, attributeFilter: ['hidden'] });

const FORGOT = 'Done, I’ve forgotten it. I won’t bring it up again.';
const KEPT = 'OK, I’ll keep it.';

async function undoSave(changeId) {
  const out = await memoryApi.undo(changeId);
  if (!out.error) ui.memoryUndone(changeId);
}

// Events that arrive with a reply: saved / updated / undone notes, the "Forget this?" card,
// and which past conversation an answer came from.
const FORGET_CARD_MS = 2 * 60 * 1000;   // the same as the server's: the card then no longer counts
setForgetTicks(() => ui.forgetSelection());
onMemoryEvent((ev) => {
  if (ev.type === 'memory') {
    if (ev.kind === 'undone') ui.memoryUndone(ev.changeId);
    else if (ev.kind === 'forgotten' || ev.kind === 'kept' || ev.kind === 'expired') ui.closeForgetCard(ev.proposalId);
    else if (ev.kind === 'unreadable') ui.banner('memory-unreadable', { file: ev.file, blocked: ev.blocked });
    else ui.memoryNote(ev, undoSave);
  } else if (ev.type === 'forget') {
    setTimeout(() => ui.closeForgetCard(ev.proposalId), FORGET_CARD_MS);
    ui.forgetCard(ev, {
      async onForget(proposalId, factIds, passageIds) {
        const out = await memoryApi.forget(proposalId, 'forget', factIds, passageIds);
        ui.closeForgetCard(proposalId);
        if (out.error === 'stale') return;           // the card had already ended; nothing changed
        // Nothing ticked: nothing was deleted, so say so plainly.
        controller?.sayLine(out.error ? 'I couldn’t change my memory just now. Your Mac may be low on space.' : (out.kept ? KEPT : FORGOT));
      },
      async onKeep(proposalId) {
        const out = await memoryApi.forget(proposalId, 'keep');
        ui.closeForgetCard(proposalId);
        if (out.error !== 'stale') controller?.sayLine(KEPT);
      },
    });
  } else if (ev.type === 'source') {
    ui.memorySource(ev.conversation);
  }
});

// ---------------------------------------------------------------- setup and start
const setup = createSetup({
  settings,
  onDone(status) {
    // A premium voice key added during setup means a different voice provider: start fresh.
    if (provider && voiceFor(status) !== provider) { location.reload(); return; }
    // The same for a natural listening key added (or fixed) during setup.
    if (provider && wantsFlux(status) !== fluxWanted) { location.reload(); return; }
    ui.welcome(EXAMPLES);
  },
});

async function openSetup(recheck) {
  try {
    const status = await getStatus(recheck);
    await setup.show(status);
  } catch {
    showStopped(true);
  }
}

/** Switch to the saved voice without reloading, so what is on screen stays. */
async function applyVoice() {
  if (!voice || !controller) return;
  let status;
  try { status = await getStatus(); } catch { return; }   // the connection monitor reports this
  const next = voiceFor(status);
  ui.clearBanner('voice-out');
  if (next !== provider) {
    voice.mouth = createMouth(next);
    voice.mouth.prime();
    provider = voice.provider = next;
    controller.setMouth(voice.mouth);
    ui.setInterruptBy(voice.mouth.echoCancelled ? 'voice' : 'key');
  }
  paidKeys = !!status.voice?.paidKeys;
  warnIfFishBroken(status);
}

/** The owner's click on a voice error: the Mac voice is saved as the choice until they change it. */
async function useMacVoice() {
  const out = await voiceApi.select('mac');
  if (out.error) { ui.toast(`${assistantName()} didn’t answer. Try again in a moment.`); return; }
  await applyVoice();
  ui.toast('Now using the Mac voice. You can switch back in Settings, under Voice.');
}

/** Fish stays selected when it isn't working: say so, and offer the Mac voice. */
function warnIfFishBroken(status) {
  if (provider === 'fish' && status.voice.status !== 'ok') ui.banner('voice-out', { provider: 'fish', kind: status.voice.status });
}

function startConversationEngine(status) {
  fluxWanted = wantsFlux(status);
  // If natural listening fails, Chrome's takes over and a short notice says so.
  // (At the monthly limit the Paused notice already says why, so no second notice then.)
  voice = chooseVoice(status, { onEarsFallback: (kind) => { if (kind !== 'flux-paused') ui.banner('ears-fallback', { key: kind === 'flux-key' }); } });
  provider = voice.provider;
  controller = createConversation({
    ui,
    mic: voice.mic,
    ear: voice.ear,
    mouth: voice.mouth,
    brain: { ...brain, timing: (ms, kind, parts) => brain.timing(ms, kind, provider, parts) },
    clock: { now: () => performance.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) },
    settings,
  });
  ui.setInterruptBy(voice.mouth.echoCancelled ? 'voice' : 'key');
  warnIfFishBroken(status);
  setInterval(() => controller.tick(performance.now()), 30);
  if (!browserEarSupported && !fluxWanted) ui.banner('no-voice-in');
}

// ---------------------------------------------------------------- talking-model menu (AC-55)
function setupModelMenu(envModel) {
  const sel = $('modelSel');
  const { selected, options } = modelMenu(settings.get(MODEL_KEY, ''), envModel);
  sel.textContent = '';
  const hint = document.createElement('option');
  hint.disabled = true;
  hint.textContent = MODEL_HINT;                     // shown at the top of the open menu
  sel.appendChild(hint);
  for (const m of options) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.label;
    sel.appendChild(o);
  }
  sel.value = selected;
  setModel(selected);
  let byPointer = false;
  sel.addEventListener('pointerdown', () => { byPointer = true; });
  sel.addEventListener('change', () => {
    settings.set(MODEL_KEY, sel.value);              // remembered after a restart
    setModel(sel.value);                             // used from his next sentence
    if (byPointer) sel.blur();                       // so Space goes back to Talk / interrupt
    byPointer = false;
  });
}

/** The account used here, in the top bar and on Home. */
async function showGoogle() {
  const status = await googleStatus(getScope()).catch(() => null);
  $('googleChip').textContent = googleLine(status);
}

async function start() {
  // First, so everything asked from here on names the right workspace.
  const workspace = await setupWorkspacePicker({
    workspaceSel: $('workspaceSel'), projectSel: $('projectSel'), projectPick: $('projectPick'),
    onProblem: () => ui.toast(`${assistantName()} couldn’t switch just now. Try again.`),
  });
  home.start();                       // after the menus: it needs to know the workspace
  dashboard.start();
  if (workspace) {
    switchTo = workspace.switchTo;
    setWorkspaceLabel(workspace.label);
    businessPage.setContext(workspace);
    if (workspace.kind !== 'personal') setTimeout(autoWebsiteCheck, 4000);
    arrive(workspace.id);
  }
  void showGoogle();
  let status;
  try {
    status = await getStatus(false);
  } catch {
    status = { claude: 'unreachable', voice: { premium: false, status: 'missing' } };
  }
  home.setOwner(status.owner?.name);
  ui.setClaude(status.claude);
  home.setClaude(status.claude);
  claudeWord = status.claude;
  countAttention();
  attentionPage.refresh();
  setupModelMenu(status.model);
  pausedAtLoad = status.spend?.state === 'paused';
  paidKeys = !!status.voice?.paidKeys;
  startConversationEngine(status);
  showSpend(status.spend);
  if (needsSetup(status, { setupDone: settings.setupDone })) await setup.show(status);
  else ui.welcome(EXAMPLES);
  checkConnection();
  alertCards.start();
}

// ---------------------------------------------------------------- controls
// The view toggle changes only what Home shows. Jarvis stays in the workspace in the top bar, and
// the choice is never saved: a reload or another workspace starts on "Workspace".
for (const b of document.querySelectorAll('.viewtoggle button')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('.viewtoggle button')) x.setAttribute('aria-pressed', String(x === b));
    $('viewWord').textContent = `${b.textContent} view`;
    dashboard.setView(b.dataset.view);
  });
}
$('googleChip').addEventListener('click', () => businessPage.open('google'));
const showHome = (agenda) => { pages.closeAll(); agendaView.show(agenda); markNav(); };
$('homeBtn').addEventListener('click', () => { showHome(false); $('home').scrollTop = 0; });
$('agendaBtn').addEventListener('click', () => showHome(true));
$('homeAgendaOpen').addEventListener('click', () => showHome(true));
const clockNow = () => { $('clock').textContent = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
clockNow();
setInterval(clockNow, 1000);

// The numbers on the card: only the owner's own typing, kept in this browser's storage on the Mac.
const statsEditor = createStatsEditor({ settings, onChange: (shown) => fillStatsCard($('cardBox'), shown) });
$('statsBtn').addEventListener('click', (e) => {
  // Closing the editor gives focus back to whatever had it. After a mouse click that must not be Edit,
  // or Space would open the editor again instead of talking. With the keyboard (detail 0) it must.
  if (e.detail > 0) e.currentTarget.blur();
  statsEditor.open();
});

$('talk').addEventListener('click', () => { voice?.mouth.prime(); controller?.toggleTalk(); });

$('voiceBtn').addEventListener('click', () => {
  settings.muted = !settings.muted;      // remembered after a restart (AC-10)
  ui.clearBanner('voice-out');
  ui.showVoiceChip();
  ui.refresh();
});

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('input');
  voice?.mouth.prime();
  // If sending isn't possible (offline), the text stays in the box (errors.html 4).
  if (controller && controller.sendTyped(input.value)) {
    input.value = '';
    input.blur();   // so Space interrupts Jarvis straight away instead of typing a space (AC-6)
  }
});

// Keyboard (design-notes.md, Accessibility): Space talk/end/interrupt, Esc stop, C chat panel, / type.
const keys = createKeyHandler({
  doc: document,
  blocked: () => setup.visible || attentionPage.visible || memoryPage.visible || activityPage.visible || statsEditor.visible || remindersPage.visible || settingsPage.visible || businessPage.visible || !$('stopped').hidden,
  controller: () => controller,
  ui,
  prime: () => voice?.mouth.prime(),
});
document.addEventListener('keydown', keys.keydown);
document.addEventListener('keyup', keys.keyup);

// ---------------------------------------------------------------- connection (AC-52) and "Jarvis has stopped"
let serverMisses = 0;
let wasOffline = false;
function showStopped(v) {
  if (v) statsEditor.close();                        // it would cover the message; its numbers are already saved
  $('hudRoot').inert = v;                            // nothing behind the message can be pressed or reopened
  $('stopped').hidden = !v;
}

async function checkConnection() {
  try {
    const h = await getHealth();
    serverMisses = 0;
    if (!$('stopped').hidden) { showStopped(false); location.reload(); return; }
    const off = !h.online || navigator.onLine === false;
    if (off !== wasOffline) {
      wasOffline = off;
      ui.setOffline(off);
      controller?.setOffline(off);
      if (!off) ui.toast('Back online.');
    }
  } catch {
    // Two misses in a row: the Jarvis helper on the Mac isn't running.
    if (++serverMisses >= 2) { showStopped(true); controller?.setOffline(true); }
  }
}
setInterval(checkConnection, 5000);
window.addEventListener('online', checkConnection);
window.addEventListener('offline', checkConnection);

// ---------------------------------------------------------------- the drawing loop (the only one)
// If drawing averages more than this over 90 frames, the orb gets lighter (fewer particles).
const FRAME_BUDGET_MS = 9;
let last = performance.now(), orbLevel = 0, outLevel = 0, inLevel = 0, cost = 0, frames = 0, lightened = 0;

/** Levels rise fast and fall more slowly, so the light follows speech without flickering. */
const follow = (level, target, dt) => level + (target - level) * (1 - Math.exp(-dt * (target > level ? 22 : 7)));

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
  if (document.hidden) return;                       // nothing to see: draw nothing
  const speaking = !!voice && !!controller && controller.state === 'speaking';
  // The orb follows Jarvis's real voice, never the microphone (AC-12). A muted reply gets a soft
  // movement of the orb with no sound (process-map.md, flow 2); the OUT trace only shows real sound.
  const out = speaking ? voice.mouth.level(now) : 0;
  const soft = speaking && settings.muted && !out ? 0.35 * Math.abs(Math.sin(now / 180)) : 0;
  outLevel = follow(outLevel, out, dt);
  orbLevel = follow(orbLevel, out || soft, dt);
  inLevel = follow(inLevel, voice && controller && controller.inConversation ? voice.mic.level() : 0, dt);
  const t0 = performance.now();
  engine.draw(dt, { orb: orbLevel, out: outLevel, inn: inLevel }, reduced());
  cost += performance.now() - t0;
  if (++frames >= 90) {
    if (cost / frames > FRAME_BUDGET_MS && lightened < 3) { engine.lighten(); lightened++; }
    cost = 0; frames = 0;
  }
}

fillStatsCard($('cardBox'), shownStats(loadStats(settings)));
stage.layout();
requestAnimationFrame(loop);
start();
