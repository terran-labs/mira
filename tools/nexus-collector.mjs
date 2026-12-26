#!/usr/bin/env node
// Brings the results of our Nexus jobs home, so a finished job cannot sit unread because the thread
// that queued it went idle or has no access to Nexus (#1063). It only reads there.
//
//   node tools/nexus-collector.mjs              read what is new, update the record, print what ended
//   node tools/nexus-collector.mjs --full       read the whole 48 hours again
//   node tools/nexus-collector.mjs --job <id>   one job from the record, with who queued it and its last lines
//   node tools/nexus-collector.mjs --out <file> another record than .runtime/ledger/nexus-collector.json
//   node tools/nexus-collector.mjs --wait <s>   give up when Nexus takes no connection for this long (10 s)
//
// The record is private and belongs to the lost work ledger. It ends 0 only when it has read everything
// up to now. Otherwise `ok` is false, the old rows stay and `goodAt` says how old they are. No timer:
// whoever installs it decides how often it runs.
//
// A job can end 0 although something in it failed. Its row is then `failed`, and says what a later job
// has to prove: `failedTests` holds every failed test file, and 'typecheck' when that failed. It is empty
// unless the log names as many files as it counted (`failedFiles`), so [] means that nobody knows which.
// `failedChecks` quotes failures that are not tests, which no test run can prove fixed. `passedTests` is
// what a job proves on its own commit.
//
// A run that MUST fail, a test without its fix, says so with its own exit code, and prints into the log:
//     npx vitest run tests/x.test.ts; echo WANT_FAIL=$?
// A job aimed at 127.0.0.1:9, where nothing ever listens, rehearses a capture script. That it could not
// load a page from there is no failure, and no pass either (the coordinator, 24 December 2026).
// Nothing else excuses a failure. `mayBeMeant` quotes words that sound like it, for whoever settles the row.
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ledgerFolder, mainCheckout, option, readRecord, run, SSH, writeWhole } from './lib/lost-work.mjs'

const HOURS = 48
const FIELDS = 4 // raise it when a row gains a field or a rule changes, and the next run reads all 48 hours again
const PARTS = 12 // of about 20 seconds each
const OVERLAP_S = 120 // read this much again each time, so a job that ended during the last read is not missed
const READER = fileURLToPath(new URL('./lib/nexus-read-queue.py', import.meta.url))

