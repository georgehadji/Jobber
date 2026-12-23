// tests/deadlines.test.mjs — closing dates: from the provider, through the inbox and reports, to the sweep.
import { pass, fail, ROOT } from './helpers.mjs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { closingDay, daysLeft, isPast, localToday } from '../lib/closing-date.mjs';
import { markProcessed, parseInbox } from '../lib/pipeline-inbox.mjs';
import { validateReportSummary } from '../lib/report-schema.mjs';
import { finalizeJobs } from '../providers/_finalize.mjs';
import { normalizeJob } from '../providers/arbetsformedlingen.mjs';
import { inferClosesAt, parseSearchPage } from '../providers/jobs-ac-uk.mjs';
import greenhouse from '../providers/greenhouse.mjs';
import pinpoint from '../providers/pinpoint.mjs';
import recruitee from '../providers/recruitee.mjs';
import { formatPipelineOffer, loadSeenUrls } from '../scan.mjs';
import { bucket, run } from '../deadlines.mjs';

console.log('\nclosing dates');

const eq = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? pass(label) : fail(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));

// ── reading a date ───────────────────────────────────────────────────────
eq('closingDay keeps the day the source states', ['2027-01-04T02:45:00-05:00', '2027-02-05T23:59:59', ' 2027-01-05', '2024-01-05 12:00:00 UTC', new Date('2027-01-04')].map(closingDay),
  ['2027-01-04', '2027-02-05', '2027-01-05', '2024-01-05', '2027-01-04']);
eq('closingDay rejects what is not a real date', ['2027-02-31', '2027-01-045', '4 Jan', '', null, undefined, 1767484800000, new Date('x')].map(closingDay), Array(8).fill(''));
eq('daysLeft counts calendar days, also over a clock change', [daysLeft('2026-03-30', '2026-03-28'), daysLeft('2026-12-22', '2026-12-23')], [2, -1]);
eq('a role is past only after a full extra day; an unknown date never is', [isPast('2026-12-21', '2026-12-23'), isPast('2026-12-22', '2026-12-23'), isPast('', '2026-12-23')], [true, false, false]);
eq('localToday is a plain day', closingDay(localToday()), localToday());

