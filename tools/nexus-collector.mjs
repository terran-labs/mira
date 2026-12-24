#!/usr/bin/env node
// Brings the results of our Nexus jobs home, so a finished job cannot sit unread because the thread
// that queued it went idle or has no access to Nexus (#1063). It only reads there.
//
//   node tools/nexus-collector.mjs              read what is new, update the record, print what ended
//   node tools/nexus-collector.mjs --full       read the whole 48 hours again
//   node tools/nexus-collector.mjs --job <id>   one job from the record, with who queued it and its last lines
//   node tools/nexus-collector.mjs --out <file> another record than .runtime/ledger/nexus-collector.json
//
// The record is private and belongs to the lost work ledger. When Nexus cannot be reached, `ok` is
// false, the old rows stay and `goodAt` says how old they are. One call, a few seconds, no timer:
// whoever installs it decides how often it runs.
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ledgerFolder, mainCheckout, option, readRecord, run, SSH, writeWhole } from './lib/lost-work.mjs'

const HOURS = 48
const OVERLAP_S = 120 // read this much again each time, so a job that ended during the last read is not missed
const READER = fileURLToPath(new URL('./lib/nexus-read-queue.py', import.meta.url))

const iso = (seconds) => (seconds ? new Date(seconds * 1000).toISOString() : null)
const plain = (line) => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd()
// What the runner prints after a job's own words: `ls` of the output folder and its closing lines.
const RUNNER = /^(total \d+$|[-dl][rwxsStT-]{9}[@+]?\s|strays from this |rc=|NEXUS |\[nexus )/
const TESTS = /^\s*(?:Tests|Test Files)\s+.*\d+ (?:passed|failed)/
const NODE_FAIL = /^[#ℹ] fail [1-9]/

/**
 * What a finished job amounts to. The exit code alone is not enough: `vitest ... | tail` ends 0
 * with failed tests, and a frame cost that ends 0 may be UNMEASURED.
 */
export function stateOf(job, lines) {
  if (job.folder !== 'done') return job.folder
  if (job.rc === 'replaced') return 'replaced'
  if (job.rc === 'interrupted' || job.rc === 'unmeasured' || job.unmeasured) return 'lost'
  if (job.rc !== 0) return 'failed'
  return lines.some((l) => (TESTS.test(l) && /\b[1-9]\d* failed\b/.test(l)) || NODE_FAIL.test(l)) ? 'failed' : 'passed'
}

/** One line for a person: the tests' own count when there is one, then the runner's verdict. */
export function resultLine(job, lines) {
  if (job.folder !== 'done') return ''
  if (!lines.length) return `rc=${job.rc}, and the result file is missing`
  const counts = lines.filter((l) => /^\s*Tests\s/.test(l) && TESTS.test(l))
  const tests = counts.filter((l) => / failed\b/.test(l)).at(-1) ?? counts.at(-1) // a job may run the tests several times
  const verdict = lines.filter((l) => /^NEXUS (?!SUITE RESULT)/.test(l)).at(-1)
  const masked = job.rc === 0 && stateOf(job, lines) === 'failed' ? 'rc=0, but tests failed' : null
  const text = [masked, tests, verdict, verdict?.includes('rc=') || !job.rc ? null : `rc=${job.rc}`].filter(Boolean).join('; ') || `rc=${job.rc}`
  return text.replace(/ (?:out|logs)=\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 300)
}

/** One job in the ledger's row format, with a few fields more. */
export function rowOf(job) {
  const lines = (job.lines ?? []).map(plain)
  const issues = (job.issues ?? []).map(Number)
  return {
    job: job.id, issue: issues[0] ?? null, issues, branch: job.branch ?? null, tip: job.commit ?? null,
    thread: job.by ?? null, state: stateOf(job, lines),
    queuedAt: iso(job.added), startedAt: iso(job.started), endedAt: iso(job.finished), toldAt: null,
    text: resultLine(job, lines), type: job.type ?? job.kind ?? null, name: job.name ?? '', rc: job.rc ?? null,
    tail: lines.filter((l) => l && !RUNNER.test(l)).slice(-10).map((l) => l.slice(0, 240)),
    resultFile: job.resultFile ?? null,
  }
}

/** The new record: waiting and running as they are now, finished jobs added to the ones already known. */
export function merge(previous, read, at) {
  const fresh = read.jobs.map(rowOf)
  const seen = new Set(fresh.map((r) => r.job))
  const oldest = new Date(Date.parse(at) - HOURS * 3600_000).toISOString()
  const kept = (previous?.rows ?? []).filter((r) => r.endedAt && !seen.has(r.job))
  const rows = [...kept, ...fresh].filter((r) => !r.endedAt || r.endedAt >= oldest)
  rows.sort((a, b) => (a.queuedAt < b.queuedAt ? -1 : 1))
  return { version: 1, source: 'nexus-collector', at, goodAt: at, ok: true, problem: null, readTo: read.now, rows }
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
  const since = previous?.readTo && !process.argv.includes('--full') ? previous.readTo - OVERLAP_S : Date.now() / 1000 - HOURS * 3600
  const r = await run('ssh', [...SSH, 'python3', '-I', '-', String(since)], { input: readFileSync(READER), limitMs: 45_000 })
  let read = null
  try { read = r.code === 0 ? JSON.parse(r.out) : null } catch { /* half an answer counts as none */ }
  if (!read) {
    const problem = `Nexus could not be read: ${r.err.split('\n').at(-1) || `ssh ended with ${r.code}`}`
    writeWhole(file, unreachable(previous, problem, at))
    console.error(problem)
    process.exit(1)
  }
  const record = merge(previous, read, at)
  writeWhole(file, record)
  const known = new Set((previous?.rows ?? []).filter((x) => x.endedAt).map((x) => x.job))
  const news = record.rows.filter((x) => x.endedAt && !known.has(x.job))
  const count = (list) => Object.entries(list.reduce((n, x) => ({ ...n, [x.state]: (n[x.state] ?? 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'
  if (previous) for (const x of news) if (x.state !== 'replaced') console.log(`${x.state.padEnd(7)} ${x.issue ? `#${x.issue}` : ''}  ${x.job}  ${x.name}  ${x.text}`)
  console.log(`last ${HOURS} hours: ${count(record.rows)}`)
  console.log(`new since the last read: ${count(news)}`)
  console.log(`queued by a known thread: ${record.rows.filter((x) => x.thread).length} of ${record.rows.length}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
