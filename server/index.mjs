// server/index.mjs — hosted Jobber API. Plain node:http. Needs Node >= 22.13.
//   POST   /api/evaluate      multipart: cv (file), task, job, cf-turnstile-response -> 200 {resultUrl}
//   GET    /api/result/:token -> 200 {expiresAt, result}
//   DELETE /api/result/:token -> 204
// Also serves ../site for local runs (production puts Caddy in front).
//
// Privacy rules enforced here: the CV is held in memory only for the request;
// only the finished result is kept (store.mjs, memory, TTL); logs carry
// route, status and duration only — never bodies, text, results or IPs.
//
// Config (environment). Production refuses to start unless all of these are set;
// JOBBER_DEV=1 relaxes that for local runs (no bot check, no limits).
//   TURNSTILE_SECRET         Cloudflare Turnstile secret key
//   JOBBER_HASH_SECRET       long random string; keeps visitor hashes stable across restarts
//   JOBBER_DAILY_LIMIT       checks per visitor per UTC day (positive integer)
//   JOBBER_DAILY_BUDGET_USD  global spend cap per UTC day for paid (LLM) tasks
// Score task (off unless OPENROUTER_API_KEY is set; then all of these are required except ZDR):
//   OPENROUTER_API_KEY, JOBBER_SCORE_MODEL (e.g. a model slug from openrouter.ai/models),
//   JOBBER_SCORE_MAX_PRICE_PROMPT / JOBBER_SCORE_MAX_PRICE_COMPLETION  price ceilings, USD per million tokens
//   JOBBER_OPENROUTER_ZDR=1  also require zero-data-retention endpoints (stricter; may leave no provider for a model)
// PDF task (on whenever the score task is, unless JOBBER_PDF_ENABLED=0; needs Chromium: npx playwright install chromium;
// under systemd set PLAYWRIGHT_BROWSERS_PATH, see server/deploy/jobber.service.example):
//   JOBBER_PDF_MODEL, JOBBER_PDF_MAX_PRICE_PROMPT, JOBBER_PDF_MAX_PRICE_COMPLETION  default to the score ones
//   JOBBER_PDF_CONCURRENCY (1) renders at once, JOBBER_PDF_QUEUE (4) renders allowed to wait, JOBBER_PDF_FORMAT (a4|letter)
//   JOBBER_CHROMIUM_NO_SANDBOX=1  only when Chromium cannot sandbox inside the container
// Scan task (on unless JOBBER_SCAN_ENABLED=0; no key needed, no cost):
//   JOBBER_SCAN_SOURCES (templates/portals.example.yml) company board list, JOBBER_SCAN_REFRESH_HOURS (6)
// Optional: PORT (8787), JOBBER_HOST (127.0.0.1 when JOBBER_TRUST_PROXY=1, else all interfaces), JOBBER_MAX_CONNECTIONS (256), JOBBER_RESULT_TTL_MS (30 min), JOBBER_DB (server/data/limits.db),
//   JOBBER_KILL_FILE (if this file exists every request is refused with 503),
//   JOBBER_TRUST_PROXY=1 (read the client IP from the last X-Forwarded-For entry; set only behind Caddy)

import { createServer } from 'node:http';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCv, MAX_CV_BYTES } from './cv.mjs';
import { runGap } from './gap.mjs';
import { createLimits } from './limits.mjs';
import { createScoreTask, TaskError } from './score.mjs';
import { createPdfTask } from './pdf.mjs';
import { createJobIndex, createScanTask, loadSources } from './scan.mjs';
import { createRenderer, createSlots } from './render-pdf.mjs';
import { createStore, TOKEN_RE } from './store.mjs';
import { createTurnstile } from './turnstile.mjs';

const SITE_DIR = resolve(fileURLToPath(new URL('../site/', import.meta.url)));
const MAX_BODY = MAX_CV_BYTES + 256 * 1024; // CV + job text + multipart framing
const MIN_JOB = 80;
const MAX_JOB = 50_000;
const MAX_UPLOAD_MEMORY = 100 * 1024 * 1024; // bytes of unfinished uploads held at once, all visitors together
// The whole request must end before the page (120 s, site/app.js) and Caddy (130 s) stop waiting,
// or the visitor would pay a check for a result nobody can show them.
const DEADLINE_MS = 105_000;
const BUSY = 'The service is busy right now. Try again in a few minutes.';
// A task is {check?(cv, job, extra) -> error text|null, maxCostUsd(cv, job, extra), run(cv, job, extra, signal) -> {result, costUsd}}.
// maxCostUsd is reserved against the daily budget before run() starts and settled to the real cost after.
// pdf and scan are added in later steps; score is added when OpenRouter is configured.
export const GAP_TASK = { maxCostUsd: () => 0, run: async (cv, job) => ({ result: runGap(cv, job), costUsd: 0 }) };
const KNOWN_TASKS = new Set(['score', 'gap', 'pdf', 'scan']);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
};

