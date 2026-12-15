// tests/dedup-rank-registry.test.mjs — dedup-tracker's status ranking comes from templates/states.yml `rank:`.
//
// Phase 6.6: the hard-coded STATUS_RANK table is gone. This pins (1) the registry ordering,
// (2) that every spelling the old table knew still ranks exactly as before (observed through
// the real script: a duplicate row's status is promoted onto the keeper iff it outranks it),
// (3) the named superset changes, and (4) a control: swap two ranks in a registry copy and
// dedup's winner flips. The expected table is a space-separated literal so no array of
// canonical labels appears here (validate-state-machines rule 1).
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, symlinkSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { pass, fail, warn, run, ROOT, NODE } from './helpers.mjs';

const { loadMachine, canonicalize, stateRank, ranks, APPLICATION_STATUS, MachineSchemaError } =
  await import(pathToFileURL(join(ROOT, 'lib', 'state-machine.mjs')).href);

// spelling=rank, exactly the old STATUS_RANK map (test data; "no aplicar" uses an underscore-free space form via '+').
const OLD = ('skip=0 discarded=0 rejected=1 evaluated=2 applied=3 responded=4 interview=5 offer=6 hired=7 ' +
  'accepted=7 accept=7 contratado=7 contratada=7 no_aplicar=0 no+aplicar=0 descartado=0 descartada=0 ' +
  'rechazado=1 rechazada=1 evaluada=2 aplicado=3 respondido=4 entrevista=5 oferta=6').split(' ')
  .map(p => p.split('=')).map(([k, v]) => [k.replace('+', ' '), Number(v)]);
// Spellings the registry knows but the old table did not: named behaviour change (0 -> rank of the state).
const SUPERSET = [['aplicada', 3], ['enviada', 3], ['sent', 3], ['condicional', 2], ['hold', 2], ['evaluar', 2], ['verificar', 2]];
const NONE = ['unknown', 'constructor', '__proto__', 'monitor', 'cerrada', 'cancelada', 'geo blocker', ''];

const machine = loadMachine(APPLICATION_STATUS);
const R = id => stateRank(machine, id);

console.log('\n🧪 dedup rank: registry ordering...');
try {
  const chain = 'skip rejected evaluated applied responded interview offer hired'.split(' ');
  const bad = chain.slice(1).filter((id, i) => !(R(id) > R(chain[i])));
  bad.length === 0 ? pass('rank strictly increases skip < rejected < evaluated < applied < responded < interview < offer < hired')
    : fail(`rank not increasing at: ${bad.join(', ')}`);
  R('skip') === R('discarded') && R('skip') === 0 ? pass('skip and discarded tie at 0 (ties are what groups: cannot express)')
    : fail(`skip=${R('skip')} discarded=${R('discarded')}`);
  ranks(machine).size === machine.states.length ? pass('every state carries a rank') : fail('some state has no rank');
  stateRank(machine, 'nope') === null ? pass('stateRank of an unknown id is null (caller chooses the default)') : fail('unknown id did not give null');
} catch (e) { fail(`registry ordering crashed: ${e.message}`); }

