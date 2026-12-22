// What the owner sees of Jarvis: the state and its plain-English line, Talk button, transcript,
// the panel (open or rail), approval cards, notices and toasts. Wording comes from docs/design-notes.md
// and docs/wireframes/errors.html.

import { assistantName } from './identity.js';
import { contextName } from './page-frame.js';
import { MODES, nextMode } from './chat-mode.js';
import { lookFor } from './orb.js';
import { memoryNoteText, sourceText, forgetAlsoText, dayLabel, BLOCKED_MEMORY_TEXT } from './memory-notes.js';
import { actionNoteText, footerText } from './action-notes.js';

const $ = (id) => document.getElementById(id);

// [label, plain-English line] for each state (design-notes.md, "Presence labels").
export const NAMES = {
  idle:      ['Idle', 'Ready when you are'],
  listening: ['Listening', 'Go ahead, I’m listening'],
  thinking:  ['Thinking', 'Working on it'],
  speaking:  ['Speaking', 'Talk over me any time to interrupt'],
  approval:  ['Waiting for your approval', 'Check the card, then Approve or Cancel'],
  offline:   ['Offline', 'I can’t reach my brain right now. Reminders still work.'],
  problem:   ['Something went wrong', 'I couldn’t get an answer'],
  paused:    ['Paused', 'Monthly limit reached. Reminders still work.'],
};

// The Thinking line while a Google look-up runs (design-notes.md, "Presence labels").
export const LOOKUP_LABELS = { calendar: 'Checking your calendar', linear: 'Checking Linear', email: 'Searching your email', send: 'Sending your email', 'calendar-change': 'Updating your calendar' };

// How long a finished card (Done, Cancelled) stays under the orb before it tidies itself away.
// The transcript and the Activity page keep the result.
export const RESULT_SHOWN_MS = 10000;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// ---- Notice texts (errors.html). Each: { text, steps?, buttons: [[label, action]], amber? }
/** Why the Fish voice didn't speak, in plain words. */
export function fishProblem(kind) {
  return {
    key: 'Fish Audio didn’t accept the key, or there is none.',
    missing: 'The Fish Audio key is missing.',
    invalid: 'Fish Audio didn’t accept the key.',
    allowance: 'Fish Audio says there is no credit, or a spending limit on the key has been reached.',
    'bad-voice': 'Fish Audio couldn’t find the voice ID.',
    'no-voice': 'There is no Fish Audio voice ID yet.',
    busy: 'Fish Audio is taking too many requests at once.',
    offline: 'Fish Audio couldn’t be reached.',
    unreachable: 'Fish Audio couldn’t be reached.',
  }[kind] || 'The Fish Audio voice stopped working.';
}

