#!/usr/bin/env node
/**
 * company-history.mjs — Per-Company Evidence-Card Aggregator for Jobber
 *
 * READ-ONLY. Never writes a file. Joins the tracker (data/applications.md),
 * follow-ups (data/follow-ups.md), and scan-history (data/scan-history.tsv)
 * per company, and renders an evidence card per company covering two
 * independent axes:
 *
 *   - responsiveness: has THIS company ever responded to you, or gone silent
 *     on an Applied row past the silence window? A rejection counts as a
 *     response — it is an answer, not silence.
 *   - postingChurn: does this company repost the same role repeatedly
 *     (evergreen requisition / re-opened search), per detect-reposts.mjs?
 *
 * This script deliberately reports FACTS, not verdicts. It never uses the
 * words "ghost"/"ghosted" or "risk" — high-volume inboxes, evergreen
 * requisitions, re-opened searches, and the candidate's own unlogged
 * responses all produce the same raw signals as genuine silence, so the
 * card lists evidence and lets the human judge it.
 *
 * Sources (each optional; a missing file degrades gracefully, never crashes):
 *   - tracker:       resolveTrackerPath() -> data/applications.md
 *   - follow-ups:    data/follow-ups.md
 *   - scan-history:  data/scan-history.tsv (-> detectReposts clusters)
 *   - status-log:    ./funnel-velocity.mjs, loaded ONLY via a dynamic
 *                     `await import(...)` in try/catch. The module ships on
 *                     main, but the optional applied-date/median helpers this
 *                     hook probes for are not part of its export surface, so
 *                     the statusLog source still reports false. The try-path is
 *                     written defensively so it degrades the same way whether
 *                     the module is absent OR present-but-shaped differently
 *                     than expected: every extraction from it is guarded by
 *                     `typeof x === 'function'`.
 *
 * Run: node company-history.mjs                    (JSON to stdout)
 *      node company-history.mjs --summary           (human-readable cards)
 *      node company-history.mjs --company "Acme"    (single-card lookup)
 *      node company-history.mjs --silence-window 21 (override default window)
 *      node company-history.mjs --include-stale     (include >365d-old facts in labels)
 *      node company-history.mjs --self-test
 */

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import * as yaml from 'js-yaml';

import { parseScanHistory, detectReposts } from './detect-reposts.mjs';
import { loadMachine, groupIds, groupLabels, APPLICATION_STATUS } from './lib/state-machine.mjs';
import { classifyPostingReality } from './lib/posting-reality.mjs';
import { normalizeCompany, resolveTrackerPath, readTrackerSafe } from './tracker-utils.mjs';
import { resolveColumns, parseTrackerRow } from './tracker-parse.mjs';
import {
  parseFollowups,
  parseAppliedDate,
  parseDate,
  daysBetween,
  normalizeStatus,
} from './followup-cadence.mjs';

const JOBBER = dirname(fileURLToPath(import.meta.url));

const DEFAULT_STALE_AFTER_DAYS = 365;
const DEFAULT_SILENCE_WINDOW_DAYS = 28;

// Statuses that count as "the company answered" — a rejection IS an answer.
const ANSWERED_MACHINE = loadMachine(APPLICATION_STATUS);
const RESPONDED_STATUSES = new Set(groupIds(ANSWERED_MACHINE, 'answered'));
const OUTCOME_LABELS = Object.fromEntries(
  groupIds(ANSWERED_MACHINE, 'answered').map((id, i) => [id, groupLabels(ANSWERED_MACHINE, 'answered')[i]]));

const EXPLANATION_LINE =
  'high-volume inboxes, evergreen requisitions, re-opened searches, and your own unlogged responses ' +
  'all produce these patterns — facts, not verdicts';

// Locale-independent company ordering. A bare String.localeCompare() sorts by
// the host's default locale, so emitted ordering could differ between machines;
// pin the collator to 'en' so the output is byte-for-byte deterministic
// everywhere. Reused by both the JSON card ordering and the summary tiebreaker.
const companyCollator = new Intl.Collator('en');
const compareCompany = (a, b) => companyCollator.compare(String(a), String(b));

// --- CLI args ---
const KNOWN_FLAGS = ['--summary', '--self-test', '--company', '--silence-window', '--include-stale', '--scan-history', '--followups', '--help', '-h'];
const VALUE_FLAGS = ['--company', '--silence-window', '--scan-history', '--followups'];

const USAGE = `Usage:
  node company-history.mjs                       # full JSON evidence cards to stdout
  node company-history.mjs --summary              # human-readable cards
  node company-history.mjs --company "Acme"       # single-card lookup
  node company-history.mjs --silence-window 21    # override the default silence window (days)
  node company-history.mjs --include-stale        # include facts older than 365d in label computation
  node company-history.mjs --self-test            # run the in-memory test suite
  node company-history.mjs --help                 # print this usage block and exit`;

