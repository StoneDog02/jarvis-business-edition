// The Connected Sources tab (BODYiQ): Linear's connection, with Connect, Replace key, Check and
// Disconnect. A key is pasted here, sent once and never shown again.

import { assistantName } from './identity.js';

const post = async (path, body = {}) => {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ...await res.json(), ok: res.ok };
};

/** The workspaces that have a source to connect. The server enforces this; here it hides the tab. */
export const SOURCE_SCOPES = ['bodyiq'];

const PROBLEMS = {
  shape: 'That doesn’t look like a Linear key. Copy the whole key and paste it again.',
  auth: 'Linear refused that key.',
  forbidden: 'That key isn’t allowed to read your account. Give it the Read permission in Linear.',
  'rate-limit': 'Linear is limiting requests just now. Try again in a few minutes.',
  offline: 'Linear couldn’t be reached.',
  timeout: 'Linear didn’t answer in time.',
  'not-connected': 'Linear isn’t connected.',
  save: 'That couldn’t be saved on this computer. Try again.',
};
export const sourceProblem = (kind) => PROBLEMS[kind] || 'Something went wrong. Try again.';

const slotLabel = (slot) => { const [day, time] = String(slot || ' ').split(' '); return day ? `${new Date(`${day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time === '09:00' ? '9:00 AM' : '4:00 PM'} Denver time` : ''; };

/** When Linear was last checked, when it will be, and any failed read. */
export function monitoringLines(m, esc) {
  if (!m) return '';
  const at = (ms) => new Date(ms).toLocaleString();
  return `<p class="foot">Last successful check: ${esc(m.lastCheckAt ? at(m.lastCheckAt) : 'none yet')} · next: ${esc(slotLabel(m.nextSlot))} (while ATLAS is running)</p>
    ${m.problem ? `<p class="err" role="status">The last check didn’t finish: ${esc(m.problem.kind === 'partial' ? 'only some tickets could be read.' : sourceProblem(m.problem.kind))} Nothing was changed. Trying again ${esc(m.problem.retryAt > Date.now() ? `at ${new Date(m.problem.retryAt).toLocaleTimeString()}` : 'shortly')}.</p>` : ''}`;
}

export function createSourcesTab({ scope }) {
  const st = { source: {}, monitoring: null, msg: '', ok: false, busy: false, replacing: false };

  async function call(name, extra = {}) {
    const out = await post(`/api/sources/${name}`, { scope: scope(), type: 'linear', ...extra });
    st.source = out.source || st.source;
    st.monitoring = out.monitoring || null;
    return out;
  }

  return {
    id: 'sources',
    label: 'Connected Sources',
    visible: () => SOURCE_SCOPES.includes(scope()),
    async load() { st.msg = ''; st.busy = false; st.replacing = false; st.source = {}; await call('status'); },
    render(_s, { esc }) {
      const d = st.source;
      const h = d.health;
      const when = h?.checkedAt ? new Date(h.checkedAt).toLocaleString() : '';
      const can = d.capabilities || {};
      const keyBox = `
        <label class="fld"><span>Linear personal API key</span><input type="password" data-linear-key autocomplete="off" spellcheck="false" placeholder="Paste here"></label>
        <p class="foot">In Linear: Settings, Account, Security &amp; access, then create a personal API key. Allow <b>Read</b> only for now, and limit it to your BODYiQ team.</p>`;
      return `
        <h3 class="qh">Linear</h3>
        <p class="lead">${d.connected
    ? `Connected: <b>${esc(d.account?.name)}</b>${d.account?.email ? ` (${esc(d.account.email)})` : ''}${d.organization?.name ? ` in ${esc(d.organization.name)}` : ''}`
    : '<b>Not connected.</b>'}</p>
        ${d.connected ? `<p class="${h?.state === 'ok' ? 'ok' : 'err'}">${h?.state === 'ok' ? 'Connection working' : `Connection problem: ${esc(sourceProblem(h?.problem))}`}${when ? ` · last checked ${esc(when)}` : ''}</p>` : ''}
        <p>Enabled: ${can.read ? 'read your tickets' : 'nothing'}. ${can.write ? 'Changes need your approval.' : `${assistantName()} cannot change anything in Linear.`}</p>
        ${d.connected ? monitoringLines(st.monitoring, esc) : ''}
        <p class="foot">Linear stays the record for: ${esc(d.sourceOfTruth)}</p>
        ${st.msg ? `<p class="${st.ok ? 'ok' : 'err'}" role="status">${esc(st.msg)}</p>` : ''}
        ${!d.connected || st.replacing ? `${keyBox}
          <div class="btns"><button type="button" class="btn primary" data-act="source-connect"${st.busy ? ' disabled' : ''}>${st.busy ? 'Testing…' : st.replacing ? 'Test and replace' : 'Connect'}</button>
            ${st.replacing ? '<button type="button" class="btn" data-act="source-keep">Keep the current key</button>' : ''}</div>`
    : `<div class="btns"><button type="button" class="btn primary" data-act="source-check"${st.busy ? ' disabled' : ''}>Check connection</button>
            <button type="button" class="btn" data-act="source-refresh"${st.busy ? ' disabled' : ''}>Refresh Linear</button>
            <button type="button" class="btn" data-act="source-replace">Replace key</button>
            <button type="button" class="btn dangerq" data-act="source-disconnect">Disconnect</button></div>
          <p class="foot">Disconnect removes the key from this computer. To cancel the key itself, delete it in Linear.</p>`}`;
    },
    async onAct(act, _b, _s, api) {
      if (!act.startsWith('source-')) return;
      const name = act.slice('source-'.length);
      st.msg = ''; st.ok = false;
      if (name === 'replace') st.replacing = true;
      else if (name === 'keep') st.replacing = false;
      else if (name === 'refresh') {
        st.busy = true; api.render();
        const out = await post('/api/linear/refresh', { scope: scope() }).catch(() => ({ ok: false, kind: 'offline' }));
        st.busy = false; st.ok = out.ok; st.monitoring = out.monitoring || st.monitoring;
        st.msg = out.ok ? 'Linear was checked.' : sourceProblem(out.kind);
      } else if (name === 'connect') {
        const key = api.sheet().querySelector('[data-linear-key]')?.value || '';
        if (!key.trim()) { st.msg = 'Paste your key first.'; api.render(); return; }
        st.busy = true; api.render();
        const out = await call('connect', { key }).catch(() => ({ ok: false, kind: 'offline' }));
        st.busy = false; st.ok = out.ok;
        if (out.ok) { st.replacing = false; st.msg = 'Connected.'; }
        else st.msg = `${sourceProblem(out.kind)} ${st.source.connected ? 'The current key is still in use.' : 'Nothing was saved.'}`;
      } else {
        st.busy = true; api.render();
        const out = await call(name).catch(() => ({ ok: false, kind: 'offline' }));
        st.busy = false; st.ok = out.ok;
        st.msg = out.ok ? (name === 'check' ? 'The connection works.' : 'Disconnected. The key was removed from this computer.') : sourceProblem(out.kind);
      }
      api.render();
    },
  };
}
