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
import { lockGate, loadPlugins } from '../plugins/_engine.mjs';

console.log('\nplugin unpinned consent (phase 3.7 remainder)');

function eq(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass(label); else fail(`${label}: got ${g}, want ${w}`);
}
const quietAsync = async (fn) => {
  const e = console.error, w = console.warn, lines = [];
  console.error = (...a) => lines.push(a.join(' ')); console.warn = (...a) => lines.push(a.join(' '));
  try { return { value: await fn(), lines }; } finally { console.error = e; console.warn = w; }
};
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

  // ── pre-lock install, through the real loader: grandfathering is decided once for the install ──
  // Regression: the first pin (here a bundled `ingest` plugin) creates plugins.lock; a later load of a
  // hand-enabled community `notify` plugin must still be grandfathered, not refused as unconsented.
  const install = (name, { withLock }) => {
    const r = join(root, name);
    const plug = (parent, id, hook, src) => {
      const dir = join(r, parent, id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, name: id, version: '1.0.0', apiVersion: 1, description: 'fixture', humanInTheLoop: true, hooks: [hook], requiredEnv: [], allowedHosts: [] }));
      writeFileSync(join(dir, 'index.mjs'), src);
    };
    plug('plugins', 'bpx', 'ingest', 'export default { ingest: async () => [] };\n');
    plug('plugins.local', 'lpx', 'notify', 'export default { notify: async () => {} };\n');
    plug('plugins.local', 'offx', 'notify', 'export default { notify: async () => {} };\n');
    mkdirSync(join(r, 'config'), { recursive: true });
    writeFileSync(join(r, 'config', 'plugins.yml'), 'plugins:\n  bpx:\n    enabled: true\n  lpx:\n    enabled: true\n  offx:\n    enabled: false\n');
    if (withLock) writeLockEntry(r, 'someone-else', otherEntry);
    return r;
  };
  let pre = null, post = null;
  try { pre = install('preloader', { withLock: false }); post = install('postloader', { withLock: true }); }
  catch (e) { warn(`loader fixtures could not be built: ${e.message}`); }
  if (pre && post) {
    eq('precondition: the pre-lock fixture has no plugins.lock', existsSync(join(pre, 'plugins.lock')), false);
    const first = await quietAsync(() => loadPlugins('ingest', { root: pre, dryRun: true }));
    eq('pre-lock install: the bundled ingest plugin loads', first.value.map((p) => p.id), ['bpx']);
    eq('pre-lock install: every ENABLED plugin is pinned in that one pass (disabled offx is not)', ids(pre), ['bpx', 'lpx']);
    const second = await quietAsync(() => loadPlugins('notify', { root: pre, dryRun: true }));
    eq('pre-lock install: the hand-enabled community notify plugin still loads after the lock exists', second.value.map((p) => p.id), ['lpx']);
    eq('...with no "never consented" refusal', second.lines.some((l) => l.includes('never consented')), false);
    // control: the same loader refuses the same plugin when the lock predates it (so the pass above is earned)
    const refused = await quietAsync(() => loadPlugins('notify', { root: post, dryRun: true }));
    eq('control: with a pre-existing plugins.lock the loader refuses the unconsented community plugin', [refused.value.map((p) => p.id), refused.lines.some((l) => l.includes('lpx') && l.includes('never consented'))], [[], true]);
    eq('control: ...and grandfathering did not pin it (it is a no-op once a lock exists)', ids(post), ['someone-else']);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
