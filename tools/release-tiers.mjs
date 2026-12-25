#!/usr/bin/env node
/**
 * Release test tiers (ops/RELEASE.md): run branch, beta and production checks,
 * set an explicit heavy time limit, parse actual result-line counts, and fail
 * loudly when any run stops short even with exit code 0.
 *
 *   node tools/release-tiers.mjs branch [--tests <path>...] [--tools]
 *   node tools/release-tiers.mjs beta [--extra <cmd>]...
 *   node tools/release-tiers.mjs production --frozen <dir> [--fingerprint <sha256>] [--receipt <file>] [--nexus-cave <file>]
 *   node tools/release-tiers.mjs summarize-beta-live <staging-smoke.log> <beta-domain.log>
 */
import './lib/legacy-env.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStable } from './serve-stable.mjs'

export const TIER_TIMEOUT_DEFAULTS = Object.freeze({
  branch: 1800,
  beta: 3600,
  production: 7200,
})
export const MIN_PRODUCTION_TIMEOUT_S = 5400
export const REQUIRED_BETA_CHECKS = Object.freeze(['typecheck', 'unit-suite', 'tool-tests'])
export const REQUIRED_PRODUCTION_CHECKS = Object.freeze([
  'browser-core',
  'gl-error-probe',
  'quality-frame-cost',
  'vehicle-switch-cost',
  'latency-smoke',
  'runtime-assets',
  'reconnect-check',
])

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

/** Strip ANSI escape sequences and carriage returns so parsers inspect plain text lines. */
export function stripAnsi(text = '') {
  return String(text).replace(ANSI_RE, '').replace(/\r/g, '')
}

/**
 * Validate or compute MIRA_HEAVY_TIMEOUT_S for a tier.
 * Production refuses explicit positive limits under MIN_PRODUCTION_TIMEOUT_S unless
 * allowShortTimeout is true, because short limits silently truncate browser/frame batches.
 */
export function resolveTierTimeout(tier, env = process.env, { allowShortTimeout = false } = {}) {
  if (!(tier in TIER_TIMEOUT_DEFAULTS)) {
    return { ok: false, reason: `unknown tier: ${tier}` }
  }
  const raw = env.MIRA_HEAVY_TIMEOUT_S ?? env.SYN3H_HEAVY_TIMEOUT_S // rename-keep
  if (raw === undefined || String(raw).trim() === '') {
    return { ok: true, timeoutS: TIER_TIMEOUT_DEFAULTS[tier], source: 'default' }
  }
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, reason: `MIRA_HEAVY_TIMEOUT_S must be a non-negative integer, got ${JSON.stringify(raw)}` }
  }
  const timeoutS = Number(trimmed)
  if (tier === 'production' && timeoutS > 0 && timeoutS < MIN_PRODUCTION_TIMEOUT_S && !allowShortTimeout) {
    return {
      ok: false,
      timeoutS,
      source: 'env',
      reason: `MIRA_HEAVY_TIMEOUT_S=${timeoutS} is too short for the production tier (minimum ${MIN_PRODUCTION_TIMEOUT_S} s, default ${TIER_TIMEOUT_DEFAULTS.production} s)`,
    }
  }
  return { ok: true, timeoutS, source: 'env' }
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

