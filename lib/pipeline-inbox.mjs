// @ts-check
// lib/pipeline-inbox.mjs — the one reader/writer for data/pipeline.md state.
//
// pipeline.md is an inbox whose row state is the checkbox:
//   `- [ ]` pending · `- [x]` processed · `- [!]` error (modes/pipeline.md).
// Before this module three scripts mutated it with three different recipes
// (scan.mjs locked; reconcile-pipeline.mjs and openrouter-runner.mjs did not,
// so they could lose a scanner append), and two incompatible `[x]` encodings
// were written: reconcile MOVED the row to the Processed section, the OpenRouter
// runner flipped it IN PLACE inside Pending.
//
// Contract:
//   - READ is tolerant: every `[x]` form parses (moved, in-place, `~~struck~~`),
//     as do `[ ]` and `[!]`. Section headers are recognised in every language
//     modes/<lang>/pipeline.md documents (SECTION_HEADERS below; D11).
//   - WRITE is single-form: processed = the row MOVES to the Processed section
//     (the form modes/pipeline.md documents); error = `[!]` in place with a
//     reason. Only the one targeted row changes — every other byte is kept,
//     including line endings.
//   - Every mutation runs under pipeline-lock and lands via tmp+rename, so a
//     concurrent scanner append can neither interleave nor be lost, and a crash
//     can never leave a truncated pipeline.md.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { randomUUID } from 'crypto';
import { withPipelineLock } from '../pipeline-lock.mjs';
import { loadMachine } from './state-machine.mjs';
import { stateAlias } from './machine-vocab.mjs';

// Checkbox markers come from the pipeline-inbox machine (STATE-MACHINES-PLAN M7): `[ ]` pending,
// `[x]` processed, `[!]` error. A registry rename throws here, at import, rather than writing a wrong marker.
const INBOX_MACHINE = loadMachine('pipeline-inbox');
export const PENDING_BOX = stateAlias(INBOX_MACHINE, 'pending');
export const PROCESSED_BOX = stateAlias(INBOX_MACHINE, 'processed');
export const ERROR_BOX = stateAlias(INBOX_MACHINE, 'error');
const boxMark = (box) => box.slice(1, -1); // `[x]` -> `x`
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PENDING_MARK = boxMark(PENDING_BOX);
const PROCESSED_MARK = boxMark(PROCESSED_BOX);
const ERROR_MARK = boxMark(ERROR_BOX);

/** Fresh-install skeleton (same text scan.mjs always created). */
export const PIPELINE_SKELETON = `# Pipeline — Pending URLs

Paste job URLs below as \`- [ ] {url}\` then run \`/jobber pipeline\`.

## Pending

## Processed
`;

// [Pending header, Processed header, ...extra Processed spellings] per language, English first.
// Mirrors the `## ` headers of modes/<lang>/pipeline.md (ar, ja, zh, zh-TW keep the English ones).
// Order matters: a section the code has to CREATE reuses the language of the Pending header found.
export const SECTION_HEADERS = [
  ['Pending', 'Processed'], ['Pendientes', 'Procesadas'], ['Afventer', 'Behandlede'], ['Offen', 'Verarbeitet'],
  ['En attente', 'Traitees', 'Traitées'], ['लंबित', 'संसाधित'], ['Menunggu', 'Diproses'], ['In attesa', 'Elaborati'],
  ['대기', '처리 완료'], ['In afwachting', 'Verwerkt'], ['Oczekujące', 'Przetworzone'], ['Pendentes', 'Processadas'],
  ['Ожидающие', 'Обработанные'], ['Bekleyenler', 'İşlenenler'], ['Очікуючі', 'Оброблені'],
];
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const headerBody = (names) => '##\\s+(?:' + names.map(escapeRe).join('|') + ')';
const PENDING_NAMES = SECTION_HEADERS.map((h) => h[0]);
const PROCESSED_NAMES = SECTION_HEADERS.flatMap((h) => h.slice(1));
const PENDING_HEADER_RE = new RegExp('^' + headerBody(PENDING_NAMES) + '\\s*$', 'i');
const PROCESSED_HEADER_RE = new RegExp('^' + headerBody(PROCESSED_NAMES) + '\\s*$', 'i');
// Same patterns, matched inside a whole file text (a header line, then the end of the line).
const PENDING_LINE_RE = new RegExp('^' + headerBody(PENDING_NAMES) + '[ \\t]*(?=\\r?$)', 'im');
const PROCESSED_LINE_RE = new RegExp('^' + headerBody(PROCESSED_NAMES) + '[ \\t]*(?=\\r?$)', 'im');
const ROW_RE = new RegExp(`^- \\[(${[PENDING_MARK, PROCESSED_MARK, PROCESSED_MARK.toUpperCase(), ERROR_MARK].map(reEsc).join('|')})\\]\\s*(.*)$`);

