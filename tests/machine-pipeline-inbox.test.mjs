// tests/machine-pipeline-inbox.test.mjs — STATE-MACHINES-PLAN Phase 6.2 (M7): pipeline-inbox machine.
// Pins that templates/machines/pipeline-inbox.yml loads, declares the three checkbox markers, and that
// lib/pipeline-inbox.mjs derives its markers from it (behaviour unchanged). Temp dirs only.
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, cpSync, symlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';
import { loadMachine, canonicalize, check } from '../lib/state-machine.mjs';

console.log('\npipeline-inbox state machine (Phase 6.2 / M7)');
const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));

let machine = null;
try { machine = loadMachine('pipeline-inbox'); } catch (e) { fail(`pipeline-inbox machine does not load: ${e.message}`); }
if (machine) {
  eq('loads: initial pending; processed and error are terminal', [machine.initial, machine.states.filter(s => s.terminal).map(s => s.id)], ['pending', ['processed', 'error']]);
  eq('markers are `[ ]`, `[x]`, `[!]`', ['pending', 'processed', 'error'].map(id => machine.states.find(s => s.id === id)?.aliases[0]), ['[ ]', '[x]', '[!]']);
  eq('pending -> processed and pending -> error are forward', [check(machine, '[ ]', '[x]').kind, check(machine, '[ ]', '[!]').kind], ['forward', 'forward']);
  eq('control: error -> pending is a hand edit, not a declared move', [check(machine, '[!]', '[ ]').ok, canonicalize(machine, '[?]')], [false, null]);
}

const LIB = join(ROOT, 'lib', 'pipeline-inbox.mjs');
const lib = await import(pathToFileURL(LIB).href);
eq('lib exports the markers derived from the machine', [lib.PENDING_BOX, lib.PROCESSED_BOX, lib.ERROR_BOX], ['[ ]', '[x]', '[!]']);

// behaviour: parse, markProcessed, markError on a temp file
let tmp = null;
try { tmp = mkdtempSync(join(tmpdir(), 'jobber-pipeline-sm-')); mkdirSync(join(tmp, 'data')); } catch (e) { warn(`pipeline-inbox sandbox could not be built: ${e.message}`); }
if (tmp) {
  try {
    const f = join(tmp, 'data', 'pipeline.md');
    writeFileSync(f, '## Pending\n- [ ] https://a.example/1 | Acme | Eng\n- [ ] https://a.example/2 | Beta | Dev\n- [X] https://a.example/3 | Old | Role\n\n## Processed\n');
    eq('parseInbox: states by marker', lib.parseInbox(readFileSync(f, 'utf-8')).map(r => r.state), ['pending', 'pending', 'processed']);
    await lib.markProcessed(f, 'https://a.example/1', { ref: '#001', score: '4.2/5', pdf: true });
    await lib.markError(f, 'https://a.example/2', 'dead link');
    const out = readFileSync(f, 'utf-8');
    eq('markProcessed writes `- [x]` row in Processed; markError writes `- [!]` in place',
      [out.includes('- [x] #001 | https://a.example/1 | Acme | Eng | 4.2/5 | PDF ✅'), out.includes('- [!] https://a.example/2 | Beta | Dev — Error: dead link')], [true, true]);
    eq('result parses back as processed(moved), error, processed(in-place)',
      lib.parseInbox(out).map(r => [r.state, r.encoding]), [['error', null], ['processed', 'in-place'], ['processed', 'moved']]);
    eq('control: a processed row is no longer pending (second markProcessed changes nothing)', (await lib.markProcessed(f, 'https://a.example/1')).changed, false);
  } catch (e) { fail(`pipeline-inbox behaviour check threw: ${e.message}`); }
  finally { rmSync(tmp, { recursive: true, force: true }); }
}

// control: a machine copy with a renamed marker changes what the lib derives (spawned, root-overridden copy of the repo layout)
let copy = null;
try {
  copy = mkdtempSync(join(tmpdir(), 'jobber-pipeline-sm-copy-'));
  for (const rel of ['lib', 'templates', 'pipeline-lock.mjs', 'package.json']) { try { cpSync(join(ROOT, rel), join(copy, rel), { recursive: true }); } catch { /* optional */ } }
  const yamlAt = createRequire(import.meta.url).resolve('js-yaml'); // the copy needs the same node_modules
  symlinkSync(yamlAt.slice(0, yamlAt.indexOf('node_modules') + 'node_modules'.length), join(copy, 'node_modules'), 'dir');
  const yml = join(copy, 'templates', 'machines', 'pipeline-inbox.yml');
  writeFileSync(yml, readFileSync(yml, 'utf-8').replace('aliases: ["[x]", "x"]', 'aliases: ["[d]", "d"]'));
} catch (e) { warn(`renamed-marker copy could not be built: ${e.message}`); copy = null; }
if (copy) {
  const r = spawnSync(NODE, ['--input-type=module', '-e', `import('${pathToFileURL(join(copy, 'lib', 'pipeline-inbox.mjs')).href}').then(m=>console.log(m.PROCESSED_BOX))`], { encoding: 'utf-8', timeout: 30000 });
  eq('control: renaming the processed alias in the machine changes the marker the lib derives', [r.status, r.stdout.trim()], [0, '[d]']);
  rmSync(copy, { recursive: true, force: true });
}
