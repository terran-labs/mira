import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveStable } from './serve-stable.mjs'
import {
  MIN_PRODUCTION_TIMEOUT_S,
  REQUIRED_PRODUCTION_CHECKS,
  parseCaveDriveReport,
  finishProductionTier,
  runCaveDriveReport,
  runCommand,
  TIER_TIMEOUT_DEFAULTS,
  failureExcerpt,
  formatSummary,
  parseBrowserChecks,
  describeUltraProbe,
  parseGlErrorProbe,
  parseNetSmoke,
  parsePublicCheck,
  parseQualityFrameCost,
  parseReconnectCheck,
  parseRuntimeAssets,
  parseToolTests,
  parseTypecheck,
  parseVehicleSwitchCost,
  parseVitest,
  resolveTierTimeout,
  validateProductionReceipt,
  checkNexusSuite,
  nexusSuiteHowTo,
  readNexusCaveReport,
  nexusCaveHowTo,
  formatReportRow,
} from './release-tiers.mjs'

test('failureExcerpt keeps every Vitest failure name and the output tail', () => {
  const first = ' FAIL  tests/first.test.ts > first failure'
  const second = ' FAIL  tests/second.test.ts > second failure'
  const stack = Array.from({ length: 30 }, (_, i) => `stack frame ${i}`)
  const output = ['routine output', `\x1b[31m${first}\x1b[0m`, ...stack, second, 'exit 1'].join('\n')
  const excerpt = failureExcerpt(output)
  assert.equal(excerpt[0], first)
  assert.equal(excerpt.filter(line => line === second).length, 1)
  assert.equal(excerpt.at(-1), 'exit 1')
  assert.ok(!excerpt.includes('routine output'))
})

test('resolveTierTimeout enforces defaults and rejects short production limits', () => {
  assert.deepEqual(resolveTierTimeout('branch', {}), { ok: true, timeoutS: TIER_TIMEOUT_DEFAULTS.branch, source: 'default' })
  assert.deepEqual(resolveTierTimeout('beta', {}), { ok: true, timeoutS: TIER_TIMEOUT_DEFAULTS.beta, source: 'default' })
  assert.deepEqual(resolveTierTimeout('production', {}), { ok: true, timeoutS: TIER_TIMEOUT_DEFAULTS.production, source: 'default' })

  const shortProd = resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '1800' })
  assert.equal(shortProd.ok, false)
  assert.match(shortProd.reason, new RegExp(String(MIN_PRODUCTION_TIMEOUT_S)))

  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '1800' }, { allowShortTimeout: true }).ok, true)
  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '7200' }).ok, true)
  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '0' }).ok, true)
  assert.equal(resolveTierTimeout('beta', { MIRA_HEAVY_TIMEOUT_S: '-5' }).ok, false)
  assert.equal(resolveTierTimeout('beta', { MIRA_HEAVY_TIMEOUT_S: 'abc' }).ok, false)
})

test('parseTypecheck accepts exit 0 and rejects non-zero', () => {
  assert.deepEqual(parseTypecheck('', 0), { ok: true, counted: '0 errors' })
  assert.deepEqual(parseTypecheck('> tsc --noEmit\n\ntypecheck: 2778 files of ours in the program, typescript 7.0.2\n', 0), { ok: true, counted: '0 errors in 2778 files' })
  assert.equal(parseTypecheck('error TS2304', 2).ok, false)
})

test('parseVitest uses final summary with skips and rejects truncated or missing counts', () => {
  const withProgress = [
    '\x1b[33mTest Files  0 passed (1)\x1b[39m',
    '     Tests  0 passed (14)',
    ' Test Files  1 passed (1)',
    '      Tests  14 passed (14)',
  ].join('\n')
  const ok = parseVitest(withProgress, 0)
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, 'files 1/1, tests 14/14')

  const fullWithSkip = ' Test Files  64 passed (64)\n      Tests  3281 passed | 1 skipped (3282)\n'
  const okSkip = parseVitest(fullWithSkip, 0)
  assert.equal(okSkip.ok, true)
  assert.equal(okSkip.counted, 'files 64/64, tests 3281/3282, 1 skipped')

  assert.equal(parseVitest(' Test Files  26 passed (51)\n      Tests  120 passed (250)\n', 0).ok, false)
  assert.equal(parseVitest(' Test Files  0 passed (0)\n      Tests  0 passed (0)\n', 0).ok, false)
  assert.equal(parseVitest('no summary printed', 0).ok, false)
})

