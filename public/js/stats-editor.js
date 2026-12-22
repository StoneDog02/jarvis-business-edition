// The small editor for the key numbers card: up to 4 numbers, a title and a progress bar, typed by
// The owner (the form, limits and checks come from Jarvis Studio). Saved as he types in Chrome's storage
// on this Mac; nothing is sent anywhere. A native <dialog>, so focus stays inside it and Esc closes it.

import { shownStats, halfRows, loadStats, saveStats, charCount, STATS_LIMITS, STATS_WORDS } from './hud-stats.js';
import { fillStatsCard } from './key-numbers.js';

const $ = (id) => document.getElementById(id);

/** @param onChange (shown) => {}, the card's new content (shownStats) */
export function createStatsEditor({ settings, onChange }) {
  const dialog = $('statsEditor');
  const inputs = [...dialog.querySelectorAll('[data-f]')];
  const box = (f) => dialog.querySelector(`[data-f="${f}"]`);
  const limitOf = (f) => (/^(v|bv)/.test(f) ? STATS_LIMITS.value : STATS_LIMITS.label);
  const rows = [0, 1, 2, 3];

  function fill(s) {
    box('title').value = s.title;
    for (const i of rows) { box(`l${i}`).value = s.items[i].label; box(`v${i}`).value = s.items[i].value; }
    box('bl').value = s.bar.label; box('bv').value = s.bar.value;
  }
  function typed() {
    return {
      title: box('title').value,
      items: rows.map((i) => ({ label: box(`l${i}`).value, value: box(`v${i}`).value })),
      bar: { label: box('bl').value, value: box('bv').value },
    };
  }
  /** A box whose row isn't shown: marked, and its reason read out with it. */
  function mark(input, errId) {
    input.closest('.inp').classList.toggle('bad', !!errId);
    if (errId) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', errId); }
    else { input.removeAttribute('aria-invalid'); if (input.dataset.f !== 'bv') input.removeAttribute('aria-describedby'); }
  }

  function render() {
    const s = typed(), shown = shownStats(s), half = halfRows(s);
    for (const i of rows) {
      const missing = half.find((r) => r.row === i)?.missing;
      const err = $(`stErr${i}`);
      err.hidden = !missing;
      err.textContent = missing === 'label' ? STATS_WORDS.noLabel : missing === 'value' ? STATS_WORDS.noValue : '';
      mark(box(`l${i}`), missing === 'value' ? err.id : null);
      mark(box(`v${i}`), missing === 'label' ? err.id : null);
    }
    const hint = $('stBarHint');
    const barHalf = !!s.bar.label.trim() && !s.bar.value.trim();
    hint.textContent = barHalf ? STATS_WORDS.noValue : shown.bar && shown.bar.pct == null ? STATS_WORDS.barText : STATS_WORDS.barHint;
    hint.classList.toggle('err', barHalf);
    mark(box('bl'), barHalf ? hint.id : null);
    for (const input of inputs) {
      const count = dialog.querySelector(`[data-c="${input.dataset.f}"]`);
      count.textContent = charCount(input.value.length, limitOf(input.dataset.f));
      count.hidden = !count.textContent;
    }
    fillStatsCard($('statsPreview'), shown);
    return shown;
  }
  function changed() {
    const ok = saveStats(settings, typed());
    $('stSave').textContent = ok ? STATS_WORDS.saved : STATS_WORDS.notSaved;
    $('stSave').classList.toggle('err', !ok);
    onChange(render());
  }

  dialog.addEventListener('input', changed);
  $('statsDone').addEventListener('click', () => dialog.close());
  // No "are you sure?": each box keeps its own undo (Cmd + Z) while the editor is open.
  $('statsClear').addEventListener('click', () => {
    for (const input of inputs) {
      if (!input.value) continue;
      input.focus(); input.select();
      if (!document.execCommand?.('delete')) input.value = '';
    }
    changed();
    $('statsClear').focus();
  });

  return {
    open() {
      fill(loadStats(settings));
      $('stSave').textContent = '';
      dialog.showModal();
      render();                        // after it opens: the preview's numbers are measured to fit
      box('title').focus();
    },
    close() { dialog.close(); },       // does nothing if it isn't open
    get visible() { return dialog.open; },
  };
}
