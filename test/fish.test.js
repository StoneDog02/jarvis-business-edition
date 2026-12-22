// The Fish Audio voice and the choice of voice. A stand-in plays Fish: nothing leaves this
// computer and the keys are made up.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startJarvis, tempDir } from './helpers.js';
import { createFish } from '../server/voice-fish.js';

const KEY = 'fish-dummy-key-0123456789abcdef';
const ELEVEN = 'eleven-dummy-key-0123456789abcdef';
const VOICE = '933563129e564b19a115bedd57b7406a';

/** A stand-in for api.fish.audio that records what it was asked. */
function fishService({ status = 200, message = '', voiceStatus = 200, keyStatus = 200, throws = null, body = 'mp3-bytes' } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, ...init });
    if (throws) throw new Error(throws);
    if (url.endsWith('/apikey/self')) return new Response('{}', { status: keyStatus });
    if (url.includes('/model/')) return new Response(JSON.stringify({ title: 'Calm Voice' }), { status: voiceStatus });
    if (status !== 200) return new Response(JSON.stringify({ status, message }), { status });
    return new Response(typeof body === 'function' ? body() : body);
  };
  return { calls, fetchImpl, tts: () => calls.filter((c) => c.url.endsWith('/v1/tts')) };
}

const fishWith = (service, prefs = {}) => createFish({ fishKey: KEY }, () => ({ voiceId: VOICE, model: 's3-pro', ...prefs }), service.fetchImpl);

/** A server with made-up keys, a stand-in Fish and a stand-in ElevenLabs that records use. */
async function start(t, { service = fishService(), env = `FISH_API_KEY=${KEY}\n`, dir = tempDir(t) } = {}) {
  fs.writeFileSync(path.join(dir, 'test-settings.env'), env);
  const eleven = [];
  const j = await startJarvis(t, {
    dir,
    makeFish: (cfg, prefs) => createFish(cfg, prefs, service.fetchImpl),
    makeVoice: (cfg) => ({ enabled: !!cfg.elevenKey, checkKey: async () => 'ok', speak: async (text) => { eleven.push(text); return { ok: true, body: new Response('eleven').body }; } }),
  });
  return { j, dir, eleven, service };
}
/** Put in the voice, test it and select Fish, as the Settings page does. */
async function selectFish(j) {
  await j.post('/api/voice/fish', { voiceId: VOICE, model: 's3-pro-free' });
  assert.equal((await j.post('/api/voice/test', {})).status, 200);
  await new Promise((r) => setTimeout(r, 20));
  return j.post('/api/voice/select', { provider: 'fish' });
}

test('the request is in Fish’s documented shape', async () => {
  const service = fishService();
  const out = await fishWith(service, { model: 's3-pro-free' }).speak('Hello there.');
  assert.equal(out.ok, true);
  const [call] = service.tts();
  assert.equal(call.url, 'https://api.fish.audio/v1/tts');
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(call.headers.model, 's3-pro-free');
  assert.deepEqual(JSON.parse(call.body), { text: 'Hello there.', reference_id: VOICE, format: 'mp3', sample_rate: 44100, mp3_bitrate: 128, latency: 'low' });
});

test('an unknown model name is never sent (Fish would bill it as s3-pro)', async () => {
  const service = fishService();
  await fishWith(service, { model: 's3-pro-fre' }).speak('Hi.');
  assert.equal(service.tts()[0].headers.model, 's3-pro');
});

test('no key or no voice ID: nothing is sent', async () => {
  const service = fishService();
  assert.equal((await createFish({ fishKey: '' }, () => ({ voiceId: VOICE }), service.fetchImpl).speak('Hi')).kind, 'key');
  assert.equal((await fishWith(service, { voiceId: '' }).speak('Hi')).kind, 'bad-voice');
  assert.equal(service.calls.length, 0);
});

test('each failure is named', async () => {
  const cases = [
    [{ status: 401, message: 'Invalid Token' }, 'key'],
    [{ status: 402 }, 'allowance'],
    [{ status: 400, message: 'Reference not found' }, 'bad-voice'],
    [{ status: 429 }, 'busy'],
    [{ status: 503 }, 'service'],
    [{ throws: 'fetch failed' }, 'offline'],
  ];
  for (const [how, kind] of cases) assert.equal((await fishWith(fishService(how)).speak('Hi')).kind, kind, JSON.stringify(how));
});

test('the free checks tell a bad key from a bad voice', async () => {
  assert.deepEqual(await fishWith(fishService()).check(), { status: 'ok', title: 'Calm Voice' });
  assert.equal((await fishWith(fishService({ keyStatus: 401 })).check()).status, 'invalid');
  assert.equal((await fishWith(fishService({ voiceStatus: 404 })).check()).status, 'bad-voice');
});

test('cancelling stops the request', async () => {
  let seen;
  const fish = createFish({ fishKey: KEY }, () => ({ voiceId: VOICE }), (url, { signal }) => new Promise((resolve, reject) => {
    seen = signal;
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const abort = new AbortController();
  const pending = fish.speak('Hi', abort.signal);
  abort.abort();
  assert.equal((await pending).kind, 'aborted');
  assert.equal(seen.aborted, true);
});

test('the page stopping cancels the Fish request part way through the audio', async (t) => {
  let cancelled = false;
  const body = () => new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('first')); } });
  const service = fishService({ body });
  const inner = service.fetchImpl;
  service.fetchImpl = async (url, init) => {
    if (url.endsWith('/v1/tts')) init.signal.addEventListener('abort', () => { cancelled = true; });
    return inner(url, init);
  };
  const { j } = await start(t, { service });
  await j.post('/api/voice/fish', { voiceId: VOICE });
  const abort = new AbortController();
  const res = await fetch(`${j.origin}/api/voice/test`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: j.origin }, body: '{}', signal: abort.signal });
  await res.body.getReader().read();
  abort.abort();
  for (let i = 0; i < 50 && !cancelled; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(cancelled, true);
});

