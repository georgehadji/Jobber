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
/** Up to this many words, every word counts: "Python and Rust" is not answered by "Python". */
const SHORT = 2;
const MAX_HEADING_WORDS = 8;

// shortcut: English headings only, like jd-skill-gap.mjs. Lists under other headings
// are reported as not compared; add those headings here when that matters.
const MORE_REQUIREMENTS = /^(?:essential|desirable|technical|(?:soft|hard) skills|advantageous|person specification|selection criteria|key skills|(?:technical )?skills|competenc(?:y|ies)|experience|education|knowledge|(?:basic|minimum|additional) (?:requirements|qualifications)|bonus points|we(?:'re| are) looking for|you have|you(?:'ll| will| should| must) have|what you(?:'ll)? need)\b/i;
const MORE_OTHER = /^(?:(?:key |main |your )?(?:duties|responsibilities|tasks|accountabilities)|what you(?:'ll| will) (?:do|get)|your (?:mission|role)|the role|position details|we offer|application process|criminal record|background check|location|i'm interested)\b/i;

const BULLET = /^(?:[-*+•◼▪■●○◦‣➢➤✓✔·–—]|\d{1,2}[.)])\s+(.+)$/;

/** Words that postings put around a requirement and that say nothing about what is required. */
const FILLER = new Set(`a an and any are as at be been by can do e eg etc for from g good great has have having i if in into is it its like m more
  must not of on or our own re s should some such than that the their them this to up us we what when which who will with within you your
  ability able candidate confident demonstrated demonstrable excellent experience experienced familiar familiarity ideally interested
  knowledge minimum plus preferably preferred previous proficiency proficient proven required requirement requirements similar skill skills solid strong
  understanding using willingness work working year years`.split(/\s+/));

/** Every word that a heading without markup is made of. "Experience managing budgets" is a requirement, not a heading. */
const HEADING_WORDS = new Set(`a about accountabilities additional advantageous and application apply are as attributes background basic check criminal record records be benefits bonus
  bring candidate compensation competencies competency criteria desirable do duties education eeo equal essential experience fit for from
  get good hard have how i'm ideal if interested interview join key knowledge ll location looking main may minimum mission must need nice
  of offer opportunity or our pay perks person personal plus points position details preferred process profile qualification qualifications
  range re required requirement requirements responsibilities role salary selection should skill skills soft specification stack
  succeed success tasks team technical the this to us values we we're what what's who why will with work you you'll you're your`.split(/\s+/));

/** The words that carry meaning. @param {string} text */
const keys = (text) => [...new Set(text.match(/[\p{L}\p{N}][\p{L}\p{N}+#]*/gu) ?? [])].filter((w) => !FILLER.has(w.toLowerCase()));

const ENDING = /^(?:e|s|es|d|ed|r|rs|er|ers|ing|ings|ion|ions|ation|ations|ment|ments|ly|al|ally|y|ies|ied|ive)?$/;

/** "reports" is "reporting", but "community" is not "communication". @param {string} a @param {string} b */
function sameWord(a, b) {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  if (x === y || `${x}s` === y || `${y}s` === x) return true;
  let n = 0;
  while (n < x.length && x[n] === y[n]) n++;
  // "communicating" and "communication" part inside their endings, so try a little earlier too.
  for (let at = n; at >= Math.max(4, n - 2); at--) {
    const [short, long] = [x.slice(at), y.slice(at)].sort((p, q) => p.length - q.length);
    // "spot" and "spotting": the last letter is doubled.
    if (ENDING.test(short) && (ENDING.test(long) || (!short && long[0] === x[at - 1] && ENDING.test(long.slice(1))))) return true;
  }
  return false;
}

/** @param {string} line @returns {{ level: number, title: string, rest: string } | null} */
function heading(line) {
  const hashes = /^(#{1,6})\s+(.+)$/.exec(line);
  const bold = /^\*\*([^*]+)\*\*:?$/.exec(line);
  const title = (hashes?.[2] ?? bold?.[1] ?? line).replaceAll('*', '').replace(/^[^\p{L}\p{N}]+/u, '').trim(); // an emoji may stand in front
  if (hashes || bold) return title ? { level: hashes ? hashes[1].length : BOLD, title, rest: '' } : null;
  const [, name, colon, rest] = /^([^:]*)(:?)\s*(.*)$/.exec(title) ?? [, title, '', ''];
  const list = name.toLowerCase().replace(/\([^)]*\)/g, ' ').match(/[\p{L}\p{N}']+/gu) ?? [];
  if (!list.length || list.length > MAX_HEADING_WORDS || !(isRequirement(name) || isOther(name))) return null;
  // "The ideal candidate will bring:" is a heading by its colon; any other line by its words.
  if (!(colon && !rest) && !list.every((w) => HEADING_WORDS.has(w))) return null;
  return { level: PLAIN, title: name, rest };
}

const BOLD = 7; // below the six Markdown levels
const PLAIN = 8;
/** @param {string} title */
const isOther = (title) => NON_REQUIREMENT_HEADER_RE.test(title) || MORE_OTHER.test(title);
/** @param {string} title */
const isRequirement = (title) => !isOther(title) && (REQUIREMENT_HEADER_RE.test(title) || MORE_REQUIREMENTS.test(title));

/**
 * The entries of every requirement list in a posting, in order, and the
 * headings of the lists that were left out because nothing says what they are.
 * @param {string} posting
 * @returns {{ requirements: string[], skipped: string[] }}
 */
export function readPosting(posting) {
  /** @type {string[]} */
  const items = [];
  /** @type {Map<string, number>} */
  const unknown = new Map();
  let openLevel = 0; // 0: outside a requirement list
  let openedAt = 0; // how many items there were when it opened
  let joins = false; // the last line may go on in this one
  let title = ''; // the heading that a line outside a list stands under; '' when it is a known one
  let marked = false; // that heading has ## or **; a single # is often the job title, with facts below it
  for (const raw of clean(posting).split('\n')) {
    const line = raw.trim();
    const bullet = BULLET.exec(line);
    const head = line && !bullet ? heading(line) : null;
    if (!line) {
      joins = false;
    } else if (head) {
      joins = false;
      const other = isOther(head.title);
      if (isRequirement(head.title)) {
        if (!openLevel) [openLevel, openedAt] = [head.level, items.length];
        if (head.rest) items.push(head.rest);
      } else if (!head.rest) { // "Location: Berlin" is a fact, not the end of the list
        // An unknown bold line, or a heading before the first item, is a part of the list.
        if (other || (head.level <= openLevel && head.level < BOLD && items.length > openedAt)) openLevel = 0;
        [title, marked] = [other ? '' : head.title, head.level > 1 && head.level < PLAIN];
      }
    } else if (openLevel) {
      // A line that starts in lower case is the rest of a wrapped one.
      if (joins && !bullet && /^[\p{Ll}(]/u.test(line)) items.push(`${items.pop()} ${line}`);
      else items.push(bullet ? bullet[1] : line);
      joins = true;
    } else if (bullet) {
      if (title) unknown.set(title, 2);
    } else if (line.split(/\s+/).length <= MAX_HEADING_WORDS) {
      if (marked && title) unknown.set(title, (unknown.get(title) ?? 0) + 1); // two short lines are a list too
      else if (!marked && /^[\p{Lu}\p{Lo}].*[^.,;]$/u.test(line)) title = line; // may be the heading of the bullets after it
    }
  }
  const requirements = [...new Set(items.map((i) => i.replaceAll('*', '').replace(/\s+/g, ' ').trim()))].filter((i) => keys(i).length);
  return { requirements, skipped: [...unknown].filter(([, lines]) => lines > 1).map(([name]) => name) };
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
 * `unnamed`: what no entry names, although an entry answers the rest. Every word
 * of a short requirement counts, and in a longer one the names (Kafka, C1).
 * @param {string} report
 * @param {string[]} requirements
 * @returns {{ requirement: string, covered: boolean, unnamed: string[], closest: string | null }[]} In posting order.
 */
export function requirementCoverage(report, requirements) {
  const entries = blockBEntries(report).map((text) => ({ text, words: keys(clean(text)) }));
  return requirements.map((requirement) => {
    const wanted = keys(requirement);
    const named = new Set();
    let best = 0;
    /** @type {string | null} */
    let closest = null;
    for (const { text, words } of entries) {
      const found = wanted.filter((w) => words.some((x) => sameWord(w, x)));
      for (const w of found) named.add(w);
      if (found.length / wanted.length > best) [best, closest] = [found.length / wanted.length, text];
    }
    const isName = (/** @type {string} */ w) => /\p{Lu}|\p{N}/u.test(w) && !requirement.startsWith(w);
    const unnamed = best < MIN_SHARE ? [] : wanted.filter((w) => !named.has(w) && (wanted.length <= SHORT || isName(w)));
    return { requirement, covered: best >= MIN_SHARE && !unnamed.length, unnamed, closest };
  });
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { summary: { type: 'boolean' } } });
  if (positionals.length !== 2) throw new Error('needs a report file and a posting file');
  const [report, posting] = positionals.map(readText);
  // Neither case may read as "everything is covered".
  if (!blockBEntries(report).length) throw new Error(`Not checked: ${positionals[0]} has no Block B table or list`);
  const { requirements, skipped } = readPosting(posting);
  if (!requirements.length) throw new Error(`Not checked: no requirement list was found in ${positionals[1]}. Compare the posting with Block B yourself`);
  const all = requirementCoverage(report, requirements);
  const missing = all.filter((r) => !r.covered);
  if (!values.summary) return console.log(JSON.stringify({ stated: all.length, missing: missing.length, skipped, requirements: all }, null, 2));
  if (!missing.length) console.log(`Block B names all ${all.length} requirements found in the posting.`);
  else {
    console.log(`Block B does not seem to name ${missing.length} of the ${all.length} requirements found in the posting:`);
    for (const r of missing) {
      console.log(`  - ${r.requirement}`);
      if (r.unnamed.length) console.log(`      not named: ${r.unnamed.join(', ')}`);
      if (r.closest) console.log(`      closest entry: ${r.closest}`);
    }
  }
  if (skipped.length) console.log(`Not compared, because the heading is not a known one. Check these parts of the posting yourself:\n${skipped.map((h) => `  - ${h}`).join('\n')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\n${USAGE}`);
    process.exit(1);
  }
}
