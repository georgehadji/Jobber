// tests/hosted-cv.test.mjs — reading an uploaded CV: PDFs from different producers, hostile files,
// section names, and the page's own sample job.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { pass, fail, warn, NODE, ROOT } from './helpers.mjs';
import { readCv } from '../server/cv.mjs';
import { runGap } from '../server/gap.mjs';
import { deriveRoles } from '../server/scan.mjs';

console.log('\nhosted server (reading a CV)');

const obj = (n, dict, stream) => Buffer.concat([Buffer.from(`${n} 0 obj\n${dict}\n`), ...(stream ? [Buffer.from('stream\n'), stream, Buffer.from('\nendstream\n')] : []), Buffer.from('endobj\n')]);
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>';
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
const TEXT = Buffer.from('BT /F1 12 Tf 72 720 Td (Ada Lovelace) Tj 0 -14 Td (Technical Skills) Tj 0 -14 Td (Python, Tableau) Tj 0 -14 Td (Experience) Tj 0 -14 Td (Data Analyst, Acme) Tj ET');
const EOF_MARK = Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
const classic = (content, dict = `<< /Length ${content.length} >>`) => Buffer.concat([Buffer.from('%PDF-1.4\n'), obj(1, CATALOG), obj(2, PAGES), obj(3, PAGE), obj(4, dict, content), obj(5, FONT), EOF_MARK]);

/** The same page the way Word and LaTeX write it: objects packed in a compressed object stream, compressed xref. */
function packed() {
  const inner = [CATALOG, PAGES, PAGE, FONT];
  const nums = [1, 2, 3, 5];
  let at = 0;
  const index = inner.map((s, i) => { const e = `${nums[i]} ${at}`; at += s.length + 1; return e; }).join(' ') + ' ';
  const body = deflateSync(Buffer.from(index + inner.join(' ') + ' '));
  const parts = [Buffer.from('%PDF-1.5\n')];
  const offset = {};
  const add = (n, b) => { offset[n] = parts.reduce((a, p) => a + p.length, 0); parts.push(b); };
  add(4, obj(4, `<< /Length ${TEXT.length} >>`, TEXT));
  add(6, obj(6, `<< /Type /ObjStm /N 4 /First ${index.length} /Filter /FlateDecode /Length ${body.length} >>`, body));
  const start = parts.reduce((a, p) => a + p.length, 0);
  const row = (type, a, b) => Buffer.from([type, a >> 8, a & 255, b]);
  const xref = deflateSync(Buffer.concat([row(0, 0, 255), row(2, 6, 0), row(2, 6, 1), row(2, 6, 2), row(1, offset[4], 0), row(2, 6, 3), row(1, offset[6], 0), row(1, start, 0)]));
  parts.push(obj(7, `<< /Type /XRef /Size 8 /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /Length ${xref.length} >>`, xref), Buffer.from(`startxref\n${start}\n%%EOF\n`));
  return Buffer.concat(parts);
}

// 1. Readable PDFs that are not Chromium's own.
try {
  const bad = [];
  for (const [name, buf] of Object.entries({ 'plain strings, Helvetica': classic(TEXT), 'compressed object stream': packed() })) {
    const r = await readCv(buf, 'cv.pdf');
    const gap = r.ok ? runGap(r.text, '# Requirements\n- Python, Kubernetes') : {};
    if (!r.ok || !r.text.includes('Ada Lovelace\n') || deriveRoles(r.text).join() !== 'Data Analyst' || gap.existing?.join() !== 'Python' || gap.gap?.join() !== 'Kubernetes') bad.push(`${name}: ${JSON.stringify(r)}`);
  }
  if (!bad.length) pass('PDF: plain text strings and compressed object streams are read, line by line, and "Technical Skills" counts as the skills section');
  else fail(`PDF reading: ${bad.join('; ')}`);
} catch (e) { fail(`PDF reading test crashed: ${e.stack || e.message}`); }

// 2. No text layer (a scan) is refused with the reason.
try {
  const r = await readCv(classic(Buffer.from('0 0 100 100 re f')), 'scan.pdf');
  if (r.status === 422 && /could not read the text/.test(r.error)) pass('PDF: a page without text is 422 with a reason');
  else fail(`scan: ${JSON.stringify(r)}`);
} catch (e) { fail(`scan test crashed: ${e.message}`); }

