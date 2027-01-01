// @ts-check
// lib/robots.mjs — robots.txt gate for the browser-User-Agent escalation.
//
// Scope (deliberately narrow — see docs/AI-JOB-SEARCH-PORT-PLAN.md Phase 1):
// this gates ONLY the retry that swaps in BROWSER_LIKE_USER_AGENT
// (providers/_http.mjs) after a WAF/CDN block. It does not gate the default
// scan path against configured ATS JSON APIs — robots.txt governs crawlers
// of HTML, and gating documented API calls the user explicitly configured
// in portals.yml would regress working scans for no compliance gain.
//
// A 403 under the default UA has two very different causes: a WAF default on
// a site whose published robots.txt allows access, or a site that actually
// declined. This tells them apart before the retry escalates.
//
// Split as functional core (parseRobots/isAllowed/looksLikeRobots — pure,
// total, no IO) + imperative shell (gate — the only function that touches
// the network, via an injected fetchText so tests run with zero network,
// matching the tests/providers/_contract.test.mjs convention).

const MAX_BODY_BYTES = 512 * 1024; // RFC 9309 permits ignoring content past 500 KiB
const CACHE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_AGENT = 'jobber';

/**
 * origin ("scheme://host") -> { expiresAt, ...one of: }
 *   { result }  a path-INDEPENDENT verdict (fetch/parse failure — same for
 *               every path on this origin) — SEED-A: never cache the final
 *               allow/disallow decision here, it's path-specific.
 *   { groups }  the parsed robots.txt rule groups — isAllowed() is re-run
 *               per path against these on every cache hit.
 */
const cache = new Map();

/**
 * Does this body actually look like a robots.txt?
 *
 * A misconfigured host can answer /robots.txt with 200 and an HTML error
 * page. That body parses to zero rules, and zero rules reads as "allowed" —
 * so a soft-200 would grant permission that was never given. A body that is
 * empty, or holds only comments (the Rails default), IS a valid allow-all
 * under RFC 9309 and stays allowed; any other body with no recognized
 * directive is unreadable. So is markup, even if a script in it has a line
 * such as `host: "example.com"`.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeRobots(text) {
  if (!text || !text.trim()) return true;
  if (text.trim().startsWith('<')) return false;
  let onlyComments = true;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0].trim().toLowerCase();
    if (!line) continue;
    onlyComments = false;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim();
    if (
      field === 'user-agent' || field === 'allow' || field === 'disallow' ||
      field === 'sitemap' || field === 'crawl-delay' || field === 'host'
    ) {
      return true;
    }
  }
  return onlyComments;
}

/**
 * Parse robots.txt text into per-agent rule lists.
 *
 * Tolerates a blank line inside a record without ending it — Python's
 * stdlib robotparser drops rules in that case (fails open), which is the
 * bug this deliberately does not reproduce: a rule set is only "closed" by
 * the next User-agent line, never by whitespace.
 *
 * @param {string} text
 * @returns {Map<string, Array<{allow: boolean, pattern: string}>>}
 */
export function parseRobots(text) {
  /** @type {Map<string, Array<{allow: boolean, pattern: string}>>} */
  const groups = new Map();
  let currentAgents = [];
  let expectingAgent = true;

  for (const raw of (text || '').split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0].trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent') {
      if (!expectingAgent) {
        currentAgents = [];
        expectingAgent = true;
      }
      const agent = value.split(/[\s/]/, 1)[0].toLowerCase(); // "Jobber/1.3" names jobber
      currentAgents.push(agent);
      if (!groups.has(agent)) groups.set(agent, []);
    } else if ((field === 'allow' || field === 'disallow') && currentAgents.length) {
      expectingAgent = false;
      const allow = field === 'allow';
      // U+FFFD stands for bytes that were not UTF-8, so the rule can never match as
      // written. Block what is readable before them; never grant anything on a guess.
      const [pattern, ...undecodable] = value.split('\uFFFD');
      if (allow && undecodable.length) continue;
      for (const agent of currentAgents) groups.get(agent).push({ allow, pattern });
    }
  }
  return groups;
}

