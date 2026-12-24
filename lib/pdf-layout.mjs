// @ts-check
// lib/pdf-layout.mjs — does a finished CV or cover letter look right on the page?
//
// A page count cannot tell: a two-page CV passes it with three lines on page 2,
// or with a hole where a block moved to the next page. This reads where the text
// of a finished PDF stands and names such problems. Advisory only.
//
// shortcut: it sees text, not pictures or lines, so a large picture between two
// paragraphs counts as a gap; read the drawing operators if CVs get pictures.
// Chromium also leaves out glyphs past the print area, so OFF_PAGE only shows for
// PDFs from other tools (LaTeX); compare with the HTML to catch that.

/** @typedef {{ y: number, left: number, right: number, size: number, text: string }} Line y is the baseline, from the top, in points */
/** @typedef {{ width: number, height: number, lines: Line[] }} Page */
/** @typedef {{ code: string, page: number, message: string }} Finding */

const MIN_LAST_PAGE = 1 / 3; // the last page is filled at least this far down
const MIN_FULL_PAGE = 3 / 4; // ...and every page before it this far
const MAX_GAP = 100; // points between two lines; the widest in real CVs is about 50
const HEADING_SIZE = 1.08; // a heading is at least this much larger than the body text
const MAX_HEADING_WORDS = 6;
const FOOTER_ZONE = 0.8;
const EDGE_TOLERANCE = 1; // points; a glyph's side bearing can pass the edge

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<Page[]>}
 */
export async function readLayout(bytes) {
  const { getDocumentProxy } = await import('unpdf'); // loaded late: only finished PDFs need it
  const doc = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 }); // a copy, because the reader takes the bytes over
  /** @type {Page[]} */
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const { width, height, transform: m } = page.getViewport({ scale: 1 }); // as the page is shown, so with its rotation
    /** @type {Line[]} */
    const lines = [];
    for (const item of (await page.getTextContent()).items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const [a, b, c, d, x, y] = item.transform;
      if (Math.abs(m[1] * a + m[3] * b) > Math.abs(m[0] * a + m[2] * b) / 10) continue; // sideways text is decoration, not a line
      const left = m[0] * x + m[2] * y + m[4];
      const run = { y: m[1] * x + m[3] * y + m[5], left, right: left + item.width, size: Math.hypot(c, d), text: item.str };
      const line = lines.find((l) => Math.abs(l.y - run.y) < 2);
      if (!line) lines.push(run);
      else {
        line.left = Math.min(line.left, run.left);
        line.right = Math.max(line.right, run.right);
        line.size = Math.max(line.size, run.size);
        line.text += ` ${run.text}`;
      }
    }
    pages.push({ width, height, lines: lines.sort((a, b) => a.y - b.y) });
  }
  return pages;
}

/** "2", "- 2 -", "Page 2 of 3", "2/3" */
const PAGE_NUMBER = /^(?:\p{L}+\.?\s*|[-–]\s*)?(\d+)(?:\s*(?:\/|\p{L}+)\s*\d+)?\s*[-–]?$/u;

/** The lines of each page without a footer: low on the page, and its page number or text that another page repeats there. @param {Page[]} pages */
function withoutFooters(pages) {
  const key = (/** @type {Line} */ l) => `${Math.round(l.y / 3)} ${l.text.replace(/\d+/g, '#')}`;
  const isLow = (/** @type {Page} */ p, /** @type {Line} */ l) => l.y > p.height * FOOTER_ZONE;
  const low = pages.map((p) => new Set(p.lines.filter((l) => isLow(p, l)).map(key)));
  return pages.map((p, i) => {
    let end = p.lines.length; // a footer stands last, so the first line from below that is not one ends it
    while (end && isLow(p, p.lines[end - 1])) {
      const line = p.lines[end - 1];
      const isNumber = Number(PAGE_NUMBER.exec(line.text.trim())?.[1]) === i + 1;
      if (!isNumber && !low.some((other, n) => n !== i && other.has(key(line)))) break;
      end--;
    }
    return p.lines.slice(0, end);
  });
}

