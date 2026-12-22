// Linear's GraphQL API, read only. A personal API key goes in the Authorization header as it is
// (no "Bearer"): https://linear.app/developers/graphql
//
// This client refuses anything that isn't a query, so reading code can't change Linear.
// Errors carry a kind and nothing else: never the key, the request or what Linear sent back.

export const LINEAR_URL = 'https://api.linear.app/graphql';
export const TIMEOUT_MS = 15_000;

export class LinearError extends Error {
  constructor(kind, status = null) {
    super(`Linear request failed (${kind}${status ? `, ${status}` : ''})`);
    this.name = 'LinearError';
    this.kind = kind;
    this.status = status;
  }
}

/** Why Linear said no, from its error codes. Rate limits: HTTP 429 or extensions.code RATELIMITED. */
function kindOf(status, errors) {
  const codes = (errors || []).map((e) => String(e?.extensions?.code || '').toUpperCase());
  if (status === 429 || codes.includes('RATELIMITED')) return 'rate-limit';
  if (status === 401 || codes.includes('AUTHENTICATION_ERROR')) return 'auth';
  if (status === 403 || codes.includes('FORBIDDEN')) return 'forbidden';
  // Linear answers a ticket that doesn't exist with "Entity not found".
  if ((errors || []).some((e) => /entity not found/i.test(String(e?.message || '')))) return 'not-found';
  return 'error';
}

/**
 * @param fetchImpl  fetch; null (the default in createApp and the tests) reaches nothing
 */
export function createLinearClient({ fetchImpl = null, timeoutMs = TIMEOUT_MS } = {}) {
  return {
    async query(key, document, variables = {}) {
      if (!/^\s*query\b/.test(document)) throw new LinearError('read-only');
      if (!fetchImpl) throw new LinearError('offline');
      let res; let body = null;
      try {
        res = await fetchImpl(LINEAR_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: key },
          body: JSON.stringify({ query: document, variables }),
          redirect: 'error',   // the key is never carried to another address
          signal: AbortSignal.timeout(timeoutMs),
        });
        try { body = await res.json(); } catch (err) { if (err?.name === 'TimeoutError') throw err; }
      } catch (err) {
        throw new LinearError(err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'offline');
      }
      // An answer with errors is never used in part: a half-read list could hide a blocker.
      if (!res.ok || body?.errors?.length || !body?.data) throw new LinearError(kindOf(res.status, body?.errors), res.status);
      return body.data;
    },
  };
}
