// tests/pdf-flag-upgrade.test.mjs — M17: one shared rule (lib/pdf-flag.mjs) for upgrading the tracker PDF cell.
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { pdfCellUpgradable, pdfCellKnown } from '../lib/pdf-flag.mjs';

console.log('\npdf-flag upgrade rule (M17)');
const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));

// unit: identity per cell (upgradable, known)
const CELLS = [['❌', true, true], ['—', true, true], ['-', true, true], ['  ❌ ', true, true], ['', true, true],
  ['✅', false, true], ['output/a.pdf', false, false], ['local:output/a.pdf', false, false], ['garbage', false, false]];
for (const [cell, up, known] of CELLS) eq(`cell ${JSON.stringify(cell)}: [upgradable, known]`, [pdfCellUpgradable(cell), pdfCellKnown(cell)], [up, known]);
eq('null/undefined cell reads as empty (missing)', [pdfCellUpgradable(null), pdfCellUpgradable(undefined)], [true, true]);

// spawned behaviour
const G = '✅', X = '❌', D = '—';
const row = (n, co, cell) => `| ${n} | 2026-01-0${n} | ${co} | Eng | 4.0/5 | Evaluated | ${cell} | [${n}](reports/${n}-${co.toLowerCase()}.md) | |`;
const CASES = [[1, 'Acme', X], [2, 'Globex', D], [3, 'Initech', '-'], [4, 'Hooli', G], [5, 'Pied', 'output/p.pdf'], [6, 'Umbrella', X]]; // 6 has no manifest entry
const TRACKER = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|',
  ...CASES.map(c => row(...c)), ''].join('\n');
const INDEX = '# report\tpdf\n1\to/1.pdf\n2\to/2.pdf\n3\to/3.pdf\n4\to/4.pdf\n5\to/5.pdf\n';
const cells = t => t.split('\n').filter(l => /^\| \d /.test(l)).map(l => l.split('|')[7].trim());
const WANT = [G, G, G, G, 'output/p.pdf', X];

for (const script of ['merge-tracker.mjs', 'sync-pdf-flags.mjs']) {
  let tmp, env, tracker;
  try {
    tmp = mkdtempSync(join(tmpdir(), 'jobber-pdfup-'));
    mkdirSync(join(tmp, 'data'), { recursive: true }); mkdirSync(join(tmp, 'reports'), { recursive: true }); mkdirSync(join(tmp, 'additions'), { recursive: true });
    tracker = join(tmp, 'data', 'applications.md');
    writeFileSync(tracker, TRACKER); writeFileSync(join(tmp, 'data', 'pdf-index.tsv'), INDEX);
    env = { ...process.env, JOBBER_TRACKER: tracker, JOBBER_ADDITIONS: join(tmp, 'additions'), JOBBER_PDF_INDEX: join(tmp, 'data', 'pdf-index.tsv') };
  } catch (e) { warn(`${script}: fixture could not be built: ${e.message}`); continue; }
  try {
    const r = spawnSync(NODE, [join(ROOT, script)], { cwd: tmp, env, encoding: 'utf-8', timeout: 60000 });
    eq(`${script}: ❌ — - upgraded; ✅ stays; path untouched; unindexed row untouched (exit 0)`, [r.status, cells(readFileSync(tracker, 'utf-8'))], [0, WANT]);
    eq(`${script}: the unknown path cell is reported by name`, /Pied/.test(r.stdout) && /output\/p\.pdf/.test(r.stdout), true);
    eq(`control: ${script} does not report the upgradable rows as unrecognised`, /unrecognised PDF cell "(❌|—|-|✅)"/.test(r.stdout), false);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// A tracker without a PDF column (PDF is not a required header): the sync must not add a cell.
{
  const head = '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | Report | Notes |\n|---|------|---------|------|-------|--------|--------|-------|\n';
  const noPdfCol = `${head}| 1 | 2026-01-01 | Acme | Eng | 4.0/5 | Evaluated | [1](reports/1-acme.md) | keep me |\n`;
  const withCol = TRACKER;
  const merge = (text) => {
    let tmp, env, tracker;
    try {
      tmp = mkdtempSync(join(tmpdir(), 'jobber-pdfcol-'));
      for (const d of ['data', 'reports', 'additions']) mkdirSync(join(tmp, d));
      tracker = join(tmp, 'data', 'applications.md');
      writeFileSync(tracker, text); writeFileSync(join(tmp, 'data', 'pdf-index.tsv'), INDEX);
      env = { ...process.env, JOBBER_TRACKER: tracker, JOBBER_ADDITIONS: join(tmp, 'additions'), JOBBER_PDF_INDEX: join(tmp, 'data', 'pdf-index.tsv') };
    } catch (e) { warn(`no-PDF-column fixture could not be built: ${e.message}`); return null; }
    try {
      const r = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], { cwd: tmp, env, encoding: 'utf-8', timeout: 60000 });
      return { status: r.status, text: readFileSync(tracker, 'utf-8') };
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  };
  const bare = merge(noPdfCol), control = merge(withCol);
  if (bare) eq('merge-tracker leaves a tracker without a PDF column unchanged', [bare.status, bare.text], [0, noPdfCol]);
  if (control) eq('control: the same index does upgrade a tracker that has the column', [control.status, cells(control.text)[0]], [0, G]);
}