test('parseToolTests requires both node and python summaries with full passing tallies', () => {
  const okOut = [
    'Ran 24 tests in 41.2s',
    '',
    'OK',
    'ℹ tests 194',
    'ℹ suites 0',
    'ℹ pass 194',
    'ℹ fail 0',
    'ℹ cancelled 0',
    'ℹ skipped 0',
    'ℹ todo 0',
  ].join('\n')
  const ok = parseToolTests(okOut, 0)
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, 'node 194/194, python 24/24')

  assert.equal(parseToolTests('# tests 10\n# pass 10\n# fail 0\n', 0).ok, false)
  assert.equal(parseToolTests('Ran 24 tests in 1.0s\n\nOK\nℹ tests 10\nℹ pass 9\nℹ fail 0\n', 0).ok, false)
  assert.equal(parseToolTests(okOut.replace('ℹ fail 0', 'ℹ fail 1'), 0).ok, false)
})

test('parseBrowserChecks catches truncated runs like 26/51 even on exit 0', () => {
  const expectedNames = Array.from({ length: 10 }, (_, i) => `check-${i}`)
  const full = expectedNames.map((n) => `PASS  ${n.padEnd(24)} 10 s`).join('\n') + '\n10 of 10 passed in 2 min.\n'
  const ok = parseBrowserChecks(full, 0, { expectedNames })
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, '10/10 checks passed')

  const truncatedNames = Array.from({ length: 51 }, (_, i) => `check-${i}`)
  const cutAt26 = truncatedNames.slice(0, 26).map((n) => `PASS  ${n} 5 s`).join('\n')
  const shortRun = parseBrowserChecks(cutAt26, 0, { expectedNames: truncatedNames })
  assert.equal(shortRun.ok, false)
  assert.equal(shortRun.counted, '26/51 checks passed')

  const duplicateNames = Array(10).fill('PASS  check-0 1 s').join('\n')
  assert.equal(parseBrowserChecks(duplicateNames, 0, { expectedNames }).ok, false)
})

test('parseGlErrorProbe requires both webgl and webgpu clean lines and marker', () => {
  const clean = [
    'webgl: entry at frame 42',
    'webgl: GL errors by phase {}',
    'webgl: built in play 0 {}',
    'webgl: page errors 0 []',
    'webgpu: entry at frame 40',
    'webgpu: GL errors by phase {}',
    'webgpu: built in play 0 {}',
    'webgpu: page errors 0 []',
    'GL ERROR PROBE: clean',
  ].join('\n')
  assert.deepEqual(parseGlErrorProbe(clean, 0), { ok: true, counted: '2/2 backends clean (0 GL errors, 0 built in play)', cleanBackends: 2 })

  const missingWebGpu = clean.split('\n').filter((l) => !l.startsWith('webgpu:')).join('\n')
  assert.equal(parseGlErrorProbe(missingWebGpu, 0).ok, false)
  assert.equal(parseGlErrorProbe(clean.replace('webgl: built in play 0 {}', 'webgl: built in play 1 {"play":["p"]}'), 0).ok, false)
  assert.equal(parseGlErrorProbe(clean.replace('webgl: GL errors by phase {}', 'webgl: GL errors by phase {\n "play: err": {}\n}'), 0).ok, false)
})

test('describeUltraProbe names what Ultra built, and never reads an unfinished run as clean', () => {
  const run = (built) => `webgpu: GL errors by phase {}\nwebgpu: built in play ${built}\nwebgpu: page errors 0 []`
  assert.equal(describeUltraProbe(run('0 {}'), 0), 'Ultra, report only: 0 built in play')
  assert.equal(
    describeUltraProbe(run('3 {"effects dropped":["graph a","pipeline a"],"effects back":["graph b"]}'), 1),
    'Ultra, report only: LOOK AT THIS: 3 built in play (effects dropped 2, effects back 1)',
  )
  assert.match(describeUltraProbe('webgpu: 26 s dwell, 0 native builds []', 1), /did not finish \(exit 1\)/)
  assert.match(describeUltraProbe(run('0 {}'), 1), /LOOK AT THIS: 0 built in play, but the probe failed/)
  assert.match(describeUltraProbe(`webgpu: effects dropped did not happen (post effects are full, expected base)\n${run('0 {}')}`, 1), /LOOK AT THIS: effects dropped did not happen/)
  assert.equal(describeUltraProbe(run('2 {"second world":["graph canopy","pipeline canopy"]}'), 1), 'Ultra, report only: LOOK AT THIS: 2 built in play (second world 2)')
  assert.match(describeUltraProbe(`webgpu: second world did not happen (archipelago was not entered in 120 s)\n${run('0 {}')}`, 1), /LOOK AT THIS: second world did not happen/)
})

