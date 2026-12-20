// Jarvis's memory (Step 2, AC-15 to AC-22): saved facts and past conversations, kept only on
// this computer as plain JSON files inside data/ (git-ignored, never uploaded):
//   data/memory/facts.json              the facts Jarvis remembers about the owner
//   data/conversations/<date-id>.json   one file per conversation: only what was actually said
// Folders are private to the owner's Mac account (0700), files too (0600). Every write goes to a
// temporary file first and is then renamed into place, so a crash never leaves half a file.
// Nothing here is ever logged.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensurePrivateDir } from './logs.js';
import { cutText } from './text.js';

export const GROUPS = ['About you', 'Preferences', 'Projects', 'People', 'Other'];
export const MAX_FACT_CHARS = 400;
export const REDACTED = '(Removed at your request.)';
const CONVERSATION_ID = /^\d{4}-\d{2}-\d{2}-\d{6}-[0-9a-f]{4}$/;
const FACT_ID = /^f\d{1,9}$/;
// Common words that say nothing about what a past conversation was about.
const STOP_WORDS = new Set(('what did we our the and but for with about that this those these was were have has had you your '
  + 'are any can could would should will shall how when where which who why last week weeks month ago yesterday today '
  + 'tell remind talk talked said say decide decided discuss discussed me my mine its it\'s there their them they then '
  + 'than from into onto just also some something anything again earlier before previous conversation conversations').split(' '));