// No inline script or style anywhere in site/ (a test enforces it), so no 'unsafe-inline'.
// Cloudflare's origin is allowed only for the Turnstile script and its iframe. Caddy adds HSTS; do not repeat these there.
const CSP = [
  "default-src 'none'", "script-src 'self' https://challenges.cloudflare.com", "style-src 'self'", "font-src 'self'",
  "img-src 'self' data:", "connect-src 'self'", "frame-src https://challenges.cloudflare.com", "form-action 'self'",
  "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
].join('; ');
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP,
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
};
const PRIVATE = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY, ...headers });
  res.end(body);
}
// JSON is served as application/json with nosniff, so it is never parsed as HTML. As defence in depth,
// <, > and & are still written as \u escapes (same value after JSON.parse) so no markup can appear in the body bytes.
const jsonSafe = (obj) => JSON.stringify(obj).replace(/[<>&]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sendJson = (res, status, obj, headers = {}) =>
  send(res, status, jsonSafe(obj), { 'Content-Type': 'application/json; charset=utf-8', ...PRIVATE, ...headers });
const fail = (res, status, error) => sendJson(res, status, { error });

/** Refuse before reading the body. Drain briefly so the client can read the reply
 *  (closing with unread data resets the connection), then cut it off after 5 s. */
function refuse(req, res, status, error) {
  req.resume();
  setTimeout(() => req.destroy(), 5000).unref();
  fail(res, status, error);
}

/** Counts the upload bytes in memory across all requests. take() returns false when there is no room.
 *  shortcut: one client can fill it for up to 60 s (requestTimeout); add a per-address share if that is abused. */
function createUploadMemory(max) {
  let held = 0;
  return () => {
    let mine = 0;
    return {
      take(n) { if (held + n > max) return false; held += n; mine += n; return true; },
      release() { held -= mine; mine = 0; },
    };
  };
}

/** Read the request body. Resolves {body}, or {status, error} when it is too large or the server has no room. */
function readBody(req, memory) {
  const tooLarge = { status: 413, error: 'That upload is too large. The limit is 5 MB.' };
  return new Promise((resolveBody, reject) => {
    if (Number(req.headers['content-length']) > MAX_BODY) return resolveBody(tooLarge);
    const chunks = [];
    let size = 0;
    const stop = (reply) => { chunks.length = 0; req.removeAllListeners('data'); resolveBody(reply); };
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) return stop(tooLarge);
      if (!memory.take(c.length)) return stop({ status: 503, error: BUSY });
      chunks.push(c);
    });
    req.on('end', () => resolveBody({ body: Buffer.concat(chunks) }));
    req.on('error', reject);
  });
}

function clientIp(req, trustProxy) {
  if (trustProxy) {
    const last = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    if (last) return last;
  }
  return req.socket.remoteAddress || '';
}

/**
 * The part of a request that needs the uploaded bytes: read, validate, bot check, extract the CV text.
 * Returns undefined when it has already sent a reply. Separate from evaluate() so the bytes can be
 * freed before a slow model call.
 */
async function takeUpload(req, res, { limits, verifyBot, tasks, memory }, ip) {
  const type = req.headers['content-type'] || '';
  if (!/^multipart\/form-data;/i.test(type)) return fail(res, 400, 'Send your CV as a file upload.');

  const { body, status, error } = await readBody(req, memory);
  if (!body) return refuse(req, res, status, error);

  let form;
  try { form = await new Response(body, { headers: { 'content-type': type } }).formData(); }
  catch { return fail(res, 400, 'We could not read that upload. Try again.'); }

  const task = String(form.get('task') ?? '');
  if (!KNOWN_TASKS.has(task)) return fail(res, 400, 'Choose what you want to do.');
  if (!tasks[task]) return fail(res, 503, 'That option is not available yet. Try “Check the skill gap”.');

  const needsJob = tasks[task].needsJob !== false;
  const job = needsJob ? String(form.get('job') ?? '').trim() : '';
  if (needsJob && job.length < MIN_JOB) return fail(res, 400, 'Paste the full job description. It looks too short to use.');
  if (job.length > MAX_JOB) return fail(res, 413, 'That job description is too long. The limit is 50,000 characters.');
  // Optional search hints (the scan task uses them; other tasks ignore them).
  const extra = { roles: String(form.get('roles') ?? '').slice(0, 500), location: String(form.get('location') ?? '').slice(0, 200) };

  const file = form.get('cv');
  if (!file || typeof file === 'string') return fail(res, 400, 'Choose your CV first.');

  // Bot check before any parsing of the upload, so a bot cannot make us parse PDFs.
  if (verifyBot) {
    const v = await verifyBot(String(form.get('cf-turnstile-response') ?? ''));
    if (!v.ok) {
      return v.reason === 'unavailable'
        ? fail(res, 503, 'We could not run the bot check. Try again in a minute.')
        : fail(res, 403, 'The bot check did not pass. Complete it and try again.');
    }
  }
  if (limits.isOver(ip)) return fail(res, 429, TOO_MANY);
  const cv = await readCv(Buffer.from(await file.arrayBuffer()), file.name);
  if (!cv.ok) return fail(res, cv.status, cv.error); // a rejected upload does not use a check
  return { task, job, extra, cvText: cv.text };
}

