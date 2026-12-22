// The setup checklist screen (setup.html frames 4 to 13), covering what Step 1 needs:
// Claude key, voice, microphone, and the Anthropic Console safety net (AC-48, AC-50, AC-51).

import { assistantName } from './identity.js';
import { setupSteps, openStep } from './setup-steps.js';
import { getScope } from './scope.js';
import { getStatus } from './api.js';
import { microphonePermission } from './voice/mic.js';

const CONSOLE_KEYS = 'https://platform.claude.com/settings/keys';
// Address from Anthropic's rate-limits docs (checked 2026-12-18).
const CONSOLE_LIMITS = 'https://platform.claude.com/spending/spend-limits';
const DEEPGRAM_SIGNUP = 'https://console.deepgram.com/signup';
const DEEPGRAM_CONSOLE = 'https://console.deepgram.com';

// Business Edition: keys are pasted into boxes here. The page sends them once to Jarvis on this
// computer, which writes them into its settings file (.env); they are never shown again, never sent
// back to this page, and never shared. Boxes are password fields, so the key isn't shown on screen.
function pasteBox(name, label, hint = '') {
  return `<label class="fld"><span>${label}</span><input type="password" data-key="${name}" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="Paste here">${hint ? `<small>${hint}</small>` : ''}</label>`;
}
const SAVE_KEYS = '<button class="btn primary" data-act="save-keys">Save</button>';
const KEY_FOOT = `<p class="foot">Your key is saved in ${assistantName()}’s settings file on this computer. ${assistantName()} never shows it on screen or sends it anywhere except to that service.</p>`;
const keyError = (msg) => (msg ? `<p class="err" role="alert">${msg}</p>` : '');

function ownerBody(o, msg) {
  return `
    <p>So ${assistantName()} knows who it works for. It uses your name when it talks to you and to sign emails you approve.</p>
    <label class="fld"><span>Your name</span><input data-owner="name" maxlength="80" autocomplete="name" value="${esc(o?.name || '')}" placeholder="For example: Sam Taylor"></label>
    <label class="fld"><span>Your business</span><input data-owner="business" maxlength="80" autocomplete="organization" value="${esc(o?.business || '')}" placeholder="For example: Taylor Plumbing"></label>
    ${keyError(msg)}
    <div class="btns"><button class="btn primary" data-act="save-owner">Save</button></div>`;
}

function claudeBody(c, msg) {
  if (c === 'unreachable') return `
    <p>I couldn’t reach Claude to check your key. This is on their side, or your internet is down; try again in a few minutes.</p>
    <div class="btns"><button class="btn primary" data-act="recheck">Check again</button><button class="btn" data-act="skip-claude">Continue anyway</button></div>`;
  if (c === 'bad-model') return `
    <p>Your key works, but the model name in ${assistantName()}’s settings file (after <code class="c">JARVIS_MODEL=</code>) isn’t one Claude recognises. Delete that line to use the recommended model, then click <b>Check again</b>.</p>
    <div class="btns"><button class="btn primary" data-act="recheck">Check again</button></div>`;
  return `
    ${c === 'invalid' ? '<p>That Claude key didn’t work. Usually it was copied with a character missing, or it has been turned off. Copy it again (or create a new one) and paste it below.</p>' : `<p>${assistantName()} needs this key to think. Without it, nothing else works.</p>`}
    <ol><li>Open the <a href="${CONSOLE_KEYS}" target="_blank" rel="noopener">Anthropic Console</a> and sign in (or create an account).</li>
    <li>Add some credit under <b>Billing</b> ($5 is plenty to start).</li>
    <li>Go to <b>API keys</b>, click <b>Create key</b>, name it <b>${assistantName()}</b>, then copy it.</li>
    <li>Paste it below and click <b>Save</b>.</li></ol>
    ${pasteBox('ANTHROPIC_API_KEY', 'Claude key', 'It starts with sk-ant-')}
    ${keyError(msg)}
    <div class="btns">${SAVE_KEYS}</div>
    ${KEY_FOOT}`;
}

const GWS_STEPS = `
    <ol><li>Open the <b>Terminal</b> app (press <kbd class="k">Cmd</kbd> + <kbd class="k">Space</kbd>, type <b>Terminal</b>, press Return).</li>
    <li>Type <code class="c">gws auth login -s drive,gmail,sheets,docs,calendar</code> and press Return.</li>
    <li>Your browser opens. Sign in with the Google account your business uses, and tick every box Google shows.</li>
    <li>When it says you’re signed in, come back here and click <b>Check again</b>.</li></ol>
    <p class="foot">Not installed yet? The README (Step 8, "connect Google") walks you through installing the Google tool first. Google sometimes asks you to sign in again after a week; it’s the same steps.</p>`;

