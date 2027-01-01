#!/usr/bin/env node
/**
 * Release test tiers (ops/RELEASE.md): run branch, beta and production checks,
 * set an explicit heavy time limit, parse actual result-line counts, and fail
 * loudly when any run stops short even with exit code 0.
 *
 *   node tools/release-tiers.mjs branch [--tests <path>...] [--tools]
 *   node tools/release-tiers.mjs beta [--extra <cmd>]...
 *   node tools/release-tiers.mjs production --frozen <dir> [--fingerprint <sha256>] [--receipt <file>] [--nexus-cave <file>]
 *   node tools/release-tiers.mjs browser-core --commit <sha> --result <file> [--force]
 *   node tools/release-tiers.mjs sweeps --commit <sha> --result <file> [--force]
 *   node tools/release-tiers.mjs summarize-beta-live <staging-smoke.log> <beta-domain.log>
 *
 * The production tier (#1103):
 *  - saves each check as it passes in <receipt>.progress, tied to the frozen id, the fingerprint,
 *    this checkout's commit and the browser builds, so a stopped run goes on where it stopped;
 *  - reads the ten core browser checks from the result saved when the beta was cut (the
 *    browser-core command) and refuses when that is missing, failed or for another commit;
 *  - writes a receipt that says what ran the checks, and only from an unmodified checkout;
 *  - keeps the frame cost tool's error verdict as a required check and reports its timings;
 *  - after the receipt, reports those timings, the long sweeps' saved result for the commit (the
 *    sweeps command) and the cave drive sweep. A report never decides the tier.
 */
import './lib/legacy-env.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism, hostname, loadavg, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStable } from './serve-stable.mjs'
import { substitutedBrowserNote } from './lib/browser-build.mjs'
import { coreBrowserName } from './lib/core-browser.mjs'

export const TIER_TIMEOUT_DEFAULTS = Object.freeze({
  branch: 1800,
  beta: 3600,
  production: 7200,
})
export const MIN_PRODUCTION_TIMEOUT_S = 5400
export const REQUIRED_BETA_CHECKS = Object.freeze(['typecheck', 'unit-suite', 'tool-tests'])
// quality-frame-cost is here for its error verdict only: the tool fails on an uncaught page error
// or a WebGL error at any of the six levels, and nothing else covers Low or Ultra. Its timings are
// a report (#1103, and AGENTS.md: frame cost is "reported, never a release gate").
export const REQUIRED_PRODUCTION_CHECKS = Object.freeze([
  'browser-core',
  'gl-error-probe',
  'quality-frame-cost',
  'vehicle-switch-cost',
  'latency-smoke',
  'runtime-assets',
  'reconnect-check',
])
/**
 * The receipt's format. 2 (24 December 2026, #1103) added what ran the checks. A receipt without
 * it is not reused: nothing in it says which browser or which checkout produced it.
 */
export const RECEIPT_FORMAT = 2
/** The browsers each check on the frozen copy starts. The core browser checks name theirs per script. */
const CHECK_BROWSERS = Object.freeze({
  'gl-error-probe': ['chrome'],
  'quality-frame-cost': ['chrome'],
  'vehicle-switch-cost': ['chrome'],
  'latency-smoke': ['chrome'],
  'runtime-assets': ['chrome'],
  'reconnect-check': ['chrome'],
})

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

/** Strip ANSI escape sequences and carriage returns so parsers inspect plain text lines. */
export function stripAnsi(text = '') {
  return String(text).replace(ANSI_RE, '').replace(/\r/g, '')
}

/**
 * The time a tier has: what it asks for (MIRA_HEAVY_TIMEOUT_S, or the tier's default), cut to what
 * is left before whatever runs this job stops it (MIRA_HEAVY_DEADLINE, an epoch second set by
 * heavy.py and the Nexus scripts). Production refuses under MIN_PRODUCTION_TIMEOUT_S unless
 * allowShortTimeout is true, because short limits silently truncate browser/frame batches.
 *
 * The deadline is why the guard is not blind (#1103): on 24 December 2026 the Nexus scripts
 * removed MIRA_HEAVY_TIMEOUT_S, so the tier reported its 7,200 s default while 2,700 s applied.
 */
export function resolveTierTimeout(tier, env = process.env, { allowShortTimeout = false, nowS = Date.now() / 1000 } = {}) {
  if (!(tier in TIER_TIMEOUT_DEFAULTS)) {
    return { ok: false, reason: `unknown tier: ${tier}` }
  }
  const raw = env.MIRA_HEAVY_TIMEOUT_S ?? env.SYN3H_HEAVY_TIMEOUT_S // rename-keep
  let timeoutS = TIER_TIMEOUT_DEFAULTS[tier], source = 'default'
  if (raw !== undefined && String(raw).trim() !== '') {
    const trimmed = String(raw).trim()
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, reason: `MIRA_HEAVY_TIMEOUT_S must be a non-negative integer, got ${JSON.stringify(raw)}` }
    }
    timeoutS = Number(trimmed); source = 'env'
  }
  const deadline = String(env.MIRA_HEAVY_DEADLINE ?? '').trim()
  if (/^\d+(?:\.\d+)?$/.test(deadline)) {
    const leftS = Math.max(0, Math.floor(Number(deadline) - nowS))
    // 0 asks for no limit; a deadline is a limit all the same.
    if (timeoutS === 0 || leftS < timeoutS) { timeoutS = leftS; source = 'deadline' }
  }
  const limited = timeoutS > 0 || source === 'deadline'
  if (tier === 'production' && limited && timeoutS < MIN_PRODUCTION_TIMEOUT_S && !allowShortTimeout) {
    const what = source === 'deadline'
      ? `this job is stopped in ${timeoutS} s (MIRA_HEAVY_DEADLINE), which`
      : `MIRA_HEAVY_TIMEOUT_S=${timeoutS}`
    return {
      ok: false,
      timeoutS,
      source,
      reason: `${what} is too short for the production tier (minimum ${MIN_PRODUCTION_TIMEOUT_S} s, default ${TIER_TIMEOUT_DEFAULTS.production} s)`,
    }
  }
  return { ok: true, timeoutS, source }
}

// --- The beta suite runs on Nexus (#1050) ---------------------------------------------------
// The owner, 24 December 2026: "Can't you run the beta releases Unit Suite on the Nexus? Why are you
// allowing these things to overload this box here? This box needs to be responsive at all times."
// The release Mac is also the Host he talks to, and a six worker suite on it made his answers take 10
// to 30 seconds to register. So a beta does not run typecheck, the unit suite or the tool tests here.
// It reads the result Nexus wrote for the exact commit (tools/nexus/nexus-result.py) and fails closed
// without one.

/** Where a Nexus suite result is looked for when no path is given: beside the frozen copies. */
export function nexusSuiteResultPath(commit, repoDir = REPO_ROOT) {
  return resolve(repoDir, '..', 'Syn3h-stable', 'nexus-suites', `suite-${commit}.json`)
}

/** Where a promotion looks for the cave driving report Nexus made of a commit (tools/nexus/nexus-cave.sh). */
export function nexusCaveReportPath(commit, repoDir = REPO_ROOT) {
  return resolve(repoDir, '..', 'Syn3h-stable', 'nexus-suites', `cave-drive-report-${commit}.json`)
}

/** The newest cave driving report kept for another commit, or null: what this one's mouths are counted against. */
export function lastCaveReport(commit, dir = dirname(nexusCaveReportPath(commit))) {
  const kept = !existsSync(dir) ? [] : readdirSync(dir).filter((f) => /^cave-drive-report-[0-9a-f]{40}\.json$/.test(f)).flatMap((f) => {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      return r.commit !== commit && Date.parse(r.finished) ? [{ commit: r.commit, at: Date.parse(r.finished), output: String(r.output ?? '') }] : []
    } catch { return [] }
  })
  return kept.sort((a, b) => b.at - a.at)[0] ?? null
}

/** The commands that produce the cave driving report, for the lines a promotion prints when it has none. */
export function nexusCaveHowTo(commit, path) {
  return [
    `  on Nexus:   python3 ~/mira-runner/nexus-queue.py add --base --by <your thread id> run ${commit} cave-drive-report --limit 1200 -- 'bash "$HOME/mira-runner/nexus-cave.sh"'`,
    '              python3 ~/mira-runner/nexus-queue.py wait <the id it prints>',
    `  then pull:  ~/mira-queue/suites/cave-drive-report-${commit}.json from Nexus (node_transfer) to`,
    `              ${path}`,
    '  or name the pulled file: --nexus-cave <file> or MIRA_NEXUS_CAVE_REPORT=<file>',
    '  The promotion does not wait for it. Read its NOTE or LOOK line before you promote.',
  ].join('\n')
}

/**
 * Turn the cave driving report Nexus wrote into what running the report here would have returned,
 * so the same parser counts it. A report for another commit, or one that is not this report,
 * throws with the reason in words: the tier then prints LOOK, since it never decides on a report.
 */
export function readNexusCaveReport(result, { commit, tree = '' }) {
  if (result?.kind !== 'nexus-report' || result?.name !== 'cave-drive-report') throw new Error('the file is not a Nexus cave driving report')
  if (result.commit !== commit) throw new Error(`the Nexus report is for commit ${String(result.commit).slice(0, 12)}, not ${String(commit).slice(0, 12)}`)
  if (tree && result.tree !== tree) throw new Error(`the Nexus report's tree ${String(result.tree).slice(0, 12)} is not this commit's ${tree.slice(0, 12)}`)
  if (!Number.isInteger(result.exit)) throw new Error('the Nexus report has no exit code')
  return {
    output: String(result.output ?? ''), exitCode: result.exit, durationS: Number(result.wallS) || 0,
    from: `Nexus job ${result.queueJob || '?'}, ${result.finished ?? '?'}, load ${Number(result.load ?? 0).toFixed(0)} on ${result.cores ?? '?'} cores`,
  }
}

/** The commands that produce a result, for the message a release prints when it has none. */
export function nexusSuiteHowTo(commit, path) {
  return [
    `  on Nexus:   python3 ~/mira-runner/nexus-queue.py add suite ${commit}`,
    '              python3 ~/mira-runner/nexus-queue.py release <the id it prints>   (starts it within 15 minutes, however busy Nexus is)',
    '              python3 ~/mira-runner/nexus-queue.py wait <the id it prints>',
    `  then pull:  ~/mira-queue/suites/suite-${commit}.json from Nexus (node_transfer) to`,
    `              ${path}`,
    '  or name the pulled file: MIRA_NEXUS_SUITE_RESULT=<file>',
  ].join('\n')
}

/**
 * Check a Nexus suite result against the commit a release is about to freeze. The counts are read
 * again from the log lines the result carries, with the same parsers a run on this machine used, so a
 * result that only says PASS is not enough.
 */
export function checkNexusSuite(result, { commit, tree }) {
  const problems = []
  if (!result || result.kind !== 'nexus-suite') return { passed: false, checks: [], problems: ['not a Nexus suite result'] }
  if (result.commit !== commit) problems.push(`it is for commit ${String(result.commit).slice(0, 12)}, not ${commit.slice(0, 12)}`)
  if (result.tree !== tree) problems.push(`its tree ${String(result.tree).slice(0, 12)} is not this commit's ${tree.slice(0, 12)}`)
  if (result.verdict !== 'PASS') problems.push(`its verdict is ${result.verdict}`)
  const parsers = { typecheck: parseTypecheck, 'unit-suite': parseVitest, 'tool-tests': parseToolTests }
  const checks = REQUIRED_BETA_CHECKS.map((name) => {
    const got = result.checks?.[name]
    if (!got || !Number.isInteger(got.exit)) return { name, ok: false, counted: 'missing', reason: 'the result has no such check' }
    return { name, ...parsers[name](String(got.output ?? ''), got.exit) }
  })
  for (const c of checks) if (!c.ok) problems.push(`${c.name}: ${c.reason}`)
  return { passed: problems.length === 0, checks, problems }
}

/**
 * The first thing a beta asks (tools/ship.sh): is there a pass from Nexus for exactly this commit? It reads one
 * file and takes no time, so a missing result is known before the gap, the dry run and the load gate instead of
 * after them. The beta tier asks again before it freezes. Exit 0 with a pass, else 1 with the lines to get one.
 */
export function reportNexusSuite(opts = {}) {
  const commit = gitHeadCommit()
  const path = opts.nexusResult || process.env.MIRA_NEXUS_SUITE_RESULT || nexusSuiteResultPath(commit)
  let result = null
  try { result = JSON.parse(readFileSync(path, 'utf8')) } catch { /* no file, or not one of ours: reported below */ }
  const checked = result ? checkNexusSuite(result, { commit, tree: gitHeadTree() }) : { passed: false, checks: [], problems: ['there is no such file'] }
  if (checked.passed) {
    console.log(`NEXUS SUITE FOUND for ${commit}: ${checked.checks.map((c) => `${c.name} ${c.counted}`).join('; ')}`)
    return 0
  }
  console.error(`NO PASS FROM NEXUS for ${commit || 'this commit'} at ${path}: ${checked.problems.join('; ')}\n${nexusSuiteHowTo(commit, path)}`)
  return 1
}

/** Parse tsc typecheck output and exit status. */
export function parseTypecheck(output, exitCode) {
  if (exitCode !== 0) {
    return { ok: false, counted: 'failed', reason: `tsc exited ${exitCode}` }
  }
  // The Nexus suite appends how many of our files tsc read, since a clean tsc prints nothing at all.
  const files = String(output).match(/^typecheck: (\d+) files of ours in the program/m)
  return { ok: true, counted: files ? `0 errors in ${files[1]} files` : '0 errors' }
}

function parseVitestCounts(rest) {
  const totalMatch = rest.match(/\((\d+)\)\s*$/)
  if (!totalMatch) return null
  const total = Number(totalMatch[1])
  const counts = { passed: 0, failed: 0, skipped: 0, todo: 0 }
  for (const m of rest.matchAll(/(\d+)\s+(passed|failed|skipped|todo)/g)) {
    counts[m[2]] += Number(m[1])
  }
  return { ...counts, total }
}

/**
 * Parse Vitest summary lines from the final printed block and reject zero or truncated counts.
 */
