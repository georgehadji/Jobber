// tests/machine-pdf-flag.test.mjs — STATE-MACHINES-PLAN Phase 4.5 (M17): pdf-flag machine.
// Runs the real merge-tracker.mjs and sync-pdf-flags.mjs on a throwaway tracker and compares the
// glyphs they read/write with templates/machines/pdf-flag.yml. Declaration only; nothing is enforced.
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { loadMachine, canonicalize, check } from '../lib/state-machine.mjs';

console.log('\npdf-flag state machine (Phase 4.5 / M17)');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const machine = loadMachine('pdf-flag');
const id = g => canonicalize(machine, g)?.id ?? null;

eq('loads valid: initial missing, generated is the only terminal state', [machine.initial, machine.states.filter(s => s.terminal).map(s => s.id)], ['missing', ['generated']]);
eq('the tracker glyphs map to slug ids (aliases)', [id('✅'), id('❌'), id('—'), id('-')], ['generated', 'missing', 'not-applicable', 'not-applicable']);
eq('control: a glyph outside the machine is unknown', id('📄'), null);

// fixture: three rows, one per glyph, all with a report that the manifest lists
const row = (n, co, glyph) => `| ${n} | 2026-01-0${n} | ${co} | Eng | 4.0/5 | Evaluated | ${glyph} | [${n}](reports/${n}-${co.toLowerCase()}.md) | |`;
const TRACKER = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|',
  row(1, 'Acme', '❌'), row(2, 'Globex', '—'), row(3, 'Initech', '✅'), ''].join('\n');
const INDEX = '# report\tpdf\n1\toutput/1.pdf\n2\toutput/2.pdf\n3\toutput/3.pdf\n';
const glyphs = text => text.split('\n').filter(l => /^\| \d /.test(l)).map(l => l.split('|')[7].trim());

function sandbox() {
  try {
    const tmp = mkdtempSync(join(tmpdir(), 'jobber-pdfflag-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    mkdirSync(join(tmp, 'reports'), { recursive: true });
    mkdirSync(join(tmp, 'additions'), { recursive: true });
    writeFileSync(join(tmp, 'data', 'applications.md'), TRACKER);
    writeFileSync(join(tmp, 'data', 'pdf-index.tsv'), INDEX);
    return { tmp, tracker: join(tmp, 'data', 'applications.md'), env: { ...process.env, JOBBER_TRACKER: join(tmp, 'data', 'applications.md'), JOBBER_ADDITIONS: join(tmp, 'additions'), JOBBER_PDF_INDEX: join(tmp, 'data', 'pdf-index.tsv') } };
  } catch (e) { warn(`pdf-flag sandbox could not be built: ${e.message}`); return null; }
}

// merge-tracker with nothing to add exits before it would call sync-pdf-flags, so only its own syncPdfFlags runs
{
  const sb = sandbox();
  if (sb) {
    try {
      const r = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], { cwd: sb.tmp, env: sb.env, encoding: 'utf-8', timeout: 60000 });
      const after = glyphs(readFileSync(sb.tracker, 'utf-8'));
      eq('merge-tracker upgrades both the ❌ and the — row to ✅ (shared pdfCellUpgradable rule; was ❌ only before M17)', [r.status, after], [0, ['✅', '✅', '✅']]);
      eq('...both are declared edges of the machine (missing and not-applicable -> generated)',
        [check(machine, '❌', '✅').kind, check(machine, '—', '✅').kind], ['forward', 'forward']);
    } finally { rmSync(sb.tmp, { recursive: true, force: true }); }
  }
}
{
  const sb = sandbox();
  if (sb) {
    try {
      const r = spawnSync(NODE, [join(ROOT, 'sync-pdf-flags.mjs')], { cwd: sb.tmp, env: sb.env, encoding: 'utf-8', timeout: 60000 });
      eq('control: sync-pdf-flags upgrades BOTH ❌ and — (the asymmetry is real, not a fixture artefact)', [r.status, glyphs(readFileSync(sb.tracker, 'utf-8'))], [0, ['✅', '✅', '✅']]);
    } finally { rmSync(sb.tmp, { recursive: true, force: true }); }
  }
}
{
  // one-way: with an EMPTY manifest nothing downgrades ✅ (no writer produces ❌/— from ✅)
  const sb = sandbox();
  if (sb) {
    try {
      writeFileSync(sb.env.JOBBER_PDF_INDEX, '# report\tpdf\n');
      for (const script of ['merge-tracker.mjs', 'sync-pdf-flags.mjs']) spawnSync(NODE, [join(ROOT, script)], { cwd: sb.tmp, env: sb.env, encoding: 'utf-8', timeout: 60000 });
      eq('one-way: with no PDFs indexed, neither writer changes any glyph (including the ✅ row)', glyphs(readFileSync(sb.tracker, 'utf-8')), ['❌', '—', '✅']);
    } finally { rmSync(sb.tmp, { recursive: true, force: true }); }
  }
}

