/**
 * lib/machine-vocab.mjs — read a state's persisted spelling out of a loaded machine.
 *
 * Phase 4.5 code swaps (STATE-MACHINES-PLAN): code that writes or compares a
 * machine's state strings derives them from templates/machines/*.yml instead of
 * hard-coding them. Two spellings exist:
 *   - the LABEL, for machines whose persisted value is the label (reply-candidate
 *     classification types, application-status tracker values);
 *   - the FIRST ALIAS, for machines whose ids are ascii slugs and the stored
 *     glyph/marker is the alias (pdf-flag `✅`/`❌`/`—`, agent-inbox `[ ]`/`[x]`).
 * Both throw on an unknown id, so a registry rename fails loudly at import time
 * instead of silently writing a wrong value.
 */

function find(machine, stateId) {
  const s = machine.states.find(x => x.id === stateId);
  if (!s) throw new Error(`machine "${machine.id}" has no state "${stateId}"`);
  return s;
}

/** The state's label (the exact string some machines persist). */
export function stateLabel(machine, stateId) {
  return find(machine, stateId).label;
}

/** The state's first declared alias (the glyph/marker some machines persist). */
export function stateAlias(machine, stateId) {
  const a = find(machine, stateId).aliases[0];
  if (a === undefined) throw new Error(`state "${stateId}" of machine "${machine.id}" declares no alias`);
  return a;
}

/**
 * The state's id, validated against the machine. For machines whose persisted
 * value is the ascii slug itself (legitimacy-tier `unconfirmed`).
 */
export function stateId(machine, stateId) {
  return find(machine, stateId).id;
}
