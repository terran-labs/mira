#!/usr/bin/env node
/**
 * Measure frame cost across quality levels paired and alternated (AB, BA, AB...)
 * against the previous version, persist each round, and produce release-notes Markdown
 * with medians and min..max spreads.
 *
 *   tools/heavy.sh env MIRA_HEAVY_TIMEOUT_S=7200 node tools/perf-baseline.mjs <frozen-snapshot> \
 *     [--against <prev-snapshot>] [--rounds 3] [--baselines-dir ../Syn3h-stable/perf-baselines] \
 *     [--update-notes release-notes/releases/<version>.md] [--resume]
 */
import './lib/legacy-env.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { DEFAULT_BACKENDS, DEFAULT_LEVELS, measureSnapshot } from './quality-frame-cost.mjs'
import { parseHistory } from './lib/release-version.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_ROUNDS = 3
export const MIN_MULTIROUND_TIMEOUT_S = 1800

const normZero = (n) => (Math.abs(n) < 0.005 ? 0 : n)
const round2 = (n) => +normZero(Number(n)).toFixed(2)
const round1 = (n) => +(Math.abs(n) < 0.05 ? 0 : Number(n)).toFixed(1)

/** Return the median of finite numbers rounded to 2 decimals, or null when empty. */
export function median(values) {
  const sorted = (values ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v)).toSorted((a, b) => a - b)
  if (!sorted.length) return null
  const mid = Math.floor(sorted.length / 2)
  const val = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return round2(val)
}

/** Return median, min, max and spread across rounds for a numeric metric series. */
export function summarizeSeries(values) {
  const finite = (values ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v)).map(round2)
  if (!finite.length) return null
  const min = round2(Math.min(...finite))
  const max = round2(Math.max(...finite))
  return { median: median(finite), min, max, spread: round2(max - min), values: finite }
}

/** Validate explicit timeout when running multiple paired rounds inside heavy.sh. */
export function checkBaselineTimeout(rounds, env = process.env, { allowShortTimeout = false } = {}) {
  const raw = env.MIRA_HEAVY_TIMEOUT_S ?? env.SYN3H_HEAVY_TIMEOUT_S // rename-keep
  if (raw === undefined || String(raw).trim() === '') return { ok: true, timeoutS: undefined }
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed)) return { ok: false, reason: `MIRA_HEAVY_TIMEOUT_S must be a non-negative integer, got ${JSON.stringify(raw)}` }
  const timeoutS = Number(trimmed)
  if (rounds >= 3 && !allowShortTimeout && timeoutS > 0 && timeoutS < MIN_MULTIROUND_TIMEOUT_S) {
    return {
      ok: false,
      timeoutS,
      reason: `MIRA_HEAVY_TIMEOUT_S=${timeoutS} is too short for ${rounds} paired rounds (use >= ${MIN_MULTIROUND_TIMEOUT_S} s or pass --allow-short-timeout)`,
    }
  }
  return { ok: true, timeoutS }
}

function readBuildJson(dir) {
  const p = join(dir, 'dist/build.json')
  if (!existsSync(p)) return null
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return null }
}

function parseReleasesTsv(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [release, time, url, milestone, commit, workerVersion, id] = l.split('\t')
      return { release, time, url, milestone, commit, workerVersion, id }
    })
    .filter((r) => r.id)
}

function parseBetasTsv(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const [version, milestone, commit, time, id, fingerprint] = l.split('\t')
      return { version, milestone, commit, time, id, fingerprint }
    })
    .filter((r) => r.id)
}

/**
 * Resolve the previous frozen snapshot beside `<stableDir>` to pair against `currentDir`.
 * Prefers the preceding accepted production release in `releases.tsv` whose frozen snapshot exists on disk,
 * falling back to `betas.tsv` when no earlier production snapshot exists.
 */
