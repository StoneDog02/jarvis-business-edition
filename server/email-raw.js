// Builds the exact email Jarvis sends (Step 3c, AC-29): a plain-text RFC 2822 message that Jarvis
// writes itself, so the bytes that reach Gmail match the approval card word for word.
//
//   - Non-ASCII names and subjects are encoded per RFC 2047 (UTF-8, base64 "encoded words").
//   - The text is UTF-8, base64 encoded, so any character arrives unchanged.
//   - Every message carries its own unique Message-ID, so Jarvis can later look for it in Gmail
//     ("rfc822msgid:") when it can't tell whether a send went through (never send twice).
//   - Replies carry In-Reply-To and References, so Gmail keeps them in the same conversation.
// No attachments, CC or BCC in this version. Header values can't contain line breaks (no
// header injection): they are checked before a card is ever shown.

import crypto from 'node:crypto';

const CRLF = '\r\n';
// A plain email address: no spaces, quotes, angle brackets, commas or line breaks.
export const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;

export const isAddress = (s) => typeof s === 'string' && s.length <= 254 && ADDRESS.test(s);

/** A new Message-ID: <jarvis.random@jarvis.local>. Random, so no two messages share one. */
export function newMessageId() {
  return `<jarvis.${crypto.randomBytes(12).toString('hex')}@jarvis.local>`;
}

/**
 * RFC 2047 encoded words for a header value, each at most 75 characters, split between whole
 * characters (never inside one). Plain printable ASCII is left as it is.
 */
export function encodeHeaderText(text) {
  const s = String(text ?? '');
  if (PRINTABLE_ASCII.test(s)) return s;
  const words = [];
  let chunk = '';
  for (const ch of s) {
    // "=?UTF-8?B?" + base64 + "?=" is 12 characters; 45 bytes of text become 60 of base64.
    if (Buffer.byteLength(chunk + ch, 'utf8') > 45) { words.push(chunk); chunk = ''; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join(`${CRLF} `);
}

/** "Ali Khan" <ali@example.com>, with the name encoded or quoted as needed. */
export function formatAddress({ name = '', address }) {
  const n = String(name || '').trim();
  if (!n) return address;
  if (!PRINTABLE_ASCII.test(n)) return `${encodeHeaderText(n)} <${address}>`;
  return `"${n.replace(/["\\]/g, '\\$&')}" <${address}>`;
}

/** Wrap base64 at 76 characters a line, as MIME asks. */
const wrap76 = (b64) => b64.replace(/.{1,76}/g, (line) => line + CRLF).replace(/\r\n$/, '');

/** No header value may break a line (it would start a new header). */
const oneLine = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ');

/**
 * The whole message as text. `to`: [{ name, address }]. `inReplyTo` / `references`: Message-IDs
 * of the email being answered. `date`: a Date (for the Date header).
 */
export function buildMessage({ to, subject, text, messageId, inReplyTo = '', references = '', date = new Date() }) {
  if (!Array.isArray(to) || !to.length || !to.every((r) => isAddress(r.address))) throw new Error('every recipient needs a plain email address');
  const headers = [
    `To: ${to.map((r) => formatAddress({ name: oneLine(r.name), address: r.address })).join(', ')}`,
    `Subject: ${encodeHeaderText(oneLine(subject))}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${oneLine(messageId)}`,
  ];
  if (inReplyTo) headers.push(`In-Reply-To: ${oneLine(inReplyTo)}`);
  if (references) headers.push(`References: ${oneLine(references)}`);
  headers.push('MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64');
  // Line breaks in the text become CRLF, as email expects; the words themselves are untouched.
  const body = String(text ?? '').replace(/\r\n|\r|\n/g, CRLF);
  return `${headers.join(CRLF)}${CRLF}${CRLF}${wrap76(Buffer.from(body, 'utf8').toString('base64'))}${CRLF}`;
}

/** The message as Gmail's API wants it: base64url of the whole thing. */
export const toRaw = (message) => Buffer.from(message, 'utf8').toString('base64url');

/** Read a raw message back (headers and text). Used by the tests and the stand-in gws. */
export function readRaw(raw) {
  const msg = Buffer.from(String(raw), 'base64url').toString('utf8');
  const split = msg.indexOf(CRLF + CRLF);
  const head = msg.slice(0, split).replace(/\r\n[ \t]/g, ' ');   // unfold
  const headers = {};
  for (const line of head.split(CRLF)) {
    const i = line.indexOf(':');
    headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  // Space between two encoded words is dropped (RFC 2047 6.2); space before plain text is kept.
  const decodeWords = (v) => String(v || '').replace(/=\?UTF-8\?B\?([^?]*)\?=(?:\s+(?==\?UTF-8\?B\?))?/gi, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  const text = Buffer.from(msg.slice(split + 4).replace(/\s+/g, ''), 'base64').toString('utf8');
  return { headers, subject: decodeWords(headers.subject).trim(), to: decodeWords(headers.to), text };
}