test('parseQualityFrameCost requires 6 WebGPU + 6 WebGL 2 rows with finite metrics and rejects partial tables', () => {
  const makeRow = (b, q, gpu = '2.50') => `| ${b} | ${q} | 1.10 | 0.80 | 1.90 | 2.40 | ${gpu} |`
  const levels = ['Minimal', 'Low', 'Medium', 'High', 'Cinematic', 'Ultra']
  const full = [
    'Frame cost (ms), v26.11.2908. Chrome 130, Apple M3, darwin arm64.',
    '| Backend | Quality | Script p50 | GPU tail p50 | Total p50 | Total p95 | GPU span p50 |',
    '|---|---|---|---|---|---|---|',
    ...levels.map((q) => makeRow('WebGPU', q)),
    ...levels.map((q) => makeRow('WebGL 2', q, 'n/a')),
    '96 frames per row in two interleaved blocks.',
  ].join('\n')
  const ok = parseQualityFrameCost(full, 0)
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, '12/12 rows (WebGPU 6/6, WebGL 2 6/6)')

  const short11 = full.split('\n').filter((l) => !l.includes('| WebGL 2 | Ultra |')).join('\n')
  assert.equal(parseQualityFrameCost(short11, 0).ok, false)
  assert.equal(parseQualityFrameCost(full, 0, { expectedRows: 30 }).ok, false)
  assert.equal(parseQualityFrameCost(full.replace('| 1.10 |', '| n/a |'), 0).ok, false)
})

test('parseVehicleSwitchCost rejects short counts, invalid rows, and built pipelines on exit 0', () => {
  const row = (b, r, from, to) => `${b} L3 ${r} ${from} -> ${to}: pipelines 0, frames drawn 120, swap 0.4 ms, worst script 4.0 ms (quiet 3.0) [], orbit -90.0°/5.0°, swap jump 0.1°/0.0°`
  const pairs = [['buggy', 'jet'], ['jet', 'hovercraft'], ['hovercraft', 'buggy'], ['buggy', 'hovercraft'], ['hovercraft', 'jet'], ['jet', 'buggy']]
  const lines = []
  for (const b of ['webgpu', 'webgl']) {
    for (const r of ['first', 'repeat']) {
      for (const [f, t] of pairs) lines.push(row(b, r, f, t))
    }
  }
  const ok = parseVehicleSwitchCost(lines.join('\n') + '\nOK: 24 switches, no pipelines built in play\n', 0, { expectedSwitches: 24 })
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, '24/24 switches (0 pipelines built in play)')

  const cut = lines.slice(0, 18).join('\n') + '\nOK: 18 switches, no pipelines built in play\n'
  assert.equal(parseVehicleSwitchCost(cut, 0, { expectedSwitches: 24 }).ok, false)

  const withInvalid = [lines[0].replace('pipelines 0', 'invalid: camera orbit did not move; pipelines 0'), ...lines.slice(1)].join('\n') + '\nOK: 24 switches, no pipelines built in play\n'
  assert.equal(parseVehicleSwitchCost(withInvalid, 0, { expectedSwitches: 24 }).ok, false)

  const withBuilt = [lines[0].replace('pipelines 0', 'pipelines 2'), ...lines.slice(1)].join('\n') + '\nOK: 24 switches, no pipelines built in play\n'
  assert.equal(parseVehicleSwitchCost(withBuilt, 0, { expectedSwitches: 24 }).ok, false)
})

