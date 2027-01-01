// tests/save-posting.test.mjs — the posting text is kept with the application, and outcome.mjs uses it.
import { pass, fail, ROOT } from './helpers.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pagePosting, savePosting } from '../save-posting.mjs';

console.log('\nsave posting');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
const errorOf = async (fn) => { try { await fn(); return 'no error'; } catch (e) { return e.message; } };

// ── what counts as a posting ─────────────────────────────────────────────
const TEXT = 'You will run the data team and report to the CTO. '.repeat(6).trim();
const page = (live, text = TEXT) => errorOf(() => pagePosting(live, { title: 'Data Lead', text }, 'https://x.co/1'));
eq('an open posting is accepted', await page({ result: 'active', code: 'apply_control_visible' }), 'no error');
eq('...and so is one without a known apply button', await page({ result: 'uncertain', code: 'no_apply_control' }), 'no error');
eq('a closed posting is refused, with the reason', await page({ result: 'expired', code: 'http_gone', reason: 'HTTP 404' }), 'the posting looks closed (HTTP 404)');
eq('an almost empty page is refused, but not called closed', await page({ result: 'expired', code: 'insufficient_content', reason: 'nav only' }), 'the page could not be read (nav only)');
for (const code of ['bot_challenge', 'access_blocked', 'redirected_off_posting', 'navigation_error', 'blocked_host']) {
  eq(`a page that is not the posting is refused: ${code}`, await page({ result: 'uncertain', code, reason: 'why' }), 'the page could not be read (why)');
}
eq('a page with almost no text is refused', await page({ result: 'active' }, 'Sign in to continue'), 'the page shows too little text to be a posting');
eq('a long posting is not cut', pagePosting({ result: 'active' }, { text: 'word '.repeat(6000) }, 'https://x.co/1').text.length, 29_999);