export function parseVitest(output, exitCode, { minFiles = 1, minTests = 1 } = {}) {
  const clean = stripAnsi(output)
  const fileMatches = [...clean.matchAll(/^\s*Test Files\s+(.+)$/gm)]
  const testMatches = [...clean.matchAll(/^\s*Tests\s+(.+)$/gm)]
  const files = fileMatches.length ? parseVitestCounts(fileMatches.at(-1)[1]) : null
  const tests = testMatches.length ? parseVitestCounts(testMatches.at(-1)[1]) : null
  if (!files || !tests) {
    return { ok: false, counted: 'missing summary', reason: `Vitest summary missing (exit ${exitCode})` }
  }
  const skipPart = tests.skipped ? `, ${tests.skipped} skipped` : ''
  const counted = `files ${files.passed}/${files.total}, tests ${tests.passed}/${tests.total}${skipPart}`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (files.failed > 0) problems.push(`${files.failed} failed test files`)
  if (tests.failed > 0) problems.push(`${tests.failed} failed tests`)
  if (files.total < minFiles || files.passed < minFiles) problems.push(`expected >= ${minFiles} passed file(s), saw ${files.passed}/${files.total}`)
  if (tests.total < minTests || tests.passed < minTests) problems.push(`expected >= ${minTests} passed test(s), saw ${tests.passed}/${tests.total}`)
  if (files.passed + files.skipped + files.todo !== files.total) problems.push(`file tally mismatch (${files.passed}+${files.skipped}+${files.todo} != ${files.total})`)
  if (tests.passed + tests.skipped + tests.todo !== tests.total) problems.push(`test tally mismatch (${tests.passed}+${tests.skipped}+${tests.todo} != ${tests.total})`)
  if (problems.length) return { ok: false, counted, files, tests, reason: problems.join('; ') }
  return { ok: true, counted, files, tests }
}

/**
 * Parse `npm run test:tools` (node --test summary + python3 unittest summary).
 */