/** The commands that produce the cave driving report, for the lines a promotion prints when it has none. */
export function nexusCaveHowTo(commit, path) {
  return [
    `  on Nexus:   python3 ~/mira-runner/nexus-queue.py add run ${commit} cave-drive-report --limit 1200 -- 'bash "$HOME/mira-runner/nexus-cave.sh"'`,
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
  const glClean = new Set([...clean.matchAll(/^(webgl|webgpu): GL errors by phase \{\}\s*$/gm)].map((m) => m[1]))
  const builtZero = new Set(
    [...clean.matchAll(/^(webgl|webgpu): built in play (\d+)\b/gm)]
      .filter((m) => Number(m[2]) === 0)
      .map((m) => m[1]),
  )
  const pageZero = new Set(
    [...clean.matchAll(/^(webgl|webgpu): page errors (\d+)\b/gm)]
      .filter((m) => Number(m[2]) === 0)
      .map((m) => m[1]),
  )
  const marker = /^GL ERROR PROBE: clean$/m.test(clean)
  const both = ['webgl', 'webgpu'].filter((b) => glClean.has(b) && builtZero.has(b) && pageZero.has(b))
  const counted = `${both.length}/2 backends clean (0 GL errors, 0 built in play)`
  const problems = []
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
 * One line for the same probe at Ultra, where it drops the post effects and brings them back (#915)
 * and then enters a second world without a reload (#1090).
 * A report beside the check: it never fails a release.
 */
export function describeUltraProbe(output, exitCode) {
  const clean = stripAnsi(output)
  const built = /^webgpu: built in play (\d+) (\{.*\})\s*$/m.exec(clean)
  if (!built) return `Ultra, report only: did not finish (exit ${exitCode})`
  const notes = [...clean.matchAll(/^webgpu: ((?:effects|second world) .*did not happen .*)$/gm)].map((m) => m[1])
  if (Number(built[1]) > 0) {
    const phases = Object.entries(JSON.parse(built[2])).map(([phase, what]) => `${phase} ${what.length}`)
    notes.unshift(`${built[1]} built in play (${phases.join(', ')})`)
  }
  if (!notes.length && exitCode !== 0) notes.push(`0 built in play, but the probe failed (exit ${exitCode}); see its output`)
  return `Ultra, report only: ${notes.length ? `LOOK AT THIS: ${notes.join('; ')}` : '0 built in play'}`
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
 * contains every required check in passing state, and matches the current browser-core count.
 */
export function validateProductionReceipt(receipt, { id, fingerprint = '', expectedBrowserChecks }) {
  if (!receipt || typeof receipt !== 'object') return { valid: false, reason: 'missing or malformed receipt' }
  if (receipt.tier !== 'production' || receipt.passed !== true) return { valid: false, reason: 'receipt is not a passing production run' }
  if (id && receipt.id !== id) return { valid: false, reason: `receipt id ${receipt.id} != ${id}` }
  if (fingerprint && receipt.fingerprint !== fingerprint) {
    return { valid: false, reason: `fingerprint changed (${receipt.fingerprint} != ${fingerprint})` }
  }
  const checks = receipt.checks
  if (!Array.isArray(checks)) return { valid: false, reason: 'receipt checks missing' }
  const byName = new Map(checks.map((c) => [c.name, c]))
  for (const name of REQUIRED_PRODUCTION_CHECKS) {
    const entry = byName.get(name)
    if (!entry || entry.ok !== true || !entry.counted) {
      return { valid: false, reason: `receipt missing passing check: ${name}` }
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

/**
 * Parse `tools/cave-drive-report.ts`: one table row per swept world, and the sum of its
 * "Stopped short" column. A report, never a check: it has no bearing on whether the tier passed.
 */
export function parseCaveDriveReport(output, exitCode) {
  const rows = stripAnsi(output).split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .filter((cells) => cells.length === 8 && /^[a-z]+ \d+$/.test(cells[1]) && /^\d+$/.test(cells[5]))
  if (!rows.length) return { ok: false, counted: 'no world rows', reason: `the report printed no table (exit ${exitCode})` }
  const drives = rows.reduce((sum, cells) => sum + Number(cells[4]), 0)
  const stopped = rows.reduce((sum, cells) => sum + Number(cells[5]), 0)
  return { ok: stopped === 0, counted: `${rows.length} worlds, ${drives} drives, ${stopped} stopped short` }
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
    return `  ${status.padEnd(5)} ${c.name.padEnd(22)} ${c.counted}${dur}${detail}${c.report ? `\n        ${c.report}` : ''}`
  })
  // Reports ride along with the tier and never decide it (ops/RELEASE.md).
  return [head, ...rows, ...(report.reports ?? []).map(formatReportRow)].join('\n')
}

/** One report's line under a tier summary: NOTE when it is clean, LOOK when somebody should read it. */
export function formatReportRow(r) {
  const dur = r.durationS !== undefined ? ` (${r.durationS.toFixed(1)} s)` : ''
  return `  ${(r.ok ? 'NOTE' : 'LOOK').padEnd(5)} ${r.name.padEnd(22)} ${r.counted}${dur}${r.reason ? `  [${r.reason}]` : ''}${r.from ? `  [${r.from}]` : ''}  (report only)`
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

async function runBrowserCoreForCommit(commit, frozenId) {
  const head = gitHeadCommit(REPO_ROOT)
  if (!commit || head === commit) {
    const expectedNames = readBrowserCore(REPO_ROOT)
    const res = await runCommand(process.execPath, ['tools/browser-checks.mjs'])
    return { expectedNames, parsed: parseBrowserChecks(res.output, res.exitCode, { expectedNames }), durationS: res.durationS, output: res.output }
  }
  const wtRoot = mkdtempSync(`/tmp/mira-tier-wt-${frozenId}-`)
  const wtDir = join(wtRoot, 'checkout')
  try {
    const add = spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'add', '--detach', wtDir, commit], { encoding: 'utf8' })
    if (add.status !== 0) throw new Error(`git worktree add failed for ${commit}: ${add.stderr}`)
    symlinkSync(join(REPO_ROOT, 'node_modules'), join(wtDir, 'node_modules'))
    const expectedNames = readBrowserCore(wtDir)
    const res = await runCommand(process.execPath, ['tools/browser-checks.mjs'], { cwd: wtDir })
    return { expectedNames, parsed: parseBrowserChecks(res.output, res.exitCode, { expectedNames }), durationS: res.durationS, output: res.output }
  } finally {
    spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'remove', '--force', wtDir], { stdio: 'ignore' })
    rmSync(wtRoot, { recursive: true, force: true })
  }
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
    throw new Error(`no Nexus report for ${of.slice(0, 9)}: queue it with the lines above`)
  }
  const tree = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', `${of}^{tree}`], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
  return readNexusCaveReport(JSON.parse(readFileSync(path, 'utf8')), { commit: of, tree: tree.status === 0 ? tree.stdout.trim() : '' })
}

/**
 * Run the cave drive sweep (tools/cave-drive-report.ts) from the frozen release's own commit.
 * It drives the source, not the built copy, so it needs that commit checked out.
 */
async function runCaveDriveReportForCommit(commit, frozenId, timeoutMs) {
  const args = ['tsx', 'tools/cave-drive-report.ts']
  if (!commit || gitHeadCommit(REPO_ROOT) === commit) return runCommand('npx', args, { timeoutMs })
  // These git calls are synchronous: while one runs, no timer in this process can fire, so each
  // carries its own limit. A tier stopped part way through leaves its checkout registered with its
  // folder gone; prune clears such entries (and only those) before a new one is added.
  spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'prune'], { stdio: 'ignore', timeout: GIT_STEP_TIMEOUT_MS })
  const wtRoot = mkdtempSync(`/tmp/mira-tier-cave-${frozenId}-`)
  const wtDir = join(wtRoot, 'checkout')
  try {
    const add = spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'add', '--detach', wtDir, commit], { encoding: 'utf8', timeout: GIT_STEP_TIMEOUT_MS })
    if (add.error) throw new Error(`git worktree add did not finish for ${commit}: ${add.error.message}`)
    if (add.status !== 0) throw new Error(`git worktree add failed for ${commit}: ${add.stderr}`)
    symlinkSync(join(REPO_ROOT, 'node_modules'), join(wtDir, 'node_modules'))
    return await runCommand('npx', args, { cwd: wtDir, timeoutMs })
  } finally {
    spawnSync('git', ['-C', REPO_ROOT, 'worktree', 'remove', '--force', wtDir], { stdio: 'ignore', timeout: GIT_STEP_TIMEOUT_MS })
    rmSync(wtRoot, { recursive: true, force: true })
  }
}

