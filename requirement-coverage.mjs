#!/usr/bin/env node
// @ts-check
/**
 * requirement-coverage.mjs — which requirements of a posting the report left out.
 *
 * Block B of a report must answer every requirement that the posting states,
 * as a match or as a gap. This lists each stated requirement that no row or
 * bullet of Block B names. Advisory: it compares words, not meaning, so read
 * what it lists. It changes nothing and exits 0 also when it finds something.
 * No network, no tokens.
 *
 * Run: node requirement-coverage.mjs <report> <posting>             (JSON to stdout)
 *      node requirement-coverage.mjs <report> <posting> --summary   (readable list)
 */

import { pathToFileURL } from 'url';
import { parseArgs } from 'util';

import { clean, readText } from './copied-phrases.mjs';
import { NON_REQUIREMENT_HEADER_RE, REQUIREMENT_HEADER_RE } from './jd-skill-gap.mjs';

const USAGE = 'Usage: node requirement-coverage.mjs <report> <posting> [--summary]';

/** The share of a requirement's words that one Block B entry must hold. */
const MIN_SHARE = 0.5;
const MAX_HEADING_WORDS = 8;

// shortcut: English headings only, like jd-skill-gap.mjs. A posting in another
// language is refused as "not checked"; add its headings here when that matters.
const MORE_REQUIREMENTS = /^(?:essential|desirable|advantageous|person specification|selection criteria|key skills|(?:technical )?skills|competenc(?:y|ies)|experience|education|knowledge|(?:basic|minimum|additional) (?:requirements|qualifications)|bonus points|we(?:'re| are) looking for|you have|you(?:'ll| will| should| must) have|what you(?:'ll)? need)\b/i;
const MORE_OTHER = /^(?:(?:key |main |your )?(?:duties|responsibilities|tasks|accountabilities)|what you(?:'ll| will) (?:do|get)|your (?:mission|role)|the role|position details|we offer|application process|criminal record|background check|location|i'm interested)\b/i;

const BULLET = /^(?:[-*+•◼▪■●○◦‣➢➤✓✔·–—]|\d{1,2}[.)])\s+(.+)$/;

/** Words that postings put around a requirement and that say nothing about what is required. */
const FILLER = new Set(`a an and any are as at be been by can do e eg etc for from g good great has have having i if in into is it its like m more
  must not of on or our own re s should some such than that the their them this to up us we what when which who will with within you your
  ability able candidate confident demonstrated demonstrable excellent experience experienced familiar familiarity ideally interested
  knowledge minimum plus preferably preferred previous proficiency proficient proven required requirement requirements similar skill skills solid strong
  understanding using willingness work working year years`.split(/\s+/));

/** The words that carry meaning, cut short so that "reports" meets "reporting". @param {string} text */
const keys = (text) => new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#]*/gu) ?? [])
  .filter((w) => !FILLER.has(w)).map((w) => w.replace(/(?<=\p{L}{3})s$/u, '').slice(0, 6)));

/** @param {string} line @returns {{ level: number, title: string, rest: string } | null} */
function heading(line) {
  const hashes = /^(#{1,6})\s+(.+)$/.exec(line);
  const bold = /^\*\*([^*]+)\*\*:?$/.exec(line);
  const title = (hashes?.[2] ?? bold?.[1] ?? line).replaceAll('*', '').trim();
  if (hashes || bold) return { level: hashes ? hashes[1].length : 7, title, rest: '' };
  const [, name, rest] = /^([^:]+):?\s*(.*)$/.exec(title) ?? [, title, ''];
  const known = [REQUIREMENT_HEADER_RE, NON_REQUIREMENT_HEADER_RE, MORE_REQUIREMENTS, MORE_OTHER].some((re) => re.test(name));
  // A longer line, or one that ends as a sentence, is a requirement that only starts like a heading.
  if (!known || name.split(/\s+/).length > MAX_HEADING_WORDS || /[.;,]$/.test(name)) return null;
  // "Experience with Kafka" is a requirement too; only a colon or a bare title makes these a heading.
  if (!title.includes(':') && /\b(?:with|in|of)\s+\S/i.test(name)) return null;
  return { level: 8, title: name, rest };
}

/**
 * The entries of every requirement list in a posting, in order.
 * @param {string} posting
 * @returns {string[]}
 */
export function statedRequirements(posting) {
  /** @type {string[]} */
  const items = [];
  let openLevel = 0; // 0: outside a requirement list
  let joins = false; // the last line may go on in this one
  for (const raw of clean(posting).split('\n')) {
    const line = raw.trim();
    const bullet = BULLET.exec(line);
    const head = line && !bullet ? heading(line) : null;
    if (!line) {
      joins = false;
    } else if (head) {
      joins = false;
      const other = NON_REQUIREMENT_HEADER_RE.test(head.title) || MORE_OTHER.test(head.title);
      if (!other && (REQUIREMENT_HEADER_RE.test(head.title) || MORE_REQUIREMENTS.test(head.title))) {
        openLevel ||= head.level;
        if (head.rest) items.push(head.rest);
      } else if (!head.rest && (other || head.level <= openLevel)) openLevel = 0; // "Location: Berlin" is a fact, not the end of the list
    } else if (openLevel) {
      // A line that starts in lower case is the rest of a wrapped one.
      if (joins && !bullet && /^[\p{Ll}(]/u.test(line)) items.push(`${items.pop()} ${line}`);
      else items.push(bullet ? bullet[1] : line);
      joins = true;
    }
  }
  return [...new Set(items.map((i) => i.replaceAll('*', '').replace(/\s+/g, ' ').trim()))].filter((i) => keys(i).size);
}

/**
 * What Block B says it answers: the first text cell of each table row, and each bullet.
 * @param {string} report
 * @returns {string[]}
 */
export function blockBEntries(report) {
  const lines = report.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,4}\s*(?:Block\s+)?B\s*[).:—–-]/i.test(l));
  if (start < 0) return [];
  const level = /^#+/.exec(lines[start])?.[0].length ?? 2;
  const length = lines.slice(start + 1).findIndex((l) => (/^(#+)\s/.exec(l)?.[1].length ?? 9) <= level);
  const block = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).map((l) => l.trim());
  const rule = /^\|?[\s:|-]*-[\s:|-]*$/;
  return block.flatMap((line, i) => {
    if (rule.test(line) || rule.test(block[i + 1] ?? '')) return []; // a table's rule and its header row
    if (!line.startsWith('|')) return BULLET.exec(line)?.[1] ?? [];
    return line.split(/(?<!\\)\|/).map((c) => c.trim()).find((c) => /\p{L}/u.test(c)) ?? [];
  });
}

/**
 * @param {string} report
 * @param {string} posting
 * @returns {{ requirement: string, covered: boolean, closest: string | null }[]} In posting order.
 */
export function requirementCoverage(report, posting) {
  const entries = blockBEntries(report).map((text) => ({ text, words: keys(clean(text)) }));
  return statedRequirements(posting).map((requirement) => {
    const wanted = [...keys(requirement)];
    let best = 0;
    /** @type {string | null} */
    let closest = null;
    for (const { text, words } of entries) {
      const share = wanted.filter((w) => words.has(w)).length / wanted.length;
      if (share > best) [best, closest] = [share, text];
    }
    return { requirement, covered: best >= MIN_SHARE, closest };
  });
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { summary: { type: 'boolean' } } });
  if (positionals.length !== 2) throw new Error('needs a report file and a posting file');
  const [report, posting] = positionals.map(readText);
  // Neither case may read as "everything is covered".
  if (!blockBEntries(report).length) throw new Error(`Not checked: ${positionals[0]} has no Block B table or list`);
  const all = requirementCoverage(report, posting);
  if (!all.length) throw new Error(`Not checked: no requirement list was found in ${positionals[1]}. Compare the posting with Block B yourself`);
  const missing = all.filter((r) => !r.covered);
  if (!values.summary) console.log(JSON.stringify({ stated: all.length, missing: missing.length, requirements: all }, null, 2));
  else if (!missing.length) console.log(`Block B names all ${all.length} requirements found in the posting.`);
  else console.log(`Block B does not seem to name ${missing.length} of the ${all.length} requirements found in the posting:\n${missing.map((r) => `  - ${r.requirement}${r.closest ? `\n      closest entry: ${r.closest}` : ''}`).join('\n')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\n${USAGE}`);
    process.exit(1);
  }
}
