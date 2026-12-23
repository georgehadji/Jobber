// tests/copied-phrases.test.mjs — runs of 5+ words a draft shares with the posting.
import { pass, fail, warn, ROOT } from './helpers.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { copiedPhrases } from '../copied-phrases.mjs';

console.log('\ncopied phrases');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const phrases = (...args) => copiedPhrases(...args).map((c) => c.phrase);

const POSTING = 'You will own the end-to-end machine learning lifecycle.\nWe’re a team that ships fast and learns from every release. Python, SQL and Airflow.';

eq('a lifted run is reported whole, once, as the draft spells it', copiedPhrases('At Acme I would **Own the end-to-end machine learning** lifecycle, then rest.', POSTING),
  [{ phrase: 'Own the end-to-end machine learning** lifecycle', words: 8 }]);
eq('exactly 5 words is a run, 4 words is not', [phrases('She ships fast and learns from mistakes', POSTING), phrases('She ships fast and learns by doing', POSTING)], [['ships fast and learns from'], []]);
eq('two separate runs are two findings', phrases('I own the end-to-end machine models. Later it ships fast and learns from us.', POSTING), ['own the end-to-end machine', 'ships fast and learns from']);
eq('single hard keywords are fine', phrases('I ran Python jobs, wrote SQL daily, and moved us to Airflow for machine learning.', POSTING), []);
eq('quote style, line breaks and invisible characters do not hide a copy', phrases("we're a team\nthat sh\u00ADips fast", POSTING), ["we're a team that ships fast"]);

const own = ['Led a team that ships fast and learns from every release.'];
eq("a phrase from the candidate's own CV is theirs", phrases('a team that ships fast and learns from every release', POSTING, own), []);
eq('...but not when the CV only holds it split over two files', phrases('ships fast and learns from every', POSTING, ['ships fast and', 'learns from every']), ['ships fast and learns from every']);

eq('Greek', phrases('Είμαι υπεύθυνος για την ανάπτυξη νέων προϊόντων στην Αθήνα.', 'Θα είστε ΥΠΕΎΘΥΝΟΣ για την ανάπτυξη νέων προϊόντων.'), ['υπεύθυνος για την ανάπτυξη νέων προϊόντων']);
eq('Chinese, which has no spaces', [phrases('我负责机器学习平台的建设和运营工作', '你将负责机器学习平台的建设和运营').length, phrases('我做过数据分析', '你将负责机器学习平台的建设和运营').length], [1, 0]);

// ── command line ─────────────────────────────────────────────────────────
let dir = '';
try {
  dir = mkdtempSync(join(tmpdir(), 'jobber-copied-'));
  writeFileSync(join(dir, 'posting.md'), POSTING);
  writeFileSync(join(dir, 'copied.md'), 'I like a team that ships fast and learns from every release.');
  writeFileSync(join(dir, 'clean.md'), 'My last project cut the loading time of our web shop in half.');
  writeFileSync(join(dir, 'cv.md'), own[0]);
  writeFileSync(join(dir, 'empty.md'), '\n');
} catch (e) {
  warn(`could not build the command line fixture: ${e.message}`);
  dir = '';
}
if (dir) {
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [join(ROOT, 'copied-phrases.mjs'), ...args], { cwd: dir, encoding: 'utf-8' });
    return [r.status, (r.stdout || r.stderr).trim().split('\n')];
  };
  const found = '  - "a team that ships fast and learns from every release" (10 words)';
  eq('the summary lists the phrase and exits 0', cli('copied.md', 'posting.md', '--summary', '--own', 'clean.md'), [0, ['Copied from the posting (5 or more words in a row):', found]]);
  eq('--own names the candidate file to compare with', cli('copied.md', 'posting.md', '--summary', '--own', 'cv.md'), [0, ['No run of 5 or more words is copied from the posting.']]);
  eq('a clean draft says so', cli('clean.md', 'posting.md', '--summary'), [0, ['No run of 5 or more words is copied from the posting.']]);
  const refused = (label, reason, ...args) => {
    const [status, out] = cli(...args);
    eq(label, [status, out[0].includes(reason), out.at(-1).startsWith('Usage: node copied-phrases.mjs')], [1, true, true]);
  };
  refused('an empty posting is refused, not called clean', 'empty.md has fewer than 5 words', 'copied.md', 'empty.md');
  refused('an empty draft is refused too', 'empty.md has fewer than 5 words', 'empty.md', 'posting.md');
  refused('a missing file is refused', 'ENOENT', 'copied.md', 'nope.md');
  refused('a mistyped option is refused', '--sumary', 'copied.md', 'posting.md', '--sumary');
  refused('one file is not enough', 'needs a draft file and a posting file', 'copied.md');
  rmSync(dir, { recursive: true, force: true });
}
