// server/cv.mjs — turn an uploaded CV into plain text, judged by content not file name.
// Buffer in, result out. No disk, no network. PDFs are parsed in a worker with a time and memory limit.

import { Worker } from 'node:worker_threads';
import { createSlots } from './render-pdf.mjs';

export const MAX_CV_BYTES = 5 * 1024 * 1024;
export const MAX_CV_CHARS = 100_000; // no task may see more text than this; score and pdf set lower limits of their own
const PDF_TIMEOUT_MS = 8_000;
const PDF_MEMORY_BYTES = 300 * 1024 * 1024;

// Each worker may use a lot of memory, so only two run at once.
const pdfSlots = createSlots({ concurrency: 2, maxPending: 16, busy: 'Too many files are being read right now. Try again in a minute.' });

const SECTION_NAMES = new Set([
  'summary', 'profile', 'experience', 'work experience', 'professional experience', 'employment',
  'education', 'skills', 'projects',
  'certifications', 'languages', 'publications', 'awards', 'references', 'interests',
]);
const SKILLS_NAMES = new Set(['technical skills', 'core skills', 'key skills']);

const fail = (status, error) => ({ ok: false, status, error });
const WRONG_TYPE = 'That file is not a readable PDF, Markdown or plain text file.';

// jd-skill-gap only recognises a heading that is exactly "# Skills". Plain-text and PDF CVs write
// a bare "SKILLS" or "Technical Skills" line, so promote known section names to headings.
export function promoteHeadings(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const short = line.trim();
      if (short.length > 40) return line;
      const name = short.replace(/^#{1,4}\s*/, '').replace(/[:*]+$/, '').trim().toLowerCase();
      if (SKILLS_NAMES.has(name)) return '# Skills';
      return SECTION_NAMES.has(name) ? `# ${name[0].toUpperCase()}${name.slice(1)}` : line;
    })
    .join('\n');
}

/** The PDF's text, or null when it cannot be read within the limits. */
async function pdfText(buf, timeoutMs) {
  const done = await pdfSlots.acquire();
  let worker, timer, watch;
  try {
    return await new Promise((resolve) => {
      worker = new Worker(new URL('./pdf-worker.mjs', import.meta.url), {
        workerData: { bytes: buf, maxChars: MAX_CV_CHARS }, env: {}, stdout: true, stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      });
      worker.once('message', resolve);
      worker.once('error', () => resolve(null));
      worker.once('exit', () => resolve(null));
      timer = setTimeout(() => resolve(null), timeoutMs);
      // resourceLimits does not count typed arrays, which is where a small file that unpacks to gigabytes
      // grows. Only the whole process's memory shows it, so stop when that jumps.
      const start = process.memoryUsage.rss();
      watch = setInterval(() => { if (process.memoryUsage.rss() - start > PDF_MEMORY_BYTES) resolve(null); }, 20);
    });
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    await worker?.terminate();
    done();
  }
}

const count = (text, re) => (text.match(re) || []).length;
/** Real words, not a scan (no text) or a font without a character map (mostly junk characters). */
const isReadable = (text) => {
  const letters = count(text, /\p{L}/gu);
  return letters >= 20 && count(text, /[\uFFFD\p{Co}\p{Cn}]/gu) * 4 < letters;
};

/**
 * @param {Buffer} buf
 * @param {string} filename
 * @param {{pdfTimeoutMs?: number}} [opts]
 * @returns {Promise<{ok: true, text: string} | {ok: false, status: number, error: string}>}
 */
export async function readCv(buf, filename, { pdfTimeoutMs = PDF_TIMEOUT_MS } = {}) {
  const ext = /\.[^.]+$/.exec(String(filename).slice(-20).toLowerCase())?.[0] ?? '';
  if (!['.pdf', '.md', '.txt'].includes(ext)) return fail(415, WRONG_TYPE);
  if (buf.length === 0) return fail(400, 'That file is empty.');
  if (buf.length > MAX_CV_BYTES) return fail(413, 'That file is too large. The limit is 5 MB.');

  const isPdf = buf.toString('latin1', 0, 5) === '%PDF-';
  if (isPdf !== (ext === '.pdf')) return fail(415, WRONG_TYPE);
  let text;
  if (isPdf) {
    text = await pdfText(buf, pdfTimeoutMs);
    if (text === null || !isReadable(text)) return fail(422, PDF_UNREADABLE);
  } else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return fail(415, WRONG_TYPE); }
    if (text.includes('\0')) return fail(415, WRONG_TYPE);
  }
  if (text.length > MAX_CV_CHARS) return fail(413, `That CV has too much text. The limit is ${MAX_CV_CHARS.toLocaleString('en-US')} characters.`);
  return { ok: true, text: promoteHeadings(text) };
}

const PDF_UNREADABLE =
  'We could not read the text in this PDF. Many PDFs saved from design tools or scanners have no readable text. Try a Markdown or plain text copy of your CV.';
