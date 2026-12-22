import { markEmail } from './google.js';

// Business Edition tools (read only, no approval): customer enquiries from the lead spotter, and
// (Feature 6) the website check. Not strict: they take no settings, and Claude allows only 20
// strict tools (personal Jarvis uses 19).

export const enquiriesTool = {
  definition: {
    name: 'enquiries',
    description: 'The customer enquiries the app found in the owner\'s inbox in the last two weeks (website contact-form emails included), '
      + 'for "any new enquiries?", "any leads?" or "who do I need to get back to?". Shows which are waiting over a day. Draft replies are on '
      + 'the Business page, Leads tab: to reply, point them there (sending always goes through an approval card).',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  needsApproval: false,
  lookup: 'email',
  async run(_input, ctx) {
    if (!ctx.business?.leads) return { result: 'The lead spotter isn\'t available here. Tell the owner you can\'t check enquiries right now.', needsReply: true, isError: true };
    const out = await ctx.business.leads.refresh();
    if (!out.ok) {
      const why = String(out.kind || '').startsWith('google') ? 'their Google sign-in needs attention (the Business page, Setup tab, shows how)' : 'something went wrong while checking';
      return { result: `Couldn't check enquiries just now: ${why}. Tell the owner in one sentence.`, needsReply: true, isError: true };
    }
    const open = out.items.filter((l) => !l.answered);
    if (!open.length) return { result: 'No customer enquiries are waiting for a reply. Tell the owner in one short sentence.', needsReply: true };
    const lines = open.slice(0, 10).map((l) => `- ${l.name || 'Someone'}: ${l.what || l.subject}${l.urgent ? ' (says it is urgent)' : ''}${l.waiting ? ' (waiting over a day)' : ' (new)'}`);
    return {
      result: `Enquiries waiting for a reply:\n${markEmail(lines.join('\n'))}\nSay how many, who is waiting longest and anything urgent, in two or three spoken sentences. `
        + 'Then offer: their draft replies are on the Business page, Leads tab.',
      needsReply: true,
    };
  },
};

export const websiteCheckTool = {
  definition: {
    name: 'website_check',
    description: 'Check the business\'s own website now: up or down, security certificate, domain renewal date, contact page, broken links and '
      + 'main page speed. For "check my website", "is my website OK?". It only looks; it never changes the website or fills in its forms. '
      + 'The full report with suggested fixes is on the Business page, Website tab.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  needsApproval: false,
  async run(_input, ctx) {
    if (!ctx.business?.website) return { result: 'The website check isn\'t available here.', needsReply: true, isError: true };
    const out = await ctx.business.website.check();
    if (!out.ok) {
      return { result: out.kind === 'no-site' ? 'No website address is saved yet. Tell the owner to type it on the Business page, Website tab (or About your business).' : 'The website check failed just now. Tell the owner in one sentence and suggest trying again later.', needsReply: true, isError: true };
    }
    const lines = out.rows.map((r) => `- ${r.title}: ${r.status === 'ok' ? 'fine' : r.status === 'unknown' ? 'couldn\'t check' : 'PROBLEM'}. ${r.says}${r.fix ? ` Suggested fix: ${r.fix}` : ''}`);
    return {
      result: `Website check of ${out.site}. ${out.summary}\n${lines.join('\n')}\nSay the summary and the problems with their fixes in a few spoken sentences (skip the fine ones unless all are fine). The full report is on the Business page, Website tab.`,
      needsReply: true,
    };
  },
};

export const BUSINESS_TOOLS = [enquiriesTool, websiteCheckTool];
