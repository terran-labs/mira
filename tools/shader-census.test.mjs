import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { census } from './shader-census.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-census-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'verified'))
  return (file, rows) => {
    const path = join(dir, file)
    writeFileSync(path, file.endsWith('.jsonl') ? rows.map(r => JSON.stringify(r)).join('\n') : JSON.stringify({ rows }))
    return path
  }
}

test('uses verified timings and excludes lobby and later gear from the required tail', t => {
  const write = fixture(t)
  const rows = ['A', 'B', 'B', 'A'].map((kind, i) => ({
    label: 'visit' + (i % 2), kind, commit: kind.repeat(40), world: 'Mire', reveal: 1800,
    pre: [7329.6, 8005.7, 8023.8, 7309][i], drive: [10878, 11568, 11568, 10878][i],
  }))
  const report = write('report.json', rows)
  write('verified/timings.jsonl', rows.map(({ label, commit }) => ({ label, commit,
    steps: [{ startMs: 100 }, { name: 'late shaders', startMs: 500 }, { name: 'pipeline wait', startMs: 1400 }] })))
  write('verified/entry.jsonl', rows.map(({ label, commit, kind }, i) => ({ label, commit, pipes: [
    { name: 'lobby', start: 40, end: 1750 },
    { name: 'terrain', start: 200, end: 800 },
    { name: 'renderPipeline_' + (kind === 'A' ? 'mantle' : 'Waft eyes and hands') + '_' + i, start: 300, end: [900, 999, 1105, 900][i] },
    { name: 'gear', start: 1300, end: 1400 },
    { name: 'late', start: 1800, end: 1950 },
  ] })))
  const result = census([report])
  assert.match(result, /Mire \| 2\/2 \| 3 \(0\) \| 1 \(0\) \| n\/a \| 8015 \(\+695\) \| 11568 \(\+690\) \| 200 \(0\) \| 952 \(\+152\)/)
  assert.match(result, /Waft eyes and hands 252 \(\+152\).*Review.*new tail Waft eyes and hands/)
  assert.match(result, /Tropic .*Missing visits/)
  assert.doesNotMatch(result, /lobby|_hands_1/)
})

test('reports drive independently and never invents pipelines for report only data', t => {
  const write = fixture(t)
  const file = write('report.json', [
    { world: 'Mars', kind: 'A', pre: 6235.2, drive: 9410.6 },
    { world: 'ares', kind: 'B', pre: 6389.15, drive: 9873.95 },
  ])
  assert.match(census([file]), /Rift \| 1\/1 \| n\/a \| n\/a \| n\/a \| 6389 \(\+154\) \| 9874 \(\+463\).*Review\*\* drive \+463/)
})

test('accepts two captures or pinned revisions, distinguishes late requests and applies strict limits', t => {
  const write = fixture(t)
  const visit = (commit, pre, start) => ({ planet: 'ice', commit, inView: start === 700 ? 1 : 0,
    startup: { playRequestMs: 10, firstRevealMs: 700, entryPrecompileMs: pre, firstPlayableFrameMs: 800 },
    pipes: [{ name: 'snow|ice', start, end: start + 6 }] })
  const a = visit('abcdef123', 200, 100), b = visit('deadbeef0', 500, 700)
  const pair = [write('a.jsonl', [a]), write('b.jsonl', [b])]
  const combined = write('both.jsonl', [b, a])
  const cli = fileURLToPath(new URL('./shader-census.mjs', import.meta.url))
  const out = execFileSync(process.execPath, [cli, ...pair], { encoding: 'utf8' }).trim()
  assert.equal(out, census([combined], { base: a.commit, head: b.commit }))
  assert.match(out, /Glacial .*0 \(-1\) \| 1 \(\+1\).*Review\*\* in view \+1/)
  assert.doesNotMatch(out, /precompile \+300/)
  assert.throws(() => census([combined], { base: 'abc1234', head: b.commit }), /Missing or ambiguous/)
  assert.throws(() => census([combined, pair[1]]), /Mixed revisions/)
})
