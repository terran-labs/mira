#!/usr/bin/env node
// The weekly test suite audit's tables (ops/PROTOCOL.md, "Weekly test suite audit"; AGENTS.md,
// "Testing principle"). Reads git and, for timings, a vitest JSON report. Runs no tests itself.
//
//   node tools/test-audit-report.mjs growth [--days 21]
//       Test files and test cases per day, from the last commit of each day on HEAD's history.
//   node tools/test-audit-report.mjs churn [--days 21] [--min 4]
//       Tests edited in most commits that touched their subject (the source files they import).
//       Rule 8: "When a test has needed editing in most changes to its subject, rewrite it as an
//       invariant or remove it."
//   node tools/test-audit-report.mjs timings <run>... [--top 50] [--slow 10]
//       Slowest files, every test over --slow seconds, and time by directory. A run is a saved
//       log of `npx vitest run` (the default reporter) or a vitest JSON report. Give several runs
//       and each file takes its median.
//   node tools/test-audit-report.mjs weekly [<suite log>...] [--days 7]
//       The week against the week before (docs/TEST-STANDARD.md): files added and removed, new
//       files beside an existing test of their subject, churn, assertions the game may swallow,
//       and from any saved suite logs the slow files, caught assertions and carried failures.
//       Ends with the flags that ask for a reader.
//   node tools/test-audit-report.mjs change [<base>]
//       The tests a change adds or edits that deserve a second look. Advice; it always exits 0.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const TEST_FILE = /\.test\.(ts|tsx|mjs|js)$/
const TEST_CASE = /^\s*(it|test)(\.each\([^)]*\)|\.only|\.skip|\.todo|\.concurrent)?\s*\(/

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 })
const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i < 0 ? fallback : Number(process.argv[i + 1])
}
/** The directory a test is counted under: `tests/<dir>`, or its top-level directory. */
const bucket = file => {
  const parts = file.split('/')
  return parts[0] === 'tests' && parts.length > 2 ? `tests/${parts[1]}` : parts[0]
}
const table = (head, rows) => {
  console.log(`| ${head.join(' | ')} |`)
  console.log(`| ${head.map(() => '---').join(' | ')} |`)
  for (const row of rows) console.log(`| ${row.join(' | ')} |`)
  console.log('')
}

function growth() {
  const days = flag('days', 21)
  // The last commit of each calendar day (committer's local date), newest first.
  const lines = git('log', `--since=${days + 1}.days`, '--first-parent', '--format=%H %cd', '--date=short').trim().split('\n')
  const lastOfDay = new Map()
  for (const line of lines) {
    const [hash, day] = line.split(' ')
    if (!lastOfDay.has(day)) lastOfDay.set(day, hash)
  }
  const rows = []
  let previous = null
  for (const [day, hash] of [...lastOfDay].reverse()) {
    const files = git('ls-tree', '-r', '--name-only', hash).split('\n').filter(f => TEST_FILE.test(f))
    // `git grep -c` prints file:count for each file with a match.
    let cases = 0
    try {
      const out = git('grep', '-cE', TEST_CASE.source.replace('^\\s*', '^[[:space:]]*').replace(/\\s\*/g, '[[:space:]]*'), hash, '--', '*.test.ts', '*.test.tsx', '*.test.mjs', '*.test.js')
      for (const l of out.trim().split('\n')) cases += Number(l.slice(l.lastIndexOf(':') + 1))
    } catch { /* no match */ }
    rows.push([day, hash.slice(0, 9), files.length, previous ? signed(files.length - previous.files) : '', cases, previous ? signed(cases - previous.cases) : ''])
    previous = { files: files.length, cases }
  }
  console.log('Test cases are counted from source (`it(` and `test(` lines), so an `it.each` counts once.\n')
  table(['Day', 'Last commit', 'Test files', 'Change', 'Test cases', 'Change'], rows)
}
const signed = n => (n > 0 ? `+${n}` : `${n}`)

/** Source files a test imports directly, resolved to repository paths that exist at HEAD. */
function subjectsOf(testFile, tracked) {
  const text = readFileSync(testFile, 'utf8')
  const found = new Set()
  for (const m of text.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(testFile), m[1] ?? m[2])).replace(/\?.*$/, '')
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, `${base}/index.ts`]) {
      if (tracked.has(candidate) && !candidate.startsWith('tests/') && !TEST_FILE.test(candidate)) { found.add(candidate); break }
    }
  }
  return found
}

