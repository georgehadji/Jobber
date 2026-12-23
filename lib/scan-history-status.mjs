// lib/scan-history-status.mjs — the status vocabulary of data/scan-history.tsv (col 6), derived from the
// scan-history machine (templates/machines/scan-history.yml, STATE-MACHINES-PLAN M13) instead of inline
// string literals. Pure; no behaviour lives here, only names. A state the code relies on that the yml no
// longer declares throws at import, so a rename in the registry cannot silently desync the writers/readers.
import { loadMachine } from './state-machine.mjs';

const machine = loadMachine('scan-history');
const declared = (id) => {
  if (!machine.states.some((s) => s.id === id)) throw new Error(`scan-history.yml no longer declares state "${id}"`);
  return id;
};

export const SCAN_STATUS = Object.freeze({
  ADDED: declared('added'),
  EXPIRED: declared('skipped_expired'),
  NO_APPLY_CONTROL: declared('skipped_no_apply_control'),
  INVALID_URL: declared('skipped_invalid_url'),
  BLOCKED_HOST: declared('skipped_blocked_host'),
  COOLDOWN: declared('cooldown'),
  UNREACHABLE: declared('unreachable'),
});

/** Cooldown rows are the PATTERN `cooldown:<company>:<YYYY-MM-DD>`, never the bare state id. */
export const COOLDOWN_PREFIX = `${SCAN_STATUS.COOLDOWN}:`;
