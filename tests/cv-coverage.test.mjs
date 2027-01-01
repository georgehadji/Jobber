// cv-coverage.mjs: keyword coverage of a tailored CV, counted instead of estimated.
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import { cvCoverage } from '../cv-coverage.mjs';

console.log('\nCV keyword coverage');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const throws = (label, fn, want) => { try { fn(); fail(`${label}: accepted`); } catch (e) { eq(label, e.message.includes(want), true); } };

const CV = {
  candidate: { name: 'Jane Terraform' },
  summary: 'Engineer who takes products go to market.',
  competencies: ['Kafka'],
  experience: [{ company: 'Acme', role: 'Lead', bullets: ['Ran <strong>k8s</strong> clusters in C++', 'Wrote JavaScript and data\n pipelines'] }],
  projects: [{ name: 'Χάρτης', tech: 'PostgreSQL', description: 'Ανάλυση δεδομένων' }],
  skills: [{ category: 'Languages', items: ['Python', 'Rust'] }],
};
const kinds = (words, text) => { const r = cvCoverage(CV, words, text); return [r.evidenced.map((e) => e.keyword), r.listedOnly, r.missing]; };

eq('a keyword in the experience is backed, one in the skills is only listed, the rest is missing', kinds(['Data pipelines', 'Python', 'Kafka', 'Docker']), [['Data pipelines'], ['Python', 'Kafka'], ['Docker']]);
eq('other spellings of a skill match', kinds(['Kubernetes', 'Postgres']), [['Kubernetes', 'Postgres'], [], []]);
eq('a hit quotes its line without markup', cvCoverage(CV, ['Kubernetes']).evidenced[0].line, 'Ran k8s clusters in C++');
eq('Java is not JavaScript, C is not C++, Go is not "go to market"', kinds(['Java', 'C', 'Go', 'C++', 'JavaScript']), [['C++', 'JavaScript'], [], ['Java', 'C', 'Go']]);
eq('"Go" itself is found', cvCoverage({ experience: ['Services in Go and SQL'] }, ['Go', 'golang']).evidenced.length, 1);
eq('Greek keywords match whole words', kinds(['Ανάλυση δεδομένων', 'Ανάλυσ']), [['Ανάλυση δεδομένων'], [], ['Ανάλυσ']]);
eq('the candidate\'s own name is no keyword hit', kinds(['Terraform']), [[], [], ['Terraform']]);

const mixed = cvCoverage(CV, ['Kubernetes', 'k8s', 'Python', 'Docker', ' ', '']);
eq('two spellings count once and blanks do not count', [mixed.keywords, mixed.coverage, mixed.evidenceCoverage], [3, 67, 33]);
eq('with the PDF text, a keyword lost in the PDF is missing', kinds(['Kubernetes', 'Python'], 'Ran k8s\nclusters'), [['Kubernetes'], [], ['Python']]);
eq('...and a phrase broken over two lines is found', kinds(['data pipelines'], 'Wrote data\npipelines'), [['data pipelines'], [], []]);

eq('...and tags that run together in the PDF text are found', kinds(['Kafka', 'Python', 'Rust'], 'KafkaPython\nclusters'), [[], ['Kafka', 'Python'], ['Rust']]);

throws('no keywords is an error, not 0%', () => cvCoverage(CV, [' ', '/']), 'No keywords');
throws('a payload without experience or projects is an error', () => cvCoverage({ skills: ['Python'] }, ['Python']), 'no text under');
throws('an empty PDF text is an error, not 0%', () => cvCoverage(CV, ['Python'], ' \n'), 'empty');
throws('an oversized keyword list is an error', () => cvCoverage(CV, Array.from({ length: 101 }, (_, i) => `word${i}`)), 'Too many');

const dir = mkdtempSync(join(tmpdir(), 'jobber-coverage-'));
try {
  const cv = join(dir, 'cv.json');
  writeFileSync(cv, `\uFEFF${JSON.stringify(CV)}`);
  const cli = (...args) => spawnSync(process.execPath, [join(ROOT, 'cv-coverage.mjs'), ...args], { encoding: 'utf-8' });
  const json = cli(cv, '--keywords', 'Kubernetes, Python, CI/CD');
  eq('the command prints JSON', [json.status, JSON.parse(json.stdout || '{}').missing], [0, ['CI/CD']]);
  const sum = cli(cv, '--keywords', 'Kubernetes, Python', '--summary');
  eq('--summary prints both numbers', [/Keyword coverage: 100% \(2 of 2\)/.test(sum.stdout), /certifications: 50% \(1 of 2\)/.test(sum.stdout)], [true, true]);
  for (const [label, args, want] of [
    ['no keywords', [cv], '--keywords are required'],
    ['an unknown option', [cv, '--keywords', 'x', '--jd'], 'Unknown argument: --jd'],
    ['a missing text file', [cv, '--keywords', 'x', '--text', join(dir, 'none.txt')], 'ENOENT'],
  ]) { const r = cli(...args); eq(`${label} exits 1 and says why`, [r.status, r.stderr.includes(want)], [1, true]); }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
