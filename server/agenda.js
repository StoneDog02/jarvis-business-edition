// The combined agenda: every connected account's main calendar, merged, each event labelled with
// where it came from. Calendar only: email, Drive and enquiries stay with their own workspace.
//
// Nothing here writes. A change always goes to exactly one account (`target`).
//
// Details from an account other than the window's own ("foreign") are for the reply that asked for
// them only; server/app.js keeps a marker in their place.

import { fetchEvents, eventPeople, whyFailed } from './tools/google.js';

export { whyFailed };
import { notePeople } from './tools/people.js';

const GOOGLE_KINDS = ['google-login', 'google-permission', 'google-missing', 'google-timeout', 'google-error'];
/**
 * One event per real event: copies of a shared or invited event are merged when Google's own
 * shared id (iCalUID), start and end all match. Anything less certain stays separate.
 * @param lists  [{ source, events }]
 */
export function mergeEvents(lists, here = null) {
  const groups = new Map();
  let lone = 0;
  for (const { source, events } of lists) {
    for (const e of events) {
      const key = e.uid ? `${e.uid}|${+e.start}|${+e.end}` : `lone-${lone++}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ event: e, source });
    }
  }
  return [...groups.values()].map((copies) => {
    // The organiser's copy says the most; a free/busy share only says "Busy".
    const rank = (c) => (c.event.own ? 4 : 0) + (c.event.title !== 'Busy' ? 2 : 0) + (c.source.id === here ? 1 : 0);
    const best = [...copies].sort((a, b) => rank(b) - rank(a))[0];
    return {
      ...best.event,
      declined: copies.every((c) => c.event.declined),
      blocks: copies.some((c) => c.event.blocks),
      label: [...new Set(copies.map((c) => c.source.label))].join(' + '),
      copies: copies.map((c) => ({ id: c.event.id, account: c.source.id, scope: c.source.scope, own: c.event.own })),
      // Where a change to this event would go: the copy they organise, else this window's own.
      from: (() => { const c = copies.find((x) => x.event.own) || copies.find((x) => x.source.id === here) || best; return { id: c.event.id, account: c.source.id, scope: c.source.scope }; })(),
    };
  }).sort((a, b) => a.start - b.start);
}

/**
 * @param accounts    server/google-profiles.js
 * @param workspaces  the workspace store
 * @param readerFor   (scope, stamp?) => a read-only Google runner for that scope's account
 */
export function createAgenda({ accounts, workspaces, readerFor }) {
  const scopes = () => workspaces.list().flatMap((w) => [
    { id: w.id, names: [w.id, w.name] },
    ...w.projects.map((p) => ({ id: `${w.id}/${p.id}`, names: [`${w.id}/${p.id}`, p.id, p.name, `${w.name} / ${p.name}`] })),
  ]);
  const source = (scope) => { const a = accounts.resolve(scope); return { id: a.id, scope, label: a.label, email: a.email, connected: a.connected, stamp: a.stamp }; };
  const find = (word) => scopes().find((s) => s.names.some((n) => n.toLowerCase() === word))?.id ?? null;
  const unknown = (word) => ({ error: `There is no calendar called "${String(word).slice(0, 40)}". The ones here: ${scopes().map((s) => s.id).join(', ')}. Ask the owner which one they mean.` });

  /** For one window. `here`: its workspace or project. */
  function forScope(here) {
    const mine = () => accounts.resolve(here).id;
    // This window's own account is always read as this window, so changing it mid-answer is caught.
    const at = (scope) => source(accounts.resolve(scope).id === mine() ? here : scope);
    return {
      get here() { return mine(); },
      several: () => accounts.everyAccount().length > 1,
      source,
      /** Which calendars to read: '' or 'all', 'here', or a workspace or project by name. */
      pick(word) {
        const w = String(word ?? '').trim().toLowerCase();
        if (!w || w === 'all') return { sources: accounts.everyAccount().map((a) => at(a.scope)) };
        const scope = w === 'here' ? here : find(w);
        if (!scope) return unknown(word);
        const s = at(scope);
        const asked = workspaces.label(scope);
        return { sources: [s], note: s.label !== asked ? `${asked} has no Google account of its own: these are from the ${s.label} account. Say so.` : '' };
      },
      /** The one calendar a change goes to. '' means this window's own. */
      target(word) {
        const w = String(word ?? '').trim().toLowerCase();
        const named = !w || w === 'here' ? here : find(w);
        if (!named) return unknown(word);
        const s = source(named);
        const foreign = s.id !== mine();
        // The same account as this window's is this window's calendar.
        const scope = foreign ? named : here;
        return { ...s, scope, foreign, reader: readerFor(scope, accounts.resolve(scope).stamp) };
      },
      /** Read `sources` together. A source that fails is listed; the others still answer. */
      async read(sources, from, to, session = null) {
        const current = mine();
        const results = await Promise.all(sources.map(async (s) => {
          let raw = [];
          const reader = readerFor(s.scope);
          const watch = { call: async (m, p) => { const data = await reader.call(m, p); raw = Array.isArray(data?.items) ? data.items : []; return data; } };
          try {
            const events = await fetchEvents(watch, from, to);
            // Guests of another account's events are never remembered here, so never emailed from here.
            if (session && s.id === current) notePeople(session, raw.filter((i) => i?.status !== 'cancelled').flatMap(eventPeople));
            return { source: s, events };
          } catch (err) {
            if (!GOOGLE_KINDS.includes(err?.kind)) throw err;
            return { source: s, events: [], failed: err };
          }
        }));
        const read = results.filter((r) => !r.failed);
        const events = mergeEvents(read, current);
        return {
          events,
          failed: results.filter((r) => r.failed).map((r) => ({ label: r.source.label, kind: r.failed.kind, error: r.failed })),
          labels: read.map((r) => r.source.label),
          foreign: events.some((e) => e.copies.some((c) => c.account !== current)),
        };
      },
    };
  }
  return { forScope };
}