function parseArgs(argv) {
  const args = argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
  }

  // A value flag's space-separated value must not be mistaken for an
  // unrecognized flag just because it starts with `-` (mirrors
  // scan-ats-full.mjs's adjacency rule).
  const consumedValueIndices = new Set();
  args.forEach((a, idx) => {
    if (VALUE_FLAGS.includes(a) && args[idx + 1] !== undefined && !args[idx + 1].startsWith('--')) {
      consumedValueIndices.add(idx + 1);
    }
  });

  const unknownFlags = args.filter((a, idx) =>
    a.startsWith('-') && !consumedValueIndices.has(idx) && !KNOWN_FLAGS.includes(a.split('=')[0]));
  if (unknownFlags.length) {
    console.error(`Error: unrecognized flag(s): ${unknownFlags.join(', ')}. Valid flags: ${KNOWN_FLAGS.join(', ')}`);
    console.error(USAGE);
    process.exit(1);
  }

  const valueOf = (flag) => {
    // `--flag=value` form first: `args.indexOf(flag)` is -1 for it, so the
    // space-separated lookup below would silently drop the value otherwise.
    const eq = args.find(a => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const idx = args.indexOf(flag);
    if (idx === -1) return undefined;
    return args[idx + 1];
  };

  // A value-taking flag must actually receive a non-empty value: without this
  // guard `--company --summary` would consume `--summary` as the company name,
  // and `--company ""` / `--company=` would filter to a company that does not
  // exist. Reject the missing, the next-is-a-flag, and the empty-string cases in
  // both the space-separated (`--company ""`) and equals (`--company=`) forms.
  for (let idx = 0; idx < args.length; idx += 1) {
    const flag = args[idx];
    if (VALUE_FLAGS.includes(flag) && (args[idx + 1] === undefined || args[idx + 1] === '' || args[idx + 1].startsWith('--'))) {
      console.error(`Error: ${flag} expects a value.`);
      console.error(USAGE);
      process.exit(1);
    }
    if (VALUE_FLAGS.some(valueFlag => flag === `${valueFlag}=`)) {
      console.error(`Error: ${flag.slice(0, -1)} expects a non-empty value.`);
      console.error(USAGE);
      process.exit(1);
    }
  }

  // --silence-window must be a positive integer, validated before anything
  // runs: a NaN silently falling back to the default hides the user's typo,
  // and a zero/negative window would label every application silent.
  const silenceWindowArg = valueOf('--silence-window');
  if (silenceWindowArg !== undefined && !/^[1-9]\d*$/.test(silenceWindowArg)) {
    console.error(`Error: --silence-window expects a positive integer number of days, got "${silenceWindowArg}"`);
    console.error(USAGE);
    process.exit(1);
  }

  return {
    summaryMode: args.includes('--summary'),
    selfTestMode: args.includes('--self-test'),
    company: valueOf('--company'),
    silenceWindowArg,
    includeStale: args.includes('--include-stale'),
    scanHistoryOverride: valueOf('--scan-history'),
    followupsOverride: valueOf('--followups'),
  };
}

// --- Default silence-window resolution ---
//
// templates/benchmarks.yml ships on main and a user install may also carry it
// (days_first_response.range_days[1] * 2). Try it, fall back to the hardcoded
// default. A missing file or any parse failure degrades silently to the default
// — this is a nice-to-have default source, never a hard dependency.
export function resolveDefaultSilenceWindow(rootDir = JOBBER) {
  try {
    const path = join(rootDir, 'templates/benchmarks.yml');
    if (!existsSync(path)) return DEFAULT_SILENCE_WINDOW_DAYS;
    const doc = yaml.load(readFileSync(path, 'utf-8'));
    const range = doc?.days_first_response?.range_days;
    const upper = Array.isArray(range) ? range[1] : undefined;
    if (typeof upper === 'number' && Number.isFinite(upper) && upper > 0) return upper * 2;
    return DEFAULT_SILENCE_WINDOW_DAYS;
  } catch {
    return DEFAULT_SILENCE_WINDOW_DAYS;
  }
}

// --- today() — injectable for deterministic tests ---
export function today() {
  return new Date(new Date().toISOString().split('T')[0]);
}

function resolveNow(now) {
  if (now instanceof Date) return now;
  if (typeof now === 'string') return parseDate(now) || today();
  return today();
}

// --- Source loaders (each returns {rows|clusters, loaded}; missing file -> empty + loaded:false) ---

export function loadTrackerRows(rootDir = JOBBER) {
  const path = resolveTrackerPath(rootDir);
  if (!existsSync(path)) return { rows: [], loaded: false };
  // T5: safe read — concurrent merge can leave a mid-write snapshot on Windows.
  const content = readTrackerSafe(path);
  const lines = content.split('\n');
  const colmap = resolveColumns(lines);
  const rows = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (row) rows.push(row);
  }
  return { rows, loaded: true };
}

export function loadFollowupRows(rootDir = JOBBER, overridePath) {
  const path = overridePath || join(rootDir, 'data/follow-ups.md');
  if (!existsSync(path)) return { rows: [], loaded: false };
  return { rows: parseFollowups(readFileSync(path, 'utf-8')), loaded: true };
}

export function loadRepostClusters(rootDir = JOBBER, overridePath) {
  const path = overridePath || join(rootDir, 'data/scan-history.tsv');
  if (!existsSync(path)) return { clusters: [], loaded: false };
  const rows = parseScanHistory(readFileSync(path, 'utf-8'));
  return { clusters: detectReposts(rows), loaded: true };
}

// External posting history (docs/FREEHIRE-INTEGRATION-PLAN.md Phase 4):
// scan-history cols 12-16 (0-based) carry facts a provider's source observed
// across every board it crawls — `source:id`, first-seen age, postings,
// concurrent postings, date-restated flag. Optional like every other source:
// a missing file, or a history with no such rows, degrades to loaded:false.
// Latest observation per external reference wins (first_seen is YYYY-MM-DD,
// so a string compare orders it). Keyed by normalizeCompany(raw company) —
// the same key buildCompanyCards groups the tracker by.
export function parseExternalHistory(content) {
  const latestByRef = new Map();
  for (const line of String(content || '').split('\n')) {
    const cols = line.split('\t');
    if (cols[0] === 'url' || cols.length < 14) continue;
    const ref = (cols[12] || '').trim();
    const age = (cols[13] || '').trim();
    if (!ref || !/^\d+$/.test(age)) continue;
    const date = (cols[1] || '').trim();
    const prev = latestByRef.get(ref);
    if (prev && prev.date >= date) continue;
    const int = (v) => (/^\d+$/.test((v || '').trim()) ? Number(v.trim()) : null);
    latestByRef.set(ref, {
      ref,
      source: ref.split(':')[0],
      date,
      company: (cols[4] || '').trim(),
      title: (cols[3] || '').trim(),
      ageDays: Number(age),
      repostCount: int(cols[14]),
      concurrentCount: int(cols[15]),
      fakeFreshness: (cols[16] || '').trim() === '1',
    });
  }
  const byKey = new Map();
  for (const obs of latestByRef.values()) {
    const key = normalizeCompany(obs.company);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(obs);
  }
  return byKey;
}

