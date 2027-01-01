/**
 * lib/pdf-flag.mjs — the one rule for "may this tracker PDF cell be upgraded to generated?".
 *
 * Shared by merge-tracker.mjs (syncPdfFlags) and sync-pdf-flags.mjs so the two writers cannot disagree
 * (STATE-MACHINES-PLAN M17). Derived from templates/machines/pdf-flag.yml: a cell is upgradable iff it
 * canonicalizes to a state with a declared transition to `generated` (missing, not-applicable).
 * An EMPTY cell counts as the machine's `initial` state (missing): tracker.mjs defaults an empty PDF
 * cell to the missing glyph, and the machine description says so. Anything unrecognised (a PDF path,
 * garbage) is NOT upgradable; per policy unknown_input: flag, callers report it instead of overwriting.
 */
import { loadMachine, canonicalize } from './state-machine.mjs';

const MACHINE = loadMachine('pdf-flag');
const TARGET = 'generated';

/** @returns {boolean} true iff `cell` (trimmed) is a state that may move to `generated`. */
export function pdfCellUpgradable(cell) {
  const raw = String(cell ?? '').trim();
  const id = raw === '' ? MACHINE.initial : canonicalize(MACHINE, raw)?.id;
  if (!id) return false;
  return (MACHINE.transitions[id] ?? []).includes(TARGET);
}

/** @returns {boolean} true iff `cell` is a recognised pdf-flag state or empty (so not an unknown/path value). */
export function pdfCellKnown(cell) {
  const raw = String(cell ?? '').trim();
  return raw === '' || canonicalize(MACHINE, raw) !== null;
}
