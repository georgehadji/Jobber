// tests/pdf-layout.test.mjs — lib/pdf-layout.mjs: layout problems of a finished PDF.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { join } from 'path';
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { auditLayout, checkLayout, readLayout } from '../lib/pdf-layout.mjs';

console.log('\nlib/pdf-layout.mjs — layout check of a finished PDF');

const eq = (label, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) pass(label);
  else fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

const HEIGHT = 842;
/** Lines of body text from `from` down to `to`. */
const text = (from, to) => Array.from({ length: Math.floor((to - from) / 14) + 1 }, (_, i) => ({ y: from + i * 14, left: 40, right: 500, size: 10, text: `body line ${i} of the text` }));
const line = (y, words, more = {}) => ({ y, left: 40, right: 300, size: 10, text: words, ...more });
const page = (...lines) => ({ width: 595, height: HEIGHT, lines: lines.flat() });
const codes = (...pages) => auditLayout(pages).map((f) => `${f.page} ${f.code}`);

const FULL = page(text(50, 780));
eq('two full pages are fine', codes(FULL, FULL), []);
eq('a half-full last page is fine', codes(FULL, page(text(50, 420))), []);
eq('a nearly empty last page is reported', codes(FULL, page(text(50, 100))), ['2 SHORT_LAST_PAGE']);
eq('...but a short single page is not', codes(page(text(50, 100))), []);
eq('a page that stops early is reported when another follows', codes(page(text(50, 400)), FULL), ['1 BOTTOM_GAP']);
eq('a hole in a page is reported', codes(page(text(50, 200), text(340, 780))), ['1 LARGE_GAP']);
eq('...but normal space between sections is not', codes(page(text(50, 200), text(255, 780))), []);
eq('a heading at the bottom is reported', codes(page(text(50, 740), line(770, 'Education', { size: 12 })), FULL), ['1 ORPHAN_HEADING']);
eq('...but not at the end of the document, and not body text', codes(FULL, page(text(50, 740), line(770, 'Education', { size: 12 }))), []);
eq('...nor a sentence in larger text', codes(page(text(50, 740), line(770, 'These horses serve a small but growing market.', { size: 12 })), FULL), []);
const company = (name) => line(740, name, { size: 12.5 });
const role = line(756, 'Senior Engineer');
const nextPage = (first) => page(first, text(64, 780));
eq('...nor the end of one', codes(page(text(50, 740), line(770, 'growing market.', { size: 12 })), FULL), []);
eq('...but a company name with a full stop is a heading', codes(page(text(50, 720), company('Acme Inc.')), FULL), ['1 ORPHAN_HEADING']);
eq('a job header of several lines is reported', codes(page(text(50, 720), company('Acme'), role, line(770, '2020 - 2021', { left: 450 })), FULL), ['1 ORPHAN_HEADING']);
eq('...but not when its text has started', codes(page(text(50, 720), company('Acme'), role, line(770, '• Built it', { left: 52 })), FULL), []);
eq('...also when the bullet mark is not in the text', codes(page(text(50, 720), company('Acme'), role, line(770, 'Built it', { left: 52 })), FULL), []);
eq('...nor when the short lines are the whole section', codes(page(text(50, 720), company('Skills'), line(756, 'Python, Go')), nextPage(line(50, 'Education', { size: 12.5 }))), []);
eq('text over the edge is reported', codes(page(text(50, 780), line(790, 'a long address', { right: 640 }))), ['1 OFF_PAGE']);
eq('a page without text is reported', codes(FULL, page([])), ['2 NO_TEXT']);

const foot = (n) => line(810, `Page ${n} of 2`);
eq('a footer does not make a short page look full', codes(page(text(50, 780), foot(1)), page(text(50, 100), foot(2))), ['2 SHORT_LAST_PAGE']);
eq('...nor count as a gap', codes(page(text(50, 700), foot(1)), page(text(50, 700), foot(2))), []);
eq('a footer may stand a little higher', codes(page(text(50, 700), line(740, '1')), page(text(50, 100), line(740, '2'))), ['2 SHORT_LAST_PAGE']);
for (const number of ['2', '- 2 -', 'Page 2 of 2', '2/2']) eq(`a page number on the last page only is a footer (${number})`, codes(FULL, page(text(50, 100), line(800, number))), ['2 SHORT_LAST_PAGE']);
eq('...but another number is content', codes(FULL, page(text(50, 420), line(800, '2019'))), ['2 LARGE_GAP']);
eq('...but a last line that no other page repeats is content', codes(page(text(50, 780), line(810, 'Oslo')), page(text(50, 420), line(810, 'Bergen'))), ['2 LARGE_GAP']);

