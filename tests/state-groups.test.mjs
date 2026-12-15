// tests/state-groups.test.mjs — STATE-MACHINES-PLAN Phase 4 remainder: the `groups:` schema key.
// Each semantic subset the root scripts used to hard-code is now declared once in templates/states.yml.
// The literals below are the PRE-MIGRATION values (this file is allowlisted text), so a registry edit
// that silently changes a subset fails here instead of shifting funnel numbers.
import { pass, fail, warn, ROOT } from './helpers.mjs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadMachine, groupIds, groupLabels, describe, MachineSchemaError } from '../lib/state-machine.mjs';

console.log('\nstate groups (templates/states.yml groups:)');

const m = loadMachine('application-status');
const PINNED = {
  funnel: 'evaluated applied responded interview offer hired rejected discarded skip'.split(' '), // analyze-patterns FUNNEL_ORDER, stats CANONICAL_STATUSES
  submitted: 'applied responded interview offer hired rejected discarded'.split(' '),                    // analyze-patterns SUBMITTED_STATUSES
  advanced: 'responded interview offer hired'.split(' '),                                                        // ADVANCED_STATUSES, stats everResponded
  active: 'applied responded interview offer'.split(' '),                                                        // stats ACTIVE_STATUSES
  pursued: 'applied responded interview offer hired rejected'.split(' '),                                  // stats PURSUED_STATUSES, everApplied
  answered: 'responded interview offer rejected'.split(' '),                                                     // company-history RESPONDED_STATUSES
  reached_interview: 'interview offer hired'.split(' '),                                                            // stats everInterview
  reached_offer: 'offer hired'.split(' '),                                                                             // stats everOffer
  followup_actionable: 'applied responded interview'.split(' '),                                                    // followup-cadence ACTIONABLE_STATUSES
  awaiting_reply: 'applied responded'.split(' '),                                                                      // sunset-policy
  dashboard_priority: 'interview offer responded applied evaluated skip rejected discarded'.split(' '),               // Go career.go priorityOrder
  closed: 'skip rejected discarded'.split(' '),                                                                          // Go career.go IsClosedStatus
  outcome_positive: 'applied responded interview offer hired'.split(' '),                                            // analyze-patterns classifyOutcome positive (order-free set)
  outcome_negative: 'rejected discarded'.split(' '),                                                                    // analyze-patterns classifyOutcome negative
  outcome_self_filtered: 'skip'.split(' '),                                                                              // analyze-patterns classifyOutcome self_filtered
};
for (const [name, want] of Object.entries(PINNED)) {
  const got = groupIds(m, name).join(',');
  if (got === want.join(',')) pass(`group ${name} = ${want.join(',')} (members and order)`);
  else fail(`group ${name}: expected ${want.join(',')}, got ${got}`);
}
const extra = Object.keys(m.groups).filter(k => !(k in PINNED));
if (extra.length === 0) pass('no group is declared without a pinned pre-migration value');
else fail(`unpinned groups: ${extra.join(', ')}`);

if (groupLabels(m, 'pursued').join(' ') === 'Applied Responded Interview Offer Hired Rejected' && groupLabels(m, 'funnel').at(-1) === 'SKIP') pass('groupLabels maps ids to display labels in order');
else fail(`groupLabels wrong: ${groupLabels(m, 'pursued')}`);
if (JSON.stringify(describe(m).groups) === JSON.stringify(Object.fromEntries(Object.entries(PINNED)))) pass('describe() exposes groups');
else fail('describe().groups differs from the pinned groups');
try { groupIds(m, 'activ'); fail('groupIds accepted a misspelt group name'); }
catch (e) { if (/Unknown group "activ"/.test(e.message)) pass('groupIds control: unknown group name throws'); else fail(`wrong error: ${e.message}`); }

// schema: unknown state ids in a group are rejected (control: the same file without the bad id loads)
const root = mkdtempSync(join(tmpdir(), 'sm-groups-'));
try {
  let ok = true;
  try { mkdirSync(join(root, 'templates', 'machines'), { recursive: true }); } catch (e) { ok = false; warn(`could not build temp root: ${e.message} — group schema not verified`); }
  if (ok) {
    const put = (id, groups) => writeFileSync(join(root, 'templates', 'machines', `${id}.yml`), `states:\n  - {id: a, label: A}\n  - {id: b, label: B}\n${groups}`);
    put('okgroups', 'groups:\n  g: [b, a]\n');
    const g = loadMachine('okgroups', { root });
    if (groupIds(g, 'g').join(',') === 'b,a') pass('valid group loads and keeps declared order');
    else fail(`valid group wrong: ${JSON.stringify(g.groups)}`);
    const bad = {
      unknown: ['groups:\n  g: [a, zzz]\n', /groups\.g: unknown state "zzz"/],
      dup: ['groups:\n  g: [a, a]\n', /groups\.g: duplicate state "a"/],
      empty: ['groups:\n  g: []\n', /groups\.g must be a non-empty list/],
      name: ['groups:\n  Bad-Name: [a]\n', /invalid group name "Bad-Name"/],
      shape: ['groups: [a]\n', /groups must be a mapping/],
    };
    for (const [n, [body, re]] of Object.entries(bad)) {
      put(`bad${n}`, body);
      try { loadMachine(`bad${n}`, { root }); fail(`group case ${n}: accepted`); }
      catch (e) { if (e instanceof MachineSchemaError && re.test(e.message)) pass(`schema rejects group case ${n}: ${e.problems[0]}`); else fail(`group case ${n}: wrong failure ${e.message}`); }
    }
  }
} finally { rmSync(root, { recursive: true, force: true }); }