export function parseToolTests(output, exitCode, { minNode = 1, minPython = 1 } = {}) {
  const clean = stripAnsi(output)
  const lastNum = (re) => {
    const all = [...clean.matchAll(re)]
    return all.length ? Number(all.at(-1)[1]) : null
  }
  const nodeTotal = lastNum(/^(?:ℹ|#)\s+tests\s+(\d+)\s*$/gm)
  const nodePass = lastNum(/^(?:ℹ|#)\s+pass\s+(\d+)\s*$/gm)
  const nodeFail = lastNum(/^(?:ℹ|#)\s+fail\s+(\d+)\s*$/gm) ?? 0
  const nodeCancelled = lastNum(/^(?:ℹ|#)\s+cancelled\s+(\d+)\s*$/gm) ?? 0
  const nodeSkip = lastNum(/^(?:ℹ|#)\s+skipped\s+(\d+)\s*$/gm) ?? 0
  const nodeTodo = lastNum(/^(?:ℹ|#)\s+todo\s+(\d+)\s*$/gm) ?? 0
  const pyRuns = [...clean.matchAll(/^Ran (\d+) tests? in [\d.]+s\s*$/gm)]
  const pyRan = pyRuns.length ? Number(pyRuns.at(-1)[1]) : null
  const pyOk = /^OK(?:\s*\(.*\))?\s*$/m.test(clean)
  const pyFailed = /^FAILED\b/m.test(clean)
  const counted = `node ${nodePass ?? '?'}/${nodeTotal ?? '?'}, python ${pyOk && pyRan !== null ? pyRan : '?'}/${pyRan ?? '?'}`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (nodeTotal === null || nodePass === null) problems.push('missing node --test summary')
  else {
    if (nodeFail > 0 || nodeCancelled > 0) problems.push(`node fail=${nodeFail} cancelled=${nodeCancelled}`)
    if (nodeTotal < minNode || nodePass < minNode) problems.push(`expected >= ${minNode} node test(s), saw ${nodePass}/${nodeTotal}`)
    if (nodePass + nodeSkip + nodeTodo !== nodeTotal) problems.push(`node tally mismatch (${nodePass}+${nodeSkip}+${nodeTodo} != ${nodeTotal})`)
  }
  if (pyRan === null || !pyOk || pyFailed) problems.push('missing or failed python unittest summary')
  else if (pyRan < minPython) problems.push(`expected >= ${minPython} python test(s), saw ${pyRan}`)
  if (problems.length) return { ok: false, counted, reason: problems.join('; ') }
  return { ok: true, counted, nodePass, nodeTotal, pyRan }
}

/**
 * Parse `tools/browser-checks.mjs` PASS/FAIL lines against the expected check list.
 */
export function parseBrowserChecks(output, exitCode, { expectedNames }) {
  const clean = stripAnsi(output)
  const passNames = [...clean.matchAll(/^PASS\s+(\S+)\b/gm)].map((m) => m[1])
  const failNames = [...clean.matchAll(/^FAIL\s+(\S+)\b/gm)].map((m) => m[1])
  const footer = clean.match(/^(\d+) of (\d+) passed\b/m)
  const counted = `${passNames.length}/${expectedNames.length} checks passed`
  const passSet = new Set(passNames)
  const missing = expectedNames.filter((n) => !passSet.has(n))
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (failNames.length) problems.push(`failed: ${failNames.join(', ')}`)
  if (missing.length) problems.push(`missing passes: ${missing.join(', ')}`)
  if (passNames.length !== expectedNames.length) problems.push(`expected ${expectedNames.length} PASS lines, saw ${passNames.length}`)
  if (footer && (Number(footer[1]) !== passNames.length || Number(footer[2]) !== passNames.length + failNames.length)) {
    problems.push(`footer "${footer[0]}" disagrees with ${passNames.length} PASS / ${failNames.length} FAIL lines`)
  }
  if (problems.length) {
    return { ok: false, counted, passed: passNames.length, expected: expectedNames.length, reason: problems.join('; ') }
  }
  return { ok: true, counted, passed: passNames.length, expected: expectedNames.length }
}

/**
 * Parse `tools/gl-error-probe.mjs`: both webgl and webgpu must report 0 GL errors,
 * 0 shaders/pipelines built in play, 0 page errors, and the clean marker.
 */
export function parseGlErrorProbe(output, exitCode) {
  const clean = stripAnsi(output)
  const lines = clean.split(/\r?\n/)
  const passed = label => {
    const rows = lines.filter(line => line.startsWith(label + ': ')).map(line => line.slice(label.length + 2))
    return rows.includes('GL errors by phase {}') && rows.includes('built in play 0 {}') &&
      rows.includes('page errors 0 []') && (label === 'webgl-errors'
        ? rows.some(line => /^late builds .*; frames error pass only /.test(line))
        : rows.some(line => /^late builds (?:0, .*; frames no late work|[1-9]\d*, .*; frames measured) /.test(line)))
  }
  const marker = /^GL ERROR PROBE: clean$/m.test(clean)
  const both = ['webgl', 'webgpu'].filter(b => passed(b) && (b !== 'webgl' || passed('webgl-errors')))
  const counted = `${both.length}/2 backends clean (0 GL errors, 0 built in play)`
  const problems = []
  if (exitCode === 3 || /^(?:GL ERROR PROBE: |webgl: |webgpu: ).*UNMEASURED/m.test(clean)) {
    problems.push('late shader timing not measured, run again on a quiet machine')
  }
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (both.length !== 2) {
    const missing = ['webgl', 'webgpu'].filter((b) => !both.includes(b))
    problems.push(`incomplete or non-clean backends: ${missing.join(', ')}`)
  }
  if (!marker) problems.push('missing "GL ERROR PROBE: clean" marker')
  if (problems.length) return { ok: false, counted, cleanBackends: both.length, reason: problems.join('; ') }
  return { ok: true, counted, cleanBackends: 2 }
}

/**
 * One line for the same probe at Ultra, where it drops the post effects and brings them back (#915).
 * A report beside the check: it never fails a release.
 */
export const describeUltraProbe = (output, exitCode) => describeExtraProbe('Ultra', output, exitCode)

/** The same for its trip into a second world without a reload (#1090), which says where it went and how far it drove. */
export const describeSecondWorldProbe = (output, exitCode) => describeExtraProbe('Second world', output, exitCode, true)

function describeExtraProbe(name, output, exitCode, second = false) {
  const clean = stripAnsi(output)
  const built = /^webgpu: built in play (\d+) (\{.*\})\s*$/m.exec(clean)
  if (!built) return `${name}, report only: LOOK AT THIS: did not finish (exit ${exitCode})`
  const notes = [...clean.matchAll(/^webgpu: ((?:effects|second world) .*did not happen .*)$/gm)].map((m) => m[1])
  if (Number(built[1]) > 0) {
    const phases = Object.entries(JSON.parse(built[2])).map(([phase, what]) => `${phase} ${what.length}`)
    notes.unshift(`${built[1]} built in play (${phases.join(', ')})`)
  }
  const entered = second && /^webgpu: second world (entered: .*)$/m.exec(clean)?.[1]
  if (second && !entered && !notes.some((note) => note.startsWith('second world'))) notes.push('no word of the second world')
  if (!notes.length && exitCode !== 0) notes.push(`0 built in play, but the probe failed (exit ${exitCode}); see its output`)
  return `${name}, report only: ${notes.length ? `LOOK AT THIS: ${notes.join('; ')}` : '0 built in play'}${entered ? `; ${entered}` : ''}`
}

const LEVEL_NAMES = ['Minimal', 'Low', 'Medium', 'High', 'Cinematic', 'Ultra']

/**
 * The Auto pass of the same probe as a block the release notes can quote (#961): each step that built
 * a shader in view or raised a cover, and how many did neither. The frame gaps stand apart, because
 * they move with the machine's load. A report beside the check: it never fails a release.
 */
export function describeAutoProbe(output, exitCode) {
  const clean = stripAnsi(output), found = /^auto steps (\{.*\})\s*$/m.exec(clean)
  if (!found || !/^AUTO PASS: finished$/m.test(clean)) return `Auto in play on a phone, report only: LOOK AT THIS: did not finish (exit ${exitCode})`
  const { start, steps, refused, errors, webgpuAtEnd } = JSON.parse(found[1])
  // What the run did not do. The heat steps cross levels by themselves, so each forced step is asked for by name.
  const took = (act, from, to) => steps.some((s) => s.act === act && s.from === from && s.to === to)
  const undrawn = steps.filter((s) => !(s.frames > 0)).length
  const missing = [
    start.webgpu && webgpuAtEnd ? '' : 'the run fell back to WebGL 2',
    start.mobile ? '' : 'the page did not run the phone profile',
    start.auto && !start.pinned ? '' : 'Auto was off',
    start.level === 4 ? '' : `it started at ${LEVEL_NAMES[start.level]}, not Cinematic`,
    took('down', 4, 3) ? '' : 'Cinematic to High was never taken',
    took('up', 3, 4) ? '' : `High to Cinematic was never taken${refused.includes(4) ? ', the game refused it' : ''}`,
    ...['hot', 'very hot'].map((act) => steps.some((s) => s.act === act && s.to < s.from) ? '' : `the ${act} step changed no level`),
    undrawn ? `${undrawn} of ${steps.length} steps drew no frame` : '',
    errors.length ? `errors on the page: ${errors.join(' | ')}` : '',
  ].filter(Boolean)
  const name = (s) => {
    const heat = s.act.includes('hot') ? `${s.act}: ` : ''
    return heat + (s.from === s.to ? `${s.kind} ${s.act} inside ${LEVEL_NAMES[s.to]}` : `${LEVEL_NAMES[s.from]} to ${LEVEL_NAMES[s.to]}`)
  }
  const seen = steps.filter((s) => s.built.length || s.cover), quiet = steps.length - seen.length
  const gaps = [...steps].sort((a, b) => b.gapMs - a.gapMs).slice(0, 3)
  return [
    ...(missing.length ? [`Auto in play on a phone, report only: LOOK AT THIS: the run is not complete, so what it did not build proves little: ${missing.join('; ')}`] : []),
    `Auto in play on a phone, report only: ${seen.length ? `LOOK AT THIS: ${seen.length} of ${steps.length} steps built a shader in view or raised a cover` : `${steps.length} steps, nothing built in view, no cover`}`,
    ...seen.map((s) => `  ${name(s)} | built ${s.built.join(', ') || 'nothing'} | cover ${s.cover ? 'yes' : 'no'}`),
    ...(seen.length && quiet ? [`  ${quiet} other ${quiet === 1 ? 'step' : 'steps'} | built nothing | cover no`] : []),
    ...(gaps.length ? [`  Longest frame gaps, which depend on machine load: ${gaps.map((s) => `${name(s)} ${s.gapMs} ms`).join(', ')}`] : []),
  ].join('\n')
}

/**
 * Parse `tools/quality-frame-cost.mjs`: must emit all expected WebGPU + WebGL 2 rows with finite metrics.
 */
export function parseQualityFrameCost(output, exitCode, { expectedRows = 12 } = {}) {
  const clean = stripAnsi(output)
  const rowRe = /^\|\s*(WebGPU|WebGL 2)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/gm
  const rows = [...clean.matchAll(rowRe)]
  const webgpuRows = rows.filter((r) => r[1] === 'WebGPU').length
  const webglRows = rows.filter((r) => r[1] === 'WebGL 2').length
  const badNumeric = []
  for (const r of rows) {
    const metrics = [r[3], r[4], r[5], r[6]]
    if (metrics.some((v) => !/^-?\d+(?:\.\d+)?$/.test(v.trim()))) {
      badNumeric.push(`${r[1]} ${r[2]}`)
    }
  }
  const perBackend = expectedRows / 2
  const counted = `${rows.length}/${expectedRows} rows (WebGPU ${webgpuRows}/${perBackend}, WebGL 2 ${webglRows}/${perBackend})`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (rows.length !== expectedRows) problems.push(`expected ${expectedRows} rows, saw ${rows.length}`)
  if (webgpuRows !== perBackend || webglRows !== perBackend) problems.push(`expected ${perBackend} WebGPU and ${perBackend} WebGL 2 rows`)
  if (badNumeric.length) problems.push(`non-numeric frame metrics in: ${badNumeric.join(', ')}`)
  const markdownStart = clean.indexOf('Frame cost (ms),')
  const markdown = markdownStart >= 0 ? clean.slice(markdownStart).trim() : clean.trim()
  if (problems.length) return { ok: false, counted, totalRows: rows.length, webgpuRows, webglRows, markdown, reason: problems.join('; ') }
  return { ok: true, counted, totalRows: rows.length, webgpuRows, webglRows, markdown }
}

/**
 * Parse `tools/vehicle-switch-cost.mjs`: every switch line must draw cleanly with 0 pipelines.
 */
export function parseVehicleSwitchCost(output, exitCode, { expectedSwitches = 24 } = {}) {
  const clean = stripAnsi(output)
  const lines = [...clean.matchAll(/^(webgpu|webgl)\s+L\d+\s+(?:first|repeat)\s+\S+\s+->\s+\S+:\s+(.*)$/gm)]
  const badLines = lines.filter((m) => /\binvalid:/i.test(m[2]) || !/\bpipelines 0\b/.test(m[2]))
  const invalidMarkers = [...clean.matchAll(/^INVALID:/gm)].length
  const failMarkers = [...clean.matchAll(/^FAIL:/gm)].length
  const okMatch = clean.match(/^OK: (\d+) switches, no pipelines built in play$/m)
  const validCount = lines.length - badLines.length
  const counted = `${validCount}/${expectedSwitches} switches (0 pipelines built in play)`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (badLines.length) problems.push(`${badLines.length} switch line(s) built pipelines or invalid`)
  if (invalidMarkers || failMarkers) problems.push(`${invalidMarkers} INVALID, ${failMarkers} FAIL markers`)
  if (!okMatch) problems.push('missing "OK: N switches, no pipelines built in play" marker')
  else if (Number(okMatch[1]) !== lines.length) problems.push(`OK marker reports ${okMatch[1]} switches vs ${lines.length} switch lines`)
  if (lines.length !== expectedSwitches) problems.push(`expected ${expectedSwitches} switch lines, saw ${lines.length}`)
  if (problems.length) return { ok: false, counted, switches: validCount, expectedSwitches, reason: problems.join('; ') }
  return { ok: true, counted, switches: validCount, expectedSwitches }
}

/**
 * Parse `tools/net-smoke.mjs`: count PASS/FAIL lines and verify NET SMOKE SUMMARY + NET SMOKE OK.
 */
export function parseNetSmoke(output, exitCode, { minSteps = 10, minPasses = 30 } = {}) {
  const clean = stripAnsi(output)
  const passes = [...clean.matchAll(/^PASS\s+/gm)].length
  const fails = [...clean.matchAll(/^FAIL\s+/gm)].length
  const summary = clean.match(/^NET SMOKE SUMMARY steps passed (\d+)\/(\d+);/m)
  const okMarker = /^NET SMOKE OK\b/m.test(clean)
  const failMarker = /^NET SMOKE (?:FAILED|BROWSER CRASHED)\b/m.test(clean)
  const stepsPassed = summary ? Number(summary[1]) : 0
  const stepsTotal = summary ? Number(summary[2]) : 0
  const counted = summary ? `${stepsPassed}/${stepsTotal} steps (${passes} PASS lines)` : `${passes} PASS lines (no summary)`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (!summary) problems.push('missing NET SMOKE SUMMARY')
  else {
    if (stepsPassed !== stepsTotal) problems.push(`steps ${stepsPassed}/${stepsTotal}`)
    if (stepsTotal < minSteps) problems.push(`expected >= ${minSteps} steps, saw ${stepsTotal}`)
  }
  if (fails > 0) problems.push(`${fails} FAIL lines`)
  if (passes < minPasses) problems.push(`expected >= ${minPasses} PASS lines, saw ${passes}`)
  if (!okMarker || failMarker) problems.push('missing NET SMOKE OK or failure marker present')
  if (problems.length) return { ok: false, counted, stepsPassed, stepsTotal, passes, fails, reason: problems.join('; ') }
  return { ok: true, counted, stepsPassed, stepsTotal, passes, fails }
}

/**
 * Parse `tools/runtime-assets-check.mjs`: count step ok/FAIL lines and final OK marker.
 */
export function parseRuntimeAssets(output, exitCode, { minSteps = 8 } = {}) {
  const clean = stripAnsi(output)
  const okSteps = [...clean.matchAll(/^\s{2}ok\s{2,}(.+)$/gm)].map((m) => m[1].trim())
  const failSteps = [...clean.matchAll(/^\s{2}FAIL\s+(.+)$/gm)].map((m) => m[1].trim())
  const coreOks = okSteps.filter((s) => !/^page errors\b/.test(s)).length
  const coreFails = failSteps.filter((s) => !/^page errors\b/.test(s)).length
  const okMarker = /^Runtime assets OK:/m.test(clean)
  const failMarker = /^RUNTIME ASSETS FAILED:/m.test(clean)
  const counted = `${coreOks}/${minSteps} steps ok, 0 forbidden binaries`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (coreFails > 0) problems.push(`${coreFails} step FAIL lines`)
  if (coreOks < minSteps) problems.push(`expected >= ${minSteps} ok steps, saw ${coreOks}`)
  if (!okMarker || failMarker) problems.push('missing "Runtime assets OK" or failure marker present')
  if (problems.length) return { ok: false, counted: `${coreOks}/${minSteps} steps ok`, coreOks, coreFails, reason: problems.join('; ') }
  return { ok: true, counted, coreOks, coreFails }
}

/**
 * Parse `tools/reconnect-check.mjs`: count PASS/FAIL lines and verify RECONNECT CHECK OK.
 */
export function parseReconnectCheck(output, exitCode, { minPasses = 6 } = {}) {
  const clean = stripAnsi(output)
  const passes = [...clean.matchAll(/^PASS\s+/gm)].length
  const fails = [...clean.matchAll(/^FAIL\s+/gm)].length
  const okMarker = /^RECONNECT CHECK OK$/m.test(clean)
  const failMarker = /^RECONNECT CHECK FAILED$/m.test(clean)
  const counted = `${passes}/${minPasses} PASS lines`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (fails > 0) problems.push(`${fails} FAIL lines`)
  if (passes < minPasses) problems.push(`expected >= ${minPasses} PASS lines, saw ${passes}`)
  if (!okMarker || failMarker) problems.push('missing "RECONNECT CHECK OK" or failure marker present')
  if (problems.length) return { ok: false, counted, passes, fails, reason: problems.join('; ') }
  return { ok: true, counted, passes, fails }
}

/**
 * Parse `tools/public-check.mjs` output directly or through `run_public_check` logs.
 */
export function parsePublicCheck(output, exitCode = 0, { minChecks = 7 } = {}) {
  const clean = stripAnsi(output)
  const passes = [...clean.matchAll(/^PASS\s+/gm)].length
  const fails = [...clean.matchAll(/^FAIL\s+/gm)].length
  const okMatch = clean.match(/^PUBLIC CHECK OK (\d+) checks\b/m)
  const failMarker = /^PUBLIC CHECK (?:FAILED|BROWSER CRASHED)\b/m.test(clean)
  const reported = okMatch ? Number(okMatch[1]) : 0
  const counted = okMatch ? `${reported}/${minChecks} checks ok${passes ? ` (${passes} PASS lines)` : ''}` : `${passes} PASS lines (no PUBLIC CHECK OK)`
  const problems = []
  if (exitCode !== 0) problems.push(`exit ${exitCode}`)
  if (fails > 0) problems.push(`${fails} FAIL lines`)
  if (!okMatch || failMarker) problems.push('missing PUBLIC CHECK OK or failure marker present')
  else {
    if (reported < minChecks) problems.push(`expected >= ${minChecks} checks, saw ${reported}`)
    if (passes > 0 && passes !== reported) problems.push(`saw ${passes} PASS lines vs PUBLIC CHECK OK ${reported}`)
  }
  if (problems.length) return { ok: false, counted, reported, passes, fails, reason: problems.join('; ') }
  return { ok: true, counted, reported, passes, fails }
}

/**
 * Verify that an existing production-tier receipt matches the exact frozen copy fingerprint,
 * contains every required check in passing state, says what ran each one, and matches the current
 * browser-core count. A receipt written before RECEIPT_FORMAT 2 is refused in plain words: it
 * cannot say which browser or which checkout produced it, so its checks run again.
 */
export function validateProductionReceipt(receipt, { id, fingerprint = '', expectedBrowserChecks, content }) {
  if (!receipt || typeof receipt !== 'object') return { valid: false, reason: 'missing or malformed receipt' }
  if (receipt.tier !== 'production' || receipt.passed !== true) return { valid: false, reason: 'receipt is not a passing production run' }
  if (receipt.format !== RECEIPT_FORMAT) {
    return { valid: false, reason: 'it was written before receipts recorded what ran the checks (24 December 2026, #1103), so it is not reused' }
  }
  if (id && receipt.id !== id) return { valid: false, reason: `receipt id ${receipt.id} != ${id}` }
  if (fingerprint && receipt.fingerprint !== fingerprint) {
    return { valid: false, reason: `fingerprint changed (${receipt.fingerprint} != ${fingerprint})` }
  }
  // The fingerprint above is only what the run was told. This is what it read: the hash of the
  // copy the checks ran on, which must be the hash of the copy being promoted.
  if (!receipt.content?.hash) return { valid: false, reason: 'receipt does not record the bytes the checks ran on' }
  if (content && receipt.content.hash !== content.hash) {
    return { valid: false, reason: `the frozen copy here is not the copy the checks ran on (${describeContentDifference(receipt.content, content)})` }
  }
  if (!receipt.ranBy?.toolsCommit || receipt.ranBy.unmodified !== true) {
    return { valid: false, reason: 'receipt does not record an unmodified checkout' }
  }
  const checks = receipt.checks
  if (!Array.isArray(checks)) return { valid: false, reason: 'receipt checks missing' }
  const byName = new Map(checks.map((c) => [c.name, c]))
  for (const name of REQUIRED_PRODUCTION_CHECKS) {
    const entry = byName.get(name)
    if (!entry || entry.ok !== true || !entry.counted) {
      return { valid: false, reason: `receipt missing passing check: ${name}` }
    }
    const builds = Object.values(entry.ranBy?.browsers ?? {})
    if (!builds.length || !builds.every(Boolean) || entry.ranBy.unmodified !== true) {
      return { valid: false, reason: `receipt does not say what ran ${name}` }
    }
  }
  if (expectedBrowserChecks !== undefined) {
    const core = byName.get('browser-core')
    if (core?.expected !== expectedBrowserChecks) {
      return { valid: false, reason: `browser-core expected count changed (${core?.expected} != ${expectedBrowserChecks})` }
    }
  }
  return { valid: true }
}

// --- What ran the checks, and what a later run may keep (#1103) -----------------------------

/** Direct Playwright launches stay fixed. The shared launcher follows MIRA_CHECK_WEBKIT. */
export function browsersOfScript(source, env = process.env) {
  const names = new Set()
  if (/from\s+['"]\.\.\/\.\.\/tools\/lib\/core-browser\.mjs['"]/.test(source)) names.add(coreBrowserName(env))
  for (const m of String(source).matchAll(/import\s*\{([^}]*)\}\s*from\s*'playwright(?:-core)?'/g)) {
    for (const word of m[1].split(',').map((w) => w.trim())) {
      if (word === 'chromium') names.add('chrome') // every check asks for channel 'chrome'
      if (word === 'webkit') names.add('webkit')
    }
  }
  return [...names].sort()
}

/**
 * One sha256 over every file of a frozen copy that the checks read: everything outside
 * node_modules (a link to another checkout, whose path differs from machine to machine) and
 * outside top-level dot folders (.wrangler is written by the checks themselves). Any other link
 * is hashed by where it points, and a top-level dot file is hashed like any file. `parts` holds one hash per top-level name, so a difference can say where.
 * This, not the fingerprint on the command line, ties a receipt to bytes (#1103, review): the
 * fingerprint needs wrangler and the release checkout's node_modules, so a copy on another
 * machine cannot recompute it, and without this a cut short or edited copy got a valid receipt.
 */
export function hashFrozenCopy(dir) {
  const all = createHash('sha256')
  const parts = {}
  let files = 0
  const walk = (folder, part) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.name === 'node_modules') continue
      // Finder leaves a .DS_Store in any folder it opens. Outside dist it is not the copy; inside
      // dist it would be deployed, so there it counts and refuses the receipt until it is deleted.
      if (entry.name === '.DS_Store' && (part ?? '') !== 'dist') continue
      if (entry.name.startsWith('.') && folder === dir && entry.isDirectory()) continue
      const path = join(folder, entry.name)
      const top = part ?? entry.name
      if (entry.isDirectory()) { walk(path, top); continue }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      const bytes = entry.isSymbolicLink() ? `link to ${readlinkSync(path)}` : readFileSync(path)
      const line = `${relative(dir, path)}\0${createHash('sha256').update(bytes).digest('hex')}\n`
      all.update(line)
      parts[top] = (parts[top] ?? createHash('sha256')).update(line)
      files += 1
    }
  }
  walk(dir, null)
  return { hash: all.digest('hex'), files, parts: Object.fromEntries(Object.entries(parts).map(([name, h]) => [name, h.digest('hex').slice(0, 16)])) }
}

/** Where two hashes of a frozen copy part ways, by top-level name. */
export function describeContentDifference(was, now) {
  const names = [...new Set([...Object.keys(was?.parts ?? {}), ...Object.keys(now?.parts ?? {})])].sort()
  const differing = names.filter((name) => was?.parts?.[name] !== now?.parts?.[name])
  const where = differing.map((name) => (now?.parts?.[name] === undefined ? `${name} is missing here` : was?.parts?.[name] === undefined ? `${name} is only here` : `${name} differs`))
  return `${where.join(', ') || 'the hashes differ'}; ${was?.files ?? '?'} files then, ${now?.files ?? '?'} here`
}

/** The tier's own files and the scripts it runs as checks: with the core list and the files it names, what the checks ARE. */
export const TIER_FILES = Object.freeze([
  'tools/release-tiers.mjs',
  'tools/lib/browser-build.mjs',
  'tools/lib/core-browser.mjs',
  'tools/serve-stable.mjs',
  'tools/browser-checks.mjs',
  'tools/nexus/nexus-serve.mjs',
  'tools/gl-error-probe.mjs',
  'tools/lib/shader-probe.mjs',
  'tools/quality-frame-cost.mjs',
  'tools/vehicle-switch-cost.mjs',
  'tools/net-smoke.mjs',
  'tools/runtime-assets-check.mjs',
  'tools/reconnect-check.mjs',
])

/**
 * What to say about the tools that made a receipt, read in the checkout that is about to trust it
 * (#1103, review; the coordinator's ruling of 24 December 2026).
 *   Refused: a receipt from a commit this repository has never seen, and one made when what the
 *   checks ARE was different: ops/browser-core.json, a tests/ui file that list names, or one of
 *   TIER_FILES. A receipt for a different set of checks is not a receipt for these.
 *   LOOK: any other change under tools/ or tests/ui, to server/latency-proxy.ts or to
 *   package-lock.json since then, naming the commit and the files.
 */
export function receiptTools(receipt, dir = REPO_ROOT) {
  const commit = String(receipt?.ranBy?.toolsCommit ?? '')
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  if (!/^[0-9a-f]{7,40}$/.test(commit) || git('cat-file', '-e', `${commit}^{commit}`).status !== 0) {
    return { ok: false, reason: `the tools that made it are at ${commit.slice(0, 9) || 'an unrecorded commit'}, which this repository does not have` }
  }
  // server/latency-proxy.ts carries the latency check, and package-lock.json decides the modules the Worker is served with.
  const diff = git('diff', '--name-only', commit, 'HEAD', '--', 'tools', 'tests/ui', 'ops/browser-core.json', 'server/latency-proxy.ts', 'package-lock.json')
  const changed = diff.status === 0 ? diff.stdout.split('\n').filter(Boolean) : ['(could not be compared)']
  if (!changed.length) return { ok: true, look: '' }
  let named = []
  try { named = readBrowserCore(dir).map((name) => `tests/ui/${name}.mjs`) } catch { named = [] }
  const are = new Set(['ops/browser-core.json', '(could not be compared)', ...named, ...TIER_FILES])
  const decisive = changed.filter((file) => are.has(file))
  if (decisive.length) {
    return { ok: false, reason: `it was made at ${commit.slice(0, 9)} for other checks than this checkout's: ${decisive.slice(0, 5).join(', ')}${decisive.length > 5 ? ', ...' : ''} changed since` }
  }
  return { ok: true, look: `  LOOK  receipt tools          made by the tools at ${commit.slice(0, 9)}; ${changed.length} file${changed.length > 1 ? 's' : ''} that make the checks differ from this checkout: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', ...' : ''}` }
}

/** Whether a saved check was run by what would run it now: same machine, same commit of the tools, unmodified, same browser builds. */
function sameRunner(was, now) {
  if (!was || was.unmodified !== true || now?.unmodified !== true) return false
  // A progress file carried to another machine must not end in a receipt that names that machine.
  if (!was.host || was.host !== now.host) return false
  if (!was.toolsCommit || was.toolsCommit !== now.toolsCommit) return false
  const used = Object.entries(was.browsers ?? {})
  return used.length > 0 && used.every(([name, build]) => Boolean(build) && now.browsers?.[name] === build)
}

/**
 * The checks a rerun may take from a stopped run's progress file instead of running them again.
 * A saved pass counts only for the same frozen id and the same fingerprint (never an empty one),
 * on the same bytes of the copy (hashFrozenCopy), on the same machine, run from the same commit
 * of an unmodified checkout, by the same browser builds. Anything else
 * runs again: a pass kept across fingerprints would promote bytes nobody checked.
 * The core browser checks are never kept here; they are read from their own saved result each time.
 */
export function reusableChecks(progress, { id, fingerprint, ranBy, content }) {
  const kept = new Map()
  if (!progress || progress.tier !== 'production' || progress.format !== RECEIPT_FORMAT) return kept
  if (!content?.hash || progress.content?.hash !== content.hash) return kept
  if (!fingerprint || progress.fingerprint !== fingerprint || !id || progress.id !== id) return kept
  for (const c of Array.isArray(progress.checks) ? progress.checks : []) {
    if (!c || c.ok !== true || !c.counted || c.name === 'browser-core') continue
    if (!REQUIRED_PRODUCTION_CHECKS.includes(c.name) || !sameRunner(c.ranBy, ranBy)) continue
    kept.set(c.name, c)
  }
  return kept
}

/**
 * Run the named checks in order, keeping the ones a stopped run already passed, and hand `save`
 * every pass known so far after each check, so the next run can go on from there.
 *   kept       passes that are not run again
 *   alsoSaved  passes that stay in the saved file though this run does run them again (--only)
 * A check that fails takes its earlier pass out of the saved file: the latest result stands.
 */
export async function runChecksWithResume({ names, kept = new Map(), alsoSaved = new Map(), run, save = () => {}, keepGoing = false, log = console.log }) {
  const passed = new Map([...alsoSaved, ...kept])
  const checks = []
  for (const name of names) {
    const earlier = kept.get(name)
    if (earlier) {
      checks.push({ ...earlier, resumed: true })
      log(`-- ${name}: passed earlier on this fingerprint (${earlier.counted}); not run again`)
      continue
    }
    const entry = await run(name)
    checks.push(entry)
    if (entry.ok) passed.set(name, entry)
    else passed.delete(name)
    save([...passed.values()])
    if (!entry.ok && !keepGoing) break
  }
  return checks
}

/** Where the long sweeps' result for a commit is kept: beside the tier receipts. */
export function sweepsResultPath(tiersDir, commit) {
  return join(tiersDir, `sweeps-${commit}.json`)
}

/** Whether a package.json has the long sweeps script (`npm run test:sweeps`). Unreadable text has none. */
export function hasSweepsScript(packageJsonText) {
  try { return typeof JSON.parse(packageJsonText)?.scripts?.['test:sweeps'] === 'string' } catch { return false }
}

/**
 * The long sweeps (`npm run test:sweeps`, the cases held behind MIRA_LONG_SWEEPS=1) as one report
 * line for a promotion, read from the result saved for the commit. Always a report: NOTE when they
 * passed, LOOK when they failed, were never run, or the result is for another commit. A commit
 * from before the script existed has nothing to run, and says so. `present` is true, false, or
 * null when git on this machine cannot read the commit: that is not "no script", so without a
 * saved pass it reads as not passed.
 */
export function readSweepsResult(result, { commit, present = true, path = '<file>' }) {
  const name = 'long-sweeps'
  if (present === false) return { name, ok: true, counted: 'not present at this commit (no npm run test:sweeps)' }
  const look = (counted, reason) => ({ name, ok: false, counted, reason })
  const how = `node tools/release-tiers.mjs sweeps --commit ${commit || '<commit>'} --result ${path}`
  if (!result || typeof result !== 'object') {
    return look('no saved result', present === null
      ? `git on this machine cannot read ${commit || 'the commit'}, so nothing here says whether it has sweeps; to run them: ${how}`
      : `never run for this commit; to run them: ${how}`)
  }
  if (result.tier !== 'sweeps' || result.format !== RECEIPT_FORMAT) return look('unreadable result', 'the file is not a sweeps result')
  if (!commit || result.commit !== commit) return look('another commit', `saved for ${result.commit}, not ${commit || 'this build'}`)
  const c = result.check
  if (result.passed !== true || c?.ok !== true) return look(c?.counted ?? 'failed', `failed when it ran${c?.reason ? `: ${c.reason}` : ''}`)
  if (c.ranBy?.checkout !== commit) return look(c.counted, `the sweeps ran in a checkout of ${c.ranBy?.checkout || 'an unrecorded commit'}, not ${commit}`)
  return { name, ok: true, counted: `${c.counted}, saved ${result.ranAt ?? 'at an unrecorded time'}${c.ranBy?.host ? ` on ${c.ranBy.host}` : ''}${toolsNote(c.ranBy)}` }
}

/**
 * What a promotion says about the long sweeps of the exact build it is promoting, in one line the
 * approver cannot miss (the coordinator, 24 December 2026). It shows and does not refuse, unless
 * MIRA_SWEEPS_REQUIRED=1 says a promotion needs their pass.
 */
export function sweepsVerdict(entry, { required = false, promoting = true } = {}) {
  if (entry?.ok) return { ok: true, refuse: false, line: sweepsAbsent(entry) ? 'LONG SWEEPS: none at this commit, nothing to run.' : `LONG SWEEPS: passed on this build (${entry.counted}).` }
  const what = entry ? `${entry.counted}${entry.reason ? `; ${entry.reason}` : ''}` : 'the receipt says nothing about them'
  // The setting refuses a promotion. A run of the tier that promotes nothing (the M5's) only says so.
  const rule = !required ? 'Shown, not refused: MIRA_SWEEPS_REQUIRED=1 makes this a refusal.'
    : promoting ? 'This promotion is refused (MIRA_SWEEPS_REQUIRED=1).'
      : 'A promotion of this build will be refused (MIRA_SWEEPS_REQUIRED=1).'
  return { ok: false, refuse: required && promoting, line: `LONG SWEEPS: NOT PASSED ON THIS BUILD (${what}). ${rule}` }
}

const sweepsAbsent = (entry) => /^not present at this commit/.test(entry?.counted ?? '')

/**
 * The long sweeps of a build as they stand on this machine now. The fault this closes (#1103,
 * review): the machine that made the receipt wrote "not present at this commit" whenever its git
 * could not read the commit, and the promotion repeated that as "nothing to run" for a build
 * whose sweeps exist and never ran. So: the saved result file when there is one; else the
 * receipt's entry only when it is a real pass; else the question is asked again here.
 * `fileResult` is the parsed file, or null when there is no file.
 */
export function currentSweeps({ receiptEntry, fileResult, commit, present, path = '<file>' }) {
  if (fileResult) return readSweepsResult(fileResult, { commit, present, path })
  if (receiptEntry?.ok && !sweepsAbsent(receiptEntry)) return receiptEntry
  return readSweepsResult(null, { commit, present, path })
}

/** Where the core browser checks' result for a commit is kept: beside the tier receipts. */
export function browserCoreResultPath(tiersDir, commit) {
  return join(tiersDir, `browser-core-${commit}.json`)
}

/**
 * The production tier's core browser check: read the result saved when the beta was cut, and
 * refuse it when it is missing, failed, for another commit, from a modified checkout or silent
 * about its browsers. The ten checks run from source at the commit, so a pass for another commit
 * says nothing about this one.
 */
export function readBrowserCoreResult(result, { commit }) {
  const name = 'browser-core'
  const refuse = (counted, reason) => ({ name, ok: false, counted, reason })
  if (!result || typeof result !== 'object') return refuse('no saved result', `the core browser checks were not saved for ${commit || 'this commit'}`)
  if (result.tier !== 'browser-core' || result.format !== RECEIPT_FORMAT) return refuse('unreadable result', 'the file is not a core browser result')
  if (!commit || result.commit !== commit) return refuse('another commit', `saved for ${result.commit}, not ${commit || 'this build'}`)
  const c = result.check
  if (result.passed !== true || c?.ok !== true) return refuse(c?.counted ?? 'failed', `failed when it ran${c?.reason ? `: ${c.reason}` : ''}`)
  if (!Number.isInteger(c.expected) || c.expected < 1 || c.passed !== c.expected) return refuse(c.counted ?? 'short', 'the saved counts are incomplete')
  if (c.ranBy?.unmodified !== true) return refuse(c.counted, 'saved from a checkout with changed tracked files')
  // The file's own claim is not enough: the checkout the checks ran in must have been at this commit.
  if (c.ranBy.checkout !== commit) return refuse(c.counted, `the checks ran in a checkout of ${c.ranBy.checkout || 'an unrecorded commit'}, not ${commit}`)
  const builds = Object.values(c.ranBy.browsers ?? {})
  if (!builds.length || !builds.every(Boolean)) return refuse(c.counted, 'the result does not say which browsers ran the checks')
  return {
    name, ok: true, counted: c.counted, passed: c.passed, expected: c.expected, scripts: c.scripts, ranBy: c.ranBy,
    report: `read from the result saved ${result.ranAt ?? 'at an unrecorded time'}${c.ranBy.host ? ` on ${c.ranBy.host}` : ''} (${Number(c.durationS ?? 0).toFixed(0)} s then)${toolsNote(c.ranBy)}`,
  }
}

/** Said beside a saved result whose tools (not the checks themselves) came from a checkout with changed tracked files. */
function toolsNote(ranBy) {
  return ranBy?.toolsUnmodified === true ? '' : '; the tools that ran them came from a checkout with changed tracked files'
}

/**
 * A step's own limit, cut to what is left before whatever runs this job stops it
 * (MIRA_HEAVY_DEADLINE), less a minute in which to save the result.
 */
export function withinDeadline(timeoutS, env = process.env, nowS = Date.now() / 1000) {
  const deadline = String(env.MIRA_HEAVY_DEADLINE ?? '').trim()
  if (!/^\d+(?:\.\d+)?$/.test(deadline)) return timeoutS
  return Math.min(timeoutS, Math.floor(Number(deadline) - nowS) - 60)
}

/**
 * The settings that make a run something other than the tier as written: fewer switch levels, or
 * a probe pointed at one level, backend or planet, or a frame cost run with other parameters or
 * another camera. A pass made that way is never saved and never
 * becomes a receipt: it would stand for checks that did not run.
 */
export function nonDefaultSettings(opts, env = process.env) {
  return [
    ...(String(opts.switchLevels || '3') !== '3' ? ['--switch-levels'] : []),
    ...['MIRA_PROBE_GFX', 'MIRA_PROBE_PLANET', 'MIRA_PROBE_BACKENDS', 'MIRA_PROBE_DROP', 'MIRA_PROBE_SECOND', 'MIRA_PROBE_AUTO', 'MIRA_FRAME_COST_PARAMS', 'MIRA_FRAME_COST_SKY'].filter((name) => String(env[name] ?? '') !== ''),
  ]
}

/**
 * The function that saves a stopped run's passes. Before every save it looks at the checkout
 * again: once a tracked file has changed, or the commit has moved, nothing more is saved, because
 * the pass just made cannot be said to come from the checkout the file names.
 */
export function progressSaver({ path, head, tools, state = () => checkoutState(REPO_ROOT), log = console.log }) {
  let saving = true
  return (passed) => {
    if (!saving) return
    const now = state()
    if (!now.unmodified || now.commit !== tools.commit) {
      saving = false
      log('The checkout changed while the checks ran: nothing more is saved for a later run.')
      return
    }
    writeReceipt(path, { ...head, savedAt: new Date().toISOString(), checks: passed.filter((c) => c.name !== 'browser-core') })
  }
}

/** One line when something under a summary says LOOK, so it is read before a promotion and not after it. */
export function lookLine(report) {
  // Inside a promotion, which goes on in the same second, "before promoting" would be untrue.
  // release.sh sets MIRA_TIER_PROMOTING when it runs the tier inside one.
  const lead = report.promoting || process.env.MIRA_TIER_PROMOTING === '1' ? 'READ THIS' : 'READ BEFORE PROMOTING'
  const looks = (report.reports ?? []).filter((r) => !r.ok).map((r) => r.name)
  for (const c of report.checks ?? []) for (const [, part] of (c.report ?? '').matchAll(/(\w[\w ]*), report only: LOOK AT THIS/g)) looks.push(`${c.name} (${part})`)
  return looks.length ? `${lead}: ${looks.length} report line${looks.length > 1 ? 's say' : ' says'} LOOK (${looks.join(', ')}).` : ''
}

/**
 * Parse `tools/cave-drive-report.ts`: one table row per swept world, and the sum of its
 * "Stopped short" column. A report, never a check: it has no bearing on whether the tier passed.
 */
export function parseCaveDriveReport(output, exitCode, before = null) {
  const rowsOf = (text) => stripAnsi(text).split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .filter((cells) => cells.length === 8 && /^[a-z]+ \d+$/.test(cells[1]) && /^\d+$/.test(cells[5]))
  const rows = rowsOf(output)
  if (!rows.length) return { ok: false, counted: 'no world rows', reason: `the report printed no table (exit ${exitCode})` }
  const drives = rows.reduce((sum, cells) => sum + Number(cells[4]), 0)
  const stopped = rows.reduce((sum, cells) => sum + Number(cells[5]), 0)
  // Larger bases took caves from seven worlds in 104, and every mouth that was left could still be driven into (#542).
  const had = new Map(rowsOf(before?.output ?? '').map((cells) => [cells[1], Number(cells[3])]))
  const fewer = rows.filter((cells) => Number(cells[3]) < (had.get(cells[1]) ?? 0)).map((cells) => `${cells[1]} ${cells[3]}, was ${had.get(cells[1])}`)
  return {
    ok: stopped === 0 && !fewer.length,
    counted: `${rows.length} worlds, ${drives} drives, ${stopped} stopped short${fewer.length ? `, fewer cave mouths than ${before.commit.slice(0, 9)}: ${fewer.join('; ')}` : ''}`,
  }
}

/** Format a human-readable summary listing every check and its counted result lines. */
export function formatSummary(report) {
  const passedCount = report.checks.filter((c) => c.ok).length
  const totalCount = report.checks.length
  const head = `TIER SUMMARY (${report.tier}): ${report.passed ? 'PASS' : 'FAIL'} (${passedCount}/${totalCount} checks` +
    `${report.timeoutS !== undefined ? `, heavy timeout ${report.timeoutS} s` : ''}` +
    `${report.fromReceipt ? `, receipt ${report.id}` : ''})`
  const rows = report.checks.map((c) => {
    const status = c.ok ? 'PASS' : 'FAIL'
    const dur = c.durationS !== undefined ? ` (${c.durationS.toFixed(1)} s)` : ''
    const detail = c.reason ? `  [${c.reason}]` : ''
    return `  ${status.padEnd(5)} ${c.name.padEnd(22)} ${c.counted}${dur}${c.resumed ? ' (passed in an earlier run, kept)' : ''}${detail}${c.report ? `\n        ${c.report}` : ''}`
  })
  // Reports ride along with the tier and never decide it (ops/RELEASE.md).
  const look = lookLine(report)
  return [head, ...ranByRows(report), ...rows, ...(report.reports ?? []).map(formatReportRow), ...(look ? [look] : [])].join('\n')
}

/** Who ran the checks, under a summary's head: the checkout, and each browser build any check names. */
function ranByRows(report) {
  if (!report.ranBy) return []
  const builds = new Set()
  for (const c of report.checks) for (const build of Object.values(c.ranBy?.browsers ?? {})) builds.add(build)
  const { toolsCommit = '', unmodified, host, toolsUnmodified } = report.ranBy
  return [
    `  ran by checkout ${String(toolsCommit).slice(0, 9) || '?'} (${unmodified ? 'unmodified' : 'CHANGED TRACKED FILES'})${host ? ` on ${host}` : ''}; browsers: ${[...builds].join(', ') || 'none recorded'}`,
    ...(toolsUnmodified === false ? ['  the tools came from a checkout with changed tracked files; the checks ran in a clean checkout of the commit'] : []),
    ...browserNotes(report.checks).map((note) => `  SUBSTITUTED BROWSER: ${note}`),
  ]
}

/** One sentence for each browser, in any check, that is not what the check asked for. */
export function browserNotes(checks) {
  const notes = new Set()
  for (const c of checks) {
    for (const [name, build] of Object.entries(c.ranBy?.browsers ?? {})) {
      const note = substitutedBrowserNote(name, build)
      if (note) notes.add(note)
    }
  }
  return [...notes]
}

/** One report's line under a tier summary: NOTE when it is clean, LOOK when somebody should read it. */
export function formatReportRow(r) {
  const dur = r.durationS !== undefined ? ` (${r.durationS.toFixed(1)} s)` : ''
  const kept = r.kept ? `  [measured ${r.measuredAt ?? 'at an unrecorded time'} on ${r.host ?? 'an unrecorded machine'}, in an earlier run that was stopped]` : ''
  return `  ${(r.ok ? 'NOTE' : 'LOOK').padEnd(5)} ${r.name.padEnd(22)} ${r.counted}${dur}${r.reason ? `  [${r.reason}]` : ''}${kept}${r.from ? `  [${r.from}]` : ''}  (report only)`
}

// --- Process execution & frozen-copy helpers ------------------------------------------------

const activeChildren = new Set()
let cleanupRegistered = false
function registerCleanup() {
  if (cleanupRegistered) return
  cleanupRegistered = true
  const killChildren = () => {
    for (const child of activeChildren) {
      try { process.kill(-child.pid, 'SIGTERM') } catch { /* exited */ }
    }
  }
  process.on('exit', killChildren)
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { killChildren(); process.exit(sig === 'SIGINT' ? 130 : 143) })
  }
}

export function runCommand(cmd, args, { cwd = REPO_ROOT, env = {}, stream = false, timeoutMs = 0 } = {}) {
  registerCleanup()
  return new Promise((done) => {
    const t0 = Date.now()
    const stdout = [], stderr = []
    const childEnv = { ...process.env, ...env }
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete childEnv[k]
    const child = spawn(cmd, args, {
      cwd,
      env: childEnv,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    activeChildren.add(child)
    // With a limit, stop only this child's process group (it was started detached, so it leads one).
    let timedOut = false, hardStop
    const softStop = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true
      try { process.kill(-child.pid, 'SIGTERM') } catch { /* exited */ }
      hardStop = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* exited */ } }, 5000)
    }, timeoutMs) : null
    child.stdout.on('data', (d) => { stdout.push(d); if (stream) process.stdout.write(d) })
    child.stderr.on('data', (d) => { stderr.push(d); if (stream) process.stderr.write(d) })
    child.on('exit', (code, sig) => {
      clearTimeout(softStop); clearTimeout(hardStop)
      activeChildren.delete(child)
      const out = Buffer.concat(stdout).toString('utf8')
      const err = Buffer.concat(stderr).toString('utf8')
      done({
        exitCode: code ?? (sig ? 128 : 1),
        stdout: out,
        stderr: err,
        output: `${out}\n${err}`,
        durationS: (Date.now() - t0) / 1000,
        timedOut,
      })
    })
  })
}

const freePort = () => new Promise((ok, fail) => {
  const s = createServer()
  s.once('error', fail)
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => ok(port))
  })
})

async function waitHttp(url, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) })
      return
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function readBrowserCore(repoDir) {
  const list = JSON.parse(readFileSync(join(repoDir, 'ops/browser-core.json'), 'utf8'))
  if (!Array.isArray(list) || !list.length) throw new Error('ops/browser-core.json is empty or invalid')
  return list
}