const CR = '\r';
const LF = '\n';
/** @param {string} l */
const noCr = (l) => (l.endsWith(CR) ? l.slice(0, -1) : l);
/** @param {string} l */
const crOf = (l) => (l.endsWith(CR) ? CR : '');

/**
 * @typedef {object} InboxRow
 * @property {number} index        Line index in the file.
 * @property {'pending'|'processed'|'error'} state
 * @property {'pending'|'processed'|null} section  Recognised section the row sits in, else null.
 * @property {'moved'|'in-place'|null} encoding    Processed rows only: Processed section vs flipped inside Pending.
 * @property {string} url          Best-effort URL ('' when none).
 * @property {string[]} cols       `|`-separated columns of the row body (trimmed).
 * @property {string} raw          The line without its line terminator.
 */

/**
 * Best-effort URL of a row body: first column when it is a URL, else the first URL anywhere.
 * @param {string} body
 */
function bodyUrl(body) {
  const first = body.split(' |')[0].trim().split(/\s/)[0]; // a URL has no spaces: drops " — Error: ..." tails
  if (/^https?:\/\//i.test(first)) return first;
  const m = body.match(/https?:\/\/[^\s|)]+/);
  return m ? m[0] : '';
}

/**
 * Tolerant parse of pipeline.md text. Never throws; unknown lines are skipped.
 * @param {string} text
 * @returns {InboxRow[]}
 */
export function parseInbox(text) {
  /** @type {InboxRow[]} */
  const rows = [];
  /** @type {'pending'|'processed'|null} */
  let section = null;
  text.split(LF).forEach((line, index) => {
    const raw = noCr(line);
    if (/^##\s/.test(raw)) {
      section = PENDING_HEADER_RE.test(raw) ? 'pending' : PROCESSED_HEADER_RE.test(raw) ? 'processed' : null;
      return;
    }
    const m = raw.match(ROW_RE);
    if (!m) return;
    const mark = m[1].toLowerCase();
    const state = mark === PENDING_MARK ? 'pending' : mark === PROCESSED_MARK ? 'processed' : 'error';
    const body = m[2];
    rows.push({
      index,
      state,
      section,
      encoding: state === 'processed' ? (section === 'pending' ? 'in-place' : 'moved') : null,
      url: bodyUrl(body.replace(/^~~|~~(?=\s|$)/g, '')),
      cols: body.split('|').map((s) => s.trim()),
      raw,
    });
  });
  return rows;
}

/**
 * Atomic replace; retries the rename briefly because Windows refuses it while a reader holds the file.
 * @param {string} filePath
 * @param {string} content
 */
