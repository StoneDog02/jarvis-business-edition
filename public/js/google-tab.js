// The Google tab: which account this workspace or project uses, with Connect, Reconnect and
// Disconnect. Signing in happens on Google's own page; nothing is kept here.

import { assistantName } from './identity.js';
const post = async (path, body = {}) => {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ...await res.json(), ok: res.ok };
};
export const googleStatus = (scope) => post('/api/google/status', { scope: scope || undefined });

const PROBLEMS = {
  'no-client': 'Google’s tool isn’t set up on this computer yet. The README (Step 8, “connect Google”) shows how.',
  busy: 'Another sign-in is already in progress.',
  'busy-action': `${assistantName()} is still carrying out something you approved. Try again in a moment.`,
  timeout: 'The sign-in took too long, so nothing changed. Try again.',
  missing: 'Google’s tool couldn’t be found on this computer.',
  failed: 'The sign-in didn’t finish, so nothing changed. Try again.',
  save: 'That couldn’t be saved on this computer. Try again.',
};
const problem = (kind) => PROBLEMS[kind] || 'Something went wrong, so nothing changed. Try again.';

export function createGoogleTab({ scope }) {
  const st = { data: {}, msg: '', timer: null };

  async function call(name, api, extra = {}) {
    const out = await post(`/api/google/${name}`, { scope: scope() || undefined, ...extra });
    st.data = out;
    st.msg = out.ok ? '' : problem(out.kind);
    // The account changed: start the window afresh, so nothing from the old one stays on screen.
    if (out.ok && ['confirm', 'disconnect', 'relink', 'assign'].includes(name)) { location.reload(); return; }
    api.render();
  }

  /** While a sign-in waits, ask how it is going; stop once the tab is gone. */
  function watch(api) {
    clearTimeout(st.timer);
    st.timer = setTimeout(async () => {
      if (!api.sheet().querySelector('[data-google-waiting]')?.offsetParent) return;
      const had = st.data.pending?.url;
      const out = await googleStatus(scope()).catch(() => null);
      if (!out?.ok) { watch(api); return; }
      st.data = out;
      // Redrawn only when something changed, so the button doesn't move under the pointer.
      if (out.pending?.state !== 'waiting' || out.pending.url !== had) api.render();
      else watch(api);
    }, 1500);
  }

  return {
    id: 'google',
    label: 'Google',
    async load() { st.msg = ''; st.data = await googleStatus(scope()); },
    render(_s, { esc }) {
      const d = st.data;
      const p = d.pending;
      const name = (c) => `${c.label}${c.account ? ` (${c.account})` : ''}${c.connected ? '' : ', signed out'}`;
      const head = `
        <p class="lead">${d.connected ? `Connected: <b>${esc(d.account || 'a Google account')}</b>` : '<b>No Google account is connected here.</b>'}
          ${d.own ? '' : `<br>Using the <b>${esc(d.profileLabel)}</b> account.`}</p>
        <p class="foot">${assistantName()} uses this account for calendar, email and Drive in this workspace. A sign-in is kept on this computer only.</p>
        ${st.msg ? `<p class="err" role="status">${esc(st.msg)}</p>` : ''}`;
      if (p?.state === 'waiting') {
        return `${head}
          <div data-google-waiting>
            <p class="note" role="status">${p.url ? 'Open Google’s page, choose the account for this workspace, and tick every box it shows.' : 'Starting the sign-in…'}</p>
            <div class="btns">${p.url ? `<a class="btn primary" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Open Google sign-in</a>` : ''}
              <button type="button" class="btn" data-act="google-cancel">Cancel</button></div>
          </div>`;
      }
      if (p?.state === 'confirm') {
        return `${head}
          <p class="note" role="status">You signed in as <b>${esc(p.account)}</b>. Use this account here?</p>
          ${p.replaces && p.replaces !== p.account ? `<p class="err">This replaces ${esc(p.replaces)}, everywhere that account is used.</p>` : ''}
          ${p.alsoUsedBy?.length ? `<p class="err">This same address is already connected for ${esc(p.alsoUsedBy.join(', '))}.</p>` : ''}
          <div class="btns"><button type="button" class="btn primary" data-act="google-confirm">Use this account</button>
            <button type="button" class="btn" data-act="google-cancel">Cancel</button></div>`;
      }
      const connect = d.own ? (d.connected ? 'Reconnect' : 'Connect') : 'Connect a different account';
      return `${head}
        ${p?.state === 'failed' ? `<p class="err" role="status">${esc(problem(p.kind))}</p>` : ''}
        ${d.busyElsewhere ? `<p class="note">A sign-in is in progress for ${esc(d.busyElsewhere)}.</p>` : ''}
        ${d.canChoose ? `<label class="fld"><span>Account used here</span><select data-google-choice>
          <option value="">Same as ${esc(d.inherited?.from)}${d.inherited?.account ? ` (${esc(d.inherited.account)})` : ''}</option>
          ${(d.choices || []).map((c) => `<option value="${esc(c.id)}"${c.id === d.choice ? ' selected' : ''}>${esc(name(c))}</option>`).join('')}
        </select></label>` : ''}
        <div class="btns">
          ${d.canRelink ? '<button type="button" class="btn primary" data-act="google-relink">Use the existing sign-in again</button>' : ''}
          <button type="button" class="btn${d.canRelink ? '' : ' primary'}" data-act="google-connect">${connect}</button>
          ${d.own && d.connected ? '<button type="button" class="btn dangerq" data-act="google-disconnect">Disconnect</button>' : ''}
          ${d.canChoose ? '<button type="button" class="btn" data-act="google-assign" hidden>Switch to the chosen account</button>' : ''}
        </div>
        ${d.own && d.connected ? `<p class="foot">${d.profile === 'default'
    ? `Disconnect stops ${assistantName()} using this sign-in. It stays on this computer for other tools.`
    : 'Disconnect removes this sign-in from this computer.'} To withdraw access at Google too, visit <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">your Google permissions</a>.</p>` : ''}`;
    },
    after(sheet, _s, api) {
      if (sheet.querySelector('[data-google-waiting]')) watch(api);
      // Offered only once a different account is picked.
      const choice = sheet.querySelector('[data-google-choice]');
      choice?.addEventListener('change', () => { sheet.querySelector('[data-act="google-assign"]').hidden = choice.value === st.data.choice; });
    },
    async onAct(act, _b, _s, api) {
      if (!act.startsWith('google-')) return;
      const name = act.slice('google-'.length);
      const extra = name === 'confirm' ? { pending: st.data.pending?.id }
        : name === 'assign' ? { profile: api.sheet().querySelector('[data-google-choice]')?.value || '' } : {};
      await call(name, api, extra);
    },
  };
}
