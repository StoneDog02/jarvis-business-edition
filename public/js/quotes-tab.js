// The Quotes tab on the Business page (Feature 7): describe the job, Jarvis drafts a quote from
// your own prices (About your business), you check and change it, then copy it or save it to
// Google Drive. Saving to Drive shows an approval card first; nothing is shared or sent.

import { assistantName } from './identity.js';
const QUOTE_ERRORS = {
  missing: 'Type the customer’s name and what the job is first.',
  email: 'That email address doesn’t look right. Check it, or leave it empty.',
  unreadable: `${assistantName()} couldn’t draft that one. Try describing the job a little differently.`,
  gone: 'That quote is no longer here.',
  empty: 'Add at least one line with a price first.',
  busy: `${assistantName()} is busy finishing another approval. Try again in a moment.`,
};

export const money = (cur, n) => `${cur}${(Math.round(n * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function createQuotesTab({ sessionId, onCards }) {
  const st = { items: [], template: null, open: null, busy: false, msg: '', saved: '', editTpl: false };
  const err = (kind, api) => QUOTE_ERRORS[kind] || api.writeError(kind);

  /** The quote as it stands in the boxes on screen. */
  function readForm(sheet) {
    const q = sheet.querySelector('[data-quote]');
    if (!q) return null;
    const val = (sel) => q.querySelector(sel)?.value ?? '';
    const lines = [...q.querySelectorAll('tr[data-line]')].map((tr) => ({
      item: tr.querySelector('[data-f="item"]').value, qty: tr.querySelector('[data-f="qty"]').value, price: tr.querySelector('[data-f="price"]').value,
    }));
    return { title: val('[data-f="title"]'), customer: val('[data-f="customer"]'), intro: val('[data-f="intro"]'), notes: val('[data-f="notes"]'), lines };
  }

  function editor(q, esc) {
    const cur = q.currency || '£';
    const rows = q.lines.map((l, i) => `
      <tr data-line="${i}">
        <td><input data-f="item" value="${esc(l.item)}" aria-label="Item ${i + 1}"></td>
        <td><input data-f="qty" type="number" min="0" step="any" value="${esc(l.qty)}" aria-label="Quantity ${i + 1}"></td>
        <td><input data-f="price" type="number" min="0" step="0.01" value="${esc(l.price)}" aria-label="Price ${i + 1} in ${esc(cur)}"></td>
        <td class="amt">${esc(money(cur, l.qty * l.price))}</td>
        <td><button type="button" class="btn xs" data-act="q-delline" data-i="${i}" aria-label="Remove line ${i + 1}">✕</button></td>
      </tr>`).join('');
    return `
      <div class="quote" data-quote>
        <div class="foot">${esc(q.number)} · ${esc(new Date(q.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))}</div>
        ${q.missing?.length ? `<div class="problems"><b>Check these: your price list doesn’t have a price for them.</b><ul>${q.missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>` : ''}
        <label class="fld"><span>Title</span><input data-f="title" value="${esc(q.title)}"></label>
        <label class="fld"><span>Customer</span><input data-f="customer" value="${esc(q.customer)}"></label>
        <label class="fld"><span>Opening words</span><textarea data-f="intro" rows="3">${esc(q.intro)}</textarea></label>
        <table class="qlines"><thead><tr><th>Item</th><th>Qty</th><th>Price (${esc(cur)})</th><th>Amount</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><td colspan="3"><button type="button" class="btn xs" data-act="q-addline">Add a line</button></td><td class="amt"><b>${esc(money(cur, q.total))}</b></td><td></td></tr></tfoot></table>
        <label class="fld"><span>Notes for the customer</span><textarea data-f="notes" rows="2">${esc(q.notes)}</textarea></label>
        <div class="btns">
          <button type="button" class="btn" data-act="q-save">Save changes</button>
          <button type="button" class="btn" data-act="q-copy">Copy as text</button>
          <button type="button" class="btn primary" data-act="q-drive">Save to Google Drive…</button>
          <span class="spacer"></span>
          <button type="button" class="btn dangerq" data-act="q-remove">Delete quote</button>
        </div>
        <p class="foot">Totals are added up by ${assistantName()}, not guessed. Save to Google Drive shows an approval card first; the new Doc is private to you.</p>
      </div>`;
  }

  async function saveOpen(api) {
    const edits = readForm(api.sheet());
    if (!edits || !st.open) return true;
    const out = await api.bizPost('quotes/save', { id: st.open.id, quote: edits });
    if (out.ok) { st.open = out.quote; return true; }
    st.msg = err(out.kind, api);
    return false;
  }

  return {
    id: 'quotes',
    businessOnly: true,
    label: 'Quotes',
    async load(_s, api) {
      const out = await api.bizPost('quotes/list');
      st.items = out.items || []; st.template = out.template;
    },
    render(_s, api) {
      const { esc } = api;
      const t = st.template || { currency: '£', terms: '', closing: '' };
      return `
        <p class="lead">Describe the job and ${assistantName()} drafts a quote from your own prices on the About your business page. Check it, change anything, then copy it or save it to Google Drive.</p>
        <div class="qnew">
          <div class="keygrid">
            <label class="fld"><span>Customer’s name</span><input data-q="customer" autocomplete="off"></label>
            <label class="fld"><span>Customer’s email (optional)</span><input data-q="email" type="email" autocomplete="off"></label>
          </div>
          <label class="fld"><span>What’s the job?</span><textarea data-q="job" rows="3" placeholder="For example: service a combi boiler and replace two radiator valves"></textarea></label>
          <div class="btns"><button type="button" class="btn primary" data-act="q-draft"${st.busy ? ' disabled' : ''}>${st.busy ? 'Drafting…' : 'Draft a quote'}</button>
          <button type="button" class="btn" data-act="q-tpl">${st.editTpl ? 'Hide the layout' : 'Change the layout'}</button></div>
        </div>
        ${st.editTpl ? `
          <div class="qtpl">
            <label class="fld"><span>Currency sign</span><input data-t="currency" value="${esc(t.currency)}" maxlength="4"></label>
            <label class="fld"><span>Terms (at the bottom of every quote)</span><textarea data-t="terms" rows="3">${esc(t.terms)}</textarea></label>
            <label class="fld"><span>Closing line</span><textarea data-t="closing" rows="2">${esc(t.closing)}</textarea></label>
            <div class="btns"><button type="button" class="btn" data-act="q-tplsave">Save the layout</button></div>
          </div>` : ''}
        ${st.msg ? `<p class="err" role="status">${esc(st.msg)}</p>` : ''}
        ${st.saved ? `<p class="ok" role="status">${esc(st.saved)}</p>` : ''}
        ${st.open ? editor(st.open, esc) : ''}
        ${st.items.length ? `<h3 class="qh">Your quotes</h3><ul class="qlist">${st.items.map((q) => `
          <li><button type="button" class="linkish" data-act="q-open" data-id="${esc(q.id)}">${esc(q.number)} · ${esc(q.customer)} · ${esc(money(q.currency, q.total))}</button>
          <span class="foot">${esc(new Date(q.createdAt).toLocaleDateString('en-GB'))}</span></li>`).join('')}</ul>` : ''}`;
    },
    async onAct(act, b, _s, api) {
      const sheet = api.sheet();
      st.msg = ''; st.saved = '';
      if (act === 'q-draft') {
        const v = (k) => sheet.querySelector(`[data-q="${k}"]`)?.value || '';
        const body = { customer: v('customer'), email: v('email'), job: v('job') };
        if (!body.customer.trim() || !body.job.trim()) { st.msg = QUOTE_ERRORS.missing; api.render(); return; }
        st.busy = true; api.render();
        const out = await api.bizPost('quotes/draft', body);
        st.busy = false;
        if (out.ok) { st.open = out.quote; await this.load(_s, api); } else st.msg = err(out.kind, api);
        api.render();
        return;
      }
      if (act === 'q-tpl') { st.editTpl = !st.editTpl; api.render(); return; }
      if (act === 'q-tplsave') {
        const v = (k) => sheet.querySelector(`[data-t="${k}"]`)?.value ?? '';
        const out = await api.bizPost('quotes/template', { template: { currency: v('currency'), terms: v('terms'), closing: v('closing') } });
        if (out.ok) { st.template = out.template; st.saved = 'Layout saved. New and open quotes use it.'; st.editTpl = false; } else st.msg = err(out.kind, api);
        if (st.open) st.open = (await api.bizPost('quotes/get', { id: st.open.id })).quote || st.open;
        api.render();
        return;
      }
      if (act === 'q-open') {
        const out = await api.bizPost('quotes/get', { id: b.dataset.id });
        if (out.ok) st.open = out.quote; else st.msg = err(out.kind, api);
        api.render();
        return;
      }
      if (!st.open) return;
      if (act === 'q-addline' || act === 'q-delline') {
        const edits = readForm(sheet);
        if (act === 'q-addline') edits.lines.push({ item: 'New item', qty: 1, price: 0 });
        else edits.lines.splice(Number(b.dataset.i), 1);
        const out = await api.bizPost('quotes/save', { id: st.open.id, quote: edits });
        if (out.ok) st.open = out.quote; else st.msg = err(out.kind, api);
        api.render();
        return;
      }
      if (act === 'q-save') {
        if (await saveOpen(api)) { st.saved = 'Saved.'; await this.load(_s, api); }
        api.render();
        return;
      }
      if (act === 'q-copy') {
        if (!(await saveOpen(api))) { api.render(); return; }
        const out = await api.bizPost('quotes/drive-text', { id: st.open.id });
        try { await navigator.clipboard.writeText(out.text || ''); st.saved = 'Copied. Paste it into an email or a document.'; } catch { st.msg = 'Your browser didn’t allow copying. Use Save to Google Drive instead.'; }
        api.render();
        return;
      }
      if (act === 'q-remove') {
        await api.bizPost('quotes/remove', { id: st.open.id });
        st.open = null; await this.load(_s, api); api.render();
        return;
      }
      if (act === 'q-drive') {
        if (!(await saveOpen(api))) { api.render(); return; }
        const out = await api.bizPost('quotes/drive', { id: st.open.id, sessionId: sessionId() });
        if (!out.ok) { st.msg = err(out.kind, api); api.render(); return; }
        api.close();
        onCards(out.actions);
      }
    },
  };
}