export function loadExternalHistory(rootDir = JOBBER, overridePath) {
  const path = overridePath || join(rootDir, 'data/scan-history.tsv');
  if (!existsSync(path)) return { byKey: new Map(), loaded: false };
  const byKey = parseExternalHistory(readFileSync(path, 'utf-8'));
  return { byKey, loaded: byKey.size > 0 };
}

// Facts-only summary of one company's external observations. Structural
// signals come from lib/posting-reality.mjs (a port of freehire's
// classifier) — reported as a count of postings where >= 2 independent
// signals fired, never as a label.
export function summarizeExternal(observations) {
  if (!Array.isArray(observations) || observations.length === 0) return { label: 'no-data' };
  const max = (field) => {
    const vals = observations.map(o => o[field]).filter(v => Number.isFinite(v));
    return vals.length ? Math.max(...vals) : null;
  };
  const sources = [...new Set(observations.map(o => o.source).filter(Boolean))].sort();
  return {
    label: 'observed',
    sources,
    postings: observations.length,
    maxRepostCount: max('repostCount'),
    maxConcurrentCount: max('concurrentCount'),
    oldestAgeDays: max('ageDays'),
    dateRestatedCount: observations.filter(o => o.fakeFreshness).length,
    convergedSignalPostings: observations.filter(o => classifyPostingReality({
      ageDays: o.ageDays, repostCount: o.repostCount, concurrentCount: o.concurrentCount,
    }).converged).length,
    asOf: observations.map(o => o.date).filter(Boolean).sort().pop() || null,
  };
}

// Dynamic-only dependency: funnel-velocity.mjs ships on main, but the
// applied-date/median helpers probed below are not part of its export surface.
// Loaded exclusively through a try/catch'd dynamic import so a missing (or
// differently-shaped) module never crashes this script. Every extraction
// below is guarded with typeof checks for the same reason — the module may be
// absent in a bare install, or present but without these optional helpers.
export async function loadStatusLogSource() {
  let mod = null;
  try {
    mod = await import('./funnel-velocity.mjs');
  } catch {
    return { loaded: false, appliedDateByNum: new Map(), medianResponseDays: null };
  }
  if (!mod || typeof mod !== 'object') {
    return { loaded: false, appliedDateByNum: new Map(), medianResponseDays: null };
  }

  // `loaded` reports whether this source can actually PRODUCE data, not merely
  // whether the import resolved. The merged funnel-velocity.mjs exports neither
  // optional helper, so when no usable helper is present the source is inert and
  // must report absent — otherwise callers treat empty enrichment as loaded.
  const hasAppliedHelper = typeof mod.getAppliedDateObservations === 'function';
  const hasMedianHelper = typeof mod.computeMedianResponseDays === 'function';
  if (!hasAppliedHelper && !hasMedianHelper) {
    return { loaded: false, appliedDateByNum: new Map(), medianResponseDays: null };
  }

  const appliedDateByNum = new Map();
  try {
    if (hasAppliedHelper) {
      const observations = mod.getAppliedDateObservations();
      if (Array.isArray(observations)) {
        for (const obs of observations) {
          if (obs && Number.isFinite(obs.num) && obs.appliedDate) {
            appliedDateByNum.set(obs.num, obs.appliedDate);
          }
        }
      }
    }
  } catch {
    // Defensive: an unexpected shape must not crash aggregation.
  }

  let medianResponseDays = null;
  try {
    if (hasMedianHelper) {
      const value = mod.computeMedianResponseDays();
      if (typeof value === 'number' && Number.isFinite(value)) medianResponseDays = value;
    }
  } catch {
    // Defensive: an unexpected shape must not crash aggregation.
  }

  return { loaded: true, appliedDateByNum, medianResponseDays };
}

// --- Follow-up counts joined by appNum ---
export function buildFollowupCountsByAppNum(followupRows) {
  const counts = new Map();
  for (const fu of Array.isArray(followupRows) ? followupRows : []) {
    if (!fu || !Number.isFinite(fu.appNum)) continue;
    counts.set(fu.appNum, (counts.get(fu.appNum) || 0) + 1);
  }
  return counts;
}

// --- Applied-date resolution (priority: status-log -> notes -> tracker date column) ---
export function resolveAppliedDate(row, statusLogAppliedByNum) {
  const fromLog = statusLogAppliedByNum instanceof Map ? statusLogAppliedByNum.get(row.num) : undefined;
  // Only let a status-log date take precedence when it actually parses —
  // otherwise one malformed optional observation would erase valid
  // notes/tracker evidence (computeResponsiveness skips unparsable dates).
  if (fromLog && parseDate(fromLog)) return { dateStr: fromLog, dateBasis: 'status-log' };

  const fromNotes = parseAppliedDate(row.notes);
  if (fromNotes) return { dateStr: fromNotes, dateBasis: 'notes' };

  return { dateStr: row.date, dateBasis: 'evaluation-date' };
}