/** A small PDF: for each page a list of [x, y from the top, size, words, sideways]. */
function pdf(pages, rotate = 0) {
  const objects = ['<</Type /Catalog /Pages 2 0 R>>', `<</Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}]>>`, '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>'];
  pages.forEach((lines, i) => {
    const ops = lines.map(([x, y, size, words, sideways]) => `BT /F1 ${size} Tf ${sideways ? '0 1 -1 0' : '1 0 0 1'} ${x} ${HEIGHT - y} Tm (${words}) Tj ET`).join('\n');
    objects.push(`<</Type /Page /Parent 2 0 R /Rotate ${rotate} /MediaBox [0 0 595 ${HEIGHT}] /Resources <</Font <</F1 3 0 R>>>> /Contents ${5 + i * 2} 0 R>>`, `<</Length ${ops.length}>>\nstream\n${ops}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const at = objects.map((body, i) => { const start = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return start; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objects.length + 1} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
const body = (to) => Array.from({ length: Math.floor((to - 50) / 14) + 1 }, (_, i) => [40, 50 + i * 14, 10, `line ${i}`]);

try {
  const [first] = await readLayout(pdf([[[40, 50, 18, 'Name'], [300, 50, 10, 'City'], [40, 80, 10, 'Text']]]));
  eq('reads positions from the top, and one line per row', first.lines.map((l) => [Math.round(l.y), Math.round(l.left), l.size, l.text]), [[50, 40, 18, 'Name City'], [80, 40, 10, 'Text']]);
  const label = [560, 300, 10, 'A long label set sideways in the margin', true];
  eq('sideways text is not over the edge', await checkLayout(pdf([[...body(780), label]])), []);
  eq('...while a straight line there is', (await checkLayout(pdf([[...body(780), label.slice(0, 4)]]))).map((m) => m.split(':')[0]), ['OFF_PAGE']);
  const [turned] = await readLayout(pdf([[[100, 700, 10, 'Landscape', true]]], 90));
  eq('a rotated page is read as it is shown', [turned.width, turned.height, turned.lines.map((l) => [Math.round(l.y), Math.round(l.left), l.text])], [HEIGHT, 595, [[100, 142, 'Landscape']]]);
  eq('a good PDF has no problems', await checkLayout(pdf([body(780), body(500)])), []);
  const bytes = pdf([body(780), body(90)]);
  const size = bytes.length;
  eq('a bad PDF is described in words', await checkLayout(bytes), ['SHORT_LAST_PAGE: page 2: the last page is filled only 9% of the way down']);
  eq('the bytes of the caller stay usable', bytes.length, size);
  eq('a file that is not a PDF is "not checked", never fine', (await checkLayout(Buffer.from('hello'))).map((m) => m.split(':')[0]), ['NOT_CHECKED']);
} catch (e) {
  fail(`readLayout tests crashed: ${e.stack}`);
}

// The generator prints the problems and still finishes. Playwright is a stub that returns a fixed PDF.
mkdirSync(join(ROOT, 'output'), { recursive: true });
const sandbox = mkdtempSync(join(ROOT, 'output', 'pdf-layout-test-'));
try {
  for (const dir of ['lib', 'data', 'node_modules/playwright']) mkdirSync(join(sandbox, dir), { recursive: true });
  for (const file of ['generate-pdf.mjs', 'theme-style.mjs', 'verify-cv-facts.mjs', 'lib/pdf-text.mjs', 'lib/pdf-layout.mjs']) copyFileSync(join(ROOT, file), join(sandbox, file));
  writeFileSync(join(sandbox, 'node_modules/playwright/package.json'), '{"name":"playwright","type":"module","exports":"./index.js"}');
  writeFileSync(join(sandbox, 'node_modules/playwright/index.js'), `import { readFileSync } from 'fs';
const pdf = async () => readFileSync(${JSON.stringify(join(sandbox, 'fixed.pdf'))});
const page = { async goto() {}, async evaluate() {}, pdf };
export const chromium = { launch: async () => ({ newPage: async () => page, close: async () => {} }) };`);
  writeFileSync(join(sandbox, 'in.html'), '<!doctype html><p>fixture</p>');
  const generate = (pages) => {
    writeFileSync(join(sandbox, 'fixed.pdf'), pdf(pages));
    const run = spawnSync(NODE, [join(sandbox, 'generate-pdf.mjs'), join(sandbox, 'in.html'), join(sandbox, 'out.pdf')], { cwd: sandbox, encoding: 'utf-8', timeout: 30_000 });
    return [run.status, /PDF generated/.test(run.stdout), (run.stderr.match(/PDF layout: \w+/g) ?? []).join()];
  };
  eq('generate-pdf.mjs warns about the layout and still succeeds', generate([body(780), body(90)]), [0, true, 'PDF layout: SHORT_LAST_PAGE']);
  eq('...and is silent when the layout is fine', generate([body(780), body(500)]), [0, true, '']);
} catch (e) {
  fail(`generate-pdf.mjs layout wiring crashed: ${e.stack}`);
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
