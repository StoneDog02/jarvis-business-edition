// Memory tools (Step 2, AC-15 to AC-20). Claude calls these; they run here, on the Mac.
// Saving never makes the owner wait: Claude speaks first and saves at the end of its reply, and the
// brain doesn't ask Claude for more once a save is done (needsReply: false). Forgetting only
// *proposes* what would go; nothing is deleted until the owner says yes or clicks Forget.
//
// Each tool: { definition, needsApproval, run(input, ctx) -> { result, needsReply, events } }
// ctx: { store, session: { conversationId, pendingForget, lastChangeId }, newId() }

import { GROUPS } from '../memory.js';

const str = (v) => (typeof v === 'string' ? v : '');
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 20) : []);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAVE_FAILED = 'Saving failed. Tell the owner: "I couldn\'t save that to memory. Your Mac may be low on space."';

function saveFailed(err) {
  if (err?.kind !== 'save' && err?.kind !== 'input') throw err;
  return { result: SAVE_FAILED, needsReply: true, isError: true, events: [{ type: 'memory', kind: 'failed' }] };
}

export const rememberTool = {
  definition: {
    name: 'remember',
    description: 'Save one lasting fact or preference about the owner so you remember it in future conversations: '
      + 'when they say "remember that…", or mentions something lasting (where they live, their projects, the people in their life, '
      + 'how they like things done). Write the fact as one short plain sentence to them, in the second person, for example '
      + '"You prefer meetings after 10am." Speak your reply first and call this at the end of it. Never save passwords, '
      + 'card or bank numbers, or passing small talk. If it changes a fact already in Saved memory, use update_memory instead.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        fact: { type: 'string', description: 'The fact, as one short sentence to the owner ("Your band is called Northern Static.").' },
        group: { type: 'string', enum: GROUPS, description: 'Where it belongs on the Memory page.' },
      },
      required: ['fact', 'group'],
      additionalProperties: false,
    },
  },
  needsApproval: false,   // Jarvis's own memory, shown with a "Saved to memory" note and Undo (AC-16)
  run(input, { store, session }) {
    try {
      const fact = str(input.fact);
      const { fact: saved, changeId, duplicate } = store.addFact({ text: fact, group: str(input.group), source: sourceOf(session) });
      // Said again: it's already in memory, so nothing new is saved and no note is shown (BUG-33).
      if (duplicate) return { result: 'Already saved: nothing changed.', needsReply: false, events: [] };
      session.lastChangeId = changeId;
      return { result: 'Saved.', needsReply: false, events: [{ type: 'memory', kind: 'saved', changeId, text: saved.text }] };
    } catch (err) { return saveFailed(err); }
  },
};

export const updateMemoryTool = {
  definition: {
    name: 'update_memory',
    description: 'Replace a fact in Saved memory that has changed (for example they have moved, so "You live in Manchester." '
      + 'becomes "You live in Leeds."). The old fact is replaced, never kept beside the new one. Speak your reply first '
      + 'and call this at the end of it.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        fact_id: { type: 'string', description: 'The id in brackets of the fact being replaced, for example "f3".' },
        fact: { type: 'string', description: 'The new fact, as one short sentence to the owner.' },
      },
      required: ['fact_id', 'fact'],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  run(input, { store, session }) {
    try {
      const out = store.updateFact(str(input.fact_id), str(input.fact), { source: sourceOf(session) });
      if (!out) return rememberTool.run({ fact: input.fact, group: 'Other' }, { store, session });   // unknown id: save it new
      session.lastChangeId = out.changeId;
      return { result: 'Updated.', needsReply: false, events: [{ type: 'memory', kind: 'updated', changeId: out.changeId, text: out.fact.text, was: out.was }] };
    } catch (err) { return saveFailed(err); }
  },
};

