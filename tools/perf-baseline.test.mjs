import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  formatPairedBaselineMarkdown,
  median,
  resolvePreviousSnapshot,
  summarizePairedRounds,
  summarizeSeries,
} from './perf-baseline.mjs'
import { renderNotes, upsertPerformanceSection } from './release-notes.mjs'

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url))
const LEVELS = ['Minimal', 'Low', 'Medium', 'High', 'Cinematic', 'Ultra']

function makeMeasurement(baseTotalByBackend, loadShift = 0, loads = [2.0 + loadShift, 2.5 + loadShift]) {
  const rows = []
  for (const [backend, label] of [['webgpu', 'WebGPU'], ['webgl', 'WebGL 2']]) {
    for (let level = 0; level < 6; level++) {
      const base = baseTotalByBackend[backend][level] + loadShift
      rows.push({
        backend,
        label,
        level,
        name: LEVELS[level],
        scriptP50: +(base * 0.4).toFixed(2),
        tailP50: +(base * 0.6).toFixed(2),
        totalP50: +base.toFixed(2),
        totalP95: +(base * 1.4).toFixed(2),
        gpuSpanP50: +(base * 0.5).toFixed(2),
      })
    }
  }
  return { loads, loadMin: Math.min(...loads), loadMax: Math.max(...loads), rows }
}

test('median and summarizeSeries compute exact median and spread across rounds', () => {
  assert.equal(median([10, 30, 20]), 20)
  assert.equal(median([10, 20]), 15)
  assert.equal(median([]), null)
  assert.deepEqual(summarizeSeries([12.1, 16.5, 13.0]), { median: 13, min: 12.1, max: 16.5, spread: 4.4, values: [12.1, 16.5, 13] })
})

