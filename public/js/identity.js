// Who the assistant is: its display name and optional full name. Used by the page and the server.
// The saved values live in business-data/settings.json. The server writes them into index.html
// (the two <meta> tags), so the page knows its name before any other module builds its text; a
// changed name therefore takes effect when the page reloads.

export const DEFAULT_ASSISTANT_NAME = 'ATLAS';
export const DEFAULT_ASSISTANT_FULL_NAME = 'Autonomous Task Logistics & Assistance System';

// Plain letters and numbers: the name is matched against what speech recognition hears.
const NAME = /^(?=.*[A-Za-z])[A-Za-z0-9][A-Za-z0-9 .'-]{0,23}$/;
const FULL_NAME = /^[A-Za-z0-9 .,&'()/-]{0,80}$/;

const tidy = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** A usable display name, or null. */
export const cleanAssistantName = (v) => (NAME.test(tidy(v)) ? tidy(v) : null);
/** A usable full name ('' for none), or null. */
export const cleanFullName = (v) => (FULL_NAME.test(tidy(v)) ? tidy(v) : null);

function fromPage(which) {
  if (typeof document === 'undefined') return undefined;
  return document.querySelector?.(`meta[name="${which}"]`)?.getAttribute('content') ?? undefined;
}

let name = cleanAssistantName(fromPage('assistant-name')) || DEFAULT_ASSISTANT_NAME;
let fullName = cleanFullName(fromPage('assistant-full-name') ?? DEFAULT_ASSISTANT_FULL_NAME) ?? '';

export const assistantName = () => name;
export const assistantFullName = () => fullName;

/** The server calls this with the saved settings. */
export function setIdentity({ assistantName: n, assistantFullName: f } = {}) {
  name = cleanAssistantName(n) || DEFAULT_ASSISTANT_NAME;
  fullName = cleanFullName(f ?? DEFAULT_ASSISTANT_FULL_NAME) ?? '';
}

/** `text` (already lower case) with the assistant's name taken out: "yes please, atlas" -> "yes please, ". */
export function withoutName(text) {
  const n = name.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n) return String(text);
  const pattern = n.split(' ').join('[^a-z0-9\']+');
  return String(text).replace(new RegExp(`(?<![a-z0-9'])${pattern}(?![a-z0-9])`, 'g'), ' ');
}

/** The name as a voice should read it: "ATLAS" would be spelled out by some voices, "Atlas" isn't. */
export function spokenName(text) {
  if (name.length < 2 || name !== name.toUpperCase()) return text;
  const said = name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return String(text).replace(new RegExp(`(?<![A-Za-z0-9])${name.replace(/[.]/g, '\\.')}(?![A-Za-z0-9])`, 'g'), said);
}