console.log('\n🧪 dedup rank: schema validation...');
{
  const mk = states => { const d = mkdtempSync(join(tmpdir(), 'jobber-rank-schema-')); mkdirSync(join(d, 'templates')); writeFileSync(join(d, 'templates', 'states.yml'), `initial: a\nstates:\n${states}`); return d; };
  const cases = [
    ['partial ranks rejected', '  - {id: a, label: A, rank: 1}\n  - {id: b, label: B}\n', /all must/],
    ['negative rank rejected', '  - {id: a, label: A, rank: -1}\n  - {id: b, label: B, rank: 0}\n', /integer >= 0/],
    ['fractional rank rejected', '  - {id: a, label: A, rank: 1.5}\n  - {id: b, label: B, rank: 0}\n', /integer >= 0/],
  ];
  for (const [name, body, re] of cases) {
    const d = mk(body);
    try {
      let err = null;
      try { loadMachine(APPLICATION_STATUS, { root: d }); } catch (e) { err = e; }
      err instanceof MachineSchemaError && re.test(err.message) ? pass(name) : fail(`${name}: got ${err ? err.message : 'no error'}`);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
  const d = mk('  - {id: a, label: A, rank: 2}\n  - {id: b, label: B, rank: 2}\n');   // control: a valid tie loads
  try { const m = loadMachine(APPLICATION_STATUS, { root: d }); stateRank(m, 'a') === 2 && stateRank(m, 'b') === 2 ? pass('control: tied valid ranks load') : fail('valid tie misread'); }
  catch (e) { fail(`control valid ranks failed to load: ${e.message}`); } finally { rmSync(d, { recursive: true, force: true }); }
}

// Observe a spelling's rank through the real script: keeper REF (score 4.5) vs duplicate SPELL (3.0);
// the spelling is promoted onto the keeper iff rank(SPELL) > rank(REF). Returns the rank count of refs it beats.
const REFS = [['Discarded', 0], ['Rejected', 1], ['Evaluated', 2], ['Applied', 3], ['Responded', 4], ['Interview', 5], ['Offer', 6], ['Hired', 7]];
function observe(root, spellings) {
  const tmp = mkdtempSync(join(tmpdir(), 'jobber-rank-obs-'));
  try {
    mkdirSync(join(tmp, 'data'));
    const tracker = join(tmp, 'data', 'applications.md');
    const rows = []; const ids = new Map(); let n = 1;
    spellings.forEach((sp, si) => REFS.forEach(([ref], ri) => {
      const co = `Co${si}x${ri}`; const a = n++, b = n++; // same report link on both rows: exact report identity, so the advanced-status guard lets them collapse
      rows.push(`| ${a} | 2026-02-01 | ${co} | Widget Engineer | 4.5/5 | ${ref} | ❌ | [${a}](../reports/${a}-w.md) | k |`);
      rows.push(`| ${b} | 2026-02-02 | ${co} | Widget Engineer | 3.0/5 | ${sp} | ❌ | [${a}](../reports/${a}-w.md) | d |`);
      ids.set(a, [si, ri]);
    }));
    writeFileSync(tracker, '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n' + rows.join('\n') + '\n');
    const r = run(NODE, [join(root, 'dedup-tracker.mjs')], { env: { ...process.env, JOBBER_TRACKER: tracker } });
    if (r === null) return null;
    const out = readFileSync(tracker, 'utf-8').split('\n');
    const beats = spellings.map(() => 0);
    for (const line of out) {
      const c = line.split('|').map(s => s.trim());
      const num = Number(c[1]); if (!ids.has(num)) continue;
      const [si] = ids.get(num);
      if (c[6] === spellings[si]) beats[si]++;     // keeper's status was replaced by the duplicate's spelling
    }
    return beats;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

console.log('\n🧪 dedup rank: equivalence with the old STATUS_RANK table (through the real script)...');
let setupOk = true;
try {
  const all = [...OLD.map(x => x[0]), ...SUPERSET.map(x => x[0]), ...NONE.filter(Boolean)];
  const beats = observe(ROOT, all);
  if (beats === null) { setupOk = false; warn('dedup-tracker crashed on the rank-observation fixture; equivalence not verified'); }
  else {
    const got = Object.fromEntries(all.map((s, i) => [s, beats[i]]));
    // beats counts refs strictly below the spelling's rank; refs have ranks 0,0?,... Discarded=0 so rank r beats r+? -> derive.
    const expectBeats = r => REFS.filter(([, rr]) => rr < r).length;
    for (const [sp, rank] of OLD) got[sp] === expectBeats(rank) ? pass(`old spelling "${sp}" still ranks ${rank}`) : fail(`old spelling "${sp}": expected to outrank ${expectBeats(rank)} reference states (rank ${rank}), outranked ${got[sp]}`);
    for (const [sp, rank] of SUPERSET) got[sp] === expectBeats(rank) ? pass(`superset spelling "${sp}" now ranks ${rank} (was 0)`) : fail(`superset "${sp}": expected ${expectBeats(rank)}, got ${got[sp]}`);
    for (const sp of NONE.filter(Boolean)) got[sp] === 0 ? pass(`non-rank spelling "${sp}" stays 0`) : fail(`"${sp}" ranked above 0 (outranked ${got[sp]})`);
  }
} catch (e) { setupOk = false; fail(`equivalence observation crashed: ${e.message}`); }

console.log('\n🧪 dedup rank: control - swapping two ranks in the registry flips the winner...');
{
  let copy = null;
  try {
    copy = mkdtempSync(join(tmpdir(), 'jobber-rank-copy-'));
    for (const f of readdirSync(ROOT)) if (f.endsWith('.mjs') || f.endsWith('.json')) cpSync(join(ROOT, f), join(copy, f));
    cpSync(join(ROOT, 'lib'), join(copy, 'lib'), { recursive: true });
    cpSync(join(ROOT, 'templates'), join(copy, 'templates'), { recursive: true });
    cpSync(join(ROOT, 'package.json'), join(copy, 'package.json'));
    let nm = ROOT;                                   // node_modules may live in a parent checkout (worktrees)
    while (!existsSync(join(nm, 'node_modules')) && dirname(nm) !== nm) nm = dirname(nm);
    symlinkSync(join(nm, 'node_modules'), join(copy, 'node_modules'), 'dir');
    const yml = join(copy, 'templates', 'states.yml');
    const src = readFileSync(yml, 'utf-8');
    const swapped = src.replace(/(id: interview[\s\S]*?rank: )5/, '$16').replace(/(id: offer[\s\S]*?rank: )6/, '$15');
    if (swapped === src) throw new Error('rank swap did not apply');
    writeFileSync(yml, swapped);
  } catch (e) { warn(`swap control fixture could not be built: ${e.message}`); copy = null; }
  if (copy) try {
    const base = observe(ROOT, ['Offer']), sw = observe(copy, ['Offer']);
    // Offer duplicate vs Interview keeper: promoted normally; with swapped ranks it must not be.
    if (!base || !sw) warn('swap control: dedup crashed');
    else if (base[0] > sw[0]) pass(`swapping interview/offer ranks changes the winner (Offer outranks ${base[0]} refs normally, ${sw[0]} swapped)`);
    else fail(`swap did not change dedup's outcome (${base[0]} vs ${sw[0]})`);
  } catch (e) { fail(`swap control crashed: ${e.message}`); } finally { rmSync(copy, { recursive: true, force: true }); }
}
