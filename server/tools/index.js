// Tool registry: where Jarvis's abilities plug in, one file per area.
//
//   memory.js    (Step 2)  remember, update, undo, forget, search past conversations   needsApproval: false
//   google.js    (Step 3a) read calendar events and free time; read and search email    needsApproval: false
//   actions.js   (Step 3b, 3c) propose adding, moving, removing an event, or an email    needsApproval: true
//                (they only put a card on screen; server/approvals.js runs it after the owner's yes),
//                and activity_today (reads Jarvis's own Activity record)                 needsApproval: false
//   reminders.js (Step 4a) set, list, change and cancel Jarvis's own local reminders  needsApproval: false
//                (after a change, `say` is Jarvis's own words for the time and text; the brain speaks them)
//
// Each tool looks like:
//   { definition: { name, description, input_schema, strict: true },
//     needsApproval: boolean,         // true for anything outward-facing (AC-31)
//     lookup?: 'calendar' | 'email',  // a Google look-up: the window says "Checking your calendar"
//     run: (input, context) => { result, needsReply, events, say? } }   (may return a promise)
// The brain sends the definitions to Claude, in this fixed order (a changing list would undo
// the prompt cache). Anything with needsApproval returns an approval card to the browser
// instead of running, and only runs after the owner's yes (AC-32). Tools get the Google reader only:
// the writer exists only inside server/approvals.js (tested).

import { MEMORY_TOOLS } from './memory.js';
import { GOOGLE_TOOLS } from './google.js';
import { ACTION_TOOLS } from './actions.js';
import { REMINDER_TOOLS } from './reminders.js';
import { BUSINESS_TOOLS } from './business.js';

// Business Edition tools (read only) come last, so the cached start of the list is unchanged.
const TOOLS = [...MEMORY_TOOLS, ...GOOGLE_TOOLS, ...ACTION_TOOLS, ...REMINDER_TOOLS, ...BUSINESS_TOOLS];

export function toolDefinitions() {
  return TOOLS.map((t) => t.definition);
}

export function findTool(name) {
  return TOOLS.find((t) => t.definition.name === name) || null;
}