// ── providers ────────────────────────────────────────────────────────────
{
  const ctx = (json) => ({ fetchJson: async () => json, fetchText: async () => JSON.stringify(json) });
  const closes = async (p, entry, json) => {
    try { return finalizeJobs(p.id, await p.fetch(entry, ctx(json))).map((j) => j.closesAt ?? null); } catch (e) { return e.message; }
  };
  const gh = (id, d) => ({ id, title: 'T', absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`, location: { name: 'X' }, application_deadline: d });
  eq('greenhouse', await closes(greenhouse, { name: 'Acme', careers_url: 'https://job-boards.greenhouse.io/acme' }, { jobs: [gh(1, '2027-01-04T02:45:00-05:00'), gh(2, null)] }), ['2027-01-04', null]);
  const pp = (d) => ({ title: 'T', url: 'https://acme.pinpointhq.com/en/postings/1', deadline_at: d });
  eq('pinpoint', await closes(pinpoint, { name: 'Acme', careers_url: 'https://acme.pinpointhq.com' }, { data: [pp('2027-01-04T23:59:00Z'), pp(null)] }), ['2027-01-04', null]);
  const re = (d) => ({ title: 'T', careers_url: 'https://acme.recruitee.com/o/t', close_at: d });
  eq('recruitee', await closes(recruitee, { name: 'Acme', careers_url: 'https://acme.recruitee.com' }, { offers: [re('2027-01-04 12:00:00 UTC'), re(null)] }), ['2027-01-04', null]);
  const af = (d) => finalizeJobs('arbetsformedlingen', [normalizeJob({ headline: 'T', webpage_url: 'https://arbetsformedlingen.se/platsbanken/annonser/1', application_deadline: d })])[0].closesAt ?? null;
  eq('arbetsformedlingen', [af('2027-02-05T23:59:59'), af(null)], ['2027-02-05', null]);
  eq('the contract drops a malformed closesAt and keeps the job', finalizeJobs('x', [{ title: 'T', url: 'https://a.co/1', closesAt: 'soon' }]), [{ title: 'T', url: 'https://a.co/1' }]);

  // Card markup as served by www.jobs.ac.uk/search on 2026-12-23.
  const card = (closing) => `<div class="j-search-result__result"><a href="/job/AAA111/ok">T</a>${closing ? `<div class="j-search-result__date"> <span class="j-search-result__date-span j-search-result__date">Closes</span> <span class="j-search-result__date-span j-search-result__date--blue ">${closing}</span> </div>` : ''}</div>`;
  const now = Date.UTC(2026, 11, 23, 12);
  eq('jobs.ac.uk card, and one with no closing date', parseSearchPage(card('11 Jan') + card(''), now).jobs.map((j) => j.closesAt ?? null), ['2027-01-11', null]);
  eq('jobs.ac.uk year: next January, last week, next autumn, nonsense', ['11 Jan', '18 Dec', '15 Oct', '31 Feb'].map((d) => inferClosesAt(d, now) ?? null), ['2027-01-11', '2026-12-18', '2027-10-15', null]);
}

// ── inbox row and report field ───────────────────────────────────────────
{
  const offer = { url: 'https://a.co/1', company: 'Acme', title: 'Dev', location: 'Athens', postedAt: Date.UTC(2026, 11, 1), trustScore: 60, trustFlags: [] };
  eq('the scanner writes closes: between posted: and trust:', formatPipelineOffer({ ...offer, closesAt: '2027-01-04' }), '- [ ] https://a.co/1 | Acme | Dev | Athens | posted: 2026-12-01 | closes: 2027-01-04 | trust: 60');
  eq('control: an unknown or malformed date adds nothing', [undefined, 'x | y\n- [ ] z'].map((closesAt) => formatPipelineOffer({ ...offer, closesAt }).includes('closes:')), [false, false]);
  const report = (closing_date) => validateReportSummary({ score: 4, legitimacy_tier: 'High Confidence', closing_date });
  eq('the report validator accepts a date, null and absent, and names a bad one', [report('2027-01-04'), report(null), report(undefined), report('soon').length], [[], [], [], 1]);
}

// ── the sweep ────────────────────────────────────────────────────────────
{
  const root = mkdtempSync(join(tmpdir(), 'jobber-deadlines-'));
  const savedTracker = process.env.JOBBER_TRACKER;
  delete process.env.JOBBER_TRACKER;
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'reports'));
    const pipeline = join(root, 'data', 'pipeline.md');
    const inbox = [
      '# Pipeline', '', '## Pending', '',
      '- [ ] https://a.co/past | Acme | Past Role | Athens | posted: 2026-11-01 | closes: 2026-12-21 | trust: 60',
      '- [ ] https://a.co/yesterday | Acme | Grace Role | closes: 2026-12-22',
      '- [ ] https://a.co/week | Acme | Week Role | closes: 2026-12-30',
      '- [ ] https://a.co/later | Acme | Later Role | closes: 2026-12-31',
      '- [ ] https://a.co/undated | Acme | Undated Role',
      '- [ ] https://a.co/bare | closes: 2026-12-01',
      '- [!] https://a.co/error | Acme | Error Role | closes: 2026-12-01',
      '', '## Processed', '',
      '- [x] #001 | https://a.co/done | Acme | Done Role | 4.2/5 | PDF ✅', '',
    ].join('\r\n');
    writeFileSync(pipeline, inbox);
    const rows = [['001', 'Evaluated', '2026-12-24'], ['002', 'Evaluated', '2026-12-01'], ['003', 'Applied', '2026-12-24'], ['004', 'Evaluated', 'null'], ['005', 'Evaluated', null]];
    writeFileSync(join(root, 'data', 'applications.md'), ['# Applications', '', '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|',
      ...rows.map(([n, status]) => `| ${n} | 2026-12-01 | Co${n} | Role${n} | 4.2/5 | ${status} | ❌ | [${n}](../reports/${n}.md) | |`)].join('\n'));
    for (const [n, , date] of rows) {
      if (date) writeFileSync(join(root, 'reports', `${n}.md`), `# R\n\n## Machine Summary\n\n\`\`\`yaml\nscore: 4.2\nclosing_date: ${date}\n\`\`\`\n`); // 005 has no report file
    }
    const today = '2026-12-23';
    const names = (b) => ({ soon: b.soon.map((i) => i.role), past: b.past.map((i) => i.role) });

    const before = await run({ root, today });
    eq('inbox: yesterday and the 7th day are soon, the 8th day and undated rows are not', names(before.inbox), { soon: ['Grace Role', 'Week Role'], past: ['', 'Past Role'] }); // '' is the bare URL row
    eq('tracker: only Evaluated rows with a date are listed', names(before.tracker), { soon: ['Role001'], past: ['Role002'] });
    eq('control: without --expire the inbox file is unchanged', readFileSync(pipeline, 'utf-8') === inbox, true);
    eq('--days widens the window', names((await run({ root, today, days: 8 })).inbox).soon, ['Grace Role', 'Week Role', 'Later Role']);

    const tracker = readFileSync(join(root, 'data', 'applications.md'), 'utf-8');
    const asked = [];
    const check = async (urls) => { asked.push(...urls); return new Map(urls.map((u) => [u, 'closed'])); };
    const after = await run({ root, today, expire: true, check });
    eq('--expire checks the pages of the closed rows only', asked.sort(), ['https://a.co/bare', 'https://a.co/past']);
    const text = readFileSync(pipeline, 'utf-8');
    eq('--expire moves both closed rows', after.inbox.past.map((i) => i.expired), [true, true]);
    eq('...to Processed, in the documented form', text.split('\r\n').filter((l) => l.includes('posting expired')).sort(), [
      '- [x] ~~https://a.co/bare~~ — posting expired (closing date 2026-12-01)',
      '- [x] ~~https://a.co/past | Acme | Past Role~~ — posting expired (closing date 2026-12-21)',
    ]);
    const parsed = parseInbox(text);
    eq('...and they parse as processed with a clean URL', parsed.filter((r) => /bare|past/.test(r.url)).map((r) => [r.url, r.state, r.section]).sort(), [['https://a.co/bare', 'processed', 'processed'], ['https://a.co/past', 'processed', 'processed']]);
    eq('...while every other row stays as it was', parsed.filter((r) => !/bare|past/.test(r.url)).map((r) => r.raw), parseInbox(inbox).filter((r) => !/bare|past/.test(r.url)).map((r) => r.raw));
    eq('...the tracker is untouched', readFileSync(join(root, 'data', 'applications.md'), 'utf-8') === tracker, true);
    await run({ root, today, expire: true, check });
    eq('a second --expire changes nothing', readFileSync(pipeline, 'utf-8') === text, true);
  } catch (e) {
    fail(`deadlines sweep crashed: ${e.stack}`);
  } finally {
    if (savedTracker !== undefined) process.env.JOBBER_TRACKER = savedTracker;
    rmSync(root, { recursive: true, force: true });
  }
  eq('no files at all gives empty lists', await run({ root: join(root, 'gone'), today: '2026-12-23' }), { today: '2026-12-23', days: 7, inbox: { soon: [], past: [] }, tracker: { soon: [], past: [] } });
  eq('bucket sorts by date', bucket([{ closes: '2026-12-25' }, { closes: '2026-12-24' }], '2026-12-23').soon.map((i) => i.closes), ['2026-12-24', '2026-12-25']);
}

