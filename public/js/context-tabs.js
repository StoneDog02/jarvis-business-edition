// Two tabs on the Business (or Workspace) page: this workspace's instructions, and the global
// profile that goes with the owner into every workspace.

import { assistantName } from './identity.js';
const post = async (path, body = {}) => {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ok: res.ok, ...await res.json() };
};

export function createInstructionsTab({ scope }) {
  const st = { data: null, msg: '', ok: false };
  return {
    id: 'instructions',
    label: 'Instructions',
    async load() { st.msg = ''; st.data = await post('/api/context/get', { scope: scope() }); },
    render(_s, { esc }) {
      const d = st.data || {};
      return `
        <p class="lead">How ${assistantName()} should behave in <b>${esc(d.label)}</b>. Used only here${d.parent ? '' : ' (a project also gets its workspace’s instructions)'}.</p>
        ${d.inherited ? `<p class="note"><b>Also applies, from ${esc(d.parent)}:</b><br>${esc(d.inherited).replace(/\n/g, '<br>')}</p>` : ''}
        <label class="fld"><span>Instructions</span><textarea data-instructions rows="8" maxlength="4000" placeholder="For example: Keep answers short. Prices are quoted without tax.">${esc(d.instructions)}</textarea></label>
        ${st.msg ? `<p class="${st.ok ? 'ok' : 'err'}" role="status">${esc(st.msg)}</p>` : ''}
        <div class="btns"><button type="button" class="btn primary" data-act="ctx-save">Save</button></div>`;
    },
    async onAct(act, _b, _s, api) {
      if (act !== 'ctx-save') return;
      const instructions = api.sheet().querySelector('[data-instructions]').value;
      const out = await post('/api/context/save', { scope: scope(), instructions });
      st.ok = out.ok; st.msg = out.ok ? 'Saved.' : 'That didn’t save on this computer. Try again.';
      st.data = out.ok ? out : { ...st.data, instructions };
      api.render();
    },
  };
}

export function createProfileTab() {
  const st = { profile: {}, fields: [], msg: '', ok: false };
  return {
    id: 'profile',
    label: 'Profile',
    async load() {
      st.msg = '';
      const out = await post('/api/profile/get');
      st.profile = out.profile || {}; st.fields = out.fields || [];
      // A suggestion only: nothing is kept until they click Save.
      st.profile.timezone ||= Intl.DateTimeFormat().resolvedOptions().timeZone;
    },
    render(_s, { esc }) {
      return `
        <p class="lead">What’s true about you everywhere. ${assistantName()} uses this in <b>every</b> workspace, so keep private things in Personal instead. Nothing is added here unless you type it.</p>
        <label class="fld"><span>Your name</span><input data-profile="name" maxlength="80" value="${esc(st.profile.name)}"></label>
        ${st.fields.map((f) => `<label class="fld"><span>${esc(f.title)}</span>${f.id === 'timezone'
    ? `<input data-profile="${f.id}" maxlength="80" value="${esc(st.profile[f.id])}">`
    : `<textarea data-profile="${f.id}" rows="3" maxlength="1500">${esc(st.profile[f.id])}</textarea>`}</label>`).join('')}
        ${st.msg ? `<p class="${st.ok ? 'ok' : 'err'}" role="status">${esc(st.msg)}</p>` : ''}
        <div class="btns"><button type="button" class="btn primary" data-act="profile-save">Save</button></div>`;
    },
    async onAct(act, _b, _s, api) {
      if (act !== 'profile-save') return;
      const changes = {};
      api.sheet().querySelectorAll('[data-profile]').forEach((i) => { changes[i.dataset.profile] = i.value; });
      const out = await post('/api/profile/save', { changes });
      st.ok = out.ok; st.msg = out.ok ? 'Saved.' : 'That didn’t save on this computer. Try again.';
      st.profile = out.ok ? out.profile : changes;
      api.render();
    },
  };
}
