// Test mode only (JARVIS_FAKE_BRAIN=1): a made-up small-business website, so "Read my website" and
// the Website check can be tried with nothing leaving this computer. Whatever address is typed,
// these pages answer. One link is broken and the domain renews soon, so the report has something to say.

const DAY = 24 * 60 * 60 * 1000;
const PAGES = {
  '/': `<html><head><title>Taylor Plumbing</title></head><body><h1>Taylor Plumbing</h1>
    <p>Friendly local plumbers. Boilers, bathrooms, leaks and emergencies.</p>
    <a href="/services">Services</a> <a href="/prices">Prices</a> <a href="/contact">Contact us</a> <a href="/old-offers">Winter offers</a></body></html>`,
  '/services': '<html><head><title>Services</title></head><body><h1>Services</h1><ul><li>Boiler servicing and repair</li><li>Bathroom fitting</li><li>Leaks and emergency call-outs</li></ul></body></html>',
  '/prices': '<html><head><title>Prices</title></head><body><h1>Prices</h1><p>Boiler service: £85</p><p>Call-out: £60 per hour</p><p>Open Monday to Friday, 8am to 6pm.</p></body></html>',
  '/contact': '<html><head><title>Contact</title></head><body><h1>Contact</h1><p>Call 0113 496 0000 or email hello@example.com</p></body></html>',
};

export async function fakeWebFetch(url, opts = {}) {
  if (String(opts.method || 'GET').toUpperCase() !== 'GET' && String(opts.method).toUpperCase() !== 'HEAD') throw new Error('The stand-in website only answers GET and HEAD.');
  const u = new URL(url);
  if (u.hostname === 'rdap.org') {
    return new Response(JSON.stringify({ events: [{ eventAction: 'expiration', eventDate: new Date(Date.now() + 21 * DAY).toISOString() }] }), { status: 200, headers: { 'content-type': 'application/rdap+json' } });
  }
  await new Promise((r) => setTimeout(r, 120));
  const page = PAGES[u.pathname.replace(/\/$/, '') || '/'];
  return page
    ? new Response(page, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    : new Response('<h1>Not found</h1>', { status: 404, headers: { 'content-type': 'text/html' } });
}

export async function fakeCertInfo() {
  return { ok: true, validTo: Date.now() + 70 * DAY, trusted: true };
}
