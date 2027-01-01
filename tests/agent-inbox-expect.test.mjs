// tests/agent-inbox-expect.test.mjs — M16: `resolve N --expect "<text>"` closes the positional hazard.
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';

console.log('\nagent-inbox resolve --expect (M16)');

let tmp;
try { tmp = mkdtempSync(join(tmpdir(), 'jobber-inbox-expect-')); } catch (e) { warn(`agent-inbox --expect sandbox could not be built: ${e.message}`); }
if (tmp) {
  try {
    const file = join(tmp, 'agent-inbox.md');
    const env = { ...process.env, JOBBER_INBOX: file };
    const cli = (...args) => { const r = spawnSync(NODE, [join(ROOT, 'agent-inbox.mjs'), ...args], { cwd: tmp, env, encoding: 'utf-8', timeout: 30000 }); return { status: r.status, out: r.stdout || '', err: r.stderr || '' }; };
    const read = () => readFileSync(file, 'utf-8');
    const lines = () => read().split('\n').filter((l) => /^- \[.\]/.test(l));
    const box = (l) => /^- \[(.)\]/.exec(l)[1];
    const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
    const seed = () => writeFileSync(file, '# Agent Inbox\n\n- [ ] 2026-01-01 00:00 — alpha job\n- [ ] 2026-01-01 00:01 — Beta   follow-up\n- [ ] 2026-01-01 00:02 — gamma scan\n');

    // (a) matching --expect (case-insensitive, whitespace-normalised) resolves the right item
    seed();
    let r = cli('resolve', '2', '--expect', 'beta FOLLOW-up', '--result', 'ok');
    eq('(a) matching --expect resolves item 2 and only item 2', [r.status, lines().map(box)], [0, [' ', 'x', ' ']]);
    eq('(a) the output names the resolved item text', r.out.includes('Resolved #2:') && r.out.includes('Beta   follow-up'), true);

    // (b) mismatching --expect refuses; file byte-identical; message names the actual item (control for a)
    seed();
    const before = read();
    r = cli('resolve', '2', '--expect', 'alpha');
    eq('(b) mismatching --expect exits non-zero and writes nothing', [r.status !== 0, read() === before], [true, true]);
    eq('(b) refusal names the actual item and suggests `list`', [r.err.includes('Beta   follow-up'), r.err.includes('list')], [true, true]);
    eq('(b) refusal is about --expect, not an out-of-range error', /does not contain/.test(r.err) && !/no pending item/.test(r.err), true);

    // (c) no --expect: unchanged behaviour
    seed();
    r = cli('resolve', '3');
    eq('(c) without --expect, resolve 3 resolves item 3', [r.status, lines().map(box)], [0, [' ', ' ', 'x']]);

    // (d) the race: list, then another actor shifts the pending view; stale N + --expect refuses
    seed();
    const listed = cli('list').out; // " 1. alpha ... 2. Beta ... 3. gamma"
    const oldText = 'gamma scan';
    eq('(d) setup: list shows gamma as #3', /\n? ?3\. \[ \] .*gamma scan/.test(listed), true);
    cli('resolve', '1'); // another session resolves alpha; gamma becomes #2, #3 no longer exists
    cli('add', 'delta new'); // and a new item arrives; pending is now beta, gamma, delta
    const raced = read();
    r = cli('resolve', '3', '--expect', oldText); // stale #3 is now "delta new"
    eq('(d) stale N with old text refuses, names the real item, file unchanged', [r.status !== 0, r.err.includes('delta new'), read() === raced], [true, true, true]);
    // control: without --expect the same stale call silently resolves the wrong item
    r = cli('resolve', '3');
    eq('(d) control: same call without --expect resolves the WRONG item (delta new)', [r.status, lines().filter((l) => box(l) === 'x').some((l) => l.includes('delta new'))], [0, true]);

    // the `--expect=text` spelling guards too; it must never be ignored
    seed();
    const eqBefore = read();
    r = cli('resolve', '2', '--expect=alpha');
    eq('mismatching --expect=text refuses and writes nothing', [r.status !== 0, /does not contain/.test(r.err), read() === eqBefore], [true, true, true]);
    r = cli('resolve', '2', '--expect=beta follow-up', '--result=ok');
    eq('control: matching --expect=text resolves item 2 and keeps --result=text', [r.status, lines().map(box), /→ result: ok$/.test(lines()[1])], [0, [' ', 'x', ' '], true]);
    seed();
    r = cli('resolve', '1', '--expect=');
    eq('empty --expect= refuses for its own reason', [r.status !== 0, /--expect needs the text/.test(r.err)], [true, true]);

    // --expect with no value is rejected rather than ignored
    seed();
    const s2 = read();
    r = cli('resolve', '1', '--expect');
    eq('bare --expect (no text) refuses and writes nothing', [r.status !== 0, read() === s2], [true, true]);

    // capabilities contract advertises the flag
    eq('--capabilities lists --expect', JSON.parse(cli('--capabilities').out).flags.includes('--expect'), true);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
