// The conversation controller: one voice or typed turn at a time, hands-free back-and-forth,
// interruption (barge-in), timeouts, and the record of what Jarvis actually said.
//
// Everything it talks to is passed in, so it runs the same in Chrome and in Node tests:
//   ui     what the owner sees (state label, transcript lines, banners)
//   mic    echo-cancelled microphone level:   start() -> Promise, stop(), level()
//   ear    speech to text:                    start(), stop(), commit(), setHandlers({ interim, final, error, switched })
//          ear.decidesEndOfTurn: true for natural listening (Deepgram Flux), whose "final" marks
//          the end of his turn; Chrome's ear leaves that to the timing below (AC-56).
//   mouth  text to speech:                    speak(text) -> id, stop() -> { id, chars }, setHandlers({ start, end, error }),
//                                             echoCancelled (true if its sound goes through Chrome)
//
// Two ways of interrupting (AC-6, AC-8, option A):
// - Free Mac voice (echoCancelled false): its sound plays outside Chrome, so Chrome can't remove
//   it from the microphone. Speech recognition is therefore switched OFF whenever Jarvis has
//   anything to say, and back on when it has finished. Jarvis can never hear itself. The owner
//   interrupts with Space or the Talk button.
// - Premium voice (echoCancelled true): its sound plays through Chrome, whose echo cancellation
//   removes it, so recognition stays on and the owner can simply talk over Jarvis.
//   brain  Jarvis's server:                   chat(text, { onStart, onText, onLookup }, signal) -> { stopReason } | { error },
//                                             spoken(replyId, text, interrupted, discard), timing(ms, kind)
//   clock  now(), setTimeout(), clearTimeout()
//   settings  { muted }
// The covered acceptance criteria are named next to the code that handles them.

import { cleanForSpeech, createSentenceSplitter, spokenPart, isEndPhrase, endOfTurnWait, turnShape } from './speech-text.js';
import { spokenName } from './identity.js';
import { createBargeIn, isEchoAfterSpeech, isEchoTail, isOneWordEcho, BARGE_IN } from './barge-in.js';

export const TIMING = {
  thinkSilenceMs: 450,   // AC-13: show Thinking within half a second of the owner stopping
  // End of the owner's turn (AC-56): how long recognition must add nothing before his words are
  // sent, chosen from the words so far (turnShape in speech-text.js). Chrome's own "final"
  // signal no longer sends anything: it fires on short thinking pauses too.
  endpointMs: 650,            // a complete question or statement: answer quickly (AC-3, "about 0.7 s")
  endpointUnsureMs: 1200,     // one or two words, or hard to tell
  endpointUnfinishedMs: 2500, // trails off on "and", "so", "um", "what's the…": let him think
  // Chrome's words lag his voice by up to a second, so a wait counted from the last word can run
  // out while he is already saying the next one (the owner's run 3: sent with his voice still on the
  // mic). The words are only sent once the mic has also been quiet this long...
  endpointQuietMs: 650,
  // ...but steady sound with no new words for this long is noise, not him: send anyway.
  endpointHoldMaxMs: 2500,
  slowMs: 10000,         // AC-53: "This is taking longer than usual"
  giveUpMs: 30000,       // AC-53: stop waiting
  problemMs: 5000,       // "Something went wrong" returns to normal after 5 seconds
  mutedHoldMs: 1200,     // muted replies: a soft Speaking movement, briefly (AC-10)
  echoWindowMs: 1500,    // words that echo Jarvis's last words this soon after are ignored (AC-8)
  // AC-57 (premium voice): sound on the mic while Jarvis speaks only lowers its voice; it stops
  // only for words that are clearly the owner's. Back to full volume after this long without more sound.
  duckHoldMs: 1300,
};

// One question may be sent to Claude at most this many times when the owner keeps adding words
// before the answer starts (each addition resends the whole question). After that, extra words
// wait for the answer. Together with the 30 s give-up, counted from the first send, this means
// nothing can resend a request over and over (AC-53).
export const MAX_SENDS_PER_QUESTION = 3;

// AC-4: said by Jarvis itself when a calendar or email look-up starts before anything was said.
// Like the slow line, it is never part of the reply: not in the record, not in the transcript.
export const LET_ME_CHECK = 'Let me check.';