export function resolvePreviousSnapshot(
  currentDir,
  {
    stableDir = resolve(REPO_ROOT, '../Syn3h-stable'),
    betasTsvPath = join(REPO_ROOT, 'release-notes/betas.tsv'),
    releasesTsvPath = resolve(REPO_ROOT, '../Syn3h-stable/releases.tsv'),
    historyTsvPath = join(REPO_ROOT, 'release-notes/history.tsv'),
  } = {},
) {
  const currentBuild = readBuildJson(resolve(currentDir)) ?? {}
  const currentId = currentBuild.id ?? ''
  const releases = parseReleasesTsv(releasesTsvPath)
  const betas = parseBetasTsv(betasTsvPath)
  const historyRows = existsSync(historyTsvPath)
    ? parseHistory(readFileSync(historyTsvPath, 'utf8'), betas.map((b) => b.version))
    : []
  const versionByCommit = new Map(historyRows.filter((r) => r.channel === 'production').map((r) => [r.commit, r.version]))

  const pickFromReleases = () => {
    const idx = releases.findIndex((r) => r.id === currentId)
    const start = idx >= 0 ? idx - 1 : releases.length - 1
    for (let i = start; i >= 0; i--) {
      const row = releases[i]
      if (!row.id || row.id === currentId) continue
      const dir = join(stableDir, row.id)
      const build = readBuildJson(dir)
      if (!build) continue
      const version = build.version || versionByCommit.get(row.commit) || row.release
      return { dir, id: row.id, version, commit: build.commit ?? row.commit, source: 'releases.tsv' }
    }
    return null
  }

  const fromReleases = pickFromReleases()
  if (fromReleases) return fromReleases

  const betaIdx = betas.findIndex((b) => b.id === currentId)
  const betaStart = betaIdx >= 0 ? betaIdx - 1 : betas.length - 1
  for (let i = betaStart; i >= 0; i--) {
    const row = betas[i]
    if (!row.id || row.id === currentId) continue
    const dir = join(stableDir, row.id)
    const build = readBuildJson(dir)
    if (!build) continue
    return { dir, id: row.id, version: build.version || row.version, commit: build.commit ?? row.commit, source: 'betas.tsv' }
  }
  throw new Error(`Could not find an earlier frozen snapshot in ${stableDir} to pair against ${currentDir}; pass --against <snapshot-dir>`)
}

/**
 * Aggregate multiple paired, alternated rounds into per-(backend, level) medians and min..max spreads.
 * Deltas are computed per paired round before taking the median so machine-load drift between
 * rounds cancels out instead of producing false regressions.
 */
export function summarizePairedRounds(rounds) {
  if (!rounds?.length) throw new Error('At least one completed round is required')
  const firstCurrent = rounds[0].current.rows
  const loads = rounds.flatMap((r) => [...(r.previous.loads ?? []), ...(r.current.loads ?? [])]).filter((n) => Number.isFinite(n))
  const rows = []
  for (const template of firstCurrent) {
    const scripts = [], tails = [], totals = [], p95s = [], gpus = []
    const prevTotals = [], prevGpus = [], deltaTotals = [], deltaPcts = [], deltaGpus = []
    for (const r of rounds) {
      const curr = r.current.rows.find((x) => x.backend === template.backend && x.level === template.level)
      const prev = r.previous.rows.find((x) => x.backend === template.backend && x.level === template.level)
      if (!curr || !prev) throw new Error(`Missing row ${template.backend} L${template.level} in round ${r.round}`)
      scripts.push(curr.scriptP50)
      tails.push(curr.tailP50)
      totals.push(curr.totalP50)
      p95s.push(curr.totalP95)
      if (curr.gpuSpanP50 != null) gpus.push(curr.gpuSpanP50)
      prevTotals.push(prev.totalP50)
      if (prev.gpuSpanP50 != null) prevGpus.push(prev.gpuSpanP50)
      const d = round2(curr.totalP50 - prev.totalP50)
      deltaTotals.push(d)
      if (prev.totalP50 > 0) deltaPcts.push(round1(((curr.totalP50 - prev.totalP50) / prev.totalP50) * 100))
      if (curr.gpuSpanP50 != null && prev.gpuSpanP50 != null) deltaGpus.push(round2(curr.gpuSpanP50 - prev.gpuSpanP50))
    }
    rows.push({
      backend: template.backend,
      label: template.label,
      level: template.level,
      name: template.name,
      scriptP50: summarizeSeries(scripts),
      tailP50: summarizeSeries(tails),
      totalP50: summarizeSeries(totals),
      totalP95: summarizeSeries(p95s),
      gpuSpanP50: summarizeSeries(gpus),
      previousTotalP50: summarizeSeries(prevTotals),
      previousGpuSpanP50: summarizeSeries(prevGpus),
      deltaTotalP50: summarizeSeries(deltaTotals),
      deltaTotalPct: summarizeSeries(deltaPcts),
      deltaGpuSpanP50: summarizeSeries(deltaGpus),
    })
  }
  const orderSequence = rounds.map((r) => (r.order[0] === 'previous' ? 'AB' : 'BA'))
  return {
    roundsCount: rounds.length,
    orderSequence,
    loadMin: loads.length ? +Math.min(...loads).toFixed(1) : null,
    loadMax: loads.length ? +Math.max(...loads).toFixed(1) : null,
    rows,
  }
}

const fmt2 = (n) => round2(n).toFixed(2)
const fmtSigned2 = (n) => {
  const v = round2(n)
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}`
}
const fmtSigned1 = (n) => {
  const v = round1(n)
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}`
}

function fmtValueWithSpread(series, multiRound) {
  if (!series) return 'n/a'
  if (!multiRound) return fmt2(series.median)
  return `${fmt2(series.median)} (${fmt2(series.min)}..${fmt2(series.max)})`
}

