// Reading the business's own website (Business brain, Website check). Only ever GET or HEAD:
// Jarvis never submits a form, logs in, or changes anything on the site. Pages are capped in
// size and number, and every request has a time limit.

import { assistantName } from '../../public/js/identity.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const PAGE_TIMEOUT_MS = 10_000;
export const MAX_PAGE_BYTES = 1_500_000;
export const USER_AGENT = 'JarvisBusinessAssistant/1.0 (reads this site for its owner)';

/** "example.com" -> "https://example.com/". Returns null for anything that isn't a web address. */
export function normaliseSite(input) {
  let t = String(input ?? '').trim();
  if (!t || t.length > 300 || /\s/.test(t)) return null;
  if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
  try {
    const u = new URL(t);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    if (u.username || u.password) return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', euro: '€', copy: '©', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };
function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The readable words of a page: no scripts, styles, menus' markup or tags; one line per block. */
export function htmlToText(html) {
  const s = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer|address|dt|dd|blockquote|table)\s*>/gi, '\n')
    .replace(/<(li)\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ');
  return decode(s).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** The page's <title>, if any. */
export function pageTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html));
  return m ? decode(m[1]).replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}

/** Every link on the page as an absolute address, with its visible words. */
export function pageLinks(html, base) {
  const out = [];
  for (const m of String(html).matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decode(m[2]).trim();
    if (!href || /^(mailto:|tel:|javascript:|#|data:)/i.test(href)) continue;
    try {
      const u = new URL(href, base);
      if (!['http:', 'https:'].includes(u.protocol)) continue;
      u.hash = '';
      out.push({ url: u.href, text: htmlToText(m[3]).replace(/\n/g, ' ').slice(0, 120) });
    } catch { /* not a usable address */ }
  }
  return out;
}

/** Same website (www. or not)? */
export function sameSite(a, b) {
  const host = (u) => new URL(u).hostname.replace(/^www\./i, '').toLowerCase();
  try { return host(a) === host(b); } catch { return false; }
}

/**
 * Fetch one page: GET (or HEAD), following redirects, with a time limit and a size cap.
 * Resolves { ok, status, url (after redirects), ms, html, type, error } and never throws.
 */
export async function fetchPage(url, { fetchImpl = globalThis.fetch, method = 'GET', timeoutMs = PAGE_TIMEOUT_MS, maxBytes = MAX_PAGE_BYTES, now = () => Date.now() } = {}) {
  const started = now();
  try {
    const res = await fetchImpl(url, {
      method, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
    });
    const type = String(res.headers?.get?.('content-type') || '');
    let html = '';
    if (method === 'GET' && /html|text\/plain/i.test(type) && res.body) {
      const reader = res.body.getReader();
      const chunks = []; let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) { await reader.cancel().catch(() => {}); break; }
        chunks.push(value);
      }
      html = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
    } else {
      await res.body?.cancel?.().catch(() => {});
    }
    return { ok: res.ok, status: res.status, url: res.url || url, ms: now() - started, html, type };
  } catch (err) {
    const kind = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout'
      : /certificate|SSL|TLS|CERT_/i.test(`${err?.cause?.code || ''} ${err?.cause?.message || err?.message || ''}`) ? 'certificate'
        : /ENOTFOUND|EAI_AGAIN/i.test(String(err?.cause?.code || err?.message)) ? 'not-found' : 'unreachable';
    return { ok: false, status: 0, url, ms: now() - started, html: '', type: '', error: kind };
  }
}

// ---------------------------------------------------------------- sites built with JavaScript
// Many small-business sites (Wix, Squarespace, Lovable, Framer...) send an almost empty page and
// build the words in the browser. When a plain read finds almost no words, Jarvis reads the page
// again with Chrome running invisibly: a fresh, empty profile each time (never the owner's own
// logins or cookies), only opening the page like any visitor, then closed and the profile deleted.

export const THIN_TEXT = 400;          // fewer words than this: probably built with JavaScript
export const RENDER_TIMEOUT_MS = 30_000;
export const MAX_RENDERED_PAGES = 4;

const CHROME_PLACES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];
/** Where Chrome is on this computer, or '' if it isn't installed in a usual place. */
export function findChrome(places = CHROME_PLACES) {
  return places.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || '';
}

/** True when a page has so few words that it was probably built in the browser. */
export const isThin = (html) => htmlToText(html).length < THIN_TEXT;