export function createConversation({ ui, mic, ear, mouth: firstMouth, brain, clock, settings, timing = TIMING }) {
  let mouth = firstMouth;
  let state = 'idle';
  let inConversation = false;
  let offline = false;
  let current = null;          // the reply in progress
  let pendingReport = Promise.resolve();
  let liveText = '';
  let lastVoiceAt = 0;
  let heardVoice = false;
  let wordsAt = null;          // when recognition last gave new words
  let turnInfo = null;         // natural listening: how its end of turn was decided (timing log)
  let lastSpoken = { text: '', endedAt: -Infinity };
  // What Jarvis had just said at the moment the current words were FIRST heard (BUG-21).
  // The echo check must use that moment, not the moment the words are sent: with AC-56 a
  // send can come 1.2 to 2.5 s later, after the echo window would have closed.
  let ownAtFirstHeard = null;
  let oneWordEcho = null;      // a spoken word that is how Jarvis's own words just ended (BUG-57)
  let failures = 0;
  let lastFailedText = '';
  let starting = false;        // waiting for the microphone (e.g. Chrome's permission pop-up)
  let speakingNow = null;      // { id, text } of whatever Jarvis is saying right now
  const localLines = new Map(); // mouth id -> text, for Jarvis's own short lines ("Anytime.")
  let queuedText = '';         // words held back until the current answer arrives
  let talkOver = !!mouth.echoCancelled;     // premium voice: the owner can interrupt by talking
  const sounds = new Set();    // mouth ids queued or playing: Jarvis has something to say
  let earOn = false;           // is speech recognition running?
  const timers = { endpoint: null, problem: null, unduck: null };
  let ducked = false;
  let bargeIn = createBargeIn({ useLevel: !!mouth.echoCancelled });
  // Alert lines (a reminder, a meeting heads-up) wait here for a quiet moment: never over Jarvis's
  // own reply (it finishes first) and never while the owner is talking (alerts.html 2, 12). They are
  // Jarvis's own short lines: never in the record, and covered by the same echo handling.
  const announcements = [];

  function setState(name, sub) {
    state = name;
    ui.setState(name, sub, { inConversation });
  }
  function clear(name) { if (timers[name]) { clock.clearTimeout(timers[name]); timers[name] = null; } }
  function later(name, ms, fn) { clear(name); timers[name] = clock.setTimeout(() => { timers[name] = null; fn(); }, ms); }

  // ---------------------------------------------------------------- listening
  /**
   * Recognition runs during a conversation, except while the free voice has anything to say.
   * Stopping it throws away whatever it was in the middle of hearing (AC-8, BUG-14).
   */
  function syncEar() {
    const want = inConversation && !offline && (talkOver || sounds.size === 0);
    if (want && !earOn) { earOn = true; ear.start(); }
    else if (!want && earOn) {
      earOn = false;
      ear.stop();
      clear('endpoint');
      if (liveText) { liveText = ''; ui.liveUser(null); }
      ownAtFirstHeard = null;
    }
  }

  /** Queue something for Jarvis to say. */
  function say(text) {
    const id = mouth.speak(spokenName(text));   // same length, so interruption maths holds
    sounds.add(id);
    syncEar();
    return id;
  }

  /** Stop all of Jarvis's sound now (AC-6). Returns how far the current sentence got (AC-7). */
  function hush() {
    clear('unduck');
    ducked = false;                                  // stopping the voice also resets its volume
    const stopped = mouth.stop();
    sounds.clear();
    speakingNow = null;
    localLines.clear();
    syncEar();
    return stopped;
  }

  function listen(sub) {
    if (offline) { setState('offline'); return; }
    setState('listening', sub);
    heardVoice = false;
    syncEar();
    // AC-2: silence never ends the conversation; only an end phrase, End/Esc or closing does.
  }

  async function startConversation() {
    // A second click while the microphone is still opening must not open it again (BUG-1).
    if (offline || inConversation || starting) return;
    starting = true;
    try {
      await mic.start();
    } catch (err) {
      ui.banner(err && err.kind === 'no-mic' ? 'no-mic' : 'mic-blocked'); // AC-51: typing still works
      return;
    } finally {
      starting = false;
    }
    if (offline) { mic.stop(); return; }           // went offline while Chrome was asking
    ui.clearBanner('mic-blocked'); ui.clearBanner('no-mic'); ui.clearBanner('voice-in');
    inConversation = true;
    brain.warm?.();
    syncEar();
    if (current) setState(state); else listen();
  }

  /** End the conversation (Esc, End button, "that's all", going offline, an error). */
  function endConversation(reason = 'ended') {
    if (current) stopReply({ note: reason === 'offline' ? 'Connection lost' : null });
    clear('endpoint');
    const was = inConversation;
    inConversation = false;
    liveText = '';
    ownAtFirstHeard = null;
    dropHeldBack();
    ui.liveUser(null);
    syncEar(); mic.stop();
    if (was && reason === 'ended') ui.note('Conversation ended');
    setState(offline ? 'offline' : 'idle');
  }

  /** Is Jarvis making any sound: a reply, or one of its own short lines? */
  function jarvisTalking() {
    return !!speakingNow || !!(current && current.voice && current.sounding);
  }

  /**
   * Words heard while Jarvis is talking (premium voice only: with the free voice nothing is
   * heard then). AC-6 / AC-8: is this the owner, or Jarvis's voice that echo cancellation missed?
   * Returns true (and stops Jarvis) only if it is the owner.
   */
  function ownerOverJarvis(text) {
    if (!bargeIn.onWords(text)) return false;
    brain.event?.('stop-by-words');                 // logged (no text) to see what stops Jarvis
    if (current && current.voice && current.sounding) interrupt();
    else stopOwnLine();                             // one of its own short lines: just stop it
    return true;
  }

  /**
   * AC-57: something loud on the mic while Jarvis speaks (premium voice). It may be Jarvis's own
   * voice leaking past echo cancellation on laptop speakers, so don't stop: lower the voice and
   * listen for words. Repeated triggers only keep it lowered; they never stack.
   */
  function duck() {
    if (!ducked) {
      ducked = true;
      mouth.duck?.(true);
      brain.event?.('duck');
    }
    later('unduck', timing.duckHoldMs, unduck);
  }
  function unduck() {
    clear('unduck');
    if (!ducked) return;
    ducked = false;
    mouth.duck?.(false);
  }

  /**
   * Stop Jarvis's own short line ("This is taking longer than usual.") without losing an answer
   * that is already queued behind it (BUG-13): stopping the voice drops everything queued, so
   * the answer's sentences that haven't started yet are queued again.
   */
  function stopOwnLine() {
    hush();
    const r = current;
    if (!r || !r.voice) return;
    const waiting = [...r.items].filter(([, i]) => i > r.startedIdx).sort((a, b) => a[1] - b[1]);
    for (const [id] of waiting) r.items.delete(id);
    for (const [, i] of waiting) r.items.set(say(r.sentences[i]), i);
  }

  /** Words held back by the send limit belong to the turn that was ended (BUG-12). */
  function dropHeldBack() { queuedText = ''; }

  function onInterim(text, info) {
    if (!inConversation || !earOn) return;          // anything from a stopped recognizer is dropped
    if (isLaggingEcho(text, info)) { dropLaggingEcho(); return; }
    if (jarvisTalking()) {
      // AC-57 with natural listening: words while Jarvis talks first only lower its voice...
      if (talkOver && ear.decidesEndOfTurn) duck();
      if (!ownerOverJarvis(text)) return;           // ...it stops only if they are clearly his
    }
    if (!liveText) {
      brain.warm?.();                               // he has started talking: get connections ready
      ownAtFirstHeard = ownRecentWords();
    }
    liveText = text;
    wordsAt = clock.now();
    ui.liveUser(text);
    if (state === 'thinking' && !current) setState('listening');
    if (!ear.decidesEndOfTurn) armEndpoint(text);   // natural listening says when he's done
  }

  /** Chrome's listening: guess the end of his turn from his words and the mic (AC-56). */
  function armEndpoint(text) {
    const wait = endOfTurnWait(text, { completeMs: timing.endpointMs, unsureMs: timing.endpointUnsureMs, unfinishedMs: timing.endpointUnfinishedMs });
    later('endpoint', wait, () => endOfWords(wait));
  }

  /**
   * The words have been still for long enough (AC-56). Send them only if the microphone is
   * quiet too: while it still hears him, his next words just haven't come through yet.
   */
  function endOfWords(wait) {
    const now = clock.now();
    const quietFor = heardVoice ? now - lastVoiceAt : Infinity;
    const heldFor = now - wordsAt - wait;
    if (quietFor < timing.endpointQuietMs && heldFor < timing.endpointHoldMaxMs) {
      later('endpoint', timing.endpointQuietMs - quietFor, () => endOfWords(wait));
      return;
    }
    commit(liveText);
  }

  /**
   * An ear that is sure the utterance is over: natural listening's end of turn (Deepgram Flux).
   * Chrome's recognition wrapper never says this (its "final" fires on short pauses too,
   * AC-56); it reports everything as interim words and the timing above decides.
   */
  function onFinal(text, info) {
    if (!inConversation || !earOn) return;
    if (isLaggingEcho(text, info)) { dropLaggingEcho(); return; }
    if (jarvisTalking()) {
      if (talkOver && ear.decidesEndOfTurn) duck();
      if (!ownerOverJarvis(text)) return;
    }
    // How the end was decided, plus the ear's lag numbers for this turn (numbers only).
    const lagStats = ear.turnStats?.();
    turnInfo = info || lagStats ? { ...info, ...lagStats } : null;
    commit(text);
    turnInfo = null;
  }

  /**
   * BUG-25 (natural listening, premium voice): Flux keeps one turn going while Jarvis's voice
   * leaks in, and is often a word behind the speakers. When Jarvis stops, the words heard so
   * far are dropped (commit), but the lagging last word ("andes") then arrives in the same
   * turn, and the after-speech check lets single words through (BUG-10). Words that carry on
   * such a turn are echo when they are how Jarvis's last reply or line ended. A new turn
   * ("London") is never judged this way. No time window: the turn itself ties them together.
   */
  function isLaggingEcho(text, info) {
    if (!talkOver || !info?.continues || liveText || jarvisTalking()) return false;
    const r = current;
    const saidByReply = r && r.voice ? r.sentences.slice(0, r.doneIdx + 1).join(' ') : '';
    return [lastSpoken.text, saidByReply].some((own) => own && isEchoTail(text, own));
  }
  function dropLaggingEcho() {
    ear.commit();                                   // and skip these words from now on
    ui.liveUser(null);
  }

  /** Natural listening failed and Chrome's took over: words still waiting get Chrome's timing. */
  function onEarSwitched() {
    if (liveText && inConversation) armEndpoint(liveText);
  }

  /** Jarvis's words that could still be echoing now: what it is saying, or just said. */
  function ownRecentWords() {
    const recent = clock.now() - lastSpoken.endedAt < timing.echoWindowMs ? lastSpoken.text : '';
    return [recent, speakingNow ? speakingNow.text : ''].filter(Boolean).join(' ');
  }

  function commit(text) {
    clear('endpoint');
    ear.commit();
    liveText = '';
    const said = String(text || '').trim();
    if (!said) { ui.liveUser(null); return; }
    // AC-8: Jarvis's own words (a reply or one of its short lines) coming back through the
    // speakers while it talks or just after it stopped.
    const own = [ownAtFirstHeard, ownRecentWords()].filter(Boolean).join(' ');
    ownAtFirstHeard = null;
    // Only for the premium voice: the free voice's recognition is off while it speaks, so it
    // can't hear itself, and this check would only drop real answers (BUG-17).
    if (talkOver && own && isEchoAfterSpeech(said, own)) {     // a run of its words, not a one-word answer (BUG-10)
      ui.liveUser(null);
      return;
    }
    // Kept as his answer, but flagged: the server won't count it as approving a card.
    oneWordEcho = talkOver && own && isOneWordEcho(said, own) ? said : null;
    ui.userLine(said);
    if (isEndPhrase(said)) {                       // AC-2: "that's all"
      if (current) stopReply({});
      sayLocal('Anytime.');
      endConversation('ended');
      return;
    }
    // His last sound, for the timing log (AC-3). If the mic level never showed it (for example
    // he spoke over Jarvis, when the level is Jarvis's own voice), his last words are the best
    // guess: "now" would log a wait of 0 ms that never happened.
    submit(said, heardVoice ? lastVoiceAt : wordsAt ?? clock.now(), 'voice');
  }

  /**
   * Send what the owner said or typed. If he adds more before Jarvis has answered, the question is
   * resent with both parts (so Claude sees all of it, BUG-7), but at most
   * MAX_SENDS_PER_QUESTION times and within the same 30 s give-up time (BUG-2).
   */
  function submit(text, endAt, kind) {
    if (current && !current.sounding) {
      const origin = current.origin;
      // Never throw away an answer that has already arrived (BUG-13): if its first sentence is
      // here (queued behind Jarvis's own line), the new words wait and are sent after it.
      if (origin.sends >= MAX_SENDS_PER_QUESTION || current.sentences.length > 0) {
        queuedText = queuedText ? `${queuedText} ${text}` : text;   // sent once the answer has come
        return;
      }
      const merged = `${current.userText} ${text}`;
      stopReply({ silent: true });
      origin.sends++;
      send(merged, endAt, kind, origin);
      return;
    }
    if (current) stopReply({});
    send(text, endAt, kind);
  }

  /** Nobody is talking and no reply is on its way: an alert line can be said now. */
  function quietMoment() {
    if (current || liveText || sounds.size || starting || state === 'thinking') return false;
    // Chrome's listening: his voice can be on the mic before any words come through.
    return !(inConversation && heardVoice && clock.now() - lastVoiceAt < timing.endpointQuietMs);
  }
  function sayAnnouncement() {
    if (!announcements.length || !quietMoment()) return;
    const text = announcements.shift();
    if (!offline) sayLocal(text, { transcript: false });   // offline: shown and chimed, not spoken
  }

  /** Called every ~30 ms with the time, for the microphone level checks. */
  function tick(now) {
    sayAnnouncement();
    if (!inConversation) return;
    // Natural listening must not doze while Jarvis is thinking or talking (lag fix).
    if (jarvisTalking() || state === 'thinking') ear.keepAwake?.();
    const level = mic.level();
    if (jarvisTalking()) {
      // AC-6, premium voice only (echo-cancelled). With the free voice the microphone hears
      // Jarvis itself, so its level says nothing about the owner and is ignored.
      // AC-57: the level alone never stops Jarvis; it only lowers the voice (see duck()).
      if (bargeIn.onLevel(level, now)) duck();
      return;
    }
    if (state !== 'listening' && !(state === 'thinking' && !current)) return;
    if (level >= BARGE_IN.levelThreshold) {
      lastVoiceAt = now; heardVoice = true;
      if (state === 'thinking') setState('listening');
    } else if (heardVoice && liveText && state === 'listening' && now - lastVoiceAt >= timing.thinkSilenceMs
      && !ear.decidesEndOfTurn && turnShape(liveText) === 'complete') {
      // AC-13: he has clearly finished, so show at once that he was heard. If he trailed off
      // ("and…", "um…"), stay on Listening while he thinks: Thinking then appears when sent.
      setState('thinking');
    }
  }

  // ---------------------------------------------------------------- replying
  // The first spoken chunk may end at a comma once it has this many words (AC-3).
  const FIRST_CHUNK_WORDS = 5;
  function newReply(userText, endAt, kind, origin) {
    return {
      userText, endAt, kind, origin,
      id: null,
      abort: new AbortController(),
      splitter: createSentenceSplitter({ firstMinWords: FIRST_CHUNK_WORDS }),
      marks: { commitAt: clock.now() },   // for the timing log (AC-3)
      // Which listening heard this turn, and (natural listening) how its end was decided.
      ears: kind === 'voice' ? (ear.name || 'chrome') : null,
      eot: kind === 'voice' ? turnInfo : null,
      voice: !settings.muted,
      sentences: [],          // clean sentences, in order
      items: new Map(),       // mouth item id -> sentence index
      startedIdx: -1, doneIdx: -1,
      shown: 0,               // sentences shown in the transcript
      sounding: false, streamDone: false, finished: false,
      line: null, timers: [],
    };
  }

  /**
   * origin: shared by every send of the same question, so the slow message and the 30 s
   * give-up are counted from the first send, however many times the question is resent.
   */
  async function send(text, endAt = clock.now(), kind = 'typed', origin = { startedAt: clock.now(), sends: 1, slowShown: false }) {
    if (offline) return;
    clear('problem');
    ui.clearBanner('error');
    if (!origin.slowShown) ui.clearBanner('slow');
    const r = newReply(text, endAt, kind, origin);
    current = r;
    bargeIn.reset();
    setState('thinking');
    ui.replyStarting({ muted: !r.voice });
    const now = clock.now();
    if (!origin.slowShown) {
      r.timers.push(clock.setTimeout(() => {        // AC-53 slow (said once per question)
        if (current !== r || r.sounding) return;
        origin.slowShown = true;
        ui.banner('slow');
        sayLocal('This is taking longer than usual.', { transcript: false });
      }, Math.max(0, origin.startedAt + timing.slowMs - now)));
    }
    r.timers.push(clock.setTimeout(() => {          // AC-53 give up
      if (current === r && !r.sounding) { r.abort.abort(); fail(r, 'slow'); }
    }, Math.max(0, origin.startedAt + timing.giveUpMs - now)));

    await pendingReport;                            // the last turn's record is corrected first (AC-7)
    if (current !== r) return;
    r.marks.sentAt = clock.now();
    let result;
    try {
      result = await brain.chat(text, {
        maybeEcho: kind === 'voice' && text === oneWordEcho,
        onStart: (id) => { r.id = id; },
        // A calendar or email look-up has started (`quiet`: nothing written yet this turn).
        onLookup: (what, quiet) => {
          if (current !== r) return;
          ui.lookup?.(what);                        // "Checking your calendar" / "Searching your email"
          // AC-4: "Let me check." once per question, only before anything has been said.
          if (quiet && !origin.checkSaid && !r.sentences.length && !r.sounding) {
            origin.checkSaid = true;
            sayLocal(LET_ME_CHECK, { transcript: false });
          }
        },
        onText: (delta) => {
          if (current !== r) return;
          if (r.marks.firstTextAt == null) r.marks.firstTextAt = clock.now();
          for (const s of r.splitter.push(delta)) addSentence(r, s);
        },
      }, r.abort.signal);
    } catch (err) {
      result = { error: r.abort.signal.aborted ? 'aborted' : 'server-down' };
    }
    if (current !== r) return;                      // interrupted or replaced meanwhile
    if (result.error && result.error !== 'aborted') {
      if (r.sentences.length) { streamEnded(r, result.error === 'offline' ? 'Connection lost' : null); return; }
      fail(r, result.error);
      return;
    }
    for (const s of r.splitter.flush()) addSentence(r, s);
    if (!r.sentences.length) {
      // Nothing to say (for example a declined request): answer locally rather than stay silent.
      addSentence(r, result.stopReason === 'refusal' ? "Sorry, I can't help with that one." : "Sorry, I didn't catch that.");
    }
    streamEnded(r, null);
  }

  function addSentence(r, raw) {
    const clean = cleanForSpeech(raw);
    if (!clean) return;
    const i = r.sentences.push(clean) - 1;
    if (r.marks.firstChunkAt == null) r.marks.firstChunkAt = clock.now();
    if (r.voice) {
      r.items.set(say(clean), i);
    } else {
      showUpTo(r, i);
      firstSound(r);
    }
  }

  function showUpTo(r, i) {
    if (!r.line) r.line = ui.jarvisBegin();
    while (r.shown <= i && r.shown < r.sentences.length) r.line.append(r.sentences[r.shown++]);
  }

  function firstSound(r) {
    if (r.sounding) return;
    r.sounding = true;
    ui.clearBanner('slow');
    failures = 0;
    const now = clock.now();
    const ms = now - r.endAt;
    ui.latency(ms);
    brain.timing(ms, r.kind, timingParts(r, now));  // AC-3 timing log, with where the time went
    setState('speaking');
  }

  /**
   * Where a turn's wait went (AC-3), all in ms:
   *   endpointMs  his last sound -> words taken as finished
   *   waitMs      -> request sent (waiting for the previous turn's record to be saved)
   *   claudeMs    -> Claude's first text arrived
   *   chunkMs     -> first speakable chunk complete
   *   voiceMs     -> first sound playing (voice service + audio start)
   * and for natural listening: fluxEotMs (how long Flux waited after his last word),
   * fluxEotConfidence and the lag numbers (fluxBacklogMs, fluxPageLagMs, fluxRelayLagMs,
   * fluxDroppedMs; see build notes, "Lag fix"). `ears` says which listening heard the turn.
   */
  const FLUX_LAG_PARTS = ['fluxBacklogMs', 'fluxPageLagMs', 'fluxRelayLagMs', 'fluxDroppedMs'];
  function timingParts(r, now) {
    const m = r.marks;
    const gap = (a, b) => (a != null && b != null ? b - a : undefined);
    return {
      endpointMs: gap(r.endAt, m.commitAt), waitMs: gap(m.commitAt, m.sentAt), claudeMs: gap(m.sentAt, m.firstTextAt),
      chunkMs: gap(m.firstTextAt, m.firstChunkAt), voiceMs: gap(m.firstChunkAt, now),
      ...(r.ears ? { ears: r.ears } : {}),
      ...(typeof r.eot?.eotMs === 'number' ? { fluxEotMs: r.eot.eotMs } : {}),
      ...(typeof r.eot?.confidence === 'number' ? { fluxEotConfidence: r.eot.confidence } : {}),
      ...Object.fromEntries(FLUX_LAG_PARTS.filter((k) => typeof r.eot?.[k] === 'number').map((k) => [k, r.eot[k]])),
    };
  }

  function streamEnded(r, note) {
    r.streamDone = true;
    if (note) r.endNote = note;
    if (!r.voice) {
      r.timers.push(clock.setTimeout(() => finishReply(r), timing.mutedHoldMs));
      return;
    }
    if (r.doneIdx >= r.sentences.length - 1) finishReply(r);
  }

  function finishReply(r) {
    if (r.finished || current !== r) return;
    r.finished = true;
    for (const t of r.timers) clock.clearTimeout(t);
    showUpTo(r, r.sentences.length - 1);
    r.line?.done({ interrupted: false });
    if (r.endNote) ui.note(r.endNote);
    const text = r.sentences.join(' ');
    report(r, text, false);
    lastSpoken = { text, endedAt: clock.now() };
    current = null;
    if (queuedText) {                              // words he added while the answer was coming
      const q = queuedText; queuedText = '';
      send(q, clock.now(), 'voice');
      return;
    }
    afterReply();
  }

  function afterReply() {
    if (offline) { setState('offline'); return; }
    if (inConversation) listen();                  // AC-2 hands-free
    else setState('idle');
  }

  /** What was actually said so far in reply r (AC-7). */
  function spokenSoFar(r, stopped) {
    if (!r.voice) return r.sentences.slice(0, r.shown).join(' ');
    const done = r.sentences.slice(0, r.doneIdx + 1);
    if (stopped && stopped.id != null && r.items.has(stopped.id)) {
      const idx = r.items.get(stopped.id);
      if (idx > r.doneIdx) {
        const part = spokenPart(r.sentences[idx], stopped.chars);
        if (part) done.push(part);
      }
    }
    return done.join(' ');
  }

  /** Stop the reply in progress and record only what was said. */
  function stopReply({ note = null, silent = false } = {}) {
    const r = current;
    if (!r) return '';
    r.finished = true;
    for (const t of r.timers) clock.clearTimeout(t);
    const stopped = r.voice ? hush() : null;         // AC-6: stop speaking now, drop queued speech
    // Held-back words are only sent after an answer that finishes normally; interrupting,
    // Esc, End or going offline ends the turn and drops them (BUG-12).
    if (!silent) dropHeldBack();
    r.abort.abort();                                 // and stop Claude writing the rest
    const said = spokenSoFar(r, stopped);
    current = null;
    if (silent) {
      // Replaced before anything was said (he kept talking, or Try again): drop it from the record.
      report(r, '', false, true);
      return '';
    }
    if (said || r.line) {
      if (!r.line) r.line = ui.jarvisBegin();
      r.line.set(said);
      r.line.done({ interrupted: true });            // tagged "Interrupted"
    }
    if (note) ui.note(note);
    report(r, said, true);
    lastSpoken = { text: said, endedAt: clock.now() };
    return said;
  }

  /** the owner talked over Jarvis (AC-6). */
  function interrupt() {
    if (!current) return;
    stopReply({});
    bargeIn.reset();
    if (inConversation) listen('You interrupted, so I stopped');
    else setState('idle');
  }

  function report(r, text, interrupted, discard = false) {
    const send = (id) => brain.spoken(id, text, interrupted, discard);
    // The reply id may not be known yet if the stream hadn't started; wait briefly for it.
    pendingReport = pendingReport.then(() => (r.id != null ? send(r.id) : null)).catch(() => {});
  }

  function fail(r, kind) {
    if (current !== r) return;
    r.finished = true;
    for (const t of r.timers) clock.clearTimeout(t);
    current = null;
    ui.clearBanner('slow');
    lastFailedText = queuedText ? `${r.userText} ${queuedText}` : r.userText;
    queuedText = '';
    // A typed message that couldn't be sent goes back in the box (errors.html 4, BUG-9).
    if (r.kind === 'typed') ui.restoreTyped?.(lastFailedText);
    if (kind === 'key') { ui.setupNeeded('claude'); afterReply(); return; }
    if (kind === 'limit') { ui.banner('limit'); afterReply(); return; }
    if (kind === 'offline' || kind === 'server-down') ui.checkConnection();
    failures++;
    ui.banner('error', { repeated: failures >= 3 });   // AC-53: plain words + Try again
    setState('problem', "I couldn't get an answer");
    later('problem', timing.problemMs, () => { if (state === 'problem') afterReply(); });
  }

  // ---------------------------------------------------------------- voice events
  const mouthHandlers = {
    start(id) {
      // Anything recognised before Jarvis started this sentence or line is not the owner's
      // new utterance; and what it is saying now must not be taken for the owner (AC-8).
      if (!liveText) ear.commit();
      if (localLines.has(id)) {
        speakingNow = { id, text: localLines.get(id) };
        bargeIn.reset();
        bargeIn.setJarvisText(speakingNow.text);
        return;
      }
      const r = current;
      if (!r || !r.items.has(id)) return;
      const i = r.items.get(id);
      speakingNow = { id, text: r.sentences[i] };
      r.startedIdx = Math.max(r.startedIdx, i);
      showUpTo(r, i);                                // the transcript shows what is being said
      // Everything said so far in this reply: a late or garbled echo of an earlier sentence
      // must still count as Jarvis's own voice (AC-57, AC-8).
      bargeIn.setJarvisText(r.sentences.slice(0, i + 1).join(' '));
      firstSound(r);
    },
    end(id) {
      sounds.delete(id);
      if (speakingNow && speakingNow.id === id) speakingNow = null;
      syncEar();                                     // free voice: finished talking, listen again
      if (localLines.has(id)) {
        lastSpoken = { text: localLines.get(id), endedAt: clock.now() };
        localLines.delete(id);
        if (!liveText) ear.commit();                // its echo, heard while it spoke, is dropped
        return;
      }
      const r = current;
      if (!r || !r.items.has(id)) return;
      // Recognition of Jarvis's own sentence that arrives after it stops is dropped too, so a
      // late echo can't come back as the owner (AC-8, now that one-word answers are heard: BUG-10).
      if (!liveText) ear.commit();
      r.doneIdx = Math.max(r.doneIdx, r.items.get(id));
      if (r.streamDone && r.doneIdx >= r.sentences.length - 1) finishReply(r);
    },
    error(id, kind) {
      sounds.delete(id);
      if (speakingNow && speakingNow.id === id) speakingNow = null;
      localLines.delete(id);
      const r = current;
      // AC-53: reply as text instead. At the monthly limit (Step 4b) the Paused notice says why.
      if (kind !== 'paused') ui.banner('voice-out', { allowance: kind === 'allowance', kind, provider: mouth.name });
      if (!r || !r.items.has(id) || !r.voice) return;
      // Show the rest of this reply as text; the next reply tries the voice again.
      r.voice = false;
      hush();
      showUpTo(r, r.sentences.length - 1);
      firstSound(r);
      if (r.streamDone) streamEnded(r, null);
    },
  };
  mouth.setHandlers(mouthHandlers);

  ear.setHandlers({
    interim: onInterim,
    final: onFinal,
    switched: onEarSwitched,
    error(kind) {
      if (kind === 'blocked') ui.banner('mic-blocked');
      else if (kind === 'no-mic') ui.banner('no-mic');
      else ui.banner('voice-in');                    // "I couldn't hear that... Try again, or type"
      endConversation('error');
    },
  });

  /** A short line Jarvis says itself, without asking Claude. */
  function sayLocal(text, { transcript = true } = {}) {
    if (transcript) { const line = ui.jarvisBegin(); line.append(text); line.done({ interrupted: false }); }
    if (!settings.muted) localLines.set(say(text), text);
  }

  return {
    get state() { return state; },
    get inConversation() { return inConversation; },
    get busy() { return !!current; },
    /** Jarvis is speaking a reply out loud, so Space / Talk interrupts it (AC-6). */
    get interruptible() { return state === 'speaking' && !!current && current.voice; },
    tick,

    /** Talk / End button and Space. While Jarvis is speaking they interrupt it (AC-6). */
    toggleTalk() {
      if (offline) return;
      if (state === 'speaking' && current && current.voice) {
        brain.event?.('stop-by-key');
        stopReply({});
        bargeIn.reset();
        if (inConversation) listen('You interrupted, so I stopped');
        else { setState('idle'); startConversation(); }   // idle stays if the mic can't open
        return;
      }
      if (inConversation) { endConversation('ended'); return; }
      if (sounds.size && !current) hush();           // e.g. "Anytime." still playing
      startConversation();
    },
    /** Esc: stop speaking and end the conversation. */
    stop() {
      dropHeldBack();                              // Esc gives up on the whole turn (BUG-12)
      if (inConversation) endConversation('ended');
      else if (current) { stopReply({}); setState('idle'); }
      else if (sounds.size) hush();                // an alert line or the spoken brief
    },
    /** Typed message (AC-9). */
    sendTyped(text) {
      const t = String(text || '').trim();
      if (!t || offline) return false;
      clear('endpoint'); liveText = ''; ownAtFirstHeard = null; ui.liveUser(null);
      ui.userLine(t);
      submit(t, clock.now(), 'typed');
      return true;
    },
    retry() {
      ui.clearBanner('error');
      if (current) {
        const text = queuedText ? `${current.userText} ${queuedText}` : current.userText;
        dropHeldBack();
        stopReply({ silent: true });
        send(text);
        return;
      }
      if (lastFailedText) send(lastFailedText);
    },
    keepWaiting() { ui.clearBanner('slow'); },
    /** Use another voice from now on. A reply being spoken is finished as text. */
    setMouth(next) {
      const r = current;
      hush();
      mouth = next;
      talkOver = !!mouth.echoCancelled;
      bargeIn = createBargeIn({ useLevel: talkOver });
      mouth.setHandlers(mouthHandlers);
      if (r && r.voice && !r.finished) {
        r.voice = false;
        showUpTo(r, r.sentences.length - 1);
        firstSound(r);
        if (r.streamDone) streamEnded(r, null);
      }
      syncEar();
    },
    /** A short line Jarvis says itself (e.g. after the "Forget this?" card's buttons). */
    sayLine(text) { sayLocal(text); },
    /** An alert line: said at the next quiet moment, unless muted (AC-37, AC-42 is decided by the caller). */
    announce(text) { if (text && !settings.muted) announcements.push(String(text)); },
    /** The spoken brief (Hear brief): said now, sentence by sentence, not in the transcript or the record. */
    sayAside(text) {
      for (const s of String(text || '').match(/[^.!?]+[.!?]+["”’]?|[^.!?]+$/g) || []) {
        const line = s.trim();
        if (line) sayLocal(line, { transcript: false });
      }
    },
    /** AC-52: the connection monitor calls this. */
    setOffline(isOffline) {
      if (isOffline === offline) return;
      offline = isOffline;
      if (offline) {
        dropHeldBack();
        if (inConversation) endConversation('offline');
        else if (current) { stopReply({ note: 'Connection lost' }); }
        setState('offline');
      } else {
        setState('idle');
      }
    },
  };
}
