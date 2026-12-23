// What ATLAS reads from Linear, and how it is put in order. Nothing here is saved: every
// question is answered from Linear as it is now.
//
// Blocked means recorded, never guessed: an unfinished ticket "blocks" this one in Linear, or
// its status or a label is named "Blocked". A finished, cancelled or duplicate blocker no longer
// blocks. Anything Claude infers from a ticket's words is its own opinion, said as such.

export const PAGE_SIZE = 25;            // keeps one query well under Linear's 10,000-point limit
export const MAX_PAGES = 40;           // 1,000 tickets; past that a check counts as partial
export const LINK_PAGE = 100;
const LINK_PAGES = 5;
const FINISHED = ['completed', 'canceled', 'duplicate'];

const REF = 'identifier title completedAt state { name type }';
const BRIEF = `
  id identifier title priority priorityLabel dueDate createdAt updatedAt url
  state { name type }
  assignee { id name }
  team { key name }
  project { id name targetDate }
  projectMilestone { name targetDate }
  labels(first: 10) { nodes { name } }
  parent { ${REF} }
  children(first: 10) { nodes { ${REF} } pageInfo { hasNextPage } }
  relations(first: 15) { nodes { type relatedIssue { ${REF} } } pageInfo { hasNextPage } }
  inverseRelations(first: 15) { nodes { type issue { ${REF} } } pageInfo { hasNextPage } }`;

export const VIEWER_QUERY = `query Viewer {
  viewer { id name displayName email organization { name urlKey } }
}`;

export const ASSIGNED_QUERY = `query AssignedIssues($first: Int!, $after: String) {
  viewer {
    assignedIssues(first: $first, after: $after, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }) {
      nodes { ${BRIEF} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export const ISSUE_QUERY = `query Issue($id: String!, $withComments: Boolean!) {
  issue(id: $id) {
    ${BRIEF}
    description
    creator { name }
    comments(first: 50) @include(if: $withComments) {
      nodes { body createdAt user { name } }
      pageInfo { hasNextPage }
    }
  }
}`;

export const SEARCH_MAX = 25;

export const SEARCH_QUERY = `query SearchIssues($filter: IssueFilter!, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes { ${BRIEF} }
    pageInfo { hasNextPage }
  }
}`;

export const LINKS_QUERY = `query IssueLinks($id: String!, $first: Int!, $after: String, $afterInverse: String) {
  issue(id: $id) {
    relations(first: $first, after: $after) { nodes { type relatedIssue { ${REF} } } pageInfo { hasNextPage endCursor } }
    inverseRelations(first: $first, after: $afterInverse) { nodes { type issue { ${REF} } } pageInfo { hasNextPage endCursor } }
  }
}`;

/** A ticket with more links than the list query carries: read them all, so no blocker is missed. */
async function allLinks(client, key, raw) {
  if (!raw.relations?.pageInfo?.hasNextPage && !raw.inverseRelations?.pageInfo?.hasNextPage) return raw;
  const relations = []; const inverse = [];
  let after = null; let afterInverse = null; let more = true;
  for (let page = 0; page < LINK_PAGES && more; page++) {
    const { issue } = await client.query(key, LINKS_QUERY, { id: raw.identifier, first: LINK_PAGE, after, afterInverse });
    // A list that has ended gives nothing more after its last cursor.
    relations.push(...issue.relations.nodes); inverse.push(...issue.inverseRelations.nodes);
    after = issue.relations.pageInfo.endCursor ?? after;
    afterInverse = issue.inverseRelations.pageInfo.endCursor ?? afterInverse;
    more = issue.relations.pageInfo.hasNextPage || issue.inverseRelations.pageInfo.hasNextPage;
  }
  return { ...raw, relations: { nodes: relations, pageInfo: { hasNextPage: more } }, inverseRelations: { nodes: inverse, pageInfo: { hasNextPage: more } } };
}

/** Any of the terms in a title, description, project name or label. */
export function searchFilter(terms, { includeFinished = false } = {}) {
  const or = terms.flatMap((t) => [
    { title: { containsIgnoreCase: t } }, { description: { containsIgnoreCase: t } },
    { project: { name: { containsIgnoreCase: t } } }, { labels: { name: { containsIgnoreCase: t } } },
  ]);
  return { or, ...(includeFinished ? {} : { state: { type: { nin: ['completed', 'canceled', 'duplicate'] } } }) };
}

/** Tickets the key can see that match, whoever they're assigned to. `more`: not all were read. */
export async function searchIssues(client, key, terms, options) {
  const data = await client.query(key, SEARCH_QUERY, { filter: searchFilter(terms, options), first: SEARCH_MAX });
  return { issues: data.issues.nodes.map(shape), more: !!data.issues.pageInfo.hasNextPage };
}

const list = (c) => (Array.isArray(c?.nodes) ? c.nodes : []);
const open = (issue) => !FINISHED.includes(issue?.state?.type);
const isBlockedName = (name) => /^\s*blocked\s*$/i.test(String(name || ''));

/** A ticket as Linear sends it, with its recorded links and why (if at all) it is blocked. */
export function shape(raw) {
  const relations = list(raw.relations);          // this ticket -> another
  const inverse = list(raw.inverseRelations);     // another ticket -> this one
  const blockedBy = inverse.filter((r) => r.type === 'blocks').map((r) => r.issue);
  const links = {
    blockedBy,
    blocks: relations.filter((r) => r.type === 'blocks').map((r) => r.relatedIssue),
    related: [...relations.filter((r) => r.type === 'related').map((r) => r.relatedIssue), ...inverse.filter((r) => r.type === 'related').map((r) => r.issue)],
    duplicateOf: relations.filter((r) => r.type === 'duplicate').map((r) => r.relatedIssue),
    duplicatedBy: inverse.filter((r) => r.type === 'duplicate').map((r) => r.issue),
  };
  const labels = list(raw.labels).map((l) => l.name);
  const why = blockedBy.filter(open).map((b) => `blocked by ${b.identifier} (${b.state?.name || 'open'}) in Linear`);
  if (isBlockedName(raw.state?.name)) why.push('its status is Blocked');
  if (labels.some(isBlockedName)) why.push('it has the Blocked label');
  return {
    ...raw, labels, links, children: list(raw.children),
    blockedBecause: why,
    moreLinks: !!(raw.relations?.pageInfo?.hasNextPage || raw.inverseRelations?.pageInfo?.hasNextPage),
  };
}

/** Every unfinished ticket assigned to the key's owner. `truncated`: there were more than we read. */
export async function assignedIssues(client, key) {
  const issues = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await client.query(key, ASSIGNED_QUERY, { first: PAGE_SIZE, after });
    const found = data.viewer.assignedIssues;
    for (const raw of found.nodes) issues.push(shape(await allLinks(client, key, raw)));
    if (!found.pageInfo.hasNextPage) return { issues, truncated: false };
    after = found.pageInfo.endCursor;
  }
  return { issues, truncated: true };
}

/** One ticket by its identifier ("BIQ-123"), assigned to the owner or not. */
export async function issueDetail(client, key, identifier, { comments = false } = {}) {
  const data = await client.query(key, ISSUE_QUERY, { id: identifier, withComments: comments });
  const raw = await allLinks(client, key, data.issue);
  const all = list(raw.comments).slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return { ...shape(raw), comments: comments ? all : null, moreComments: !!raw.comments?.pageInfo?.hasNextPage };
}

/** Whole days from `today` to a YYYY-MM-DD date (negative: overdue). */
export function daysUntil(date, today) {
  if (!date) return null;
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}
