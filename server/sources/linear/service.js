// The roadmap as a whole: the tickets (read from Linear, kept in memory for a minute), the
// owner's pins and links, and the changes they can make to those. Never calls Claude and never
// changes anything in Linear.

import { assignedIssues, issueDetail, searchIssues } from './reads.js';
import { createRoadmapData } from './local.js';
import { buildRoadmap, denverDay, livePins } from './roadmap.js';

export const SCOPE = 'bodyiq';
export const CACHE_MS = 60 * 1000;

const problem = (kind) => Object.assign(new Error(kind), { kind });
export const slug = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

export function createLinearRoadmap({ sources, client, root = null, logs = null, now = () => Date.now() }) {
  const data = createRoadmapData({ root, logs, scope: SCOPE, now });
  let cache = null;   // { revision, at, issues, truncated }: memory only

  const use = (work) => sources.use(SCOPE, 'linear', work);

  /** Every unfinished assigned ticket. `fresh` skips the one-minute cache. */
  async function tickets({ fresh = false } = {}) {
    const record = sources.record(SCOPE, 'linear');
    if (!record) { cache = null; throw problem('not-connected'); }
    if (!fresh && cache && cache.revision === record.revision && now() - cache.at < CACHE_MS) return cache;
    const out = await use((key) => assignedIssues(client, key));
    cache = { revision: record.revision, at: now(), ...out };
    return cache;
  }

  /** What was last read, however long ago, or null. For Attention, which never calls Linear. */
  const cached = () => (cache && cache.revision === sources.record(SCOPE, 'linear')?.revision ? cache : null);

  async function view(options) {
    const t = await tickets(options);
    return { ...buildRoadmap(t.issues, data.load(), now()), checkedAt: t.at, truncated: t.truncated, total: t.issues.length };
  }

  const one = (identifier, options) => use((key) => issueDetail(client, key, identifier, options));
  const search = (terms, options) => use((key) => searchIssues(client, key, terms, options));

  /** The ticket behind "BIQ-12": from what was just read, else from Linear. */
  async function find(identifier) {
    const t = await tickets();
    return t.issues.find((i) => i.identifier === identifier) || one(identifier);
  }

  // ---------------------------------------------------------------- pins

  /** `below`: the ticket to sit under, or null for the top. `today`: only until Denver's midnight. */
  async function pin(identifier, { below = null, today = false } = {}) {
    if (below === identifier) throw problem('same');
    const issue = await find(identifier);
    if (below) await find(below);
    const day = denverDay(now());
    data.change((d) => {
      // Expired pins go, as does this ticket's old one, and a rule that would now go in a circle.
      d.pins = livePins(d.pins, day).filter((p) => p.issueId !== issue.id && !(below && p.identifier === below && p.place !== 'top' && p.place.after === identifier));
      const entry = { issueId: issue.id, identifier, place: below ? { after: below } : 'top', until: today ? day : null };
      if (below) d.pins.push(entry); else d.pins.unshift(entry);
    });
  }

  /** One ticket's pin, or with no identifier every pin. Returns how many went. */
  function unpin(identifier = null) {
    return data.change((d) => {
      const before = d.pins.length;
      d.pins = identifier ? d.pins.filter((p) => p.identifier !== identifier) : [];
      return before - d.pins.length || false;
    }) || 0;
  }

  // ---------------------------------------------------------------- workstreams (ATLAS's own links)

  /** A workstream by id or name. */
  const workstream = (name) => data.load().workstreams.find((w) => w.id === slug(name) || w.name.toLowerCase() === String(name || '').trim().toLowerCase()) || null;

  function edit(id, work) {
    return data.change((d) => {
      const w = d.workstreams.find((x) => x.id === id);
      if (!w) throw problem('no-workstream');
      return work(w, d);
    });
  }

  async function link(id, identifier) {
    const issue = await find(identifier);
    edit(id, (w) => {
      w.excludedIssueIds = w.excludedIssueIds.filter((x) => x !== issue.id);
      if (!w.issues.some((x) => x.issueId === issue.id)) w.issues.push({ issueId: issue.id, identifier });
    });
  }

  /** Not part of it: its own link goes, and a linked project no longer brings it in. */
  async function unlink(id, identifier) {
    const issue = await find(identifier);
    edit(id, (w) => {
      w.issues = w.issues.filter((x) => x.issueId !== issue.id);
      if (!w.excludedIssueIds.includes(issue.id)) w.excludedIssueIds.push(issue.id);
    });
  }

  /** The project a ticket is in, or one named in full among the assigned tickets. */
  async function projectFrom(reference) {
    const want = String(reference || '').trim();
    if (/^[A-Z][A-Z0-9]{0,9}-\d+$/.test(want)) {
      const issue = await find(want);
      if (!issue.project) throw problem('no-project');
      return issue.project;
    }
    const t = await tickets();
    const found = t.issues.find((i) => i.project?.name.toLowerCase() === want.toLowerCase());
    if (!found) throw problem('no-project');
    return found.project;
  }

  async function linkProject(id, reference) {
    const project = await projectFrom(reference);
    edit(id, (w) => { if (!w.projectIds.includes(project.id)) w.projectIds.push(project.id); });
    return project;
  }

  function unlinkProject(id, projectId) {
    edit(id, (w) => { w.projectIds = w.projectIds.filter((x) => x !== projectId); });
  }

  function setTarget(id, date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw problem('date');
    edit(id, (w) => { w.targetDate = date; });
  }

  function addWorkstream(name, targetDate = null) {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const id = slug(clean);
    if (!id) throw problem('name');
    data.change((d) => {
      if (d.workstreams.some((w) => w.id === id)) return false;
      d.workstreams.push({ id, name: clean, targetDate: null, projectIds: [], issues: [], excludedIssueIds: [] });
      return true;
    });
    if (targetDate) setTarget(id, targetDate);
    return id;
  }

  return {
    tickets, cached, view, one, search, find, pin, unpin, workstream, link, unlink, projectFrom, linkProject, unlinkProject, setTarget, addWorkstream,
    data: () => data.load(), today: () => denverDay(now()), now,
  };
}
