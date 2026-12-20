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
  const handlers = {
    'owner/get': async () => [200, { owner: ctx.business.owner(), helpUrl: ctx.helpUrl?.() || '' }],
    'owner/set': async (body) => {
      const out = ctx.business.setOwner({ name: body.name, business: body.business });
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
      return [200, { ok: true, saved: out.saved }];
    },
    'setup/check': async () => [200, await checkSetup(ctx.config(), ctx.checks())],
    // ---- Feature 3: the About your business page
    'about/get': async () => [200, { about: ctx.business.about(), sections: ABOUT_SECTIONS, site: ctx.business.site?.() || '' }],
    'about/save': async (body) => {
      const out = ctx.business.setAbout(body.sections && typeof body.sections === 'object' ? body.sections : {}, { by: 'owner', sources: Array.isArray(body.sources) ? body.sources : null });
      if (typeof body.site === 'string') ctx.business.setSite?.(body.site);
      return [out.ok ? 200 : 500, out];
    },
    'about/draft': async (body) => {
      // A draft only: nothing is used in answers until the owner checks it and clicks Save.
      if (!ctx.brain().ready) return [409, { ok: false, kind: 'key' }];
      const out = await draftAbout({ site: body.site, docs: body.docs, brain: ctx.brain(), fetchImpl: ctx.webFetch, render: ctx.webRender, owner: ctx.business.owner() });
      if (!out.ok && out.kind !== 'nothing') ctx.logs?.error('about', `draft failed (${out.kind})`);
      return [out.ok ? 200 : out.kind === 'nothing' ? 400 : 502, out];
    },
  };
  return async function handle(name, body) {
    const fn = handlers[name] || ctx.features?.[name];
    if (!fn) return [404, { error: 'not found' }];
    return fn(body || {});
  };
}