function churn() {
  const days = flag('days', 21)
  const min = flag('min', 4)
  const tracked = new Set(git('ls-files').split('\n'))
  const tests = [...tracked].filter(f => TEST_FILE.test(f))
  // One pass over history: commit -> files it changed.
  const commits = []
  for (const block of git('log', `--since=${days}.days`, '--no-merges', '--name-only', '--format=%x00%H').split('\0').slice(1)) {
    const [, ...files] = block.trim().split('\n')
    commits.push(new Set(files.filter(Boolean)))
  }
  const rows = []
  for (const test of tests) {
    const subjects = subjectsOf(test, tracked)
    if (!subjects.size) continue
    let touchedSubject = 0, touchedBoth = 0, touchedTest = 0
    for (const files of commits) {
      const t = files.has(test)
      if (t) touchedTest++
      let s = false
      for (const f of subjects) if (files.has(f)) { s = true; break }
      if (s) { touchedSubject++; if (t) touchedBoth++ }
    }
    if (touchedSubject >= min && touchedBoth / touchedSubject > 0.5) {
      rows.push([test, touchedBoth, touchedSubject, `${Math.round(100 * touchedBoth / touchedSubject)}%`, touchedTest, subjects.size])
    }
  }
  rows.sort((a, b) => b[1] - a[1])
  console.log(`Tests edited in more than half of the commits that touched a file they import, last ${days} days, at least ${min} such commits. ${commits.length} commits read.\n`)
  table(['Test', 'Edited with subject', 'Commits to subject', 'Share', 'Edits in all', 'Subject files'], rows)
  // The other view: tests edited most often whatever the cause.
  const edits = tests.map(t => [t, commits.filter(c => c.has(t)).length]).filter(r => r[1] >= 8).sort((a, b) => b[1] - a[1]).slice(0, 40)
  console.log(`Most edited tests, last ${days} days.\n`)
  table(['Test', 'Commits'], edits)
}

/** Per-file seconds and slow tests from one vitest JSON report. */
function readJsonReport(text) {
  const report = JSON.parse(text)
  const root = longestCommonDir(report.testResults.map(r => r.name))
  return report.testResults.map(r => ({
    name: r.name.slice(root.length),
    // A file's own time is its tests plus its import and setup; endTime - startTime holds both.
    seconds: ((r.endTime ?? 0) - (r.startTime ?? 0)) / 1000,
    count: (r.assertionResults ?? []).length,
    tests: (r.assertionResults ?? []).map(t => ({ title: t.fullName ?? t.title, seconds: (t.duration ?? 0) / 1000 })),
  }))
}
/**
 * The same from a saved default-reporter log: " ✓ tests/a.test.ts (98 tests) 188ms" for a file and
 * "     ✓ name 1237ms" for a test over vitest's slow limit (300 ms). Faster tests carry no time.
 */
function readLog(text) {
  const files = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '')
    const file = line.match(/^ [✓×❯] (\S+\.test\.\w+) \((\d+) tests?(?: \| [^)]*)?\) (\d+)ms/)
    if (file) { files.push({ name: file[1], seconds: Number(file[3]) / 1000, count: Number(file[2]), tests: [] }); continue }
    const test = line.match(/^ {3,}[✓×] (.+) (\d+)ms$/)
    if (test && files.length) files[files.length - 1].tests.push({ title: test[1], seconds: Number(test[2]) / 1000 })
  }
  return files
}
const median = values => { const v = [...values].sort((a, b) => a - b); return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2 }

