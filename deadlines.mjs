#!/usr/bin/env node
/**
 * deadlines.mjs — which roles close soon, and which have already closed.
 *
 * Reads two places, with no tokens and (without --expire) no network:
 *   - pending rows of data/pipeline.md that carry `closes: YYYY-MM-DD`
 *   - tracker rows still `Evaluated` whose report has `closing_date` in its Machine Summary,
 *     or else whose inbox row (same URL, also when processed) carries `closes:`
 *
 * Run: node deadlines.mjs             (JSON to stdout)
 *      node deadlines.mjs --summary   (readable list)
 *      node deadlines.mjs --days 14   (what counts as soon; default 7)
 *      node deadlines.mjs --expire    (also move pending inbox rows that have closed to Processed)
 *
 * --expire loads the page of each closed row first, because employers extend deadlines: a row
 * whose page is still open, or could not be checked, stays pending. It never touches the tracker: closed tracker rows are only listed, the user decides.
 */

import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { closingDay, daysLeft, isPast, localToday } from './lib/closing-date.mjs';
import { closesSegment, markExpired, parseInbox } from './lib/pipeline-inbox.mjs';
import { parseReportSummary } from './lib/report-schema.mjs';
import { parseTrackerRow, resolveColumns } from './tracker-parse.mjs';
import { loadCanonicalStates, readTrackerSafe, resolveCanonicalState, resolveTrackerPath } from './tracker-utils.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DAYS = 7;

/** @param {string[]} cols */
const rowClosingDay = (cols) => closingDay(closesSegment(cols).replace(/^closes:/i, ''));

function inboxItems(rows) {
  return rows.filter((r) => r.state === 'pending').map((r) => {
    const label = /^closes:/i;
    const [, company = '', role = ''] = r.cols.filter((c) => !label.test(c)); // a bare URL row has neither
    return { company, role, url: r.url, raw: r.raw, closes: rowClosingDay(r.cols) };
  });
}

function trackerItems(root, rows) {
  const trackerPath = resolveTrackerPath(root);
  if (!existsSync(trackerPath)) return [];
  const lines = readTrackerSafe(trackerPath).split(/\r?\n/);
  const colmap = resolveColumns(lines);
  const states = loadCanonicalStates(join(ROOT, 'templates/states.yml'));
  const inboxDates = new Map(rows.filter((r) => r.url).map((r) => [r.url, rowClosingDay(r.cols)]).filter(([, day]) => day));
  const items = [];
  for (const row of lines.map((l) => parseTrackerRow(l, colmap))) {
    if (!row || resolveCanonicalState(row.status, states) !== 'Evaluated') continue;
    const link = /\]\(([^)]+)\)/.exec(row.report || '')?.[1];
    // Links are relative to the tracker's folder; older ones are relative to the root.
    const report = link && [join(dirname(trackerPath), link), join(root, link)].find((p) => existsSync(p));
    if (!report) continue;
    const text = readFileSync(report, 'utf-8').replace(/\r\n/g, '\n');
    const url = /^\*\*URL:\*\*.*?(https?:\/\/[^\s<>()[\]]+)/m.exec(text)?.[1];
    const closes = closingDay(parseReportSummary(text)?.closing_date) || inboxDates.get(url) || '';
    items.push({ num: row.num, company: row.company, role: row.role, closes });
  }
  return items;
}

/** Split items into closing soon and past; an item with no date, or one further away, is in neither. */
export function bucket(items, today, days = DEFAULT_DAYS) {
  const dated = items.filter((i) => i.closes)
    .map((i) => ({ ...i, daysLeft: daysLeft(i.closes, today) }))
    .sort((a, b) => a.daysLeft - b.daysLeft);
  return {
    soon: dated.filter((i) => !isPast(i.closes, today) && i.daysLeft <= days),
    past: dated.filter((i) => isPast(i.closes, today)),
  };
}

/**
 * Load each posting: 'open', 'closed', or 'unknown' when the page could not be read.
 * @param {string[]} urls
 * @returns {Promise<Map<string, 'open'|'closed'|'unknown'>>}
 */
async function checkPages(urls) {
  const { checkLivenessViaApi } = await import('./liveness-api.mjs');
  const { checkUrlLivenessWithFallback, newLivenessPage } = await import('./liveness-browser.mjs');
  const states = new Map();
  let browser, page;
  try {
    for (const url of new Set(urls)) { // one at a time: project rule, never Playwright in parallel
      try {
        let res = await checkLivenessViaApi(url);
        if (!res) {
          browser ??= await (await import('playwright')).chromium.launch({ headless: true });
          page ??= await newLivenessPage(browser);
          res = await checkUrlLivenessWithFallback(page, url);
        }
        // A page that loads without an apply control is only "uncertain" by itself; with a past date it is closed.
        states.set(url, res.result === 'active' ? 'open' : res.result === 'expired' || res.code === 'no_apply_control' ? 'closed' : 'unknown');
      } catch {
        states.set(url, 'unknown');
      }
    }
  } finally {
    await browser?.close();
  }
  return states;
}

export async function run({ root = ROOT, today = localToday(), days = DEFAULT_DAYS, expire = false, check = checkPages } = {}) {
  const pipelinePath = join(root, 'data/pipeline.md');
  const rows = existsSync(pipelinePath) ? parseInbox(readFileSync(pipelinePath, 'utf-8')) : [];
  const result = { today, days, inbox: bucket(inboxItems(rows), today, days), tracker: bucket(trackerItems(root, rows), today, days) };
  if (expire && result.inbox.past.length) {
    const pages = await check(result.inbox.past.map((i) => i.url).filter(Boolean));
    for (const item of result.inbox.past) {
      item.page = item.url ? pages.get(item.url) ?? 'unknown' : 'none'; // a local: row has no page, so its date decides
      item.expired = (item.page === 'closed' || item.page === 'none')
        && (await markExpired(pipelinePath, item.raw, `closing date ${item.closes}`)).changed;
    }
  }
  return result;
}

function when(n) {
  if (n < 0) return n === -1 ? 'closed yesterday' : `closed ${-n} days ago`;
  return n === 0 ? 'closes today' : n === 1 ? 'closes tomorrow' : `closes in ${n} days`;
}

const PAGE_NOTE = { open: '  (kept: the page is still open, so correct its closes: date)', unknown: '  (kept: the page could not be checked)' };

function summary({ days, inbox, tracker }) {
  const line = (i) => `  ${i.closes}  ${when(i.daysLeft)}  ${i.num ? `#${i.num} ` : ''}${i.company || i.url} — ${i.role || '?'}${i.expired ? '  (moved to Processed)' : PAGE_NOTE[i.page] ?? ''}`;
  const block = (title, items) => (items.length ? `${title}\n${items.map(line).join('\n')}\n` : '');
  return [
    block(`Evaluated, not applied, closing within ${days} days:`, tracker.soon),
    block(`Inbox, closing within ${days} days:`, inbox.soon),
    block('Evaluated, but already closed (discard with set-status.mjs if you agree):', tracker.past),
    block('Inbox, already closed:', inbox.past),
  ].filter(Boolean).join('\n') || `No known closing date within ${days} days.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--days');
  const days = at < 0 ? DEFAULT_DAYS : /^\d+$/.test(args[at + 1] ?? '') ? Number(args[at + 1]) : NaN;
  if (Number.isNaN(days)) {
    console.error('Usage: node deadlines.mjs [--summary] [--days N] [--expire]');
    process.exit(1);
  }
  const result = await run({ days, expire: args.includes('--expire') });
  console.log(args.includes('--summary') ? summary(result) : JSON.stringify(result, null, 2));
}