// ── which row --expire moves, and what a moved row keeps ─────────────────
{
  const root = mkdtempSync(join(tmpdir(), 'jobber-deadlines-'));
  const savedTracker = process.env.JOBBER_TRACKER;
  const savedCwd = process.cwd();
  delete process.env.JOBBER_TRACKER;
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'reports'));
    const pipeline = join(root, 'data', 'pipeline.md');
    const today = '2026-12-23';
    const inbox = (...rows) => writeFileSync(pipeline, ['## Pending', '', ...rows, '', '## Processed', ''].join('\n'));
    const rowsIn = (section) => parseInbox(readFileSync(pipeline, 'utf-8')).filter((r) => r.section === section).map((r) => r.raw);
    const pages = (states) => async (urls) => new Map(urls.map((u) => [u, states[u]]));

    inbox('- [ ] local:jds/open.md | Open Co | Open Role', '- [ ] local:jds/old.md | Old Co | Old Role | closes: 2026-12-01',
      '- [ ] https://a.co/twin | Acme | Fresh Twin | closes: 2027-02-01', '- [ ] https://a.co/twin | Acme | Old Twin | closes: 2026-12-02');
    await run({ root, today, expire: true, check: pages({ 'https://a.co/twin': 'closed' }) });
    eq('--expire moves the closed row itself, not the first one with the same or no URL', rowsIn('processed').sort(), [
      '- [x] ~~https://a.co/twin | Acme | Old Twin~~ — posting expired (closing date 2026-12-02)',
      '- [x] ~~local:jds/old.md | Old Co | Old Role~~ — posting expired (closing date 2026-12-01)',
    ]);
    eq('...and leaves the open ones pending', rowsIn('pending'), ['- [ ] local:jds/open.md | Open Co | Open Role', '- [ ] https://a.co/twin | Acme | Fresh Twin | closes: 2027-02-01']);

    inbox(...['open', 'unknown', 'silent', 'closed'].map((s) => `- [ ] https://a.co/${s} | Acme | ${s} | closes: 2026-12-01`));
    const kept = await run({ root, today, expire: true, check: pages({ 'https://a.co/open': 'open', 'https://a.co/unknown': 'unknown', 'https://a.co/closed': 'closed' }) });
    eq('a row whose page is open or could not be checked stays pending', kept.inbox.past.map((i) => [i.role, i.page, i.expired]), [['open', 'open', false], ['unknown', 'unknown', false], ['silent', 'unknown', false], ['closed', 'closed', true]]);
    eq('...in the file too', rowsIn('pending').map((r) => r.split(' | ')[2]), ['open', 'unknown', 'silent']);

    process.chdir(root); // loadSeenUrls reads data/ under the working folder
    const { seen } = loadSeenUrls();
    process.chdir(savedCwd);
    eq('an expired URL still counts as seen, an unlisted one does not', ['closed', 'open', 'never'].map((u) => seen.has(`https://a.co/${u}`)), [true, true, false]);

    inbox('- [ ] https://a.co/eval | Acme | Dev | Athens | posted: 2026-12-01 | closes: 2026-12-27', '- [ ] https://a.co/plain | Acme | Ops');
    await markProcessed(pipeline, 'https://a.co/eval', { ref: '#001', score: '4.2/5' });
    await markProcessed(pipeline, 'https://a.co/plain', { ref: '#002', score: '4.2/5' });
    eq('a processed row keeps its closing date, and gets none when it had none', rowsIn('processed'), ['- [x] #002 | https://a.co/plain | Acme | Ops | 4.2/5 | PDF ❌', '- [x] #001 | https://a.co/eval | Acme | Dev | 4.2/5 | PDF ❌ | closes: 2026-12-27']);
    const reports = { '001': ['eval', 'null'], '002': ['plain', 'null'], '003': ['eval', '"2026-12-25"'] };
    writeFileSync(join(root, 'data', 'applications.md'), ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', '|---|---|---|---|---|---|---|---|---|',
      ...Object.keys(reports).map((n) => `| ${n} | 2026-12-01 | Acme | Role${n} | 4.2/5 | Evaluated | ❌ | [${n}](../reports/${n}.md) | |`)].join('\n'));
    for (const [n, [slug, date]] of Object.entries(reports)) writeFileSync(join(root, 'reports', `${n}.md`), `# R\n\n**URL:** https://a.co/${slug}\n\n## Machine Summary\n\n\`\`\`yaml\nscore: 4.2\nclosing_date: ${date}\n\`\`\`\n`);
    eq('a report without a date falls back to its inbox row; its own date wins', (await run({ root, today })).tracker.soon.map((i) => [i.role, i.closes]), [['Role003', '2026-12-25'], ['Role001', '2026-12-27']]);
  } catch (e) {
    fail(`row and date checks crashed: ${e.stack}`);
  } finally {
    process.chdir(savedCwd);
    if (savedTracker !== undefined) process.env.JOBBER_TRACKER = savedTracker;
    rmSync(root, { recursive: true, force: true });
  }
}

// ── command line ─────────────────────────────────────────────────────────
{
  const cli = (...args) => spawnSync(process.execPath, [join(ROOT, 'deadlines.mjs'), ...args], { encoding: 'utf-8' });
  const bad = cli('--days', 'x');
  eq('a bad --days is refused with the usage line', [bad.status, bad.stderr.startsWith('Usage: node deadlines.mjs')], [1, true]);
  const good = cli();
  eq('control: the default run prints JSON', [good.status, Object.keys(JSON.parse(good.stdout || '{}'))], [0, ['today', 'days', 'inbox', 'tracker']]);
}