/** Words worth searching for: lower case, at least 3 letters, not filler. */
export function searchWords(text) {
  const words = String(text || '').toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  return [...new Set(words.map((w) => w.replace(/'s$/, '')).filter((w) => w.length >= 3 && !STOP_WORDS.has(w)))];
}
const stem = (w) => w.slice(0, 5);

/** A short title from the owner's first words (no extra Claude call, so no cost). */
export function titleFrom(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'Conversation';
  if (t.length <= 48) return t.replace(/[.?!]+$/, '');
  const cut = t.slice(0, 48);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 24)).replace(/[,.;:]+$/, '') + '…';
}

function cleanText(text) {
  return cutText(String(text ?? '').replace(/\s+/g, ' ').trim(), MAX_FACT_CHARS).trim();
}

/** "[f1]", "F1", " f1 " -> "f1" (Claude may write the id a little differently; BUG-33). */
export function normalFactId(id) {
  const m = String(id ?? '').match(/f\s*0*(\d{1,9})/i);
  return m ? `f${m[1]}` : String(id ?? '');
}
/** The same fact said twice: compare without case, spacing or a final full stop (BUG-33). */
const sameFact = (a, b) => a.toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim() === b.toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim();

/** Whole words only, in any language: "art" matches "I like art", never "start" (BUG-35). */
export function wholeWord(phrase) {
  const esc = String(phrase).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'iu');
}
export function mentionsAny(text, phrases) {
  return phrases.some((p) => wholeWord(p).test(String(text || '')));
}

/** The Mac's own calendar day for a time (not the UTC day; BUG-41). */
export function localDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Words too common to tie a passage to a subject ("planning", "need"…), on top of STOP_WORDS.
const GENERIC = new Set(('planning plan plans going want wants need needs like likes think thing things time times '
  + 'good great nice okay sure yes yeah please thanks thank sorry let lets got get make made know really just well '
  + 'one two first next back also will would could should i\'m i\'ll i\'ve i\'d you\'re lovely got sounds right').split(' '));
/** The words that say what a passage is about (no filler, no generic words). */
export function contentWords(text) {
  return searchWords(text).filter((w) => !GENERIC.has(w));
}

// Short everyday words (under 3 letters, so not in STOP_WORDS) that name nothing on their own.
const SHORT_FILLER = new Set('a an i it is of to in on at be so or do as by up if he us am oh ok we me my'.split(' '));
/** A phrase made only of filler ("the", "that", "my"): it names nothing, so it matches nothing (BUG-49). */
export function fillerOnly(phrase) {
  const words = String(phrase || '').toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  return words.map((w) => w.replace(/'s$/, '')).every((w) => STOP_WORDS.has(w) || GENERIC.has(w) || SHORT_FILLER.has(w));
}

/**
 * Exchanges (indexes into `ex`) as passages, with their lines in full: neighbours joined when
 * `join`, otherwise one passage (one tick box) per exchange.
 */
function runs(c, ex, set, join = true) {
  const out = [];
  let cur = null;
  for (const k of [...set].sort((a, b) => a - b)) {
    if (join && cur && cur.last === k - 1) { cur.turns.push(...ex[k]); cur.last = k; continue; }
    cur = { last: k, turns: [...ex[k]] };
    out.push(cur);
  }
  return out.map((p) => ({
    id: `${c.id}#${p.turns[0]}`,
    conversationId: c.id,
    startedAt: c.startedAt,
    turns: p.turns,
    lines: p.turns.map((i) => ({ role: c.turns[i].role, text: c.turns[i].text })),
  }));
}

/**
 * A conversation's turns grouped into exchanges: their message and Jarvis's reply(ies) after it.
 * Returns arrays of turn indexes.
 */
function exchanges(turns) {
  const out = [];
  turns.forEach((t, i) => {
    if (t.role === 'user' || !out.length) out.push([i]); else out.at(-1).push(i);
  });
  return out;
}

/**
 * @param root  the data folder (projects/jarvis/data), or null to keep everything in working
 *              memory only (used by tests that don't care about memory)
 */
export function createMemoryStore({ root = null, now = () => new Date() } = {}) {
  const memDir = root && path.join(root, 'memory');
  const convDir = root && path.join(root, 'conversations');
  const factsFile = memDir && path.join(memDir, 'facts.json');
  let facts = null;          // loaded on first use: { nextId, items: [...] }
  const convCache = new Map();   // conversation id -> data (memory-only stores keep them here)
  const changes = new Map();     // undo records: changeId -> { kind, fact, before }
  let changeNo = 0;
  let notice = null;             // { kind: 'unreadable', file } after a damaged facts file was put aside
  let factsBlocked = false;      // the damaged file couldn't be moved aside: never write over it

  // ---------------------------------------------------------------- files
  function privateDir(dir) {
    ensurePrivateDir(root);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  /** Write the whole file to a temporary name first, then rename it into place (atomic). */
  function writeJson(file, data) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    try {
      privateDir(path.dirname(file));      // a folder that can't be made is a failed save too
      fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to tidy */ }
      throw Object.assign(new Error(`could not save memory: ${err.code || err.message}`), { kind: 'save' });
    }
  }
  function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }

  // ---------------------------------------------------------------- facts
  function loadFacts() {
    if (facts) return facts;
    const saved = factsFile ? readJson(factsFile) : null;
    if (saved && Array.isArray(saved.items)) {
      facts = { nextId: Number(saved.nextId) || 1, items: saved.items };
    } else {
      facts = { nextId: 1, items: [] };
      if (factsFile) checkUnreadable();
    }
    return facts;
  }
  /**
   * facts.json is there but can't be read (a hand edit, a damaged disk): never write over it
   * (BUG-39). It is renamed to facts.unreadable-<time>.json so it can be recovered, and Jarvis
   * starts a fresh list and says so once.
   */
  function checkUnreadable() {
    let st;
    try { st = fs.statSync(factsFile); } catch { return; }      // not there yet: a fresh start
    if (!st.isFile()) return;                                    // not a file: saving fails by itself
    try { fs.readFileSync(factsFile); } catch (err) {            // there but can't be opened: leave it alone
      factsBlocked = true;
      notice = { kind: 'unreadable', file: 'facts.json', blocked: true, error: err.code || 'read failed' };
      return;
    }
    putAside();                                                  // readable but not valid
  }
  /** facts.unreadable-<date>-<time>.json, plus -2, -3… if one was already put aside that second (BUG-45). */
  function asideName(d) {
    const p = (n) => String(n).padStart(2, '0');
    const name = `facts.unreadable-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.json`;
    let free = name;
    for (let n = 2; fs.existsSync(path.join(memDir, free)); n++) free = name.replace(/\.json$/, `-${n}.json`);
    return free;
  }
  function putAside() {
    const name = asideName(now());
    try {
      fs.renameSync(factsFile, path.join(memDir, name));
      notice = { kind: 'unreadable', file: name };
    } catch (err) {
      factsBlocked = true;
      notice = { kind: 'unreadable', file: 'facts.json', blocked: true, error: err.code || 'rename failed' };
    }
  }
  function saveFacts() {
    if (factsBlocked) throw Object.assign(new Error('could not save memory: the unreadable facts file could not be moved aside'), { kind: 'save' });
    if (factsFile) writeJson(factsFile, facts);
  }
  /** Change the facts, and put them back as they were if saving fails. */
  function changeFacts(fn) {
    const f = loadFacts();
    const before = { nextId: f.nextId, items: f.items.map((x) => ({ ...x })) };
    try { const out = fn(f); saveFacts(); return out; }
    catch (err) { facts = before; throw err; }
  }
  const findFact = (id) => loadFacts().items.find((x) => x.id === normalFactId(id)) || null;
  /** The fact is still exactly the version a change made (so Undo only undoes that; BUG-40). */
  const stillSame = (v) => { const f = v && findFact(v.id); return !!f && f.text === v.text && f.updatedAt === v.updatedAt; };
  /** Facts deleted for good (forget, a deleted conversation) can't come back through an old Undo (BUG-37). */
  function dropUndo(ids) { for (const [cid, ch] of changes) if (ids.has(ch.fact?.id) || ids.has(ch.before?.id)) changes.delete(cid); }
  function newChange(record) { const id = `c${++changeNo}`; changes.set(id, record); return id; }

  // ---------------------------------------------------------------- conversations
  const convFile = (id) => path.join(convDir, `${id}.json`);
  function loadConversation(id) {
    if (!CONVERSATION_ID.test(String(id))) return null;
    if (convCache.has(id)) return convCache.get(id);
    if (!convDir) return null;
    const data = readJson(convFile(id));
    if (data && Array.isArray(data.turns)) convCache.set(id, data);
    return data && Array.isArray(data.turns) ? data : null;
  }
  function saveConversation(data) {
    convCache.set(data.id, data);
    if (convDir) writeJson(convFile(data.id), data);
  }
  function allConversationIds() {
    const ids = new Set([...convCache.keys()]);
    if (convDir) {
      try { for (const f of fs.readdirSync(convDir)) if (f.endsWith('.json')) ids.add(f.slice(0, -5)); } catch { /* none yet */ }
    }
    return [...ids].filter((id) => CONVERSATION_ID.test(id));
  }
  function summary(c) {
    const first = c.turns.find((t) => t.role === 'user' && t.text !== REDACTED);
    return { id: c.id, title: titleFrom(first?.text), startedAt: c.startedAt, updatedAt: c.updatedAt, count: c.turns.length };
  }

  const store = {
    // ---------------------------------------------------------------- facts
    listFacts() { return loadFacts().items.map((x) => ({ ...x })); },
    getFact(id) { const f = findFact(id); return f ? { ...f } : null; },

    /** A new fact (AC-15, AC-16). Returns { fact, changeId } for Undo. */
    addFact({ text, group = 'Other', source = { kind: 'conversation' } }) {
      const clean = cleanText(text);
      if (!clean) throw Object.assign(new Error('empty fact'), { kind: 'input' });
      const same = loadFacts().items.find((x) => sameFact(x.text, clean));
      if (same) return { fact: { ...same }, changeId: null, duplicate: true };   // already known
      const at = now().toISOString();
      const fact = changeFacts((f) => {
        const item = { id: `f${f.nextId++}`, text: clean, group: GROUPS.includes(group) ? group : 'Other', learnedAt: at, updatedAt: at, source };
        f.items.push(item);
        return item;
      });
      return { fact: { ...fact }, changeId: newChange({ kind: 'saved', fact: { ...fact } }) };
    },

    /** A changed fact replaces the old one, never sits beside it (AC-18). */
    updateFact(id, text, { source } = {}) {
      const clean = cleanText(text);
      if (!clean) throw Object.assign(new Error('empty fact'), { kind: 'input' });
      const old = findFact(id);
      if (!old) return null;
      const before = { ...old };
      const fact = changeFacts(() => {
        const item = findFact(old.id);
        item.text = clean;
        item.was = before.text;
        item.updatedAt = now().toISOString();
        if (source) item.source = source;
        return item;
      });
      return { fact: { ...fact }, was: before.text, changeId: newChange({ kind: 'updated', fact: { ...fact }, before }) };
    },

    deleteFact(id) {
      const old = findFact(id);
      if (!old) return null;
      changeFacts((f) => { f.items = f.items.filter((x) => x.id !== old.id); });
      return { fact: { ...old }, changeId: newChange({ kind: 'deleted', fact: { ...old } }) };
    },

    /** Undo a save, an update or a delete. Returns what happened, or null if it can't be undone. */
    undo(changeId) {
      const c = changes.get(changeId);
      if (!c) return null;
      changes.delete(changeId);
      // Only that exact version is undone: if they have edited, replaced or deleted the fact since,
      // the old note's Undo does nothing (BUG-40, BUG-37).
      if (c.kind === 'saved') {
        if (!stillSame(c.fact)) return null;
        changeFacts((f) => { f.items = f.items.filter((x) => x.id !== c.fact.id); });
      } else if (c.kind === 'updated') {
        if (!stillSame(c.fact)) return null;
        changeFacts((f) => { const i = f.items.findIndex((x) => x.id === c.before.id); f.items[i] = { ...c.before }; });
      } else if (c.kind === 'deleted') {
        if (findFact(c.fact.id)) return null;
        changeFacts((f) => { f.items.push({ ...c.fact }); f.items.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))); });
      }
      return { kind: c.kind, fact: c.fact, before: c.before };
    },

    /**
     * The facts as Claude sees them, after the fixed instructions. The same facts always give
     * the same text, so the prompt cache is reused until something changes.
     */
    factsForPrompt() {
      const items = loadFacts().items;
      if (!items.length) return 'Saved memory: nothing yet. You have not saved anything about the owner so far.';
      const lines = items.map((x) => `[${x.id}] (${x.group}) ${x.text}`);
      return 'Saved memory: facts you have saved about the owner, stored on this computer. They can see, edit and delete them on the Memory page. '
        + 'Use them whenever they help. The ids in brackets are only for the memory tools: never say them aloud.\n' + lines.join('\n');
    },

    // ---------------------------------------------------------------- conversations (AC-17, AC-21)
    newConversationId() {
      const d = now();
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
    },

    /** Add one turn: the owner's words, or what Jarvis actually said (AC-7). */
    addTurn(id, { role, text, interrupted = false }) {
      const clean = String(text || '').trim();
      if (!clean || !CONVERSATION_ID.test(String(id))) return;
      const at = now().toISOString();
      const c = loadConversation(id) || { id, startedAt: at, updatedAt: at, turns: [] };
      c.turns.push(interrupted ? { role, text: clean, at, interrupted: true } : { role, text: clean, at });
      c.updatedAt = at;
      saveConversation(c);
      return c.turns.length - 1;   // where it is saved, so an open window can follow a forget (BUG-46)
    },

    /** A question that failed with nothing said is taken back, so "Try again" doesn't save it twice. */
    dropLastUserTurn(id) {
      const c = loadConversation(id);
      if (!c || c.turns.at(-1)?.role !== 'user') return;
      c.turns.pop();
      if (c.turns.length) saveConversation(c); else store.deleteConversation(id);
    },

    listConversations() {
      return allConversationIds().map(loadConversation).filter(Boolean).map(summary)
        .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    },

    getConversation(id) {
      const c = loadConversation(id);
      return c ? { ...summary(c), turns: c.turns.map((t) => ({ ...t })) } : null;
    },

    /** Facts learned in this conversation (offered for deletion with it). */
    factsFrom(id) { return loadFacts().items.filter((x) => x.source?.conversationId === id).map((x) => ({ ...x })); },

    /** Gone from the Mac and never used again (AC-21). Optionally with the facts learned in it. */
    deleteConversation(id, { withFacts = false } = {}) {
      if (!CONVERSATION_ID.test(String(id))) return { deleted: false, facts: 0 };
      const existed = !!loadConversation(id);
      convCache.delete(id);
      if (convDir) fs.rmSync(convFile(id), { force: true });
      let removed = 0;
      if (withFacts) {
        const learned = store.factsFrom(id).map((x) => x.id);
        removed = learned.length;
        if (removed) changeFacts((f) => { f.items = f.items.filter((x) => !learned.includes(x.id)); });
        dropUndo(new Set(learned));
      }
      return { deleted: existed, facts: removed };
    },

    /**
     * Local search of past conversations (AC-17). Only short matching snippets come back: they
     * are what may be sent to Claude (AC-22). `excludeId` leaves out the conversation going on now.
     */
    searchConversations(query, { excludeId = null, after = null, before = null, maxConversations = 3, maxSnippets = 4 } = {}) {
      const words = searchWords(query).map(stem);
      if (!words.length) return [];
      const found = [];
      for (const id of allConversationIds()) {
        if (id === excludeId) continue;
        const c = loadConversation(id);
        if (!c) continue;
        const day = localDay(c.startedAt);
        if ((after && day < after) || (before && day > before)) continue;
        const scored = [];
        c.turns.forEach((t, i) => {
          if (t.text === REDACTED) return;
          const have = new Set(searchWords(t.text).map(stem));
          const score = words.filter((w) => have.has(w)).length;
          if (score) scored.push({ i, score });
        });
        if (!scored.length) continue;
        scored.sort((a, b) => b.score - a.score || a.i - b.i);
        // Each matching turn, in the order they were said.
        const keep = new Set();
        // A question of their brings Jarvis's answer with it; nothing else comes along.
        for (const s of scored.slice(0, maxSnippets)) {
          keep.add(s.i);
          const next = c.turns[s.i + 1];
          if (c.turns[s.i].role === 'user' && next && next.role === 'assistant' && next.text !== REDACTED) keep.add(s.i + 1);
        }
        const snippets = [...keep].sort((a, b) => a - b).map((i) => ({ role: c.turns[i].role, text: c.turns[i].text.slice(0, 400) }));
        found.push({ ...summary(c), score: scored.reduce((n, s) => n + s.score, 0), snippets });
      }
      return found.sort((a, b) => b.score - a.score || String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, maxConversations);
    },

    /** The Memory page's search box: facts and conversations (AC-19). */
    search(query) {
      const q = String(query || '').trim().toLowerCase();
      if (!q) return { facts: store.listFacts(), conversations: store.listConversations() };
      const factsHit = store.listFacts().filter((x) => x.text.toLowerCase().includes(q));
      const convs = allConversationIds().map(loadConversation).filter(Boolean)
        .filter((c) => c.turns.some((t) => t.text !== REDACTED && t.text.toLowerCase().includes(q)))
        .map(summary).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
      return { facts: factsHit, conversations: convs };
    },

    // ---------------------------------------------------------------- forget (AC-20)
    /**
     * What "forget …" would remove (BUG-31, BUG-35, BUG-43, BUG-44). Phrases match whole words.
     *  - facts: the ones Claude named, plus any fact that mentions a phrase;
     *  - passages (ticked on the card): in every saved conversation, each exchange (their
     *    message and Jarvis's reply) that mentions the subject: a phrase as a whole, or all the
     *    distinctive words of a phrase or fact, in any order ("Sara's surprise party");
     *  - nearby (shown unticked, "Also nearby?"): in those conversations, the exchange right
     *    after a mention, and any other exchange that shares a key word with the subject or
     *    the mentions ("Sara is turning thirty soon", "On 5 December at the boathouse").
     * Only what they leaves ticked goes: deleting too little is safer than deleting something
     * unrelated. `excludeId` is the conversation going on now: cleaned by phrase, not listed.
     */
    findForForget({ factIds = [], phrases = [], excludeId = null }) {
      const ps = [...new Set(phrases.map((p) => cutText(String(p || '').trim(), 100)).filter((p) => p.length >= 2 && !fillerOnly(p)))];
      const ids = new Set(factIds.map(normalFactId));
      const items = loadFacts().items.filter((x) => ids.has(x.id) || (ps.length && mentionsAny(x.text, ps)));
      const none = { facts: items.map((x) => ({ ...x })), passages: [], nearby: [], conversations: [], phrases: ps };
      if (!ps.length && !items.length) return none;
      const subject = new Set([...items.map((x) => x.text), ...ps].flatMap(contentWords));
      // Each thing they asked to forget (a phrase or a fact) as its distinctive words. Sharing
      // only some of them ("Sara … office party" for "surprise party") is not a mention (BUG-47).
      const wholes = [...ps, ...items.map((x) => x.text)].map(contentWords).filter((ws) => ws.length >= 2);
      const passages = [];
      const nearby = [];
      for (const id of allConversationIds()) {
        if (id === excludeId) continue;
        const c = loadConversation(id);
        if (!c) continue;
        const ex = exchanges(c.turns).map((turnIdx) => turnIdx.filter((i) => c.turns[i].text !== REDACTED)).filter((t) => t.length);
        const textOf = (k) => ex[k].map((i) => c.turns[i].text).join(' ');
        const isMention = (k) => {
          if (ps.length && mentionsAny(textOf(k), ps)) return true;
          const words = new Set(contentWords(textOf(k)));
          return wholes.some((ws) => ws.every((w) => words.has(w)));
        };
        const core = new Set(ex.map((_, k) => k).filter(isMention));
        if (!core.size) continue;
        const keys = new Set([...subject, ...[...core].flatMap((k) => contentWords(textOf(k)))]);
        const near = new Set();
        ex.forEach((_, k) => {
          if (core.has(k)) return;
          if (core.has(k - 1) || contentWords(textOf(k)).some((w) => keys.has(w))) near.add(k);
        });
        passages.push(...runs(c, ex, core));
        // Each offered exchange has its own box: ticking one never takes its neighbour (BUG-51).
        nearby.push(...runs(c, ex, near, false));
      }
      return {
        facts: items.map((x) => ({ ...x })),
        passages,
        nearby,
        conversations: [...new Set(passages.map((p) => p.conversationId))],
        phrases: ps,
      };
    },

    /**
     * Delete for good: the facts, the passages listed on the card (only if unchanged), and in
     * the conversation going on now every turn that mentions a phrase (their "forget …" request).
     */
    applyForget({ factIds = [], passages = [], phrases = [], currentId = null }) {
      const ids = new Set(factIds.map(normalFactId));
      if (ids.size) changeFacts((f) => { f.items = f.items.filter((x) => !ids.has(x.id)); });
      const removedTurns = [];     // { conversationId, turn }: exactly what was removed on disk
      const byConversation = new Map();
      for (const p of passages) byConversation.set(p.conversationId, [...(byConversation.get(p.conversationId) || []), p]);
      let removed = 0;
      for (const [id, list] of byConversation) {
        const c = loadConversation(id);
        if (!c) continue;
        for (const p of list) {
          p.turns.forEach((i, n) => {
            const t = c.turns[i];
            if (t && t.text === p.lines[n].text) { removedTurns.push({ conversationId: id, turn: i }); t.text = REDACTED; removed++; }
          });
        }
        saveConversation(c);
      }
      const c = currentId && loadConversation(currentId);
      if (c && phrases.length) {
        let changed = false;
        c.turns.forEach((t, i) => {
          if (t.text === REDACTED || !mentionsAny(t.text, phrases)) return;
          removedTurns.push({ conversationId: currentId, turn: i }); t.text = REDACTED; changed = true; removed++;
        });
        if (changed) saveConversation(c);
      }
      dropUndo(ids);
      return { facts: ids.size, passages: removed, removedTurns };
    },

    /** Delete all memory (AC-21): every fact and every past conversation. */
    deleteAll() {
      const counts = { facts: loadFacts().items.length, conversations: allConversationIds().length };
      changeFacts((f) => { f.items = []; });
      for (const id of allConversationIds()) { convCache.delete(id); if (convDir) fs.rmSync(convFile(id), { force: true }); }
      changes.clear();
      return counts;
    },

    /** A note for the owner about the memory files (a damaged facts file put aside), or null. */
    get notice() { if (!facts) loadFacts(); return notice; },
    isFactId: (id) => FACT_ID.test(normalFactId(id)),
    isConversationId: (id) => CONVERSATION_ID.test(String(id)),
  };
  return store;
}