/** The text size that most characters have. @param {Line[]} lines */
function bodySize(lines) {
  /** @type {Map<number, number>} */
  const chars = new Map();
  for (const l of lines) {
    const size = Math.round(l.size * 10) / 10;
    chars.set(size, (chars.get(size) ?? 0) + l.text.length);
  }
  return [...chars].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

const words = (/** @type {Line} */ l) => l.text.trim().split(/\s+/).length;

/**
 * The heading at the end of a page whose text starts on the next one. A job
 * header has up to two more short lines (role, dates) under the larger one.
 * @param {Line[]} lines
 * @param {Line | undefined} next - the first line of the next page
 * @param {number} body
 */
function strandedHeading(lines, next, body) {
  const isLarge = (/** @type {Line | undefined} */ l) => !!l && l.size > body * HEADING_SIZE;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i--) {
    const line = lines[i];
    if (isLarge(line)) {
      const text = line.text.trim(); // "Acme Inc." is a heading; the end of a wrapped sentence is not
      const isSentence = /[.,;]$/.test(text) && (words(line) > MAX_HEADING_WORDS || /^\p{Ll}/u.test(text));
      // Under a heading, short lines may be its whole text: then the next page starts with a new heading.
      const isAlone = i === lines.length - 1 || (!!next && !isLarge(next));
      const isHeader = lines.slice(i + 1).every((l) => Math.abs(l.left - line.left) < 3 || l.left > line.right);
      return !isSentence && isAlone && isHeader ? line : undefined;
    }
    if (words(line) > MAX_HEADING_WORDS || /^[^\p{L}\p{N}(]/u.test(line.text.trim())) return undefined; // body text or a bullet
  }
  return undefined;
}

const percent = (/** @type {number} */ share) => `${Math.round(share * 100)}%`;
const quote = (/** @type {string} */ text) => `"${text.length > 60 ? `${text.slice(0, 57)}...` : text}"`;

/**
 * @param {Page[]} pages
 * @returns {Finding[]} In page order.
 */
export function auditLayout(pages) {
  const content = withoutFooters(pages);
  const body = bodySize(content.flat());
  /** @type {Finding[]} */
  const findings = [];
  pages.forEach(({ width, height }, i) => {
    const page = i + 1;
    const lines = content[i];
    const add = (/** @type {string} */ code, /** @type {string} */ message) => findings.push({ code, page, message: `page ${page}: ${message}` });
    const last = lines.at(-1);
    if (!last) return add('NO_TEXT', 'there is no text on it');

    const filled = last.y / height;
    if (page < pages.length) {
      if (filled < MIN_FULL_PAGE) add('BOTTOM_GAP', `the text stops ${percent(filled)} of the way down, although the document goes on`);
      const heading = strandedHeading(lines, content[i + 1][0], body);
      if (heading) add('ORPHAN_HEADING', `the heading ${quote(heading.text)} is at the bottom, and its text is on the next page`);
    } else if (page > 1 && filled < MIN_LAST_PAGE) {
      add('SHORT_LAST_PAGE', `the last page is filled only ${percent(filled)} of the way down`);
    }
    for (const [j, line] of lines.entries()) {
      const gap = j ? line.y - lines[j - 1].y : 0;
      if (gap > MAX_GAP) add('LARGE_GAP', `there is an empty band of ${Math.round(gap)} pt above ${quote(line.text)}`);
      if (line.right > width + EDGE_TOLERANCE || line.left < -EDGE_TOLERANCE) add('OFF_PAGE', `${quote(line.text)} runs over the edge of the page`);
    }
  });
  return findings;
}

/**
 * The problems of a finished PDF, as sentences. It never throws: the PDF is
 * already written, so a check that cannot run is one more thing to report.
 * @param {Uint8Array} bytes
 * @returns {Promise<string[]>}
 */
export async function checkLayout(bytes) {
  try {
    return auditLayout(await readLayout(bytes)).map((f) => `${f.code}: ${f.message}`);
  } catch (err) {
    return [`NOT_CHECKED: the layout could not be read (${/** @type {Error} */ (err).message.split('\n')[0]})`];
  }
}
