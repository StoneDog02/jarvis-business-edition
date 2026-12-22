// The Website tab on the Business page (Feature 6): a plain-English health report of the business's
// own website with a suggested fix for each problem. Jarvis only looks: it never changes the
// website and never fills in its forms.

import { assistantName } from './identity.js';
const MARK = { ok: '✓', warn: '!', bad: '✕', unknown: '?' };
const WORD = { ok: 'Fine', warn: 'Look at this', bad: 'Fix this', unknown: 'Couldn’t check' };

function when(ms) {
  return new Date(ms).toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit' });
}

/** The report as HTML (also used for the on-open notice's details). */
export function reportHtml(r, esc) {
  if (!r?.ok) return '';
  const rows = [...r.rows].sort((a, b) => ['bad', 'warn', 'unknown', 'ok'].indexOf(a.status) - ['bad', 'warn', 'unknown', 'ok'].indexOf(b.status));
  return `<p class="checkres-sum ${r.bad ? 'bad' : r.warn ? 'warn' : 'ok'}"><b>${esc(r.summary)}</b></p>
    <ul class="webrep">${rows.map((x) => `
      <li class="${x.status}"><span class="mk" aria-hidden="true">${MARK[x.status]}</span>
        <div><b>${esc(x.title)}</b> <span class="tag${x.status === 'bad' || x.status === 'warn' ? ' amber' : ''}">${WORD[x.status]}</span>
        <div>${esc(x.says)}</div>${x.fix ? `<div class="fix"><b>Suggested fix:</b> ${esc(x.fix)}</div>` : ''}</div></li>`).join('')}</ul>
    <p class="foot">Checked ${esc(when(r.checkedAt))}. ${assistantName()} only looks at your website: it never changes it or fills in its forms.</p>`;
}

export function createWebsiteTab() {
  const st = { report: null, busy: false, msg: '', site: '' };
  return {
    id: 'website',
    businessOnly: true,
    label: 'Website',
    async load(_s, api) {
      const out = await api.bizPost('website/get');
      st.report = out.report; st.site = out.site || '';
    },
    render(_s, api) {
      const { esc } = api;
      return `
        <p class="lead">${assistantName()} checks your website is up, your security certificate and domain aren’t about to run out, the contact page works, links aren’t broken, and how quickly it loads. It checks by itself about once a day when ${assistantName()} opens.</p>
        <label class="fld"><span>Your website</span><input data-site type="url" autocomplete="url" placeholder="yourbusiness.com" value="${esc(st.site)}"></label>
        <div class="btns"><button type="button" class="btn primary" data-act="web-check"${st.busy ? ' disabled' : ''}>${st.busy ? 'Checking… (up to a minute)' : 'Check my website'}</button></div>
        ${st.msg ? `<p class="err" role="status">${esc(st.msg)}</p>` : ''}
        ${reportHtml(st.report, esc)}`;
    },
    async onAct(act, _b, _s, api) {
      if (act !== 'web-check') return;
      const site = api.sheet().querySelector('input[data-site]')?.value.trim() || '';
      if (!site) { st.msg = 'Type your website address first, like this: yourbusiness.com'; api.render(); return; }
      st.site = site; st.busy = true; st.msg = ''; api.render();
      const out = await api.bizPost('website/check', { site });
      st.busy = false;
      if (out.ok) st.report = out;
      else st.msg = out.kind === 'no-site' ? 'That doesn’t look like a website address. Type it like this: yourbusiness.com' : api.writeError(out.kind);
      api.render();
    },
  };
}