function noticeContent(kind, data = {}) {
  switch (kind) {
    case 'mic-blocked': return {
      text: 'I can’t hear you: the microphone is blocked. You can still type below. To let me listen:',
      steps: [
        'Click the small icon at the left of the web address (it looks like two sliders).',
        'Next to Microphone, choose Allow, then reload the page (Cmd + R).',
        'Still blocked? Apple menu → System Settings → Privacy & Security → Microphone → turn on Google Chrome, then reopen Chrome.',
      ],
      buttons: [['Check again', 'talk']], amber: true };
    case 'no-mic': return {
      text: 'I can’t find a microphone. If you use headphones with a mic, check they’re plugged in or connected. Otherwise, check Apple menu → System Settings → Sound → Input. You can still type below.',
      buttons: [['Check again', 'talk']], amber: true };
    case 'no-voice-in': return {
      text: 'Talking to me needs Google Chrome. Open this page in Chrome to talk; typing works here.',
      buttons: [], amber: true };
    case 'offline': return {
      text: 'You’re offline. I can’t reach my brain without the internet. I’ll reconnect by myself as soon as the internet is back.',
      buttons: [] };
    case 'slow': return {
      who: `${assistantName()}`, text: 'This is taking longer than usual. The service seems slow right now.',
      buttons: [['Try again', 'retry'], ['Keep waiting', 'wait']] };
    case 'error': return {
      who: `${assistantName()}`,
      text: data.repeated ? 'Claude seems to be having trouble. Try again in a few minutes.'
        : 'Sorry, I couldn’t get an answer just now. Claude’s service had a problem on its side. Nothing was lost.',
      buttons: [['Try again', 'retry']] };
    case 'limit': return {
      who: `${assistantName()}`,
      text: 'Your monthly spend limit in the Anthropic Console has been reached, so I can’t answer right now. To carry on, raise the limit in the Console (Settings, then Spend limits).',
      buttons: [['Dismiss', 'dismiss']], amber: true };
    // Step 4b (AC-46): the monthly limit is reached; data is the server's spending view.
    case 'spend-paused': return {
      title: 'Monthly limit reached.',
      text: data.notice || 'I’ve paused anything that costs money. Reminders, Memory and Activity still work.',
      buttons: [['Raise the limit', 'spend-raise'], ['Continue this month anyway', 'spend-continue']], amber: true };
    case 'spend-confirm': return {
      title: 'Continue this month anyway?',
      text: `I’ll carry on for the rest of ${data.month || 'this month'}, even past your limit. On ${data.resetsOn || 'the 1st'} the count starts again at $0 and the limit applies again. Your limit in the Anthropic Console, if you set one, still applies.`,
      buttons: [['Continue anyway', 'spend-continue-yes'], ['Cancel', 'spend-confirm-cancel']], amber: true };
    case 'voice-out': if (data.provider === 'fish') return {
      amber: true,
      text: `${fishProblem(data.kind)} I’m replying in text. No other voice service is used unless you choose one.`,
      buttons: [['Use Mac voice', 'mac-voice'], ['Try Fish again', 'dismiss']] };
    return {
      text: data.allowance
        ? 'My premium voice has used up this month’s allowance, so I’m replying in text. It comes back when the allowance resets; upgrading the voice plan is up to you.'
        : 'My voice isn’t working right now, so I’m replying in text. The voice service didn’t respond.',
      buttons: [['Try voice again', 'dismiss']] };
    case 'ears-fallback': return {
      // Natural listening (Deepgram Flux) failed; Chrome's listening has taken over.
      text: data.key
        ? 'My natural listening key didn’t work, so I’ve switched to Chrome’s listening. You can keep talking. To fix the key, open setup.'
        : 'My natural listening isn’t working right now, so I’ve switched to Chrome’s listening. You can keep talking. If your Deepgram credit has run out, add some in your Deepgram account.',
      buttons: data.key ? [['Fix the key', 'setup'], ['Dismiss', 'dismiss']] : [['Dismiss', 'dismiss']] };
    case 'memory-unreadable': return {
      // The facts file couldn't be read, so it was put aside rather than written over (BUG-39).
      text: data.blocked
        ? BLOCKED_MEMORY_TEXT
        : `I couldn’t read my memory file, so I’ve started a fresh one. Nothing was deleted: the old file is in the jarvis folder, under data → memory → ${data.file || 'facts.unreadable…'}.`,
      buttons: [['Dismiss', 'dismiss']], amber: true };
    case 'google-login': return {
      // Signing in is done per workspace, on the Google tab (AC-30).
      title: 'Google sign-in needed',
      text: `I can’t see ${data.account ? `the ${data.account} calendar or email` : 'the calendar or email for this workspace'} until you sign in to Google again. Everything else keeps working. ${data.account ? `Switch to ${data.account}, open Google settings` : 'Open Google settings'} and click Reconnect.`,
      buttons: [['Open Google settings', 'google-open'], ['Check again', 'google-check'], ['Dismiss', 'dismiss']], amber: true };
    case 'google-permission': return {
      title: 'Google permission needed',
      text: `Google hasn’t given ${assistantName()} permission to do that, so nothing was sent or changed. Open Google settings, click Reconnect, and tick every box Google shows. Then ask me again.`,
      buttons: [['Open Google settings', 'google-open'], ['Check again', 'google-check'], ['Dismiss', 'dismiss']], amber: true };
    case 'voice-in': return {
      text: 'I couldn’t hear that. The listening service had a problem. Try again, or type your message.',
      buttons: [['Try again', 'talk']] };
    default: return { text: 'Something went wrong.', buttons: [['Dismiss', 'dismiss']] };
  }
}

/**
 * @param engine  the orb (orb.js)
 * @param stage   sizes its canvas (stage.js)
 */
