#!/usr/bin/env node
// @ts-check
/**
 * save-posting.mjs — keep the text of a job posting with the application.
 *
 * A posting often disappears before the interview. Run this while it is still
 * open: it writes the text to data/outcomes/{num}_{company}_{role}/posting.md,
 * the folder where outcome.mjs later puts the CV and the outcome log.
 *
 * Run: node save-posting.mjs <tracker#>                 (address from the row's report)
 *      node save-posting.mjs <tracker#> --url <address>
 *      node save-posting.mjs <tracker#> --text <file>   (text you already have; no network)
 *      ... --replace   (overwrite a copy saved earlier; without it that copy is kept)
 *
 * Exit codes: 0 = a copy is there (new or kept), 1 = nothing was saved. A closed
 * posting, a login page or a bot check is refused, never saved as the posting.
 */

import { existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { parseArgs } from 'util';

import { normalizeJd, readDom } from './browser-extract.mjs';
import { readText } from './copied-phrases.mjs';
import { localToday } from './lib/closing-date.mjs';
import { checkUrlLiveness, newLivenessPage, rejectPrivateOrInvalid } from './liveness-browser.mjs';
import { guardPosting } from './posting-guard.mjs';
import { readLinkedReport, reportUrl } from './tracker-links.mjs';
import { parseTrackerRow, resolveColumns } from './tracker-parse.mjs';
import { outcomeDirFor, readTrackerSafe, resolveTrackerPath, writeFileAtomic } from './tracker-utils.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const USAGE = 'Usage: node save-posting.mjs <tracker#> [--url address | --text file] [--replace]';
const MAX_CHARS = 100_000; // far above any real posting; stops a runaway page
const EXTRA_SETTLE_MS = 4_000; // Workday shows an empty page for longer than the liveness check waits
const MIN_CHARS = 200; // a page with less is a login box or an error, not a posting

/** @typedef {{ text: string, title?: string, warnings?: string[] }} Posting */

/**
 * The posting on a loaded page, or an error when the page does not show one.
 * @param {{ result: string, code?: string, reason?: string }} live From checkUrlLiveness.
 * @param {{ title?: string, text?: string, hiddenChars?: number }} raw From readDom.
 * @param {string} url
 * @returns {Posting}
 */
export function pagePosting(live, raw, url) {
  // Many open postings have no apply button that the check knows, so that alone is no reason to refuse.
  if (live.result !== 'active' && live.code !== 'no_apply_control') {
    // An almost empty page can also be a slow one, so it is not called closed.
    throw new Error(`${live.result === 'expired' && live.code !== 'insufficient_content' ? 'the posting looks closed' : 'the page could not be read'} (${live.reason})`);
  }
  const posting = normalizeJd(raw, url, MAX_CHARS);
  if (posting.text.length < MIN_CHARS) throw new Error('the page shows too little text to be a posting');
  return posting;
}

/** @param {string} url @returns {Promise<Posting>} */
async function fetchPosting(url) {
  const refused = rejectPrivateOrInvalid(url);
  if (refused) throw new Error(refused.reason);
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await newLivenessPage(browser);
    const live = await checkUrlLiveness(page, url, { extraSettleMs: EXTRA_SETTLE_MS });
    return pagePosting(live, await readDom(page), page.url());
  } finally {
    await browser.close();
  }
}

/**
 * Save the posting of one tracker row.
 * @param {{ num: number, url?: string, textFile?: string, replace?: boolean, root?: string, tracker?: string,
 *   today?: string, fetch?: (url: string) => Promise<Posting> }} options
 * @returns {Promise<{ path: string, kept: boolean, title?: string, chars?: number, warnings?: string[] }>}
 */
export async function savePosting({ num, url, textFile, replace = false, root = ROOT, tracker, today = localToday(), fetch = fetchPosting }) {
  const trackerPath = tracker ?? resolveTrackerPath(root);
  if (!existsSync(trackerPath)) throw new Error(`no tracker at ${trackerPath}`);
  const lines = readTrackerSafe(trackerPath).split(/\r?\n/);
  const columns = resolveColumns(lines);
  const rows = lines.map((line) => /** @type {any} */ (parseTrackerRow(line, columns))).filter((row) => row?.num === num);
  if (rows.length !== 1) throw new Error(`${rows.length || 'no'} tracker rows have #${num}`);
  const [row] = rows;

  const dir = outcomeDirFor(dirname(trackerPath), row);
  const path = join(dir, 'posting.md');
  if (existsSync(path) && !replace) return { path, kept: true };

  const report = readLinkedReport(row, trackerPath, root);
  const address = url || reportUrl(report) || /https?:\/\/[^\s|)]+/.exec(row.notes || '')?.[0];
  // A pasted posting has no address: its report or row names the file in jds/ instead.
  const local = !address && /local:(jds\/[^\s|)]+)/.exec(`${/^\*\*URL:\*\*.*/m.exec(report)?.[0] ?? ''} ${row.notes || ''}`)?.[1];
  const file = textFile || (local && join(root, local));

  /** @type {Posting} */
  let posting;
  if (file) posting = guardPosting(readText(file));
  else if (address) posting = await fetch(address);
  else throw new Error(`#${num} has no posting address in its report or notes`);
  const text = posting.text.trim();
  if (!text) throw new Error(`${file || address} has no text`);

  mkdirSync(dir, { recursive: true });
  writeFileAtomic(path, [
    `# ${row.role} — ${row.company}`,
    '',
    `- **Tracker:** #${num}`,
    `- **URL:** ${address || 'none'}`,
    `- **Saved:** ${today}`,
    '',
    '---',
    '',
    text,
    '',
  ].join('\n'));
  return { path, kept: false, title: posting.title, chars: text.length, warnings: posting.warnings };
}

/** @param {string} path */
const savedOn = (path) => /^- \*\*Saved:\*\* (\S+)/m.exec(readFileSync(path, 'utf-8'))?.[1] ?? 'an unknown date';

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { url: { type: 'string' }, text: { type: 'string' }, replace: { type: 'boolean' }, help: { type: 'boolean' } },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (positionals.length !== 1 || !/^#?\d+$/.test(positionals[0])) throw new Error(`needs one tracker number\n${USAGE}`);
  if (values.url && values.text) throw new Error(`--url and --text exclude each other\n${USAGE}`);
  const saved = await savePosting({ num: Number(positionals[0].replace('#', '')), url: values.url, textFile: values.text, replace: values.replace });
  if (saved.kept) {
    console.log(`Kept the copy saved on ${savedOn(saved.path)}: ${saved.path}`);
    return;
  }
  console.log(`Saved ${saved.chars} characters: ${saved.path}`);
  if (saved.title) console.log(`Page title: ${saved.title}`);
  for (const warning of saved.warnings ?? []) console.log(`⚠️  Posting check: ${warning}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`Posting not saved: ${e instanceof Error ? e.message.split('\n    at ')[0] : e}`);
    process.exitCode = 1;
  });
}