function writeAtomic(filePath, content) {
  const tmp = join(dirname(filePath), `.${basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, content, 'utf-8');
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, filePath);
        return;
      } catch (err) {
        const code = /** @type {NodeJS.ErrnoException} */ (err).code;
        if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(String(code))) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
      }
    }
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Lock pipeline.md, hand its current text to `fn`, and atomically write the
 * string `fn` returns (any non-string, or identical text, means "no change").
 * `fn` is synchronous so no await can widen the critical section.
 *
 * @param {string} pipelinePath
 * @param {(text: string) => string|null|undefined} fn
 * @param {{createIfMissing?: boolean}} [opts] createIfMissing: seed PIPELINE_SKELETON when absent.
 * @returns {Promise<{changed: boolean}>}
 */
export async function mutatePipeline(pipelinePath, fn, opts = {}) {
  const file = resolve(pipelinePath);
  return withPipelineLock(file, async () => {
    const exists = existsSync(file);
    const text = exists ? readFileSync(file, 'utf-8') : opts.createIfMissing ? PIPELINE_SKELETON : '';
    const next = fn(text);
    if (typeof next !== 'string' || (exists && next === text)) return { changed: false };
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(file, next);
    return { changed: true };
  });
}

/**
 * Append pending rows (already formatted, no `- [ ]` added here) to the Pending
 * section, creating the skeleton/section when missing. `rows` may be a function
 * of the current text so a caller can dedup against the file inside the lock.
 *
 * @param {string} pipelinePath
 * @param {string[] | ((text: string) => string[])} rows
 * @returns {Promise<{added: number}>}
 */
export async function appendPending(pipelinePath, rows) {
  let added = 0;
  await mutatePipeline(pipelinePath, (text) => {
    const lines = typeof rows === 'function' ? rows(text) : rows;
    if (lines.length === 0) return null;
    added = lines.length;
    const eol = text.includes(CR + LF) ? CR + LF : LF;
    const joined = lines.join(eol);
    const pending = PENDING_LINE_RE.exec(text);
    if (pending === null) {
      // No Pending section — insert one before Processed (or at the end).
      const procIdx = PROCESSED_LINE_RE.exec(text)?.index ?? -1;
      const at = procIdx === -1 ? text.length : procIdx;
      return `${text.slice(0, at)}${eol}## Pending${eol}${eol}${joined}${eol}${eol}${text.slice(at)}`;
    }
    const after = pending.index + pending[0].length;
    const next = text.indexOf(`${LF}## `, after);
    let at = next === -1 ? text.length : next;
    if (next !== -1 && text[at - 1] === CR) at -= 1; // keep a CRLF pair intact
    return `${text.slice(0, at)}${eol}${joined}${eol}${text.slice(at)}`;
  }, { createIfMissing: true });
  return { added };
}

/**
 * The row's `closes: YYYY-MM-DD` segment, or ''.
 * @param {string[]} cols
 */
export function closesSegment(cols) {
  return cols.findLast((c) => /^closes:/i.test(c)) ?? '';
}

/**
 * Index of the first still-pending row whose URL is exactly `url`, or -1.
 * @param {string[]} lines
 * @param {string} url
 */
function findPending(lines, url) {
  return lines.findIndex((l) => {
    const m = noCr(l).match(ROW_RE);
    return m !== null && m[1] === PENDING_MARK && bodyUrl(m[2]) === url;
  });
}

/**
 * Single-line, pipe-free, length-capped text safe to embed in a row.
 * @param {unknown} s
 */