export const undoLastSaveTool = {
  definition: {
    name: 'undo_last_save',
    description: 'Undo the fact you just saved or updated in this conversation, when the owner says "don\'t remember that" or '
      + '"no, don\'t save that". It removes the new fact, or puts the old one back.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  needsApproval: false,
  run(input, { store, session }) {
    const changeId = session.lastChangeId;
    const done = changeId ? store.undo(changeId) : null;
    session.lastChangeId = null;
    if (!done) return { result: 'There was nothing to undo: nothing was saved in this conversation just now.', needsReply: true };
    return { result: 'Undone.', needsReply: false, events: [{ type: 'memory', kind: 'undone', changeId }] };
  },
};

export const forgetTool = {
  definition: {
    name: 'forget',
    description: 'When the owner asks you to forget something ("forget that I\'m planning a surprise party"). This does not '
      + 'delete anything yet: it shows them a "Forget this?" card listing exactly what would go: the saved facts, and every '
      + 'passage of past conversations that mentions it (ticked), plus nearby exchanges they can tick too, shown in '
      + 'full. They confirm with yes or the Forget button. Call it first, before saying anything, then say what its result '
      + 'tells you to.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        fact_ids: { type: 'array', items: { type: 'string' }, description: 'Ids in brackets of the saved facts to forget (may be empty).' },
        phrases: { type: 'array', items: { type: 'string' }, description: 'Short phrases, matched as whole words, that name the subject and its distinctive details you know of (names, places, dates), as they would appear in past conversations, for example ["surprise party", "boathouse"]. Avoid common words.' },
      },
      required: ['fact_ids', 'phrases'],
      additionalProperties: false,
    },
  },
  needsApproval: false,   // their own memory: a "Forget this?" card, not an Approval card (memory.html 10)
  run(input, { store, session, newId }) {
    const ask = { factIds: strList(input.fact_ids), phrases: strList(input.phrases) };
    const found = store.findForForget({ ...ask, excludeId: session.conversationId });
    if (!found.facts.length && !found.passages.length) {
      session.pendingForget = null;
      return { result: 'Nothing saved matches, so there is nothing to forget. Tell the owner in one short sentence that names what they asked about, like this: "I don’t have a phone number saved, so there’s nothing to forget."', needsReply: true };
    }
    // The card only stands for their very next message (or a couple of minutes): see app.js (BUG-32).
    const proposal = {
      id: newId(), at: Date.now(), factIds: found.facts.map((x) => x.id), passages: found.passages, nearby: found.nearby,
      phrases: found.phrases, currentId: session.conversationId, conversations: found.conversations.length,
    };
    session.pendingForget = proposal;
    const where = found.conversations.length ? ` It will also remove it from ${found.conversations.length} past conversation${found.conversations.length === 1 ? '' : 's'}.` : '';
    return {
      result: `A "Forget this?" card now shows the owner ${found.facts.length} saved fact${found.facts.length === 1 ? '' : 's'} to forget.${where} Nothing is deleted until they say yes or clicks Forget. Say only: "Here's what I'll forget. Shall I?"`,
      needsReply: true,
      events: [{
        type: 'forget', proposalId: proposal.id,
        facts: found.facts.map((x) => ({ id: x.id, text: x.text })),
        conversations: found.conversations.length,
        // Shown in full on the card, so they see exactly what goes (stays on the Mac).
        passages: found.passages.map((p) => ({ id: p.id, startedAt: p.startedAt, lines: p.lines })),
        // "Also nearby?": shown unticked; they go only if they ticks them (BUG-44).
        nearby: found.nearby.map((p) => ({ id: p.id, startedAt: p.startedAt, lines: p.lines })),
      }],
    };
  },
};

export const searchPastTool = {
  definition: {
    name: 'search_past_conversations',
    description: 'Search the owner\'s past conversations with you, saved on this computer, when they ask about something you talked '
      + 'about before ("what did we decide about the band project last week?"). Only use it when they ask about the past. '
      + 'Answer only from what it returns; if it finds nothing, say honestly that you don\'t have it.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A few key words for the subject, for example "band project EP".' },
        after: { type: ['string', 'null'], description: 'Only conversations on or after this day (YYYY-MM-DD), or null.' },
        before: { type: ['string', 'null'], description: 'Only conversations on or before this day (YYYY-MM-DD), or null.' },
      },
      required: ['query', 'after', 'before'],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  run(input, { store, session }) {
    const day = (v) => (DAY.test(str(v)) ? v : null);
    const hits = store.searchConversations(str(input.query), { excludeId: session.conversationId, after: day(input.after), before: day(input.before) });
    if (!hits.length) return { result: 'No past conversation mentions that. Say honestly that you don\'t have it; don\'t guess.', needsReply: true };
    // Only the matching parts and the day go to Claude: no title made from other words (BUG-38).
    const text = hits.map((h) => {
      const when = new Date(h.startedAt).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
      return `Conversation on ${when}:\n` + h.snippets.map((s) => `${s.role === 'user' ? 'The owner' : 'The app'}: ${s.text}`).join('\n');
    }).join('\n\n');
    const top = hits[0];
    return {
      result: `Matching parts of past conversations (only these parts, not whole conversations):\n\n${text}`,
      needsReply: true,
      events: [{ type: 'source', conversation: { id: top.id, title: top.title, startedAt: top.startedAt } }],
    };
  },
};

/** Where a fact came from, for the Memory page's "from a conversation" link. */
function sourceOf(session) {
  return session.conversationId ? { kind: 'conversation', conversationId: session.conversationId } : { kind: 'conversation' };
}

export const MEMORY_TOOLS = [rememberTool, updateMemoryTool, undoLastSaveTool, forgetTool, searchPastTool];
