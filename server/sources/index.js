// The connected sources a workspace can have. One adapter per kind of service; Linear is the
// first. An adapter says where it is offered and what it can do, tests a key, and supplies the
// tools and notes Claude gets while it is connected:
//
//   { type, name, scopes, capabilities, sourceOfTruth,
//     checkKey(key) -> { ok: true, key } | { ok: false }
//     identify(key) -> { account, organization }        (throws an Error with `kind`)
//     tools: [{ definition, needsApproval, lookup, run }]
//     prompt(record) -> text added after the fixed instructions }
//
// A source belongs to exactly one workspace: a project or another workspace never sees it.

import { createSourceStore } from './store.js';

export function createSources({ root = null, logs = null, adapters = [], now = () => Date.now() } = {}) {
  const store = createSourceStore({ root, logs });
  const byType = new Map(adapters.map((a) => [a.type, a]));
  const offered = (scope, type) => (byType.get(type)?.scopes.includes(scope) ? byType.get(type) : null);

  /** What the page may show. Never the key, nor where it is kept. */
  function view(scope, type) {
    const adapter = offered(scope, type);
    if (!adapter) return { available: false, connected: false };
    const record = store.get(scope, type);
    return {
      available: true, type, name: adapter.name, connected: !!record,
      capabilities: record?.capabilities ?? adapter.capabilities,
      sourceOfTruth: adapter.sourceOfTruth,
      account: record?.account ?? null, organization: record?.organization ?? null,
      health: record?.health ?? null, connectedAt: record?.connectedAt ?? null,
    };
  }

  /** Test a key, and only then save it. A key that fails leaves the old connection as it was. */
  async function connect(scope, type, pasted) {
    const adapter = offered(scope, type);
    if (!adapter) return { ok: false, kind: 'unavailable' };
    const checked = adapter.checkKey(pasted);
    if (!checked.ok) return { ok: false, kind: 'shape' };
    let who;
    try { who = await adapter.identify(checked.key); } catch (err) {
      logs?.event?.({ type: 'source', source: type, state: 'connect-failed', kind: err.kind || 'error' });
      return { ok: false, kind: err.kind || 'error' };
    }
    const saved = store.connect(scope, type, checked.key, {
      status: 'connected', capabilities: adapter.capabilities, sourceOfTruth: adapter.sourceOfTruth,
      account: who.account, organization: who.organization,
      health: { state: 'ok', problem: null, checkedAt: now() }, connectedAt: now(),
    });
    if (!saved) return { ok: false, kind: 'save' };
    logs?.event?.({ type: 'source', source: type, state: 'connected' });
    return { ok: true };
  }

  /**
   * Run one request with the saved key. Records how it went, and throws the answer away if the
   * key was replaced or removed while it was on its way.
   */
  async function use(scope, type, work) {
    const record = offered(scope, type) && store.get(scope, type);
    const key = record ? store.keyOf(scope, type) : '';
    if (!key) throw Object.assign(new Error('not connected'), { kind: 'not-connected' });
    const changed = () => store.get(scope, type)?.revision !== record.revision;
    const note = (problem) => { if (!changed()) store.setHealth(scope, type, { state: problem ? 'error' : 'ok', problem, checkedAt: now() }); };
    let out;
    try { out = await work(key, record); } catch (err) {
      // "Not found" is an answer, not a fault in the connection.
      if (err.kind && err.kind !== 'not-found') note(err.kind);
      throw err;
    }
    if (changed()) throw Object.assign(new Error('the connection changed'), { kind: 'changed' });
    note(null);
    return out;
  }

  /** "Check connection": ask who the saved key belongs to. */
  async function check(scope, type) {
    try {
      await use(scope, type, (key) => offered(scope, type).identify(key));
      return { ok: true };
    } catch (err) {
      return { ok: false, kind: err.kind || 'error' };
    }
  }

  function disconnect(scope, type) {
    if (!offered(scope, type)) return { ok: false, kind: 'unavailable' };
    if (!store.disconnect(scope, type)) return { ok: false, kind: 'save' };
    logs?.event?.({ type: 'source', source: type, state: 'disconnected' });
    return { ok: true };
  }

  /** The adapters connected in this workspace. */
  const connected = (scope) => adapters.filter((a) => offered(scope, a.type) && store.get(scope, a.type));

  return {
    view, connect, check, disconnect, use,
    record: (scope, type) => (offered(scope, type) ? store.get(scope, type) : null),
    /** Tools for this workspace only. */
    toolsFor: (scope) => connected(scope).flatMap((a) => a.tools),
    promptFor: (scope) => connected(scope).map((a) => a.prompt(store.get(scope, a.type))).join('\n\n'),
    /** Every saved key, so none can reach a log. */
    secrets: () => adapters.flatMap((a) => a.scopes.map((s) => store.keyOf(s, a.type))).filter(Boolean),
  };
}
