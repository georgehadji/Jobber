// tests/tracker-data-loss-guards.test.mjs — cases where a script reported success but lost,
// merged or misread a user's record. Every case has a control next to it: the neighbouring
// input that must keep its old result.
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import { roleFuzzyMatch } from '../role-matcher.mjs';
import { analyzeFromContent } from '../followup-cadence.mjs';
import { computeAllStats } from '../stats.mjs';
import { parseAmount } from '../salary-gap.mjs';
import { artifactSlug } from '../tracker-utils.mjs';

console.log('\ntracker data-loss guards');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function eq(label, got, want) {
  if (same(got, want)) pass(label);
  else fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const HEAD = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|------|---------|------|-------|--------|-----|--------|-------|';
const row = (num, role, score, status, { report = num, notes = '', date = '2026-01-01', company = 'Acme' } = {}) =>
  `| ${num} | ${date} | ${company} | ${role} | ${score}/5 | ${status} | ❌ | [${report}](../reports/${String(report).padStart(3, '0')}-acme-2026-01-01.md) | ${notes} |`;
const cells = (line) => line.split('|').map((c) => c.trim());

/** A throwaway tracker folder, or null (with a warning) when it cannot be built. */
function sandbox(tracker, tsv = null) {
  try {
    const dir = mkdtempSync(join(tmpdir(), 'jobber-guards-'));
    mkdirSync(join(dir, 'data'));
    mkdirSync(join(dir, 'additions'));
    const apps = join(dir, 'data', 'applications.md');
    writeFileSync(apps, tracker);
    if (tsv) writeFileSync(join(dir, 'additions', '9-acme.tsv'), tsv.join('\t') + '\n');
    return { dir, apps, additions: join(dir, 'additions') };
  } catch (e) {
    warn(`fixture could not be built: ${e.message}`);
    return null;
  }
}
/** Run a tracker script on the sandbox and return its exit code, output and the rows left. */
function runOn(box, script) {
  const r = spawnSync(NODE, [join(ROOT, script)], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, JOBBER_TRACKER: box.apps, JOBBER_ADDITIONS: box.additions },
  });
  const rows = readFileSync(box.apps, 'utf8').split('\n').filter((l) => /^\| \d+ \|/.test(l)).map(cells);
  const pending = readdirSync(box.additions).filter((f) => f.endsWith('.tsv'));
  rmSync(box.dir, { recursive: true, force: true });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, rows, pending };
}
const tsv = (role, notes) => ['9', '2026-01-09', 'Acme', role, 'Evaluated', '4.5/5', '❌', '[9](reports/009-acme-2026-01-09.md)', notes];

// ── merge-tracker: a tracker without a usable separator row ─────────────
for (const [label, text] of [
  ['no table at all', '# Applications\n'],
  ['separator without its closing pipe', `# Applications\n\n${HEAD}\n${SEP.slice(0, -1)}\n${row(1, 'Data Analyst', '4.0', 'Applied')}\n`],
]) {
  const box = sandbox(text, tsv('Platform Engineer, Billing', 'new'));
  if (!box) continue;
  const r = runOn(box, 'merge-tracker.mjs');
  if (r.status === 1 && /no table separator row/.test(r.out) && same(r.pending, ['9-acme.tsv']) && !/Summary: \+1/.test(r.out)) pass(`merge refuses and keeps the TSV: ${label}`);
  else fail(`merge with ${label}: exit ${r.status}, pending ${JSON.stringify(r.pending)}, ${r.out.slice(-200)}`);
}
{
  const box = sandbox(`# Applications\n\n${HEAD}\n${SEP}\n`, tsv('Platform Engineer, Billing', 'new'));
  if (box) {
    const r = runOn(box, 'merge-tracker.mjs');
    eq('control: an empty table with a separator takes the row and archives the TSV', [r.status, r.rows.map((c) => c[1]), r.pending], [0, ['9'], []]);
  }
}