function fmtDeltaWithSpread(deltaMs, deltaPct, multiRound) {
  if (!deltaMs) return 'n/a'
  const pctStr = deltaPct ? `${fmtSigned1(deltaPct.median)}%` : ''
  if (!multiRound) return `${fmtSigned2(deltaMs.median)} ms${pctStr ? ` (${pctStr})` : ''}`
  const parts = [`${fmtSigned2(deltaMs.min)}..${fmtSigned2(deltaMs.max)}`]
  if (pctStr) parts.push(pctStr)
  return `${fmtSigned2(deltaMs.median)} ms (${parts.join(', ')})`
}

/** Render a paired, alternated baseline Markdown section ready for release notes. */
export function formatPairedBaselineMarkdown({ currentVersion, previousVersion, browserVersion, cpuModel, platform, arch, summary }) {
  const multiRound = summary.roundsCount > 1
  const loadText = summary.loadMin !== null && summary.loadMax !== null
    ? `Sampled load ${summary.loadMin.toFixed(1)} to ${summary.loadMax.toFixed(1)}.`
    : 'Sampled load n/a.'
  const lines = [
    `#### Frame cost, measured on ${currentVersion} against ${previousVersion}`,
    '',
    `Frame cost (ms), ${currentVersion} paired with ${previousVersion} across ${summary.roundsCount} alternated round(s) (${summary.orderSequence.join(', ')}). Chrome ${browserVersion}, ${cpuModel}, ${platform} ${arch}, 1280x720 DPR 1. Alpine seed 4, 23:00, four parked bots. ${loadText}`,
    `| Backend | Quality | Script p50 | GPU tail p50 | Total p50 | Total p95 | GPU span p50 | vs ${previousVersion} Total p50 |`,
    '|---|---|---:|---:|---:|---:|---:|---:|',
    ...summary.rows.map((r) => {
      const cells = [
        r.label,
        r.name,
        r.scriptP50 ? fmt2(r.scriptP50.median) : 'n/a',
        r.tailP50 ? fmt2(r.tailP50.median) : 'n/a',
        fmtValueWithSpread(r.totalP50, multiRound),
        r.totalP95 ? fmt2(r.totalP95.median) : 'n/a',
        fmtValueWithSpread(r.gpuSpanP50, multiRound),
        fmtDeltaWithSpread(r.deltaTotalP50, r.deltaTotalPct, multiRound),
      ]
      return `| ${cells.join(' | ')} |`
    }),
    'Values show the median across alternated paired rounds with the min..max range in parentheses. Negative deltas mean faster frames than the previous version. 96 frames per preset per block; GPU tail covers queue completion or a one pixel WebGL readback.',
  ]
  return lines.join('\n')
}

function writeAtomicJson(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n')
  renameSync(tmp, path)
}

function parseCliArgs(argv) {
  const opts = {
    currentDir: '',
    againstDir: '',
    rounds: DEFAULT_ROUNDS,
    version: '',
    prevVersion: '',
    backends: [...DEFAULT_BACKENDS],
    levels: [...DEFAULT_LEVELS],
    baselinesDir: resolve(REPO_ROOT, '../Syn3h-stable/perf-baselines'),
    updateNotes: '',
    resume: false,
    allowShortTimeout: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--against') opts.againstDir = argv[++i] ?? ''
    else if (a === '--rounds') opts.rounds = Number(argv[++i] ?? DEFAULT_ROUNDS)
    else if (a === '--version') opts.version = argv[++i] ?? ''
    else if (a === '--prev-version') opts.prevVersion = argv[++i] ?? ''
    else if (a === '--backends') opts.backends = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    else if (a === '--levels') opts.levels = (argv[++i] ?? '').split(',').map(Number)
    else if (a === '--baselines-dir') opts.baselinesDir = resolve(argv[++i] ?? opts.baselinesDir)
    else if (a === '--update-notes') opts.updateNotes = argv[++i] ?? ''
    else if (a === '--resume') opts.resume = true
    else if (a === '--allow-short-timeout') opts.allowShortTimeout = true
    else if (!a.startsWith('--') && !opts.currentDir) opts.currentDir = a
    else throw new Error(`Unknown argument: ${a}`)
  }
  if (!opts.currentDir) throw new Error('Usage: node tools/perf-baseline.mjs <current-snapshot> [--against <prev-snapshot>] [--rounds N] [--baselines-dir DIR] [--update-notes PATH] [--resume]')
  if (!Number.isInteger(opts.rounds) || opts.rounds < 1) throw new Error(`--rounds must be a positive integer, got ${opts.rounds}`)
  return opts
}