// --- Responsiveness axis (pure) ---
//
// rows: tracker rows already scoped to one company.
// followupCountsByAppNum: Map<appNum, count> (global — join key is appNum, not company).
// opts: { now, silenceWindowDays, staleAfterDays, includeStale, statusLogAppliedByNum }
export function computeResponsiveness(rows, followupCountsByAppNum, opts = {}) {
  const now = resolveNow(opts.now);
  const silenceWindowDays = Number.isFinite(opts.silenceWindowDays) ? opts.silenceWindowDays : DEFAULT_SILENCE_WINDOW_DAYS;
  const staleAfterDays = Number.isFinite(opts.staleAfterDays) ? opts.staleAfterDays : DEFAULT_STALE_AFTER_DAYS;
  const includeStale = !!opts.includeStale;
  const counts = followupCountsByAppNum instanceof Map ? followupCountsByAppNum : new Map();
  const statusLogAppliedByNum = opts.statusLogAppliedByNum instanceof Map ? opts.statusLogAppliedByNum : null;

  const facts = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const normalized = normalizeStatus(String(row.status || ''));

    if (normalized === 'applied') {
      const { dateStr, dateBasis } = resolveAppliedDate(row, statusLogAppliedByNum);
      const appliedDate = parseDate(dateStr);
      if (!appliedDate) continue; // unusable date — no fact, no crash

      const silentDays = daysBetween(appliedDate, now);
      if (silentDays < silenceWindowDays) continue; // right-censored: pending, not silent

      const followupsSent = counts.get(row.num) || 0;
      facts.push({
        num: row.num,
        appliedDate: dateStr,
        status: row.status,
        silentDays,
        followupsSent,
        confidence: followupsSent >= 1 ? 'confirmed-by-followups' : 'unconfirmed',
        stale: silentDays > staleAfterDays,
        dateBasis,
        // Real set-status.mjs syntax (it rejects unknown flags, so the
        // instruction must only use flags that exist): the response date is
        // recorded through --note, which appends idempotently.
        clearInstruction: `if they actually responded, node set-status.mjs ${row.num} <state> --note "responded <date>" clears this`,
      });
    } else if (RESPONDED_STATUSES.has(normalized)) {
      // row.date is the EVALUATION date, not the date the company replied. Use
      // it only to age the fact for staleness, and expose it through the same
      // dateBasis convention the silent branch uses — never as a claimed
      // response/contact date.
      const evalDate = parseDate(row.date) ? row.date : undefined;
      const ageBasisDate = evalDate ? parseDate(evalDate) : null;
      const fact = {
        num: row.num,
        outcome: OUTCOME_LABELS[normalized] || row.status,
        stale: ageBasisDate ? daysBetween(ageBasisDate, now) > staleAfterDays : false,
      };
      if (evalDate) {
        fact.date = evalDate;
        fact.dateBasis = 'evaluation-date';
      }
      if (normalized === 'rejected') fact.note = 'a rejection is an answer';
      facts.push(fact);
    }
  }

  facts.sort((a, b) => a.num - b.num);

  const isSilent = f => 'silentDays' in f;
  const isResponded = f => 'outcome' in f;
  const activeFacts = includeStale ? facts : facts.filter(f => !f.stale);
  const hasSilent = activeFacts.some(isSilent);
  const hasResponded = activeFacts.some(isResponded);

  let label;
  if (hasSilent && hasResponded) label = 'mixed';
  else if (hasSilent) label = 'silent-on-you';
  else if (hasResponded) label = 'responded-before';
  else label = 'no-history';

  return {
    label,
    facts,
    medianResponseDays: Number.isFinite(opts.medianResponseDays) ? opts.medianResponseDays : null,
  };
}

// --- Posting-churn axis (pure) ---
export function computePostingChurn(clusters, scanHistoryLoaded, externalObservations = []) {
  const external = summarizeExternal(externalObservations);
  if (!scanHistoryLoaded) return { label: 'no-scan-data', clusters: [], external };
  const mapped = (Array.isArray(clusters) ? clusters : []).map(c => ({
    role: c.role,
    repostCount: c.repostCount,
    daysSpan: c.daysSpan,
    lastSeen: c.lastSeen,
  }));
  return { label: mapped.length > 0 ? 'reposts-detected' : 'none-detected', clusters: mapped, external };
}

// --- Full aggregation (pure — takes already-loaded sources) ---
//
// sources: {
//   trackerRows, followupRows, repostClusters,
//   sourcesLoaded: { tracker, followups, scanHistory, statusLog },
//   statusLogAppliedByNum, medianResponseDays,
// }
// opts: { now, silenceWindowDays, staleAfterDays, includeStale }
export function buildCompanyCards(sources, opts = {}) {
  const trackerRows = Array.isArray(sources.trackerRows) ? sources.trackerRows : [];
  const followupRows = Array.isArray(sources.followupRows) ? sources.followupRows : [];
  const repostClusters = Array.isArray(sources.repostClusters) ? sources.repostClusters : [];
  const sourcesLoaded = sources.sourcesLoaded || { tracker: false, followups: false, scanHistory: false, statusLog: false };

  const silenceWindowDays = Number.isFinite(opts.silenceWindowDays) ? opts.silenceWindowDays : DEFAULT_SILENCE_WINDOW_DAYS;
  const staleAfterDays = Number.isFinite(opts.staleAfterDays) ? opts.staleAfterDays : DEFAULT_STALE_AFTER_DAYS;

  let unjoinable = 0;

  // Group tracker rows by normalized company key.
  const trackerByKey = new Map();
  for (const row of trackerRows) {
    const key = normalizeCompany(String(row?.company || ''));
    if (!key) { unjoinable += 1; continue; }
    if (!trackerByKey.has(key)) trackerByKey.set(key, { company: row.company, rows: [] });
    trackerByKey.get(key).rows.push(row);
  }

  // Follow-ups without a resolvable company key still count towards
  // dataQuality (they contribute to the join universe even though counts are
  // joined by appNum, not company).
  for (const fu of followupRows) {
    const key = normalizeCompany(String(fu?.company || ''));
    if (!key) unjoinable += 1;
  }

  // Group repost clusters by normalized company key (re-key raw cluster strings).
  const clustersByKey = new Map();
  for (const cluster of repostClusters) {
    const key = normalizeCompany(String(cluster?.company || ''));
    if (!key) { unjoinable += 1; continue; }
    if (!clustersByKey.has(key)) clustersByKey.set(key, { company: cluster.company, clusters: [] });
    clustersByKey.get(key).clusters.push(cluster);
  }

  const followupCountsByAppNum = buildFollowupCountsByAppNum(followupRows);

  const keys = new Set([...trackerByKey.keys(), ...clustersByKey.keys()]);

  const cards = [];
  const hygieneAgedApplied = [];

  for (const key of keys) {
    const trackerGroup = trackerByKey.get(key);
    const clusterGroup = clustersByKey.get(key);
    const companyName = trackerGroup?.company || clusterGroup?.company || key;

    const responsiveness = computeResponsiveness(trackerGroup?.rows || [], followupCountsByAppNum, {
      now: opts.now,
      silenceWindowDays,
      staleAfterDays,
      includeStale: opts.includeStale,
      statusLogAppliedByNum: sources.statusLogAppliedByNum,
      medianResponseDays: sources.medianResponseDays,
    });

    // shortcut: external facts attach only to companies that already have a
    // card (tracker row or repost cluster) — a freehire scan touches far more
    // companies than the user tracks; add them as cards if lookups need it.
    const externalObs = sources.externalHistory instanceof Map ? sources.externalHistory.get(key) || [] : [];
    const postingChurn = computePostingChurn(clusterGroup?.clusters || [], sourcesLoaded.scanHistory, externalObs);

    const hasAnySilent = responsiveness.facts.some(f => 'silentDays' in f);
    const explanations = hasAnySilent ? [EXPLANATION_LINE] : [];

    for (const f of responsiveness.facts) {
      if ('silentDays' in f) {
        hygieneAgedApplied.push({ num: f.num, company: companyName, silentDays: f.silentDays });
      }
    }

    cards.push({ company: companyName, key, responsiveness, postingChurn, explanations });
  }

  cards.sort((a, b) => compareCompany(a.company, b.company));
  hygieneAgedApplied.sort((a, b) => b.silentDays - a.silentDays);

  return {
    metadata: {
      silenceWindowDays,
      staleAfterDays,
      companies: cards.length,
      sources: sourcesLoaded,
    },
    hygiene: { agedApplied: hygieneAgedApplied },
    companies: cards,
    dataQuality: { unjoinable },
  };
}

