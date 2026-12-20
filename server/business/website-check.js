// Website check (Feature 6): is the business's website up, is its security certificate and domain
// renewal fine, are there broken links, does the contact page load, and how quick is the main page.
// A plain-English report with a suggested fix for each problem.
//
// It only ever LOOKS: GET and HEAD requests, a TLS handshake to read the certificate's dates, and a
// public domain-registry lookup (RDAP, free, no account) for the renewal date. It never changes the
// website, never logs in, and never submits its forms (no POST anywhere in this file; tested).

import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { writeJsonFile } from '../reminders.js';
import { normaliseSite, fetchPage, pageLinks, sameSite, fullHtml, htmlToText } from './web.js';

const DAY = 24 * 60 * 60 * 1000;
export const MAX_LINKS = 25;            // own-site links checked per run
export const AUTO_EVERY_MS = 20 * 60 * 60 * 1000;   // "when Jarvis opens": at most about once a day
export const RDAP_URL = (domain) => `https://rdap.org/domain/${encodeURIComponent(domain)}`;

// Second-level endings where the registered name is three labels (taylorplumbing.co.uk).
const TWO_PART = new Set(['co.uk', 'org.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'net.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au',
  'co.nz', 'org.nz', 'co.za', 'com.br', 'co.in', 'co.jp', 'com.sg', 'com.my', 'co.ie', 'com.mx', 'com.tr', 'com.pk', 'com.ng', 'co.ke']);
/** The name that is registered and renewed: www.shop.taylorplumbing.co.uk -> taylorplumbing.co.uk */
export function registeredDomain(host) {
  const parts = String(host || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length < 2 || parts.every((p) => /^\d+$/.test(p))) return '';
  const n = TWO_PART.has(parts.slice(-2).join('.')) ? 3 : 2;
  return parts.slice(-n).join('.');
}

/** The certificate's end date, read from a TLS handshake (no page is requested). */
export function readCertificate(host, { port = 443, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve) => {
    // rejectUnauthorized false: we want to READ a broken or expired certificate to report it.
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const cert = socket.getPeerCertificate();
      const valid = socket.authorized;
      const why = socket.authorizationError ? String(socket.authorizationError) : '';
      socket.end();
      resolve(cert?.valid_to ? { ok: true, validTo: Date.parse(cert.valid_to), trusted: valid, why } : { ok: false });
    });
    socket.on('timeout', () => { socket.destroy(); resolve({ ok: false }); });
    socket.on('error', () => resolve({ ok: false }));
  });
}

/** The domain's renewal date from the public registry (RDAP). Resolves a time, or null if unknown. */
export async function domainExpiry(domain, { fetchImpl = globalThis.fetch } = {}) {
  try {
    const res = await fetchImpl(RDAP_URL(domain), { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(10_000), headers: { Accept: 'application/rdap+json' } });
    if (!res.ok) return null;
    const data = await res.json();
    const ev = (data.events || []).find((e) => /expiration/i.test(e.eventAction || ''));
    const t = Date.parse(ev?.eventDate || '');
    return Number.isFinite(t) ? t : null;
  } catch { return null; }
}

const days = (ms) => Math.floor(ms / DAY);
const row = (id, title, status, says, fix = '') => ({ id, title, status, says, fix });