const TOO_MANY = 'You have used today’s free checks. Come back tomorrow.';

async function evaluate(req, res, ctx) {
  const { store, limits, trustProxy, killFile, tasks, uploadMemory, deadlineMs } = ctx;
  const signal = AbortSignal.timeout(deadlineMs);
  if (killFile && existsSync(killFile)) return refuse(req, res, 503, 'Jobber is switched off for now. Try again later.');
  const ip = clientIp(req, trustProxy);

  const memory = uploadMemory();
  let upload;
  try { upload = await takeUpload(req, res, { ...ctx, memory }, ip); }
  catch (err) { if (err instanceof TaskError) return fail(res, err.status, err.message); throw err; }
  finally { memory.release(); }
  if (!upload) return;
  const { task, job, extra, cvText } = upload;

  // From here until the task starts everything is synchronous, so concurrent
  // requests cannot both slip under a limit, the budget or the store's size.
  if (res.destroyed) return; // the visitor left during the upload
  const tooBig = tasks[task].check?.(cvText, job, extra);
  if (tooBig) return typeof tooBig === 'string' ? fail(res, 400, tooBig) : fail(res, tooBig.status, tooBig.error);

  const place = store.reserve(); // before the task, so a paid result always has room
  if (!place) return fail(res, 503, BUSY);
  const maxCostUsd = tasks[task].maxCostUsd(cvText, job, extra);
  const spend = limits.reserve(maxCostUsd);
  if (!spend) { place.release(); return fail(res, 503, 'The free service has reached its budget for today. Try again tomorrow.'); }
  let costUsd = 0;
  let counted = false;
  let delivered = false;
  try {
    if (!limits.tryConsume(ip)) return fail(res, 429, TOO_MANY);
    counted = true;

    const out = await tasks[task].run(cvText, job, extra, signal);
    costUsd = out.costUsd;
    if (res.destroyed) return; // the visitor left: nobody would get the link
    const token = place.put(out.result);
    delivered = true;
    sendJson(res, 200, { resultUrl: `/result.html#${token}` });
  } catch (err) {
    if (!(err instanceof TaskError)) { costUsd = maxCostUsd; throw err; } // unknown failure: assume the money was spent
    costUsd = err.costUsd;
    return fail(res, err.status, `${err.message} ${costUsd > 0 ? 'This used one of your checks, because the AI model had already run.' : 'This did not use one of your checks.'}`);
  } finally {
    // Give the check back only when the failure was free. Otherwise one visitor could repeat a paid
    // failure until the daily budget is gone.
    if (counted && !delivered && costUsd === 0) limits.refund(ip);
    spend.settle(costUsd);
    place.release();
  }
}

async function serveStatic(pathname, res) {
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); }
  catch { return fail(res, 400, 'Bad request.'); }
  if (rel.includes('\0')) return fail(res, 400, 'Bad request.');
  const file = normalize(join(SITE_DIR, rel));
  if (file !== SITE_DIR && !file.startsWith(SITE_DIR + sep)) return fail(res, 404, 'Not found.');
  try {
    const data = await readFile(file);
    send(res, 200, data, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
  } catch { fail(res, 404, 'Not found.'); }
}

/**
 * Defaults are permissive (no bot check, no limits) so tests stay simple;
 * the entry point below is what enforces production config.
 */
