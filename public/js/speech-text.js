// Text helpers for speaking replies. Pure functions: tested in Node (tests/speech-text.test.js).

import { withoutName } from './identity.js';

/**
 * Make text safe to read aloud (AC-5): no markdown, bullets, symbols, links or code.
 * Claude is asked not to write these; this is the safety net.
 */
export function cleanForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')                  // code blocks
    .replace(/`([^`]*)`/g, '$1')                          // inline code marks
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')           // [label](link) -> label
    .replace(/\bhttps?:\/\/\S+/gi, 'a link')              // bare links
    .replace(/\bwww\.\S+/gi, 'a link')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')                   // headings
    .replace(/^\s*(?:[-*•▪◦]|\d+[.)])\s+/gm, '')          // bullet and numbered list markers
    .replace(/(\*\*|__)(.*?)\1/g, '$2')                    // bold
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/g, '$1$2') // italics
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1 to $2')          // ranges: 10–11 -> 10 to 11
    .replace(/\s*&\s*/g, ' and ')
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/[*_#~|<>{}[\]\\^=+]/g, ' ')                 // stray symbols
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '') // emoji
    .replace(/\s+/g, ' ')
    .trim();
}

// Words ending in a full stop that don't end a sentence.
const ABBREVIATIONS = /\b(?:mr|mrs|ms|dr|st|vs|etc|e\.g|i\.e|approx|no|mt|jr|sr)\.$/i;
const MAX_CHUNK = 220;

/**
 * Splits streaming text into speakable chunks, so speaking can start before the whole reply
 * has been written. Chunks are sentences, except the first: to start speaking sooner (AC-3),
 * it may end at a clause break (comma, semicolon, colon, dash) once it has `firstMinWords`
 * words, which still sounds natural ("Sure, Lima is the capital of Peru," ...).
 */
export function createSentenceSplitter({ firstMinWords = 0 } = {}) {
  let buffer = '';
  let first = true;

  function nextCut(final) {
    const cut = findCut(buffer, final);
    if (!first || !firstMinWords) return cut;
    const clause = findClause(buffer, firstMinWords);
    if (clause < 0) return cut;
    return cut < 0 ? clause : Math.min(cut, clause);
  }

  function takeSentences(final) {
    const out = [];
    for (;;) {
      const cut = nextCut(final);
      if (cut < 0) break;
      const sentence = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut);
      if (sentence) { out.push(sentence); first = false; }
    }
    if (final) {
      const rest = buffer.trim();
      buffer = '';
      if (rest) out.push(rest);
    }
    return out;
  }

  return {
    /** Add streamed text; returns any chunks that are now complete. */
    push(delta) { buffer += delta; return takeSentences(false); },
    /** The reply has finished; returns whatever is left. */
    flush() { return takeSentences(true); },
  };
}

/** Position just after the first clause break that has at least `minWords` words before it. */
function findClause(buf, minWords) {
  const re = /(?:[,;:]|\s[–—-])(\s+)/g;
  let m;
  while ((m = re.exec(buf))) {
    const before = buf.slice(0, m.index);
    if (/\d$/.test(before)) {
      const after = buf.slice(m.index + 1);
      if (/^\s*\d/.test(after)) continue;          // "1, 2, 3" lists
      if (!after.trim()) return -1;                 // "1, " and the next number may still be coming (BUG-20)
    }
    if (before.trim().split(/\s+/).length >= minWords) return m.index + m[0].length;
  }
  return -1;
}

function findCut(buf, final) {
  const re = /([.!?…]+["'”’)]*)(\s+)|(\n+)/g;
  let m;
  while ((m = re.exec(buf))) {
    if (m[3]) return m.index + m[3].length;              // a line break ends a chunk
    const end = m.index + m[1].length;
    const before = buf.slice(0, end);
    if (ABBREVIATIONS.test(before)) continue;
    if (/\d\.$/.test(before) && /^\s+\d/.test(buf.slice(end))) continue; // "3. 5" style lists
    return end + m[2].length;
  }
  // Very long sentence with no full stop yet: break at a comma or space so speech isn't held up.
  if (!final && buf.length > MAX_CHUNK) {
    const slice = buf.slice(0, MAX_CHUNK);
    const comma = slice.lastIndexOf(', ');
    if (comma > 60) return comma + 2;
    const space = slice.lastIndexOf(' ');
    if (space > 60) return space + 1;
  }
  return -1;
}

/**
 * The part of `text` actually spoken when speech stopped after `chars` characters,
 * cut back to the last whole word (AC-7). A word that was still being said counts as said
 * only if more than half of it was spoken.
 */
export function spokenPart(text, chars) {
  const t = String(text || '');
  const n = Math.max(0, Math.min(t.length, Math.round(chars)));
  if (n >= t.length) return t.trim();
  if (n === 0) return '';
  // Extend to the end of the current word if most of it was spoken.
  let end = n;
  if (/\S/.test(t[n])) {
    let wordStart = n; while (wordStart > 0 && /\S/.test(t[wordStart - 1])) wordStart--;
    let wordEnd = n; while (wordEnd < t.length && /\S/.test(t[wordEnd])) wordEnd++;
    end = (n - wordStart) > (wordEnd - wordStart) / 2 ? wordEnd : wordStart;
  }
  return t.slice(0, end).trim();
}

// Friendly words that may come before a goodbye (up to three of them, in any order).
const OPENER = '(?:(?:ok(?:ay)?|alright|all right|right)(?: then)?|yeah|yep|yes|no|thanks(?: so much| a lot)?|'
  + 'thank you(?: so much| very much)?|cheers(?: mate)?|great|perfect|cool|lovely)';
// The openers a bare "night" may follow. Not yes/yeah/yep/no: "yeah, night" answers a
// day-or-night question (BUG-29). Plain "right" isn't one either; "right then" is.
const NIGHT_OPENER = '(?:(?:ok(?:ay)?|alright|all right)(?: then)?|right then|thanks(?: so much| a lot)?|'
  + 'thank you(?: so much| very much)?|cheers(?: mate)?)';
// Words that close the conversation.
const CLOSING = "(?:bye bye|bye|goodbye|good night|goodnight|see ya(?: later)?|see you(?: later| soon| tomorrow)?|"
  + "catch you later|talk (?:to you )?(?:later|soon)|stop listening|end conversation|nothing else|that will be all|that'?ll be all)";

const END_PHRASES = [
  /^(?:ok(?:ay)?|right|cool|great|perfect|thanks|thank you|cheers|no)?[,.! ]*(?:that'?s|that is) (?:all|it|everything)\b/,
  /^(?:ok(?:ay)?[,.! ]*)?(?:thanks|thank you|cheers)[,.! ]*(?:that'?s|that is) (?:all|it)\b/,
  // Closing words, after at most three short friendly openers ("okay goodbye", "thanks bye",
  // "right then, see you later", "yeah bye", "thank you so much, goodnight"). The owner's run 4.
  new RegExp(`^(?:${OPENER} ){0,3}(?:${CLOSING})\\b`),
  // "night" alone is too short to trust; after a friendly opener ("okay night", "thanks, night")
  // it's a goodbye. "night night" is one with or without an opener.
  new RegExp(`^(?:${NIGHT_OPENER} ){1,3}night\\b`),
  new RegExp(`^(?:${NIGHT_OPENER} ){0,3}night night\\b`),
  // "cheers mate" as the whole goodbye (not "cheers mate thanks", which may go on).
  new RegExp(`^(?:${NIGHT_OPENER} ){0,2}cheers mate$`),
  /^(?:no[,.! ]+)?(?:i'?m|i am) (?:done|good|all set)\b/,
];

// After the closing words, only these wrap-up phrases may follow (in any order), so natural
// endings work ("that's all I needed", "that's it for me, see you later") but carrying on or
// choosing does not ("that's all wrong", "that's it, that's the one", "...and this afternoon?").
// A small explicit list on purpose (BUG-3, BUG-11, BUG-15): add phrases here if the owner uses others.
const WRAP_UP = [
  'thanks', 'thank you', 'thanks a lot', 'thanks so much', 'thank you very much', 'thank you so much',
  'cheers', 'mate', 'bye', 'goodbye', 'bye bye', 'see you', 'see you later', 'see you soon', 'talk later', 'talk soon',
  'see ya', 'see ya later', 'catch you later', 'talk to you later', 'talk to you soon', 'later', 'goodnight',
  'for now', 'for today', 'for tonight', 'for the moment', 'for the day', 'for me', 'from me', 'then', 'please', 'really',
  'i needed', 'i need', 'i wanted', 'i needed to know', 'i wanted to know', 'i need to know',
  'i have to say', 'i wanted to say', 'i wanted to ask', "i'm done", 'i am done',
  'have a good day', 'have a nice day', 'have a good one', 'have a good night', 'have a good evening', 'good night',
  'ok', 'okay', 'cool', 'great', 'perfect', 'lovely',
];
const WRAP_UP_TAIL = new RegExp(`^(?:\\s*(?:${[...WRAP_UP].sort((x, y) => y.length - x.length).join('|')})\\b)*\\s*$`);

/** True when the owner is closing the conversation ("that's all", "thanks Atlas, that's it", "bye"). AC-2 */
export function isEndPhrase(text) {
  // Their calling the assistant by name ("thanks Atlas, that's all") doesn't change the meaning.
  const t = withoutName(normalise(text)).replace(/\s+/g, ' ').trim();
  if (!t || t.split(' ').length > 10) return false;
  return END_PHRASES.some((re) => {
    const m = re.exec(t);
    return !!m && WRAP_UP_TAIL.test(t.slice(m[0].length));
  });
}

export function normalise(text) {
  return String(text || '').toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- end of the owner's turn (AC-56)
// Words people trail off on mid-thought ("I was thinking we could… um… and"). If his words
// so far end on one of these, he is probably not finished.
const TRAILING = new Set([
  'and', 'but', 'so', 'or', 'because', 'cause', 'um', 'umm', 'uh', 'er', 'erm', 'hmm', 'like',
  'the', 'a', 'an', 'to', 'with', 'if', 'then', 'which', 'that', 'than', 'of', 'for', 'about',
  'in', 'on', 'at', 'from', 'my', 'your', 'his', 'her', 'our', 'their', 'is', 'are', 'was',
  'were', 'be', 'can', 'could', 'would', 'should', 'will', 'might', 'what', "what's", 'whats',
  'where', 'when', 'why', 'how', 'who', 'whether', 'also', 'maybe', 'just', 'some', 'any',
  'i', "i'm", 'we', "it's", 'its', 'there', 'this', 'these', 'those', 'not', "don't", 'and then',
]);
// Short replies that are complete on their own ("yes", "no thanks").
const SHORT_ANSWERS = new Set([
  'yes', 'no', 'yeah', 'yep', 'nope', 'sure', 'ok', 'okay', 'thanks', 'thank you', 'no thanks',
  'yes please', 'please', 'stop', 'wait', 'go on', 'carry on', 'right', 'correct', 'exactly',
  'hello', 'hi', 'hey', 'cheers', 'perfect', 'great', 'fine', 'got it', 'never mind',
]);

const QUESTION_START = new Set(['what', "what's", 'whats', 'how', "how's", 'where', "where's", 'who', "who's", 'when', 'why', 'which', 'is', 'are', 'do', 'does', 'did', 'can', 'could', 'will', 'would', 'should']);
const MODALS = new Set(['can', 'could', 'would', 'will', 'do', 'did', 'should']);

// Little words a question may end on. Prepositions only count in longer questions
// ("who is it for", "what are you talking about"), not in "how about" or "tell me about".
const QUESTION_END = new Set(['this', 'that', 'these', 'those', 'there', 'here', "it's", 'its', 'is', 'are', 'was', 'were', 'to', 'up', 'about', 'of', 'for', 'from', 'in', 'on', 'at']);
const PREPOSITIONS = new Set(['to', 'about', 'of', 'for', 'from', 'in', 'on', 'at']);
const LINKING = new Set(['is', 'are', 'was', 'were']);

function questionEndsHere(words) {
  const last = words[words.length - 1];
  const before = words[words.length - 2];
  const isQuestion = QUESTION_START.has(words[0]) || (words[0] === 'tell' && words[1] === 'me');
  if (!isQuestion || !QUESTION_END.has(last) || words.length < 2) return false;
  if (words.length === 2 && LINKING.has(last)) return false;                 // "what is…", "where are…"
  if (PREPOSITIONS.has(last) && (words.length < 4 || ['me', 'us', 'you'].includes(before))) return false; // "tell me about…"
  return true;
}

/**
 * Kind of pause after the owner's words so far (AC-56), judged from the words alone (no extra
 * Claude call):
 *   'unfinished'  trails off ("and", "so", "um", "what's the…"): wait longest
 *   'complete'    a question or a full statement, an end phrase, or a short complete reply
 *   'unsure'      anything else (one or two words, very short phrases)
 */
export function turnShape(text) {
  const t = normalise(text);
  if (!t) return 'unfinished';
  const words = t.split(' ');
  const last = words[words.length - 1];
  const lastTwo = words.slice(-2).join(' ');
  if (SHORT_ANSWERS.has(t) || isEndPhrase(text)) return 'complete';
  // "What's the weather like" ends on "like" but is a finished question.
  if (last === 'like' && QUESTION_START.has(words[0]) && words.length >= 4) return 'complete';
  if (TRAILING.has(last) || TRAILING.has(lastTwo)) {
    // A question can end on one of these little words ("what is this", "who's there",
    // "what are you up to", "tell me where it is"): then it is finished (BUG-22).
    return questionEndsHere(words) ? 'complete' : 'unfinished';
  }
  // Only the start of a request: "can you", "could you", "would you".
  if (words.length === 2 && MODALS.has(words[0]) && last === 'you') return 'unfinished';
  if (/\?\s*$/.test(String(text))) return 'complete';
  return words.length >= 4 ? 'complete' : 'unsure';
}

/** How long a quiet gap must last before his words are sent, in ms (constants passed in). */
export function endOfTurnWait(text, { completeMs, unsureMs, unfinishedMs }) {
  const shape = turnShape(text);
  return shape === 'complete' ? completeMs : shape === 'unfinished' ? unfinishedMs : unsureMs;
}