test('Fish can only be chosen after its test has played, and the choice survives a restart', async (t) => {
  const { j, dir } = await start(t, { env: `FISH_API_KEY=${KEY}\nELEVENLABS_API_KEY=${ELEVEN}\n` });
  assert.equal((await j.get('/api/status')).body.voice.selected, 'elevenlabs');   // what it was using
  await j.post('/api/voice/fish', { voiceId: VOICE });
  const early = await j.post('/api/voice/select', { provider: 'fish' });
  assert.equal(early.status, 409);
  assert.equal(early.body.kind, 'untested');
  assert.equal((await selectFish(j)).status, 200);

  const again = await start(t, { dir, env: `FISH_API_KEY=${KEY}\nELEVENLABS_API_KEY=${ELEVEN}\n` });
  const { voice } = (await again.j.get('/api/status')).body;
  assert.equal(voice.selected, 'fish');
  assert.equal(voice.provider, 'fish');
});

test('the saved choice counts, not which keys exist', async (t) => {
  const dir = tempDir(t);
  const env = `FISH_API_KEY=${KEY}\nELEVENLABS_API_KEY=${ELEVEN}\n`;
  const first = await start(t, { dir, env });
  await first.j.post('/api/voice/select', { provider: 'mac' });
  const again = await start(t, { dir, env });
  assert.equal((await again.j.get('/api/status')).body.voice.provider, 'browser');
  assert.equal((await again.j.post('/api/tts', { text: 'hello' })).status, 409);
  assert.equal(again.eleven.length, 0);
  assert.equal(again.service.tts().length, 0);
});

test('with Fish chosen but its key gone, it stays Fish and no other voice is used', async (t) => {
  const { j, dir } = await start(t, { env: `FISH_API_KEY=${KEY}\nELEVENLABS_API_KEY=${ELEVEN}\n` });
  await selectFish(j);
  const again = await start(t, { dir, env: `ELEVENLABS_API_KEY=${ELEVEN}\n` });
  const { voice } = (await again.j.get('/api/status')).body;
  assert.equal(voice.provider, 'fish');
  assert.equal(voice.status, 'missing');
  const res = await again.j.post('/api/tts', { text: 'hello' });
  assert.equal(res.status, 502);
  assert.equal(res.body.kind, 'key');
  assert.equal(again.eleven.length, 0);
});

test('a Fish failure never reaches ElevenLabs, and no key is logged or returned', async (t) => {
  let fail = false;
  const good = fishService();
  const service = { ...good, fetchImpl: async (url, init) => (fail && url.endsWith('/v1/tts')
    ? new Response(`bad token ${KEY}`, { status: 401 }) : good.fetchImpl(url, init)) };
  const { j, dir, eleven } = await start(t, { service, env: `FISH_API_KEY=${KEY}\nELEVENLABS_API_KEY=${ELEVEN}\n` });
  await selectFish(j);
  fail = true;
  const res = await j.post('/api/tts', { text: 'hello' });
  assert.equal(res.status, 502);
  assert.equal(res.body.kind, 'key');
  assert.equal(eleven.length, 0);
  const log = fs.readFileSync(path.join(dir, 'logs', 'errors.log'), 'utf8');
  assert.match(log, /Fish Audio 401 key/);
  assert.ok(!log.includes(KEY));
  const seen = [res.text, (await j.post('/api/voice/get', {})).text, (await j.post('/api/settings/get', {})).text, JSON.stringify((await j.get('/api/status')).body)];
  for (const text of seen) assert.ok(!text.includes(KEY) && !text.includes(ELEVEN));
});

test('the general settings endpoint can’t change the voice', async (t) => {
  const { j } = await start(t);
  await j.post('/api/settings/set', { changes: { voiceProvider: 'fish', fishTested: 'x', fishModel: 's3-pro-free' } });
  const view = (await j.post('/api/voice/get', {})).body;
  assert.equal(view.provider, 'mac');
  assert.equal(view.fish.model, 's3-pro');
});

test('the Fish key is saved without being sent back', async (t) => {
  const { j, dir } = await start(t, { env: '' });
  const res = await j.post('/api/business/keys/save', { keys: { FISH_API_KEY: KEY } });
  assert.equal(res.status, 200);
  assert.ok(!res.text.includes(KEY));
  assert.match(fs.readFileSync(path.join(dir, 'test-settings.env'), 'utf8'), new RegExp(`FISH_API_KEY=${KEY}`));
  assert.equal((await j.post('/api/voice/get', {})).body.fish.hasKey, true);
});

test('spending counts the paid model only', async (t) => {
  const { j } = await start(t);
  await selectFish(j);                       // on s3-pro-free
  await j.post('/api/tts', { text: 'x'.repeat(2000) });
  assert.equal((await j.post('/api/spend/get', {})).body.spend.voice, 0);
  await j.post('/api/voice/fish', { model: 's3-pro' });
  await j.post('/api/tts', { text: 'x'.repeat(2000) });
  assert.equal((await j.post('/api/spend/get', {})).body.spend.voice, 0.03);
});