export function createUI({ engine, stage, settings, onAction }) {
  const body = document.body;
  const tx = $('tx');
  const notices = new Map();
  let mode = settings.chatMode;
  let state = 'idle';
  let inConversation = false;
  let offline = false;
  let micProblem = '';       // 'blocked' | 'none' | 'unsupported'
  let tempCaption = null;    // collapsed and muted: the reply's words are shown beside the rail
  let claude = null;         // the Claude key check, for the top bar
  let liveEl = null;
  let interruptBy = 'key';   // 'key' (free voice: Space or Talk) or 'voice' (premium: talk over it), AC-6
  let paused = false;        // the monthly spending limit is reached (Step 4b): presence says "Paused"

  // ---------------------------------------------------------------- state and labels
  function render() {
    // A card waiting for his answer shows on the presence when Jarvis isn't busy (design-notes:
    // Thinking and Speaking show as normal, then it returns to Waiting for your approval).
    const resting = state === 'idle' || state === 'listening';
    const shown = approvalUp() && resting ? 'approval' : paused && resting ? 'paused' : state;
    const [name, defSub] = NAMES[shown] || NAMES.idle;
    $('sName').textContent = name;
    let sub = (shown === 'approval' || shown === 'paused' ? '' : render.sub) || defSub;
    // AC-6: say plainly how to interrupt. The free voice can't hear the owner while it speaks.
    if (!render.sub && state === 'speaking' && interruptBy === 'key') sub = 'Press Space or click Talk to interrupt';
    if (!render.sub && settings.muted && shown !== 'approval' && shown !== 'paused' && resting) sub = 'Voice muted: I’ll reply in text';
    $('sSub').textContent = sub;
    body.setAttribute('data-state', shown);
    engine.setState(lookFor(shown));

    const talk = $('talk');
    const on = inConversation;
    talk.disabled = offline;
    // While Jarvis speaks, the button (and Space) interrupts it and listens: it reads "Talk".
    const interrupting = state === 'speaking' && !settings.muted;
    talk.textContent = offline ? 'Talk' : interrupting ? 'Talk' : (on ? 'End' : (micProblem ? 'Mic off' : 'Talk'));
    talk.setAttribute('aria-label', interrupting ? `Interrupt ${assistantName()} and talk` : on ? 'End conversation' : `Talk to ${assistantName()}`);
    $('hint').textContent = offline ? 'Talking and typing come back when you’re online'
      : micProblem === 'blocked' ? 'Microphone blocked · typing still works'
      : micProblem === 'none' ? 'No microphone · typing still works'
      : micProblem === 'unsupported' ? 'Talking needs Chrome · typing still works'
      : interrupting ? (on ? 'Space interrupt · Esc end · C panel' : 'Space interrupt · C panel · / type')
      : (on ? 'Esc end · C panel · / type' : 'Space talk · C panel · / type');
    const inp = $('input');
    inp.disabled = offline;
    inp.placeholder = offline ? 'Waiting for the internet…' : 'Type a message…';
  }

  // ---------------------------------------------------------------- the panel: open or rail (AC-54)
  function setMode(m, { focusInput = false, remember = true } = {}) {
    if (!MODES.includes(m)) return;
    mode = m;
    if (remember) settings.chatMode = m;
    body.setAttribute('data-chat', m);
    const toggle = $('panelBtn');
    toggle.textContent = m === 'open' ? 'Collapse' : 'Expand';
    toggle.setAttribute('aria-expanded', String(m === 'open'));
    if (m === 'open') { $('openDot').hidden = true; endCaption(); scrollDown(); }
    stage.layout();
    if (focusInput && m === 'open') setTimeout(() => { if (!$('input').disabled) $('input').focus(); }, 80);
  }
  /** Something needs their answer: the panel opens so it can't be missed. Their choice is kept. */
  function needsAnswer() { if (mode !== 'open') setMode('open', { remember: false }); }
  function endCaption() { tempCaption = null; body.classList.remove('captioning'); }

  // ---------------------------------------------------------------- memory notes (AC-16, AC-18, AC-20)
  const memNotes = new Map();   // changeId -> the transcript note and its pill copy
  let pillTimer = null;
  let pendingSource = null;     // a past conversation the reply being written comes from
  const heldNotes = [];         // memory notes waiting for the reply line to finish
  function flushNotes() {
    if (!heldNotes.length) return;
    for (const n of heldNotes.splice(0)) tx.appendChild(n);
    scrollDown();
  }
  /** The note in the transcript; in Caption or Hidden also a pill under the orb for 6 s. */
  function memNote(ev, onUndo) {
    const text = memoryNoteText(ev);
    const build = () => {
      const n = el('div', 'mem' + (ev.kind === 'failed' ? ' failed' : ''));
      n.appendChild(el('span', 't', text));
      if (onUndo && ev.changeId) {
        const b = el('button', 'btn xs', 'Undo');
        b.type = 'button';
        b.addEventListener('click', () => onUndo(ev.changeId));
        n.appendChild(b);
      }
      return n;
    };
    const note = build();
    // During a reply the note waits for Jarvis's line to finish, so it sits under the answer.
    if (state === 'thinking' || state === 'speaking') heldNotes.push(note);
    else { tx.appendChild(note); scrollDown(); }
    announce(text);
    const pill = $('memPill');
    if (mode !== 'open') {
      pill.textContent = '';
      pill.appendChild(build());
      pill.hidden = false;
      pill.dataset.change = ev.changeId || '';
      clearTimeout(pillTimer);
      pillTimer = setTimeout(() => { pill.hidden = true; }, 6000);
    }
    if (ev.changeId) memNotes.set(ev.changeId, note);
  }
  /** "Reminder set · Call Mum · today 16:00 · Change" in the transcript (alerts.html 1). */
  function reminderNote(text, onChange) {
    const n = el('div', 'mem');
    n.appendChild(el('span', 't', text));
    if (onChange) {
      const b = el('button', 'btn xs', 'Change');
      b.type = 'button';
      b.addEventListener('click', (e) => { if (e.detail > 0) b.blur(); onChange(); });
      n.appendChild(b);
    }
    if (state === 'thinking' || state === 'speaking') heldNotes.push(n);
    else { tx.appendChild(n); scrollDown(); }
    announce(text);
  }

  /** Undone (by the Undo button or "don't remember that"): the note now says "Not saved". */
  function memUndone(changeId) {
    const pill = $('memPill');
    const notes = [memNotes.get(changeId), pill.dataset.change === changeId ? pill.firstChild : null];
    for (const n of notes.filter(Boolean)) {
      n.classList.add('undone');
      n.querySelector('.t').textContent = 'Not saved';
      n.querySelector('button')?.remove();
    }
    memNotes.delete(changeId);
  }

  /**
   * "Forget this?" (memory.html 10): lists exactly what will go, the saved facts and the
   * passages of past conversations in full (BUG-31). Several items: each has a tick box.
   * Passages that mention the subject start ticked; "Also nearby?" ones start unticked (BUG-44).
   * Forget / Keep, or say "yes": a spoken yes uses the same ticks (forgetSelection).
   */
  let forgetPick = null;   // () => what the open card has ticked right now
  function forgetCard(ev, { onForget, onKeep }) {
    needsAnswer();
    const card = $('card');
    card.textContent = '';
    card.className = 'approval ticks forget';
    card.setAttribute('aria-label', 'Forget this');
    card.dataset.proposal = ev.proposalId;
    card.appendChild(el('h3', '', 'Forget this?'));
    if (contextName()) card.appendChild(el('p', 'awhere', `Workspace: ${contextName()}`));
    const list = el('div', 'fbody');      // scrolls when long, so Forget and Keep are always in reach
    card.appendChild(list);
    const passages = ev.passages || [];
    const nearby = ev.nearby || [];
    const withBoxes = ev.facts.length + passages.length > 1 || nearby.length > 0;
    const boxes = [];
    const tick = (row, kind, id, on) => {
      if (!withBoxes) return;
      const box = el('input');
      box.type = 'checkbox'; box.checked = on; box.value = id; box.dataset.kind = kind;
      boxes.push(box);
      row.appendChild(box);
    };
    const passageList = (list, ticked) => {
      const box = el('div', 'flist');
      for (const p of list) {
        const row = el('label', 'frow');
        tick(row, 'passage', p.id, ticked);
        const body = el('div', 'fpass');
        body.appendChild(el('div', 'small dim', dayLabel(p.startedAt)));
        for (const line of p.lines) body.appendChild(el('div', 'small', `${line.role === 'user' ? 'You' : `${assistantName()}`}: ${line.text}`));
        row.appendChild(body);
        box.appendChild(row);
      }
      return box;
    };
    if (ev.facts.length) {
      const facts = el('div', 'flist');
      for (const f of ev.facts) {
        const row = el('label', 'frow');
        tick(row, 'fact', f.id, true);
        row.appendChild(el('span', '', f.text));
        facts.appendChild(row);
      }
      list.appendChild(facts);
    }
    const also = forgetAlsoText(ev.conversations);
    if (also) list.appendChild(el('div', 'small dim', also));
    if (passages.length) list.appendChild(passageList(passages, true));
    if (nearby.length) {
      list.appendChild(el('div', 'small dim fnearby', 'Also nearby? Tick any you want gone too.'));
      list.appendChild(passageList(nearby, false));
    }
    const picked = (kind) => boxes.filter((b) => b.dataset.kind === kind && b.checked).map((b) => b.value);
    forgetPick = () => ({
      proposalId: ev.proposalId,
      factIds: withBoxes ? picked('fact') : ev.facts.map((f) => f.id),
      passageIds: withBoxes ? picked('passage') : passages.map((p) => p.id),
    });
    const row = el('div', 'btns');
    const yes = el('button', 'btn primary', 'Forget');
    const no = el('button', 'btn', 'Keep');
    yes.type = 'button'; no.type = 'button';
    yes.addEventListener('click', () => {
      const pick = forgetPick();
      onForget(ev.proposalId, pick.factIds, pick.passageIds);
    });
    no.addEventListener('click', () => onKeep(ev.proposalId));
    row.append(yes, no, el('span', 'small dim', 'Or say “yes”'));
    card.appendChild(row);
    card.hidden = false;
    stage.layout();
  }
  /** What the open "Forget this?" card has ticked right now, or null when none is open. */
  function forgetSelection() {
    return !$('card').hidden && $('card').dataset.proposal && forgetPick ? forgetPick() : null;
  }
  function closeForgetCard(proposalId) {
    const card = $('card');
    if (card.hidden || (proposalId && card.dataset.proposal !== proposalId)) return;
    card.hidden = true;
    card.textContent = '';
    delete card.dataset.proposal;
    forgetPick = null;
    stage.layout();
  }

  // ---------------------------------------------------------------- approval cards (Steps 3b, 3c, AC-31 to AC-33)
  // The card sits under the orb in every chat mode (approval.html). It shows exactly what the
  // server says will happen; the page never changes the details. Buttons lock on the first click.
  let shownAction = null;             // the view on the card now
  let replacedView = null;            // the card the shown one replaced (one collapsed line)
  let onActionButton = null;          // (actionId, decision) => void, set by the app
  let actionTick = null, actionHide = null;
  const actionSeen = new Map();       // id -> last state shown (so each change gets one note)
  function approvalUp() { return !!shownAction && shownAction.state === 'waiting'; }

  /** The one-line note in the transcript (design-notes "Chat panel"), after the reply line. */
  function actionNote(text) {
    const n = el('div', 'sys anote-line', text);
    if (state === 'thinking' || state === 'speaking') heldNotes.push(n);
    else { tx.appendChild(n); scrollDown(); }
  }

  /** Show a card, or a change to it (Sending…, Done, Cancelled…). */
  function showAction(view) {
    const before = actionSeen.get(view.id) ?? null;
    const note = actionNoteText(view, before);
    actionSeen.set(view.id, view.state);
    if (note) actionNote(note);
    if (view.state === 'replaced') {
      replacedView = view;
      if (shownAction?.id === view.id) shownAction = null;
      return;                          // the new card comes next and carries the collapsed line
    }
    // A late update for a card no longer on screen only gets its transcript note.
    if (shownAction && shownAction.id !== view.id && view.state !== 'waiting' && view.state !== 'running') return;
    if (view.state === 'waiting' && !view.replaces) replacedView = null;
    shownAction = view;
    // A new question, or a card that now needs a decision again: the panel opens.
    if (view.state !== before && ['waiting', 'failed', 'unknown'].includes(view.state)) needsAnswer();
    drawAction();
    if (view.state === 'waiting') announce(`${view.title} ${view.status}. Check the card, then Approve or Cancel.`);
    else if (view.state !== 'running') announce(`${view.status}. ${view.note || ''}`);
  }

  function drawAction() {
    const view = shownAction;
    const card = $('actionCard');
    clearInterval(actionTick); clearTimeout(actionHide);
    card.textContent = '';
    card.dataset.state = view.state;
    card.dataset.action = view.id;
    if (view.replaces && replacedView && view.state === 'waiting') {
      const old = el('div', 'areplaced small');
      old.append(el('span', 'dim', `${replacedView.title} · ${replacedView.summary}`), el('span', '', ' · Replaced by the updated version below'));
      card.appendChild(old);
    }
    const head = el('div', 'ahead');
    head.append(el('h3', '', view.title), el('span', `tag astatus s-${view.state}`, view.status));
    card.appendChild(head);
    const body = el('div', 'abody-wrap');          // scrolls when long, so the buttons stay in reach
    const dl = el('dl', 'alines');
    for (const l of view.lines) {
      dl.appendChild(el('dt', '', l.label));
      const dd = el('dd', l.warn ? 'warn' : '');
      dd.appendChild(el('span', '', l.value));
      if (l.changed) dd.appendChild(el('span', 'tag changed', 'Changed'));
      if (l.note) dd.appendChild(el('div', 'small dim', l.note));
      dl.appendChild(dd);
    }
    body.appendChild(dl);
    if (view.text != null) {
      // The whole email, exactly as it will be sent: never cut short; long text scrolls here.
      const pre = el('pre', 'atext', view.text);
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', view.kind === 'drive-save' ? 'The full quote text' : 'The full email text');
      body.appendChild(pre);
    }
    card.appendChild(body);
    // Whose this is, on one line: a card's height is precious, the details above need it.
    const whose = [view.context && `Workspace: ${contextName(view.context)}`, view.account && `Google account: ${view.account}`].filter(Boolean).join(' · ');
    if (whose) card.appendChild(el('p', 'awhere', whose));
    if (view.note) card.appendChild(el('p', 'anote', view.note));
    const row = el('div', 'btns');
    for (const [label, decision, primary] of view.buttons) {
      const b = el('button', primary ? 'btn primary' : 'btn', label);
      b.type = 'button';
      b.dataset.decision = decision;
      b.addEventListener('click', (e) => {
        if (e.detail > 0) b.blur();                 // so a later Space talks instead of pressing it again
        if (decision === 'google-signin' || decision === 'google-permission') { onActionButton?.(view.id, decision); return; }
        // Locked at once: a double click can only run it once (the server checks too).
        for (const x of row.querySelectorAll('button')) x.disabled = true;
        const working = view.working?.[decision];
        if (working) { const st = card.querySelector('.astatus'); st.textContent = working; st.className = 'tag astatus s-running'; }
        card.querySelector('.afoot')?.remove();
        clearInterval(actionTick);
        onActionButton?.(view.id, decision);
      });
      row.appendChild(b);
    }
    if (view.link) {
      const a = el('a', 'btn', view.link.label);
      a.href = view.link.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      row.appendChild(a);
    }
    if (view.state === 'unknown') {
      const b = el('button', 'btn', 'Dismiss');
      b.type = 'button';
      b.addEventListener('click', () => hideAction(view.id));
      row.appendChild(b);
    }
    if (row.childElementCount) card.appendChild(row);
    if (view.state === 'waiting') {
      // Quiet text, not a ticking alarm: "Cancels itself in 4:51".
      const foot = el('div', 'small dim afoot');
      foot.setAttribute('aria-hidden', 'true');
      const deadline = Date.now() + (view.remainingMs ?? 0);
      const tick = () => {
        const left = deadline - Date.now();
        if (left <= 0) { clearInterval(actionTick); timedOut(view); return; }
        foot.textContent = footerText(view, left);
      };
      tick();
      actionTick = setInterval(tick, 1000);
      card.appendChild(foot);
    }
    if (view.state === 'done' || view.state === 'cancelled') actionHide = setTimeout(() => hideAction(view.id), RESULT_SHOWN_MS);
    card.hidden = false;
    stage.layout();
    render();
  }

  /** No answer for 5 minutes: Cancelled, silently (the server has cancelled it too). */
  function timedOut(view) {
    const nothing = { email: 'nothing was sent', 'event-add': 'nothing was added', 'event-move': 'nothing was changed', 'event-remove': 'nothing was removed', 'drive-save': 'nothing was saved' }[view.kind];
    showAction({ ...view, state: 'cancelled', status: 'Cancelled', note: `No answer for 5 minutes, so ${nothing}.`, buttons: [], link: null });
  }

  function hideAction(id) {
    const card = $('actionCard');
    if (shownAction && id && shownAction.id !== id) return;
    clearInterval(actionTick); clearTimeout(actionHide);
    shownAction = null; replacedView = null;
    card.hidden = true;
    card.textContent = '';
    stage.layout();
    render();
  }

  /**
   * AC-25: the important emails in full in the chat (sender, subject, time), under the answer.
   * With the chat not open, the Open button gets its small dot (design-notes, chat panel modes).
   */
  function emailList(ev) {
    const items = ev.items || [];
    if (!items.length) return;
    const box = el('div', 'emails');
    box.appendChild(el('div', 'small dim', `Important unread email · last 24 hours · ${items.length}${ev.more ? ' newest' : ''}`));
    for (const it of items) {
      const row = el('div', 'erow');
      row.appendChild(el('span', 'efrom', it.from));
      row.appendChild(el('span', 'esubj', it.subject));
      row.appendChild(el('span', 'ewhen small dim', it.when));
      box.appendChild(row);
    }
    if (state === 'thinking' || state === 'speaking') heldNotes.push(box);
    else { tx.appendChild(box); scrollDown(); }
    if (mode !== 'open') $('openDot').hidden = false;
  }

  // ---------------------------------------------------------------- transcript and caption
  function scrollDown() { tx.scrollTop = tx.scrollHeight; }
  function setCaption(who, text, live) {
    $('capWho').textContent = who === 'you' ? 'You' : (who === 'jarvis' ? `${assistantName()}` : 'Note');
    const c = $('capText');
    c.textContent = text;
    c.className = 'line' + (live ? ' live' : '');
    fitLine();
  }
  /** A long caption scrolls, with the newest words in view. */
  function fitLine() {
    const c = $('capText');
    const more = c.scrollHeight > c.clientHeight + 1;
    c.classList.toggle('more', more);
    if (more) c.scrollTop = c.scrollHeight;
  }
  function announce(text) { $('srLive').textContent = text; }
  function clearWelcome() { const w = tx.querySelector('.welcome'); if (w) w.remove(); }

  function userBubble(text, live) {
    clearWelcome();
    const e = el('div', live ? 'you live' : 'you');
    e.appendChild(el('span', 't', text));
    tx.appendChild(e); scrollDown();
    return e;
  }

  const api = {
    get mode() { return mode; },
    setInterruptBy(how) { interruptBy = how; render(); },

    // ---- used by the conversation controller
    setState(name, sub, { inConversation: conv } = {}) {
      state = name;
      if (name !== 'thinking' && name !== 'speaking') flushNotes();
      render.sub = sub || '';
      if (conv !== undefined) inConversation = conv;
      render();
      if (tempCaption && (name === 'idle' || name === 'listening')) {
        const t = tempCaption;
        setTimeout(() => { if (tempCaption === t) endCaption(); }, 6000);
      }
    },
    liveUser(text) {
      if (text == null) { if (liveEl) { liveEl.remove(); liveEl = null; } return; }
      if (!liveEl) liveEl = userBubble(text, true);
      else { liveEl.querySelector('.t').textContent = text; scrollDown(); }
      setCaption('you', text, true);
    },
    userLine(text) {
      if (liveEl) { liveEl.remove(); liveEl = null; }
      userBubble(text, false);
      setCaption('you', text, false);
    },
    jarvisBegin() {
      clearWelcome();
      const e = el('div', 'jv');
      e.appendChild(el('div', 'who mono', `${assistantName()}`));
      const t = el('span', 't', '');
      e.appendChild(t);
      tx.appendChild(e); scrollDown();
      let text = '';
      return {
        append(s) { text = text ? `${text} ${s}` : s; t.textContent = text; scrollDown(); setCaption('jarvis', text, false); },
        set(s) { text = s; t.textContent = s || '…'; setCaption('jarvis', s || '…', false); },
        done({ interrupted } = {}) {
          if (interrupted) e.appendChild(el('span', 'tag', 'Interrupted'));
          announce(text);
          if (!text && !interrupted) e.remove();
          // An answer from a past conversation says which one, with a way to open it (memory.html 12).
          if (pendingSource && text) {
            const src = pendingSource.src;
            const line = el('div', 'source small dim', `${sourceText(src)} · `);
            const open = el('button', 'linkbtn', 'Open');
            open.type = 'button';
            open.addEventListener('click', () => onAction('open-conversation', src.id));
            line.appendChild(open);
            tx.insertBefore(line, e.nextSibling);
            scrollDown();
          }
          pendingSource = null;
          flushNotes();
        },
      };
    },
    note(text) {
      const e = el('div', 'sys', text);
      tx.appendChild(e); scrollDown();
      setCaption('note', text, false);
    },
    latency(ms) { $('tLat').textContent = (ms / 1000).toFixed(2) + ' s'; },
    setClaude(v) { claude = v; showLink(); },
    // ---- memory (Step 2)
    memoryNote: memNote,
    reminderNote,
    memoryUndone: memUndone,
    forgetCard,
    forgetSelection,
    closeForgetCard,
    memorySource(src) { pendingSource = { src }; },
    // ---- approval cards (Steps 3b, 3c)
    actionCard: showAction,
    hideActionCard: hideAction,
    onActionButton(fn) { onActionButton = fn; },
    get actionShown() { return shownAction; },
    // ---- calendar and email (Step 3a)
    /** A Google look-up has started: the Thinking line says what Jarvis is checking. */
    lookup(what) {
      if (state !== 'thinking' || !LOOKUP_LABELS[what]) return;
      render.sub = LOOKUP_LABELS[what];
      render();
    },
    emailList,
    replyStarting({ muted }) {
      // A reply is never invisible: collapsed and muted shows its words beside the rail.
      if (muted && mode === 'rail') { tempCaption = {}; body.classList.add('captioning'); }
    },
    banner(kind, data) {
      if (kind === 'mic-blocked') micProblem = 'blocked';
      if (kind === 'no-mic') micProblem = 'none';
      if (kind === 'no-voice-in') micProblem = 'unsupported';
      if (kind === 'voice-out') { $('voiceBtn').textContent = 'Voice: text only'; $('voiceBtn').classList.add('warn'); }
      showNotice(kind, data);
      render();
    },
    clearBanner(kind) {
      if ((kind === 'mic-blocked' && micProblem === 'blocked') || (kind === 'no-mic' && micProblem === 'none')) micProblem = '';
      if (kind === 'voice-out') showVoiceChip();
      hideNotice(kind);
      render();
    },
    /** A typed message that couldn't be sent goes back in the box, unless he has started typing again. */
    restoreTyped(text) {
      const inp = $('input');
      if (!inp.value.trim()) inp.value = text;
    },
    setupNeeded(which) { onAction('setup', which); },
    checkConnection() { onAction('check-connection'); },

    // ---- used by the app
    /** Step 4b: paid requests paused (or not) at the monthly limit. */
    setPaused(v) { if (paused !== !!v) { paused = !!v; render(); } },
    setOffline(v) {
      offline = v;
      showLink();
      if (v) showNotice('offline'); else hideNotice('offline');
      render();
    },
    toast(text) {
      const t = el('div', 'toast', text);
      t.setAttribute('role', 'status');
      $('toasts').appendChild(t);
      setTimeout(() => t.remove(), 3000);
    },
    welcome(examples) {
      if (tx.querySelector('.you, .jv')) return;
      const w = el('div', 'welcome');
      w.appendChild(el('p', '', `Hi, I’m ${assistantName()}. What would you like to work on?`));
      const row = el('div', 'btns');
      for (const ex of examples) {
        const b = el('button', 'btn xs', ex);
        b.type = 'button';
        b.addEventListener('click', () => onAction('example', ex));
        row.appendChild(b);
      }
      w.appendChild(row);
      tx.appendChild(w);
    },
    cycleMode() { setMode(nextMode(mode)); },
    /**
     * "Review": bring the waiting card into view. Focus goes to the card itself, never to Approve or
     * any other button, so a stray Enter or Space can't commit anything.
     */
    reviewCard(actionId) {
      const card = $('actionCard');
      if (card.hidden || card.dataset.action !== actionId) return false;
      setMode('open', { remember: false });
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: 'nearest' });
      card.scrollTop = 0;
      return true;
    },
    setMode,
    refresh: render,
  };

  /** "Claude connected", or what is wrong with it, in the top bar. */
  function showLink() {
    const words = { ok: 'Claude connected', missing: 'Claude key missing', invalid: 'Claude key not working' };
    const text = offline ? 'Offline' : claude ? words[claude] || 'Claude unreachable' : 'Checking Claude…';
    $('tLink').textContent = text;
    body.setAttribute('data-link', offline || (claude && claude !== 'ok') ? 'offline' : 'online');
  }

  function showVoiceChip() {
    const b = $('voiceBtn');
    b.classList.remove('warn');
    b.textContent = settings.muted ? 'Voice muted' : 'Voice on';
    b.setAttribute('aria-pressed', String(settings.muted));
  }
  api.showVoiceChip = showVoiceChip;

  function showNotice(kind, data) {
    hideNotice(kind, { relayout: false });
    const c = noticeContent(kind, data);
    const n = el('div', 'notice ticks' + (c.amber ? ' amber' : ''));
    n.setAttribute('role', kind === 'offline' || kind === 'error' ? 'alert' : 'status');
    if (c.who) n.appendChild(el('div', 'who mono', c.who));
    if (c.title) n.appendChild(el('b', '', c.title));
    n.appendChild(el('p', '', c.text));
    if (c.steps) { const ol = el('ol'); c.steps.forEach((s) => ol.appendChild(el('li', '', s))); n.appendChild(ol); }
    if (c.code) n.appendChild(el('code', 'cmd', c.code));
    if (c.buttons.length) {
      const row = el('div', 'btns');
      c.buttons.forEach(([label, action], i) => {
        const b = el('button', i === 0 ? 'btn primary' : 'btn', label);
        b.type = 'button';
        b.addEventListener('click', () => { if (action === 'dismiss' || action === 'wait') api.clearBanner(kind); onAction(action, kind); });
        row.appendChild(b);
      });
      n.appendChild(row);
    }
    $('notices').appendChild(n);
    notices.set(kind, n);
    announce(c.text);
    stage.layout();
  }
  function hideNotice(kind, { relayout = true } = {}) {
    const n = notices.get(kind);
    if (!n) return;
    n.remove(); notices.delete(kind);
    if (relayout) stage.layout();
  }

  // ---------------------------------------------------------------- controls
  // A button clicked with the mouse lets go of focus, so a later Space talks instead of pressing
  // it again. Buttons reached with Tab keep focus as usual (detail is 0 for keyboard presses).
  // Done before the button's own handler, so a page it opens never hands focus back to it.
  $('hudRoot').addEventListener('click', (e) => { if (e.detail > 0 && !e.target.closest('.page')) e.target.closest('button')?.blur(); }, true);
  $('panelBtn').addEventListener('click', () => setMode(nextMode(mode)));
  $('railAlert').addEventListener('click', () => setMode('open', { remember: false }));
  $('capOpen').addEventListener('click', () => setMode('open', { focusInput: true }));
  window.addEventListener('resize', fitLine);

  body.setAttribute('data-chat', mode);
  setMode(mode, { remember: false });
  showVoiceChip();
  render();
  return api;
}