/**
 * The page as Chrome shows it after its JavaScript has run. Resolves the HTML, or '' if Chrome
 * isn't there or doesn't finish in time. Never throws.
 */
export function renderWithChrome(url, { chromePath = findChrome(), run = execFile, timeoutMs = RENDER_TIMEOUT_MS } = {}) {
  if (!chromePath || !/^https?:\/\//i.test(url)) return Promise.resolve('');
  let profile = '';
  try { profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-site-read-')); } catch { return Promise.resolve(''); }
  const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-sync', '--mute-audio', `--user-data-dir=${profile}`, `--user-agent=${USER_AGENT}`,
    '--virtual-time-budget=8000', '--dump-dom', url];
  return new Promise((resolve) => {
    run(chromePath, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout = '') => {
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* the system cleans temp files */ }
      resolve(err ? '' : String(stdout).slice(0, MAX_PAGE_BYTES * 2));
    });
  });
}

/** The page's HTML with its words: the plain read, or Chrome's if that has clearly more words. */
async function fullHtml(url, html, render) {
  if (!render || !isThin(html)) return { html, rendered: false };
  const shown = await render(url);
  return shown && htmlToText(shown).length > htmlToText(html).length + 50 ? { html: shown, rendered: true } : { html, rendered: false };
}
export { fullHtml };

// Pages most likely to hold what the About page needs, best first.
const USEFUL = /about|service|price|pricing|rates|fees|cost|menu|treatment|package|contact|team|staff|people|hours|opening|faq|book|work|what-we-do/i;

/**
 * Read the home page and up to `maxPages - 1` of the site's own pages that look most useful.
 * Resolves { pages: [{url, title, text}], problems: [plain words] }.
 */
export async function readWebsite(site, { fetchImpl = globalThis.fetch, maxPages = 8, maxChars = 60_000, render = null } = {}) {
  const start = normaliseSite(site);
  if (!start) return { pages: [], problems: ['That doesn’t look like a website address. Type it like this: yourbusiness.com'] };
  const home = await fetchPage(start, { fetchImpl });
  if (!home.ok || !home.html) {
    return { pages: [], problems: [home.error === 'not-found' ? 'I couldn’t find that website. Check the address is typed correctly.' : 'I couldn’t open your website just now. Check the address, or try again in a few minutes.'] };
  }
  // Built with JavaScript? Then read what a visitor sees, through Chrome.
  const homeFull = await fullHtml(home.url, home.html, render);
  let rendered = homeFull.rendered ? 1 : 0;
  const pages = [{ url: home.url, title: pageTitle(homeFull.html), text: htmlToText(homeFull.html) }];
  const seen = new Set([home.url, start, home.url.replace(/\/$/, ''), start.replace(/\/$/, '')]);
  const candidates = [];
  for (const l of pageLinks(homeFull.html, home.url)) {
    if (!sameSite(l.url, home.url) || seen.has(l.url) || /\.(pdf|jpe?g|png|gif|webp|zip|docx?|xlsx?|mp4|mp3)$/i.test(new URL(l.url).pathname)) continue;
    seen.add(l.url);
    candidates.push({ ...l, score: (USEFUL.test(l.url) ? 2 : 0) + (USEFUL.test(l.text) ? 1 : 0) });
  }
  candidates.sort((a, b) => b.score - a.score);
  const problems = [];
  for (const c of candidates.slice(0, Math.max(0, maxPages - 1))) {
    const p = await fetchPage(c.url, { fetchImpl });
    if (!p.ok || !p.html) continue;
    const full = rendered < MAX_RENDERED_PAGES ? await fullHtml(p.url, p.html, render) : { html: p.html, rendered: false };
    if (full.rendered) rendered++;
    pages.push({ url: p.url, title: pageTitle(full.html), text: htmlToText(full.html) });
  }
  if (pages.reduce((n, p) => n + p.text.length, 0) < THIN_TEXT) {
    problems.push(findChrome() || !render
      ? `Your website only shows a few words to ${assistantName()}, so this draft is thin. Add a document with your services and prices, or type them in below.`
      : `Your website only shows its words after it opens in a browser, and Chrome isn’t installed here, so ${assistantName()} could read very little. Add a document with your services and prices, or type them in below.`);
  }
  // Keep the total within what Claude is sent.
  let total = 0;
  for (const p of pages) {
    const room = Math.max(0, maxChars - total);
    if (p.text.length > room) p.text = p.text.slice(0, room);
    total += p.text.length;
  }
  return { pages: pages.filter((p) => p.text), problems };
}