function gitHeadTree(repoDir = REPO_ROOT) {
  const r = spawnSync('git', ['-C', repoDir, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

function gitHeadCommit(repoDir = REPO_ROOT) {
  const r = spawnSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

function detectChangedBranchTests(repoDir = REPO_ROOT) {
  const diff = spawnSync('git', ['-C', repoDir, 'diff', '--name-only', 'main...HEAD'], { encoding: 'utf8' })
  const status = spawnSync('git', ['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' })
  const candidates = new Set()
  if (diff.status === 0) {
    for (const line of diff.stdout.split('\n')) if (line.trim()) candidates.add(line.trim())
  }
  if (status.status === 0) {
    for (const line of status.stdout.split('\n')) {
      const file = line.slice(3).trim()
      if (file) candidates.add(file)
    }
  }
  const vitestTests = [], toolTests = []
  for (const file of candidates) {
    if (!existsSync(join(repoDir, file))) continue
    if (/^tests\/.*\.test\.(?:ts|js|mts|mjs)$/.test(file)) vitestTests.push(file)
    else if (/^tools\/.*\.test\.(?:mjs|js)$/.test(file)) toolTests.push(file)
  }
  return { vitestTests: vitestTests.sort(), toolTests: toolTests.sort() }
}

/** A checkout's commit and the tracked files that differ from it. Untracked files do not count. */
export function checkoutState(dir = REPO_ROOT) {
  const head = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  const status = spawnSync('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  if (head.status !== 0 || status.status !== 0) return { commit: '', unmodified: false, changed: ['(git could not read this checkout)'] }
  const changed = status.stdout.split('\n').filter(Boolean).map((line) => line.slice(3))
  return { commit: head.stdout.trim(), unmodified: changed.length === 0, changed }
}

/** Ask each named browser what it is (tools/lib/browser-build.mjs). Throws when one cannot start. */
function probeBrowsers(names) {
  if (!names.length) return {}
  const r = spawnSync(process.execPath, [join(REPO_ROOT, 'tools/lib/browser-build.mjs'), ...names], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 })
  if (r.status !== 0) {
    const why = String(r.stderr || r.error?.message || '').trim().split('\n').at(-1)
    throw new Error(`could not start ${names.join(' and ')} to read its build, so nothing could say what ran the checks: ${why}`)
  }
  return JSON.parse(r.stdout)
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

/**
 * Run `fn(dir)` in a checkout of `commit`: this one when it is at that commit (and, with `clean`,
 * has no changed tracked files), otherwise a temporary detached worktree that is removed after.
 * The git calls are synchronous: while one runs, no timer in this process can fire, so each
 * carries its own limit. A tier stopped part way through leaves its checkout registered with its
 * folder gone; prune clears such entries (and only those) before a new one is added.
 */
async function inCheckoutOf(commit, label, fn, { clean = false } = {}) {
  if (!commit || (gitHeadCommit(REPO_ROOT) === commit && (!clean || checkoutState(REPO_ROOT).unmodified))) return fn(REPO_ROOT)
  spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'prune'], { stdio: 'ignore', timeout: GIT_STEP_TIMEOUT_MS })
  const wtRoot = mkdtempSync(`${tmpdir()}/mira-tier-${label}-`)
  const wtDir = join(wtRoot, 'checkout')
  try {
    const add = spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'add', '--detach', wtDir, commit], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
    if (add.error) throw new Error(`git worktree add did not finish for ${commit}: ${add.error.message}`)
    if (add.status !== 0) throw new Error(`git worktree add failed for ${commit}: ${add.stderr}`)
    symlinkSync(join(REPO_ROOT, 'node_modules'), join(wtDir, 'node_modules'))
    return await fn(wtDir)
  } finally {
    spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'remove', '--force', wtDir], { stdio: 'ignore', timeout: GIT_STEP_TIMEOUT_MS })
    rmSync(wtRoot, { recursive: true, force: true })
  }
}

