// The Memory page's endpoints (AC-19, AC-20, AC-21): POST /api/memory/<action>, JSON in and out.
// They run behind the same checks as every other endpoint (this computer's own Jarvis page only).
// Nothing here is logged except "could not save" without any memory content.

/** A plain yes or no to "Forget this?" (spoken or typed). Anything else is a new message. */
export function yesOrNo(text) {
  const t = String(text || '').toLowerCase().replace(/[.,!?]+/g, ' ').replace(/\bjarvis\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|forget it|please do|yes please|yes forget it|yes do it)( please)?$/.test(t)) return 'yes';
  if (/^(no|nope|keep|keep it|don't|do not|no thanks|no thank you|cancel|no keep it|no don't)$/.test(t)) return 'no';
  return null;
}

const text = (v, max = 400) => String(v ?? '').slice(0, max);

/**
 * @param ctx { memory, sessions, forget(proposal, factIds), logs }
 * @param send (res, code, obj)
 */
export function handleMemoryApi(pathname, body, res, ctx, send) {
  const { memory, sessions, scope } = ctx;
  // Only windows in the same workspace are touched.
  const here = () => sessions.all().filter((c) => c.meta.scope === scope.id);
  const action = pathname.slice('/api/memory/'.length);
  try {
    switch (action) {
      case 'list':
        // `notice`: a damaged facts file was put aside (BUG-39); the page says so.
        const notice = ctx.notice?.();
        send(res, 200, { facts: memory.listFacts(), conversations: memory.listConversations(), label: scope.label, inherited: ctx.inherited(), ...(notice ? { notice } : {}) });
        return;
      case 'search':
        send(res, 200, memory.search(text(body.q, 200)));
        return;
      case 'conversation': {
        const c = memory.getConversation(text(body.id, 64));
        if (!c) { send(res, 404, { kind: 'missing' }); return; }
        send(res, 200, { ...c, learned: memory.factsFrom(c.id).length });
        return;
      }
      case 'edit': {
        const t = text(body.text).trim();
        if (!t) { send(res, 400, { kind: 'empty' }); return; }
        const out = memory.updateFact(text(body.id, 20), t);
        if (!out) { send(res, 404, { kind: 'missing' }); return; }
        send(res, 200, { fact: out.fact });          // used from the very next reply (AC-19)
        return;
      }
      case 'delete': {
        const out = memory.deleteFact(text(body.id, 20));
        if (!out) { send(res, 404, { kind: 'missing' }); return; }
        send(res, 200, { fact: out.fact, changeId: out.changeId });   // Undo for 10 s
        return;
      }
      case 'undo': {
        const out = memory.undo(text(body.changeId, 20));
        send(res, out ? 200 : 404, { ok: !!out });
        return;
      }
      case 'delete-conversation': {
        const id = text(body.id, 64);
        const out = memory.deleteConversation(id, { withFacts: body.withFacts === true });
        // If it is a conversation still open in a window, Jarvis stops using it now (AC-21).
        for (const c of here()) if (c.meta.conversationId === id) { c.clear(); c.meta.conversationId = null; }
        send(res, 200, out);
        return;
      }
      case 'delete-all': {
        if (body.confirm !== 'delete') { send(res, 400, { kind: 'confirm' }); return; }
        const out = memory.deleteAll();
        for (const c of here()) { c.clear(); c.meta.conversationId = null; c.meta.pendingForget = null; c.meta.lastChangeId = null; }
        send(res, 200, out);
        return;
      }
      case 'forget': {
        // The "Forget this?" card's buttons (AC-20).
        const convo = sessions.get(body.sessionId);
        const proposal = convo.meta.pendingForget;
        // Moved on from, or left too long: the card no longer counts (BUG-32).
        if (!proposal || proposal.id !== body.proposalId) { send(res, 409, { kind: 'stale' }); return; }
        if (!ctx.cardOpen(convo.meta)) { convo.meta.pendingForget = null; send(res, 409, { kind: 'stale' }); return; }
        if (body.decision === 'forget') {
          const ids = Array.isArray(body.factIds) ? body.factIds.map((x) => text(x, 20)) : proposal.factIds;
          const passages = Array.isArray(body.passageIds) ? body.passageIds.map((x) => text(x, 80)) : null;
          send(res, 200, { ok: true, ...ctx.forget(convo.meta, proposal, ids, passages) });
        } else {
          convo.meta.pendingForget = null;
          send(res, 200, { ok: true });
        }
        return;
      }
      default:
        send(res, 404, { error: 'not found' });
    }
  } catch (err) {
    ctx.logs.error('memory', err.kind === 'save' ? err.message : 'memory request failed');
    send(res, 500, { kind: err.kind === 'save' ? 'save' : 'service' });
  }
}
