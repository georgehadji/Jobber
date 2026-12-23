#!/usr/bin/env node
/**
 * deadlines.mjs — which roles close soon, and which have already closed.
 *
 * Reads two places, with no network and no tokens:
 *   - pending rows of data/pipeline.md that carry `closes: YYYY-MM-DD`
 *   - tracker rows still `Evaluated` whose report has `closing_date` in its Machine Summary
 *
 * Run: node deadlines.mjs             (JSON to stdout)
 *      node deadlines.mjs --summary   (readable list)
 *      node deadlines.mjs --days 14   (what counts as soon; default 7)
 *      node deadlines.mjs --expire    (also move pending inbox rows that have closed to Processed)
 *
 * --expire never touches the tracker: closed tracker rows are only listed, the user decides.
 */

import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { closingDay, daysLeft, isPast, localToday } from './lib/closing-date.mjs';
import { markExpired, parseInbox } from './lib/pipeline-inbox.mjs';
import { parseReportSummary } from './lib/report-schema.mjs';
import { parseTrackerRow, resolveColumns } from './tracker-parse.mjs';
import { loadCanonicalStates, readTrackerSafe, resolveCanonicalState, resolveTrackerPath } from './tracker-utils.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DAYS = 7;

function inboxItems(pipelinePath) {
  if (!existsSync(pipelinePath)) return [];
  return parseInbox(readFileSync(pipelinePath, 'utf-8')).filter((r) => r.state === 'pending').map((r) => {
    const label = /^closes:/i;
    const [, company = '', role = ''] = r.cols.filter((c) => !label.test(c)); // a bare URL row has neither
    return { company, role, url: r.url, closes: closingDay(r.cols.findLast((c) => label.test(c))?.replace(label, '')) };
  });
}

function trackerItems(root) {
  const trackerPath = resolveTrackerPath(root);
  if (!existsSync(trackerPath)) return [];
  const lines = readTrackerSafe(trackerPath).split(/\r?\n/);
  const colmap = resolveColumns(lines);
  const states = loadCanonicalStates(join(ROOT, 'templates/states.yml'));
  const items = [];
  for (const row of lines.map((l) => parseTrackerRow(l, colmap))) {
    if (!row || resolveCanonicalState(row.status, states) !== 'Evaluated') continue;
    const link = /\]\(([^)]+)\)/.exec(row.report || '')?.[1];
    // Links are relative to the tracker's folder; older ones are relative to the root.
    const report = link && [join(dirname(trackerPath), link), join(root, link)].find((p) => existsSync(p));
    if (!report) continue;
    const closes = closingDay(parseReportSummary(readFileSync(report, 'utf-8').replace(/\r\n/g, '\n'))?.closing_date);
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

export async function run({ root = ROOT, today = localToday(), days = DEFAULT_DAYS, expire = false } = {}) {
  const pipelinePath = join(root, 'data/pipeline.md');
  const result = { today, days, inbox: bucket(inboxItems(pipelinePath), today, days), tracker: bucket(trackerItems(root), today, days) };
  if (expire) {
    for (const item of result.inbox.past) {
      item.expired = (await markExpired(pipelinePath, item.url, `closing date ${item.closes}`)).changed;
    }
  }
  return result;
}

function when(n) {
  if (n < 0) return n === -1 ? 'closed yesterday' : `closed ${-n} days ago`;
  return n === 0 ? 'closes today' : n === 1 ? 'closes tomorrow' : `closes in ${n} days`;
}

function summary({ days, inbox, tracker }) {
  const line = (i) => `  ${i.closes}  ${when(i.daysLeft)}  ${i.num ? `#${i.num} ` : ''}${i.company || i.url} — ${i.role || '?'}${i.expired ? '  (moved to Processed)' : ''}`;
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