// Phase 4.5 swap: the two writers derive their glyphs from the registry, so NO glyph literal is assigned
// to a pdf field any more (source text; a stray literal fails closed, a comment mention is a false positive).
const PDF_LITERAL = [/\bpdf(?:\s*:|\])\s*=?\s*'([^']+)'/g, /parts\[colmap\.pdf\]\s*=\s*'([^']+)'/g, /\.pdf\s*!==?\s*'([^']+)'/g];
const literals = src => [...new Set(PDF_LITERAL.flatMap(re => [...src.matchAll(re)].map(m => m[1])))];
for (const f of ['merge-tracker.mjs', 'sync-pdf-flags.mjs']) {
  const src = readFileSync(join(ROOT, f), 'utf-8');
  eq(`${f}: no glyph literal is assigned to or compared with a pdf field (derived from the registry)`, literals(src), []);
  eq(`${f}: reads the glyphs through the pdf-flag machine`, /loadMachine\('pdf-flag'\)/.test(src) && /stateAlias\(/.test(src), true);
  eq(`control: the same scan finds a re-introduced literal in ${f}`, literals(`${src}\nrow.pdf !== '\u2705'; x = { pdf: '\u274c' };`).sort(), ['\u2705', '\u274c']);
}
// the registry-derived values are the glyphs the tracker has always held
{
  const { stateAlias } = await import('../lib/machine-vocab.mjs');
  eq('stateAlias yields the historical glyphs (generated ✅, missing ❌, not-applicable —)',
    [stateAlias(machine, 'generated'), stateAlias(machine, 'missing'), stateAlias(machine, 'not-applicable')], ['\u2705', '\u274c', '\u2014']);
  let msg = null; try { stateAlias(machine, 'nope'); } catch (e) { msg = e.message; }
  eq('control: an unknown state id throws instead of yielding undefined', /no state "nope"/.test(msg ?? ''), true);
}
// the cell can also hold a path or be blank: a blank cell is `missing` (both writers upgrade it); a path is unknown -> flagged, never overwritten
{
  const mk = (n, co, cell) => `| ${n} | 2026-01-0${n} | ${co} | Eng | 4.0/5 | Evaluated | ${cell} | [${n}](reports/${n}-${co.toLowerCase()}.md) | |`;
  const tracker = ['# Applications Tracker', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|------|---------|------|-------|--------|-----|--------|-------|',
    mk(1, 'Acme', 'output/a.pdf'), mk(2, 'Globex', ''), ''].join('\n');
  const run = script => {
    const sb = sandbox();
    if (!sb) return null;
    try {
      writeFileSync(sb.tracker, tracker);
      spawnSync(NODE, [join(ROOT, script)], { cwd: sb.tmp, env: sb.env, encoding: 'utf-8', timeout: 60000 });
      return glyphs(readFileSync(sb.tracker, 'utf-8'));
    } finally { rmSync(sb.tmp, { recursive: true, force: true }); }
  };
  const m = run('merge-tracker.mjs'), sy = run('sync-pdf-flags.mjs');
  if (m && sy) {
    eq('merge-tracker leaves a path-valued PDF cell alone and upgrades a blank (missing) one', m, ['output/a.pdf', '\u2705']);
    eq('sync-pdf-flags agrees: path untouched, blank upgraded (M17: no more overwriting a path)', sy, ['output/a.pdf', '\u2705']);
  }
}