function googleBody(g) {
  const why = {
    'google-login': `Your Google sign-in has expired, so ${assistantName()} can’t see your calendar or email. It’s a quick fix:`,
    'google-permission': `${assistantName()} is signed in to Google, but without permission for calendar or email. Sign in again and tick every box:`,
    unreachable: 'Google didn’t answer just now. Check your internet connection and click Check again. If it keeps happening, sign in again:',
  }[g] || `${assistantName()} reads your calendar and email through Google, on this computer. Sign in once:`;
  return `
    <p>${why}</p>${GWS_STEPS}
    <div class="btns"><button class="btn primary" data-act="google-check">Check again</button><button class="btn" data-act="google-later">Do this later</button></div>`;
}

function voiceBody(v, msg) {
  const boxes = `
    ${pasteBox('ELEVENLABS_API_KEY', 'ElevenLabs key')}
    ${pasteBox('ELEVENLABS_VOICE_ID', 'Voice ID (optional)', 'Leave empty for the default voice')}
    ${keyError(msg)}`;
  if (v.selected === 'fish') return `
    <p>${v.status === 'ok' ? 'Your voice is Fish Audio and it’s working.' : 'Your voice is Fish Audio, and it isn’t working yet.'} Change it in <b>Settings</b>, under Voice.</p>
    <div class="btns"><button class="btn" data-act="recheck">Check again</button><button class="btn" data-act="voice-ok">Continue</button></div>`;
  if (!v.premium) return `
    <p>Optional. ${assistantName()} is using your Mac’s built-in voice, which is free. For a more natural voice, paste an ElevenLabs key: create an account at <a href="https://elevenlabs.io" target="_blank" rel="noopener">elevenlabs.io</a>, then copy a key from your profile’s <b>API Keys</b> page.</p>
    ${boxes}
    <div class="btns">${SAVE_KEYS}<button class="btn" data-act="voice-ok">Continue with the built-in voice</button></div>`;
  const why = v.status === 'bad-voice'
    ? 'The voice key works, but the chosen voice wasn’t found. Paste the ID of a voice from your ElevenLabs account, or continue with the default voice.'
    : v.status === 'unreachable'
      ? 'I couldn’t reach the voice service to check your key. Try again in a few minutes.'
      : 'That voice key didn’t work. Copy it again from your ElevenLabs account and paste it below.';
  return `
    <p>${why}</p>${boxes}
    <div class="btns">${SAVE_KEYS}<button class="btn" data-act="recheck">Check again</button><button class="btn" data-act="voice-ok">Continue with the built-in voice</button></div>`;
}

function earsBody(e, msg) {
  const steps = `
    <ol><li>Open <a href="${DEEPGRAM_SIGNUP}" target="_blank" rel="noopener">Deepgram’s sign-up page</a> and create a free account. No card is needed.</li>
    <li>In the <a href="${DEEPGRAM_CONSOLE}" target="_blank" rel="noopener">Deepgram Console</a>, click <b>Settings</b>, then <b>API Keys</b>, then <b>Create a New API Key</b>.</li>
    <li>Type a name, for example <b>${assistantName()}</b>, and click <b>Create Key</b>. Copy the key straight away: Deepgram shows it only once.</li>
    <li>Paste it below and click <b>Save</b>.</li></ol>
    ${pasteBox('DEEPGRAM_API_KEY', 'Deepgram key')}
    ${keyError(msg)}`;
  const buttons = `<div class="btns">${SAVE_KEYS}<button class="btn" data-act="ears-ok">Continue with Chrome’s listening</button></div>`;
  if (e.flux && e.status === 'invalid') return `
    <p>That Deepgram key didn’t work. Usually it was copied with a character missing. Copy it again (or create a new one) and paste it below. Chrome’s listening works meanwhile.</p>${steps}${buttons}`;
  if (e.flux && e.status === 'unreachable') return `
    <p>I couldn’t reach Deepgram to check your key. Try again in a few minutes. Chrome’s listening works meanwhile.</p>
    <div class="btns"><button class="btn primary" data-act="recheck">Check again</button><button class="btn" data-act="ears-ok">Continue with Chrome’s listening</button></div>`;
  return `
    <p>Optional. Natural listening lets me wait while you think, and hear you better when you talk over me. It uses Deepgram: about $0.39 per hour of listening, and new accounts get free credit. Without it I use Chrome’s listening, which is free.</p>
    ${steps}${KEY_FOOT}${buttons}`;
}

