#!/usr/bin/env node
// @ts-check
/**
 * cv-coverage.mjs: how many job-posting keywords a tailored CV contains, counted instead of estimated.
 *
 * Two numbers. `coverage` counts the keywords found anywhere in the CV. `evidenceCoverage` counts
 * those found in experience, projects, education or certifications, so pasting keywords into the
 * summary or the skills list does not raise it. It compares wording, not meaning, and a match is no
 * proof that the candidate has the skill. Never add a keyword to a CV because it is listed as missing.
 */
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { CANONICAL, DISPLAY, canonicalize } from './skill-extract.mjs';

const USAGE = 'Usage: node cv-coverage.mjs <payload.json> --keywords "Python, CI/CD, ..." [--text cv.txt] [--summary]';
const EVIDENCE = ['experience', 'projects', 'education', 'certifications'];
const LISTED = ['summary', 'competencies', 'skills'];
const MAX_KEYWORDS = 100;

/** @param {string} s */
const clean = (s) => s.normalize('NFKC').replace(/<\/?[a-z][^>]*>|\*\*/gi, '').replace(/\s+/g, ' ').trim();

/** Letters and digits only. @param {string} s */
const squash = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Every string inside a payload value, one entry per string. @param {unknown} v @returns {string[]} */
function strings(v) {
  if (typeof v === 'string') return clean(v) ? [clean(v)] : [];
  return v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
}

/** All spellings of the skill a keyword names ("k8s" and "Kubernetes"). @param {string} keyword */
function spellings(keyword) {
  const name = canonicalize(keyword);
  const aliases = Object.keys({ ...CANONICAL, ...DISPLAY }).filter((k) => canonicalize(k) === name);
  return [...new Set([keyword, name, ...aliases])];
}

/** @param {string} keyword @returns {(text: string) => boolean} */
function matcher(keyword) {
  const res = spellings(keyword).map((s) => {
    const body = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
    // One or two letters match as written or in capitals: "Go" must not match "go to market".
    const short = /^\p{L}{1,2}$/u.test(s);
    return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${short ? `${s}|${s.toUpperCase()}` : body})(?![\\p{L}\\p{N}_+#])`, short ? 'u' : 'iu');
  });
  return (text) => res.some((re) => re.test(text));
}

/**
 * @param {Record<string, unknown>} payload  the JSON that build-cv-html.mjs or build-cv-latex.mjs renders
 * @param {string[]} keywords
 * @param {string} [pdfText]  text layer of the finished PDF; then only what is in it counts as found
 */
export function cvCoverage(payload, keywords, pdfText) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('The payload is not a JSON object.');
  const evidence = EVIDENCE.flatMap((k) => strings(payload[k]));
  if (!evidence.length) throw new Error(`The payload has no text under ${EVIDENCE.join(', ')}.`);
  if (pdfText !== undefined && !clean(pdfText)) throw new Error('The text file is empty.');
  let all = [...evidence, ...LISTED.flatMap((k) => strings(payload[k]))];
  if (pdfText !== undefined) {
    // Neighbouring tags can run together in the extracted text ("RAG PipelinesLLMOps"), so a payload
    // line counts when its letters are there, whatever the spacing.
    const pdf = clean(pdfText);
    const letters = squash(pdf);
    all = [pdf, ...all.filter((line) => letters.includes(squash(line)))];
  }

  /** @type {Map<string, string>} */
  const unique = new Map();
  for (const k of keywords.map(clean)) {
    if (!/[\p{L}\p{N}]/u.test(k)) continue;
    const id = canonicalize(k).toLowerCase();
    if (!unique.has(id)) unique.set(id, k);
  }
  if (!unique.size) throw new Error('No keywords given.');
  if (unique.size > MAX_KEYWORDS) throw new Error(`Too many keywords: ${unique.size}, at most ${MAX_KEYWORDS}.`);

  /** @type {{ keyword: string, line: string }[]} */
  const evidenced = [];
  /** @type {string[]} */
  const listedOnly = [];
  /** @type {string[]} */
  const missing = [];
  for (const keyword of unique.values()) {
    const has = matcher(keyword);
    const line = evidence.find(has);
    if (!all.some(has)) missing.push(keyword);
    else if (line) evidenced.push({ keyword, line });
    else listedOnly.push(keyword);
  }
  const total = unique.size;
  const pct = (/** @type {number} */ n) => Math.round((n / total) * 100);
  return { keywords: total, coverage: pct(total - missing.length), evidenceCoverage: pct(evidenced.length), evidenced, listedOnly, missing };
}

function main() {
  /** @type {{ file?: string, keywords?: string, text?: string, summary: boolean }} */
  const opts = { summary: false };
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--summary') opts.summary = true;
    else if (a === '--keywords' || a === '--text') {
      const value = args[++i];
      if (value === undefined || value.startsWith('--')) throw new Error(`${a} needs a value.`);
      opts[a === '--text' ? 'text' : 'keywords'] = value;
    } else if (a.startsWith('--') || opts.file) throw new Error(`Unknown argument: ${a}`);
    else opts.file = a;
  }
  if (!opts.file || opts.keywords === undefined) throw new Error('A payload and --keywords are required.');
  const read = (/** @type {string} */ f) => readFileSync(f, 'utf-8').replace(/^\uFEFF/, '');
  const r = cvCoverage(JSON.parse(read(opts.file)), opts.keywords.split(/[,;\n]/), opts.text === undefined ? undefined : read(opts.text));

  if (!opts.summary) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  console.log(`Keyword coverage: ${r.coverage}% (${r.keywords - r.missing.length} of ${r.keywords})`);
  console.log(`Backed by experience, projects, education or certifications: ${r.evidenceCoverage}% (${r.evidenced.length} of ${r.keywords})`);
  for (const e of r.evidenced) console.log(`  - ${e.keyword}: ${e.line.length > 110 ? `${e.line.slice(0, 109)}…` : e.line}`);
  if (r.listedOnly.length) console.log(`Only in the summary or skills: ${r.listedOnly.join(', ')}`);
  if (r.missing.length) console.log(`Not found in these words: ${r.missing.join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\n${USAGE}`);
    process.exit(1);
  }
}
