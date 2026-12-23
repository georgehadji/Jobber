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

const ROOT = dirname(fileURLToPath(import.meta.url));
const USAGE = 'Usage: node copied-phrases.mjs <draft> <posting> [--summary] [--own file]...';

export const MIN_WORDS = 5;

// A segmenter, not a split on spaces: Chinese and Japanese put none between words.
const SEGMENTER = new Intl.Segmenter('und', { granularity: 'word' });

/** One spelling for quotes, invisible characters and Markdown underscores. @param {string} text */
const clean = (text) => text.normalize('NFKC').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').replace(/[\u2018\u2019]/g, "'").replaceAll('_', ' ');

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

/** @param {string} path */
function readWords(path) {
  const text = readFileSync(path, 'utf-8');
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
  const copied = copiedPhrases(readWords(positionals[0]), readWords(positionals[1]), own.map((f) => readFileSync(f, 'utf-8')));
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
