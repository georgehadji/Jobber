// tests/web-states.test.mjs — the web app's compiled-in registry block (gen-web-states.mjs).
//   - the block inside web/src/lib/core/state-model.ts equals a fresh render of templates/states.yml
//   - controls: a tampered registry renders a DIFFERENT block; --check on a stale copy exits 1 with
//     the regenerate hint; a file without the markers is reported, not silently accepted
//   - validate-state-machines.mjs reports a stale block (rule 3), and does not on the fresh copy
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, cpSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { loadMachine } from '../lib/state-machine.mjs';
import { renderBlock, applyBlock, dashboardGroups, legitimacyTiers, OUT_REL, BEGIN, END } from '../gen-web-states.mjs';

console.log('\nweb compiled-in state registry (gen-web-states.mjs)');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const norm = t => t.replace(/\r\n/g, '\n');
const machine = loadMachine('application-status');
const groups = dashboardGroups(ROOT);
const committed = norm(readFileSync(join(ROOT, OUT_REL), 'utf-8'));
const legit = loadMachine('legitimacy-tier');
const tiers = legitimacyTiers(legit);
const fresh = renderBlock(machine, groups, tiers);

eq('state-model.ts carries exactly one fresh registry block', [committed.split(BEGIN).length - 1, committed.includes(fresh)], [1, true]);
eq('applying the fresh block to the committed file is a no-op', applyBlock(committed, fresh), { found: true, text: committed });
eq('every registry id appears in STATE_ID and the fallback document', machine.states.every(s => fresh.includes(`{ id: "${s.id}", label: "${s.label}"`) && fresh.includes(`"${s.id}":`)), true);

eq('the fallback carries initial, policy and every terminal flag of the registry',
  [fresh.includes(`initial: "${machine.initial}",`), Object.entries(machine.policy).every(([k, v]) => fresh.includes(`${k}: "${v}"`)), machine.states.every(s => fresh.includes(`{ id: "${s.id}", label: "${s.label}", aliases: ${JSON.stringify(s.aliases).replace(/","/g, '", "')}, description: ${JSON.stringify(s.description)}, terminal: ${s.terminal},`))],
  [true, true, true]);
const otherPolicy = { ...machine, policy: { ...machine.policy, backward_between_live: 'forbidden' } };
eq('control: a registry with a different policy renders a DIFFERENT block', renderBlock(otherPolicy, groups, tiers) !== fresh, true);
const otherTerminal = { ...machine, states: machine.states.map((s, i) => (i === 0 ? { ...s, terminal: !s.terminal } : s)) };
eq('control: a registry with one terminal flag flipped renders a DIFFERENT block', renderBlock(otherTerminal, groups, tiers) !== fresh, true);
const tampered = { ...machine, states: machine.states.map((s, i) => (i === 0 ? { ...s, label: s.label + 'X' } : s)) };
eq('control: one changed label renders a DIFFERENT block (staleness is detectable)', renderBlock(tampered, groups, tiers) !== fresh, true);
const lessEdge = { ...machine, transitions: { ...machine.transitions, applied: [] } };
eq('control: one removed edge renders a DIFFERENT block', renderBlock(lessEdge, groups, tiers) !== fresh, true);
eq('the block carries every legitimacy tier id, label, alias and tone from the registry',
  legit.states.every(st => { const t = tiers.find(x => x.id === st.id); return fresh.includes(`{ id: ${JSON.stringify(st.id)}, label: ${JSON.stringify(st.label)}, aliases: [${st.aliases.map(a => JSON.stringify(a)).join(', ')}], tone: ${JSON.stringify(t.tone)} },`); }), true);
eq('legitimacy tiers: the three tiers map good/warn/bad and unconfirmed is muted', tiers.map(t => [t.id, t.tone]),
  [['unconfirmed', 'muted'], ['high-confidence', 'good'], ['proceed-with-caution', 'warn'], ['suspicious', 'bad']]);
eq('control: one changed tier tone renders a DIFFERENT block', renderBlock(machine, groups, tiers.map((t, i) => (i === 1 ? { ...t, tone: 'bad' } : t))) !== fresh, true);
eq('control: one dropped tier alias renders a DIFFERENT block', renderBlock(machine, groups, tiers.map((t, i) => (i === 1 ? { ...t, aliases: t.aliases.slice(1) } : t))) !== fresh, true);
eq('control: a tier with no tone group is refused, naming it', (() => { try { legitimacyTiers({ ...legit, groups: { ...legit.groups, muted: [] } }); return 'accepted'; } catch (e) { return /unconfirmed/.test(e.message) ? 'refused' : e.message; } })(), 'refused');
eq('control: a file without the markers is not found (never treated as fresh)', applyBlock('const x = 1;\n', fresh).found, false);

const cli = spawnSync(NODE, [join(ROOT, 'gen-web-states.mjs'), '--check'], { encoding: 'utf-8' });
eq('gen-web-states.mjs --check exits 0 on the committed file', [cli.status, cli.stderr], [0, '']);

// Stale copies in a throwaway root (setup failure is a warn, never a pass).
let tmp;
try {
  tmp = mkdtempSync(join(tmpdir(), 'web-states-'));
  mkdirSync(join(tmp, 'templates'), { recursive: true });
  mkdirSync(join(tmp, dirname(OUT_REL)), { recursive: true });
  cpSync(join(ROOT, 'templates/states.yml'), join(tmp, 'templates/states.yml'));
  mkdirSync(join(tmp, 'templates/machines'), { recursive: true });
  cpSync(join(ROOT, 'templates/machines/legitimacy-tier.yml'), join(tmp, 'templates/machines/legitimacy-tier.yml'));
  writeFileSync(join(tmp, OUT_REL), committed);
} catch (e) {
  warn(`web-states sandbox could not be built: ${e.message}`);
  tmp = null;
}
if (tmp) {
  try {
    const run = () => spawnSync(NODE, [join(ROOT, 'gen-web-states.mjs'), '--check', '--root', tmp], { encoding: 'utf-8' });
    eq('--check on a fresh copy exits 0', run().status, 0);
    writeFileSync(join(tmp, OUT_REL), committed.replace('label: "Applied"', 'label: "Applied2"'));
    const stale = run();
    eq('control: --check on a hand-edited copy exits 1 with the regenerate hint', [stale.status, /Run: node gen-web-states\.mjs/.test(stale.stderr)], [1, true]);
    writeFileSync(join(tmp, OUT_REL), committed);
    const yml = readFileSync(join(tmp, 'templates/states.yml'), 'utf-8');
    writeFileSync(join(tmp, 'templates/states.yml'), yml.replace('label: Offer', 'label: Offer2'));
    eq('control: --check after the registry changed (block not regenerated) exits 1', run().status, 1);
    eq('rewrite mode regenerates, then --check passes again', [spawnSync(NODE, [join(ROOT, 'gen-web-states.mjs'), '--root', tmp]).status, run().status], [0, 0]);
    const kept = norm(readFileSync(join(tmp, OUT_REL), 'utf-8'));
    eq('rewrite mode touches only the block (the hand-written rest of the file is unchanged)',
      [kept.slice(0, kept.indexOf(BEGIN)), kept.slice(kept.indexOf(END))], [committed.slice(0, committed.indexOf(BEGIN)), committed.slice(committed.indexOf(END))]);
    writeFileSync(join(tmp, OUT_REL), committed.replace(END, '// end'));
    const noMarker = run();
    eq('control: --check on a file whose end marker is gone exits 2 and says so', [noMarker.status, /marker lines not found/.test(noMarker.stderr)], [2, true]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
