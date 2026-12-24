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

const mode = process.argv[2]
if (mode === 'growth') growth()
else if (mode === 'churn') churn()
else if (mode === 'timings') timings()
else { console.error('usage: test-audit-report.mjs growth | churn | timings <run>...'); process.exit(2) }
