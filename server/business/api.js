// The Business Edition's endpoints: POST /api/business/<name>. Only Jarvis's own page can reach
// them (server/app.js checks the Origin and Host first). Each handler returns [status, body];
// bodies hold plain words and statuses only, never a key.

import { checkPasted, saveKeys } from './keys.js';
import { checkSetup } from './setup-check.js';
import { draftAbout } from './about.js';
import { ABOUT_SECTIONS } from './store.js';

/**
 * @param ctx { business, envPath, reload(), config(), checks, logs, features: {name: handler(body)} }
 *   `features` lets later features (about, leads, website, quotes, privacy) add their own handlers.
 */
export function createBusinessApi(ctx) {
  // `ws` is the workspace the request came from: { scope, business, ... } (server/app.js).
  const handlers = {
    'owner/get': async () => {
      const { name, business } = ctx.profile.get();
      return [200, { owner: { name, business }, helpUrl: ctx.helpUrl?.() || '' }];
    },
    'owner/set': async (body) => {
      const out = ctx.profile.setOwner({ name: body.name, business: body.business });
      return [out.ok ? 200 : 400, out];
    },
    'keys/save': async (body) => {
      if (!ctx.envPath) return [409, { ok: false, kind: 'unavailable' }];
      const { keys, problems } = checkPasted(body.keys && typeof body.keys === 'object' ? body.keys : {});
      if (problems.length) return [400, { ok: false, kind: 'shape', problems: problems.map(({ name, label }) => ({ name, label })) }];
      const out = saveKeys(ctx.envPath, keys);
      if (!out.ok) {
        ctx.logs?.error('setup', `could not save keys (${out.kind}${out.code ? ` ${out.code}` : ''})`);
        return [500, { ok: false, kind: 'save' }];
      }
      ctx.reload();      // new keys work straight away, no restart
      ctx.onKeysSaved?.(out.saved);
      return [200, { ok: true, saved: out.saved }];
    },
    'setup/check': async (_body, ws) => [200, await checkSetup(ctx.config(), ctx.checks(ws), { voice: ctx.voiceChoice?.() })],
    // ---- Feature 3: the About your business page
    'about/get': async (_body, ws) => [200, { about: ws.business.about(), sections: ABOUT_SECTIONS, site: ws.business.site(), business: ws.business.owner().business }],
    'about/save': async (body, ws) => {
      if (typeof body.business === 'string') ws.business.setBusinessName(body.business);
      const out = ws.business.setAbout(body.sections && typeof body.sections === 'object' ? body.sections : {}, { by: 'owner', sources: Array.isArray(body.sources) ? body.sources : null });
      if (typeof body.site === 'string') ws.business.setSite(body.site);
      return [out.ok ? 200 : 500, out];
    },
    'about/draft': async (body, ws) => {
      // A draft only: nothing is used in answers until the owner checks it and clicks Save.
      if (!ctx.brain().ready) return [409, { ok: false, kind: 'key' }];
      const out = await draftAbout({ site: body.site, docs: body.docs, brain: ctx.brain(), fetchImpl: ctx.webFetch, render: ctx.webRender, owner: ws.business.owner() });
      if (!out.ok && out.kind !== 'nothing') ctx.logs?.error('about', `draft failed (${out.kind})`);
      return [out.ok ? 200 : out.kind === 'nothing' ? 400 : 502, out];
    },
  };
  return async function handle(name, body, ws) {
    const fn = handlers[name] || ctx.features?.[name];
    if (!fn) return [404, { error: 'not found' }];
    // Personal has no business pages.
    if (ws.scope.kind === 'personal' && /^(about|website|quotes)\//.test(name)) return [409, { ok: false, kind: 'personal' }];
    return fn(body || {}, ws);
  };
}
