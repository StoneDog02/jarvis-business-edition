// The Business page (Business Edition): one place for the business's own things, in tabs.
// About your business (Feature 3), Setup (Features 1-2), and the tabs later features add
// (Leads, Website, Quotes, Privacy). Opened from "Business" in the controls bar; Esc or Close
// goes back. Everything here is kept on this computer; wording follows docs/design-notes.md.

import { assistantName } from './identity.js';
import { checkRowsHtml, runSetupCheck } from './setup.js';
import { getScope } from './scope.js';
import { contextName } from './page-frame.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };
export async function bizPost(name, body = {}) {
  const res = await fetch(`/api/business/${name}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ scope: getScope() || undefined, ...body }) });
  let out = {};
  try { out = await res.json(); } catch { /* no body */ }
  return { ok: res.ok, status: res.status, ...out };
}

/** Text typed by the owner or read from elsewhere, made safe to put into the page. */
export function esc(t) { return String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// Plain words for what can go wrong when Jarvis writes something with Claude.
export const WRITE_ERRORS = {
  key: `${assistantName()} needs a working Claude key for this. Open the Setup tab and click Check my setup.`,
  paused: `${assistantName()} has reached this month’s spending limit, so it can’t write this now. You can raise the limit in Settings.`,
  claude: 'Claude didn’t answer just now. Try again in a minute.',
  unreadable: `Claude’s answer came back in a form ${assistantName()} couldn’t use. Try again.`,
};
export const writeError = (kind) => WRITE_ERRORS[kind] || 'Something went wrong. Try again in a minute.';

const KEY_BOXES = [
  ['ANTHROPIC_API_KEY', 'Claude key (required)', 'It starts with sk-ant-'],
  ['ELEVENLABS_API_KEY', 'ElevenLabs key (optional, natural voice)', ''],
  ['ELEVENLABS_VOICE_ID', 'ElevenLabs voice ID (optional)', 'Leave empty for the default voice'],
  ['DEEPGRAM_API_KEY', 'Deepgram key (optional, better listening)', ''],
];

function readFileAs(file, how) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    if (how === 'text') r.readAsText(file); else r.readAsDataURL(file);
  });
}

/** A document chosen by the owner -> what the server accepts ({name, kind, text|data}). */
export async function documentFor(file) {
  const name = file.name;
  if (/\.pdf$/i.test(name) || file.type === 'application/pdf') {
    const url = await readFileAs(file, 'data');
    return { name, kind: 'pdf', data: String(url).replace(/^data:[^,]*,/, '') };
  }
  if (/\.(txt|md|csv|text|html?)$/i.test(name) || /^text\//.test(file.type)) return { name, kind: 'text', text: await readFileAs(file, 'text') };
  return { name, kind: 'other' };
}

export function createBusinessPage({ root, tabs: extraTabs = [], onClose = () => {}, onKeysSaved = () => {} }) {
  // Which workspace is open, set by setContext: Personal has no About page.
  let context = { kind: 'business', label: '' };
  let tab = 'about';
  let opener = null;
  const state = { about: null, sections: [], site: '', draft: null, docs: [], busy: false, msg: '', problems: [], saved: false, setupMsg: '', check: null, owner: null };

  const ALL_TABS = [
    { id: 'about', label: 'About your business', render: renderAbout, load: loadAbout, businessOnly: true },
    ...extraTabs,
    { id: 'setup', label: 'Setup', render: renderSetup, load: loadSetup },
  ];
  const tabsNow = () => ALL_TABS.filter((t) => !(t.businessOnly && context.kind === 'personal') && (t.visible?.() ?? true));

  root.innerHTML = '';
  const sheet = document.createElement('div');
  sheet.className = 'sheet ticks bizpage';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'bizTitle');
  root.appendChild(sheet);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    close();
  }, true);

  function frame(body) {
    sheet.innerHTML = `
      <div class="mhead"><h1 id="bizTitle">${context.kind === 'personal' ? 'Workspace' : 'Business'}</h1>${context.label ? `<span class="wschip">${esc(contextName(context.label))}</span>` : ''}<span class="spacer"></span><button class="iconbtn" type="button" data-act="close">Close</button></div>
      <div class="biztabs" role="tablist">${tabsNow().map((t) => `<button type="button" role="tab" class="biztab" data-tab="${t.id}" aria-selected="${t.id === tab}">${esc(t.label)}</button>`).join('')}</div>
      <div class="bizbody" role="tabpanel" aria-live="polite">${body}</div>
      <p class="foot bizfoot">Kept on this computer. <a href="#" class="helplink" target="_blank" rel="noopener noreferrer" hidden></a></p>`;
  }
  function render() {
    const t = tabsNow().find((x) => x.id === tab) || tabsNow()[0];
    frame(t.render(state, api));
    t.after?.(sheet, state, api);
    helpLink?.(sheet);
  }
  let helpLink = null;

  // ---------------------------------------------------------------- About your business
  async function loadAbout() {
    const out = await bizPost('about/get');
    state.about = out.about; state.sections = out.sections || []; state.site = out.site || state.site; state.businessName = out.business || '';
  }
  function renderAbout(s) {
    const shown = s.draft || s.about?.sections || {};
    const docs = s.docs.length ? `<ul class="doclist">${s.docs.map((d, i) => `<li>${esc(d.name)} <button type="button" class="btn xs" data-act="doc-remove" data-i="${i}">Remove</button></li>`).join('')}</ul>` : '';
    const when = s.about?.editedAt || s.about?.writtenAt;
    return `
      <p class="lead">${assistantName()} uses this page in every answer: your services, prices, hours, team and how you like to sound. Check it and change anything that’s wrong.</p>
      <label class="fld"><span>Business name here (used on quotes and emails)</span><input data-f="business" maxlength="80" value="${esc(s.businessName)}"></label>
      <div class="bizrow">
        <label class="fld grow"><span>Your website</span><input data-f="site" value="${esc(s.site)}" placeholder="For example: yourbusiness.com" autocomplete="url" spellcheck="false"></label>
        <label class="btn filebtn">Add documents<input type="file" data-f="docs" accept=".pdf,.txt,.md,.csv,application/pdf,text/plain" multiple hidden></label>
        <button type="button" class="btn primary" data-act="draft"${s.busy ? ' disabled' : ''}>${s.busy ? 'Reading…' : 'Read my website'}</button>
      </div>
      <p class="foot">Documents: price lists, brochures or FAQs, as PDF or text, up to 5. ${assistantName()} only reads your website; it never changes it.</p>
      ${docs}
      ${s.busy ? '<p class="note" role="status">Reading your website and documents. This can take up to a minute.</p>' : ''}
      ${s.msg ? `<p class="${s.saved ? 'ok' : 'err'}" role="status">${esc(s.msg)}</p>` : ''}
      ${s.problems.length ? `<ul class="problems">${s.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      ${s.draft ? `<p class="note"><b>This is ${assistantName()}’s draft.</b> Check every line, especially prices, then click Save. Until you do, ${assistantName()} keeps using the saved page.</p>` : when ? `<p class="foot">Last saved ${esc(new Date(when).toLocaleString())}.</p>` : ''}
      <div class="aboutform">
        ${s.sections.map((sec) => `<label class="fld"><span>${esc(sec.title)}</span><textarea data-sec="${sec.id}" rows="${sec.id === 'summary' || sec.id === 'tone' ? 3 : 5}" placeholder="${sec.id === 'prices' ? 'One price per line, for example: - Boiler service: £85' : ''}">${esc(shown[sec.id] || '')}</textarea></label>`).join('')}
      </div>
      <div class="btns"><button type="button" class="btn primary" data-act="about-save">Save</button>${s.draft ? '<button type="button" class="btn" data-act="draft-discard">Discard the draft</button>' : ''}</div>`;
  }
  async function makeDraft() {
    state.site = sheet.querySelector('[data-f="site"]')?.value.trim() || '';
    if (!state.site && !state.docs.length) { state.msg = 'Type your website address or add a document first.'; state.saved = false; render(); return; }
    state.busy = true; state.msg = ''; state.problems = []; render();
    try {
      const out = await bizPost('about/draft', { site: state.site, docs: state.docs });
      state.problems = out.problems || [];
      if (out.ok) { state.draft = out.draft; state.sources = out.sources; state.msg = ''; }
      else { state.msg = out.kind === 'nothing' ? (state.problems.shift() || 'Nothing to read.') : writeError(out.kind); state.saved = false; }
    } catch {
      state.msg = `${assistantName()} didn’t answer. Check that it’s still running.`; state.saved = false;
    }
    state.busy = false; render();
  }
  async function saveAbout() {
    const sections = {};
    sheet.querySelectorAll('textarea[data-sec]').forEach((t) => { sections[t.dataset.sec] = t.value; });
    const site = sheet.querySelector('[data-f="site"]')?.value.trim() ?? state.site;
    const business = sheet.querySelector('[data-f="business"]')?.value;
    const out = await bizPost('about/save', { business, sections, site, sources: state.draft ? state.sources : null });
    if (out.ok) { state.about = out.about; state.draft = null; state.site = site; if (business !== undefined) state.businessName = business.trim() || state.businessName; state.msg = `Saved. ${assistantName()} uses this in every answer from now on.`; state.saved = true; }
    else { state.msg = 'That didn’t save on this computer. Try again.'; state.saved = false; }
    state.problems = [];
    render();
  }

  // ---------------------------------------------------------------- Setup (Features 1-2)
  async function loadSetup() {
    const out = await bizPost('owner/get');
    state.owner = out.owner || { name: '', business: '' };
  }
  function renderSetup(s) {
    return `
      <h2>You and your business</h2>
      <div class="bizrow">
        <label class="fld grow"><span>Your name</span><input data-owner="name" maxlength="80" value="${esc(s.owner?.name)}"></label>
        <label class="fld grow"><span>Your business</span><input data-owner="business" maxlength="80" value="${esc(s.owner?.business)}"></label>
        <button type="button" class="btn" data-act="owner-save">Save</button>
      </div>
      <h2>Keys</h2>
      <p class="lead">Paste a new key only if you need to change one. Boxes stay empty: saved keys are never shown again.</p>
      <div class="keygrid">${KEY_BOXES.map(([n, l, h]) => `<label class="fld"><span>${l}</span><input type="password" data-key="${n}" autocomplete="off" spellcheck="false" placeholder="Paste here">${h ? `<small>${h}</small>` : ''}</label>`).join('')}</div>
      ${s.setupMsg ? `<p class="${s.setupOk ? 'ok' : 'err'}" role="status">${esc(s.setupMsg)}</p>` : ''}
      <div class="btns"><button type="button" class="btn" data-act="keys-save">Save keys</button><button type="button" class="btn primary" data-act="check">Check my setup</button></div>
      ${checkRowsHtml(s.check)}`;
  }

  // ---------------------------------------------------------------- events
  sheet.addEventListener('change', async (e) => {
    if (e.target.matches('input[data-f="docs"]')) {
      const files = [...e.target.files].slice(0, 5 - state.docs.length);
      for (const f of files) {
        try { state.docs.push(await documentFor(f)); } catch { state.problems.push(`I couldn’t open “${f.name}”.`); }
      }
      state.site = sheet.querySelector('[data-f="site"]')?.value.trim() || state.site;
      render();
    }
  });
  sheet.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) { await show(tabBtn.dataset.tab); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'close') close();
    else if (act === 'draft') await makeDraft();
    else if (act === 'about-save') await saveAbout();
    else if (act === 'draft-discard') { state.draft = null; state.msg = ''; render(); }
    else if (act === 'doc-remove') { state.docs.splice(Number(b.dataset.i), 1); render(); }
    else if (act === 'owner-save') {
      const v = (k) => sheet.querySelector(`[data-owner="${k}"]`)?.value || '';
      const out = await bizPost('owner/set', { name: v('name'), business: v('business') });
      state.setupOk = out.ok; state.setupMsg = out.ok ? 'Saved.' : 'Please type both your name and your business name.';
      if (out.ok) state.owner = out.owner;
      render();
    } else if (act === 'keys-save') {
      const keys = {};
      sheet.querySelectorAll('input[data-key]').forEach((i) => { if (i.value.trim()) keys[i.dataset.key] = i.value; });
      sheet.querySelectorAll('input[data-key]').forEach((i) => { i.value = ''; });
      if (!Object.keys(keys).length) { state.setupOk = false; state.setupMsg = 'Paste a key in one of the boxes first.'; render(); return; }
      const out = await bizPost('keys/save', { keys });
      state.setupOk = out.ok;
      state.setupMsg = out.ok ? 'Saved. Click Check my setup to test it.'
        : out.kind === 'shape' ? `That doesn’t look like ${out.problems.map((p) => p.label).join(' or ')}. Copy it again and paste it.`
          : `${assistantName()} couldn’t save that on this computer. Try again.`;
      render();
      if (out.ok) onKeysSaved();
    } else if (act === 'check') {
      b.disabled = true; b.textContent = 'Checking…';
      try { state.check = await runSetupCheck(); } catch { state.check = { summary: `I couldn’t run the check. Is ${assistantName()} still running?`, rows: [] }; }
      render();
    } else {
      const t = ALL_TABS.find((x) => x.id === tab);
      await t?.onAct?.(act, b, state, api, e);
    }
  });

  async function show(id) {
    tab = tabsNow().some((t) => t.id === id) ? id : tabsNow()[0].id;
    state.msg = ''; state.problems = []; state.setupMsg = '';
    const t = tabsNow().find((x) => x.id === tab);
    try { await t.load?.(state, api); } catch { /* shown as empty */ }
    render();
  }

  function close() {
    root.hidden = true;
    onClose();
    opener?.focus?.();
  }

  const api = {
    render, bizPost, esc, writeError, sheet: () => sheet, close: () => close(),
    setHelpLink(fn) { helpLink = fn; },
    setContext(c) { context = c; },
    async open(id = 'about') {
      opener = document.activeElement;
      root.hidden = false;
      await show(id);
      sheet.querySelector('[aria-selected="true"]')?.focus();
    },
    get visible() { return !root.hidden; },
  };
  return api;
}