/**
 * The ten core browser checks, from source at `commit`, in a checkout with no changed tracked
 * files. Returns the counts, the browsers each script starts, and the state of the checkout once
 * the checks have run: a runner that edits the check files shows up there.
 */
async function runBrowserCoreForCommit(commit, label, timeoutMs = 0) {
  return inCheckoutOf(commit, `wt-${label}`, async (dir) => {
    const expectedNames = readBrowserCore(dir)
    const scripts = Object.fromEntries(expectedNames.map((n) => [n, browsersOfScript(readFileSync(join(dir, 'tests/ui', `${n}.mjs`), 'utf8'))]))
    const res = await runCommand(process.execPath, ['tools/browser-checks.mjs'], { cwd: dir, timeoutMs })
    const parsed = parseBrowserChecks(res.output, res.exitCode, { expectedNames })
    if (res.timedOut) parsed.reason = `stopped at its ${Math.round(timeoutMs / 1000)} s limit; ${parsed.reason ?? ''}`.replace(/; $/, '')
    return { expectedNames, scripts, parsed, durationS: res.durationS, output: res.output, checkout: checkoutState(dir) }
  }, { clean: true })
}

async function runWithStable(frozenDir, fn) {
  const app = await serveStable({ dir: frozenDir, port: 0 })
  try {
    const port = app.server.address().port
    return await fn({ port, url: `http://127.0.0.1:${port}/`, target: `http://127.0.0.1:${port}` })
  } finally {
    await app.close().catch(() => {})
  }
}

