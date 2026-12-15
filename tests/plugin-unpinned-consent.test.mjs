// tests/plugin-unpinned-consent.test.mjs — Phase 3.7 remainder (docs/STATE-MACHINES-PLAN.md, M8;
// docs/AUDIT-FIX-PLAN.md:313). An ENABLED plugin with no entry in plugins.lock ("unpinned"):
//   - non-bundled + a plugins.lock exists  → refused until `plugins.mjs enable <id> --confirm`
//   - no plugins.lock at all (pre-lock install) → grandfathered: pinned and loaded
//   - bundled (reviewed in-tree)           → pinned and loaded
// Every refusal has a control next to it that must still load.
import { pass, fail, warn } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { writeLockEntry, readLockStrict, hashPluginTree, consentSurface } from '../plugins/_lock.mjs';
import { lockGate } from '../plugins/_engine.mjs';

console.log('\nplugin unpinned consent (phase 3.7 remainder)');

function eq(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass(label); else fail(`${label}: got ${g}, want ${w}`);
}
const quiet = (fn) => {
  const e = console.error, w = console.warn, lines = [];
  console.error = (...a) => lines.push(a.join(' ')); console.warn = (...a) => lines.push(a.join(' '));
  try { return { value: fn(), lines }; } finally { console.error = e; console.warn = w; }
};
const otherEntry = { source: 'local', version: '1.0.0', integrity: 'sha256-other', files: {}, consent: {} };
const root = mkdtempSync(join(tmpdir(), 'plug-unpinned-'));
const ids = (r) => Object.keys(readLockStrict(r).plugins).sort();

// A fixture root holding one plugin at <root>/<parent>/<id>; `withLock` pre-creates a
// plugins.lock that pins only a DIFFERENT plugin (so this one is unpinned).
function fixture(name, parent, id, withLock) {
  const r = join(root, name);
  const dir = join(r, parent, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.mjs'), 'export default {};\n');
  if (withLock) writeLockEntry(r, 'someone-else', otherEntry);
  const manifest = { id, dir, version: '1.0.0', hooks: ['notify'], requiredEnv: [], optionalEnv: [], allowedHosts: [], allowsLocalhost: false, skill: false };
  return { r, dir, manifest };
}

try {
  // ── non-bundled, lock exists, no entry: refused, lock untouched ─────────────
  let f = null;
  try { f = fixture('refuse', 'plugins.local', 'lp', true); }
  catch (e) { warn(`refusal fixture could not be built: ${e.message}`); }
  if (f) {
    const before = readFileSync(join(f.r, 'plugins.lock'), 'utf8');
    const out = quiet(() => lockGate(f.manifest, f.r));
    eq('non-bundled unpinned plugin with an existing plugins.lock is refused', out.value.load, false);
    eq('the refusal names the plugin and the consent command', out.lines.some((l) => l.includes('lp') && l.includes('node plugins.mjs enable lp --confirm')), true);
    eq('the refused plugin is NOT silently pinned (lock byte-unchanged)', readFileSync(join(f.r, 'plugins.lock'), 'utf8'), before);

    // control: after the user consents (what `enable --confirm` writes), the same plugin loads
    const tree = hashPluginTree(f.dir);
    writeLockEntry(f.r, 'lp', { source: 'local', version: '1.0.0', integrity: tree.integrity, files: tree.files, consent: { ...consentSurface(f.manifest), acceptedAt: new Date().toISOString() } });
    eq('control: after consent the plugin matches its pin and loads', quiet(() => lockGate(f.manifest, f.r)).value.load, true);
  }

  // ── no plugins.lock at all: grandfathered (pin + load) ─────────────────────
  let g = null;
  try { g = fixture('grandfather', 'plugins.local', 'gp', false); }
  catch (e) { warn(`grandfather fixture could not be built: ${e.message}`); }
  if (g) {
    eq('precondition: there is no plugins.lock yet', existsSync(join(g.r, 'plugins.lock')), false);
    eq('pre-lock install: an unpinned non-bundled plugin still loads', quiet(() => lockGate(g.manifest, g.r)).value.load, true);
    eq('pre-lock install: ...and is pinned for tamper detection', ids(g.r), ['gp']);
  }

  // ── bundled plugin, lock exists, no entry: pinned + loaded ─────────────────
  let b = null;
  try { b = fixture('bundled', 'plugins', 'bp', true); }
  catch (e) { warn(`bundled fixture could not be built: ${e.message}`); }
  if (b) {
    eq('bundled unpinned plugin with an existing plugins.lock loads (reviewed in-tree)', quiet(() => lockGate(b.manifest, b.r)).value.load, true);
    eq('bundled: ...and is pinned next to the existing entry', ids(b.r), ['bp', 'someone-else']);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