export function createApp({
  store = createStore(), limits = createLimits(), verifyBot = null, trustProxy = false, killFile = null,
  tasks = { gap: GAP_TASK }, maxUploadMemory = MAX_UPLOAD_MEMORY, deadlineMs = DEADLINE_MS,
} = {}) {
  const ctx = { store, limits, verifyBot, trustProxy, killFile, tasks, uploadMemory: createUploadMemory(maxUploadMemory), deadlineMs };
  const server = createServer(async (req, res) => {
    const started = Date.now();
    let task = '-';
    try {
      let pathname;
      try { pathname = new URL(req.url, 'http://x').pathname; } catch { return fail(res, 400, 'Bad request.'); }
      const result = /^\/api\/result\/([^/]+)$/.exec(pathname);
      if (pathname === '/api/evaluate') {
        task = 'evaluate';
        if (req.method !== 'POST') return send(res, 405, '', { Allow: 'POST' });
        await evaluate(req, res, ctx);
      } else if (result) {
        task = 'result';
        const token = result[1];
        const entry = TOKEN_RE.test(token) ? store.get(token) : null;
        if (!entry) return fail(res, 404, 'This result has expired or does not exist.');
        if (req.method === 'GET') {
          send(res, 200, `{"expiresAt":${entry.expires},"result":${entry.body}}`,
            { 'Content-Type': 'application/json; charset=utf-8', ...PRIVATE });
        } else if (req.method === 'DELETE') {
          store.delete(token);
          send(res, 204, '', PRIVATE);
        } else send(res, 405, '', { Allow: 'GET, DELETE' });
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(pathname, res);
      } else send(res, 405, '');
    } catch (err) {
      if (!res.headersSent) fail(res, 500, 'Something went wrong on our side. Try again.');
      console.error(`error ${err?.name || 'Error'}`); // never log err.message: it can echo CV text
    } finally {
      console.log(JSON.stringify({ route: task, status: res.statusCode, ms: Date.now() - started }));
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  server.maxConnections = Number(process.env.JOBBER_MAX_CONNECTIONS) || 256;
  const sweeper = setInterval(store.sweep, 60_000);
  sweeper.unref();
  server.on('close', () => clearInterval(sweeper));
  return server;
}

/** Read and validate production config. Returns {errors} or {options}. */
export function readConfig(env) {
  const dev = env.JOBBER_DEV === '1';
  const errors = [];
  const limit = Number(env.JOBBER_DAILY_LIMIT);
  const budget = Number(env.JOBBER_DAILY_BUDGET_USD);
  if (!dev) {
    if (!env.TURNSTILE_SECRET) errors.push('TURNSTILE_SECRET is not set');
    if (!env.JOBBER_HASH_SECRET || env.JOBBER_HASH_SECRET.length < 32) errors.push('JOBBER_HASH_SECRET must be set to at least 32 characters');
    if (!Number.isInteger(limit) || limit < 1) errors.push('JOBBER_DAILY_LIMIT must be a positive integer');
    if (!(budget > 0)) errors.push('JOBBER_DAILY_BUDGET_USD must be a number above 0');
  }
  const tasks = { gap: GAP_TASK };
  if (env.OPENROUTER_API_KEY) {
    const pp = Number(env.JOBBER_SCORE_MAX_PRICE_PROMPT);
    const pc = Number(env.JOBBER_SCORE_MAX_PRICE_COMPLETION);
    if (!env.JOBBER_SCORE_MODEL) errors.push('JOBBER_SCORE_MODEL is not set (OPENROUTER_API_KEY is)');
    if (!(pp > 0) || !(pc > 0)) errors.push('JOBBER_SCORE_MAX_PRICE_PROMPT and JOBBER_SCORE_MAX_PRICE_COMPLETION must be numbers above 0 (US dollars per million tokens)');
    if (!errors.length) {
      tasks.score = createScoreTask({
        apiKey: env.OPENROUTER_API_KEY, model: env.JOBBER_SCORE_MODEL,
        maxPricePerM: { prompt: pp, completion: pc }, zdr: env.JOBBER_OPENROUTER_ZDR === '1',
      });
      if (env.JOBBER_PDF_ENABLED !== '0') {
        // The pdf task shares the key. Model and price caps default to the score ones.
        const ppp = Number(env.JOBBER_PDF_MAX_PRICE_PROMPT ?? pp);
        const ppc = Number(env.JOBBER_PDF_MAX_PRICE_COMPLETION ?? pc);
        const conc = Number(env.JOBBER_PDF_CONCURRENCY ?? 1);
        const queue = Number(env.JOBBER_PDF_QUEUE ?? 4);
        const fmt = env.JOBBER_PDF_FORMAT ?? 'a4';
        if (!(ppp > 0) || !(ppc > 0)) errors.push('JOBBER_PDF_MAX_PRICE_PROMPT and JOBBER_PDF_MAX_PRICE_COMPLETION must be numbers above 0');
        if (!Number.isInteger(conc) || conc < 1) errors.push('JOBBER_PDF_CONCURRENCY must be a positive integer');
        if (!Number.isInteger(queue) || queue < 0) errors.push('JOBBER_PDF_QUEUE must be 0 or more');
        if (!['a4', 'letter'].includes(fmt)) errors.push('JOBBER_PDF_FORMAT must be a4 or letter');
        if (!errors.length) {
          const slots = createSlots({ concurrency: conc, maxPending: queue });
          const { renderPdf } = createRenderer({ slots, noSandbox: env.JOBBER_CHROMIUM_NO_SANDBOX === '1' });
          tasks.pdf = createPdfTask({
            apiKey: env.OPENROUTER_API_KEY, model: env.JOBBER_PDF_MODEL || env.JOBBER_SCORE_MODEL,
            maxPricePerM: { prompt: ppp, completion: ppc }, zdr: env.JOBBER_OPENROUTER_ZDR === '1',
            render: renderPdf, maxInFlight: conc + queue, format: fmt,
          });
        }
      }
    }
  }
  let index = null;
  if (env.JOBBER_SCAN_ENABLED !== '0') {
    const hours = Number(env.JOBBER_SCAN_REFRESH_HOURS ?? 6);
    if (!(hours > 0)) errors.push('JOBBER_SCAN_REFRESH_HOURS must be a number above 0');
    else {
      try {
        const sources = loadSources(env.JOBBER_SCAN_SOURCES || fileURLToPath(new URL('../templates/portals.example.yml', import.meta.url)));
        if (!sources.length) errors.push('the scan source list has no supported company boards');
        else { index = createJobIndex({ sources, refreshMs: hours * 3600_000 }); tasks.scan = createScanTask({ index }); }
      } catch { errors.push('the scan source list could not be read (JOBBER_SCAN_SOURCES)'); }
    }
  }
  if (errors.length) return { errors };

  const dbPath = env.JOBBER_DB || fileURLToPath(new URL('./data/limits.db', import.meta.url));
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  return {
    errors,
    index,
    port: Number(env.PORT ?? 8787),
    // Behind a proxy the app must not be reachable directly, or X-Forwarded-For could be forged to dodge the daily limit.
    host: env.JOBBER_HOST || (env.JOBBER_TRUST_PROXY === '1' ? '127.0.0.1' : undefined),
    options: {
      store: createStore({ ttlMs: Number(env.JOBBER_RESULT_TTL_MS) || 30 * 60 * 1000 }),
      limits: createLimits({
        dbPath, secret: env.JOBBER_HASH_SECRET || undefined,
        dailyLimit: dev && !env.JOBBER_DAILY_LIMIT ? Infinity : limit,
        dailyBudgetUsd: dev && !env.JOBBER_DAILY_BUDGET_USD ? Infinity : budget,
      }),
      verifyBot: env.TURNSTILE_SECRET ? createTurnstile({ secret: env.TURNSTILE_SECRET }) : null,
      trustProxy: env.JOBBER_TRUST_PROXY === '1',
      killFile: env.JOBBER_KILL_FILE || null,
      tasks,
    },
  };
}

// realpathSync because import.meta.url is already symlink-resolved and argv[1] is not (/opt/jobber may be a link).
let invokedPath = null;
try { invokedPath = process.argv[1] && realpathSync(process.argv[1]); } catch { /* not a file: imported */ }
if (invokedPath === fileURLToPath(import.meta.url)) {
  const cfg = readConfig(process.env);
  if (cfg.errors.length) {
    console.error('Refusing to start:\n  ' + cfg.errors.join('\n  ') + '\n(Set JOBBER_DEV=1 for a local run without a bot check or limits.)');
    process.exit(1);
  }
  const server = createApp(cfg.options);
  cfg.index?.start();
  server.on('close', () => cfg.index?.stop());
  // A stray rejection must not take the process down and wipe every visitor's in-memory result.
  process.on('unhandledRejection', (e) => console.error(`unhandledRejection ${e?.name || 'Error'}`));
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 10_000).unref(); });
  }
  server.listen(cfg.port, cfg.host, () => console.log(`jobber server on :${server.address().port}${process.env.JOBBER_DEV === '1' ? ' (dev: no bot check or limits unless configured)' : ''}`));
}