function timings() {
  const paths = process.argv.slice(3).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'))
  if (!paths.length) throw new Error('usage: timings <vitest-report.json | vitest.log>...')
  const top = flag('top', 50)
  const slow = flag('slow', 10)
  // Several runs: each file and test takes its median, which a busy shared machine distorts least.
  const merged = new Map()
  for (const p of paths) {
    const text = readFileSync(p, 'utf8')
    for (const f of text.trimStart().startsWith('{') ? readJsonReport(text) : readLog(text)) {
      const m = merged.get(f.name) ?? { name: f.name, runs: [], count: f.count, tests: new Map() }
      m.runs.push(f.seconds); m.count = f.count
      for (const t of f.tests) m.tests.set(t.title, [...(m.tests.get(t.title) ?? []), t.seconds])
      merged.set(f.name, m)
    }
  }
  const files = [...merged.values()].map(m => ({ name: m.name, seconds: median(m.runs), count: m.count, tests: [...m.tests].map(([title, s]) => ({ title, seconds: median(s), worst: Math.max(...s) })) }))
  files.sort((a, b) => b.seconds - a.seconds)
  const total = files.reduce((s, f) => s + f.seconds, 0)
  const cases = files.reduce((s, f) => s + f.count, 0)
  console.log(`${files.length} files, ${cases} tests, from ${paths.length} run(s), median per file. Summed file time ${total.toFixed(0)} s: time inside test files added across parallel workers, not the wall time of the run.\n`)
  table(['#', 'File', 'Seconds', 'Tests'], files.slice(0, top).map((f, i) => [i + 1, f.name, f.seconds.toFixed(1), f.count]))
  const slowTests = files.flatMap(f => f.tests.filter(t => t.worst > slow).map(t => [f.name, t.title, t.seconds.toFixed(1), t.worst.toFixed(1)]))
  slowTests.sort((a, b) => b[3] - a[3])
  console.log(`Tests over ${slow} seconds in any run: ${slowTests.length}.\n`)
  table(['File', 'Test', 'Median s', 'Worst s'], slowTests)
  const byDir = new Map()
  for (const f of files) {
    const d = byDir.get(bucket(f.name)) ?? { seconds: 0, files: 0, tests: 0 }
    d.seconds += f.seconds; d.files++; d.tests += f.count
    byDir.set(bucket(f.name), d)
  }
  table(['Directory', 'Seconds', 'Share', 'Files', 'Tests', 'Seconds per file'], [...byDir].sort((a, b) => b[1].seconds - a[1].seconds).map(([d, v]) => [d, v.seconds.toFixed(0), `${Math.round(100 * v.seconds / total)}%`, v.files, v.tests, (v.seconds / v.files).toFixed(1)]))
}
function longestCommonDir(names) {
  let prefix = names[0] ?? ''
  for (const n of names) while (!n.startsWith(prefix)) prefix = prefix.slice(0, -1)
  return prefix.slice(0, prefix.lastIndexOf('/') + 1)
}

// --- The weekly report and the change check (issue 1103, docs/TEST-STANDARD.md) ----------------

/** A test file's subject as its name gives it: the issue number and a trailing kind word removed. */
const subjectKey = file => path.posix.basename(file).replace(TEST_FILE, '')
  .replace(/-\d{3,4}(?=-|$)/g, '').replace(/-(audit|wave\d*|regression|invariants?|contract|guard)$/, '')
const issueNamed = file => /-\d{3,4}(?=[-.])/.test(path.posix.basename(file))
/** True when the file's opening lines say which fault it would catch (a reading aid, not a proof). */
const namesBug = text => /\b(bugs?|catch(es)?|caught|regress\w*|a player|the owner|would hit)\b/i.test(text.split('\n').slice(0, 15).join('\n'))

/**
 * Lines where a test asserts inside a function it hands to the product (`vi.fn(...)`,
 * `mockImplementation(...)`). If the product catches what that function throws, the assertion can
 * fail while the test passes (tests/net/remote-arrival.test.ts did, found 24 December 2026).
 */