async function runWithLatencyProxy(target, fn, { rtt = 150, jitter = 30 } = {}) {
  registerCleanup()
  const proxyPort = await freePort()
  const proxy = spawn(process.execPath, [
    join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs'),
    join(REPO_ROOT, 'server/latency-proxy.ts'),
    '--listen', String(proxyPort),
    '--target', target,
    '--rtt', String(rtt),
    '--jitter', String(jitter),
  ], { cwd: REPO_ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  activeChildren.add(proxy)
  const logs = []
  proxy.stdout.on('data', (d) => logs.push(d))
  proxy.stderr.on('data', (d) => logs.push(d))
  try {
    await waitHttp(`http://127.0.0.1:${proxyPort}/`, 20000)
    return await fn({ proxyPort, proxyUrl: `http://127.0.0.1:${proxyPort}/` })
  } catch (err) {
    const tail = Buffer.concat(logs).toString('utf8').slice(-800)
    throw new Error(`${err.message}${tail ? `\nProxy log:\n${tail}` : ''}`)
  } finally {
    activeChildren.delete(proxy)
    try { process.kill(-proxy.pid, 'SIGTERM') } catch { /* gone */ }
  }
}

/**
 * The cave driving report for a promotion (#1050). The sweep is minutes of physics on every core it can
 * get, and the owner ruled on 24 December 2026 that nothing heavy runs on the release Mac. So the
 * promotion reads the report Nexus made of the exact commit (tools/nexus/nexus-cave.sh) and runs
 * nothing here. With no report it prints the lines that produce one and the tier says LOOK: a report
 * never stops a promotion, and somebody reads its line before promoting. It runs on this Mac only
 * when MIRA_CAVE_REPORT_ON_MAC names a reason.
 */
async function caveDriveReportFor(commit, frozenId, timeoutMs, given = '') {
  const onMac = (process.env.MIRA_CAVE_REPORT_ON_MAC || '').trim()
  if (onMac) {
    console.log(`   WARNING: the cave driving report runs on this Mac (MIRA_CAVE_REPORT_ON_MAC=${onMac}). The rule is Nexus (#1050).`)
    return runCaveDriveReportForCommit(commit, frozenId, timeoutMs)
  }
  const of = commit || gitHeadCommit(REPO_ROOT)
  const path = given || process.env.MIRA_NEXUS_CAVE_REPORT || nexusCaveReportPath(of)
  if (!existsSync(path)) {
    console.log(`   No Nexus cave driving report for ${of} at ${path}. To get one:\n${nexusCaveHowTo(of, path)}`)
    throw new Error(`no Nexus report for ${of.slice(0, 9)} at ${path}: queue it with the lines above`)
  }
  const tree = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', `${of}^{tree}`], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  return { ...readNexusCaveReport(JSON.parse(readFileSync(path, 'utf8')), { commit: of, tree: tree.status === 0 ? tree.stdout.trim() : '' }), before: lastCaveReport(of) }
}

/**
 * Run the cave drive sweep (tools/cave-drive-report.ts) from the frozen release's own commit.
 * It drives the source, not the built copy, so it needs that commit checked out.
 */
async function runCaveDriveReportForCommit(commit, frozenId, timeoutMs) {
  return inCheckoutOf(commit, `cave-${frozenId}`, (dir) => runCommand('npx', ['tsx', 'tools/cave-drive-report.ts'], { cwd: dir, timeoutMs }))
}

/** Limit on each synchronous git step of a temporary checkout (ms). */
const GIT_STEP_TIMEOUT_MS = 60_000

/**
 * Seconds the cave drive report may take before it is stopped and reported as unfinished. The
 * 14 world sweep took about 190 s on Nexus when it was a blocking test (#933).
 */
export const CAVE_REPORT_TIMEOUT_S = 900

/**
 * Seconds the ten core browser checks may take in all. Their median inside the tier was 561 s over
 * the same eleven promotions; each file has its own 600 s limit in tools/browser-checks.mjs.
 */
export const BROWSER_CORE_TIMEOUT_S = 2400

/** Seconds the long sweeps may take in all. Their seven files summed to about 180 s on 24 December 2026. */
export const SWEEPS_TIMEOUT_S = 1800

/**
 * Run one report and turn whatever happens into one report entry. It never throws and never waits
 * past `timeoutS`: a report that throws is "did not run", one that is stopped at its limit or never
 * returns is "did not finish", and both read as LOOK. `parse` turns the finished command into the
 * entry's verdict and count.
 */
async function runReportEntry(name, run, parse, timeoutS, graceMs = 10_000) {
  const t0 = Date.now()
  let timer
  // The command has its own limit and stops its process. This second limit, `graceMs` later,
  // covers a run whose promise never settles. It cannot cover a synchronous step that hangs,
  // because no timer fires while one runs: the checkout's git steps carry their own limits.
  const limit = new Promise((done) => { timer = setTimeout(() => done({ timedOut: true }), timeoutS * 1000 + graceMs) })
  try {
    const res = await Promise.race([Promise.resolve().then(() => run(timeoutS * 1000)), limit])
    if (res?.timedOut) {
      return { name, ok: false, counted: 'did not finish', reason: `stopped at its ${timeoutS} s limit`, durationS: (Date.now() - t0) / 1000 }
    }
    return { name, ...parse(res), durationS: res.durationS, output: res.output, ...(res.from ? { from: res.from } : {}) }
  } catch (error) {
    return { name, ok: false, counted: 'did not run', reason: String(error?.message ?? error) }
  } finally {
    clearTimeout(timer)
  }
}

/** The cave drive sweep as a report entry (see runReportEntry). */
export async function runCaveDriveReport(run, timeoutS = CAVE_REPORT_TIMEOUT_S, graceMs = 10_000) {
  return runReportEntry('cave-drive-report', run, (res) => parseCaveDriveReport(res.output, res.exitCode, res.before), timeoutS, graceMs)
}

/**
 * One run of tools/quality-frame-cost.mjs, split into its two halves (#1103).
 *
 *   check    The error verdict, a required check. The tool exits non-zero on an uncaught page
 *            error or a WebGL error at any level, so it passed when the tool ended well, drew
 *            all six levels on both backends and reported no GL error on the change to one. Nothing else in the tier covers Low or Ultra.
 *   timings  The table, a report that never fails anything. A table with a metric that is not a
 *            number, or taken while the one-minute load was above the machine's core count, is
 *            not a measurement (AGENTS.md, Size the work to the machine): it reads LOOK and
 *            carries no table, while the error verdict of the same run stands.
 *   markdown The table for the release notes, when it is a measurement.
 */
export function splitFrameCost(stdout, exitCode, { loadBefore, loadAfter, cores, output = '', measuredAt = new Date().toISOString(), host = hostname() }) {
  const p = parseQualityFrameCost(stdout, exitCode)
  const drawn = p.totalRows === 12 && p.webgpuRows === 6 && p.webglRows === 6
  // The tool reads a WebGL error left by the change to a level, prints this line and still ends
  // with 0. That change is where a level's materials are built, so the line fails the check.
  const onChange = String(output).split('\n').filter((line) => /GL error present before sampling/.test(line))
  const clean = exitCode === 0 && drawn && !onChange.length
  const check = {
    ok: clean,
    counted: `${p.totalRows}/12 levels drawn, ${clean ? 'no' : 'with a'} page or GL error${clean ? '' : ' or an unfinished run'}`,
    ...(clean ? {} : { reason: [
      exitCode !== 0 ? `exit ${exitCode}` : '',
      drawn ? '' : `expected 6 WebGPU and 6 WebGL 2 rows, saw ${p.webgpuRows} and ${p.webglRows}`,
      onChange.length ? `${onChange.length} GL error${onChange.length > 1 ? 's' : ''} on the change to a level (${onChange[0].trim()})` : '',
    ].filter(Boolean).join('; ') }),
  }
  const timings = { name: 'frame-cost-timings', ok: false, counted: p.counted, measuredAt, host, load: { before: Number(loadBefore.toFixed(1)), after: Number(loadAfter.toFixed(1)), cores } }
  if (!clean) return { check, timings: { ...timings, counted: 'no table', reason: 'the tool did not finish cleanly' }, markdown: '' }
  if (!p.ok) return { check, timings: { ...timings, reason: p.reason }, markdown: '' }
  if (Math.max(loadBefore, loadAfter) > cores) {
    return { check, timings: { ...timings, reason: `unmeasured: the one-minute load was ${loadBefore.toFixed(1)} before and ${loadAfter.toFixed(1)} after, above this machine's ${cores} cores` }, markdown: '' }
  }
  return { check, timings: { ...timings, ok: true }, markdown: p.markdown }
}

function writeReceipt(receiptPath, report) {
  mkdirSync(dirname(receiptPath), { recursive: true })
  const tmpReceipt = `${receiptPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
  writeFileSync(tmpReceipt, JSON.stringify(report, null, 2) + '\n')
  renameSync(tmpReceipt, receiptPath)
}

/**
 * The end of the production tier: write the receipt, and only then the reports.
 *
 * The order is the point. The receipt is what lets a promotion reuse a passed tier; a report that
 * is slow, stopped or broken must not cost it, or every required check reruns from zero. So the
 * receipt is on disk before a report is added, and is rewritten with `reports` as each one
 * arrives. Nothing a report does changes the exit code. `savedReports` were made earlier and are
 * only read here (the frame cost timings, the long sweeps); `runReport` runs the cave drive sweep.
 * `frameCostTable` is the measured table, saved beside the receipt as <receipt>.frame-cost.md
 * for the release notes; an empty one takes an older table away. With the receipt written, the
 * stopped-run progress file has done its work and is removed.
 */
export async function finishProductionTier({ report, receiptPath = null, progressPath = null, savedReports = [], frameCostTable = null, runReport = null, reportTimeoutS = CAVE_REPORT_TIMEOUT_S, log = console.log }) {
  log('\n' + formatSummary(report))
  if (receiptPath) {
    writeReceipt(receiptPath, report)
    if (progressPath) rmSync(progressPath, { force: true })
    log(`Receipt written: ${receiptPath}`)
    if (frameCostTable !== null) {
      const file = `${receiptPath}.frame-cost.md`
      try {
        if (frameCostTable) writeFileSync(file, frameCostTable + '\n')
        else rmSync(file, { force: true })
      } catch (error) { log(`The frame cost table could not be saved: ${error?.message ?? error}`) }
    }
  }
  const add = ({ output, ...entry }) => {
    report.reports = [...(report.reports ?? []), entry]
    log(formatReportRow(entry))
    if (!entry.ok && output) printFailureTail(entry.name, output)
    if (receiptPath) {
      try { writeReceipt(receiptPath, report) } catch (error) { log(`The report could not be added to the receipt, which stands as written: ${error?.message ?? error}`) }
    }
  }
  for (const entry of savedReports) add(entry)
  if (runReport) {
    log(`-- cave-drive-report (report only, limit ${reportTimeoutS} s)`)
    add(await runCaveDriveReport(runReport, reportTimeoutS))
  }
  const look = lookLine(report)
  if (look) log(look)
  return report.passed ? 0 : 1
}

// --- Tier runners ---------------------------------------------------------------------------

/** Preserve Vitest's failed test names even when their details run past the tail. */
export function failureExcerpt(output) {
  const lines = stripAnsi(output).split('\n').map((l) => l.trimEnd()).filter(Boolean)
  const tailLength = 20
  const earlierFailures = lines.slice(0, -tailLength).filter(line => /^\s*FAIL\s+\S/.test(line))
  return [...earlierFailures, ...lines.slice(-tailLength)]
}

function printFailureTail(name, output) {
  const lines = failureExcerpt(output)
  if (!lines.length) return
  console.error(`--- ${name} output tail ---`)
  for (const line of lines) console.error(`  ${line}`)
}

async function runBranchTier(opts) {
  const timeout = resolveTierTimeout('branch', process.env, { allowShortTimeout: opts.allowShortTimeout })
  if (!timeout.ok) { console.error(timeout.reason); return 2 }
  process.env.MIRA_HEAVY_TIMEOUT_S = String(timeout.timeoutS)

  const checks = []
  const tc = await runCommand('npm', ['run', 'typecheck'])
  const tcParsed = parseTypecheck(tc.output, tc.exitCode)
  checks.push({ name: 'typecheck', ...tcParsed, durationS: tc.durationS })
  if (!tcParsed.ok) printFailureTail('typecheck', tc.output)

  const detected = detectChangedBranchTests(REPO_ROOT)
  const vitestTargets = opts.tests.length ? opts.tests : detected.vitestTests
  if (vitestTargets.length) {
    const vt = await runCommand('npx', ['vitest', 'run', ...vitestTargets])
    const vtParsed = parseVitest(vt.output, vt.exitCode, { minFiles: vitestTargets.length, minTests: 1 })
    checks.push({ name: 'unit-tests', ...vtParsed, durationS: vt.durationS })
    if (!vtParsed.ok) printFailureTail('unit-tests', vt.output)
  } else {
    checks.push({ name: 'unit-tests', ok: true, counted: '0 targeted files (pass --tests <path>)' })
  }

  if (opts.tools || (!opts.tests.length && detected.toolTests.length)) {
    if (opts.tools) {
      const tt = await runCommand('npm', ['run', 'test:tools'])
      const ttParsed = parseToolTests(tt.output, tt.exitCode)
      checks.push({ name: 'tool-tests', ...ttParsed, durationS: tt.durationS })
      if (!ttParsed.ok) printFailureTail('tool-tests', tt.output)
    } else {
      const nt = await runCommand(process.execPath, ['--test', ...detected.toolTests])
      const passes = [...stripAnsi(nt.output).matchAll(/^✔\s+/gm)].length
      const fails = [...stripAnsi(nt.output).matchAll(/^✖\s+/gm)].length
      const ok = nt.exitCode === 0 && fails === 0 && passes > 0
      checks.push({
        name: 'tool-tests',
        ok,
        counted: `${passes} node tests (${fails} fails)`,
        durationS: nt.durationS,
        ...(ok ? {} : { reason: `exit ${nt.exitCode}, fails=${fails}` }),
      })
      if (!ok) printFailureTail('tool-tests', nt.output)
    }
  }

  const report = { tier: 'branch', timeoutS: timeout.timeoutS, passed: checks.every((c) => c.ok), checks }
  console.log(formatSummary(report))
  console.log('Manual check: review frames at phone and desktop size.')
  return report.passed ? 0 : 1
}

async function runBetaTier(opts) {
  const timeout = resolveTierTimeout('beta', process.env, { allowShortTimeout: opts.allowShortTimeout })
  if (!timeout.ok) { console.error(timeout.reason); return 2 }
  process.env.MIRA_HEAVY_TIMEOUT_S = String(timeout.timeoutS)

  const checks = []
  const runStep = async (name, cmd, args, parse, runOpts = {}) => {
    console.log(`-- ${name}: ${cmd} ${args.join(' ')}`)
    const res = await runCommand(cmd, args, runOpts)
    const parsed = parse(res.output, res.exitCode)
    const entry = { name, ...parsed, durationS: res.durationS }
    checks.push(entry)
    console.log(`   ${entry.ok ? 'PASS' : 'FAIL'} ${name}: ${entry.counted}${entry.reason ? ` (${entry.reason})` : ''}`)
    if (!entry.ok) printFailureTail(name, res.output)
    return entry.ok
  }

  const keepGoing = opts.keepGoing
  const releaseWorkers = process.env.MIRA_RELEASE_VITEST_WORKERS || (process.env.MIRA_HEAVY_RELEASE ? '6' : undefined)
  const cleanTierEnv = {
    env: {
      MIRA_RELEASE_VERSION: undefined,
      SYN3H_RELEASE_VERSION: undefined, // rename-keep
      ...(releaseWorkers ? { VITEST_MAX_WORKERS: releaseWorkers, VITEST_MAX_THREADS: releaseWorkers, VITEST_MAX_FORKS: releaseWorkers } : {}),
    },
  }
  let ok
  let nexus = ''
  const onMac = (process.env.MIRA_BETA_SUITE_ON_MAC || '').trim()
  if (onMac) {
    // The one way left to run the suite here: Nexus is down and the owner or the coordinator said to go on.
    console.log(`WARNING: MIRA_BETA_SUITE_ON_MAC="${onMac}": running the beta suite on this machine, which the owner asked us not to do (#1050).`)
    ok = await runStep('typecheck', 'npm', ['run', 'typecheck'], parseTypecheck, cleanTierEnv)
    if (ok || keepGoing) ok = (await runStep('unit-suite', 'npx', ['vitest', 'run'], parseVitest, cleanTierEnv)) && ok
    if (ok || keepGoing) ok = (await runStep('tool-tests', 'npm', ['run', 'test:tools'], parseToolTests, cleanTierEnv)) && ok
  } else {
    const commit = gitHeadCommit()
    const tree = gitHeadTree()
    const path = opts.nexusResult || process.env.MIRA_NEXUS_SUITE_RESULT || nexusSuiteResultPath(commit)
    let result = null
    try { result = JSON.parse(readFileSync(path, 'utf8')) } catch { /* reported below */ }
    if (!commit || !tree || !result) {
      console.error(`NO NEXUS SUITE RESULT for ${commit || 'this commit'} at ${path}.\nA beta does not run its unit suite on this machine (#1050). Get a pass for this exact commit:\n${nexusSuiteHowTo(commit, path)}`)
      return 1
    }
    const checked = checkNexusSuite(result, { commit, tree })
    for (const c of checked.checks) {
      checks.push(c)
      console.log(`   ${c.ok ? 'PASS' : 'FAIL'} ${c.name}: ${c.counted}${c.reason ? ` (${c.reason})` : ''}  [Nexus]`)
    }
    if (!checked.passed) {
      console.error(`THE NEXUS SUITE RESULT at ${path} is not a pass for ${commit}:\n  ${checked.problems.join('\n  ')}\nFix it and run the suite again:\n${nexusSuiteHowTo(commit, path)}`)
      if (!checks.length) return 1
    }
    ok = checked.passed
    // The result's own commit, which is not this one when the result is refused.
    nexus = `Nexus suite of ${String(result.commit ?? '?').slice(0, 9)}, finished ${result.finished ?? '?'}, ${result.wallS ?? '?'} s, load ${Number(result.load ?? 0).toFixed(0)} on ${result.cores ?? '?'} cores, job ${result.queueJob || '?'}`
    console.log(`-- ${nexus}`)
    // One line for the release record: which Nexus job proved this commit, and its counts.
    console.log(`NEXUS SUITE ${ok ? 'PASS' : 'FAIL'} ${commit} job ${result.queueJob || '?'}: ${checked.checks.map((c) => `${c.name} ${c.counted}`).join('; ')}`)
    if (!ok && !keepGoing) {
      console.log('\n' + formatSummary({ tier: 'beta', timeoutS: timeout.timeoutS, passed: false, checks }))
      return 1
    }
  }

  for (let i = 0; i < opts.extra.length && (ok || keepGoing); i++) {
    const extraCmd = opts.extra[i]
    const label = opts.extra.length === 1 ? 'extra-check' : `extra-check-${i + 1}`
    ok = (await runStep(label, '/bin/sh', ['-eu', '-c', extraCmd], (out, code) => {
      const clean = stripAnsi(out)
      const passes = [...clean.matchAll(/^PASS\s+/gm)].length
      const fails = [...clean.matchAll(/^FAIL\s+/gm)].length
      const stepOk = code === 0 && fails === 0
      const counted = passes || fails ? `${passes} PASS, ${fails} FAIL` : `exit ${code}`
      return { ok: stepOk, counted, ...(stepOk ? {} : { reason: fails ? `${fails} FAIL lines` : `exit ${code}` }) }
    })) && ok
  }

  const report = { tier: 'beta', timeoutS: timeout.timeoutS, passed: Boolean(ok) && checks.every((c) => c.ok), checks }
  console.log('\n' + formatSummary(report))
  return report.passed ? 0 : 1
}

async function runProductionTier(opts) {
  // Reading a receipt takes seconds, so the 5,400 s minimum is for a run of the checks only.
  const timeout = resolveTierTimeout('production', process.env, { allowShortTimeout: opts.allowShortTimeout || opts.requireReceipt })
  if (!timeout.ok) { console.error(timeout.reason); return 2 }
  process.env.MIRA_HEAVY_TIMEOUT_S = String(timeout.timeoutS)

  if (!opts.frozen) { console.error('production tier requires --frozen <dir>'); return 2 }
  if (opts.requireReceipt && opts.force) { console.error('--force discards the receipt and --require-receipt only reads it: nothing to do. Make a new receipt on the M5 (ops/RELEASE.md).'); return 2 }
  const frozenDir = resolve(opts.frozen)
  const buildJsonPath = join(frozenDir, 'dist/build.json')
  if (!existsSync(buildJsonPath)) { console.error(`missing ${buildJsonPath}`); return 2 }
  const buildInfo = JSON.parse(readFileSync(buildJsonPath, 'utf8'))
  const id = buildInfo.id ?? ''
  const version = buildInfo.version ?? ''
  const commit = buildInfo.commit ?? ''
  const fingerprint = opts.fingerprint || ''
  const expectedBrowserChecks = readBrowserCore(REPO_ROOT).length
  const receiptPath = opts.receipt ? resolve(opts.receipt) : ''
  const progressPath = receiptPath ? `${receiptPath}.progress` : ''
  const full = !opts.only.length
  // What this run tests, read from the copy itself before the first check.
  const content = hashFrozenCopy(frozenDir)
  // The long sweeps of this exact build, as they stand now, in the one line a promotion prints.
  // Asked the same way whether the tier reads a receipt or runs the checks (#1103, review).
  const promoting = Boolean(opts.requireReceipt) || process.env.MIRA_TIER_PROMOTING === '1'
  const sweepsRequired = process.env.MIRA_SWEEPS_REQUIRED === '1'
  const sweepsFile = opts.sweepsResult ? resolve(opts.sweepsResult) : receiptPath ? sweepsResultPath(dirname(receiptPath), commit) : ''
  // A file that is there and cannot be read is an unreadable result, not a missing one.
  const sweepsSaved = () => (sweepsFile && existsSync(sweepsFile) ? (readJson(sweepsFile) ?? {}) : null)
  const sweepsNow = (receiptEntry) => sweepsVerdict(currentSweeps({
    receiptEntry,
    fileResult: sweepsSaved(),
    commit, present: sweepsPresentAt(commit), path: sweepsFile || '<file>',
  }), { required: sweepsRequired, promoting })

  if (receiptPath && !opts.force && full && existsSync(receiptPath)) {
    const saved = readJson(receiptPath)
    let check = validateProductionReceipt(saved, { id, fingerprint, expectedBrowserChecks, content })
    const madeBy = check.valid ? receiptTools(saved) : null
    if (madeBy && !madeBy.ok) check = { valid: false, reason: madeBy.reason }
    if (check.valid) {
      console.log(formatSummary({ ...saved, fromReceipt: true, promoting: opts.requireReceipt }))
      if (madeBy.look) console.log(`${madeBy.look}\n${opts.requireReceipt ? 'READ THIS' : 'READ BEFORE PROMOTING'}: the line above.`)
      // The result beside the receipt when there is one (the sweeps may have finished after the
      // receipt was made), else the receipt's own entry when that is a real pass.
      const verdict = sweepsNow((saved.reports ?? []).find((r) => r.name === 'long-sweeps'))
      console.log(verdict.line)
      return verdict.refuse ? 1 : 0
    }
    console.log(`Receipt ${receiptPath} is not reused: ${saved ? check.reason : 'it cannot be read'}.${opts.requireReceipt ? '' : ' Running the production tier...'}`)
  }
  if (opts.requireReceipt) {
    // The owner, 24 December 2026: "Production checks always run on your M5." The release machine
    // reads their receipt and runs none of them.
    console.error(`NO PRODUCTION RECEIPT for ${id} at ${receiptPath || '(no --receipt given)'}.\n` +
      'Production checks run on the M5, never on the release machine. There, with a copy of this frozen build:\n' +
      `  node tools/release-tiers.mjs browser-core --commit ${commit || '<commit>'} --result <tiers>/browser-core-${commit || '<commit>'}.json\n` +
      `  node tools/release-tiers.mjs production --frozen <frozen copy> --fingerprint ${fingerprint || '<fingerprint>'} --receipt <tiers>/${id || '<id>'}.json\n` +
      `Read every LOOK line it prints, then carry ${id || '<id>'}.json (and ${id || '<id>'}.json.frame-cost.md) to ${receiptPath ? dirname(receiptPath) : 'the tiers folder'} here.\n` +
      'MIRA_PRODUCTION_TIER_ON_MAC=<reason> runs them on this machine instead.')
    return 1
  }

  // A promotion that needs the sweeps' pass is refused here, before the first check, not after
  // forty minutes of them.
  if (full && promoting && sweepsRequired) {
    const verdict = sweepsNow()
    if (verdict.refuse) { console.log(`${verdict.line}\nNo check was started.`); return 1 }
  }

  const selected = full ? [...REQUIRED_PRODUCTION_CHECKS] : opts.only
  for (const name of selected) {
    if (!REQUIRED_PRODUCTION_CHECKS.includes(name)) {
      console.error(`unknown production check: ${name}`)
      return 2
    }
  }
  const overrides = nonDefaultSettings(opts)
  if (full && receiptPath && overrides.length) {
    console.error(`This run changes what the checks do (${overrides.join(', ')}). A receipt is written only for the tier as written (#1103): unset them, or run single checks with --only.`)
    return 2
  }

  // What runs the checks: this checkout and the browsers it starts. A receipt is written only
  // from a checkout with no changed tracked files, so that is settled before a check starts.
  const tools = checkoutState(REPO_ROOT)
  if (full && receiptPath && !tools.unmodified) {
    console.error(`This checkout has changed tracked files (${tools.changed.slice(0, 8).join(', ')}${tools.changed.length > 8 ? ', ...' : ''}).\n` +
      'A receipt is written only from an unmodified checkout (#1103): commit or restore them, then run the tier again.\n' +
      'A single check still runs with --only; nothing it finds is saved.')
    return 2
  }
  let builds = {}
  if (selected.some((name) => CHECK_BROWSERS[name])) {
    try { builds = probeBrowsers(['chrome']) } catch (error) { console.error(error.message); return 2 }
  }
  const runner = { toolsCommit: tools.commit, unmodified: tools.unmodified, host: hostname() }
  const ranBy = (name) => ({ ...runner, browsers: Object.fromEntries(CHECK_BROWSERS[name].map((b) => [b, builds[b] ?? ''])) })

  // A stopped run goes on where it stopped: each pass is saved as it happens, and kept by a later
  // run only for this id and fingerprint, this commit of the tools and these browser builds.
  const canSave = Boolean(progressPath && fingerprint && tools.unmodified && !overrides.length)
  if (progressPath && !canSave) {
    console.log(`Passed checks are not saved for a later run: ${!fingerprint ? 'no --fingerprint was given' : overrides.length ? `${overrides.join(', ')} changes what the checks do` : 'this checkout has changed tracked files'}.`)
  }
  if (opts.force && progressPath) rmSync(progressPath, { force: true })
  const earlier = canSave ? reusableChecks(readJson(progressPath), { id, fingerprint, content, ranBy: { ...runner, browsers: builds } }) : new Map()
  const save = canSave
    ? progressSaver({ path: progressPath, head: { tier: 'production', format: RECEIPT_FORMAT, partial: true, id, fingerprint, commit, content }, tools })
    : () => {}

  const switchLevels = (opts.switchLevels || '3').split(',').map((s) => s.trim()).filter(Boolean)
  const expectedSwitches = 2 * switchLevels.length * 12 // 2 backends * levels * (2 rounds * 6 ordered pairs)
  const tmpRunDir = mkdtempSync(`${tmpdir()}/mira-prod-tier-`)

  const record = (name, parsed, durationS, output = '') => {
    const entry = { name, ...parsed, ...(durationS !== undefined ? { durationS } : {}), ...(CHECK_BROWSERS[name] ? { ranBy: ranBy(name) } : {}) }
    console.log(`   ${entry.ok ? 'PASS' : 'FAIL'} ${name}: ${entry.counted}${entry.reason ? ` (${entry.reason})` : ''}`)
    if (!entry.ok && output) printFailureTail(name, output)
    return entry
  }

  const runOne = async (name) => {
    console.log(`-- ${name} (frozen ${id})`)
    if (name === 'browser-core') {
      // Run when the beta was cut, from source at the commit; read here, never run (#1103).
      const resultPath = opts.browserCoreResult ? resolve(opts.browserCoreResult) : receiptPath ? browserCoreResultPath(dirname(receiptPath), commit) : ''
      const entry = record(name, (({ name: _name, ...rest }) => rest)(readBrowserCoreResult(resultPath ? readJson(resultPath) : null, { commit })))
      if (entry.ok) console.log(`   ${entry.report}`)
      else {
        console.error(`   The promotion needs a pass of the core browser checks for exactly this commit${resultPath ? `, at ${resultPath}` : ''}. To get one:\n` +
          `     node tools/release-tiers.mjs browser-core --commit ${commit || '<commit>'} --result ${resultPath || '<file>'}`)
      }
      return entry
    }
    if (name === 'gl-error-probe') {
      const res = await runCommand(process.execPath, ['tools/gl-error-probe.mjs', frozenDir])
      const entry = record(name, parseGlErrorProbe(res.output, res.exitCode), res.durationS, res.output)
      const ultra = await runCommand(process.execPath, ['tools/gl-error-probe.mjs', frozenDir], {
        env: { MIRA_PROBE_GFX: '5', MIRA_PROBE_BACKENDS: 'webgpu', MIRA_PROBE_DROP: '1' },
      })
      const second = await runCommand(process.execPath, ['tools/gl-error-probe.mjs', frozenDir], {
        env: { MIRA_PROBE_GFX: '4', MIRA_PROBE_BACKENDS: 'webgpu', MIRA_PROBE_SECOND: 'archipelago' },
      })
      const auto = await runCommand(process.execPath, ['tools/gl-error-probe.mjs', frozenDir], { env: { MIRA_PROBE_AUTO: '1' } })
      // One report a line, under the check's own line in the summary.
      entry.report = [
        `${describeUltraProbe(ultra.output, ultra.exitCode)} (${ultra.durationS.toFixed(1)} s)`,
        `${describeSecondWorldProbe(second.output, second.exitCode)} (${second.durationS.toFixed(1)} s)`,
        `${describeAutoProbe(auto.output, auto.exitCode)}\n  Took ${auto.durationS.toFixed(1)} s`,
      ].join('\n').replaceAll('\n', '\n        ')
      console.log(`        ${entry.report}`)
      return entry
    }
    if (name === 'quality-frame-cost') {
      // One run, two halves: the error verdict is the check, the timings ride along as a report.
      const loadBefore = loadavg()[0]
      const res = await runCommand(process.execPath, ['tools/quality-frame-cost.mjs', frozenDir])
      const split = splitFrameCost(res.stdout, res.exitCode, { loadBefore, loadAfter: loadavg()[0], cores: availableParallelism(), output: res.output })
      const entry = record(name, split.check, res.durationS, res.output)
      entry.timings = { ...split.timings, ...(split.markdown ? { markdown: split.markdown } : {}) }
      if (!full) console.log(formatReportRow(split.timings))
      return entry
    }
    if (name === 'vehicle-switch-cost') {
      return runWithStable(frozenDir, async ({ url }) => {
        const res = await runCommand(process.execPath, [
          'tools/vehicle-switch-cost.mjs',
          `--levels=${switchLevels.join(',')}`,
          '--backends=webgpu,webgl',
        ], { env: { MIRA_URL: url } })
        return record(name, parseVehicleSwitchCost(res.output, res.exitCode, { expectedSwitches }), res.durationS, res.output)
      })
    }
    if (name === 'latency-smoke') {
      const shotParent = mkdtempSync(join(tmpRunDir, 'shot-'))
      return runWithStable(frozenDir, ({ target }) => runWithLatencyProxy(target, async ({ proxyUrl }) => {
        const res = await runCommand(process.execPath, ['tools/net-smoke.mjs', proxyUrl], {
          env: { MIRA_SHOT_EVIDENCE_DIR: join(shotParent, 'evidence') },
        })
        return record(name, parseNetSmoke(res.output, res.exitCode), res.durationS, res.output)
      }))
    }
    if (name === 'runtime-assets') {
      const assetReport = join(tmpRunDir, 'runtime-assets.json')
      const res = await runCommand(process.execPath, [
        'tools/runtime-assets-check.mjs',
        '--root', frozenDir,
        '--no-build',
        '--out', assetReport,
      ])
      return record(name, parseRuntimeAssets(res.output, res.exitCode), res.durationS, res.output)
    }
    // reconnect-check
    return runWithStable(frozenDir, async ({ target }) => {
      const proxyPort = await freePort()
      const res = await runCommand(process.execPath, ['tools/reconnect-check.mjs'], {
        env: {
          MIRA_RECONNECT_PROXY_PORT: String(proxyPort),
          MIRA_RECONNECT_TARGET: target,
          MIRA_URL: `http://127.0.0.1:${proxyPort}/`,
        },
      })
      return record(name, parseReconnectCheck(res.output, res.exitCode), res.durationS, res.output)
    })
  }

  let checks
  try {
    // --only runs what it names again, whatever passed before, and keeps the other saved passes.
    checks = await runChecksWithResume({ names: selected, kept: full ? earlier : new Map(), alsoSaved: earlier, run: runOne, save, keepGoing: opts.keepGoing })
  } finally {
    rmSync(tmpRunDir, { recursive: true, force: true })
  }

  const passed = checks.length === selected.length && checks.every((c) => c.ok)
  const notes = browserNotes(checks)
  const report = {
    tier: 'production',
    format: RECEIPT_FORMAT,
    id,
    version,
    commit,
    fingerprint,
    content,
    timeoutS: timeout.timeoutS,
    passed,
    passedAt: new Date().toISOString(),
    // What ran the checks. Each check also names its own browsers and their builds.
    ranBy: { ...runner, host: hostname(), ...(notes.length ? { notes } : {}) },
    checks,
    reports: [],
  }
  // The receipt: only for a full passing tier (never --only alone), and only when the checkout is
  // still what it was when the checks began.
  let writeTo = full && passed && receiptPath ? receiptPath : null
  let refused = false
  if (writeTo && hashFrozenCopy(frozenDir).hash !== content.hash) {
    refused = true
    writeTo = null
    console.error(`The frozen copy changed while the checks ran (${describeContentDifference(content, hashFrozenCopy(frozenDir))}): no receipt is written, and the tier does not pass.`)
  }
  if (writeTo) {
    const now = checkoutState(REPO_ROOT)
    if (!now.unmodified || now.commit !== tools.commit) {
      refused = true
      writeTo = null
      console.error(`The checkout changed while the checks ran (${now.commit !== tools.commit ? `now at ${now.commit.slice(0, 9)}` : now.changed.slice(0, 8).join(', ')}): no receipt is written, and the tier does not pass.`)
    }
  }
  // Reports follow a full passing tier, after the receipt is written, and none is part of the
  // verdict: the frame cost timings (from the check's own run, #1103), the long sweeps' saved
  // result, and the cave drive sweep (#720, #933: every vehicle into every cave mouth on 14
  // worlds), which Nexus runs and this reads (#1050). None is reported with --only.
  const withReports = full && passed && !refused
  const envSeconds = (name, fallback) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback)
  const savedReports = []
  let frameCostTable = null
  const frameCost = checks.find((c) => c.name === 'quality-frame-cost')
  if (frameCost?.timings) {
    // The table goes beside the receipt and the verdict on it into the reports; the check keeps neither.
    const { markdown = '', ...timings } = frameCost.timings
    checks[checks.indexOf(frameCost)] = (({ timings: _timings, ...rest }) => rest)(frameCost)
    // Timings kept from a stopped run say so, in the report line and under the table for the notes.
    const kept = Boolean(frameCost.resumed)
    const keptLine = `\n\nMeasured ${timings.measuredAt} on ${timings.host}, in an earlier run of these checks that was stopped.`
    if (withReports) { savedReports.push({ ...timings, ...(kept ? { kept } : {}) }); frameCostTable = markdown && kept ? markdown + keptLine : markdown }
  }
  // The long sweeps ran, or did not, when the beta was cut. Their state is one report line here.
  if (withReports) savedReports.push(readSweepsResult(sweepsSaved(), { commit, present: sweepsPresentAt(commit), path: sweepsFile || '<file>' }))
  const code = await finishProductionTier({
    report,
    receiptPath: writeTo,
    progressPath: writeTo ? progressPath : null,
    savedReports,
    frameCostTable,
    runReport: withReports ? (timeoutMs) => caveDriveReportFor(commit, id || 'frozen', timeoutMs, opts.nexusCave) : null,
    reportTimeoutS: envSeconds('MIRA_CAVE_REPORT_TIMEOUT_S', CAVE_REPORT_TIMEOUT_S),
  })
  if (!full) return code
  // The same line a promotion from a receipt prints, on the path that ran the checks.
  const verdict = sweepsNow()
  console.log(verdict.line)
  return refused || verdict.refuse ? 1 : code
}

/**
 * The ten core browser checks for one commit, saved for the promotion to read (#1103). This is the
 * step that runs when a beta is cut. It runs from source on a dev server, wherever it is started;
 * it does not test the frozen copy. A result is saved only from a checkout with no changed tracked
 * files, and it records the browsers that ran it. Reuse a saved pass only for the same engines.
 */
async function runBrowserCoreCommand(opts) {
  const usage = 'usage: node tools/release-tiers.mjs browser-core --commit <sha> --result <file> [--force]'
  if (!opts.commit || !opts.result) { console.error(usage); return 2 }
  const found = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '-q', '--verify', `${opts.commit}^{commit}`], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  if (found.status !== 0) { console.error(`${opts.commit} is not a commit in this repository`); return 2 }
  const commit = found.stdout.trim()
  const resultPath = resolve(opts.result)
  if (!opts.force) {
    const saved = readBrowserCoreResult(readJson(resultPath), { commit })
    if (saved.ok && Boolean(saved.ranBy.browsers.webkit) === (coreBrowserName() === 'webkit')) {
      console.log(formatSummary({ tier: 'browser-core', passed: true, checks: [saved] }))
      console.log(`Already passed for ${commit}: ${resultPath} (--force runs them again)`)
      return 0
    }
  }
  const askedS = Number(process.env.MIRA_BROWSER_CORE_TIMEOUT_S) > 0 ? Number(process.env.MIRA_BROWSER_CORE_TIMEOUT_S) : BROWSER_CORE_TIMEOUT_S
  const timeoutS = withinDeadline(askedS)
  if (timeoutS < Math.min(askedS, 600)) {
    console.error(`This job is stopped too soon for the core browser checks (${Math.max(0, timeoutS)} s left, MIRA_HEAVY_DEADLINE; one file alone may take 600 s): not started.`)
    return 2
  }
  const tools = checkoutState(REPO_ROOT)
  console.log(`-- browser-core for ${commit} (from source, limit ${timeoutS} s)`)
  const run = await runBrowserCoreForCommit(commit, 'core', timeoutS * 1000)
  let builds = {}, probeFault = ''
  try { builds = probeBrowsers([...new Set(Object.values(run.scripts).flat())].sort()) } catch (error) { probeFault = error.message }
  const check = {
    name: 'browser-core',
    ...run.parsed,
    ...(probeFault ? { ok: false, reason: [run.parsed.reason, probeFault].filter(Boolean).join('; ') } : {}),
    durationS: run.durationS,
    scripts: run.scripts,
    ranBy: {
      toolsCommit: tools.commit,
      toolsUnmodified: tools.unmodified,
      checkout: run.checkout.commit,
      unmodified: run.checkout.unmodified,
      browsers: builds,
      host: hostname(),
    },
  }
  const notes = browserNotes([check])
  if (notes.length) check.ranBy.notes = notes
  if (!check.ok) printFailureTail('browser-core', run.output)
  console.log('\n' + formatSummary({ tier: 'browser-core', passed: check.ok, ranBy: { ...check.ranBy, toolsCommit: check.ranBy.checkout }, checks: [check] }))
  if (!run.checkout.unmodified) {
    console.error(`The checkout the checks ran in has changed tracked files (${run.checkout.changed.slice(0, 8).join(', ')}${run.checkout.changed.length > 8 ? ', ...' : ''}).\n` +
      'No result is saved from it (#1103): whatever started this must not edit tracked files (MIRA_BROWSER_CHECKS_SERVER and MIRA_CHECK_OUT do what those edits did).')
    return 1
  }
  writeReceipt(resultPath, { tier: 'browser-core', format: RECEIPT_FORMAT, commit, passed: check.ok, ranAt: new Date().toISOString(), expectedNames: run.expectedNames, check })
  console.log(`Result written: ${resultPath}`)
  return check.ok ? 0 : 1
}

