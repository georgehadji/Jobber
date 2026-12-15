#!/usr/bin/env node
// gen-go-states.mjs — generate the dashboard's Go view of the application-status registry
// (STATE-MACHINES-PLAN §4.4, Phase 4.2) from templates/states.yml.
//   node gen-go-states.mjs                 rewrite dashboard/internal/data/states_gen.go
//   node gen-go-states.mjs --check         exit 1 (and say why) when the file is stale or missing
//   node gen-go-states.mjs --root DIR      use DIR instead of the repo root (tests)
// The Go dashboard cannot parse YAML (no dependency, by design), so this file is the only
// bridge: ids, labels, terminal flags, aliases and declared forward edges, in registry order.
// Aliases are carried for tests and tooling; NormalizeStatus keeps its own matcher (it also
// does substring and Turkish matching the registry does not model) but spells every canonical
// id through the State<Id> constants generated here. The `groups:` subsets are emitted as
// Group<Name> slices, so Go code never restates a state list (validate-state-machines rule 1).
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { loadMachine } from './lib/state-machine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT_REL = 'dashboard/internal/data/states_gen.go';

const q = s => JSON.stringify(String(s)); // Go string literal syntax is a superset-compatible for these values
const strs = list => `[]string{${list.map(q).join(', ')}}`;
/** Go identifier part for a registry name: `followup_actionable` -> `FollowupActionable`. */
/** gofmt-aligned `\tName = value` lines for a const/var block. */
const aligned = pairs => { const w = Math.max(...pairs.map(([n]) => n.length)); return pairs.map(([n, v]) => `\t${n.padEnd(w)} = ${v}`); };
export const goName = name => String(name).split(/[^A-Za-z0-9]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join('');

/**
 * Go identifiers this file would declare that collide: two registry names mapping to one Go name
 * (`no-reply` and `no_reply`), or a generated name already declared by hand in package data
 * (`reserved`, e.g. a state id `label` -> StateLabel, which is a func in states.go). Empty when clean.
 */
export function goNameProblems(machine, reserved = new Set()) {
  const owners = new Map();
  const names = [
    ...machine.states.map(s => [`State${goName(s.id)}`, `state "${s.id}"`]),
    ...Object.keys(machine.groups).map(g => [`Group${goName(g)}`, `group "${g}"`]),
  ];
  const problems = [];
  for (const [name, owner] of names) {
    if (owners.has(name)) problems.push(`${owner} and ${owners.get(name)} both become ${name}`);
    else if (reserved.has(name)) problems.push(`${owner} becomes ${name}, which package data already declares`);
    owners.set(name, owner);
  }
  return problems;
}

/** Top-level identifiers declared by the hand-written files of package data (not the generated one). */
export function reservedGoNames(root) {
  const dir = join(root, dirname(OUT_REL));
  if (!existsSync(dir)) return new Set();
  const out = new Set();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.go') || f.endsWith('_test.go') || join(dirname(OUT_REL), f).replace(/\\/g, '/') === OUT_REL) continue;
    const src = readFileSync(join(dir, f), 'utf-8');
    for (const m of src.matchAll(/^(?:func|type|var|const)\s+([A-Za-z_]\w*)/gm)) out.add(m[1]);
    for (const m of src.matchAll(/^\t([A-Za-z_]\w*)\s*(?:=|[A-Za-z\[*])/gm)) out.add(m[1]); // names inside const/var blocks (over-approximate: safe direction)
  }
  return out;
}

/** The generated Go source (LF endings, trailing newline). `machine` is loadMachine('application-status'). */
export function renderGo(machine) {
  const rows = machine.states.map(s =>
    `\t{ID: ${q(s.id)}, Label: ${q(s.label)}, Terminal: ${s.terminal}, Aliases: ${strs(s.aliases)}, Next: ${strs(machine.transitions[s.id] ?? [])}},`);
  return [
    '// GENERATED — do not edit. Source: templates/states.yml. Regenerate: node gen-go-states.mjs',
    '// A stale copy fails tests/go-states.test.mjs and `node gen-go-states.mjs --check`.',
    '',
    'package data',
    '',
    '// >>> machine:application-status:go:begin (generated from templates/states.yml by gen-go-states.mjs -- do not edit by hand)',
    '',
    '// State is one application status of the registry.',
    'type State struct {',
    '\tID       string   // canonical lower-case id, as NormalizeStatus returns it',
    '\tLabel    string   // exact spelling written to applications.md',
    '\tTerminal bool     // leaving it needs an explicit override (set-status --force)',
    '\tAliases  []string // registry aliases (lower case)',
    '\tNext     []string // declared forward edges (ids)',
    '}',
    '',
    '// InitialStateID is the state a new application starts in.',
    `const InitialStateID = ${q(machine.initial)}`,
    '',
    '// State ids, one constant per registry state: spell a canonical id through these, never as a literal.',
    'const (',
    ...aligned(machine.states.map(s => [`State${goName(s.id)}`, q(s.id)])),
    ')',
    '',
    '// States lists every status in registry order.',
    'var States = []State{',
    ...rows,
    '}',
    '',
    ...(Object.keys(machine.groups).length ? [
      '// Group<Name> are the ordered subsets declared under groups: in templates/states.yml.',
      '// Shared slices: read them, never append to or modify them.',
      'var (',
      ...aligned(Object.entries(machine.groups).map(([name, ids]) => [`Group${goName(name)}`, strs(ids)])),
      ')',
      '',
    ] : []),
    '// <<< machine:application-status:go:end',
    '',
  ].join('\n');
}

const normalize = text => text.replace(/\r\n/g, '\n');

function main(argv) {
  const rootIdx = argv.indexOf('--root');
  const root = rootIdx >= 0 ? argv[rootIdx + 1] : HERE;
  const machine = loadMachine('application-status', { root });
  const problems = goNameProblems(machine, reservedGoNames(root));
  if (problems.length) {
    for (const p of problems) console.error(`gen-go-states: ${p}. Rename it in templates/states.yml.`);
    return 2;
  }
  const want = renderGo(machine);
  const target = join(root, OUT_REL);
  const have = existsSync(target) ? normalize(readFileSync(target, 'utf-8')) : null;
  if (argv.includes('--check')) {
    if (have === want) return 0;
    console.error(`gen-go-states: ${OUT_REL} is ${have === null ? 'missing' : 'stale vs templates/states.yml'}. Run: node gen-go-states.mjs`);
    return 1;
  }
  if (have !== want) writeFileSync(target, want);
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