const iso = (seconds) => (seconds ? new Date(seconds * 1000).toISOString() : null)
const plain = (line) => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd()
// What the runner prints after a job's own words: `ls` of the output folder and its closing lines.
const RUNNER = /^(total \d+$|[-dl][rwxsStT-]{9}[@+]?\s|strays from this |rc=|NEXUS |\[nexus )/
const COUNT = /^\s*(?:Tests|Test Files)\s+(?:.*\d+ (?:passed|failed|skipped)|no tests)/
const COUNT_FAILED = /^\s*(?:Tests|Test Files)\s.*\b[1-9]\d* failed\b|^\s*Errors\s+[1-9]\d* errors?\b|^[#ℹ] fail [1-9]/
const FAILED_FILE = /\bFAIL\s+(\S+?\.test\.[mc]?[jt]sx?)\b/
const TYPE_ERROR = /\berror TS\d+:/
const TYPECHECK = /\b(?:tsc|typecheck)(?:(?:[ _]?(?:exit|rc|code|status))+\s*[=:]?|\s*=)\s*(\d+)\b/i // "tsc exit code 2", "TYPECHECK_RC=0"
// A line that starts with FAIL, or with a word in capitals and says FAIL: how our browser checks and Python's tests report.
// REQUEST FAILED is a request the page gave up, which the smoke test prints in a run that passes.
const CHECK_FAILED = /^\s*(?!REQUEST FAILED )(?:[A-Z]{2,}\b.*)?(?<!\b0 )\bFAIL(?:ED)?\b|^=+ .*\b[1-9]\d* failed\b/
const typecheckFailed = (l) => TYPE_ERROR.test(l) || Number(TYPECHECK.exec(l)?.[1] ?? 0) > 0
const checkFailed = (l) => CHECK_FAILED.test(l) && !FAILED_FILE.test(l) && !TYPE_ERROR.test(l)

/**
 * What a finished job amounts to. The exit code alone is not enough: `vitest ... | tail` ends 0
 * with failed tests, and a frame cost that ends 0 may be UNMEASURED.
 */
export function stateOf(job, lines) {
  if (job.folder !== 'done') return job.folder
  // Nobody has to look at these: a newer job took its place, its branch has moved on, or somebody withdrew it.
  if (['replaced', 'stale', 'dropped'].includes(job.rc)) return 'replaced'
  if (job.unmeasured || (typeof job.rc === 'string' && job.rc !== 'time limit')) return 'lost' // interrupted, unmeasured, or a word the queue learnt later
  if (job.rc !== 0) return 'failed'
  if (!lines.length) return 'lost' // it ended 0 and nobody can say what it found
  return [...lines, ...(job.evidence ?? []).flat()].some((l) => COUNT_FAILED.test(l) || FAILED_FILE.test(l) || typecheckFailed(l) || checkFailed(l)) ? 'failed' : 'passed'
}

/** One line for a person: the tests' own count when there is one, then the runner's verdict. */
export function resultLine(job, lines) {
  if (job.folder !== 'done') return ''
  if (!lines.length) return `rc=${job.rc}, and the result file is missing`
  const all = [...lines, ...(job.evidence ?? []).flat()], counts = all.filter((l) => /^\s*Tests\s/.test(l) && COUNT.test(l))
  // A job may run the tests several times, and what failed may not be a test.
  const [what, line] = [['tests', counts.filter((l) => / failed\b/.test(l)).at(-1)], ['the typecheck', all.find(typecheckFailed)], ['a check', all.find(checkFailed)], ['tests', counts.at(-1)]].find(([, l]) => l) ?? ['tests']
  const verdict = lines.filter((l) => /^NEXUS (?!SUITE RESULT)/.test(l)).at(-1)
  const masked = job.rc === 0 && stateOf(job, lines) === 'failed' ? `rc=0, but ${what} failed` : null
  const text = [masked, line?.replace(/ @ .*/, '').slice(0, 160), verdict, verdict?.includes('rc=') || !job.rc ? null : `rc=${job.rc}`].filter(Boolean).join('; ') || `rc=${job.rc}`
  return text.replace(/ (?:out|logs)=\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300)
}

/** The words of a shell command, with its quotes read and its separators kept as words of their own. */
const tokens = (command) => command.match(/"(?:\\.|[^"\\])*"|'[^']*'|[^\s;|&()<>"']+|[;|&()<>\n]/g) ?? []
const words = (command) => tokens(command).map((w) => w.replace(/^(["'])([\s\S]*)\1$/, '$2'))
const commandOf = (args) => String(args?.at(-1) ?? '').replace(/2>&1/g, ' ')
const TAKES_VALUE = /^(-t|--testNamePattern|--exclude|--maxWorkers|--minWorkers|--config|-c|--reporter|--root|--dir|--project|--shard|--test-name-pattern|--testTimeout|--retry)$/
const NARROWS = /(^|\s)(-t|--testNamePattern|--exclude|--shard|--project|--changed|--test-name-pattern|--test-only)(=|\s)/
/** Puts other source in place before or between its tests, or runs a script that may, so a pass says nothing about the commit. */
const EDITS = /\bsed -i|\bgit (?:-C \S+ )?(?:checkout|restore|apply|stash|cherry-pick|revert|reset|merge)\b|\bpatch -|\bgit show [^;&|]*>|\b(?:cp|mv|rm|tee)\b[^;&|]*\b(?:src|shared|server|tests|tools)\/|>\s*(?:src|shared|server|tests|tools)\/|(?:^|[;&|(\n])\s*(?:bash|sh|zsh|source|\.)\s+[^-\s]/

/**
 * What a command tests, as written: files or filters, and 'typecheck'. ['*'] is a whole run, null a
 * command that cannot be read, because it starts a script or no test at all.
 */
export function testsNamed(type, args) {
  if (type === 'suite') return ['*']
  const all = words(commandOf(args)), found = []
  let runs = 0
  for (let i = 0; i < all.length; i++) {
    if ((/(^|\/)tsc$/.test(all[i]) && (i === 0 || /^(npx|[;|&(\n])$/.test(all[i - 1]) || all[i].includes('/'))) || (all[i] === 'typecheck' && all[i - 1] === 'run')) { runs++; found.push('typecheck') }
    const vitest = /(^|\/)vitest$/.test(all[i]) && all[i + 1] === 'run', node = /(^|\/)node$/.test(all[i]) && all[i + 1] === '--test'
    if (!vitest && !node) continue
    const named = []
    for (i += 2; i < all.length && !/^[;|&()<>\n]$/.test(all[i]); i++) {
      if (all[i].startsWith('-')) { if (TAKES_VALUE.test(all[i])) i++ } else if (!/^\d$/.test(all[i])) named.push(all[i])
    }
    i--
    runs++
    found.push(...(named.length ? named : ['*']))
  }
  return runs ? [...new Set(found)] : null
}

/**
 * The test runs one log tells of, in order: did it fail, how many files did it count as failed, which did
 * it name, and did the job say on the next line that it wanted that. A count without the time of its run
 * has no `id`. It may be a copy of another line or a run of its own, so nothing is concluded from it.
 */
function runsIn(lines) {
  const runs = [], add = (line, more) => { runs.push({ id: line.includes(' @ ') ? line.trim() : null, files: null, passed: null, named: new Set(), more: false, wanted: null, ...more }) }
  let named = new Set(), counted = null
  const vitest = (line) => {
    const failed = Number(/\b(\d+) failed/.exec(counted ?? '')?.[1] ?? 0)
    add(line, { failed: failed > 0 || COUNT_FAILED.test(line), files: counted ? failed : null, passed: Number(/^\s*Test Files\s+(\d+) passed \(\1\)/.exec(counted ?? '')?.[1] ?? 0), named })
    named = new Set(); counted = null
  }
  for (const l of lines) {
    const last = runs.at(-1), file = FAILED_FILE.exec(l)?.[1], at = /^test at (\S+?\.test\.[mc]?[jt]s)\b/.exec(l)?.[1]
    if (/^[#ℹ] fail \d/.test(l)) add(l, { failed: COUNT_FAILED.test(l), node: Number(/\d+/.exec(l)[0]), seen: 0 })
    else if (COUNT.test(l) && /^\s*Test Files/.test(l)) { if (counted) vitest(counted); counted = l } else if (COUNT.test(l)) vitest(l)
    else if (/^\s*Errors\s/.test(l)) { if (last) Object.assign(last, { failed: true, more: true }) } // an error outside any test
    else if (at) { if (last?.node) { last.named.add(at); last.seen++ } } else if (file) named.add(file)
    else if (/^[\w .-]*WANT_FAIL=[1-9]\d*\s*$/.test(l) && last?.failed && !last.more) last.wanted = l.trim()
  }
  if (counted) vitest(counted)
  if (named.size) add('', { failed: true }) // failures that no count followed: how many more there were, nobody knows
  return runs
}

/** Did this failed run name every file it counted? */
const isWhole = (r) => !r.more && (r.node ? r.seen === r.node : r.files > 0 && r.named.size === r.files)

const NOBODY = /(?<![\d.])127\.0\.0\.1:9(?!\d)/ // the discard port, and no other

/**
 * Everything a job's logs say. A run that stands in several of them is one run. `rehearsed` when a check
 * failed only because the job itself was aimed at the discard port; those lines are not among `checks`.
 */
function readJob(job) {
  const lines = (job.evidence ?? []).flat(), runs = [], byId = new Map(), checks = [...new Set(lines.filter(checkFailed))]
  const aimed = NOBODY.test((job.args ?? []).join(' ')), expected = (l) => aimed && NOBODY.test(l)
  for (const r of (job.evidence ?? []).flatMap(runsIn)) {
    const known = r.id && byId.get(r.id)
    if (!known) { runs.push(r); if (r.id) byId.set(r.id, r); continue }
    const better = isWhole(r) && !isWhole(known) ? r : known
    Object.assign(known, { ...better, failed: known.failed || r.failed, more: known.more || r.more, passed: known.passed || r.passed, wanted: known.wanted ?? r.wanted })
  }
  return { lines, runs, failing: runs.filter((r) => r.failed), typecheck: lines.some(typecheckFailed), checks: checks.filter((l) => !expected(l)), rehearsed: checks.some(expected) }
}

/** The failures that are not tests, quoted: no run of the tests can prove them fixed. */
export const failedChecks = (job, state) => (state === 'failed' ? readJob(job).checks.slice(0, 5).map((l) => l.trim().slice(0, 200)) : [])

/** How many test files failed by the log's own count, or null when it does not say. */
export function failedFiles(job, state) {
  const runs = state === 'failed' ? readJob(job).failing.filter((r) => !r.node) : []
  return runs.length && runs.every((r) => r.id && r.files) ? runs.reduce((n, r) => n + r.files, 0) : null
}

/** Everything that failed, test files and 'typecheck', or [] when the log does not name all of it. */
export function failedTests(job, state) {
  if (state !== 'failed') return []
  const { failing, typecheck, checks } = readJob(job)
  if (checks.length || !failing.every(isWhole)) return []
  return [...new Set([...failing.flatMap((r) => [...r.named]), ...(typecheck ? ['typecheck'] : [])])].sort()
}

/**
 * What this job proves on its own commit: ['*'] for a passed suite, [] when nothing is certain. A file
 * counts when the log ticks it with no test skipped, or when the command names only whole files and the
 * log counts as many files passed. 'typecheck' counts when its own exit code is in the log, or when the
 * job could not have ended 0 without it. A job that failed, that edits the source first, or that runs a
 * script, which may do either, proves nothing.
 */
export function passedTests(job, state) {
  if (state !== 'passed') return []
  if (job.type === 'suite') return ['*']
  const command = commandOf(job.args), named = testsNamed(job.type, job.args), { lines, runs } = readJob(job)
  if (!named || EDITS.test(command)) return []
  const ticked = lines.flatMap((l) => (/skipped/.test(l) ? [] : /\u2713\s+(tests\/\S+?\.test\.[jt]sx?)\s+\(/.exec(l)?.[1] ?? []))
  const files = named.filter((n) => n !== 'typecheck')
  const exact = !NARROWS.test(command) && files.every((n) => /^tests\/[\w./-]+\.test\.[jt]sx?$/.test(n)) && runs.length === 1 && runs[0].passed === files.length ? files : []
  const alone = !/\b(?:tsc|typecheck)\b[^;&|\n]*\|(?!\|)/.test(command) // through a pipe the exit code is another program's
  const types = named.includes('typecheck') && alone && (lines.some((l) => TYPECHECK.exec(l)?.[1] === '0') || !/[;|\n]|(?<!&)&(?!&)/.test(command)) ? ['typecheck'] : []
  return [...new Set([...ticked, ...exact, ...types])].sort()
}

// What a marked job may do besides running tests. None of these can start a test run that is not counted.
const PLAIN = /^(?:echo|printf|sed|cp|mv|rm|mkdir|diff|grep|cat|head|tail|wc|cd|test|\[|true|exit|set|git (?:checkout|restore|show|diff|apply|revert|cherry-pick|log|status|rev-parse)|npx tsc|npx vitest run|node --test)$/

/** How many test runs a command starts, or null when it does anything else that might start one: npm, a loop, a script. */
function testsStarted(command) {
  const all = tokens(command)
  if (all.some((t) => /`|^".*\$\(/s.test(t))) return null
  let runs = 0
  for (let i = 0; i < all.length; i++) {
    if (i && !/^[;|&(\n]$/.test(all[i - 1])) continue
    let at = i
    while (/^(?:[A-Za-z_]\w*=.*|!)$/.test(all[at] ?? '')) at++
    if (at >= all.length || /^[;|&()\n]$/.test(all[at])) continue // only a variable, or nothing between two separators
    const first = [1, 2, 3].map((n) => all.slice(at, at + n).join(' ')).find((t) => PLAIN.test(t))
    if (!first) return null
    if (/run$|--test$/.test(first)) runs++
  }
  return runs
}

const MARKED = /(?:\bvitest run|\bnode --test)\b[^;&|<>()\n]*[;\n]\s*echo\s+["']?[\w .-]*WANT_FAIL=\$\?/g

/**
 * The job's own mark that its failure was wanted, or null. Every run that failed must carry one, so a
 * real failure beside a proof is never excused, and nothing else may have failed. Each mark must stand
 * right behind a run that prints into the log: behind a pipe or a redirect it would speak for another run.
 */
export function meantToFail(job, state) {
  if (state !== 'failed' || job.rc !== 0) return null
  const command = commandOf(job.args), { runs, failing, typecheck, checks, rehearsed } = readJob(job)
  if (rehearsed && !checks.length && !typecheck && !failing.length) return 'rehearsal, aimed at 127.0.0.1:9'
  const marks = command.split('WANT_FAIL').length - 1
  if (!marks || marks !== command.match(MARKED)?.length || runs.length !== testsStarted(command)) return null // fewer: one ended before it could report
  if (typecheck || checks.length || !failing.length || !failing.every((r) => r.id && r.wanted)) return null
  return failing[0].wanted
}

const SAYS_SO = [/should fail|must not be 0|failure is what|\bunfixed\b|\bred ?-?proof|\bold[_ ](?:game[_ ])?code|\bwithout the\b/i, /! ?(?:npx |\S*\/)?vitest run/,
  /\bgit show [\w~^.-]+:(?:src|shared|server)\/\S+ > \S/, /\bgit checkout (?:-q )?(?!HEAD -)[\w~^.-]+ -- (?:src|shared|server)/]

/**
 * Words that sound as if a failure was wanted, for the person who settles it. They excuse nothing. A mark
 * comes before any other phrase: when it did not excuse the job, something else failed beside the proof.
 */
export function mayBeMeant(job, state) {
  if (state !== 'failed') return null
  const said = [...String(job.args?.at(-1) ?? '').split(/;|&&|\|\||\n|["']/), ...(job.evidence ?? []).flat().filter((l) => /^=+ |WANT_FAIL/.test(l)), job.name ?? ''].map((t) => t.trim())
  const mark = said.find((t) => t.includes('WANT_FAIL'))
  return (mark ? mark.slice(Math.max(0, mark.indexOf('WANT_FAIL') - 100)) : said.find((t) => SAYS_SO.some((p) => p.test(t))))?.slice(0, 200) ?? null
}

/** One job in the ledger's row format, with a few fields more. */
export function rowOf(job) {
  const lines = (job.lines ?? []).map(plain)
  const issues = (job.issues ?? []).map(Number), state = stateOf(job, lines), done = job.folder === 'done'
  return {
    job: job.id, issue: issues[0] ?? null, issues, branch: job.branch ?? null, tip: job.commit ?? null,
    thread: job.by ?? null, state,
    queuedAt: iso(job.added), startedAt: iso(job.started), endedAt: iso(job.finished), toldAt: null,
    text: resultLine(job, lines), type: job.type ?? job.kind ?? null, name: job.name ?? '', rc: job.rc ?? null,
    tail: lines.filter((l) => l && !RUNNER.test(l)).slice(-10).map((l) => l.slice(0, 240)),
    resultFile: job.resultFile ?? null,
    tests: done ? testsNamed(job.type, job.args) : null, failedTests: failedTests(job, state), failedFiles: failedFiles(job, state), failedChecks: failedChecks(job, state),
    passedTests: passedTests(job, state), meantToFail: meantToFail(job, state), mayBeMeant: mayBeMeant(job, state),
  }
}

/**
 * The new record: waiting and running as they are now, finished jobs added to the ones already known.
 * A long read comes in parts. Until the last one the record is not good, `fields` stays what every row
 * is known to have, and `reading` with `readTo` is where a run that was cut off goes on.
 */
export function merge(previous, read, at) {
  const fresh = read.jobs.map(rowOf)
  const seen = new Set(fresh.map((r) => r.job))
  const oldest = new Date(Date.parse(at) - HOURS * 3600_000).toISOString()
  const kept = (previous?.rows ?? []).filter((r) => r.endedAt && !seen.has(r.job))
  const rows = [...kept, ...fresh].filter((r) => !r.endedAt || r.endedAt >= oldest)
  rows.sort((a, b) => (a.queuedAt < b.queuedAt ? -1 : 1))
  return { version: 1, source: 'nexus-collector', at, goodAt: read.more ? previous?.goodAt ?? null : at, ok: !read.more, problem: read.more ? 'still reading' : null, readTo: read.now, fields: read.more ? previous?.fields ?? null : FIELDS, reading: FIELDS, rows }
}

/** Nexus did not answer: say so and keep what is known, never an empty list. */
export function unreachable(previous, problem, at) {
  return { version: 1, source: 'nexus-collector', goodAt: null, readTo: null, rows: [], ...previous, at, ok: false, problem }
}

export function whoQueued(row) {
  return row.thread ? `thread ${row.thread}` : 'not recorded: the queue was not told which thread queued this job'
}

async function main() {
  const file = option('--out') ?? join(ledgerFolder(await mainCheckout()), 'nexus-collector.json')
  const previous = readRecord(file)
  const wanted = option('--job')
  if (wanted) {
    const row = previous?.rows.find((r) => r.job === wanted)
    if (!row) { console.error(`${wanted} is not in the record of the last ${HOURS} hours (${file})`); process.exit(1) }
    console.log([`${row.job}  ${row.state}  ${row.name}`, `commit     ${row.tip}  ${row.branch ?? ''}`, `queued by  ${whoQueued(row)}`,
      `result     ${row.text}`, `on Nexus   ${row.resultFile ?? 'no result yet'}`, ...row.tail.map((l) => `  | ${l}`)].join('\n'))
    return
  }
  const at = new Date().toISOString()
  // Since the last good read by the clock on Nexus, which may differ from this one.
  let since = previous?.readTo && previous.reading === FIELDS && !process.argv.includes('--full') ? previous.readTo - OVERLAP_S : Date.now() / 1000 - HOURS * 3600
  let record = previous
  const wait = Number(option('--wait')), reach = wait > 0 ? ['-o', `ConnectTimeout=${wait}`, ...SSH] : SSH // ssh takes the first value it is given
  for (let part = 1; part === 1 || !record.ok; part++) {
    const r = await run('ssh', [...reach, 'python3', '-I', '-', String(since)], { input: readFileSync(READER), limitMs: 60_000 })
    let read = null
    try { read = r.code === 0 ? JSON.parse(r.out) : null } catch { /* half an answer counts as none */ }
    if (!read || part > PARTS) {
      const problem = read ? `there was more to read after ${PARTS} parts: run it again` : `${r.code === 255 ? 'Nexus unreachable' : 'Nexus could not be read'}: ${r.err.split('\n').at(-1) || `ssh ended with ${r.code}`}`
      writeWhole(file, unreachable(record, problem, at))
      console.error(problem)
      process.exit(1)
    }
    record = merge(record, read, at)
    writeWhole(file, record)
    since = read.now
  }
  const known = new Set((previous?.rows ?? []).filter((x) => x.endedAt).map((x) => x.job))
  const news = record.rows.filter((x) => x.endedAt && !known.has(x.job))
  const count = (list) => Object.entries(list.reduce((n, x) => ({ ...n, [x.state]: (n[x.state] ?? 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'
  if (previous) for (const x of news) if (x.state !== 'replaced') console.log(`${x.state.padEnd(7)} ${x.issue ? `#${x.issue}` : ''}  ${x.job}  ${x.name}  ${x.text}`)
  console.log(`last ${HOURS} hours: ${count(record.rows)}`)
  console.log(`new since the last read: ${count(news)}`)
  console.log(`queued by a known thread: ${record.rows.filter((x) => x.thread).length} of ${record.rows.length}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