// --- Single-company lookup ---
export function getCompanyCard(result, companyName) {
  const key = normalizeCompany(String(companyName || ''));
  const found = result.companies.find(c => c.key === key);
  if (found) return found;

  const scanHistoryLoaded = !!result.metadata?.sources?.scanHistory;
  return {
    company: companyName,
    key,
    responsiveness: { label: 'no-history', facts: [] },
    postingChurn: { label: scanHistoryLoaded ? 'none-detected' : 'no-scan-data', clusters: [], external: { label: 'no-data' } },
    explanations: [],
  };
}

// One facts-only line for the external posting-history summary, or null.
export function renderExternalLine(external) {
  if (!external || external.label !== 'observed') return null;
  const parts = [`${external.postings} posting${external.postings === 1 ? '' : 's'} observed`];
  if (external.maxRepostCount !== null) parts.push(`up to ${external.maxRepostCount} postings of one role`);
  if (external.maxConcurrentCount !== null) parts.push(`up to ${external.maxConcurrentCount} open at once`);
  if (external.oldestAgeDays !== null) parts.push(`oldest first seen ${external.oldestAgeDays}d before`);
  if (external.dateRestatedCount > 0) parts.push(`${external.dateRestatedCount} with a restated posting date`);
  if (external.convergedSignalPostings > 0) parts.push(`${external.convergedSignalPostings} with 2+ structural signals`);
  return `external (${external.sources.join(', ')}, as of ${external.asOf}): ${parts.join(', ')}`;
}

// --- Summary rendering (pure) ---
const LABEL_ORDER = { 'silent-on-you': 0, mixed: 1, 'responded-before': 2, 'no-history': 3 };

