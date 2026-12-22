// The header every secondary page shares: its title, whose things it is showing, and Close.

let workspaceLabel = '';
export function setWorkspaceLabel(label) { workspaceLabel = String(label || ''); }
/** "Freelance / Takeoffs" reads "Freelance › Takeoffs", as in the top bar. */
export const contextName = (label = workspaceLabel) => String(label).replace(/\s*\/\s*/g, ' › ');
/** The chip's words: `everywhere` pages show every workspace's things, the others only this one's. */
export const chipText = (everywhere, label = workspaceLabel) => (everywhere ? 'All workspaces' : contextName(label));

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Returns { head, title, show() }. Call `show()` on opening: it fills the chip and focuses the title. */
export function pageHead({ title, titleId, everywhere = false, onClose }) {
  const head = el('div', 'mhead');
  const h = el('h1', '', title);
  h.id = titleId;
  h.tabIndex = -1;
  const chip = el('span', 'wschip');
  const close = el('button', 'iconbtn', 'Close');
  close.type = 'button';
  close.addEventListener('click', onClose);
  head.append(h, chip, el('span', 'spacer'), close);
  return {
    head,
    title: h,
    chip,
    show() {
      chip.textContent = chipText(everywhere);
      chip.hidden = !chip.textContent;
      h.focus();
    },
  };
}