// ── merge-tracker: which rows count as the same opening ─────────────────
function mergeInto(role, notes, newRole, newNotes) {
  const box = sandbox(`# Applications\n\n${HEAD}\n${SEP}\n${row(1, role, '3.0', 'Applied', { notes })}\n`, tsv(newRole, newNotes));
  return box && runOn(box, 'merge-tracker.mjs').rows.map((c) => c[1]).sort();
}
const ROLE = 'Data Engineer, Risk';
for (const [label, a, b, want] of [
  ['"posting 12 days old" is not a posting id', 'posting 12 days old', 'posting 45 days old', ['1']],
  ['"job 6-month contract" is not a job id', 'job 6-month contract', 'job 12-month contract', ['1']],
  ['"req 5-7 years" is not a req id', 'req 5-7 years', 'req 3+ years', ['1']],
  ['control: two different posting ids stay two rows', 'posting 5340', 'posting 5341', ['1', '9']],
  ['control: an id followed by its age is still an id', 'posting 5340 - 3 days old', 'posting 5341 - 3 days old', ['1', '9']],
  ['control: an id after a length of time is still found', 'posting 12 days old, req 5340', 'posting 45 days old, req 5341', ['1', '9']],
]) {
  const got = mergeInto(ROLE, a, ROLE, b);
  if (got) eq(label, got, want);
}
{
  const got = mergeInto('Software Engineer II, Payments', '', 'Software Engineer III, Payments', '');
  if (got) eq('merge keeps "Engineer II" and "Engineer III" as two rows', got, ['1', '9']);
}
for (const [a, b, want] of [
  ['Data Engineer I - Risk', 'Data Engineer II - Risk', false],
  ['Data Engineer 1, Risk', 'Data Engineer 2, Risk', false],
  ['Research Scientist Genomics Level 5', 'Research Scientist Genomics Level 7', false],
  ['Software Engineer II, Payments', 'Software Engineer 2, Payments', true],
  ['Software Engineer II, Payments', 'Software Engineer, Payments', true],
  ['Learning Development Designer III', 'Learning Development Designer III (Repost)', true],
  ['I/O Storage Engineer, Kernel', 'I/O Storage Engineer, Kernel (Remote)', true],
]) eq(`roleFuzzyMatch "${a}" ~ "${b}" is ${want}`, roleFuzzyMatch(a, b), want);

// ── dedup-tracker: records that prove an application ────────────────────
function dedup(...rows) {
  const box = sandbox(`# Applications\n\n${HEAD}\n${SEP}\n${rows.join('\n')}\n`);
  return box && runOn(box, 'dedup-tracker.mjs').rows.map((c) => [c[1], c[4], c[6]]);
}
for (const [label, rows, want] of [
  ['dedup keeps a Rejected row next to a higher-scored Evaluated one',
    [row(1, ROLE, '4.0', 'Rejected'), row(2, ROLE, '4.3', 'Evaluated')],
    [['1', ROLE, 'Rejected'], ['2', ROLE, 'Evaluated']]],
  ['dedup keeps two different roles that share a tracker number',
    [row(7, 'Data Engineer', '3.5', 'Applied', { report: 7 }), row(7, 'Office Manager', '4.4', 'Evaluated', { report: 12 })],
    [['7', 'Data Engineer', 'Applied'], ['7', 'Office Manager', 'Evaluated']]],
  ['control: two Evaluated duplicates still collapse to the higher score',
    [row(1, ROLE, '4.0', 'Evaluated'), row(2, ROLE, '4.3', 'Evaluated')],
    [['2', ROLE, 'Evaluated']]],
  ['control: one report number is one record, whatever the title',
    [row(1, 'Data Engineer', '3.5', 'Applied', { report: 5 }), row(2, 'Data Engineer (Remote)', '4.4', 'Evaluated', { report: 5 })],
    [['2', 'Data Engineer (Remote)', 'Applied']]],
]) {
  const got = dedup(...rows);
  if (got) eq(label, got, want);
}

// ── followup-cadence: one bad date, and follow-ups already sent ─────────
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const tracker = (...rows) => `${HEAD}\n${SEP}\n${rows.join('\n')}\n`;
const sent = (...dates) => ['| num | appNum | date | company | role | channel | contact | notes |', '|---|---|---|---|---|---|---|---|',
  ...dates.map((d, i) => `| ${i + 1} | 1 | ${d} | Acme | Eng | email | x | |`)].join('\n');
function cadence(rows, followups = '') {
  try { return analyzeFromContent(tracker(...rows), followups).entries.map((e) => [e.num, e.urgency, e.nextFollowupDate]); }
  catch (e) { return `threw ${e.name}: ${e.message}`; }
}
const at = (n, status) => row(1, 'Eng', '4.0', status, { date: day(n) });
eq('one impossible tracker date does not stop the report',
  cadence([row(1, 'Eng', '4.0', 'Applied', { date: '2026-06-32' }), row(2, 'Dev', '4.0', 'Applied', { date: day(-2) })]), [[2, 'waiting', day(5)]]);
eq('one impossible follow-up date does not stop the report', cadence([at(-10, 'Applied')], sent('2026-13-01')), [[1, 'overdue', day(-3)]]);
eq('an unreadable follow-up date does not hide a readable one', cadence([at(-20, 'Applied')], sent(day(-3), '9/9/2026')).length, 1);
eq('an impossible pinned date is ignored', cadence([at(-2, 'Applied')], '- next #1 2026-02-31\n'), [[1, 'waiting', day(5)]]);
for (const status of ['Responded', 'Interview']) {
  eq(`${status}: a follow-up sent yesterday is not overdue`, cadence([at(-10, status)], sent(day(-1))), [[1, 'waiting', day(2)]]);
  eq(`${status}: a follow-up sent 3 days ago is due`, cadence([at(-10, status)], sent(day(-3))), [[1, 'overdue', day(0)]]);
  eq(`control: ${status} with no follow-up is overdue`, cadence([at(-10, status)])[0][1], 'overdue');
}
{
  const box = sandbox(tracker(at(-10, 'Applied')));
  if (box) {
    let got;
    const followupsFile = join(box.dir, 'data', 'follow-ups.md');
    writeFileSync(followupsFile, sent('2026-13-01'));
    const none = join(box.dir, 'none');
    try { got = computeAllStats({ appsFile: box.apps, followupsFile, scanHistoryFile: none, scanRunsFile: none, portalsFile: none, portalHealthFile: none }).tracker.total; }
    catch (e) { got = `threw ${e.message}`; }
    rmSync(box.dir, { recursive: true, force: true });
    eq('stats survives one impossible follow-up date', got, 1);
  }
}

