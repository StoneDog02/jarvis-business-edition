// The conversation record sent to Claude each turn.
//
// AC-7: the record only includes what Jarvis actually said. While a reply streams, the
// server stores what Claude *wrote*; the browser then reports what was *spoken* (all of it,
// or the part before The owner interrupted). The spoken version replaces the written one before
// the next request is built, so Claude knows exactly which part it did and didn't say.
//
// Only text is kept. Claude's thinking blocks are not replayed between turns, which keeps
// this record safe to correct after an interruption (the API's "preserved thinking" check
// only applies to thinking blocks that are sent back).

// Long chats are trimmed to the most recent turns to keep requests small and fast. The whole
// conversation is saved on the Mac separately (server/memory.js) and searched from there.
export const MAX_TURNS = 60;

export const INTERRUPTED_NOTE =
  '(Note for the assistant: The owner started talking over your last reply, so you stopped. ' +
  'Only the words shown in your last reply were actually said out loud; nothing after them was heard.)';

export function createConversation() {
  const turns = []; // { role: 'user'|'assistant', text, timeNote?, id?, interrupted?, settled? }
  let nextId = 1;

  function findReply(id) {
    return turns.find((t) => t.role === 'assistant' && t.id === id);
  }

  return {
    // Memory (Step 2): this window's saved conversation id, a "Forget this?" waiting for their
    // answer, and the last fact saved (for "don't remember that").
    meta: { conversationId: null, pendingForget: null, lastChangeId: null },

    /**
     * Add the owner's words and open a reply slot. Returns the reply id.
     * `saved`: where their words were saved in the conversation file (memory.addTurn), if they were.
     */
    begin(userText, timeNote = '', saved = null) {
      turns.push({ role: 'user', text: userText, timeNote, saved });
      const id = nextId++;
      turns.push({ role: 'assistant', id, text: '', settled: false });
      while (turns.length > MAX_TURNS) turns.shift();
      return id;
    },

    /** Store what Claude wrote (used if the browser never reports what was spoken). */
    written(id, text) {
      const t = findReply(id);
      if (t && !t.settled) t.text = t.marker ?? text;
    },

    /**
     * This reply uses details that mustn't be carried into later turns (another workspace's
     * calendar): only `marker` is ever kept of it, whatever was written or spoken.
     */
    seal(id, marker) {
      const t = findReply(id);
      if (t && !t.settled) t.text = t.marker = marker;
    },
    markerOf: (id) => findReply(id)?.marker ?? null,

    /** Record what was actually said. Once settled, a turn never changes again. */
    spoken(id, text, interrupted) {
      const t = findReply(id);
      if (!t || t.settled) return false;
      t.text = t.marker ?? String(text || '');
      // A marker has no "words actually said" for the interruption note to point at.
      t.interrupted = !t.marker && !!interrupted;
      t.settled = true;
      return true;
    },

    /** Where the spoken reply was saved in the conversation file (memory.addTurn). */
    savedAs(id, saved) {
      const t = findReply(id);
      if (t) t.saved = saved;
    },

    /** A reply that failed with nothing said: forget it and the question, so "Try again" resends cleanly. */
    abandon(id) {
      const i = turns.findIndex((t) => t.role === 'assistant' && t.id === id);
      if (i < 0) return;
      const removeFrom = i > 0 && turns[i - 1].role === 'user' ? i - 1 : i;
      turns.splice(removeFrom, i - removeFrom + 1);
    },

    /** Build the Claude `messages` array. */
    toMessages() {
      const out = [];
      let pendingNote = false;
      for (const t of turns) {
        if (t.role === 'assistant') {
          const text = t.text.trim();
          if (text) out.push({ role: 'assistant', content: text });
          // An interruption before anything was said leaves no assistant turn at all.
          pendingNote = !!t.interrupted;
          continue;
        }
        // Notes are stored with the turn, so earlier messages never change between requests.
        const notes = [];
        if (pendingNote) notes.push({ type: 'text', text: INTERRUPTED_NOTE });
        if (t.timeNote) notes.push({ type: 'text', text: t.timeNote });
        const content = notes.length ? [...notes, { type: 'text', text: t.text }] : t.text;
        pendingNote = false;
        // Two user turns in a row (after an empty interrupted reply) are fine: the API joins them.
        out.push({ role: 'user', content });
      }
      // The API requires the first message to be from the user.
      while (out.length && out[0].role !== 'user') out.shift();
      return out;
    },

    /**
     * "Forget" (AC-20): the turns removed from this conversation's file are removed here too,
     * exactly those and nothing more (BUG-46). `savedTurns`: a Set of indexes in the file.
     */
    redactSaved(savedTurns, replacement) {
      for (const t of turns) if (t.saved != null && savedTurns.has(t.saved)) t.text = replacement;
    },

    /** The conversation was deleted on the Memory page (AC-21): Jarvis stops using it. */
    clear() { turns.length = 0; },

    get length() { return turns.length; },
  };
}

/** Keeps one conversation per browser window session. */
export function createSessions(limit = 5) {
  const map = new Map();
  return {
    get(sessionId) {
      const key = String(sessionId || 'default').slice(0, 64);
      if (!map.has(key)) {
        map.set(key, createConversation());
        while (map.size > limit) map.delete(map.keys().next().value);
      }
      return map.get(key);
    },
    /** Every open conversation (for forgetting and deleting across all of them). */
    all() { return [...map.values()]; },
    /** Delete everything (Privacy page): every open conversation starts afresh. */
    clear() { map.clear(); },
  };
}
