import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_THRESHOLD_MS,
  formatReport,
  scanDirectory,
  scanSource,
} from './short-test-timeouts.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('detects short test timeouts in numeric, underscored, expression, const, and options-object forms', () => {
  const src = [
    `import { it, test } from 'vitest'`,
    `const SHORT = 15_000`,
    `it('plain numeric', () => {}, 15000)`,
    `test('underscored', () => {}, 20_000)`,
    `it('options third arg', () => {}, { timeout: 12_500 })`,
    `test('options second arg', { timeout: 8000 }, () => {})`,
    `it.only('const timeout', () => {}, SHORT)`,
    `test.concurrent('math expression', () => {}, 10 * 1000)`,
  ].join('\n')

  const hits = scanSource('tests/sample.test.ts', src)
  assert.deepEqual(
    hits.map(({ line, ms, seconds, kind }) => ({ line, ms, seconds, kind })),
    [
      { line: 3, ms: 15000, seconds: 15, kind: 'it' },
      { line: 4, ms: 20000, seconds: 20, kind: 'test' },
      { line: 5, ms: 12500, seconds: 12.5, kind: 'it' },
      { line: 6, ms: 8000, seconds: 8, kind: 'test' },
      { line: 7, ms: 15000, seconds: 15, kind: 'it.only' },
      { line: 8, ms: 10000, seconds: 10, kind: 'test.concurrent' },
    ],
  )
})

test('detects short lifecycle hook timeouts across beforeAll, afterAll, beforeEach, and afterEach', () => {
  const src = [
    `beforeAll(async () => {}, 25_000)`,
    `afterAll(() => {}, 5000)`,
    `beforeEach(() => {}, { timeout: 12_000 })`,
    `afterEach(() => {}, 30 * 1_000)`,
  ].join('\n')

  const hits = scanSource('tests/hooks.test.ts', src)
  assert.deepEqual(
    hits.map(({ line, ms, kind }) => ({ line, ms, kind })),
    [
      { line: 1, ms: 25000, kind: 'beforeAll' },
      { line: 2, ms: 5000, kind: 'afterAll' },
      { line: 3, ms: 12000, kind: 'beforeEach' },
      { line: 4, ms: 30000, kind: 'afterEach' },
    ],
  )
})

test('detects curried it.each, test.each, tagged template .each, .for, and .skipIf calls', () => {
  const src = [
    `it.each([1, 2])('row %d', () => {}, 15_000)`,
    `test.concurrent.each(['a'])('row %s', { timeout: 20_000 }, () => {})`,
    'it.each`\n  a | b\n  ${1} | ${2}\n`("table", () => {}, 10_000)',
    `test.for([1])('for row', () => {}, 30_000)`,
    `it.skipIf(false)('conditional', () => {}, 45_000)`,
    `describe('short suite', { timeout: 25_000 }, () => {})`,
  ].join('\n')

  const hits = scanSource('tests/curried.test.ts', src)
  assert.deepEqual(
    hits.map(({ line, ms, kind }) => ({ line, ms, kind })),
    [
      { line: 1, ms: 15000, kind: 'it.each' },
      { line: 2, ms: 20000, kind: 'test.concurrent.each' },
      { line: 6, ms: 10000, kind: 'it.each' },
      { line: 7, ms: 30000, kind: 'test.for' },
      { line: 8, ms: 45000, kind: 'it.skipIf' },
      { line: 9, ms: 25000, kind: 'describe' },
    ],
  )
})

test('allows >= 60s timeouts silently and ignores internal waits, timers, Playwright calls, and unrelated numbers', () => {
  const src = [
    `import { it, test, beforeAll, vi } from 'vitest'`,
    `beforeAll(async () => {}, 60_000)`,
    `it('exactly 60s', () => {}, 60_000)`,
    `test('above 60s', () => {}, 120_000)`,
    `it('options 60s', { timeout: 60_000 }, () => {})`,
    `it('internal waits and helpers', async () => {`,
    `  await vi.waitFor(() => true, { timeout: 5000, interval: 10 })`,
    `  await vi.waitUntil(() => true, { timeout: 20_000, interval: 1 })`,
    `  await waitFor(() => true, { timeout: 3000 })`,
    `  await new Promise(r => setTimeout(r, 1500))`,
    `  await page.waitForFunction(() => true, null, { timeout: 10_000 })`,
    `  const arr = [100, 5000, 20_000]`,
    `  helper('name', () => {}, 5000)`,
    `  // it('commented out', () => {}, 1000)`,
    `  const text = "it('string literal', () => {}, 1000)"`,
    `})`,
  ].join('\n')

  const hits = scanSource('tests/clean.test.ts', src)
  assert.deepEqual(hits, [])
})

