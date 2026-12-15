#!/usr/bin/env node
// gen-web-states.mjs — generate the web app's compiled-in view of the application-status registry
// from templates/states.yml, between marker lines inside web/src/lib/core/state-model.ts.
//   node gen-web-states.mjs                 rewrite the block in place
//   node gen-web-states.mjs --check         exit 1 (and say why) when the block is stale or missing
//   node gen-web-states.mjs --root DIR      use DIR instead of the repo root (tests)
// The web reads templates/states.yml live (lib/core/states.ts). This block carries only what
// cannot wait for that read: LEGITIMACY_TIERS (legitimacy-tier.yml, for the badge tone), STATE_ID (one constant per state, so code spells an id through the
// registry instead of a literal) and REGISTRY_FALLBACK_DOC (the document states.ts falls back to
// when the file is unreadable). state-model.ts stays import-free, so the block lives inside it
// rather than in a separate module (the node test runner loads it without a bundler).
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import * as yaml from 'js-yaml';
import { loadMachine, groupIds } from './lib/state-machine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT_REL = 'web/src/lib/core/state-model.ts';
const BEGIN_TAG = '// >>> machine:application-status:ts:begin';
export const BEGIN = `${BEGIN_TAG} (generated from templates/states.yml by gen-web-states.mjs -- do not edit by hand)`;
export const END = '// <<< machine:application-status:ts:end';

const q = s => JSON.stringify(String(s));
const strs = list => `[${list.map(q).join(', ')}]`;

export const TONES = ['good', 'warn', 'bad', 'muted'];

/** Legitimacy tier table for the web badge: [{id, label, aliases, tone}] with tone from the yml `groups:`. */
export function legitimacyTiers(legit) {
  const toneOf = {};
  for (const tone of TONES) for (const id of groupIds(legit, tone)) toneOf[id] = tone;
  const missing = legit.states.filter(s => !toneOf[s.id]).map(s => s.id);
  if (missing.length) throw new Error(`legitimacy-tier.yml: no tone group (${TONES.join('/')}) for: ${missing.join(', ')}`);
  return legit.states.map(s => ({ id: s.id, label: s.label, aliases: [...s.aliases], tone: toneOf[s.id] }));
}

/** The generated TS block (LF line endings, no trailing newline). `groupOf` maps id -> dashboard_group; `tiers` is legitimacyTiers(). */
export function renderBlock(machine, groupOf = {}, tiers = []) {
  const w = Math.max(...machine.states.map(s => q(s.id).length));
  return [
    BEGIN,
    '/** State ids, one per registry state: spell a canonical id as STATE_ID.<id>, never as a literal. */',
    'export const STATE_ID = {',
    ...machine.states.map(s => `  ${(q(s.id) + ':').padEnd(w + 1)} ${q(s.id)},`),
    '} as const;',
    '',
    '/** templates/states.yml as of generation. lib/core/states.ts uses it only when the file is unreadable. */',
    'export const REGISTRY_FALLBACK_DOC = {',
    `  initial: ${q(machine.initial)},`,
    `  policy: { ${Object.entries(machine.policy).map(([k, v]) => `${k}: ${q(v)}`).join(', ')} },`,
    '  states: [',
    ...machine.states.map(s => `    { id: ${q(s.id)}, label: ${q(s.label)}, aliases: ${strs(s.aliases)}, description: ${q(s.description)}, terminal: ${s.terminal}, dashboard_group: ${q(groupOf[s.id] ?? s.id)} },`),
    '  ],',
    '  transitions: {',
    ...machine.states.map(s => `    ${q(s.id)}: ${strs(machine.transitions[s.id] ?? [])},`),
    '  } as Record<string, string[]>,',
    '};',
    '',
    '/** templates/machines/legitimacy-tier.yml: each tier with its web badge tone (the yml `groups:`). legitimacyTone() matches against it. */',
    'export const LEGITIMACY_TIERS: { id: string; label: string; aliases: string[]; tone: "good" | "warn" | "bad" | "muted" }[] = [',
    ...tiers.map(t => `  { id: ${q(t.id)}, label: ${q(t.label)}, aliases: ${strs(t.aliases)}, tone: ${q(t.tone)} },`),
    '];',
    END,
  ].join('\n');
}

/** dashboard_group per state id, read from the raw document (lib/state-machine.mjs does not keep it). */
export function dashboardGroups(root) {
  const doc = yaml.load(readFileSync(join(root, 'templates', 'states.yml'), 'utf-8'));
  return Object.fromEntries((doc?.states ?? []).filter(s => s && typeof s.dashboard_group === 'string').map(s => [s.id, s.dashboard_group]));
}

/** Replace the marked block in `source` (any EOL). Returns {text, found}; EOL style is preserved. */
export function applyBlock(source, block) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lf = source.replace(/\r\n/g, '\n');
  const start = lf.indexOf(BEGIN_TAG);
  const endMarker = lf.indexOf(END);
  if (start === -1 || endMarker === -1 || endMarker < start) return { found: false, text: source };
  const next = lf.slice(0, start) + block + lf.slice(endMarker + END.length);
  return { found: true, text: eol === '\n' ? next : next.replace(/\n/g, '\r\n') };
}

function main(argv) {
  const rootIdx = argv.indexOf('--root');
  const root = rootIdx >= 0 ? argv[rootIdx + 1] : HERE;
  const target = join(root, OUT_REL);
  if (!existsSync(target)) { console.error(`gen-web-states: ${OUT_REL} is missing`); return 2; }
  const source = readFileSync(target, 'utf-8');
  const block = renderBlock(loadMachine('application-status', { root }), dashboardGroups(root), legitimacyTiers(loadMachine('legitimacy-tier', { root })));
  const { found, text } = applyBlock(source, block);
  if (!found) { console.error(`gen-web-states: marker lines not found in ${OUT_REL}`); return 2; }
  if (argv.includes('--check')) {
    if (text === source) return 0;
    console.error(`gen-web-states: ${OUT_REL} registry block is stale vs templates/states.yml. Run: node gen-web-states.mjs`);
    return 1;
  }
  if (text !== source) writeFileSync(target, text);
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
