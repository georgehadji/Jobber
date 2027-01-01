// tests/repost-salary-answers.test.mjs — three silent misreadings: parallel openings counted
// as reposts, salary data of report 1000 and later ignored, and a saved form answer that
// breaks the next update of its section. Every case has a control next to it.
import { pass, fail, warn, ROOT, NODE } from './helpers.mjs';
import { execFileSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { detectReposts } from '../detect-reposts.mjs';

console.log('\nReposts, salary reports and saved answers');

const eq = (label, got, want) => JSON.stringify(got) === JSON.stringify(want)
  ? pass(label)
  : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ── detect-reposts ──────────────────────────────────────────────────────
{
  let n = 0;
  const row = (dateStr, location) => ({
    url: `https://acme.test/${++n}`, dateStr, date: new Date(`${dateStr}T00:00:00Z`),
    title: 'Backend Engineer', company: 'Acme', status: 'added', location,
  });
  const counts = (...rows) => detectReposts(rows.map(([d, l]) => row(d, l)), 90).map((c) => c.repostCount);

  eq('one title in three cities on one day is not a repost',
    counts(['2026-01-01', 'Berlin'], ['2026-01-01', 'Paris'], ['2026-01-01', 'Rome']), []);
  eq('one title in three cities, found on different days, is not a repost',
    counts(['2026-01-01', 'Berlin'], ['2026-01-10', 'Paris'], ['2026-01-20', 'Rome']), []);
  eq('control: one title in one city on three days is a repost seen 3 times',
    counts(['2026-01-01', 'Berlin'], ['2026-01-10', 'Berlin'], ['2026-01-20', 'Berlin']), [3]);
  eq('links first seen on the same day count once in a repost',
    counts(['2026-01-01', 'Berlin'], ['2026-01-01', 'Berlin'], ['2026-01-20', 'Berlin']), [2]);
  eq('"Berlin" and "Berlin, Germany" are one place',
    counts(['2026-01-01', 'Berlin'], ['2026-01-20', 'Berlin, Germany']), [2]);
  eq('an accent does not make a second place',
    counts(['2026-01-01', 'Kraków'], ['2026-01-20', 'Krakow']), [2]);
  for (const unknown of ['', '3 Locations']) {
    eq(`a repost with the location "${unknown}" is still found`,
      counts(['2026-01-01', 'Berlin'], ['2026-01-20', unknown]), [2]);
  }
  eq('a listing with only a country does not join two cities',
    counts(['2026-01-01', 'Germany'], ['2026-01-10', 'Berlin, Germany'], ['2026-01-20', 'Munich, Germany']), [2]);
}

// ── salary-gap ──────────────────────────────────────────────────────────
{
  let dir = null;
  try {
    // Inside the project, so that the copied script still finds js-yaml.
    mkdirSync(join(ROOT, 'output'), { recursive: true });
    dir = mkdtempSync(join(ROOT, 'output', 'salary-report-test-'));
    mkdirSync(join(dir, 'reports'));
    copyFileSync(join(ROOT, 'salary-gap.mjs'), join(dir, 'salary-gap.mjs'));
    for (const num of ['998', '999', '1000']) {
      writeFileSync(join(dir, 'reports', `${num}-acme-2026-01-01.md`),
        `# Eval\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "Acme ${num}"\nrole: "Engineer"\nscore: 4.0\nadvertised_comp: "80k EUR"\n\`\`\`\n`);
    }
  } catch (e) {
    warn(`salary report fixture could not be built: ${e.message}`);
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  }
  if (dir) {
    try {
      const out = JSON.parse(execFileSync(NODE, [join(dir, 'salary-gap.mjs')], { encoding: 'utf8', timeout: 30000 }));
      eq('salary-gap reads report 1000 and lists it after 999',
        out.applications.map((a) => a.num), ['998', '999', '1000']);
    } catch (e) {
      fail(`salary-gap did not run on the fixture: ${e.message}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

// ── application-answers ─────────────────────────────────────────────────
{
  const REPORT = '# Report\n\n## G) Legitimacy\n\nkeep G\n\n## Application Answers\n\nfirst draft\n\n## Keywords extracted\n\nkeep K\n';
  const save = (report, answers) => {
    const input = join(tmp, 'answers.json');
    writeFileSync(input, JSON.stringify(answers));
    execFileSync(NODE, [join(ROOT, 'application-answers.mjs'), '--report', report, '--input', input, '--date', '2026-01-01'],
      { encoding: 'utf8', timeout: 30000 });
    return readFileSync(report, 'utf8');
  };
  let tmp = null;
  try { tmp = mkdtempSync(join(tmpdir(), 'jobber-answers-')); } catch (e) { warn(`answers fixture could not be built: ${e.message}`); }
  if (tmp) {
    try {
      const FINAL = { fieldValues: [{ field: 'Notice', value: 'one month' }] };
      const clean = join(tmp, 'clean.md');
      writeFileSync(clean, REPORT);
      const want = save(clean, FINAL);
      eq('control: an update replaces the section and keeps its neighbours',
        ['keep G', 'keep K', 'one month', 'first draft'].map((t) => want.includes(t)), [true, true, true, false]);

      const cases = {
        'a selection': { selections: [{ question: 'Why', answer: 'Intro\n## Draft text\nOLD' }] },
        'a field value': { fieldValues: [{ field: 'Cover', value: 'Intro\n## Draft text\nOLD' }] },
        'a free-text answer with old Mac line ends': { freeText: [{ question: 'Why', answer: 'Intro\r## Draft text\rOLD' }] },
        'a field value with a Unicode line separator': { fieldValues: [{ field: 'Cover', value: 'Intro\u2028## Draft text\u2028OLD' }] },
      };
      for (const [name, answers] of Object.entries(cases)) {
        const report = join(tmp, 'report.md');
        writeFileSync(report, REPORT);
        const first = save(report, answers);
        if (!first.includes('## Draft text') || !first.includes('OLD')) fail(`${name}: the first save lost the answer`);
        eq(`${name} with a "## " line leaves nothing behind after the next update`, save(report, FINAL), want);
      }
    } catch (e) {
      fail(`application-answers did not run on the fixture: ${e.message}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
