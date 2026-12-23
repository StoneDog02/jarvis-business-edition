// The Linear source adapter (server/sources/index.js): offered in BODYiQ only, read only for now.

import { createLinearClient } from './client.js';
import { VIEWER_QUERY } from './reads.js';
import { LINEAR_TOOLS } from './tools.js';

/** Personal keys have no spaces; the prefix isn't required, in case Linear changes it. */
export function checkKey(pasted) {
  const key = String(pasted ?? '').trim();
  return /^[A-Za-z0-9_-]{20,200}$/.test(key) ? { ok: true, key } : { ok: false };
}

export function createLinearAdapter({ fetchImpl = null, timeoutMs } = {}) {
  const client = createLinearClient({ fetchImpl, ...(timeoutMs ? { timeoutMs } : {}) });
  return {
    type: 'linear',
    name: 'Linear',
    scopes: ['bodyiq'],
    capabilities: { read: true, search: true, write: false },
    sourceOfTruth: 'Ticket status, assignment, priority, explicit relations and ticket content.',
    client,
    checkKey,
    async identify(key) {
      const { viewer } = await client.query(key, VIEWER_QUERY);
      return {
        account: { id: viewer.id, name: viewer.displayName || viewer.name, email: viewer.email },
        organization: { name: viewer.organization?.name || '' },
      };
    },
    tools: LINEAR_TOOLS,
    prompt: (record) => `Linear (BODYiQ's development tickets) is connected for ${record.account?.name}. You can read it with linear_my_issues, linear_search and linear_get_issue; you cannot change anything in Linear yet, so if asked to, say that comes later. linear_set_order and linear_workstream change only ATLAS's own pins and launch links, and only when the owner asks. ATLAS checks Linear by itself at 9 AM and 4 PM Denver time while it is running, and lists meaningful changes in Attention.
- Linear is the record of ticket status, assignment, priority, links and content. Read it afresh for every question about tickets; never answer from an earlier reply, past conversations or saved memory, and never save any of it with remember or update_memory.
- A ticket is blocked only when the tool lists it under BLOCKED. If a ticket's words suggest something else is holding it up, you may say so, but as your own reading ("I think this may be blocked because…"), separate from the recorded ones.
- Keep three things apart. "Related in Linear" or "blocked in Linear": only when the tool shows it. "You linked it to…": only a confirmed ATLAS link. Anything else is your own reading: "I think these are related because…".
- Say ticket identifiers like "BIQ 123". Never read out links or descriptions word for word unless asked.`,
  };
}