test('parseNetSmoke, parseRuntimeAssets, parseReconnectCheck, and parsePublicCheck reject incomplete counts on exit 0', () => {
  const smokeOk = Array.from({ length: 35 }, (_, i) => `PASS check ${i} {}`).join('\n') +
    '\nNET SMOKE SUMMARY steps passed 10/10; drops ridden through 0; connection errors 0; step retries 0/2\nNET SMOKE OK, screenshot /tmp/x.png\n'
  assert.equal(parseNetSmoke(smokeOk, 0).ok, true)
  assert.equal(parseNetSmoke(smokeOk.replace('10/10', '9/10'), 0).ok, false)
  assert.equal(parseNetSmoke(Array.from({ length: 10 }, (_, i) => `PASS check ${i} {}`).join('\n') + '\nNET SMOKE SUMMARY steps passed 10/10;\nNET SMOKE OK\n', 0).ok, false)

  const assetsOk = [
    '  ok   load and reach the lobby',
    '  ok   open the vehicle panel and preview every vehicle (buggy)',
    '  ok   drop into the world {"connected":true}',
    '  ok   drive {"ticks":100}',
    '  ok   change gear and use each tool (laser)',
    '  ok   return to the lobby and visit each panel (index)',
    '  ok   sweep styles and images for inlined binaries (0)',
    '  ok   font faces and the weights the page renders (4 faces loaded)',
    '  ok   page errors',
    'Runtime assets OK: nothing binary loaded outside the allowlist.',
  ].join('\n')
  assert.equal(parseRuntimeAssets(assetsOk, 0).ok, true)
  assert.equal(parseRuntimeAssets(assetsOk.split('\n').slice(3).join('\n'), 0).ok, false)

  const reconOk = Array.from({ length: 6 }, (_, i) => `PASS step ${i} {}`).join('\n') + '\nRECONNECT CHECK OK\n'
  assert.equal(parseReconnectCheck(reconOk, 0).ok, true)
  assert.equal(parseReconnectCheck(reconOk.split('\n').slice(2).join('\n'), 0).ok, false)

  const pubFiltered = 'HTTPS ok, certificate verified: https://beta.mira.cc/\nWSS ok: upgrade to /ws on beta.mira.cc\nPUBLIC CHECK OK 7 checks at https://beta.mira.cc/\n'
  assert.equal(parsePublicCheck(pubFiltered, 0).ok, true)
  assert.equal(parsePublicCheck(pubFiltered.replace('7 checks', '5 checks'), 0).ok, false)
  const pubRaw = Array.from({ length: 7 }, (_, i) => `PASS step ${i}`).join('\n') + '\nPUBLIC CHECK OK 7 checks at https://beta.mira.cc/\n'
  assert.equal(parsePublicCheck(pubRaw, 0).ok, true)
  assert.equal(parsePublicCheck(pubRaw.replace('PASS step 0\n', ''), 0).ok, false)
})

test('validateProductionReceipt verifies id, fingerprint, checks, and browser-core count', () => {
  const receipt = {
    tier: 'production',
    id: '20261129-123416-2a114903',
    fingerprint: 'abc123',
    passed: true,
    timeoutS: 7200,
    checks: REQUIRED_PRODUCTION_CHECKS.map((name) => ({
      name,
      ok: true,
      counted: 'ok',
      ...(name === 'browser-core' ? { expected: 10 } : {}),
    })),
  }
  assert.equal(validateProductionReceipt(receipt, { id: '20261129-123416-2a114903', fingerprint: 'abc123', expectedBrowserChecks: 10 }).valid, true)
  assert.equal(validateProductionReceipt(receipt, { id: '20261129-123416-2a114903', fingerprint: 'different', expectedBrowserChecks: 10 }).valid, false)
  assert.equal(validateProductionReceipt(receipt, { id: '20261129-123416-2a114903', fingerprint: 'abc123', expectedBrowserChecks: 11 }).valid, false)
  assert.equal(validateProductionReceipt({ ...receipt, checks: receipt.checks.slice(0, 6) }, { id: '20261129-123416-2a114903', fingerprint: 'abc123', expectedBrowserChecks: 10 }).valid, false)
  assert.match(formatSummary({ ...receipt, fromReceipt: true }), /TIER SUMMARY \(production\): PASS \(7\/7 checks, heavy timeout 7200 s, receipt 20261129-123416-2a114903\)/)
})

