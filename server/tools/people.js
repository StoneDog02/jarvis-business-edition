// Who Jarvis may write to or invite (AC-27, AC-29). Email addresses are never invented: an
// address can be used only if it appeared in Google data Jarvis fetched in this conversation
// (senders, recipients, event guests) or in the owner's own words. Each window's conversation keeps
// its own list (session.people), in working memory only; nothing here is saved or logged.

import { isAddress } from '../email-raw.js';

const clean = (s) => String(s ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();

/** "Ali Khan <ali@example.com>, bob@example.com" -> [{ name, address }]. Commas inside quotes stay. */
export function parseAddressList(header) {
  const out = [];
  let part = '', quoted = false, angle = false;
  const push = () => {
    const p = part.trim();
    part = '';
    if (!p) return;
    const m = /^(.*?)<([^>]+)>\s*$/.exec(p);
    const address = clean(m ? m[2] : p).toLowerCase();
    const name = m ? clean(m[1]).replace(/^"|"$/g, '').replace(/\\(.)/g, '$1').trim() : '';
    if (isAddress(address)) out.push({ name, address });
  };
  for (const ch of String(header ?? '')) {
    if (ch === '"' && !angle) quoted = !quoted;
    else if (ch === '<' && !quoted) angle = true;
    else if (ch === '>' && !quoted) angle = false;
    if (ch === ',' && !quoted && !angle) push(); else part += ch;
  }
  push();
  return out;
}

/** Plain addresses written in a message, for example "email bob@example.com about it". */
export function addressesIn(text) {
  return (String(text ?? '').match(/[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) || [])
    .map((a) => a.replace(/[.]+$/, '').toLowerCase()).filter(isAddress).map((address) => ({ name: '', address }));
}

/** Add people seen in Google data or in the owner's words. A name, once known, is kept. */
export function notePeople(session, people) {
  if (!session) return;
  if (!(session.people instanceof Map)) session.people = new Map();
  for (const p of people || []) {
    if (!p || !isAddress(p.address)) continue;
    const key = p.address.toLowerCase();
    const known = session.people.get(key);
    session.people.set(key, { address: key, name: clean(p.name) || known?.name || '' });
    while (session.people.size > 500) session.people.delete(session.people.keys().next().value);
  }
}

const words = (s) => (clean(s).toLowerCase().match(/[\p{L}\p{N}']+/gu) || []);

/**
 * Who "Sara" (or "sara@example.com") is, from the people seen in this conversation.
 * { person } when exactly one matches, { several: [people] } for more than one, { none: true }.
 */
export function resolvePerson(session, query) {
  const q = clean(query);
  const people = session?.people instanceof Map ? [...session.people.values()] : [];
  const m = /<([^>]+)>/.exec(q);
  const asAddress = (m ? m[1] : q).toLowerCase();
  if (isAddress(asAddress)) {
    const p = people.find((x) => x.address === asAddress);
    return p ? { person: p } : { none: true, address: asAddress };
  }
  const want = words(q);
  if (!want.length) return { none: true };
  const hits = people.filter((p) => {
    const have = new Set([...words(p.name), p.address.split('@')[0]]);
    return want.every((w) => have.has(w));
  });
  if (hits.length === 1) return { person: hits[0] };
  if (hits.length > 1) return { several: hits };
  return { none: true };
}

/** "Sara Lane <sara@example.com>" (or just the address when there is no name). */
export const personText = (p) => (p.name ? `${p.name} <${p.address}>` : p.address);
/** "Sara" (a first name for spoken and short text), or the address. */
export const firstName = (p) => (p.name ? p.name.split(' ')[0] : p.address);