function oneLine(s, max = 120) {
  return String(s ?? '').replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Mark the pending row for `url` processed: the row leaves Pending and lands at
 * the top of the Processed section as
 * `- [x] {ref} | {url} | {company} | {role} | {score} | PDF {✅|❌}` (company/role
 * are carried over from the pending row, and so is a `closes:` segment, which
 * deadlines.mjs falls back to). Idempotent: no pending row → no change.
 *
 * @param {string} pipelinePath
 * @param {string} url Exact URL of the pending row.
 * @param {{ref?: string, score?: string, pdf?: boolean}} [info] ref: `#NNN` or a report link (default `#--`).
 * @returns {Promise<{changed: boolean}>}
 */
export async function markProcessed(pipelinePath, url, info = {}) {
  return moveToProcessed(pipelinePath, (lines) => findPending(lines, url), (cols) => {
    const closes = closesSegment(cols);
    return `${oneLine(info.ref || '#--')} | ${url} | ${cols[1] ?? ''} | ${cols[2] ?? ''} | ${oneLine(info.score || 'N/A')} | PDF ${info.pdf ? '✅' : '❌'}${closes && ` | ${closes}`}`;
  });
}

/**
 * Move one pending row to Processed as a dead posting:
 * `- [x] ~~{url} | {company} | {role}~~ — posting expired ({reason})`.
 * Takes the whole row, not its URL: `local:` rows have none, and two rows can share one.
 * Idempotent: row not found → no change.
 *
 * @param {string} pipelinePath
 * @param {string} raw The pending row exactly as `parseInbox` returned it.
 * @param {string} reason
 * @returns {Promise<{changed: boolean}>}
 */
export async function markExpired(pipelinePath, raw, reason) {
  return moveToProcessed(pipelinePath, (lines) => lines.findIndex((l) => noCr(l) === raw && ROW_RE.exec(raw)?.[1] === ' '), (cols) => {
    const named = [cols[1], cols[2]].filter((c) => c && !/^closes:/i.test(c)); // a bare URL row has no company or role
    return `~~${[cols[0], ...named].join(' | ')}~~ — posting expired (${oneLine(reason)})`;
  });
}

/**
 * @param {string} pipelinePath
 * @param {(lines: string[]) => number} find Index of the row to move, or -1. Runs inside the lock.
 * @param {(cols: string[]) => string} body New row text after `- [x] `, from the pending row's columns.
 */
function moveToProcessed(pipelinePath, find, body) {
  return mutatePipeline(pipelinePath, (text) => {
    // Raw split: untouched lines keep their own terminators byte for byte.
    const lines = text.split(LF);
    const cr = text.includes(CR + LF) ? CR : '';
    const i = find(lines);
    if (i < 0) return null;
    const cols = noCr(lines[i]).replace(new RegExp(`^- ${reEsc(PENDING_BOX)}\\s*`), '').split('|').map((s) => s.trim());
    const done = `- ${PROCESSED_BOX} ${body(cols)}${cr}`;
    lines.splice(i, 1);
    let proc = lines.findIndex((l) => PROCESSED_HEADER_RE.test(l));
    if (proc < 0) {
      // No Processed section: add one at the end in the language of the Pending header.
      const pendingLine = lines.find((l) => PENDING_HEADER_RE.test(noCr(l)));
      const pair = (pendingLine !== undefined && SECTION_HEADERS.find((h) => new RegExp('^' + headerBody([h[0]]) + '\\s*$', 'i').test(noCr(pendingLine)))) || SECTION_HEADERS[0];
      if (lines.length && lines[lines.length - 1].trim() !== '') lines.push(cr);
      lines.push('## ' + pair[1] + cr, cr);
      proc = lines.length - 2;
    }
    // Insert directly under the header, after the blank that conventionally follows it.
    const at = lines[proc + 1] !== undefined && lines[proc + 1].trim() === '' ? proc + 2 : proc + 1;
    lines.splice(at, 0, done);
    return lines.join(LF);
  });
}

/**
 * Mark the pending row for `url` as an error in place:
 * `- [!] {original row} — Error: {reason}`. The row keeps its section and every
 * other byte of the file is untouched. Idempotent: no pending row → no change.
 *
 * @param {string} pipelinePath
 * @param {string} url Exact URL of the pending row.
 * @param {string} reason Short reason (collapsed to one line, capped at 120 chars).
 * @returns {Promise<{changed: boolean}>}
 */
export async function markError(pipelinePath, url, reason) {
  return mutatePipeline(pipelinePath, (text) => {
    const lines = text.split(LF);
    const i = findPending(lines, url);
    if (i < 0) return null;
    lines[i] = `${noCr(lines[i]).replace(new RegExp(`^- ${reEsc(PENDING_BOX)}`), `- ${ERROR_BOX}`)} — Error: ${oneLine(reason) || 'unknown'}${crOf(lines[i])}`;
    return lines.join(LF);
  });
}