function assertsInsideMocks(text) {
  const lines = []
  for (const m of text.matchAll(/(vi\.fn|\.mockImplementation(?:Once)?)\(/g)) {
    let depth = 1, i = m.index + m[0].length
    for (; i < text.length && depth; i++) { if (text[i] === '(') depth++; else if (text[i] === ')') depth-- }
    const body = text.slice(m.index + m[0].length, i)
    if (body.length > 4000) continue
    for (const e of body.matchAll(/\bexpect\(/g)) lines.push(text.slice(0, m.index + m[0].length + e.index).split('\n').length)
  }
  return [...new Set(lines)]
}

/** Tests in a set of commits that were edited in more than half of the commits to what they import. */
function churned(tests, tracked, commits, min) {
  const rows = []
  for (const test of tests) {
    const subjects = subjectsOf(test, tracked)
    if (!subjects.size) continue
    let subject = 0, both = 0
    for (const files of commits) {
      let s = false
      for (const f of subjects) if (files.has(f)) { s = true; break }
      if (s) { subject++; if (files.has(test)) both++ }
    }
    if (subject >= min && both / subject > 0.5) rows.push([test, both, subject])
  }
  return rows.sort((a, b) => b[1] - a[1])
}
const commitsSince = days => git('log', `--since=${days}.days`, '--no-merges', '--name-only', '--format=%x00%H').split('\0').slice(1)
  .map(block => new Set(block.trim().split('\n').slice(1).filter(Boolean)))

/**
 * One week of the suite against the week before, with the flags that ask for a reader.
 * Reads git, the test files and any saved suite logs given. Runs no test.
 */
function weekly() {
  const days = flag('days', 7)
  const logs = process.argv.slice(3).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'))
  const head = git('rev-parse', 'HEAD').trim()
  const at = ago => git('rev-list', '-1', '--first-parent', `--before=${ago}.days.ago`, 'HEAD').trim()
  const start = at(days), before = at(2 * days)
  const testsAt = hash => git('ls-tree', '-r', '--name-only', hash).split('\n').filter(f => TEST_FILE.test(f))
  const now = testsAt(head), then = new Set(testsAt(start)), earlier = testsAt(before)
  const added = now.filter(f => !then.has(f)), removed = [...then].filter(f => !now.includes(f))
  const lastWeekNet = then.size - earlier.length
  const flags = []

  console.log(`Test suite, ${days} days to ${head.slice(0, 9)} (from ${start.slice(0, 9)}).\n`)
  table(['', 'Now', 'Change', 'Week before'], [
    ['Test files', now.length, signed(now.length - then.size), signed(lastWeekNet)],
    ['Added', added.length, '', ''], ['Removed', removed.length, '', ''],
  ])
  if (now.length - then.size > Math.max(0, lastWeekNet)) flags.push(`The suite grew by ${now.length - then.size} files, more than the week before (${signed(lastWeekNet)}).`)

  // New files: is there already a test of the same subject, and does the file say what it catches?
  const bySubject = new Map()
  for (const f of now) bySubject.set(`${path.posix.dirname(f)}/${subjectKey(f)}`, [...(bySubject.get(`${path.posix.dirname(f)}/${subjectKey(f)}`) ?? []), f])
  const beside = [], unnamed = []
  for (const f of added) {
    const others = bySubject.get(`${path.posix.dirname(f)}/${subjectKey(f)}`).filter(o => o !== f)
    if (others.length) beside.push([f, others.join(', ')])
    if (!namesBug(readFileSync(f, 'utf8'))) unnamed.push([f])
  }
  console.log(`New test files beside an existing test of the same subject: ${beside.length} of ${added.length}. Named for an issue: ${added.filter(issueNamed).length}.\n`)
  if (beside.length) { table(['New file', 'Already there'], beside); flags.push(`${beside.length} new test file(s) sit beside a test of the same subject.`) }
  console.log(`New test files whose opening lines do not say what fault they catch: ${unnamed.length} of ${added.length}.\n`)
  if (unnamed.length) { table(['New file'], unnamed); flags.push(`${unnamed.length} new test file(s) do not name the fault they catch.`) }

  // Churn: which tests meet the rule now and did not a week ago is the flag; the table is all of them.
  const tracked = new Set(git('ls-files').split('\n'))
  const rows = churned(now, tracked, commitsSince(21), 4)
  console.log(`Tests edited in more than half of the commits to what they import, last 21 days: ${rows.length}.\n`)
  if (rows.length) { table(['Test', 'Edited with subject', 'Commits to subject'], rows.slice(0, 25)); flags.push(`${rows.length} test(s) are edited with most changes to their subject.`) }

  // Assertions the product may swallow.
  const inside = now.filter(f => f.startsWith('tests/')).map(f => [f, assertsInsideMocks(readFileSync(f, 'utf8'))]).filter(([, lines]) => lines.length)
  const newInside = inside.filter(([f]) => added.includes(f))
  console.log(`Test files that assert inside a function handed to the product: ${inside.length} (${newInside.length} new this week).\n`)
  if (newInside.length) { table(['New file', 'Lines'], newInside.map(([f, lines]) => [f, lines.join(', ')])); flags.push(`${newInside.length} new test file(s) assert inside a function handed to the product.`) }

  // Saved suite logs: slow files, failures caught and logged in a passing run, red runs that are on the trunk.
  for (const log of logs) {
    const text = readFileSync(log, 'utf8').replace(/\x1b\[[0-9;]*m/g, '')
    const files = readLog(text), slow = files.filter(f => f.seconds > 10).sort((a, b) => b.seconds - a.seconds)
    const total = files.reduce((s, f) => s + f.seconds, 0)
    const failed = Number(/^\s*Tests\s+.*?(\d+) failed/m.exec(text)?.[1] ?? 0)
    const caught = text.split('\n').filter(line => /AssertionError/.test(line) && !/^\s*(FAIL|×|AssertionError)/.test(line))
    console.log(`${path.basename(log)}: ${files.length} files, summed file time ${total.toFixed(0)} s, ${slow.length} file(s) over 10 s (${slow.reduce((s, f) => s + f.seconds, 0).toFixed(0)} s), ${failed} failed.\n`)
    if (slow.length) table(['File over 10 s', 'Seconds', 'New this week'], slow.map(f => [f.name, f.seconds.toFixed(1), added.includes(f.name) ? 'yes' : '']))
    const newSlow = slow.filter(f => added.includes(f.name))
    if (newSlow.length) flags.push(`${newSlow.length} new test file(s) take over 10 s: ${newSlow.map(f => f.name).join(', ')}.`)
    if (!failed && caught.length) { flags.push(`${path.basename(log)} passed while logging ${caught.length} failed assertion(s) the game caught.`); for (const line of caught) console.log(`  caught: ${line.trim().slice(0, 200)}`) }
    const commit = /-([0-9a-f]{9})-/.exec(path.basename(log))?.[1]
    if (failed && commit) {
      let onTrunk = false
      try { git('merge-base', '--is-ancestor', commit, 'HEAD'); onTrunk = true } catch { /* not an ancestor, or unknown here */ }
      if (onTrunk) flags.push(`${path.basename(log)}: ${failed} test(s) failed on ${commit}, which is now on this branch's history.`)
    }
  }
  if (!logs.length) console.log('No suite log was given: slow files, caught assertions and carried failures were not checked.\n')

  console.log(flags.length ? `FLAGS (${flags.length}), each one asks for a reader:` : 'No flag this week.')
  for (const line of flags) console.log(`- ${line}`)
}

/**
 * What a change does to the tests, for the builder who made it and the reviewer who reads it:
 * new test files beside an existing test of the subject or silent about what they catch, and tests
 * edited together with the code they import, with how often that happened in 30 days.
 * Advice only: it always exits 0.
 */
function change() {
  const base = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'origin/main'
  const diff = git('diff', '--name-status', `${base}...HEAD`).trim().split('\n').filter(Boolean).map(line => line.split('\t'))
  const changed = new Set(diff.map(parts => parts.at(-1)))
  const tracked = new Set(git('ls-files').split('\n'))
  const tests = [...tracked].filter(f => TEST_FILE.test(f))
  const notes = []
  let history, edited = 0
  for (const [status, file] of diff) {
    if (!TEST_FILE.test(file) || !tracked.has(file)) continue
    if (status === 'A') {
      const others = tests.filter(o => o !== file && path.posix.dirname(o) === path.posix.dirname(file) && subjectKey(o) === subjectKey(file))
      if (others.length) notes.push(`NEW  ${file}: ${others.join(', ')} already tests this subject. Add the case there, or say why it needs its own file.`)
      if (!namesBug(readFileSync(file, 'utf8'))) notes.push(`NEW  ${file}: its opening lines do not say what fault a player would hit.`)
    } else if (status === 'M') {
      const subjects = [...subjectsOf(file, tracked)].filter(f => changed.has(f))
      if (!subjects.length) continue
      // How often it has been edited with the code it imports, over 30 days of this branch's history.
      history ??= commitsSince(30)
      const all = subjectsOf(file, tracked)
      let subject = 0, both = 0
      for (const files of history) {
        let s = false
        for (const f of all) if (files.has(f)) { s = true; break }
        if (s) { subject++; if (files.has(file)) both++ }
      }
      edited++
      notes.push(`EDIT ${file}: changed with ${subjects.join(', ')}; edited in ${both} of ${subject} commits to its subject in 30 days.`)
    }
  }
  if (edited) notes.push('For each EDIT: if the test had to change because the code was rebuilt, and not because the game behaves differently, rewrite it to assert the behaviour, or remove it.')
  console.log(notes.length ? notes.join('\n') : 'No test in this change needs a second look.')
}

const mode = process.argv[2]
if (mode === 'growth') growth()
else if (mode === 'churn') churn()
else if (mode === 'timings') timings()
else if (mode === 'weekly') weekly()
else if (mode === 'change') change()
else { console.error('usage: test-audit-report.mjs growth | churn | timings <run>... | weekly [<suite log>...] | change [<base>]'); process.exit(2) }