/** Limit on each synchronous git step of the report's checkout (ms). */
const GIT_STEP_TIMEOUT_MS = 60_000

/**
 * Seconds the cave drive report may take before it is stopped and reported as unfinished. The
 * 14 world sweep took about 190 s on Nexus when it was a blocking test (#933).
 */
export const CAVE_REPORT_TIMEOUT_S = 900

/**
 * Run the cave drive report and turn whatever happens into one report entry. It never throws and
 * never waits past `timeoutS`: a report that throws is "did not run", one that is stopped at its
 * limit or never returns is "did not finish", and both read as LOOK.
 */
export async function runCaveDriveReport(run, timeoutS = CAVE_REPORT_TIMEOUT_S, graceMs = 10_000) {
  const name = 'cave-drive-report', t0 = Date.now()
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
    return { name, ...parseCaveDriveReport(res.output, res.exitCode), durationS: res.durationS, output: res.output, ...(res.from ? { from: res.from } : {}) }
  } catch (error) {
    return { name, ok: false, counted: 'did not run', reason: String(error?.message ?? error) }
  } finally {
    clearTimeout(timer)
  }
}

function writeReceipt(receiptPath, report) {
  mkdirSync(dirname(receiptPath), { recursive: true })
  const tmpReceipt = `${receiptPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
  writeFileSync(tmpReceipt, JSON.stringify(report, null, 2) + '\n')
  renameSync(tmpReceipt, receiptPath)
}

/**
 * The end of the production tier: write the receipt, and only then run the report.
 *
 * The order is the point. The receipt is what lets a promotion reuse a passed tier; a report that
 * is slow, stopped or broken must not cost it, or every required check reruns from zero. So the
 * receipt is on disk before the report starts, and is rewritten with `reports` when the report
 * returns. Nothing the report does changes the exit code.
 */
export async function finishProductionTier({ report, receiptPath = null, frameCostMarkdown = '', runReport = null, reportTimeoutS = CAVE_REPORT_TIMEOUT_S, log = console.log }) {
  log('\n' + formatSummary(report))
  if (receiptPath) {
    writeReceipt(receiptPath, report)
    if (frameCostMarkdown) writeFileSync(`${receiptPath}.frame-cost.md`, frameCostMarkdown + '\n')
    log(`Receipt written: ${receiptPath}`)
  }
  if (runReport) {
    log(`-- cave-drive-report (report only, limit ${reportTimeoutS} s)`)
    const { output, ...entry } = await runCaveDriveReport(runReport, reportTimeoutS)
    report.reports = [entry]
    log(formatReportRow(entry))
    if (!entry.ok && output) printFailureTail(entry.name, output)
    if (receiptPath) {
      try { writeReceipt(receiptPath, report) } catch (error) { log(`The report could not be added to the receipt, which stands as written: ${error?.message ?? error}`) }
    }
  }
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
  const timeout = resolveTierTimeout('production', process.env, { allowShortTimeout: opts.allowShortTimeout })
  if (!timeout.ok) { console.error(timeout.reason); return 2 }
  process.env.MIRA_HEAVY_TIMEOUT_S = String(timeout.timeoutS)

  if (!opts.frozen) { console.error('production tier requires --frozen <dir>'); return 2 }
  const frozenDir = resolve(opts.frozen)
  const buildJsonPath = join(frozenDir, 'dist/build.json')
  if (!existsSync(buildJsonPath)) { console.error(`missing ${buildJsonPath}`); return 2 }
  const buildInfo = JSON.parse(readFileSync(buildJsonPath, 'utf8'))
  const id = buildInfo.id ?? ''
  const version = buildInfo.version ?? ''
  const commit = buildInfo.commit ?? ''
  const fingerprint = opts.fingerprint || ''
  const expectedBrowserChecks = readBrowserCore(REPO_ROOT).length

  if (opts.receipt && !opts.force && !opts.only.length && existsSync(opts.receipt)) {
    try {
      const saved = JSON.parse(readFileSync(opts.receipt, 'utf8'))
      const check = validateProductionReceipt(saved, { id, fingerprint, expectedBrowserChecks })
      if (check.valid) {
        console.log(formatSummary({ ...saved, fromReceipt: true }))
        return 0
      }
      console.log(`Receipt ${opts.receipt} ignored (${check.reason}); running production tier...`)
    } catch {
      console.log(`Receipt ${opts.receipt} unreadable; running production tier...`)
    }
  }

  const selected = opts.only.length ? opts.only : [...REQUIRED_PRODUCTION_CHECKS]
  for (const name of selected) {
    if (!REQUIRED_PRODUCTION_CHECKS.includes(name)) {
      console.error(`unknown production check: ${name}`)
      return 2
    }
  }

  const switchLevels = (opts.switchLevels || '3').split(',').map((s) => s.trim()).filter(Boolean)
  const expectedSwitches = 2 * switchLevels.length * 12 // 2 backends * levels * (2 rounds * 6 ordered pairs)
  const checks = []
  let frameCostMarkdown = ''
  const tmpRunDir = mkdtempSync('/tmp/mira-prod-tier-')

  const record = (name, parsed, durationS, output = '') => {
    const entry = { name, ...parsed, durationS }
    checks.push(entry)
    console.log(`   ${entry.ok ? 'PASS' : 'FAIL'} ${name}: ${entry.counted}${entry.reason ? ` (${entry.reason})` : ''}`)
    if (!entry.ok && output) printFailureTail(name, output)
    return entry.ok
  }

  try {
    for (const name of selected) {
      console.log(`-- ${name} (frozen ${id})`)
      let ok = false
      if (name === 'browser-core') {
        const { parsed, durationS, output } = await runBrowserCoreForCommit(commit, id || 'frozen')
        ok = record(name, parsed, durationS, output)
      } else if (name === 'gl-error-probe') {
        const res = await runCommand(process.execPath, ['tools/gl-error-probe.mjs', frozenDir])
        ok = record(name, parseGlErrorProbe(res.output, res.exitCode), res.durationS, res.output)
        const ultra = await runCommand(process.execPath, ['tools/gl-error-probe.mjs', frozenDir], {
          env: { MIRA_PROBE_GFX: '5', MIRA_PROBE_BACKENDS: 'webgpu', MIRA_PROBE_DROP: '1', MIRA_PROBE_SECOND: 'archipelago' },
        })
        const report = `${describeUltraProbe(ultra.output, ultra.exitCode)} (${ultra.durationS.toFixed(1)} s)`
        checks[checks.length - 1].report = report
        console.log(`   ${report}`)
      } else if (name === 'quality-frame-cost') {
        const res = await runCommand(process.execPath, ['tools/quality-frame-cost.mjs', frozenDir])
        const parsed = parseQualityFrameCost(res.stdout, res.exitCode)
        frameCostMarkdown = parsed.markdown || ''
        ok = record(name, { ok: parsed.ok, counted: parsed.counted, totalRows: parsed.totalRows, ...(parsed.reason ? { reason: parsed.reason } : {}) }, res.durationS, res.output)
      } else if (name === 'vehicle-switch-cost') {
        ok = await runWithStable(frozenDir, async ({ url }) => {
          const res = await runCommand(process.execPath, [
            'tools/vehicle-switch-cost.mjs',
            `--levels=${switchLevels.join(',')}`,
            '--backends=webgpu,webgl',
          ], { env: { MIRA_URL: url } })
          return record(name, parseVehicleSwitchCost(res.output, res.exitCode, { expectedSwitches }), res.durationS, res.output)
        })
      } else if (name === 'latency-smoke') {
        const shotParent = mkdtempSync(join(tmpRunDir, 'shot-'))
        ok = await runWithStable(frozenDir, ({ target }) => runWithLatencyProxy(target, async ({ proxyUrl }) => {
          const res = await runCommand(process.execPath, ['tools/net-smoke.mjs', proxyUrl], {
            env: { MIRA_SHOT_EVIDENCE_DIR: join(shotParent, 'evidence') },
          })
          return record(name, parseNetSmoke(res.output, res.exitCode), res.durationS, res.output)
        }))
      } else if (name === 'runtime-assets') {
        const assetReport = join(tmpRunDir, 'runtime-assets.json')
        const res = await runCommand(process.execPath, [
          'tools/runtime-assets-check.mjs',
          '--root', frozenDir,
          '--no-build',
          '--out', assetReport,
        ])
        ok = record(name, parseRuntimeAssets(res.output, res.exitCode), res.durationS, res.output)
      } else if (name === 'reconnect-check') {
        ok = await runWithStable(frozenDir, async ({ target }) => {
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
      if (!ok && !opts.keepGoing) break
    }
  } finally {
    rmSync(tmpRunDir, { recursive: true, force: true })
  }

  const allRequired = !opts.only.length && checks.length === REQUIRED_PRODUCTION_CHECKS.length && checks.every((c) => c.ok)
  const report = {
    tier: 'production',
    id,
    version,
    commit,
    fingerprint,
    timeoutS: timeout.timeoutS,
    passed: checks.length === selected.length && checks.every((c) => c.ok),
    passedAt: new Date().toISOString(),
    checks,
    reports: [],
  }
  // The cave drive sweep (#720, #933): every vehicle into every cave mouth on 14 worlds. It is read
  // only after a full passing tier (never with --only), after the receipt is written, and it is
  // reported and never part of the verdict. Nexus runs it; this reads the result (#1050).
  const reportTimeoutS = Number(process.env.MIRA_CAVE_REPORT_TIMEOUT_S) > 0 ? Number(process.env.MIRA_CAVE_REPORT_TIMEOUT_S) : CAVE_REPORT_TIMEOUT_S
  return finishProductionTier({
    report,
    receiptPath: allRequired && opts.receipt ? resolve(opts.receipt) : null,
    frameCostMarkdown,
    runReport: !opts.only.length && report.passed ? (timeoutMs) => caveDriveReportFor(commit, id || 'frozen', timeoutMs, opts.nexusCave) : null,
    reportTimeoutS,
  })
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
    keepGoing: false,
    allowShortTimeout: false,
    frozen: '',
    fingerprint: '',
    receipt: '',
    nexusResult: '',
    nexusCave: '',
    switchLevels: '3',
    positional: [],
  }
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--tools') opts.tools = true
    else if (a === '--force') opts.force = true
    else if (a === '--keep-going') opts.keepGoing = true
    else if (a === '--allow-short-timeout') opts.allowShortTimeout = true
    else if (a === '--frozen') opts.frozen = argv[++i] ?? ''
    else if (a === '--fingerprint') opts.fingerprint = argv[++i] ?? ''
    else if (a === '--receipt') opts.receipt = argv[++i] ?? ''
    else if (a === '--nexus-result') opts.nexusResult = argv[++i] ?? ''
    else if (a === '--nexus-cave') opts.nexusCave = argv[++i] ?? ''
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
  else if (cmd === 'summarize-beta-live') {
    const [smokeLog, betaLog] = opts.positional
    if (!smokeLog || !betaLog) {
      console.error('usage: node tools/release-tiers.mjs summarize-beta-live <staging-smoke.log> <beta-domain.log>')
      process.exitCode = 2
    } else {
      process.exitCode = summarizeBetaLive(smokeLog, betaLog)
    }
  } else {
    console.error('usage: node tools/release-tiers.mjs <branch|beta|production|suite-result|summarize-beta-live> [options]')
    process.exitCode = 2
  }
}