test('formats clean and non-empty reports and CLI always exits 0 (report only)', () => {
  assert.equal(formatReport({ findings: [], thresholdMs: DEFAULT_THRESHOLD_MS }), 'short test time limits (< 60s): none (0)')
  assert.equal(
    formatReport({
      findings: [
        { file: 'tests/a.test.ts', line: 12, ms: 20000, seconds: 20, kind: 'it' },
        { file: 'tests/b.test.ts', line: 5, ms: 12500, seconds: 12.5, kind: 'beforeAll' },
      ],
      thresholdMs: DEFAULT_THRESHOLD_MS,
    }),
    'short test time limits (< 60s): 2\n  tests/a.test.ts:12 20s (it)\n  tests/b.test.ts:5 12.5s (beforeAll)',
  )

  const dir = mkdtempSync(join(tmpdir(), 'short-timeouts-'))
  try {
    writeFileSync(join(dir, 'bad.test.ts'), `it('too short', () => {}, 15_000)\n`)
    const jsonOut = join(dir, 'out.json')
    const r = spawnSync(
      process.execPath,
      [join(REPO, 'tools/short-test-timeouts.mjs'), '--dir', dir, '--json-out', jsonOut],
      { cwd: REPO, encoding: 'utf8' },
    )
    assert.equal(r.status, 0, 'scanner must never fail a run even when short timeouts are present')
    assert.match(r.stdout, /short test time limits \(< 60s\): 1/)
    assert.match(r.stdout, /:1 15s \(it\)/)
    const written = JSON.parse(readFileSync(jsonOut, 'utf8'))
    assert.equal(written.findings.length, 1)
    assert.equal(written.findings[0].ms, 15000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('handles non-block callbacks, trailing commas, comments, and helper-wrapped tests', () => {
  const src = [
    `const fn = () => {}`,
    `beforeAll(fn, 15_000)`,
    `it('identifier callback', fn, 12_000)`,
    `test('expression arrow', () => 1 + 1, 9_000,)`,
    `function runCase(label: string) {`,
    `  it(label, () => {`,
    `    const ok = true`,
    `  } /* note */, 18_000,)`,
    `}`,
  ].join('\n')

  const hits = scanSource('tests/edge-shapes.test.ts', src)
  assert.deepEqual(
    hits.map(({ line, ms, kind }) => ({ line, ms, kind })),
    [
      { line: 2, ms: 15000, kind: 'beforeAll' },
      { line: 3, ms: 12000, kind: 'it' },
      { line: 4, ms: 9000, kind: 'test' },
      { line: 8, ms: 18000, kind: 'it' },
    ],
  )
})

test('scans real repository tests/ cleanly without false positives and verifies cave-wall-spring-stripes-1561.test.ts has zero short limits', () => {
  // Removing the 20_000 limit in cave-wall-spring-stripes-1561.test.ts (#1627) leaves zero short limits there.
  const stripes = 'tests/world/cave-wall-spring-stripes-1561.test.ts'
  assert.deepEqual(scanSource(stripes, readFileSync(join(REPO, stripes), 'utf8')), [])

  // Real vi.waitUntil(..., { timeout: 20_000 }) in lizards-stay-home.test.ts must never be flagged.
  const lizards = 'tests/build/lizards-stay-home.test.ts'
  assert.deepEqual(scanSource(lizards, readFileSync(join(REPO, lizards), 'utf8')), [])

  // Full repo scan stays fast, structurally valid, and report-only (never fails future branches adding a short limit).
  const result = scanDirectory({ root: REPO, dir: 'tests' })
  assert.ok(result.filesScanned > 1000, `expected >1000 test files scanned, got ${result.filesScanned}`)
  for (const hit of result.findings) {
    assert.equal(typeof hit.file, 'string')
    assert.ok(Number.isInteger(hit.line) && hit.line > 0)
    assert.ok(hit.ms >= 0 && hit.ms < DEFAULT_THRESHOLD_MS)
  }
  assert.equal(typeof formatReport(result), 'string')
})