// ── saving ───────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'jobber-save-posting-'));
try {
  const root = join(dir, 'repo');
  for (const d of ['data', 'reports', 'jds']) mkdirSync(join(root, d), { recursive: true });
  const trackerPath = join(root, 'data', 'applications.md');
  const writeTracker = (acme = 'Acme') => writeFileSync(trackerPath, `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-12-01 | ${acme} | Data Lead | 4.5/5 | Evaluated | ❌ | [001](../reports/001-acme.md) | see https://notes.example/9 |
| 12 | 2026-12-02 | Εταιρεία | Αναλυτής | 4.1/5 | Applied | ❌ | — | https://notes.example/12 |
| 13 | 2026-12-03 | Pasted | Editor | 4.1/5 | Applied | ❌ | [013](../reports/013-pasted.md) | |
| 14 | 2026-12-03 | Nowhere | Editor | 4.1/5 | Applied | ❌ | — | |
`);
  writeTracker();
  writeFileSync(join(root, 'reports', '001-acme.md'), '# Acme\r\n\r\n**Score:** 4.5/5\r\n**URL:** https://acme.example/jobs/1\r\n');
  writeFileSync(join(root, 'reports', '013-pasted.md'), '# Pasted\n\n**URL:** local:jds/pasted.md\n');
  writeFileSync(join(root, 'jds', 'pasted.md'), 'Pasted posting: edit\u200B our books.\n');

  let asked = [];
  const save = (options, text = TEXT) => savePosting({
    root, tracker: trackerPath, today: '2026-12-24', ...options,
    fetch: async (url) => { asked.push(url); return { text, title: 'Data Lead', warnings: ['look here'] }; },
  });

  const first = await save({ num: 1 });
  const saved = readFileSync(join(root, 'data/outcomes/1_acme_data-lead/posting.md'), 'utf-8');
  eq("the address comes from the row's report, not from its notes", asked, ['https://acme.example/jobs/1']);
  eq('the file says what it is and holds the text word for word', saved,
    `# Data Lead — Acme\n\n- **Tracker:** #1\n- **URL:** https://acme.example/jobs/1\n- **Saved:** 2026-12-24\n\n---\n\n${TEXT}\n`);
  eq('the page title and the warnings reach the caller', [first.kept, first.title, first.warnings], [false, 'Data Lead', ['look here']]);

  asked = [];
  const again = await save({ num: 1, today: '2027-01-09' }, 'The posting has changed.');
  eq('a second run keeps the first copy and loads nothing', [again.kept, asked, readFileSync(first.path, 'utf-8') === saved], [true, [], true]);
  writeTracker('Acme Holdings');
  eq('the copy is found again after the company name was corrected', (await save({ num: 1 })).path, first.path);
  const failed = await errorOf(() => savePosting({ num: 1, root, tracker: trackerPath, replace: true, fetch: async () => { throw new Error('the posting looks closed'); } }));
  eq('--replace leaves the old copy when the page cannot be read', [failed, readFileSync(first.path, 'utf-8') === saved], ['the posting looks closed', true]);
  await save({ num: 1, replace: true, today: '2027-01-09' }, 'The posting has changed.');
  eq('--replace overwrites the copy', /Saved:\*\* 2027-01-09[\s\S]*The posting has changed\./.test(readFileSync(first.path, 'utf-8')), true);

  asked = [];
  const greek = await save({ num: 12 });
  eq('without a report the address comes from the notes; #12 does not land in the folder of #1', [asked, readdirSync(join(root, 'data/outcomes')).sort()],
    [['https://notes.example/12'], ['12_εταιρεία_αναλυτής', '1_acme_data-lead']]);
  eq('a Greek company and role stay readable in the file', readFileSync(greek.path, 'utf-8').split('\n')[0], '# Αναλυτής — Εταιρεία');

  asked = [];
  const pasted = await save({ num: 13 });
  eq('a pasted posting is copied from jds/, cleaned, without network', [asked, readFileSync(pasted.path, 'utf-8').split('---\n\n')[1]], [[], 'Pasted posting: edit our books.\n']);
  eq('an address in --url wins over the pasted file', [(await save({ num: 13, url: 'https://x.co/13', replace: true })).kept, asked], [false, ['https://x.co/13']]);

  eq('a row without any address is an error', await errorOf(() => save({ num: 14 })), '#14 has no posting address in its report or notes');
  eq('an unknown row is an error', await errorOf(() => save({ num: 99 })), 'no tracker rows have #99');
  const empty = join(dir, 'empty.txt');
  writeFileSync(empty, ' \n');
  eq('an empty file is not saved', [/has no text$/.test(await errorOf(() => save({ num: 14, textFile: empty }))), existsSync(join(root, 'data/outcomes/14_nowhere_editor'))], [true, false]);
  const pdf = join(dir, 'posting.pdf');
  writeFileSync(pdf, '%PDF-1.7 text');
  eq('a PDF is refused, not saved as text', /not a plain UTF-8 text file/.test(await errorOf(() => save({ num: 14, textFile: pdf }))), true);

  // ── command line ───────────────────────────────────────────────────────
  const env = { ...process.env, JOBBER_TRACKER: trackerPath };
  const cli = (script, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(ROOT, script), ...args], { encoding: 'utf-8', env });
    return { status, stdout, stderr };
  };
  const textFile = join(dir, 'mine.txt');
  writeFileSync(textFile, 'The text that I copied by hand.');
  const byHand = cli('save-posting.mjs', '14', '--text', textFile);
  eq('--text saves the file and exits 0', [byHand.status, /^Saved 31 characters: /.test(byHand.stdout), readFileSync(join(root, 'data/outcomes/14_nowhere_editor/posting.md'), 'utf-8').endsWith('---\n\nThe text that I copied by hand.\n')], [0, true, true]);
  const kept = cli('save-posting.mjs', '#14');
  eq('a kept copy exits 0 and says when it was saved', [kept.status, /^Kept the copy saved on \d{4}-\d\d-\d\d: /.test(kept.stdout)], [0, true]);
  const missing = cli('save-posting.mjs', '99');
  eq('a failure exits 1 and says that nothing was saved', [missing.status, missing.stdout, missing.stderr.trim()], [1, '', 'Posting not saved: no tracker rows have #99']);
  const blocked = cli('save-posting.mjs', '14', '--replace', '--url', 'http://127.0.0.1:1/');
  eq('a private address is refused', [blocked.status, /blocked host 127\.0\.0\.1/.test(blocked.stderr)], [1, true]);
  for (const bad of [[], ['acme'], ['1', '2'], ['1', '--url', 'https://x.co', '--text', textFile]]) {
    const r = cli('save-posting.mjs', ...bad);
    eq(`usage error: ${bad.join(' ') || 'no arguments'}`, [r.status, /Usage: node save-posting\.mjs/.test(r.stderr)], [1, true]);
  }

  // ── outcome.mjs ────────────────────────────────────────────────────────
  const files = (folder) => readdirSync(join(root, 'data/outcomes', folder)).sort();
  const outcome = (num) => JSON.parse(cli('outcome.mjs', String(num), 'interview_progress', '--json').stdout);
  const kept14 = readFileSync(join(root, 'data/outcomes/14_nowhere_editor/posting.md'), 'utf-8');
  eq('an outcome keeps the saved posting: no second copy, no "missing" note', [outcome(14).postingArchived, files('14_nowhere_editor'), readFileSync(join(root, 'data/outcomes/14_nowhere_editor/posting.md'), 'utf-8') === kept14],
    [true, ['outcome.md', 'posting.md', 'submitted_cv.md'], true]);
  rmSync(join(root, 'data/outcomes/14_nowhere_editor'), { recursive: true });
  eq('...and without a saved posting it still writes that note (control)', [outcome(14).postingArchived, files('14_nowhere_editor')], [false, ['outcome.md', 'posting_missing.md', 'submitted_cv.md']]);
  writeFileSync(trackerPath, readFileSync(trackerPath, 'utf-8') + '| 15 | 2026-12-03 | Linked | Editor | 4.1/5 | Applied | ❌ | — | local:jds/pasted.md |\n');
  eq('a text file linked in the notes keeps its type', [outcome(15).postingArchived, files('15_linked_editor')], [true, ['outcome.md', 'posting.md', 'submitted_cv.md']]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