// 3. Hostile files. While they are read, the main thread must keep running: a timer shows the longest pause.
try {
  let last = Date.now(), pause = 0;
  const beat = setInterval(() => { pause = Math.max(pause, Date.now() - last); last = Date.now(); }, 10);
  const z = deflateSync(Buffer.alloc(16 * 1024 * 1024, 32));
  const bomb = classic(z, `<< /Filter /FlateDecode /Length ${z.length} >>`);
  const results = {
    'unclosed objects': await readCv(Buffer.from('%PDF-1.4\n' + '1 0 obj\n'.repeat(300_000)), 'a.pdf'),
    'unpacks to blanks': await readCv(bomb, 'b.pdf'),
    'time limit': await readCv(classic(TEXT), 'c.pdf', { pdfTimeoutMs: 1 }),
  };
  clearInterval(beat);
  const wrong = Object.entries(results).filter(([, r]) => r.status !== 422).map(([n, r]) => `${n}: ${r.status ?? 'accepted'}`);
  if (!wrong.length && pause < 1000) pass(`hostile PDFs end in 422 and the server keeps running meanwhile (longest pause ${pause} ms)`);
  else fail(`hostile PDFs: ${wrong.join('; ')} pause ${pause} ms`);

  const t0 = Date.now();
  const huge = await readCv(Buffer.alloc(5_000_000, 65), 'a.txt');
  deriveRoles('A'.repeat(100_000)); deriveRoles('Aa '.repeat(33_000));
  const ms = Date.now() - t0;
  if (huge.status === 413 && ms < 2000) pass(`5 MB of letters is refused, and the longest accepted text is searched for titles in ${ms} ms`);
  else fail(`long text: ${huge.status}, ${ms} ms`);
} catch (e) { fail(`hostile file test crashed: ${e.stack || e.message}`); }

// 4. "Use a sample job" on the page must work with the skill gap check.
try {
  const src = readFileSync(new URL('../site/app.js', import.meta.url), 'utf8');
  const lines = /const SAMPLE_JOB = (\[[\s\S]*?\])\.join\("\\n"\);/.exec(src);
  if (!lines) fail('sample job: not found in site/app.js');
  else {
    const r = runGap('# Skills\nSQL\n', JSON.parse(lines[1]).join('\n'));
    if (r.existing.join() === 'SQL' && r.gap.join() === 'Tableau' && r.jobSkillCount === 2) pass('sample job: the skill gap check finds SQL and Tableau in it');
    else fail(`sample job: ${JSON.stringify(r)}`);
  }
} catch (e) { fail(`sample job test crashed: ${e.message}`); }

// 5. Scripts started through a linked folder must still run (they once did nothing and exited 0).
let link = null;
const dir = mkdtempSync(join(tmpdir(), 'jobber-link-'));
try { symlinkSync(ROOT, join(dir, 'repo'), 'junction'); link = join(dir, 'repo'); } catch (e) { warn(`cannot make a folder link here: ${e.message}`); }
try {
  if (link) {
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
    const cv = spawnSync(NODE, [join(link, 'build-cv-html.mjs')], { env, encoding: 'utf8', timeout: 20_000 });
    const srv = spawnSync(NODE, [join(link, 'server', 'index.mjs')], { env, encoding: 'utf8', timeout: 20_000 });
    if (cv.status === 1 && /Usage:/.test(cv.stderr + cv.stdout) && srv.status === 1 && /Refusing to start/.test(srv.stderr)) pass('linked folder: build-cv-html.mjs and server/index.mjs run when started through a link');
    else fail(`linked folder: cv ${cv.status} "${(cv.stderr + cv.stdout).slice(0, 80)}", server ${srv.status} "${srv.stderr.slice(0, 80)}"`);
  }
} catch (e) { fail(`linked folder test crashed: ${e.message}`); }
finally {
  if (link) unlinkSync(link);          // only the link; the folder it points to stays
  rmSync(dir, { recursive: true, force: true });
}