/**
 * One spelling for every way to write the same path, so that a rule and a URL
 * can be compared: `/foo bar` and `/foo%20bar`, `/ö` and `/%c3%b6`, `/%6aobs`
 * and `/jobs`. An escaped reserved character stays escaped, because `%2F` is
 * not a path separator and `%2A` is not a wildcard (RFC 9309 §2.2.2-2.2.3).
 *
 * @param {string} text
 * @returns {string}
 */
function canonical(text) {
  return text.replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9\-._~/?&=+:@,;!()]/gu, (part) => {
    if (part.length !== 3 || part[0] !== '%') {
      return [...Buffer.from(part)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('');
    }
    const char = String.fromCharCode(parseInt(part.slice(1), 16));
    return /[A-Za-z0-9\-._~]/.test(char) ? char : part.toUpperCase();
  });
}

/**
 * RFC 9309 wildcard match. `*` matches any run of characters, a final `$`
 * anchors the end of the path. Returns the pattern length (specificity), or -1
 * for no match. An empty Disallow pattern matches nothing (RFC 9309 §2.2.2).
 *
 * Deliberately not a regular expression: `/*a*a*a*a*b$` from a hostile
 * robots.txt makes one backtrack for minutes. Taking the first place where
 * each piece fits is enough, because `*` may match anything in between.
 *
 * @param {string} pattern
 * @param {string} path - already canonical()
 * @returns {number}
 */
function matchLength(pattern, path) {
  if (pattern === '') return -1;
  const anchored = pattern.endsWith('$');
  const pieces = (anchored ? pattern.slice(0, -1) : pattern).split('*').map(canonical);
  const length = pieces.join('*').length + (anchored ? 1 : 0);
  const last = anchored ? pieces.pop() : undefined;
  let at = 0;
  for (const [i, piece] of pieces.entries()) {
    const found = i === 0 ? (path.startsWith(piece) ? 0 : -1) : path.indexOf(piece, at);
    if (found < 0) return -1;
    at = found + piece.length;
  }
  if (last === undefined) return length;
  if (!pieces.length) return path === last ? length : -1; // no wildcard: the whole path
  return path.length - last.length >= at && path.endsWith(last) ? length : -1;
}

/**
 * Is `path` allowed for `agent` under the parsed rule groups? Longest match
 * wins; on an equal-length tie, Disallow wins (cautious default). Falls
 * back to the `*` group when the agent has no dedicated group; no rules at
 * all means allowed.
 *
 * @param {Map<string, Array<{allow: boolean, pattern: string}>>} groups
 * @param {string} agent
 * @param {string} path
 * @returns {boolean}
 */
export function isAllowed(groups, agent, path) {
  const rules = groups.get(agent.toLowerCase()) || groups.get('*') || [];
  const target = canonical(path);
  let bestLen = -1;
  let bestAllow = true;
  for (const { allow, pattern } of rules) {
    const n = matchLength(pattern, target);
    if (n < 0) continue;
    if (n > bestLen || (n === bestLen && !allow)) {
      bestLen = n;
      bestAllow = allow;
    }
  }
  return bestLen < 0 ? true : bestAllow;
}

/**
 * Rebuild a same-origin robots.txt URL from a parsed URL's parts. Never
 * concatenates caller input, and only ever emits http/https — the SSRF
 * guard for this module.
 *
 * @param {URL} parsed
 * @returns {string}
 */
function robotsUrl(parsed) {
  return `${parsed.protocol}//${parsed.host}/robots.txt`;
}

/**
 * Drop the last line of a body that was cut at the size limit. Half a rule is
 * a different rule: `Allow: /public` would become `Allow: /`.
 *
 * @param {string} text
 * @returns {string}
 */
