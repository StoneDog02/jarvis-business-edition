// The Roadmap tab (BODYiQ): the work in order, what is blocked, due and stale, and the launch
// links, all worked out by code from Linear as it is now. No Claude, and nothing here changes
// Linear: Pin, Link and Remove change only ATLAS's own notes.

import { sourceProblem, monitoringLines, SOURCE_SCOPES } from './sources-tab.js';

const PROBLEMS = { 'not-found': 'Linear has no ticket with that identifier.', 'no-project': 'That ticket isn’t in a project.', bad: 'Type a ticket identifier, like BIQ-12.' };

export function createRoadmapTab({ scope }) {
  const st = { data: null, monitoring: null, msg: '', busy: false };

  async function call(name, extra, api) {
    st.busy = true; st.msg = '';
    api?.render();
    let out;
    try {
      const res = await fetch(`/api/linear/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: scope(), ...extra }) });
      out = await res.json();
    } catch { out = { ok: false, kind: 'offline' }; }
    st.busy = false;
    st.monitoring = out.monitoring || st.monitoring;
    if (out.ok) st.data = out.roadmap;
    else {
      st.msg = PROBLEMS[out.kind] || sourceProblem(out.kind);
      // Nothing old is left on screen once Linear is disconnected.
      if (out.kind === 'not-connected') st.data = null;
    }
    api?.render();
  }

  return {
    id: 'roadmap',
    label: 'Roadmap',
    visible: () => SOURCE_SCOPES.includes(scope()),
    async load() { st.data = null; await call('roadmap', {}); },
    render(_s, { esc }) {
      const d = st.data;
      const ticket = (t, buttons = '', note = '') => `
        <div class="mrow rmrow"><div class="grow">
          <div>${t.url ? `<a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">${esc(t.identifier)}</a>` : esc(t.identifier)} ${esc(t.title)}</div>
          <div class="meta">${esc([t.status, t.priority, t.due && `due ${t.due}`, t.project].filter(Boolean).join(' · '))}</div>
          ${note ? `<div class="meta">${note}</div>` : ''}
        </div><div class="btns">${buttons}</div></div>`;
      const button = (act, label, data) => `<button type="button" class="btn xs" data-act="${act}"${Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')}${st.busy ? ' disabled' : ''}>${label}</button>`;
      const pins = (t) => (t.pinned ? button('rm-unpin', 'Unpin', { id: t.identifier }) : button('rm-today', 'First today', { id: t.identifier }) + button('rm-first', 'Pin first', { id: t.identifier }));
      const reasons = (t) => [
        t.pinned && `<b>${esc(t.pinned)}</b>`,
        t.blocked.length ? `Blocked: ${esc(t.blocked.join('; '))}` : esc(t.why.join(' · ')),
        t.workstreams.length && `Linked by you: ${esc(t.workstreams.join(', '))}`,
        t.related.length && `Related in Linear: ${esc(t.related.join(', '))}`,
      ].filter(Boolean).join(' · ');
      const list = (title, items, empty) => `<h3 class="qh">${title} (${items.length})</h3>${items.length ? `<div class="mlist">${items.join('')}</div>` : `<p class="foot">${empty}</p>`}`;
      const head = `
        <div class="btns"><button type="button" class="btn primary" data-act="rm-refresh"${st.busy ? ' disabled' : ''}>${st.busy ? 'Reading Linear…' : 'Refresh Linear'}</button></div>
        ${st.msg ? `<p class="err" role="status">${esc(st.msg)}</p>` : ''}
        ${monitoringLines(st.monitoring, esc)}`;
      if (!d) return `${head}${st.busy ? '' : '<p class="foot">Nothing to show yet.</p>'}`;

      const work = (w) => {
        const risk = new Map(w.risks.map((r) => [r.identifier, r.flags.join(' and ')]));
        return `
          <h3 class="qh">${esc(w.name)}</h3>
          <p class="foot">${esc([w.targetDate ? `Target ${w.targetDate}, ${w.when}` : 'No target date', !w.linked.length ? 'no confirmed tickets, so risk is unknown' : w.risks.length ? `${w.risks.length} to look at` : 'no risk checks fired (not the same as on track)'].join(' · '))}</p>
          ${w.projects.map((p) => `<p class="foot">Whole project linked: ${esc(p.name || 'a project with no open tickets of yours')} ${button('rm-unlink-project', 'Remove', { ws: w.id, project: p.id })}</p>`).join('')}
          ${w.linked.length ? `<div class="mlist">${w.linked.map((t) => ticket(t, button('rm-unlink', 'Remove', { ws: w.id, id: t.identifier }), risk.has(t.identifier) ? `<b class="warnline">Needs a look: ${esc(t.identifier)} ${esc(risk.get(t.identifier))}</b>` : 'Confirmed by you')).join('')}</div>` : ''}
          ${w.possible.length ? `<p class="foot">Possible, not confirmed:</p><div class="mlist">${w.possible.map((t) => ticket(t,
    button('rm-link', 'Confirm', { ws: w.id, id: t.identifier }) + (t.project ? button('rm-link-project', 'Link its project', { ws: w.id, id: t.identifier }) : '') + button('rm-unlink', 'Not this', { ws: w.id, id: t.identifier }),
    `Suggested because ${esc(t.because)}`)).join('')}</div>` : ''}
          <div class="bizrow"><label class="fld grow"><span>Add a ticket to ${esc(w.name)}</span><input data-add="${esc(w.id)}" placeholder="BIQ-12" spellcheck="false"></label>${button('rm-add', 'Add', { ws: w.id })}</div>`;
      };
      return `${head}
        <p class="foot">Linear last read ${esc(new Date(d.checkedAt).toLocaleString())} · ${d.total} open tickets assigned to you${d.truncated ? ' (only some were read)' : ''}</p>
        ${list('Work in this order', d.ready.map((t) => ticket(t, pins(t), reasons(t))), 'Nothing is ready to work on.')}
        ${list('Blocked', d.blocked.map((t) => ticket(t, t.pinned ? pins(t) : '', reasons(t))), 'Nothing is recorded as blocked.')}
        ${list('Due within 7 days or overdue', d.due.map((t) => ticket(t, '', t.due < d.today ? '<b class="warnline">Overdue</b>' : '')), 'Nothing is due soon.')}
        ${list('Stale', d.stale.map((t) => ticket(t, '', `No update for ${t.days} days`)), 'Nothing has gone stale.')}
        ${d.workstreams.map(work).join('')}
        <p class="foot">Pins and links are ATLAS’s own notes. They don’t change anything in Linear.</p>`;
    },
    async onAct(act, b, _s, api) {
      if (!act.startsWith('rm-')) return;
      const name = act.slice('rm-'.length);
      const { id: identifier, ws: workstream, project } = b.dataset;
      if (name === 'refresh') await call('refresh', {}, api);
      else if (['today', 'first', 'unpin'].includes(name)) await call('pin', { identifier, action: name }, api);
      else if (name === 'add') {
        const typed = api.sheet().querySelector(`[data-add="${CSS.escape(workstream)}"]`)?.value || '';
        await call('workstream', { workstream, identifier: typed, action: 'link' }, api);
      } else await call('workstream', { workstream, identifier, project, action: name }, api);
    },
  };
}
