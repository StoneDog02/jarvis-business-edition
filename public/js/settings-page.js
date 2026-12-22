// The Settings page (docs/wireframes/settings.html). Spending comes first (Step 4b: this month's
// estimate, the monthly limit, the voice prices, the safety cap and the Anthropic Console safety
// net), then Alerts (Step 4a): morning brief time, meeting heads-up, quiet hours and browser
// notifications. Changes save straight away, with a small "Saved" beside the setting (the limit has
// its own Save button). Stored on this Mac in data/settings.json. Voice and Conversation settings
// live elsewhere for now. In test mode only, a "Test clock" section moves Jarvis's "now" to try the
// brief and reminders, and "Test spend" pretends an amount was spent.

import { assistantName } from './identity.js';
import { pageHead } from './page-frame.js';
import { notificationStatus } from './alert-notes.js';
import { askNotifications } from './alerts.js';
import { money, checkLimit, limitHint, safetyCapText, overrideText, CONSOLE_STEPS, LIMIT_MAX } from './spend-notes.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(label, cls, onClick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
const permission = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

/**
 * @param root      the overlay element (#settings)
 * @param api       settingsApi (api.js)
 * @param onChange  () => void after a setting or the test clock changed (the alerts ask again)
 */
export function createSettingsPage({ root, api, onChange = () => {}, onClose = () => {}, onSpend = () => {}, voice = null }) {
  let opener = null;
  let editLimit = false;   // the limit box is open ("Change limit", or "Raise the limit")
  let showHow = false;     // the Anthropic Console steps are showing
  let advanced = false;    // the Advanced section is open (kept while the page redraws)
  const sheet = el('div', 'sheet ticks setpage');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'setTitle');
  const frame = pageHead({ title: 'Settings', titleId: 'setTitle', everywhere: true, onClose: () => close() });
  const content = el('div', 'mcontent');
  const foot = el('p', 'foot', 'Changes save straight away. Everything here is stored only on this Mac.');
  sheet.append(frame.head, content, foot);
  root.appendChild(sheet);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    close();
  }, true);

  /** One setting: name and hint on the left, the control and "Saved" on the right. */
  function row(name, hint, control) {
    const r = el('div', 'mrow srow');
    const left = el('div', 'grow');
    left.appendChild(el('div', 'sname', name));
    if (hint) left.appendChild(el('div', 'meta', hint));
    const saved = el('span', 'small dim ssaved'); saved.setAttribute('role', 'status');
    r.append(left, control, saved);
    return { r, saved };
  }
  function timeInput(value, label) {
    const i = el('input'); i.type = 'time'; i.value = value; i.required = true; i.setAttribute('aria-label', label);
    return i;
  }
  async function save(changes, saved) {
    const out = await api.set(changes);
    saved.textContent = out.error ? 'Couldn’t save' : 'Saved';
    saved.classList.toggle('err', !!out.error);
    setTimeout(() => { saved.textContent = ''; }, 2500);
    if (!out.error) onChange();
    if (out.spend) onSpend(out.spend);
    return out;
  }

  function render(data) {
    content.textContent = '';
    const s = data.settings;
    if (data.spend) content.appendChild(spending(data.spend));
    content.appendChild(el('h2', 'mgroup', 'Alerts'));
    const list = el('div', 'mlist');

    const brief = timeInput(s.briefTime, 'Morning brief time');
    const b = row('Morning brief', `Offered once a day, at this time or the first time you open ${assistantName()} after it.`, brief);
    brief.addEventListener('change', () => { if (brief.value) save({ briefTime: brief.value }, b.saved); });

    const mins = el('select'); mins.setAttribute('aria-label', 'Meeting heads-up');
    for (const m of [5, 10, 15, 30]) { const o = el('option', '', `${m} minutes before`); o.value = String(m); mins.appendChild(o); }
    mins.value = String(s.headsUpMinutes);
    const h = row('Meeting heads-up', 'Timed events on your main calendar. All-day events and ones you’ve declined get none.', mins);
    mins.addEventListener('change', () => save({ headsUpMinutes: Number(mins.value) }, h.saved));

    const from = timeInput(s.quietFrom, 'Quiet hours start'), to = timeInput(s.quietTo, 'Quiet hours end');
    const span = el('span', 'squiet'); span.append(from, el('span', 'dim', ' to '), to);
    const q = row('Quiet hours', 'Alerts still show, silently: no sound, no voice.', span);
    for (const i of [from, to]) i.addEventListener('change', () => { if (from.value && to.value) save({ quietFrom: from.value, quietTo: to.value }, q.saved); });

    const st = notificationStatus(permission());
    const box = el('span', 'snotify');
    box.appendChild(el('b', st.word === 'Allowed' ? 'ok' : st.word === 'Not allowed' ? 'warn' : '', st.word));
    if (st.canAsk) box.appendChild(button('Allow', 'btn xs', async () => { await askNotifications(); render(data); }));
    const n = row('Browser notifications', `So alerts reach you when the ${assistantName()} tab isn’t in front.`, box);
    list.append(b.r, h.r, q.r, n.r);
    if (st.help) list.appendChild(el('div', 'mrow small amberline', st.help));
    content.appendChild(list);

    content.appendChild(identity(s));
    if (voice) content.appendChild(voice.element());

    if (data.testMode) content.appendChild(testClock(data));
  }

  /** The assistant's name. The window reloads after saving, so every label shows the new one. */
  function identity(s) {
    const wrap = el('section');
    wrap.id = 'setAssistant';
    wrap.appendChild(el('h2', 'mgroup', 'Assistant'));
    const list = el('div', 'mlist');
    const name = el('input'); name.type = 'text'; name.maxLength = 24; name.value = s.assistantName; name.setAttribute('aria-label', 'Assistant name');
    const full = el('input'); full.type = 'text'; full.maxLength = 80; full.value = s.assistantFullName; full.setAttribute('aria-label', 'Full name (optional)');
    const n = row('Name', 'Shown in the window and used in conversation. Letters and numbers, up to 24.', name);
    const f = row('Full name (optional)', 'What the name stands for. Leave empty for none.', full);
    const save = el('div', 'mrow');
    const note = el('span', 'small dim', 'Saving reloads the window, which ends the conversation in progress.');
    note.setAttribute('role', 'status');
    save.append(el('div', 'grow'), note, button('Save name', 'btn xs', async () => {
      const out = await api.set({ assistantName: name.value, assistantFullName: full.value });
      if (!out.error) { location.reload(); return; }
      note.textContent = out.field === 'assistantName' ? 'Use letters and numbers, up to 24, with at least one letter.'
        : out.field === 'assistantFullName' ? 'Use plain letters, numbers and punctuation, up to 80.' : 'Couldn’t save';
      note.classList.add('err');
    }));
    list.append(n.r, f.r, save);
    wrap.appendChild(list);
    return wrap;
  }

  /** Spending this month (settings.html, AC-44 to AC-48). The numbers are the server's estimate. */
  function spending(v) {
    const wrap = el('section', 'spend');
    wrap.id = 'setSpending';
    wrap.appendChild(el('h2', 'mgroup', `Spending this month (${v.month})`));
    const list = el('div', 'mlist');

    // The total, the bar (tick at 80%, the percentage written), and Change limit.
    const top = el('div', 'mrow');
    const box = el('div', 'grow');
    const big = el('div', 'sbig');
    big.append(el('span', 'samount', money(v.total)), el('span', 'dim', `of ${money(v.limit)} limit`));
    if (!editLimit) big.appendChild(button('Change limit', 'btn xs', () => { editLimit = true; render(last); }));
    box.appendChild(big);
    const bar = el('div', `sbar ${v.state === 'paused' ? 'paused' : v.state === 'warning' ? 'warn' : ''}`);
    bar.setAttribute('aria-hidden', 'true');
    const fill = el('i'); fill.style.width = `${Math.min(100, v.percent)}%`;
    bar.append(fill, el('b'));
    box.appendChild(bar);
    const line = el('div', 'sline small');
    line.append(el('span', '', `${v.percent}% used`), el('span', 'dim', `Warning at 80% (${money(v.warnAt)})`), el('span', 'dim', `Resets on ${v.resetsOn}`));
    box.appendChild(line);
    box.appendChild(el('div', 'meta', `Claude (${assistantName()}’s brain): ${money(v.claude)} · Voice (speaking and listening): ${money(v.voice)}`));
    if (v.state === 'paused') box.appendChild(el('div', 'small amberline', 'Monthly limit reached. Paid requests are paused; reminders, Memory and Activity still work.'));
    if (v.overrideAt) box.appendChild(el('div', 'small amberline', overrideText(v.overrideAt)));
    if (editLimit) box.appendChild(limitEditor(v));
    top.appendChild(box);
    list.appendChild(top);

    // The voice prices depend on his plan: defaults he can change.
    const d = v.defaults || {};
    const checked = d.checked ? ` (checked ${new Date(d.checked).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })})` : '';
    // Everyday things stay above; prices, the safety cap and the Console steps sit under Advanced.
    const adv = el('details', 'adv');
    adv.open = advanced || showHow;
    adv.addEventListener('toggle', () => { advanced = adv.open; });
    adv.appendChild(el('summary', '', 'Advanced: voice prices and safety nets'));
    const extra = el('div', 'mlist');
    extra.append(
      el('div', 'mrow small dim', 'Fish Audio is counted at its list price: $15 per million bytes of text on s3-pro, nothing on s3-pro-free.'),
      priceRow('Voice price (ElevenLabs)', 'per 1,000 characters spoken', 'voicePer1kChars', v.voicePer1kChars,
        `Default estimate: ${money(d.voicePer1kChars)}, ElevenLabs’ list price for its Flash voices${checked}. Change it to match your plan.`),
      priceRow('Listening price (Deepgram)', 'per minute of listening', 'listenPerMinute', v.listenPerMinute,
        `Default estimate: ${money(d.listenPerMinute)}, Deepgram’s pay-as-you-go price for Flux${checked}. Change it to match your plan.`),
    );

    // Safety cap (AC-47): read only, with the real number.
    if (v.safetyCap) {
      const cap = row('Safety cap per request', safetyCapText(v.safetyCap), el('b', '', `${v.safetyCap} steps`));
      extra.appendChild(cap.r);
    }

    // Extra safety net (AC-48): plain steps for the Anthropic Console.
    const net = el('div', 'mrow');
    const netBox = el('div', 'grow');
    netBox.appendChild(el('div', 'sname', 'Extra safety net'));
    netBox.appendChild(el('div', 'meta', `These are ${assistantName()}’s own estimates. Also set a hard monthly limit in the Anthropic Console in case they’re wrong.`));
    if (showHow) {
      const ol = el('ol', 'small');
      for (const step of CONSOLE_STEPS) ol.appendChild(el('li', '', step));
      netBox.appendChild(ol);
    }
    net.appendChild(netBox);
    if (!showHow) net.appendChild(button('Show me how', 'btn xs', () => { showHow = true; render(last); }));
    extra.appendChild(net);
    adv.appendChild(extra);
    wrap.append(list, adv);
    return wrap;
  }

  /** "Change limit" open: $ [box] per month, Save limit / Cancel, and the error in plain words. */
  function limitEditor(v) {
    const ed = el('div', 'slimit');
    const label = el('label', '', 'Monthly limit for Claude and voice: $ ');
    const input = el('input'); input.type = 'number'; input.min = '1'; input.max = String(LIMIT_MAX); input.step = '1';
    input.value = String(v.limit); input.id = 'spendLimit';
    label.appendChild(input);
    const hint = el('div', 'meta', limitHint(v.limit, v.total));
    const err = el('div', 'small err'); err.setAttribute('role', 'alert');
    input.addEventListener('input', () => { const c = checkLimit(input.value); hint.textContent = c.error ? '' : limitHint(c.value, v.total); err.textContent = ''; });
    const saveIt = async () => {
      const c = checkLimit(input.value);
      if (c.error) { err.textContent = c.error; input.focus(); return; }
      const out = await api.set({ monthlyLimit: c.value });
      if (out.error) { err.textContent = out.field ? c.error : 'I couldn’t save that just now. Try again in a moment.'; return; }
      editLimit = false;
      onChange();
      if (out.spend) onSpend(out.spend);
      await refresh();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void saveIt(); } });
    ed.append(label, el('span', 'dim', 'per month'), button('Save limit', 'btn xs primary', saveIt), button('Cancel', 'btn xs', () => { editLimit = false; render(last); }));
    const all = el('div');
    all.append(ed, hint, err);
    setTimeout(() => { input.focus(); input.select(); }, 0);
    return all;
  }

  /** One voice price: saved straight away when it is a sensible number. */
  function priceRow(name, unit, key, value, hint) {
    const input = el('input'); input.type = 'number'; input.min = '0'; input.step = 'any'; input.value = String(value);
    input.setAttribute('aria-label', `${name}, dollars ${unit}`);
    const span = el('span', 'sprice'); span.append(el('span', 'dim', '$ '), input, el('span', 'dim small', ` ${unit}`));
    const r = row(name, hint, span);
    input.addEventListener('change', () => { if (input.value !== '') void save({ [key]: Number(input.value) }, r.saved); });
    return r.r;
  }

  /** Test mode only: move Jarvis's "now" (the server refuses this outside test mode). */
  function testClock(data) {
    const wrap = el('div', 'stest');
    wrap.appendChild(el('h2', 'mgroup', 'Test clock (test mode only)'));
    const list = el('div', 'mlist');
    const shown = new Date(data.now);
    const line = el('div', 'mrow');
    line.appendChild(el('span', 'grow', `${assistantName()}’s clock: ${shown.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${data.offsetMs ? ' (moved)' : ' (real time)'}`));
    const pick = el('input'); pick.type = 'datetime-local'; pick.setAttribute('aria-label', `Set ${assistantName()}’s clock to`);
    const set = async (change) => { await api.clock(change); onChange(); await refresh(); };
    line.append(pick, button('Set', 'btn xs', () => { if (pick.value) set({ at: new Date(pick.value).getTime() }); }),
      button('+10 min', 'btn xs', () => set({ addMs: 10 * 60 * 1000 })), button('+1 hour', 'btn xs', () => set({ addMs: 60 * 60 * 1000 })),
      button('Real time', 'btn xs', () => set({ real: true })));
    list.appendChild(line);
    // Pretend an amount was spent this month, to try the chip, the 80% card and Paused (test mode only).
    const spendLine = el('div', 'mrow');
    spendLine.appendChild(el('span', 'grow', 'Test spend this month'));
    const pretend = async (dollars) => { const out = await api.testSpend(dollars); if (out.spend) onSpend(out.spend); onChange(); await refresh(); };
    for (const d of [0, 6.4, 16.1, 20]) spendLine.appendChild(button(money(d), 'btn xs', () => pretend(d)));
    list.appendChild(spendLine);
    wrap.appendChild(list);
    return wrap;
  }

  let last = null;
  async function refresh() {
    const out = await api.get();
    if (out.error) { content.textContent = ''; content.appendChild(el('p', 'err', 'I couldn’t open Settings just now. Try again in a moment.')); return; }
    last = out;
    render(out);
    if (out.spend) onSpend(out.spend);
  }
  /** `limit: true` opens it with the limit box ready ("Raise the limit", "Change limit"). */
  async function openPage({ limit = false } = {}) {
    opener = document.activeElement;
    root.hidden = false;
    editLimit = limit;
    frame.show();
    await refresh();
  }
  function close() {
    voice?.close();
    root.hidden = true;
    opener?.focus?.();
    opener = null;
    onClose();
  }
  return { open: openPage, close, refresh: () => (root.hidden ? null : refresh()), get visible() { return !root.hidden; } };
}
