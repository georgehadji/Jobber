#!/usr/bin/env node
// @ts-check
/**
 * copied-phrases.mjs — which phrases of a draft were lifted from the job posting.
 *
 * Reports every run of 5 or more words that the draft shares with the posting.
 * A phrase that also stands in the candidate's own files (cv.md,
 * article-digest.md) is theirs and is not reported. Advisory: it judges
 * nothing, changes nothing, and exits 0 also when it finds something.
 * No network, no tokens.
 *
 * Run: node copied-phrases.mjs <draft> <posting>             (JSON to stdout)
 *      node copied-phrases.mjs <draft> <posting> --summary   (readable list)
 *      ... --own CVs/x/cv.md   (the candidate's own text, in place of the default files; repeatable)
 */

import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { parseArgs } from 'util';

import { decodeEntities } from './providers/_html-entities.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const USAGE = 'Usage: node copied-phrases.mjs <draft> <posting> [--summary] [--own file]...';

export const MIN_WORDS = 5;

// A segmenter, not a split on spaces: Chinese and Japanese put none between words.
const SEGMENTER = new Intl.Segmenter('und', { granularity: 'word' });

/** @type {Record<string, string>} The mark that `&eacute;`, `&uuml;`… put on their letter. */
const MARKS = { acute: '\u0301', grave: '\u0300', circ: '\u0302', uml: '\u0308', tilde: '\u0303', cedil: '\u0327', ring: '\u030A' };

/** @param {string} text */
const entities = (text) => decodeEntities(text)
  .replace(/&[lr]squo;/g, "'").replace(/&shy;/g, '').replace(/&szlig;/g, 'ß')
  .replace(/&([a-z])(acute|grave|circ|uml|tilde|cedil|ring);/gi, (_, letter, mark) => letter + MARKS[mark.toLowerCase()])
  .replace(/&[a-z]{3,8};/g, ' '); // dashes, bullets, quotes: not words

/**
 * The text without tags and link addresses: their names would count as words
 * and cut a copied run in two. Entities are decoded before the tags go (some
 * job boards escape the whole page) and once more after (`&amp;nbsp;`).
 * @param {string} text
 */
const plain = (text) => entities(entities(text).replace(/<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/gi, ' '))
  .replace(/\]\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)|\]\[[^\]\n]*\]|https?:\/\/[^\s)>\]]+/gi, ' ');

/** One spelling for quotes, invisible characters and Markdown underscores. @param {string} text */
export const clean = (text) => plain(text).normalize('NFKC').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').replace(/[\u2018\u2019]/g, "'").replaceAll('_', ' ');

/** @param {string} text Already cleaned. */
function words(text) {
  return [...SEGMENTER.segment(text)].filter((s) => s.isWordLike)
    .map((s) => ({ word: s.segment.toLowerCase(), start: s.index, end: s.index + s.segment.length }));
}

/** @param {string[]} list @param {number} i */
const gramAt = (list, i) => list.slice(i, i + MIN_WORDS).join(' ');

/** Every run of MIN_WORDS words in the texts; no run spans two texts. @param {string[]} texts */
function grams(texts) {
  const out = new Set();
  for (const text of texts) {
    const list = words(clean(text)).map((w) => w.word);
    for (let i = 0; i + MIN_WORDS <= list.length; i++) out.add(gramAt(list, i));
  }
  return out;
}

/**
 * @param {string} draft
 * @param {string} posting
 * @param {string[]} [own] The candidate's own texts.
 * @returns {{phrase: string, words: number}[]} In draft order.
 */
export function copiedPhrases(draft, posting, own = []) {
  const text = clean(draft);
  const tokens = words(text);
  const list = tokens.map((t) => t.word);
  const theirs = grams([posting]);
  const mine = grams(own);
  /** @type {{from: number, to: number}[]} */
  const runs = [];
  for (let i = 0; i + MIN_WORDS <= list.length; i++) {
    const gram = gramAt(list, i);
    if (!theirs.has(gram) || mine.has(gram)) continue;
    const to = i + MIN_WORDS - 1;
    const last = runs.at(-1);
    if (last && last.to === to - 1) last.to = to; // the run goes on by one word
    else runs.push({ from: i, to });
  }
  return runs.map(({ from, to }) => ({ phrase: text.slice(tokens[from].start, tokens[to].end).replace(/\s+/g, ' '), words: to - from + 1 }));
}

/**
 * A Word, PDF or UTF-16 file would be compared as noise and pass as "nothing copied".
 * @param {string} path
 */
export function readText(path) {
  const bytes = readFileSync(path);
  let text = '\0';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { /* not UTF-8: refused below */ }
  if (text.includes('\0') || /^(?:%PDF|\{\\rtf)/.test(text)) throw new Error(`${path} is not a plain UTF-8 text file; save its text as UTF-8 first`);
  return text;
}

/** @param {string} path */
function readWords(path) {
  const text = readText(path);
  // Too little text would read as "nothing copied", which is not what was checked.
  if (words(clean(text)).length < MIN_WORDS) throw new Error(`${path} has fewer than ${MIN_WORDS} words, so there is nothing to compare`);
  return text;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { summary: { type: 'boolean' }, own: { type: 'string', multiple: true } },
  });
  if (positionals.length !== 2) throw new Error('needs a draft file and a posting file');
  const own = values.own ?? ['cv.md', 'article-digest.md'].map((f) => join(ROOT, f)).filter((f) => existsSync(f));
  const copied = copiedPhrases(readWords(positionals[0]), readWords(positionals[1]), own.map(readText));
  if (!values.summary) console.log(JSON.stringify({ minWords: MIN_WORDS, copied }, null, 2));
  else if (!copied.length) console.log(`No run of ${MIN_WORDS} or more words is copied from the posting.`);
  else console.log(`Copied from the posting (${MIN_WORDS} or more words in a row):\n${copied.map((c) => `  - "${c.phrase}" (${c.words} words)`).join('\n')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\n${USAGE}`);
    process.exit(1);
  }
}