/** Text typed by the owner, made safe to put back into the page. */
function esc(t) { return String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/** The "Check my setup" result (Feature 2): one plain line per connection. */
export function checkRowsHtml(result) {
  if (!result) return '';
  const tag = { good: 'Working', optional: 'Optional', problem: 'Needs fixing' };
  return `<div class="checkres" role="status"><p><b>${esc(result.summary)}</b></p><ul>${result.rows.map((r) => `<li class="lv-${r.level}"><span class="tag${r.level === 'good' ? ' ok' : r.level === 'problem' ? ' amber' : ''}">${tag[r.level]}</span> ${esc(r.text)}</li>`).join('')}</ul></div>`;
}

export async function runSetupCheck() {
  const res = await fetch('/api/business/setup/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!res.ok) throw new Error(`check ${res.status}`);
  return res.json();
}

function micBody(mic) {
  if (mic === 'denied') return `
    <p>The microphone is blocked, so ${assistantName()} can’t hear you. Typing still works. To allow it:</p>
    <ol><li>Click the small icon at the left of the web address (it looks like two sliders).</li>
    <li>Next to <b>Microphone</b>, choose <b>Allow</b>.</li>
    <li>Reload this page (<kbd class="k">Cmd</kbd> + <kbd class="k">R</kbd>).</li></ol>
    <p class="foot">Still blocked? Open the Apple menu → System Settings → Privacy &amp; Security → Microphone, turn on Google Chrome, then quit and reopen Chrome.</p>
    <div class="btns"><button class="btn primary" data-act="mic-check">Check again</button><button class="btn" data-act="mic-skip">Skip, I’ll type for now</button></div>`;
  return `
    <p>So you can talk to ${assistantName()}. Chrome will ask you to allow it: click <b>Allow</b>. ${assistantName()} only listens after you press Talk.</p>
    <div class="btns"><button class="btn primary" data-act="mic-allow">Allow microphone</button><button class="btn" data-act="mic-skip">Skip, I’ll type for now</button></div>`;
}

function safetyBody(showHow) {
  return `
    <p>${assistantName()} keeps its own monthly limit (Settings, Spending), but its figures are estimates. As a safety net, also set a hard limit with Anthropic, for example $25, so a mistake can never cost more.</p>
    ${showHow ? `<ol><li>Open <a href="${CONSOLE_LIMITS}" target="_blank" rel="noopener">Spend limits in the Anthropic Console</a> and sign in.</li>
      <li>Next to <b>Monthly spend limit</b>, click <b>Adjust limit</b> (or <b>Set limit</b>).</li>
      <li>Enter an amount, for example 25, and save.</li>
      <li>Anthropic will then refuse requests above that amount, even if ${assistantName()}’s own count is wrong.</li></ol>` : ''}
    <div class="btns">${showHow ? '' : '<button class="btn" data-act="safety-how">Show me how</button>'}<button class="btn primary" data-act="safety-done">I’ve done this</button><button class="btn" data-act="safety-later">Remind me later</button></div>`;
}

/** The Google step's status: one tiny read through Jarvis on this computer. */
async function googleNow() {
  try {
    const res = await fetch('/api/google/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: getScope() || undefined }) });
    const out = await res.json();
    if (out.ok) return 'ok';
    return ['google-login', 'google-permission', 'google-missing'].includes(out.kind) ? out.kind : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

export function createSetup({ settings, onDone }) {
  const root = document.getElementById('setup');
  let status = null;
  let mic = 'unknown';
  let showHow = false;
  let google = 'unknown';     // the last Google check (Business Edition: a required step)
  let msg = '';               // a plain problem line under the open step's boxes
  let checkResult = null;     // the last "Check my setup"
  const local = () => ({
    google,
    googleSkipped: settings.get('jarvis.googleLater', '0') === '1',
    mic,
    micSkipped: settings.get('jarvis.micSkipped', '0') === '1',
    voiceAck: settings.get('jarvis.voiceAck', '0') === '1',
    earsAck: settings.get('jarvis.earsAck', '0') === '1',
    safety: settings.get('jarvis.safetyNet', ''),
  });

  function render() {
    const steps = setupSteps(status, local());
    const open = openStep(steps);
    const bodies = {
      owner: () => ownerBody(status.owner, msg),
      claude: () => claudeBody(status.claude, msg),
      google: () => googleBody(google),
      voice: () => voiceBody(status.voice, msg),
      mic: () => micBody(mic),
      ears: () => earsBody(status.voice.ears, msg),
      safety: () => safetyBody(showHow),
    };
    const items = steps.map((s, i) => `
      <li class="step${s.id === open ? ' open' : ''}${s.done ? ' done' : ''}">
        <div class="sh"><span class="num" aria-hidden="true">${s.done ? '✓' : i + 1}</span><h2>${s.title}</h2><span class="tag${s.done ? ' ok' : s.blocking ? ' amber' : ''}">${s.word}</span></div>
        ${s.id === open ? `<div class="body">${bodies[s.id]()}</div>` : ''}
      </li>`).join('');
    root.innerHTML = open ? `
      <div class="sheet ticks" role="dialog" aria-labelledby="setupTitle">
        <h1 id="setupTitle">Let’s get ${assistantName()} ready</h1>
        <p class="lead">${steps.length} short steps. I’ll tell you exactly what’s missing and how to fix it.</p>
        <ol class="steps">${items}</ol>
      </div>` : `
      <div class="sheet ticks" role="dialog" aria-labelledby="setupTitle">
        <h1 id="setupTitle">You’re all set</h1>
        <p class="lead">Click Talk or press Space and say hello. Try “What’s on today?” or open <b>Business</b> to let ${assistantName()} read your website.</p>
        ${checkRowsHtml(checkResult)}
        <div class="btns"><button class="btn primary" data-act="finish">Start talking to ${assistantName()}</button><button class="btn" data-act="check-setup">Check my setup</button></div>
      </div>`;
    root.hidden = false;
    const first = root.querySelector('.step.open .btn.primary, [data-act="finish"]');
    if (first) first.focus();
  }

  async function recheck() {
    root.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { status = await getStatus(true); } catch { /* server gone: the "Jarvis has stopped" overlay takes over */ }
    render();
  }

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'recheck') await recheck();
    else if (act === 'save-owner') {
      const val = (k) => root.querySelector(`[data-owner="${k}"]`)?.value || '';
      b.disabled = true;
      try {
        const res = await fetch('/api/business/owner/set', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: val('name'), business: val('business') }) });
        msg = res.ok ? '' : 'Please type both your name and your business name.';
      } catch { msg = `That didn’t save. Check that ${assistantName()} is still running, then try again.`; }
      await recheck();
    } else if (act === 'save-keys') {
      const keys = {};
      root.querySelectorAll('.step.open input[data-key]').forEach((i) => { if (i.value.trim()) keys[i.dataset.key] = i.value; });
      if (!Object.keys(keys).length) { msg = 'Paste the key in the box first.'; render(); return; }
      b.disabled = true;
      try {
        const res = await fetch('/api/business/keys/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys }) });
        const out = await res.json().catch(() => ({}));
        msg = res.ok ? ''
          : out.kind === 'shape' ? `That doesn’t look like ${out.problems.map((p) => `a${/^[AEIOU]/.test(p.label) ? 'n' : ''} ${p.label}`).join(' or ')}. Copy it again, with nothing before or after it, and paste it.`
            : `${assistantName()} couldn’t save that on this computer. Try again; if it keeps happening, restart ${assistantName()}.`;
      } catch { msg = `That didn’t save. Check that ${assistantName()} is still running, then try again.`; }
      // The boxes are emptied whatever happened: the key isn't kept on the page.
      root.querySelectorAll('input[data-key]').forEach((i) => { i.value = ''; });
      if (msg) { render(); return; }
      await recheck();
    } else if (act === 'google-check') { b.disabled = true; google = await googleNow(); render(); }
    else if (act === 'google-later') { settings.set('jarvis.googleLater', '1'); render(); }
    else if (act === 'check-setup') {
      b.disabled = true; b.textContent = 'Checking…';
      try { checkResult = await runSetupCheck(); } catch { checkResult = { summary: `I couldn’t run the check. Is ${assistantName()} still running?`, rows: [] }; }
      render();
    }
    else if (act === 'open-env') fetch('/api/open-env', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    else if (act === 'skip-claude') { status = { ...status, claude: 'ok-unchecked' }; finish(); }
    else if (act === 'voice-ok') { settings.set('jarvis.voiceAck', '1'); render(); }
    else if (act === 'ears-ok') { settings.set('jarvis.earsAck', '1'); render(); }
    else if (act === 'mic-allow' || act === 'mic-check') {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
        mic = 'granted';
      } catch {
        mic = 'denied';
      }
      render();
    } else if (act === 'mic-skip') { settings.set('jarvis.micSkipped', '1'); render(); }
    else if (act === 'safety-how') { showHow = true; render(); }
    else if (act === 'safety-done') { settings.set('jarvis.safetyNet', 'done'); render(); }
    else if (act === 'safety-later') { settings.set('jarvis.safetyNet', 'later'); render(); }
    else if (act === 'finish') finish();
  });

  function finish() {
    settings.setupDone = true;
    root.hidden = true;
    root.innerHTML = '';
    onDone(status);
  }

  return {
    async show(currentStatus) {
      status = currentStatus;
      msg = '';
      google = await googleNow();
      if (google === 'ok') settings.set('jarvis.googleLater', '0');
      mic = await microphonePermission();
      // A broken premium voice key asks again on each start until it's fixed (setup.html 13).
      if (status.voice.premium && status.voice.status !== 'ok') settings.set('jarvis.voiceAck', '0');
      // The same for a Deepgram key that didn't work.
      if (status.voice.ears && status.voice.ears.flux && status.voice.ears.status === 'invalid') settings.set('jarvis.earsAck', '0');
      render();
    },
    get visible() { return !root.hidden; },
  };
}
