// tests/scan-history-recheck-expired.test.mjs — opt-in scan_history.recheck_expired_after_days (M13 mitigation).
import { pass, fail } from './helpers.mjs';
import { shouldDedupScanHistoryRow, scanHistoryPolicy } from '../scan.mjs';

console.log('\nscan-history recheck_expired_after_days');
const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const today = '2026-11-12';
const old = { firstSeen: '2026-01-01' };     // ~315 days
const young = { firstSeen: '2026-11-10' };   // 2 days
const dedup = (row, policy) => shouldDedupScanHistoryRow(row, { today, ...policy });

eq('control: expired + key absent + old -> deduped (unchanged)', dedup({ ...old, status: 'skipped_expired' }, {}), true);
eq('control: expired + only recheckAfterDays set + old -> still deduped', dedup({ ...old, status: 'skipped_expired' }, { recheckAfterDays: 1 }), true);
eq('expired + key set + old -> NOT deduped', dedup({ ...old, status: 'skipped_expired' }, { recheckExpiredAfterDays: 30 }), false);
eq('expired + key set + young -> deduped', dedup({ ...young, status: 'skipped_expired' }, { recheckExpiredAfterDays: 30 }), true);
eq('expired + key 0 + same-day -> NOT deduped (0 = recheck immediately, like recheck_after_days)', dedup({ firstSeen: today, status: 'skipped_expired' }, { recheckExpiredAfterDays: 0 }), false);
eq('expired + key set + unparseable date -> deduped (fail closed)', dedup({ firstSeen: 'garbage', status: 'skipped_expired' }, { recheckExpiredAfterDays: 30 }), true);
eq('added row unaffected by the new key (young stays deduped, no recheck policy)', dedup({ ...young, status: 'added' }, { recheckExpiredAfterDays: 30 }), true);
eq('added row old + new key only -> still deduped (new key does not re-open added)', dedup({ ...old, status: 'added' }, { recheckExpiredAfterDays: 30 }), true);
eq('control: added old + recheckAfterDays -> rechecked (existing behaviour intact)', dedup({ ...old, status: 'added' }, { recheckAfterDays: 30 }), false);
for (const s of ['skipped_no_apply_control', 'skipped_invalid_url', 'skipped_blocked_host', 'bogus_state']) {
  eq(`${s} old + key set -> still deduped (out of scope)`, dedup({ ...old, status: s }, { recheckExpiredAfterDays: 30 }), true);
}

// config parsing
eq('policy: key set parses to a number', scanHistoryPolicy({ scan_history: { recheck_expired_after_days: 45 } }).recheckExpiredAfterDays, 45);
eq('policy: string number parses (like recheck_after_days)', scanHistoryPolicy({ scan_history: { recheck_expired_after_days: '45' } }).recheckExpiredAfterDays, 45);
for (const bad of [-1, 'soon', null, undefined, NaN]) {
  eq(`policy: invalid value ${String(bad)} -> absent`, scanHistoryPolicy({ scan_history: { recheck_expired_after_days: bad } }).recheckExpiredAfterDays, null);
}
eq('policy: no scan_history block -> both absent', scanHistoryPolicy({}), { recheckAfterDays: null, recheckExpiredAfterDays: null });
eq('policy: the two keys are independent', scanHistoryPolicy({ scan_history: { recheck_after_days: 7 } }), { recheckAfterDays: 7, recheckExpiredAfterDays: null });
const p = scanHistoryPolicy({ scan_history: { recheck_expired_after_days: 30 } });
eq('end to end: parsed policy lets an old expired row through, keeps a young one', [dedup({ ...old, status: 'skipped_expired' }, p), dedup({ ...young, status: 'skipped_expired' }, p)], [false, true]);
