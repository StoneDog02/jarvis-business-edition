// What the Roadmap tab asks for. Only Jarvis's own page reaches these (server/app.js), so a
// click here is the owner's own. Answers carry plain view data and a `kind` on failure.

const IDENTIFIER = /^[A-Z][A-Z0-9]{0,9}-\d{1,7}$/;
const url = (u) => (/^https:\/\/linear\.app\//.test(String(u)) ? String(u) : '');

const ticket = (i) => ({
  identifier: i.identifier, title: i.title, url: url(i.url), status: i.state?.name ?? '', priority: i.priorityLabel, urgency: i.priority,
  due: i.dueDate, project: i.project?.name ?? '', updated: String(i.updatedAt).slice(0, 10), blocked: i.blockedBecause, related: i.links.related.map((r) => r.identifier),
});

export function rows(v) {
  const ranked = (r) => ({ ...ticket(r.issue), why: r.why, pinned: r.pinned, workstreams: r.workstreams.map((w) => w.name) });
  return {
    today: v.today, checkedAt: v.checkedAt, total: v.total, truncated: v.truncated,
    ready: v.ready.map(ranked), blocked: v.blocked.map(ranked),
    due: v.due.map(ticket), stale: v.stale.map((s) => ({ ...ticket(s.issue), days: s.days })),
    workstreams: v.workstreams.map((w) => ({
      id: w.id, name: w.name, targetDate: w.targetDate, when: w.when, projects: w.projects,
      linked: w.linked.map(ticket), possible: w.possible.map((p) => ({ ...ticket(p.issue), because: p.because })),
      risks: w.risks.map((r) => ({ identifier: r.issue.identifier, flags: r.flags })),
    })),
  };
}

export async function roadmapRequest(roadmap, name, body, monitor) {
  try {
    const identifier = String(body.identifier || '').trim().toUpperCase();
    const id = String(body.workstream || '');
    if (name === 'dismiss') return monitor.dismiss(String(body.issueId || '')) ? { ok: true } : { ok: false, kind: 'gone' };
    // Refresh Linear is a check: it moves the baseline and Attention. No Claude.
    if (name === 'refresh') {
      const checked = await monitor.check();
      if (!checked.ok) return { ok: false, kind: checked.kind, monitoring: monitor.status() };
    } else if (name === 'pin') {
      if (!IDENTIFIER.test(identifier)) return { ok: false, kind: 'bad' };
      if (body.action === 'unpin') roadmap.unpin(identifier);
      else await roadmap.pin(identifier, { today: body.action === 'today' });
    } else if (name === 'workstream') {
      if (body.action === 'unlink-project') roadmap.unlinkProject(id, String(body.project || ''));
      else if (!IDENTIFIER.test(identifier)) return { ok: false, kind: 'bad' };
      else if (body.action === 'link') await roadmap.link(id, identifier);
      else if (body.action === 'unlink') await roadmap.unlink(id, identifier);
      else if (body.action === 'link-project') await roadmap.linkProject(id, identifier);
      else return { ok: false, kind: 'bad' };
    }
    return { ok: true, roadmap: rows(await roadmap.view()), monitoring: monitor.status() };
  } catch (err) {
    if (!err.kind) throw err;
    return { ok: false, kind: err.kind, monitoring: monitor.status() };
  }
}