export function renderSummary(result) {
  const lines = [];
  lines.push('');
  lines.push('='.repeat(78));
  lines.push('  Company History — Jobber');
  lines.push(`  companies: ${result.companies.length} | silence window: ${result.metadata.silenceWindowDays}d`);
  lines.push('='.repeat(78));
  lines.push('');

  const aged = result.hygiene?.agedApplied || [];
  if (aged.length > 0) {
    lines.push(`  ${aged.length} aged-Applied row(s) look silent — confirm real or update (node set-status.mjs <num> <state> --note "responded <date>").`);
    lines.push('');
  }

  lines.push('  silence window: ' + result.metadata.silenceWindowDays + 'd — slow to reply is common; silence within the window is expected.');
  lines.push('');

  const sorted = [...result.companies].sort((a, b) => {
    const rank = (LABEL_ORDER[a.responsiveness.label] ?? 9) - (LABEL_ORDER[b.responsiveness.label] ?? 9);
    return rank !== 0 ? rank : compareCompany(a.company, b.company);
  });

  if (sorted.length === 0) {
    lines.push('  No company evidence available (no tracker, follow-up, or scan-history data found).');
    lines.push('');
  }

  for (const card of sorted) {
    lines.push(`  ${card.company} [${card.responsiveness.label}] — postings: ${card.postingChurn.label}`);
    for (const f of card.responsiveness.facts) {
      if ('silentDays' in f) {
        const staleTag = f.stale ? ' (stale)' : '';
        lines.push(`      #${f.num} silent ${f.silentDays}d since ${f.appliedDate} — ${f.followupsSent} follow-up(s), ${f.confidence}${staleTag}`);
      } else {
        const note = f.note ? ` (${f.note})` : '';
        lines.push(`      #${f.num} ${f.outcome}${f.date ? ` (evaluated ${f.date})` : ''}${note}`);
      }
    }
    for (const c of card.postingChurn.clusters) {
      lines.push(`      repost: "${c.role}" seen ${c.repostCount}x over ${c.daysSpan}d, last ${c.lastSeen}`);
    }
    const externalLine = renderExternalLine(card.postingChurn.external);
    if (externalLine) lines.push(`      ${externalLine}`);
    if (card.explanations.length > 0) {
      lines.push(`      note: ${card.explanations[0]}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

// --- Self-test ---
async function runSelfTest() {
  let pass = 0;
  let fail = 0;
  const check = (cond, label) => {
    if (cond) { pass += 1; } else { fail += 1; console.error(`  FAIL: ${label}`); }
  };

  const NOW = new Date('2026-07-09T00:00:00Z');
  const row = (num, company, status, date, notes = '') => ({ num, date, company, role: 'Engineer', score: '4/5', status, pdf: '✅', report: `reports/${num}.md`, notes });

  // --- join fixtures: case/punct variants meet under one key; "" excluded -> unjoinable ---
  {
    const rows = [
      row(1, 'Acme Inc.', 'Applied', '2026-01-01'),
      row(2, 'ACME, INC', 'Applied', '2026-01-02'),
      row(3, ' - ', 'Applied', '2026-01-03'), // normalizeCompany -> "" (no letter or digit in any script)
      row(4, '株式会社', 'Applied', '2026-01-04'), // non-Latin names keep a real key and get their own card
    ];
    const result = buildCompanyCards(
      { trackerRows: rows, followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    const acme = result.companies.filter((c) => c.responsiveness.facts.length === 2);
    check(acme.length === 1, 'case/punct company variants join under one key');
    check(result.companies.length === 2, 'a non-Latin company gets its own card instead of vanishing');
    check(result.dataQuality.unjoinable === 1, 'empty-key company (no letter or digit at all) is excluded and counted as unjoinable');
  }

  // --- label goldens ---
  {
    // silent-on-you: one Applied row well past the window, nothing else.
    const silentOnly = buildCompanyCards(
      { trackerRows: [row(10, 'SilentCo', 'Applied', '2026-05-01')], followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    check(silentOnly.companies[0].responsiveness.label === 'silent-on-you', 'silent-only fixture labels silent-on-you');

    // responded-before: a Rejected row only.
    const respondedOnly = buildCompanyCards(
      { trackerRows: [row(11, 'RespondedCo', 'Rejected', '2026-06-01')], followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    check(respondedOnly.companies[0].responsiveness.label === 'responded-before', 'responded-only fixture labels responded-before');

    // mixed: one silent-old Applied row + one later Rejected row (different app).
    const mixed = buildCompanyCards(
      {
        trackerRows: [
          row(12, 'MixedCo', 'Applied', '2026-05-01'),
          row(13, 'MixedCo', 'Rejected', '2026-06-20'),
        ],
        followupRows: [], repostClusters: [],
        sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false },
      },
      { now: NOW, silenceWindowDays: 28 },
    );
    check(mixed.companies[0].responsiveness.label === 'mixed', 'silent-old + responded-later fixture labels mixed (both retained in facts)');
    check(mixed.companies[0].responsiveness.facts.length === 2, 'mixed card retains both the silent and the responded fact');

    // no-history: an Evaluated row only (never applied, never responded).
    const noHistory = buildCompanyCards(
      { trackerRows: [row(14, 'NoHistoryCo', 'Evaluated', '2026-06-01')], followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    check(noHistory.companies[0].responsiveness.label === 'no-history', 'Evaluated-only fixture labels no-history');
    check(noHistory.companies[0].responsiveness.facts.length === 0, 'no-history card carries no facts');
  }

  // --- right-censoring: Applied row younger than window -> pending, not silent ---
  {
    const pending = buildCompanyCards(
      { trackerRows: [row(20, 'PendingCo', 'Applied', '2026-07-05')], followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    check(pending.companies[0].responsiveness.facts.length === 0, 'Applied row younger than the window produces no fact (pending, right-censored)');
    check(pending.companies[0].responsiveness.label === 'no-history', 'a lone pending row labels no-history, not silent-on-you');
  }

  // --- rejection-is-an-answer ---
  {
    const rejected = computeResponsiveness([row(30, 'RejCo', 'Rejected', '2026-06-01')], new Map(), { now: NOW, silenceWindowDays: 28 });
    check(rejected.facts.length === 1 && rejected.facts[0].outcome === 'Rejected', 'Rejected row produces a responded fact with outcome Rejected');
    check(rejected.facts[0].note === 'a rejection is an answer', 'Rejected fact carries the rejection-is-an-answer note');
  }

  // --- pin-line exclusion (parseFollowups already handles this; assert via fixture) ---
  {
    const followupsMd = [
      '| # | App# | Date | Company | Role | Channel | Contact | Notes |',
      '|---|------|------|---------|------|---------|---------|-------|',
      '| 1 | 40 | 2026-06-01 | PinCo | Engineer | Email | jane@pinco.com | first nudge |',
      '- next #40 2026-07-15 (set 2026-07-01)',
    ].join('\n');
    const followupRows = parseFollowups(followupsMd);
    check(followupRows.length === 1, 'pin-directive line is not parsed as a sent follow-up row');
    check(followupRows[0].appNum === 40, 'the one real follow-up row parses with the expected appNum');
  }

  // --- confidence-not-label: same label, different confidence ---
  {
    const followupRows = [
      { num: 1, appNum: 50, date: '2026-06-01', company: 'ConfA', role: 'x', channel: 'Email', contact: 'a@a.com', notes: '' },
      { num: 2, appNum: 50, date: '2026-06-08', company: 'ConfA', role: 'x', channel: 'Email', contact: 'a@a.com', notes: '' },
    ];
    const result = buildCompanyCards(
      {
        trackerRows: [row(50, 'ConfA', 'Applied', '2026-05-01'), row(51, 'ConfB', 'Applied', '2026-05-01')],
        followupRows, repostClusters: [],
        sourcesLoaded: { tracker: true, followups: true, scanHistory: false, statusLog: false },
      },
      { now: NOW, silenceWindowDays: 28 },
    );
    const confA = getCompanyCard(result, 'ConfA');
    const confB = getCompanyCard(result, 'ConfB');
    check(confA.responsiveness.label === 'silent-on-you' && confB.responsiveness.label === 'silent-on-you', 'both rows share the silent-on-you label regardless of follow-up count');
    check(confA.responsiveness.facts[0].confidence === 'confirmed-by-followups', '2 follow-ups sent -> confirmed-by-followups');
    check(confB.responsiveness.facts[0].confidence === 'unconfirmed', '0 follow-ups sent -> unconfirmed');
  }

  // --- stale: fact >365d old excluded from label by default; --include-stale includes ---
  {
    const staleRows = [row(60, 'StaleCo', 'Applied', '2025-01-01')]; // ~554 days before NOW
    const defaultResult = computeResponsiveness(staleRows, new Map(), { now: NOW, silenceWindowDays: 28 });
    check(defaultResult.facts[0].stale === true, 'a >365d-old Applied row is flagged stale');
    check(defaultResult.label === 'no-history', 'a stale-only fact is excluded from label computation by default');

    const includeStaleResult = computeResponsiveness(staleRows, new Map(), { now: NOW, silenceWindowDays: 28, includeStale: true });
    check(includeStaleResult.label === 'silent-on-you', '--include-stale includes the stale fact in label computation');
  }

  // --- absent-file degradation: each source absent -> false, no crash, other axes still work ---
  {
    const bogusRoot = join(JOBBER, '__does-not-exist__');
    const tracker = loadTrackerRows(bogusRoot);
    check(tracker.loaded === false && tracker.rows.length === 0, 'loadTrackerRows against a nonexistent root degrades gracefully');

    const followups = loadFollowupRows(bogusRoot);
    check(followups.loaded === false && followups.rows.length === 0, 'loadFollowupRows against a nonexistent root degrades gracefully');

    const scanHistory = loadRepostClusters(bogusRoot);
    check(scanHistory.loaded === false && scanHistory.clusters.length === 0, 'loadRepostClusters against a nonexistent root degrades gracefully');

    const result = buildCompanyCards(
      {
        trackerRows: [row(70, 'AloneCo', 'Applied', '2026-05-01')],
        followupRows: [], repostClusters: [],
        sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false },
      },
      { now: NOW, silenceWindowDays: 28 },
    );
    check(result.companies[0].responsiveness.label === 'silent-on-you', 'responsiveness axis still computes when other sources are absent');
    check(result.companies[0].postingChurn.label === 'no-scan-data', 'churn axis reports no-scan-data when scan-history is absent');
  }

  // --- funnel-velocity loader is honestly inert against the merged module ---
  {
    // The merged funnel-velocity.mjs imports fine but exports neither optional
    // helper (getAppliedDateObservations / computeMedianResponseDays), so the
    // loader must report the statusLog source ABSENT — no applied-date
    // observations, null median — rather than claiming loaded just because the
    // import resolved. Assert the ACTUAL loader result against the real module.
    const statusLog = await loadStatusLogSource();
    check(statusLog.loaded === false, 'loadStatusLogSource reports statusLog absent when the merged module exports no usable helper');
    check(statusLog.appliedDateByNum instanceof Map && statusLog.appliedDateByNum.size === 0, 'loadStatusLogSource yields an empty appliedDateByNum against the merged module');
    check(statusLog.medianResponseDays === null, 'loadStatusLogSource yields null medianResponseDays against the merged module');

    // Downstream contract: computeResponsiveness surfaces a null median when the
    // loader supplied none.
    const result = computeResponsiveness([row(80, 'NoStatusLogCo', 'Applied', '2026-05-01')], new Map(), { now: NOW, silenceWindowDays: 28 });
    check(result.medianResponseDays === null, 'medianResponseDays is null when not supplied (statusLog absent)');
  }

  // --- --company lookup: known company returns card; unknown returns no-history shape ---
  {
    const result = buildCompanyCards(
      { trackerRows: [row(90, 'KnownCo', 'Rejected', '2026-06-01')], followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    const known = getCompanyCard(result, 'KnownCo');
    check(known.responsiveness.label === 'responded-before', 'known company lookup returns its real card');

    const unknown = getCompanyCard(result, 'NeverHeardOfThemCo');
    check(unknown.responsiveness.label === 'no-history' && unknown.responsiveness.facts.length === 0, 'unknown company lookup returns the minimal no-history shape');
    check(unknown.postingChurn.label === 'no-scan-data', 'unknown company lookup reports no-scan-data churn when scan-history never loaded');
  }

  // --- distribution-sanity: 5 companies, not everything is silent-on-you ---
  {
    const rows = [
      row(100, 'RespondedA', 'Rejected', '2026-06-01'),
      row(101, 'RespondedB', 'Interview', '2026-06-10'),
      row(102, 'SilentC', 'Applied', '2026-05-01'),
      row(103, 'PendingOnlyD', 'Applied', '2026-07-05'),
      row(104, 'NoHistoryE', 'Evaluated', '2026-06-01'),
    ];
    const result = buildCompanyCards(
      { trackerRows: rows, followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    const labels = result.companies.map(c => c.responsiveness.label);
    check(labels.filter(l => l === 'responded-before').length === 2, 'distribution fixture: 2 companies responded-before');
    check(labels.filter(l => l === 'silent-on-you').length === 1, 'distribution fixture: 1 company silent-on-you');
    check(labels.filter(l => l === 'no-history').length === 2, 'distribution fixture: 2 companies no-history (pending-only + evaluated-only)');
    check(!labels.every(l => l === 'silent-on-you'), 'distribution fixture: NOT everything is silent-on-you');
  }

  // --- vocabulary assertions ---
  {
    const rows = [row(110, 'VocabCo', 'Applied', '2026-01-01')];
    const result = buildCompanyCards(
      { trackerRows: rows, followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: false, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    const output = renderSummary(result);
    check(!/risk/i.test(output), 'rendered summary never contains the word "risk"');
    check(!/ghost/i.test(output), 'rendered summary never contains the word "ghost"');
  }

  // --- every silent fact has date + clearInstruction containing "set-status" ---
  {
    const result = computeResponsiveness([row(120, 'ClearCo', 'Applied', '2026-01-01')], new Map(), { now: NOW, silenceWindowDays: 28 });
    const fact = result.facts[0];
    check(!!fact.appliedDate, 'silent fact carries an appliedDate');
    check(typeof fact.clearInstruction === 'string' && fact.clearInstruction.includes('set-status'), 'silent fact clearInstruction references set-status.mjs');
  }

  // --- external posting history (scan-history cols 12-16) ---
  {
    const pad = (cells) => cells.join('\t');
    const tsv = [
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at\ttrust_score\ttrust_flags\tnormalized_company\texternal_ref\text_age_days\text_repost_count\text_concurrent_count\text_fake_freshness',
      pad(['https://x/1', '2026-09-01', 'freehire', 'SRE', 'ExtCo', 'added', '', '', '', '', '', 'extco', 'freehire:sre-extco-1', '40', '2', '1', '']),
      pad(['https://x/1', '2026-10-01', 'freehire', 'SRE', 'ExtCo', 'added', '', '', '', '', '', 'extco', 'freehire:sre-extco-1', '120', '6', '2', '1']),
      pad(['https://x/2', '2026-10-01', 'freehire', 'Data Eng', 'ExtCo', 'added', '', '', '', '', '', 'extco', 'freehire:de-extco-2', '5', '1', '1', '']),
      pad(['https://x/3', '2026-10-01', 'greenhouse', 'PM', 'ExtCo', 'added', '', '', '', '', '', 'extco']), // legacy 12-col row
      pad(['https://x/4', '2026-10-01', 'freehire', 'QA', 'ExtCo', 'added', '', '', '', '', '', 'extco', 'freehire:qa-4', 'abc', '', '', '']), // bad age
    ].join('\n');
    const byKey = parseExternalHistory(tsv);
    const obs = byKey.get(normalizeCompany('ExtCo')) || [];
    check(obs.length === 2, 'external history: latest row per external_ref kept, legacy and malformed rows skipped');
    check(obs.find(o => o.ref === 'freehire:sre-extco-1')?.ageDays === 120, 'external history: the newer observation of a ref wins');

    const result = buildCompanyCards(
      {
        trackerRows: [row(130, 'ExtCo', 'Applied', '2026-07-01')], followupRows: [], repostClusters: [],
        sourcesLoaded: { tracker: true, followups: false, scanHistory: true, statusLog: false, externalHistory: true },
        externalHistory: byKey,
      },
      { now: NOW, silenceWindowDays: 28 },
    );
    const ext = result.companies[0].postingChurn.external;
    check(ext.label === 'observed' && ext.postings === 2 && ext.maxRepostCount === 6 && ext.maxConcurrentCount === 2
      && ext.oldestAgeDays === 120 && ext.dateRestatedCount === 1 && ext.asOf === '2026-10-01',
      'external summary reports counts, oldest age, restated dates and as-of date');
    check(ext.convergedSignalPostings === 1, 'external summary counts postings where 2+ structural signals fired (old + reposted)');
    const summary = renderSummary(result);
    check(/external \(freehire, as of 2026-10-01\): 2 postings observed/.test(summary), 'summary renders the external facts line');
    check(!/risk|ghost|evergreen/i.test(summary), 'external facts line carries no verdict word');

    const noExt = buildCompanyCards(
      { trackerRows: [row(131, 'PlainCo', 'Applied', '2026-07-01')], followupRows: [], repostClusters: [], sourcesLoaded: { tracker: true, followups: false, scanHistory: true, statusLog: false } },
      { now: NOW, silenceWindowDays: 28 },
    );
    check(noExt.companies[0].postingChurn.external.label === 'no-data', 'no external history -> external label no-data, other axes unchanged');
    check(loadExternalHistory(join(JOBBER, '__does-not-exist__')).loaded === false, 'loadExternalHistory degrades gracefully on a missing file');
  }

  console.log(`\n  company-history self-test: ${pass} passed, ${fail} failed\n`);
  process.exit(fail > 0 ? 1 : 0);
}

// --- Run (CLI only; guarded so the module is safely importable for tests) ---
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { summaryMode, selfTestMode, company, silenceWindowArg, includeStale, scanHistoryOverride, followupsOverride } =
    parseArgs(process.argv);

  if (selfTestMode) {
    runSelfTest().catch(err => {
      console.error(`company-history.mjs: self-test error: ${err?.message || err}`);
      process.exit(1);
    });
  } else {
    const run = async () => {
      const tracker = loadTrackerRows(JOBBER);
      const followups = loadFollowupRows(JOBBER, followupsOverride);
      const scanHistory = loadRepostClusters(JOBBER, scanHistoryOverride);
      const externalHistory = loadExternalHistory(JOBBER, scanHistoryOverride);
      const statusLog = await loadStatusLogSource();

      // parseArgs already validated the flag as a positive integer.
      const silenceWindowDays = silenceWindowArg !== undefined
        ? parseInt(silenceWindowArg, 10)
        : resolveDefaultSilenceWindow(JOBBER);

      const result = buildCompanyCards(
        {
          trackerRows: tracker.rows,
          followupRows: followups.rows,
          repostClusters: scanHistory.clusters,
          sourcesLoaded: {
            tracker: tracker.loaded,
            followups: followups.loaded,
            scanHistory: scanHistory.loaded,
            statusLog: statusLog.loaded,
            externalHistory: externalHistory.loaded,
          },
          externalHistory: externalHistory.byKey,
          statusLogAppliedByNum: statusLog.appliedDateByNum,
          medianResponseDays: statusLog.medianResponseDays,
        },
        { silenceWindowDays, includeStale },
      );

      if (company) {
        console.log(JSON.stringify(getCompanyCard(result, company), null, 2));
        return;
      }

      if (summaryMode) {
        console.log(renderSummary(result));
      } else {
        console.log(JSON.stringify(result, null, 2));
      }
    };

    run().catch(err => {
      console.error(`company-history.mjs: unexpected error: ${err?.message || err}`);
      process.exit(1);
    });
  }
}