/** One full check. Each part is independent: one failing never stops the others. */
export async function checkWebsite(site, { fetchImpl = globalThis.fetch, certInfo = readCertificate, expiry = (d) => domainExpiry(d, { fetchImpl }), now = () => Date.now(), render = null } = {}) {
  const start = normaliseSite(site);
  if (!start) return { ok: false, kind: 'no-site' };
  const t = now();
  const rows = [];

  // 1. Up, and how quick (the main page).
  const home = await fetchPage(start, { fetchImpl });
  const host = (() => { try { return new URL(home.url || start).hostname; } catch { return ''; } })();
  if (!home.ok) {
    const says = home.error === 'not-found' ? 'Your website’s address doesn’t lead anywhere right now.'
      : home.error === 'timeout' ? 'Your website didn’t answer within 10 seconds.'
        : home.error === 'certificate' ? 'Browsers will warn visitors that your website isn’t safe: its security certificate has a problem.'
          : home.status ? `Your main page shows an error (code ${home.status}) instead of your website.` : 'Your website couldn’t be reached.';
    const fix = home.error === 'not-found' ? 'Check the domain is still paid for, then ask whoever hosts your website to check it’s switched on.'
      : home.error === 'certificate' ? 'Ask whoever hosts your website to renew or reinstall the security certificate (often free, called SSL or HTTPS).'
        : 'Try opening it yourself. If it’s down for you too, contact whoever hosts your website.';
    rows.push(row('up', 'Website is up', 'bad', says, fix));
  } else {
    rows.push(row('up', 'Website is up', 'ok', 'Your website is up and working.'));
    const s = (home.ms / 1000).toFixed(1);
    rows.push(home.ms <= 2000 ? row('speed', 'Main page speed', 'ok', `Your main page loaded in ${s} seconds. That’s quick.`)
      : home.ms <= 5000 ? row('speed', 'Main page speed', 'warn', `Your main page took ${s} seconds to load. Some visitors leave after 3.`, 'Make large photos smaller before uploading them, and ask whoever built the site about caching.')
        : row('speed', 'Main page speed', 'bad', `Your main page took ${s} seconds to load. Many visitors will give up before it appears.`, 'Ask whoever built the site to look at speed: usually large photos, too many plugins, or slow hosting.'));
    if (new URL(home.url || start).protocol === 'http:') rows.push(row('https', 'Secure address', 'warn', 'Your website opens without the padlock (http, not https). Browsers mark it “Not secure”.', 'Ask whoever hosts your website to turn on HTTPS. Most hosts do it for free.'));
  }

  // 2. Security certificate.
  if (host && new URL(home.url || start).protocol === 'https:') {
    const c = await certInfo(host);
    if (!c?.ok) rows.push(row('certificate', 'Security certificate', 'unknown', 'I couldn’t read your security certificate this time.'));
    else {
      const left = days(c.validTo - t);
      if (left < 0) rows.push(row('certificate', 'Security certificate', 'bad', 'Your security certificate has run out. Visitors see a warning instead of your website.', 'Ask whoever hosts your website to renew the certificate today.'));
      else if (c.trusted === false) rows.push(row('certificate', 'Security certificate', 'bad', 'Browsers don’t trust your security certificate, so visitors may see a warning.', 'Ask whoever hosts your website to reinstall the certificate.'));
      else if (left <= 14) rows.push(row('certificate', 'Security certificate', 'warn', `Your security certificate runs out in ${left} day${left === 1 ? '' : 's'}.`, 'Most renew by themselves. If it’s still close next week, ask whoever hosts your website.'));
      else rows.push(row('certificate', 'Security certificate', 'ok', `Your security certificate is fine for another ${left} days.`));
    }
  }

  // 3. Domain renewal.
  const domain = registeredDomain(host || (() => { try { return new URL(start).hostname; } catch { return ''; } })());
  if (domain) {
    const exp = await expiry(domain);
    if (!exp) rows.push(row('domain', 'Domain renewal', 'unknown', `I couldn’t find the renewal date for ${domain}. Some registries don’t share it.`, 'Check the renewal date in your domain account (where you bought the address), and turn on auto-renew.'));
    else {
      const left = days(exp - t);
      const when = new Date(exp).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
      rows.push(left < 0 ? row('domain', 'Domain renewal', 'bad', `Your domain ${domain} has run out (${when}).`, 'Renew it today in your domain account, before someone else can buy it.')
        : left <= 30 ? row('domain', 'Domain renewal', 'warn', `Your domain ${domain} needs renewing by ${when}: in ${left} day${left === 1 ? '' : 's'}.`, 'Renew it in your domain account, and turn on auto-renew so this never catches you out.')
          : row('domain', 'Domain renewal', 'ok', `Your domain ${domain} is paid up until ${when}.`));
    }
  }

  // 4. Broken links and the contact page (only if the main page loaded).
  if (home.ok && home.html) {
    const base = home.url || start;
    // A site built with JavaScript: its links and contact details only exist once a browser has run it.
    const shown = (await fullHtml(base, home.html, render)).html;
    const own = [...new Map(pageLinks(shown, base).filter((l) => sameSite(l.url, base)).map((l) => [l.url.replace(/\/$/, ''), l])).values()];
    const contact = own.find((l) => /contact|get-in-touch|enquir|book/i.test(`${l.url} ${l.text}`));
    // One-page sites: contact details or a contact section on the main page itself count.
    const onPage = /href\s*=\s*["'](mailto:|tel:|#contact)|\bid\s*=\s*["']contact/i.test(shown)
      || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(htmlToText(shown));
    if (!contact && onPage) rows.push(row('contact', 'Contact page', 'ok', 'Your contact details are on your main page.'));
    else if (!contact) rows.push(row('contact', 'Contact page', 'warn', 'I couldn’t find a contact page linked from your main page.', 'Add a clear “Contact” link at the top of your main page: it’s how enquiries find you.'));
    else {
      const p = await fetchPage(contact.url, { fetchImpl });
      rows.push(p.ok ? row('contact', 'Contact page', 'ok', 'Your contact page loads.')
        : row('contact', 'Contact page', 'bad', 'Your contact page doesn’t load. Customers trying to reach you will hit a dead end.', 'Ask whoever built the site to fix the Contact link. Until then, put your phone number and email on the main page.'));
    }
    const broken = [];
    for (const l of own.filter((x) => x !== contact).slice(0, MAX_LINKS)) {
      let p = await fetchPage(l.url, { fetchImpl, method: 'HEAD' });
      if (p.status === 405 || p.status === 403 || p.status === 501) p = await fetchPage(l.url, { fetchImpl });   // some sites refuse HEAD
      if (!p.ok) broken.push(l);
    }
    rows.push(broken.length
      ? row('links', 'Broken links', 'warn', `${broken.length} link${broken.length === 1 ? '' : 's'} on your main page lead${broken.length === 1 ? 's' : ''} nowhere: ${broken.slice(0, 3).map((b) => `“${b.text || new URL(b.url).pathname}”`).join(', ')}${broken.length > 3 ? ' and more' : ''}.`, 'Remove those links or point them at the right page. Whoever built the site can do it in a few minutes.', )
      : row('links', 'Broken links', 'ok', `No broken links on your main page (${Math.min(own.length, MAX_LINKS)} checked).`));
    if (broken.length) rows.at(-1).links = broken.slice(0, 10).map((b) => b.url);
  }

  const bad = rows.filter((r) => r.status === 'bad').length;
  const warn = rows.filter((r) => r.status === 'warn').length;
  const summary = bad ? `Your website has ${bad} problem${bad === 1 ? '' : 's'} to fix${warn ? `, and ${warn} thing${warn === 1 ? '' : 's'} to look at` : ''}.`
    : warn ? `Your website is working. ${warn} thing${warn === 1 ? '' : 's'} to look at.` : 'Your website looks healthy.';
  return { ok: true, site: start, checkedAt: t, rows, bad, warn, summary };
}

/** Keeps the last report on this computer, and runs the "when Jarvis opens" check at most about once a day. */
export function createWebsiteCheck({ root = null, business, fetchImpl, certInfo, expiry, render, now = () => Date.now(), logs = null } = {}) {
  const file = root ? path.join(root, 'business', 'website.json') : null;
  let last = null;
  try { if (file) last = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  let running = null;
  async function run() {
    const out = await checkWebsite(business.site(), { fetchImpl, certInfo, expiry, render, now });
    if (out.ok) { last = out; writeJsonFile(root, file, last, logs, 'website'); }
    return out;
  }
  return {
    last: () => last,
    /** auto: the on-open check, skipped if one ran in the last 20 hours or no website is saved. */
    async check({ auto = false } = {}) {
      if (!business.site()) return { ok: false, kind: 'no-site' };
      if (auto && last && last.site === normaliseSite(business.site()) && now() - last.checkedAt < AUTO_EVERY_MS) return { ...last, reused: true };
      running ||= run().catch((err) => { logs?.error('website', `check failed (${err?.name || 'error'})`); return { ok: false, kind: 'error' }; }).finally(() => { running = null; });
      return running;
    },
    reset() { last = null; },
  };
}