function compactMeasurement(m) {
  return {
    dir: m.dir,
    release: m.release,
    loadMin: m.loadMin,
    loadMax: m.loadMax,
    loads: m.loads,
    rows: m.rows.map(({ raw: _raw, ...rest }) => rest),
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const timeoutCheck = checkBaselineTimeout(opts.rounds, process.env, { allowShortTimeout: opts.allowShortTimeout })
  if (!timeoutCheck.ok) {
    console.error(`perf-baseline: ${timeoutCheck.reason}`)
    process.exitCode = 2
    return
  }
  const currentDir = resolve(opts.currentDir)
  const currentBuild = readBuildJson(currentDir)
  if (!currentBuild) throw new Error(`Missing ${join(currentDir, 'dist/build.json')}`)

  const prevResolved = opts.againstDir
    ? { dir: resolve(opts.againstDir), ...(readBuildJson(resolve(opts.againstDir)) ?? {}) }
    : resolvePreviousSnapshot(currentDir)

  const currentVersion = opts.version || currentBuild.version || currentBuild.id
  const previousVersion = opts.prevVersion || prevResolved.version || prevResolved.id
  const baselineDir = join(opts.baselinesDir, currentVersion)
  const baselineJsonPath = join(baselineDir, 'baseline.json')
  const frameCostMdPath = join(baselineDir, 'frame-cost.md')

  let completedRounds = []
  let browserVersion = ''
  let cpuModel = ''
  let platform = process.platform
  let arch = process.arch

  if (opts.resume && existsSync(baselineJsonPath)) {
    const saved = JSON.parse(readFileSync(baselineJsonPath, 'utf8'))
    if (saved?.current?.id === currentBuild.id && saved?.previous?.id === prevResolved.id && Array.isArray(saved.completedRounds)) {
      completedRounds = saved.completedRounds
      browserVersion = saved.browserVersion || ''
      cpuModel = saved.cpuModel || ''
      platform = saved.platform || platform
      arch = saved.arch || arch
      console.error(`Resumed ${completedRounds.length} completed round(s) for ${currentVersion} vs ${previousVersion}`)
    }
  }

  if (completedRounds.length < opts.rounds) {
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
    try {
      browserVersion = browser.version()
      for (let round = completedRounds.length + 1; round <= opts.rounds; round++) {
        const prevFirst = round % 2 === 1
        const order = prevFirst ? ['previous', 'current'] : ['current', 'previous']
        console.error(`=== Baseline round ${round}/${opts.rounds} (${order.map((k) => (k === 'previous' ? previousVersion : currentVersion)).join(' -> ')}) ===`)
        let previousM, currentM
        for (const side of order) {
          const targetDir = side === 'previous' ? prevResolved.dir : currentDir
          const measured = await measureSnapshot({ dir: targetDir, browser, backends: opts.backends, levels: opts.levels })
          cpuModel = measured.cpuModel
          platform = measured.platform
          arch = measured.arch
          if (side === 'previous') previousM = compactMeasurement(measured)
          else currentM = compactMeasurement(measured)
        }
        completedRounds.push({ round, order, previous: previousM, current: currentM })
        const partialSummary = summarizePairedRounds(completedRounds)
        writeAtomicJson(baselineJsonPath, {
          schema: 1,
          currentVersion,
          previousVersion,
          current: { id: currentBuild.id, version: currentVersion, commit: currentBuild.commit ?? null },
          previous: { id: prevResolved.id, version: previousVersion, commit: prevResolved.commit ?? null },
          backends: opts.backends,
          levels: opts.levels,
          roundsPlanned: opts.rounds,
          browserVersion,
          cpuModel,
          platform,
          arch,
          completedRounds,
          summary: partialSummary,
          updatedAt: new Date().toISOString(),
        })
      }
    } finally {
      await browser.close().catch(() => {})
    }
  }

  const summary = summarizePairedRounds(completedRounds)
  const markdown = formatPairedBaselineMarkdown({ currentVersion, previousVersion, browserVersion, cpuModel, platform, arch, summary })
  mkdirSync(baselineDir, { recursive: true })
  const mdTmp = `${frameCostMdPath}.tmp.${process.pid}`
  writeFileSync(mdTmp, markdown + '\n')
  renameSync(mdTmp, frameCostMdPath)
  console.log(markdown)
  console.error(`Baseline saved: ${frameCostMdPath} and ${baselineJsonPath}`)

  if (opts.updateNotes) {
    const notesPath = resolve(opts.updateNotes)
    const upd = spawnSync(process.execPath, [join(REPO_ROOT, 'tools/release-notes.mjs'), 'set-performance', currentVersion, frameCostMdPath, '--file', notesPath], { encoding: 'utf8' })
    if (upd.status !== 0) throw new Error(upd.stderr || upd.stdout || `release-notes set-performance exited ${upd.status}`)
    console.error(upd.stdout.trim())
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
