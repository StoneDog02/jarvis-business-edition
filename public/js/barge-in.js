// Decides when the owner is really talking over Jarvis (AC-6), and when what the microphone
// picked up is just Jarvis's own voice, a cough or an "uh-huh" (AC-8).
//
// Two signals, depending on the voice in use:
// - 'level': the echo-cancelled microphone level. Used when Jarvis's voice plays through
//   Chrome (premium voice), because Chrome then removes Jarvis's voice from the microphone.
//   Fast: stops after a short stretch of steady speech; a single cough is too short.
// - words: what speech recognition heard. Always used. Words that match what Jarvis is
//   saying are treated as echo; fillers like "uh-huh" are ignored.
// Pure logic (no browser APIs): tested in tests/barge-in.test.js.

import { normalise } from './speech-text.js';
import { assistantName } from './identity.js';

export const BARGE_IN = {
  levelThreshold: 0.45,   // 0..1 microphone level (decibel scale, about -37 dB) that counts as voice
  sustainMs: 260,         // steady voice needed before stopping (a cough is shorter)
  gapMs: 120,             // short dips allowed inside that stretch
  echoOverlap: 0.6,       // share of heard words found in Jarvis's words that means "echo"
  minWords: 2,            // words needed (besides "stop", "wait"...) so one misheard word can't stop Jarvis
};

const FILLERS = new Set(['uh', 'um', 'umm', 'uhm', 'er', 'erm', 'ah', 'oh', 'mm', 'mmm', 'hmm', 'mhm', 'uh-huh', 'uhhuh', 'huh', 'yeah', 'yep', 'yup', 'ok', 'okay', 'right', 'sure', 'aha']);
// Saying the assistant's name stops it too.
const stopWords = () => ['stop', 'wait', 'hang on', 'hold on', normalise(assistantName()), 'sorry'];

function words(text) {
  return normalise(text).replace(/'/g, '').split(' ').filter(Boolean);
}

// Little words that appear in almost any sentence, so they say nothing about who spoke.
const COMMON = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'is', 'are', 'was', 'be', 'it', 'its', 'i', 'you', 'we', 'he', 'she', 'they', 'me', 'my', 'your', 'that', 'this', 'there', 'then', 'so', 'do', 'have', 'has', 'can', 'will', 'just', 'what']);

/** True if `heard` is mostly words Jarvis has just been saying (its own voice coming back). */
export function isLikelyEcho(heard, jarvisText, overlap = BARGE_IN.echoOverlap) {
  const all = words(heard);
  if (!all.length) return true;
  const content = all.filter((w) => !COMMON.has(w));
  const h = content.length ? content : all;
  const said = new Set(words(jarvisText));
  if (!said.size) return false;
  const found = h.filter((w) => said.has(w)).length;
  return found / h.length >= overlap;
}

/**
 * Stricter check for words heard just after Jarvis stopped (BUG-10). A real echo is a run of
 * Jarvis's words in the same order ("which city leeds or london"). A short answer that repeats
 * one of its words ("London", "Coffee") or picks a choice it offered is the owner answering.
 * Echo = at least 2 words, at least 2 of them in a row exactly as Jarvis said them, and most
 * of the meaningful words found in what Jarvis said.
 */
export function isEchoAfterSpeech(heard, jarvisText, overlap = BARGE_IN.echoOverlap) {
  const h = words(heard);
  const j = words(jarvisText);
  if (h.length < 2 || j.length < 2) return false;
  const pairs = new Set();
  for (let i = 0; i + 1 < j.length; i++) pairs.add(`${j[i]} ${j[i + 1]}`);
  let inOrder = false;
  for (let i = 0; i + 1 < h.length && !inOrder; i++) inOrder = pairs.has(`${h[i]} ${h[i + 1]}`);
  return inOrder && isLikelyEcho(heard, jarvisText, overlap);
}

/**
 * BUG-57: one word heard that is exactly the last word Jarvis said ("okay" after "…, okay?").
 * Could be the owner answering, or the speakers' echo; the server won't take it as an approval.
 */
export function isOneWordEcho(heard, jarvisText) {
  const h = words(heard);
  const j = words(jarvisText);
  return h.length === 1 && j.length > 0 && j[j.length - 1] === h[0];
}

/**
 * BUG-25: words that carry on a turn which began as Jarvis's own voice, after it stopped.
 * Echo if they are exactly how Jarvis's words ended ("andes" after "...near the Andes?"),
 * however few: the recogniser was only a word or two behind the speakers.
 */
export function isEchoTail(heard, jarvisText) {
  const h = words(heard);
  const j = words(jarvisText);
  if (!h.length || h.length > j.length) return false;
  return h.every((w, i) => w === j[j.length - h.length + i]);
}

/** True if `heard` is only back-channel noises like "uh-huh", "yeah", "mm". */
export function isOnlyFiller(heard) {
  const h = words(heard.replace(/-/g, ''));
  return h.length > 0 && h.every((w) => FILLERS.has(w) || FILLERS.has(w.replace(/-/g, '')));
}

export function createBargeIn({ useLevel, settings = BARGE_IN }) {
  let jarvisText = '';
  let voiceStart = -1;
  let lastVoice = -1;

  return {
    /** Call when Jarvis starts a reply; `text` grows as more of the reply is spoken. */
    reset() { jarvisText = ''; voiceStart = -1; lastVoice = -1; },
    setJarvisText(text) { jarvisText = text; },

    /** Microphone level sample at time `t` (ms). Returns true when Jarvis should stop. */
    onLevel(level, t) {
      if (!useLevel) return false;
      if (level >= settings.levelThreshold) {
        if (voiceStart < 0 || t - lastVoice > settings.gapMs) voiceStart = t;
        lastVoice = t;
        return t - voiceStart >= settings.sustainMs;
      }
      if (lastVoice >= 0 && t - lastVoice > settings.gapMs) voiceStart = -1;
      return false;
    },

    /** Words heard so far while Jarvis is speaking. Returns true when Jarvis should stop. */
    onWords(heard) {
      const h = words(heard);
      if (!h.length || isOnlyFiller(heard)) return false;
      const text = normalise(heard);
      const said = normalise(jarvisText);
      // "Stop", "wait", "hold on" stop Jarvis straight away, unless Jarvis itself just said them.
      if (stopWords().some((w) => new RegExp(`\\b${w}\\b`).test(text) && !new RegExp(`\\b${w}\\b`).test(said))) return true;
      const real = h.filter((w) => !FILLERS.has(w));
      if (real.length < settings.minWords) return false;
      return !isLikelyEcho(heard, jarvisText, settings.echoOverlap);
    },
  };
}