test('release.sh wires beta tier before Freeze, beta live summary before BETA OK, and production tier before Deploy', () => {
  const release = readFileSync(new URL('./release.sh', import.meta.url), 'utf8')
  const at = (needle) => release.indexOf(needle)
  assert.ok(at('run_tier beta') > at('node tools/release-notes.mjs check "$CALVER"'))
  assert.ok(at('run_tier beta') < at('# --- Freeze'))
  assert.ok(at('summarize-beta-live') > at('tools/domain.sh check beta.mira.cc'))
  assert.ok(at('summarize-beta-live') < at('echo "BETA OK:'))
  assert.ok(at('run_tier production') > at('need_secrets wrangler.toml syn3h')) // rename-keep
  assert.ok(at('run_tier production') < at('# --- Deploy'))
  assert.ok(at('# --- Deploy') < at('\n  DEPLOYED=1\n'))
  // The unit suite runs on Nexus (#1050). The machine goes quiet only when something does run here, and
  // the function it calls is defined by then.
  assert.match(release, /\nif \[ -n "\$BETA" \] && \[ -z "\$RESUME" \]; then\n(?: {2}#.*\n)* {2}if \[ -n "\$\{MIRA_BETA_EXTRA_CHECKS:-\}\$\{MIRA_BETA_SUITE_ON_MAC:-\}" \]; then machine quiet; else machine running; fi\n/)
  assert.ok(at('machine() {') > 0 && at('machine() {') < at('run_tier beta'))
  // Production is checked in a browser too, so the machine goes quiet before its deploy (#832).
  assert.match(release, /\n {2}machine quiet\n {2}echo "Deploying from the frozen copy/)

  const fnStart = release.indexOf('run_tier() {')
  const fnEnd = release.indexOf('\n}\n', fnStart) + 3
  assert.ok(fnStart > 0 && fnEnd > fnStart)
  const runTierFn = release.slice(fnStart, fnEnd)

  const dir = mkdtempSync(join(tmpdir(), 'mira-run-tier-'))
  try {
    mkdirSync(join(dir, 'bin'))
    const calls = join(dir, 'calls')
    writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\necho "$MIRA_HEAVY_TIMEOUT_S|$*" >> "$CALLS"\n[ "${FAIL_TIER:-0}" = 0 ]\n', { mode: 0o755 })
    const invoke = (extraEnv, body) => spawnSync('/bin/sh', ['-eu', '-c', `fail() { echo "$*" >&2; exit 1; }\n${runTierFn}\n${body}`], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls, STUB: '', ...extraEnv },
    })

    const pass = invoke({ MIRA_HEAVY_TIMEOUT_S: '7200' }, 'run_tier beta')
    assert.equal(pass.status, 0, pass.stderr)
    assert.match(readFileSync(calls, 'utf8'), /7200\|tools\/release-tiers\.mjs beta/)

    const failRun = invoke({ FAIL_TIER: '1' }, 'run_tier production --frozen /tmp/x')
    assert.equal(failRun.status, 1)
    assert.match(failRun.stderr, /production test tier failed/)

    writeFileSync(calls, '')
    const stubRun = invoke({ STUB: '1' }, 'run_tier beta')
    assert.equal(stubRun.status, 0)
    assert.match(stubRun.stdout, /STUB: node tools\/release-tiers\.mjs beta/)
    assert.equal(readFileSync(calls, 'utf8'), '')

    const skipRun = invoke({ MIRA_SKIP_TIER: '1' }, 'run_tier production')
    assert.equal(skipRun.status, 0)
    assert.match(skipRun.stderr, /MIRA_SKIP_TIER=1 skipped/)
    assert.equal(readFileSync(calls, 'utf8'), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('serveStable serves a snapshot even when snapshot node_modules is a dangling symlink', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-dangling-stable-'))
  let app
  try {
    mkdirSync(join(dir, 'dist'), { recursive: true })
    mkdirSync(join(dir, 'server'), { recursive: true })
    mkdirSync(join(dir, 'shared'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'tsconfig.json'), '{}')
    writeFileSync(join(dir, 'dist/index.html'), 'frozen-dangling-ok')
    writeFileSync(join(dir, 'server/room.ts'), 'export class Room {}')
    writeFileSync(join(dir, 'server/util.ts'), 'export const roomName = (name: string) => name')
    writeFileSync(join(dir, 'shared/protocol.ts'), 'export const maxClientFrameBytes = () => 16384')
    symlinkSync(join(dir, 'missing-worktree-node_modules'), join(dir, 'node_modules'))

    app = await serveStable({ dir, port: 0 })
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'frozen-dangling-ok')
  } finally {
    if (app) await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The bug these catch (#1050): a beta freezes a commit whose unit suite did not pass, because the suite
// now runs on Nexus and the release only reads its result. A result for another commit, a failed one, or
// one that says PASS without the counts must never be accepted.
const nexusResult = (over = {}) => ({
  kind: 'nexus-suite', version: 1, commit: 'a'.repeat(40), tree: 'b'.repeat(40), verdict: 'PASS',
  checks: {
    typecheck: { exit: 0, output: '> mira@0.0.1 typecheck\n> tsc --noEmit\n' },
    'unit-suite': { exit: 0, output: ' Test Files  812 passed (812)\n      Tests  9120 passed | 4 skipped (9124)\n   Duration  402.11s\n' },
    'tool-tests': { exit: 0, output: 'ℹ tests 437\nℹ pass 437\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nRan 31 tests in 13.9s\n\nOK\nRan 2 tests in 0.001s\n\nOK (skipped=1)\n' },
  },
  finished: '2026-12-24T10:20:00-0800', wallS: 500, load: 30, cores: 32, queueJob: '1224-101500-suite-aaaaaaaaa',
  ...over,
})
const HEAD = { commit: 'a'.repeat(40), tree: 'b'.repeat(40) }

test('checkNexusSuite accepts a pass for the exact commit and counts it from the result lines', () => {
  const r = checkNexusSuite(nexusResult(), HEAD)
  assert.equal(r.passed, true, r.problems.join('; '))
  assert.deepEqual(r.checks.map((c) => [c.name, c.ok]), [['typecheck', true], ['unit-suite', true], ['tool-tests', true]])
  assert.equal(r.checks[1].counted, 'files 812/812, tests 9120/9124, 4 skipped')
  assert.equal(r.checks[2].counted, 'node 437/437, python 2/2')
})

test('checkNexusSuite refuses a result for another commit or another tree', () => {
  assert.equal(checkNexusSuite(nexusResult(), { ...HEAD, commit: 'c'.repeat(40) }).passed, false)
  assert.equal(checkNexusSuite(nexusResult(), { ...HEAD, tree: 'd'.repeat(40) }).passed, false)
  assert.match(checkNexusSuite(nexusResult(), { ...HEAD, commit: 'c'.repeat(40) }).problems[0], /it is for commit aaaaaaaaaaaa, not cccccccccccc/)
})

test('checkNexusSuite refuses a failed suite, a missing check and a PASS without its counts', () => {
  const failed = nexusResult({ verdict: 'FAIL' })
  failed.checks['unit-suite'] = { exit: 1, output: ' Test Files  1 failed | 811 passed (812)\n      Tests  2 failed | 9118 passed | 4 skipped (9124)\n' }
  const f = checkNexusSuite(failed, HEAD)
  assert.equal(f.passed, false)
  assert.match(f.problems.join('; '), /its verdict is FAIL/)
  assert.match(f.problems.join('; '), /unit-suite: .*2 failed tests/)

  const bare = nexusResult()
  bare.checks['unit-suite'] = { exit: 0, output: '' }
  assert.match(checkNexusSuite(bare, HEAD).problems.join('; '), /unit-suite: Vitest summary missing/)

  const short = nexusResult()
  delete short.checks['tool-tests']
  assert.match(checkNexusSuite(short, HEAD).problems.join('; '), /tool-tests: the result has no such check/)

  assert.equal(checkNexusSuite(null, HEAD).passed, false)
  assert.equal(checkNexusSuite({ kind: 'something-else' }, HEAD).passed, false)
})

test('a beta with no Nexus result fails closed and prints the lines to get one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-nexus-result-'))
  try {
    const run = (env, ...args) => spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'beta', ...args], {
      encoding: 'utf8', env: { ...process.env, MIRA_BETA_SUITE_ON_MAC: '', MIRA_NEXUS_SUITE_RESULT: '', ...env },
    })
    const none = run({}, '--nexus-result', join(dir, 'absent.json'))
    assert.equal(none.status, 1)
    assert.match(none.stderr, /NO NEXUS SUITE RESULT/)
    assert.match(none.stderr, /nexus-queue\.py add suite [0-9a-f]{40}/)
    assert.doesNotMatch(none.stdout, /-- typecheck: npm run typecheck/) // nothing was run here

    const wrong = join(dir, 'wrong.json')
    writeFileSync(wrong, JSON.stringify(nexusResult()))
    const other = run({}, '--nexus-result', wrong)
    assert.equal(other.status, 1)
    assert.match(other.stderr, /is not a pass for [0-9a-f]{40}/)
    assert.match(other.stdout, /TIER SUMMARY \(beta\): FAIL/)
    // ship.sh asks the same question first, before it waits for anything.
    const ask = (file) => spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'suite-result', '--nexus-result', file], { encoding: 'utf8' })
    assert.equal(ask(join(dir, 'absent.json')).status, 1)
    assert.match(ask(wrong).stderr, /NO PASS FROM NEXUS for [0-9a-f]{40} .*it is for commit aaaaaaaaaaaa/)
    const git = (rev) => spawnSync('git', ['rev-parse', rev], { encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname }).stdout.trim()
    const right = join(dir, 'right.json')
    writeFileSync(right, JSON.stringify(nexusResult({ commit: git('HEAD'), tree: git('HEAD^{tree}') })))
    const found = ask(right)
    assert.equal(found.status, 0, found.stderr)
    assert.match(found.stdout, /NEXUS SUITE FOUND for [0-9a-f]{40}: typecheck 0 errors; unit-suite files 812\/812/)
    assert.match(other.stdout, /NEXUS SUITE FAIL [0-9a-f]{40} job 1224-101500-suite-aaaaaaaaa: typecheck 0 errors; unit-suite files 812\/812/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  assert.match(nexusSuiteHowTo('f'.repeat(40), '/x/suite.json'), /add suite f{40}\n.* release <the id it prints>.*\n.* wait <the id it prints>/)
})

test('the cave drive report is counted from its table and never decides the tier', () => {
  const table = [
    '| World | Gravity | Mouths | Drives | Stopped short | Seconds |',
    '| --- | --- | --- | --- | --- | --- |',
    '| alpine 7 | 9.81 | 12 | 60 | 0 | 31 |',
    '| moon 1 | 1.62 | 4 | 20 | 0 | 9 |',
    '',
    'Every vehicle drove in through every mouth.',
  ].join('\n')
  assert.deepEqual(parseCaveDriveReport(table, 0), { ok: true, counted: '2 worlds, 80 drives, 0 stopped short' })
  const faulty = table.replace('| 4 | 20 | 0 | 9 |', '| 4 | 20 | 3 | 9 |')
  assert.deepEqual(parseCaveDriveReport(faulty, 1), { ok: false, counted: '2 worlds, 80 drives, 3 stopped short' })
  assert.equal(parseCaveDriveReport('Error: Cannot find module', 1).ok, false)

  const passing = { tier: 'production', passed: true, checks: [{ name: 'browser-core', ok: true, counted: '5/5' }] }
  const summary = formatSummary({ ...passing, reports: [{ name: 'cave-drive-report', ...parseCaveDriveReport(faulty, 1) }] })
  assert.match(summary, /TIER SUMMARY \(production\): PASS \(1\/1 checks/)
  assert.match(summary, /LOOK  cave-drive-report\s+2 worlds, 80 drives, 3 stopped short\s+\(report only\)/)
})

test('a cave report that throws, or never finishes, still leaves the receipt and the exit code alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-report-'))
  const passing = () => ({ tier: 'production', id: 'frozen-x', passed: true, checks: [{ name: 'browser-core', ok: true, counted: '5/5' }], reports: [] })
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  try {
    // The receipt is on disk before the report starts.
    const early = join(dir, 'early.json')
    let seenAtStart = null
    const okRun = async () => { seenAtStart = read(early); return { exitCode: 0, durationS: 1, output: '| alpine 7 | 9.81 | 2 | 10 | 0 | 3 |' } }
    assert.equal(await finishProductionTier({ report: passing(), receiptPath: early, runReport: okRun, log: () => {} }), 0)
    assert.deepEqual(seenAtStart.reports, [])
    assert.equal(read(early).reports[0].counted, '1 worlds, 10 drives, 0 stopped short')

    // The report throws: did not run, LOOK, receipt kept, exit 0.
    const thrown = join(dir, 'thrown.json')
    assert.equal(await finishProductionTier({ report: passing(), receiptPath: thrown, runReport: () => { throw new Error('git worktree add failed') }, log: () => {} }), 0)
    assert.equal(read(thrown).passed, true)
    assert.deepEqual(read(thrown).reports, [{ name: 'cave-drive-report', ok: false, counted: 'did not run', reason: 'git worktree add failed' }])

    // The command is stopped at its limit: did not finish.
    const stopped = await runCaveDriveReport(async () => ({ timedOut: true, exitCode: 143, output: '', durationS: 2 }), 2)
    assert.equal(stopped.ok, false)
    assert.equal(stopped.counted, 'did not finish')
    assert.match(formatSummary({ ...passing(), reports: [stopped] }), /LOOK  cave-drive-report\s+did not finish/)

    // A failing tier stays failing whatever the report says, and a faulty report does not fail a passing one.
    const failing = { ...passing(), passed: false }
    const cleanRun = async () => ({ exitCode: 0, durationS: 1, output: '| alpine 7 | 9.81 | 2 | 10 | 0 | 3 |' })
    assert.equal(await finishProductionTier({ report: failing, runReport: cleanRun, log: () => {} }), 1)
    const faulty = async () => ({ exitCode: 1, durationS: 1, output: '| moon 1 | 1.62 | 2 | 10 | 4 | 3 |' })
    assert.equal(await finishProductionTier({ report: passing(), runReport: faulty, log: () => {} }), 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a cave report that never returns is given up on at its limit', async () => {
  const never = () => new Promise(() => {})
  const t0 = Date.now()
  const entry = await runCaveDriveReport(never, 0.05, 0) // a 50 ms limit and no grace
  assert.equal(entry.counted, 'did not finish')
  assert.ok(Date.now() - t0 < 2000)
})

test('a command given a time limit is stopped at it and says so', async () => {
  const t0 = Date.now()
  const res = await runCommand('sleep', ['30'], { timeoutMs: 200 })
  assert.equal(res.timedOut, true)
  assert.notEqual(res.exitCode, 0)
  assert.ok(Date.now() - t0 < 5000, 'the sleeping command was not stopped')
  // Without a limit a command runs to its end and is not marked.
  const quick = await runCommand('true', [])
  assert.equal(quick.timedOut, false)
  assert.equal(quick.exitCode, 0)
})

// The bug these catch (#1050): a promotion prints a clean cave driving line for a commit Nexus never
// drove, or a missing or wrong report stops a promotion that a report must never stop.
test('a promotion reads the cave driving report Nexus made of the exact commit and never decides on it', async () => {
  const commit = 'a'.repeat(40), tree = 'b'.repeat(40)
  const table = '| World | Gravity | Mouths | Drives | Stopped short | Seconds |\n| --- | --- | --- | --- | --- | --- |\n| alpine 7 | 9.81 | 12 | 60 | 0 | 31 |\n'
  const result = { kind: 'nexus-report', name: 'cave-drive-report', version: 1, commit, tree, exit: 0, output: table, wallS: 190, load: 12.4, cores: 32, queueJob: '1224-120000-run-aaaaaaaaa', finished: '2026-12-24T12:00:00-0800' }
  const clean = await runCaveDriveReport(async () => readNexusCaveReport(result, { commit, tree }), 5)
  assert.equal(clean.ok, true)
  assert.equal(clean.counted, '1 worlds, 60 drives, 0 stopped short')
  assert.match(formatReportRow(clean), /^  NOTE  cave-drive-report\s+1 worlds, 60 drives, 0 stopped short \(190\.0 s\)  \[Nexus job 1224-120000-run-aaaaaaaaa, .*load 12 on 32 cores\]  \(report only\)$/)
  // Another commit, another tree, or a file that is something else: LOOK, in words, and the tier still passes.
  for (const [wrong, words] of [
    [{ ...result, commit: 'c'.repeat(40) }, /is for commit cccccccccccc, not aaaaaaaaaaaa/],
    [{ ...result, tree: 'd'.repeat(40) }, /tree dddddddddddd is not this commit's bbbbbbbbbbbb/],
    [{ ...result, kind: 'nexus-suite' }, /not a Nexus cave driving report/],
    [{ ...result, exit: undefined }, /no exit code/],
  ]) {
    const entry = await runCaveDriveReport(async () => readNexusCaveReport(wrong, { commit, tree }), 5)
    assert.equal(entry.ok, false)
    assert.equal(entry.counted, 'did not run')
    assert.match(entry.reason, words)
    assert.match(formatReportRow(entry), /^  LOOK /)
  }
  const passing = { tier: 'production', passed: true, checks: [{ name: 'typecheck', ok: true, counted: '0 errors' }] }
  assert.equal(await finishProductionTier({ report: passing, runReport: async () => readNexusCaveReport({ ...result, commit: 'c'.repeat(40) }, { commit, tree }), log: () => {} }), 0)
  // Drives that stopped short on Nexus read LOOK here and still do not stop the promotion.
  const short = { ...result, exit: 1, output: table.replace('| 60 | 0 |', '| 60 | 2 |') }
  const lines = []
  assert.equal(await finishProductionTier({ report: { ...passing }, runReport: async () => readNexusCaveReport(short, { commit, tree }), log: (line) => lines.push(line) }), 0)
  assert.match(lines.join('\n'), /LOOK  cave-drive-report\s+1 worlds, 60 drives, 2 stopped short/)
  assert.match(nexusCaveHowTo(commit, '/x/cave.json'), /add run a{40} cave-drive-report --limit 1200 -- 'bash "\$HOME\/mira-runner\/nexus-cave\.sh"'/)
})
