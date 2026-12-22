// The Leads tab on the Business page (Feature 5): enquiries Jarvis found in the inbox, the ones
// waiting over a day first, each with a reply Jarvis can draft in the business's voice. "Send…"
// only puts the usual approval card up under Jarvis: nothing is sent until the owner approves it.

import { assistantName } from './identity.js';
const LEAD_ERRORS = {
  'google-login': `${assistantName()} can’t see your email: the Google sign-in has expired. Open the Setup tab for the steps.`,
  'google-permission': `Google hasn’t given ${assistantName()} permission to read your email. Sign in to Google again and tick every box.`,
  'google-missing': 'Google isn’t set up yet. Open the Setup tab for the steps.',
  'google-error': 'Google didn’t answer just now. Try again in a minute.',
  gone: 'That enquiry is no longer in the list.',
  'no-address': `${assistantName()} couldn’t find an email address to reply to for this one. Reply from Gmail instead.`,
  card: `${assistantName()} couldn’t prepare that email. Try again, or reply from Gmail.`,
};

function ago(ms, now = Date.now()) {
  const h = Math.round((now - ms) / 3600000);
  if (h < 1) return 'just now';
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

export function createLeadsTab({ sessionId, onCards }) {
  const st = { view: null, busy: false, msg: '', drafting: null, open: null };
  const errorFor = (kind, writeError) => LEAD_ERRORS[kind] || writeError(kind);

  async function refresh(api, force) {
    st.busy = true; st.msg = ''; api.render();
    const out = await api.bizPost('leads/refresh', { force });
    st.view = out; st.busy = false;
    if (!out.ok) st.msg = errorFor(out.kind, api.writeError);
    api.render();
  }

  return {
    id: 'leads',
    label: 'Leads',
    /** From Attention: open this enquiry. It only shows what is saved: no draft, no check. */
    show(id) { st.open = id; st.linked = true; },
    async load(_s, api) {
      const out = await api.bizPost('leads/list');
      st.view = out;
      if (!out.checkedAt && !st.linked) void refresh(api, false);
    },
    render(_s, api) {
      const { esc } = api;
      const v = st.view || { items: [] };
      const head = `
        <p class="lead">Enquiries ${assistantName()} found in your inbox in the last two weeks, including messages from your website’s contact form. ${assistantName()} drafts replies in your voice; nothing is sent until you approve it.</p>
        <div class="btns"><button type="button" class="btn" data-act="leads-refresh"${st.busy ? ' disabled' : ''}>${st.busy ? 'Checking your inbox…' : 'Check again'}</button>
        ${v.checkedAt ? `<span class="foot">Checked ${esc(ago(v.checkedAt))}.</span>` : ''}</div>
        ${st.msg ? `<p class="err" role="status">${esc(st.msg)}</p>` : ''}`;
      if (!v.items.length) return `${head}<div class="mempty"><h3>${st.busy ? 'Looking…' : 'No enquiries found'}</h3><div>${st.busy ? 'This takes a few seconds.' : 'When someone emails asking about your services, it shows up here.'}</div></div>`;
      const rows = v.items.map((l) => {
        const tag = l.answered ? '<span class="tag ok">Answered</span>' : l.waiting ? '<span class="tag amber">Waiting over a day</span>' : '<span class="tag">New</span>';
        const open = st.open === l.id;
        return `
          <div class="lead-row${l.waiting ? ' waiting' : ''}">
            <div class="lead-top">
              <div class="grow"><div><b>${esc(l.name || l.address)}</b> ${l.urgent ? '<span class="tag amber">Urgent</span> ' : ''}${tag}</div>
                <div>${esc(l.what || l.subject)}</div>
                <div class="foot">${l.what && l.what !== l.subject ? `${esc(l.subject)} · ` : ''}${esc(ago(l.receivedAt))}${l.viaForm ? ' · from your website’s form' : ''}</div></div>
              ${l.answered ? '' : `<button type="button" class="btn xs" data-act="lead-open" data-id="${esc(l.id)}">${open ? 'Hide' : l.draft ? 'See reply' : 'Draft a reply'}</button>`}
            </div>
            ${open ? `
              <div class="lead-draft">
                ${st.drafting === l.id ? '<p class="note" role="status">Writing a reply in your voice…</p>' : ''}
                <label class="fld"><span>Reply to ${esc(l.address || 'them')}</span><textarea data-draft="${esc(l.id)}" rows="9">${esc(l.draft)}</textarea></label>
                <div class="btns">
                  <button type="button" class="btn primary" data-act="lead-send" data-id="${esc(l.id)}"${l.draft || st.drafting !== l.id ? '' : ' disabled'}>Send…</button>
                  <button type="button" class="btn" data-act="lead-redraft" data-id="${esc(l.id)}">${l.draft ? 'Write it again' : 'Draft a reply'}</button>
                  <button type="button" class="btn" data-act="lead-keep" data-id="${esc(l.id)}">Save the draft</button>
                  <span class="spacer"></span>
                  <button type="button" class="btn dangerq" data-act="lead-dismiss" data-id="${esc(l.id)}">Not an enquiry</button>
                </div>
                <p class="foot">Send… shows the email on an approval card first. It goes only when you click Approve there.</p>
              </div>` : ''}
          </div>`;
      }).join('');
      return `${head}${v.waiting ? `<p class="note"><b>${v.waiting} waiting over a day.</b> A quick reply wins more work.</p>` : ''}<div class="leadlist">${rows}</div>`;
    },
    after(sheet) {
      if (!st.linked || !st.view?.items?.length) return;
      st.linked = false;
      sheet.querySelector(`[data-id="${CSS.escape(st.open)}"]`)?.closest('.lead-row')?.scrollIntoView({ block: 'nearest' });
    },
    async onAct(act, b, _s, api) {
      const id = b.dataset.id;
      const textOf = () => api.sheet().querySelector(`textarea[data-draft="${CSS.escape(id)}"]`)?.value ?? '';
      const update = (lead) => { if (lead && st.view) st.view.items = st.view.items.map((x) => (x.id === lead.id ? lead : x)); };
      if (act === 'leads-refresh') { await refresh(api, true); return; }
      if (act === 'lead-open') {
        st.open = st.open === id ? null : id;
        const lead = st.view.items.find((x) => x.id === id);
        api.render();
        if (st.open && lead && !lead.draft) await this.onAct('lead-redraft', b, _s, api);
        return;
      }
      if (act === 'lead-redraft') {
        st.drafting = id; st.msg = ''; api.render();
        const out = await api.bizPost('leads/draft', { id });
        st.drafting = null;
        if (out.ok) update(out.lead); else st.msg = errorFor(out.kind, api.writeError);
        api.render();
        return;
      }
      if (act === 'lead-keep') {
        const out = await api.bizPost('leads/save', { id, text: textOf() });
        if (out.ok) { update(out.lead); st.msg = ''; } else st.msg = errorFor(out.kind, api.writeError);
        api.render();
        return;
      }
      if (act === 'lead-dismiss') {
        await api.bizPost('leads/dismiss', { id });
        st.view.items = st.view.items.filter((x) => x.id !== id);
        api.render();
        return;
      }
      if (act === 'lead-send') {
        const text = textOf().trim();
        if (!text) { st.msg = 'Write the reply first.'; api.render(); return; }
        await api.bizPost('leads/save', { id, text });
        const out = await api.bizPost('leads/send', { id, text, sessionId: sessionId() });
        if (!out.ok) { st.msg = errorFor(out.kind, api.writeError); api.render(); return; }
        api.close();
        onCards(out.actions);
      }
    },
  };
}
