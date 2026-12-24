import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import { blockBEntries, requirementCoverage, statedRequirements } from '../requirement-coverage.mjs';

console.log('\nrequirement coverage');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));

const POSTING = `# Data Engineer
We build tools for hospitals.

## What you'll do
- Run the nightly loads

## Requirements
- Python and SQL
- 5+ years with Kubernetes clusters
- Fluent German

### Nice to have
- Terraform modules

## Benefits
- Free lunch`;
const STATED = ['Python and SQL', '5+ years with Kubernetes clusters', 'Fluent German', 'Terraform modules'];
eq('takes the required and the nice-to-have list, not duties or benefits', statedRequirements(POSTING), STATED);
eq('a posting without a requirement list gives none', statedRequirements('We are a bakery.\n\n- Fresh bread\n- Good coffee'), []);

for (const [label, posting] of [
  ['bold headings', '**Requirements**\n- Python and SQL\n\n**What we offer**\n- Free lunch'],
  ['plain headings and no bullet marks', 'Who you are\nPython and SQL\n\nBenefits\nFree lunch'],
  ['a list on the heading line', 'Requirements: Python and SQL\nBenefits:\nFree lunch'],
  ['other bullet marks, and a wrapped line', "Person specification\n◼ Python\nand SQL\n\nWhat we offer\n◼ Free lunch"],
]) eq(`reads ${label}`, statedRequirements(posting), ['Python and SQL']);

eq('an unmarked requirement that starts like a heading is kept', statedRequirements('Requirements\nExperience with Kafka\nPreferred experience in banking'), ['Experience with Kafka', 'Preferred experience in banking']);
eq('a "Location:" line does not end the list', statedRequirements('Requirements\nPython\nLocation: Berlin\nKafka'), ['Python', 'Kafka']);

const report = (rows, gaps = '') => `# Evaluation

## A) Role Summary
| Field | Value |
|---|---|
| Fluent German | in Block A |

## B) Match with CV
| JD requirement | Evidence | Match |
|---|---|---|
${rows}

### Gaps
${gaps}

## C) Level
| Fluent German | in Block C |`;
const missing = (text) => requirementCoverage(text, POSTING).filter((r) => !r.covered).map((r) => r.requirement);
const ROWS = '| Python, SQL | L3 | Yes |\n| Kubernetes cluster work | L4 | Yes |\n| Terraform module | none | Gap |';

eq('a requirement that only other blocks name is missing', missing(report(ROWS)), ['Fluent German']);
eq('...and a row for it settles that', missing(report(`${ROWS}\n| Fluent German | none | Gap |`)), []);
eq('...and so does a bullet under Gaps', missing(report(ROWS, '- Fluent German: not in the CV')), []);
eq('the evidence column does not count as the requirement', missing(report(`${ROWS}\n| Office tools | Fluent German speaker | Yes |`)), ['Fluent German']);
eq('header rows and row numbers are not entries', blockBEntries('## Block B — Match\n| # | JD requirement |\n|---|---|\n| 1 | Python |\n## Block C'), ['Python']);

const dir = mkdtempSync(join(tmpdir(), 'requirement-coverage-'));
try {
  const file = (name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };
  const cli = (...args) => { const r = spawnSync(process.execPath, [join(ROOT, 'requirement-coverage.mjs'), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const posting = file('posting.md', POSTING);
  const gap = cli(file('gap.md', report(ROWS)), posting, '--summary');
  eq('the CLI lists what is missing and exits 0', [gap.code, /1 of the 4/.test(gap.out), /- Fluent German/.test(gap.out)], [0, true, true]);
  const full = cli(file('full.md', report(`${ROWS}\n| Fluent German | none | Gap |`)), posting, '--summary');
  eq('...and says so when nothing is', [full.code, full.out.trim()], [0, 'Block B names all 4 requirements found in the posting.']);
  const noList = cli(join(dir, 'full.md'), file('none.md', 'We are a bakery.'));
  eq('no requirement list is "Not checked", never "covered"', [noList.code, /Not checked: no requirement list/.test(noList.err), noList.out], [1, true, '']);
  const noBlock = cli(file('empty.md', '# Evaluation\n\n## A) Role'), posting);
  eq('no Block B is "Not checked" too', [noBlock.code, /Not checked: .*no Block B/.test(noBlock.err), noBlock.out], [1, true, '']);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