// ── archive-posting: every posting gets its own file ────────────────────
{
  let dir = null;
  try {
    // The script reads data/pipeline.md next to itself, so run a copy: never the user's own inbox.
    dir = mkdtempSync(join(tmpdir(), 'jobber-archive-'));
    mkdirSync(join(dir, 'data'));
    const playwright = pathToFileURL(createRequire(join(ROOT, 'package.json')).resolve('playwright')).href;
    writeFileSync(join(dir, 'archive-posting.mjs'), readFileSync(join(ROOT, 'archive-posting.mjs'), 'utf8')
      .replace("import { chromium } from 'playwright'", `import pw from '${playwright}'; const { chromium } = pw`)
      .replaceAll("from './", `from '${pathToFileURL(ROOT).href}/`));
    writeFileSync(join(dir, 'data', 'pipeline.md'), ['## Pending', '',
      '- [ ] https://a.example/1 | Εθνική Τράπεζα | Αναλυτής', '- [ ] https://a.example/2 | Τράπεζα Πειραιώς | Μηχανικός',
      '- [ ] https://b.example/1 | Acme | Data Engineer', '- [ ] https://b.example/2 | Acme | Data Engineer', ''].join('\n'));
  } catch (e) {
    warn(`archive fixture could not be built: ${e.message}`);
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  }
  if (dir) {
    const r = spawnSync(NODE, [join(dir, 'archive-posting.mjs'), '--pipeline', '--dry-run'], { encoding: 'utf8', timeout: 60_000 });
    const names = [...r.stdout.matchAll(/Output:\s+jds\/\d{4}-\d{2}-\d{2}_(.+)\.pdf/g)].map((m) => m[1]);
    eq('four postings get four file names', names, ['εθνική-τράπεζα_αναλυτής', 'τράπεζα-πειραιώς_μηχανικός', 'acme_data-engineer', 'acme_data-engineer-2']);
    rmSync(dir, { recursive: true, force: true });
  }
}

eq('artifactSlug keeps Greek letters', artifactSlug('Εθνική Τράπεζα, Α.Ε.'), 'εθνική-τράπεζα-αε');
eq('control: artifactSlug of a Latin name is unchanged', artifactSlug('Acme, Inc. (EU)'), 'acme-inc-eu');
eq('control: artifactSlug of pure punctuation is "unknown"', artifactSlug('—!?'), 'unknown');
eq('artifactSlug stays short enough for a file name', Buffer.byteLength(artifactSlug('株'.repeat(80))) <= 100, true);

// ── salary-gap: European number formats ─────────────────────────────────
for (const [raw, want] of [
  ['80.000 EUR', 80000], ['80.000-90.000 EUR', 85000], ['1.234.567 EUR', 1234567], ['45.000,00 EUR', 45000], ['82,5k EUR', 82500],
  ['80,000 EUR', 80000], ['82.5k', 82500], ['$123,684-$254,644 USD', 189164], ['1,234.56', 1234.56], ['35.50 EUR', 35.5], ['0.500', 0.5],
]) eq(`parseAmount("${raw}")`, parseAmount(raw)?.mid, want);

// ── agent-inbox: the numbers shown are the numbers resolve takes ────────
{
  let dir = null;
  try { dir = mkdtempSync(join(tmpdir(), 'jobber-inbox-')); } catch (e) { warn(`inbox fixture could not be built: ${e.message}`); }
  if (dir) {
    const file = join(dir, 'inbox.md');
    const inbox = (...a) => spawnSync(NODE, [join(ROOT, 'agent-inbox.mjs'), ...a], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, JOBBER_INBOX: file } }).stdout;
    for (const t of ['first', 'second', 'third']) inbox('add', t);
    inbox('resolve', '1');
    const shown = /^\s*(\d+)\. .*second$/m.exec(inbox('list', '--all'))?.[1];
    inbox('resolve', shown ?? 'none');
    const open = existsSync(file) ? [...readFileSync(file, 'utf8').matchAll(/^- \[ \].*— (\w+)$/gm)].map((m) => m[1]) : null;
    eq('resolving the number that `list --all` shows for "second" resolves "second"', open, ['third']);
    rmSync(dir, { recursive: true, force: true });
  }
}
