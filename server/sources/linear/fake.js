// A made-up Linear for test mode and the tests: the same request and answer shapes, nothing
// leaves the computer. Any key is accepted except one containing "bad".

import { PAGE_SIZE } from './reads.js';

export const FAKE_VIEWER = { id: 'u-sam', name: 'Sam Example', displayName: 'sam', email: 'sam@example.com', organization: { name: 'Example Co', urlKey: 'example' } };

const state = (name, type) => ({ name, type });
export const DONE = state('Done', 'completed');
export const TODO = state('Todo', 'unstarted');
export const STARTED = state('In Progress', 'started');

export const fakeRef = (identifier, title, s = TODO) => ({ identifier, title, completedAt: s.type === 'completed' ? '2026-01-05T10:00:00.000Z' : null, state: s });

/** A ticket with every field the queries ask for. */
export function fakeIssue(identifier, extra = {}) {
  const { blockedBy = [], blocks = [], related = [], children = [], labels = [], comments = [], ...rest } = extra;
  const none = { hasNextPage: false };
  return {
    id: `id-${identifier}`, identifier, title: `Ticket ${identifier}`, priority: 3, priorityLabel: 'Medium', dueDate: null,
    createdAt: '2026-01-01T09:00:00.000Z', updatedAt: '2026-01-02T09:00:00.000Z', url: `https://linear.app/example/issue/${identifier}`,
    state: TODO, assignee: { id: FAKE_VIEWER.id, name: 'sam' }, team: { key: identifier.split('-')[0], name: 'Example team' },
    project: null, projectMilestone: null, parent: null, description: '', creator: { name: 'sam' },
    labels: { nodes: labels.map((name) => ({ name })) },
    children: { nodes: children, pageInfo: none },
    relations: { nodes: [...blocks.map((i) => ({ type: 'blocks', relatedIssue: i })), ...related.map((i) => ({ type: 'related', relatedIssue: i }))], pageInfo: none },
    inverseRelations: { nodes: blockedBy.map((i) => ({ type: 'blocks', issue: i })), pageInfo: none },
    comments: { nodes: comments, pageInfo: none },
    ...rest,
  };
}

const SAMPLE = () => [
  fakeIssue('BIQ-1', { title: 'Fix the partner application callback', priority: 1, priorityLabel: 'Urgent', state: STARTED, blocks: [fakeRef('BIQ-2', 'Launch the partner page')] }),
  fakeIssue('BIQ-2', { title: 'Launch the partner page', priority: 2, priorityLabel: 'High', blockedBy: [fakeRef('BIQ-1', 'Fix the partner application callback', STARTED)] }),
  fakeIssue('BIQ-3', { title: 'Tidy the footer links', priority: 4, priorityLabel: 'Low' }),
];

/**
 * @param issues   the tickets assigned to the viewer
 * @param others   tickets that exist but aren't assigned to them
 * @param respond  (request) => a Response to use instead, or nothing (errors, rate limits)
 */
export function fakeLinearFetch({ issues = SAMPLE(), others = [], respond = null } = {}) {
  const requests = [];
  const answer = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, init) => {
    const { query, variables } = JSON.parse(init.body);
    const request = { url: String(url), key: init.headers.Authorization, redirect: init.redirect, query, variables };
    requests.push(request);
    const instead = await respond?.(request);
    if (instead) return instead;
    if (request.key.includes('bad')) return answer({ errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] }, 401);
    if (/^query Viewer/.test(query)) return answer({ data: { viewer: FAKE_VIEWER } });
    if (/^query SearchIssues/.test(query)) {
      const terms = variables.filter.or.map((c) => c.title?.containsIgnoreCase).filter(Boolean).map((t) => t.toLowerCase());
      const open = !!variables.filter.state;
      const nodes = [...issues, ...others].filter((i) => !(open && i.state.type === 'completed')
        && terms.some((t) => [i.title, i.description, i.project?.name, ...i.labels.nodes.map((l) => l.name)].some((x) => String(x || '').toLowerCase().includes(t))));
      return answer({ data: { issues: { nodes: nodes.slice(0, variables.first), pageInfo: { hasNextPage: nodes.length > variables.first } } } });
    }
    if (/^query AssignedIssues/.test(query)) {
      const from = Number(variables.after || 0);
      const to = from + Math.min(variables.first, PAGE_SIZE);
      return answer({ data: { viewer: { assignedIssues: { nodes: issues.slice(from, to), pageInfo: { hasNextPage: to < issues.length, endCursor: String(to) } } } } });
    }
    const found = [...issues, ...others].find((i) => i.identifier === variables.id);
    if (!found) return answer({ errors: [{ message: 'Entity not found: Issue' }] });
    if (/^query IssueLinks/.test(query)) {
      const slice = (c, from) => {
        const to = Number(from || 0) + variables.first;
        return { nodes: c.nodes.slice(Number(from || 0), to), pageInfo: { hasNextPage: to < c.nodes.length, endCursor: String(Math.min(to, c.nodes.length)) } };
      };
      return answer({ data: { issue: { relations: slice(found.relations, variables.after), inverseRelations: slice(found.inverseRelations, variables.afterInverse) } } });
    }
    const { comments, ...issue } = found;
    return answer({ data: { issue: variables.withComments ? found : issue } });
  };
  fetchImpl.requests = requests;
  return fetchImpl;
}
