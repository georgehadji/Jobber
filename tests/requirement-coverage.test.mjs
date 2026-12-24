import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import { blockBEntries, readPosting, requirementCoverage } from '../requirement-coverage.mjs';

console.log('\nrequirement coverage');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));

const statedRequirements = (posting) => readPosting(posting).requirements;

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


const LINES = ['Experience managing budgets', 'Must have a driving licence', 'Compensation modelling', 'The role is remote', 'SQL'];
eq('short unmarked requirements are not headings', statedRequirements(`Requirements\n${LINES.join('\n')}`), LINES);
eq('...while a real heading there still ends the list', statedRequirements('Requirements\nSQL\nCompensation\nFree lunch'), ['SQL']);
for (const [label, posting] of [
  ['bold parts of a bold list', '**Requirements**\n**Languages we use**\n- Python\n**People**\n- Teamwork\n**Benefits**\n- Lunch'],
  ['a heading right after the list heading', '## Requirements\n## Stack\n- Python\n- Teamwork\n## Culture\n- Fun'],
  ['emoji in front of headings', '## 🎯 Requirements\n- Python\n## ⭐ Nice to have\n- Teamwork\n## 🎁 Benefits\n- Lunch'],
]) eq(`reads ${label}`, statedRequirements(posting), ['Python', 'Teamwork']);

const MIXED = '## Aufgaben\n- Planen\n\n## Ihr Profil\nFließend Deutsch\nFührerschein\n\n## Skills\n- Go\n\n## Benefits\n- Lunch';
eq('lists under unknown headings are named, known other lists are not', readPosting(MIXED), { requirements: ['Go'], skipped: ['Aufgaben', 'Ihr Profil'] });
eq('...also when the headings have no markup', readPosting('Ihr Profil\n- Deutsch\n\nSkills\n- Go'), { requirements: ['Go'], skipped: ['Ihr Profil'] });
eq('nothing is skipped in an English posting', readPosting(POSTING).skipped, []);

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
const missing = (text) => requirementCoverage(text, STATED).filter((r) => !r.covered).map((r) => r.requirement);
const ROWS = '| Python, SQL | L3 | Yes |\n| Kubernetes cluster work | L4 | Yes |\n| Terraform module | none | Gap |';

eq('a requirement that only other blocks name is missing', missing(report(ROWS)), ['Fluent German']);
eq('...and a row for it settles that', missing(report(`${ROWS}\n| Fluent German | none | Gap |`)), []);
eq('...and so does a bullet under Gaps', missing(report(ROWS, '- Fluent German: not in the CV')), []);
eq('the evidence column does not count as the requirement', missing(report(`${ROWS}\n| Office tools | Fluent German speaker | Yes |`)), ['Fluent German']);
eq('header rows and row numbers are not entries', blockBEntries('## Block B — Match\n| # | JD requirement |\n|---|---|\n| 1 | Python |\n## Block C'), ['Python']);

const against = (entry, requirement) => { const [{ covered, unnamed }] = requirementCoverage(`## B) Match\n${entry}`, [requirement]); return [covered, unnamed]; };
eq('one of two skills is not enough', against('- Python', 'Python and Rust'), [false, ['Rust']]);
eq('...but two entries may answer it together', against('- Python\n- Rust', 'Python and Rust'), [true, []]);
eq('a tool that a long requirement names and no entry does is reported', against('- Build data pipelines with Spark', 'Build data pipelines with Spark and Kafka'), [false, ['Kafka']]);
eq('other forms of a word are the same word', ['Reporting', 'Spot errors', 'Communicating', 'Companies'].map((r, i) => against(`- ${['Reports', 'Spotting error', 'Communication', 'Company'][i]}`, r)[0]), [true, true, true, true]);
eq('words that only start alike are not', ['Communication', 'Internal audits', 'Java'].map((r, i) => against(`- ${['Community', 'International audits', 'JavaScript'][i]}`, r)[0]), [false, false, false]);

const dir = mkdtempSync(join(tmpdir(), 'requirement-coverage-'));
try {
  const file = (name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };
  const cli = (...args) => { const r = spawnSync(process.execPath, [join(ROOT, 'requirement-coverage.mjs'), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const posting = file('posting.md', POSTING);
  const gap = cli(file('gap.md', report(ROWS)), posting, '--summary');
  eq('the CLI lists what is missing and exits 0', [gap.code, /1 of the 4/.test(gap.out), /- Fluent German/.test(gap.out)], [0, true, true]);
  const full = cli(file('full.md', report(`${ROWS}\n| Fluent German | none | Gap |`)), posting, '--summary');
  eq('...and says so when nothing is', [full.code, full.out.trim()], [0, 'Block B names all 4 requirements found in the posting.']);
  const mixed = cli(file('go.md', '## B) Match\n- Go'), file('mixed.md', MIXED), '--summary');
  eq('the CLI names the lists it did not compare', [mixed.code, /Not compared[^\n]*\n  - Aufgaben\n  - Ihr Profil/.test(mixed.out)], [0, true]);
  const noList = cli(join(dir, 'full.md'), file('none.md', 'We are a bakery.'));
  eq('no requirement list is "Not checked", never "covered"', [noList.code, /Not checked: no requirement list/.test(noList.err), noList.out], [1, true, '']);
  const noBlock = cli(file('empty.md', '# Evaluation\n\n## A) Role'), posting);
  eq('no Block B is "Not checked" too', [noBlock.code, /Not checked: .*no Block B/.test(noBlock.err), noBlock.out], [1, true, '']);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
