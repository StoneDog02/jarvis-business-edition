// Settings, "Voice": which voice speaks, and Fish Audio's key, voice ID, model and test.
// The provider shown as in use is the saved setting. The key is only ever sent, never read back.

import { assistantName } from './identity.js';
import { VOICE_PROVIDERS, PROVIDER_LABELS } from './voice/providers.js';
import { createPremiumMouth } from './voice/premium.js';
import { fishProblem } from './ui.js';
import { streamTestSpeech } from './api.js';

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
const MODEL_WORDS = { 's3-pro': 's3-pro (paid)', 's3-pro-free': 's3-pro-free (free, fair-use limits)' };
const SELECT_PROBLEMS = {
  key: 'Save the Fish Audio key first.', 'bad-voice': 'Save a voice ID first.',
  untested: 'Press Test voice first, and let it finish.',
};

/**
 * @param api         voiceApi (api.js)
 * @param onSelected  () => Promise: the window switches to the saved voice
 * @param busy        () => true while a conversation is on (no test then)
 */
export function createVoiceSettings({ api, onSelected = async () => {}, busy = () => false }) {
  const root = el('section');
  root.id = 'setVoice';
  let view = null;
  let showFish = false;   // the Fish boxes are open (also before Fish is chosen)
  let message = '';
  let title = '';         // the chosen voice's name, once Fish has been asked
  let tester = null;

  function row(name, hint, ...controls) {
    const r = el('div', 'mrow srow');
    const left = el('div', 'grow');
    left.appendChild(el('div', 'sname', name));
    if (hint) left.appendChild(el('div', 'meta', hint));
    r.append(left, ...controls);
    return r;
  }
  function say(text) { message = text; draw(); }

  async function refresh() {
    const out = await api.get();
    if (out.error) { root.textContent = ''; root.append(el('h2', 'mgroup', 'Voice'), el('div', 'small err', `Couldn’t read the voice settings. Is ${assistantName()} still running?`)); return; }
    view = out;
    draw();
  }

  async function select(provider) {
    const out = await api.select(provider);
    if (out.error) { showFish = provider === 'fish' || showFish; say(SELECT_PROBLEMS[out.kind] || 'That didn’t save. Try again.'); return; }
    view = out;
    showFish = provider === 'fish';
    await onSelected();
    say(`${PROVIDER_LABELS[provider]} is now your voice.`);
  }

  async function change(changes) {
    const out = await api.fish(changes);
    if (out.error) { say(out.field === 'fishVoiceId' ? 'That doesn’t look like a voice ID. Copy the ID only, not the web address.' : 'That didn’t save.'); return false; }
    view = out;
    if (view.provider === 'fish') await onSelected();
    return true;
  }

  async function checkVoice() {
    const out = await api.check();
    title = out.status === 'ok' ? out.title : '';
    say(out.status === 'ok' ? 'Saved. Press Test voice to hear it.' : fishProblem(out.status));
  }

  function test() {
    if (busy()) { say('End the conversation first, then test the voice.'); return; }
    if (!tester) {
      tester = createPremiumMouth({ fetchSpeech: null, stream: streamTestSpeech, name: 'fish' });
      tester.setHandlers({
        start: () => say('Playing…'),
        end: async () => { message = 'That’s how it sounds.'; await refresh(); },
        error: (_id, kind) => say(kind === 'paused' ? 'The monthly limit is reached, so paid requests are paused.' : fishProblem(kind)),
      });
    }
    tester.stop();
    tester.prime();
    say('Asking Fish Audio…');
    tester.speak('Voice test.');
  }

  function draw() {
    if (!view) return;
    root.textContent = '';
    root.appendChild(el('h2', 'mgroup', 'Voice'));
    const list = el('div', 'mlist');

    const choices = el('span', 'squiet');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Voice provider');
    for (const id of VOICE_PROVIDERS) {
      const active = view.provider === id;
      const b = button(`${active ? '✓ ' : ''}${PROVIDER_LABELS[id]}`, `btn xs${active ? ' primary' : ''}`, () => {
        if (id === 'fish') { showFish = true; if (!view.fish.tested) { say(active ? '' : 'Set up Fish Audio below, test it, then choose it.'); return; } }
        void select(id);
      });
      b.setAttribute('aria-pressed', String(active));
      if (id === 'elevenlabs' && !view.elevenlabs.hasKey) { b.disabled = true; b.title = 'Add an ElevenLabs key first (Business, Setup).'; }
      choices.appendChild(b);
    }
    list.appendChild(row('Voice provider', `In use: ${PROVIDER_LABELS[view.provider]}. Only this one is used; if it fails, replies show as text.`, choices));

    if (showFish || view.provider === 'fish') {
      const f = view.fish;
      const key = el('input'); key.type = 'password'; key.autocomplete = 'off'; key.placeholder = f.hasKey ? 'Paste a new key' : 'Paste your key';
      key.setAttribute('aria-label', 'Fish Audio API key');
      list.appendChild(row('API key', f.hasKey ? 'Saved on this Mac. It is never shown again.' : 'Not added yet. Create one at fish.audio.', key,
        button(f.hasKey ? 'Replace key' : 'Save key', 'btn xs', async () => {
          if (!key.value.trim()) return;
          const out = await api.saveFishKey(key.value);
          if (out.error) { say(out.kind === 'shape' ? 'That doesn’t look like a Fish Audio key.' : 'The key couldn’t be saved.'); return; }
          await refresh();
          if (view.provider === 'fish') await onSelected();
          say('Key saved.');
        })));

      const voice = el('input'); voice.type = 'text'; voice.value = f.voiceId; voice.maxLength = 64; voice.setAttribute('aria-label', 'Fish Audio voice ID');
      list.appendChild(row('Voice ID', title ? `Voice: ${title}` : 'The reference ID of a Fish Audio voice (your own, or a public one).', voice,
        button('Save voice', 'btn xs', async () => { title = ''; if (await change({ voiceId: voice.value })) await checkVoice(); })));

      const model = el('select'); model.setAttribute('aria-label', 'Fish Audio model');
      for (const m of f.models) { const o = el('option', '', MODEL_WORDS[m] || m); o.value = m; model.appendChild(o); }
      model.value = f.model;
      model.addEventListener('change', async () => { if (await change({ model: model.value })) say('Model saved.'); });
      list.appendChild(row('Model', 's3-pro costs about $15 per million characters of English. s3-pro-free costs nothing.', model));

      const controls = [button('Test voice', 'btn xs', test)];
      if (view.provider !== 'fish' && f.tested) controls.push(button('Use Fish Audio', 'btn xs primary', () => void select('fish')));
      list.appendChild(row('Try it', 'Plays one short sentence with the settings above.', ...controls));
    }
    const note = el('div', 'mrow small', message);
    note.setAttribute('role', 'status');
    note.hidden = !message;
    list.appendChild(note);
    root.appendChild(list);
  }

  return {
    /** The section's element; reads the current settings each time the page draws. */
    element() { void refresh(); return root; },
    /** Settings closed: stop any test and start clean next time. */
    close() { tester?.stop(); message = ''; showFish = false; },
  };
}