function wholeLines(text) {
  const end = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
  return end < 0 ? text : text.slice(0, end);
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 2;

/**
 * Default transport for gate(): fetch a robots.txt with a same-host-only
 * redirect cap and a hard byte cap on the response body. Callers that need
 * offline tests inject their own `fetchText` into gate() instead of using
 * this.
 *
 * SSRF posture: `redirect: 'manual'` plus a manual same-host check means a
 * cross-host redirect (e.g. a WAF sending robots.txt through a different
 * origin) is refused rather than followed — this module never fetches a
 * host the caller did not name.
 *
 * @param {string} url
 * @returns {Promise<string>}
 */
async function defaultFetchText(url) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    // The timer must also cover the body: a server that sends headers and then
    // nothing would otherwise hang the caller forever.
    try {
      const res = await fetch(current, {
        method: 'GET',
        headers: { 'user-agent': `Mozilla/5.0 (compatible; jobber-robots/1.0)` },
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        const next = new URL(res.headers.get('location'), current);
        const currentHost = new URL(current).host;
        if (next.host !== currentHost || (next.protocol !== 'http:' && next.protocol !== 'https:')) {
          throw new Error(`redirected off-host to ${next.host}`);
        }
        current = next.toString();
        continue;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        // @ts-ignore — attaching status for gate()'s 404-means-allowed check
        err.status = res.status;
        throw err;
      }
      // Read capped: a robots.txt has no business being large, and this
      // bounds memory against a host that streams an unbounded body.
      const reader = res.body?.getReader?.();
      if (!reader) return await res.text();
      let received = '';
      let bytes = 0;
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) return received;
        bytes += value.length;
        received += decoder.decode(value, { stream: true });
        if (bytes > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          return wholeLines(received);
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`too many redirects fetching robots.txt (>${MAX_REDIRECTS})`);
}

/**
 * Decide whether the browser-UA retry may proceed against `url`.
 *
 * Fails closed on this path only: any outcome other than a confirmed ALLOW
 * (404, or 200 with a readable, permitting policy) returns
 * `allowed: false`. The default (non-escalated) scan path never calls this
 * and is unaffected by a robots.txt outage.
 *
 * @param {string} url - The target URL the browser-UA retry would fetch.
 * @param {{
 *   fetchText?: (url: string) => Promise<string>,
 *   agent?: string,
 *   now?: () => number,
 * }} [deps] - `fetchText` defaults to a same-host-redirect-capped, size-capped
 *   transport (see defaultFetchText). Tests inject their own to run offline;
 *   an injected fetchText must throw an Error carrying `.status` on non-2xx,
 *   matching the providers/_http.mjs convention, so a 404 can be told apart
 *   from every other failure.
 * @returns {Promise<{allowed: boolean, reason: string}>}
 */
export async function gate(url, { fetchText = defaultFetchText, agent = DEFAULT_AGENT, now = Date.now } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: 'UNCONFIRMED — invalid URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: `UNCONFIRMED — unsupported scheme ${parsed.protocol}` };
  }

  const origin = `${parsed.protocol}//${parsed.host}`;
  const path = (parsed.pathname || '/') + (parsed.search || '');
  const cached = cache.get(origin);
  if (cached && cached.expiresAt > now()) {
    return cached.result || decide(cached.groups, agent, path);
  }

  const target = robotsUrl(parsed);
  let body;
  try {
    body = await fetchText(target);
  } catch (err) {
    const status = err && err.status;
    if (status === 404) {
      body = '';
    } else {
      const result = { allowed: false, reason: `UNCONFIRMED — ${describeError(err)}` };
      cache.set(origin, { result, expiresAt: now() + CACHE_TTL_MS });
      return result;
    }
  }

  if (typeof body === 'string' && body.length > MAX_BODY_BYTES) {
    body = wholeLines(body.slice(0, MAX_BODY_BYTES));
  }

  if (!looksLikeRobots(body)) {
    const result = { allowed: false, reason: 'UNCONFIRMED — response is not a robots.txt' };
    cache.set(origin, { result, expiresAt: now() + CACHE_TTL_MS });
    return result;
  }

  const groups = parseRobots(body);
  cache.set(origin, { groups, expiresAt: now() + CACHE_TTL_MS });
  return decide(groups, agent, path);
}

/** Path-specific allow/disallow verdict from a parsed robots.txt rule set. */
function decide(groups, agent, path) {
  if (!isAllowed(groups, agent, path) || !isAllowed(groups, '*', path)) {
    return { allowed: false, reason: `DISALLOWED for ${agent} or *` };
  }
  return { allowed: true, reason: 'ALLOWED — robots.txt permits this path' };
}

function describeError(err) {
  if (!err) return 'no attempt';
  return String(err.message || err.name || err);
}

/** Test-only: clear the origin cache between test cases. */
export function _clearCacheForTests() {
  cache.clear();
}