/**
 * Whether `npm run test:sweeps` exists at a commit: true, false, or null when git here cannot
 * read the commit. "Cannot read" is not "no": a machine that never fetched the commit must not
 * report that there was nothing to run.
 */
function sweepsPresentAt(commit) {
  if (!commit) return null
  const found = spawnSync('git', ['-C', REPO_ROOT, 'cat-file', '-e', `${commit}^{commit}`], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  if (found.status !== 0) return null
  const shown = spawnSync('git', ['-C', REPO_ROOT, 'show', `${commit}:package.json`], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  // A read that fails after the commit was found (a timeout, say) is also "cannot tell".
  return shown.status === 0 ? hasSweepsScript(shown.stdout) : null
}

/**
 * The long sweeps for one commit, saved for the promotion to report (#1103). Nothing else runs
 * them: the cases sit behind MIRA_LONG_SWEEPS=1 so the blocking suite stays short. Never a gate.
 * It exits 0 when they pass or when the commit has no such script, 1 when they fail.
 */
async function runSweepsCommand(opts) {
  if (!opts.commit || !opts.result) { console.error('usage: node tools/release-tiers.mjs sweeps --commit <sha> --result <file> [--force]'); return 2 }
  const found = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '-q', '--verify', `${opts.commit}^{commit}`], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  if (found.status !== 0) { console.error(`${opts.commit} is not a commit in this repository`); return 2 }
  const commit = found.stdout.trim()
  const resultPath = resolve(opts.result)
  if (sweepsPresentAt(commit) === false) {
    console.log(`The long sweeps (npm run test:sweeps) are not present at ${commit}: nothing to run.`)
    return 0
  }
  if (!opts.force && readSweepsResult(readJson(resultPath), { commit }).ok) {
    console.log(`Already passed for ${commit}: ${resultPath} (--force runs them again)`)
    return 0
  }
  const askedS = Number(process.env.MIRA_SWEEPS_TIMEOUT_S) > 0 ? Number(process.env.MIRA_SWEEPS_TIMEOUT_S) : SWEEPS_TIMEOUT_S
  const timeoutS = withinDeadline(askedS)
  if (timeoutS < Math.min(askedS, 300)) {
    console.error(`This job is stopped too soon for the long sweeps (${Math.max(0, timeoutS)} s left, MIRA_HEAVY_DEADLINE): not started.`)
    return 2
  }
  const tools = checkoutState(REPO_ROOT)
  console.log(`-- long-sweeps for ${commit} (limit ${timeoutS} s)`)
  const run = await inCheckoutOf(commit, 'sweeps', async (dir) => {
    const res = await runCommand('npm', ['run', 'test:sweeps'], {
      cwd: dir, timeoutMs: timeoutS * 1000,
      env: { MIRA_LONG_SWEEPS: '1', MIRA_RELEASE_VERSION: undefined, SYN3H_RELEASE_VERSION: undefined }, // rename-keep
    })
    return { res, checkout: checkoutState(dir) }
  }, { clean: true })
  const parsed = parseVitest(run.res.output, run.res.exitCode)
  if (run.res.timedOut) parsed.reason = `stopped at its ${timeoutS} s limit; ${parsed.reason ?? ''}`.replace(/; $/, '')
  const check = {
    name: 'long-sweeps', ...parsed, durationS: run.res.durationS,
    ranBy: { toolsCommit: tools.commit, toolsUnmodified: tools.unmodified, checkout: run.checkout.commit, unmodified: run.checkout.unmodified, host: hostname() },
  }
  if (!check.ok) printFailureTail('long-sweeps', run.res.output)
  console.log('\n' + formatSummary({ tier: 'sweeps', passed: check.ok, checks: [check] }))
  if (!run.checkout.unmodified) {
    console.error(`The checkout the sweeps ran in has changed tracked files (${run.checkout.changed.slice(0, 8).join(', ')}). No result is saved from it (#1103).`)
    return 1
  }
  writeReceipt(resultPath, { tier: 'sweeps', format: RECEIPT_FORMAT, commit, passed: check.ok, ranAt: new Date().toISOString(), check })
  console.log(`Result written: ${resultPath}`)
  return check.ok ? 0 : 1
}

function summarizeBetaLive(stagingSmokeLog, betaDomainLog) {
  const checks = []
  const smokeRaw = readFileSync(stagingSmokeLog, 'utf8')
  checks.push({ name: 'staging-net-smoke', ...parseNetSmoke(smokeRaw, 0) })
  const domainRaw = readFileSync(betaDomainLog, 'utf8')
  checks.push({ name: 'beta-public-check', ...parsePublicCheck(domainRaw, 0) })
  const report = { tier: 'beta-live', passed: checks.every((c) => c.ok), checks }
  console.log(formatSummary(report))
  return report.passed ? 0 : 1
}

function parseArgs(argv) {
  const cmd = argv[0] ?? ''
  const opts = {
    tests: [],
    extra: [],
    only: [],
    tools: false,
    force: false,
    requireReceipt: false,
    keepGoing: false,
    allowShortTimeout: false,
    frozen: '',
    fingerprint: '',
    receipt: '',
    nexusResult: '',
    nexusCave: '',
    commit: '',
    result: '',
    browserCoreResult: '',
    sweepsResult: '',
    switchLevels: '3',
    positional: [],
  }
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--tools') opts.tools = true
    else if (a === '--force') opts.force = true
    else if (a === '--require-receipt') opts.requireReceipt = true
    else if (a === '--keep-going') opts.keepGoing = true
    else if (a === '--allow-short-timeout') opts.allowShortTimeout = true
    else if (a === '--frozen') opts.frozen = argv[++i] ?? ''
    else if (a === '--fingerprint') opts.fingerprint = argv[++i] ?? ''
    else if (a === '--receipt') opts.receipt = argv[++i] ?? ''
    else if (a === '--nexus-result') opts.nexusResult = argv[++i] ?? ''
    else if (a === '--nexus-cave') opts.nexusCave = argv[++i] ?? ''
    else if (a === '--commit') opts.commit = argv[++i] ?? ''
    else if (a === '--result') opts.result = argv[++i] ?? ''
    else if (a === '--browser-core-result') opts.browserCoreResult = argv[++i] ?? ''
    else if (a === '--sweeps-result') opts.sweepsResult = argv[++i] ?? ''
    else if (a === '--switch-levels') opts.switchLevels = argv[++i] ?? '3'
    else if (a === '--extra') opts.extra.push(argv[++i] ?? '')
    else if (a === '--only') opts.only.push(...(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean))
    else if (a === '--tests') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.tests.push(argv[++i])
    } else if (!a.startsWith('--')) {
      opts.positional.push(a)
    } else {
      throw new Error(`unknown option: ${a}`)
    }
  }
  return { cmd, opts }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { cmd, opts } = parseArgs(process.argv.slice(2))
  if (cmd === 'branch') process.exitCode = await runBranchTier(opts)
  else if (cmd === 'beta') process.exitCode = await runBetaTier(opts)
  else if (cmd === 'production') process.exitCode = await runProductionTier(opts)
  else if (cmd === 'suite-result') process.exitCode = reportNexusSuite(opts)
  else if (cmd === 'browser-core') process.exitCode = await runBrowserCoreCommand(opts)
  else if (cmd === 'sweeps') process.exitCode = await runSweepsCommand(opts)
  else if (cmd === 'summarize-beta-live') {
    const [smokeLog, betaLog] = opts.positional
    if (!smokeLog || !betaLog) {
      console.error('usage: node tools/release-tiers.mjs summarize-beta-live <staging-smoke.log> <beta-domain.log>')
      process.exitCode = 2
    } else {
      process.exitCode = summarizeBetaLive(smokeLog, betaLog)
    }
  } else {
    console.error('usage: node tools/release-tiers.mjs <branch|beta|production|browser-core|sweeps|suite-result|summarize-beta-live> [options]')
    process.exitCode = 2
  }
}