test('summarizePairedRounds cancels load swings between rounds and emits clean release-notes Markdown', () => {
  const prevBases = { webgpu: [10, 12, 14, 16, 20, 22], webgl: [11, 13, 15, 17, 22, 24] }
  const currBases = { webgpu: [10, 12, 14, 16, 20, 22], webgl: [11, 13, 15, 17, 22, 24] }
  // Simulate a +4.00 ms machine load jump in Round 2 affecting both builds together cleanly.
  const rounds = [
    { round: 1, order: ['previous', 'current'], previous: makeMeasurement(prevBases, 0.0), current: makeMeasurement(currBases, 0.0) },
    { round: 2, order: ['current', 'previous'], previous: makeMeasurement(prevBases, 4.0), current: makeMeasurement(currBases, 4.1) },
    { round: 3, order: ['previous', 'current'], previous: makeMeasurement(prevBases, 1.0), current: makeMeasurement(currBases, 0.9) },
  ]
  const summary = summarizePairedRounds(rounds)
  assert.equal(summary.roundsCount, 3)
  assert.deepEqual(summary.orderSequence, ['AB', 'BA', 'AB'])
  assert.equal(summary.rows.length, 12)
  assert.equal(summary.rows[0].deltaTotalP50.median, 0)
  assert.equal(summary.rows[0].deltaTotalP50.min, -0.1)
  assert.equal(summary.rows[0].deltaTotalP50.max, 0.1)

  const md = formatPairedBaselineMarkdown({
    currentVersion: 'v26.11.2908',
    previousVersion: 'v26.11.2807',
    browserVersion: '158.0.0.0',
    cpuModel: 'Apple M2 Max',
    platform: 'darwin',
    arch: 'arm64',
    summary,
  })
  assert.doesNotMatch(md, /[–—]/)
  for (const line of md.split('\n')) if (!/^\|[-:|]+\|$/.test(line)) assert.doesNotMatch(line, /--/)
  const tableRows = md.split('\n').filter((l) => /^\| (WebGPU|WebGL 2) \|/.test(l))
  assert.equal(tableRows.length, 12)

  // Verify the generated Markdown section renders cleanly in production release notes.
  const row = { version: 'v26.11.2908', milestone: 'm-sea-wind-2908', commit: '2a114903', time: '2026-11-29 12:37 PST', channel: 'production' }
  const notes = [
    '## Mira v26.11.2908', '', 'Deck line.', '', 'Public release at 12:37pm Pacific on 29 November 2026, live at https://mira.cc/.', '',
    '### The story so far', '', 'Story.', '', '### Features', '', '- Feature.', '', '### Fixes', '', '- Fix.', '',
    '### Handling', '', '- Unchanged.', '', '### Play', '', 'Open https://mira.cc/.', '', '### Known issues', '', '- None.',
  ].join('\n')
  const updated = upsertPerformanceSection(notes, md)
  const rendered = renderNotes(updated, row)
  assert.match(rendered, /#### Frame cost, measured on v26\.11\.2908 against v26\.11\.2807/)
  assert.ok(rendered.indexOf('### Performance') < rendered.indexOf('### Known issues'))
})

test('resolvePreviousSnapshot resolves latest production release from releases.tsv and precedes properly', () => {
  const root = mkdtempSync(join(tmpdir(), 'mira-resolve-prev-'))
  try {
    const stableDir = join(root, 'stable')
    for (const [id, ver] of [['snap-2807', 'v26.11.2807'], ['snap-2606', 'v26.11.2606'], ['snap-2908', 'v26.11.2908']]) {
      mkdirSync(join(stableDir, id, 'dist'), { recursive: true })
      writeFileSync(join(stableDir, id, 'dist/build.json'), JSON.stringify({ id, version: ver, commit: 'abcdef1' }))
    }
    const releasesTsvPath = join(stableDir, 'releases.tsv')
    writeFileSync(releasesTsvPath, [
      'release-135\t2026-11-26 16:48 PST\thttps://mira.cc/\tm-2606\teee10bfe\tw2\tsnap-2606',
      'release-158\t2026-11-29 00:47 PST\thttps://mira.cc/\tm-2807\t80076ebc\tw3\tsnap-2807',
    ].join('\n') + '\n')
    const betasTsvPath = join(root, 'betas.tsv')
    writeFileSync(betasTsvPath, 'v26.11.2908\tm-2908\t2a114903\t2026-11-29 12:37 PST\tsnap-2908\tfp\n')
    const historyTsvPath = join(root, 'history.tsv')
    writeFileSync(historyTsvPath, '')

    const forBeta = resolvePreviousSnapshot(join(stableDir, 'snap-2908'), { stableDir, betasTsvPath, releasesTsvPath, historyTsvPath })
    assert.equal(forBeta.id, 'snap-2807')
    assert.equal(forBeta.version, 'v26.11.2807')

    const forProd = resolvePreviousSnapshot(join(stableDir, 'snap-2807'), { stableDir, betasTsvPath, releasesTsvPath, historyTsvPath })
    assert.equal(forProd.id, 'snap-2606')
    assert.equal(forProd.version, 'v26.11.2606')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('upsertPerformanceSection and set-performance CLI insert, replace idempotently, and validate wording', () => {
  const sampleMd = '#### Frame cost, measured on v26.11.2908 against v26.11.2807\n\nTable here.'
  const withPerf = '## Mira v26.11.2908\n\nDeck\n\n### Features\n\n- A\n\n### Performance\n\n- Bullet.\n\n### Known issues\n\n- K\n'
  const first = upsertPerformanceSection(withPerf, sampleMd)
  assert.match(first, /- Bullet\.\n\n#### Frame cost, measured on v26\.11\.2908 against v26\.11\.2807\n\nTable here\.\n\n### Known issues/)
  const second = upsertPerformanceSection(first, sampleMd.replace('Table here.', 'Updated table.'))
  assert.equal((second.match(/#### Frame cost/g) ?? []).length, 1)
  assert.match(second, /Updated table\./)

  assert.throws(() => upsertPerformanceSection(withPerf, 'Bad \u2014 dash'), /dash/)
  assert.throws(() => upsertPerformanceSection(withPerf, 'Player laser hit test'), /wording rule/)

  const tmp = mkdtempSync(join(tmpdir(), 'mira-set-perf-'))
  try {
    const notesFile = join(tmp, 'v26.11.2908.md')
    const fcFile = join(tmp, 'frame-cost.md')
    writeFileSync(notesFile, withPerf)
    writeFileSync(fcFile, sampleMd)
    const run = spawnSync(process.execPath, [join(TOOLS_DIR, 'release-notes.mjs'), 'set-performance', 'v26.11.2908', fcFile, '--file', notesFile], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.match(readFileSync(notesFile, 'utf8'), /Table here\./)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
