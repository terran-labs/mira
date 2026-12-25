import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  DEFAULT_DEBUG_WEBVIEW_PACKAGES,
  armOrderForRound,
  coolStartFault,
  extractEntryScripts,
  formatSummary,
  groupSummary,
  identifyLocalBuild,
  parseArgs,
  parseDiagnosticBuild,
  parsePackageDump,
  parseThermalOutput,
  placeFault,
  resolveWebviewPackage,
  SCENES,
  sceneURL,
  summarize,
  verifyLoadedBuild,
} from './device-bench.mjs'

test('parseArgs validates flags, controlled --dir builds, dir: arms, and --expect-build pins', () => {
  const defaults = parseArgs([])
  assert.equal(defaults.sceneName, 'alpine-drive')
  assert.deepEqual(defaults.levels, [3])
  assert.equal(defaults.rounds, 2)
  assert.equal(defaults.blocks, 2)
  assert.equal(defaults.defaultTarget, 'desktop')
  assert.equal(defaults.webviewPackage, null)
  assert.equal(defaults.arms.length, 1)
  assert.equal(defaults.arms[0].url, 'http://localhost:5186/')

  const controlled = parseArgs([
    '--target', 'android-webview',
    '--dir', './dist-snap',
    '--channel', 'beta',
    '--levels', '3,2',
    '--rounds', '3',
    '--blocks', '1',
    '--cool', '1',
    '--expect-build', '20261220-120000-1f43c39',
    '--webview-extras', '--ez sustained true',
  ])
  assert.equal(controlled.arms.length, 1)
  assert.equal(controlled.arms[0].name, 'build')
  assert.equal(controlled.arms[0].target, 'android-webview')
  assert.equal(controlled.arms[0].dir, resolve('./dist-snap'))
  assert.equal(controlled.arms[0].url, null)
  assert.equal(controlled.arms[0].expectedBuild, '20261220-120000-1f43c39')
  assert.equal(controlled.channel, 'beta')
  assert.deepEqual(controlled.levels, [3, 2])
  assert.equal(controlled.coolTo, 1)
  assert.deepEqual(controlled.webviewExtras, ['--ez', 'sustained', 'true'])

  const paired = parseArgs([
    '--arm', 'chrome@android-chrome=dir:./snap-a',
    '--arm', 'webview@android-webview=http://localhost:5194/',
    '--expect-build', 'chrome=v26.12.2008',
    '--expect-build', 'webview=1f43c391b',
  ])
  assert.deepEqual(paired.arms.map(a => [a.name, a.target, Boolean(a.dir), a.expectedBuild]), [
    ['chrome', 'android-chrome', true, 'v26.12.2008'],
    ['webview', 'android-webview', false, '1f43c391b'],
  ])

  assert.equal(parseArgs(['--list']).list, true)
  assert.equal(parseArgs(['--help']).help, true)

  for (const bad of [
    ['--unknown'],
    ['positional'],
    ['--scene', 'mars-drive'],
    ['--levels', '6'],
    ['--levels', 'abc'],
    ['--rounds', '0'],
    ['--blocks', '-1'],
    ['--cool', '9'],
    ['--target', 'ios'],
    ['--channel', 'staging'],
    ['--dir', './a', '--arm', 'x=http://localhost:5186/'],
    ['--arm', 'missing-equals'],
    ['--arm', 'bad=ftp://localhost/'],
    ['--arm', 'a@unknown=http://localhost:5186/'],
    ['--expect-build', 'missing=abc'],
    ['--toggle', 'not-a-toggle'],
    ['--toggle', 'post', '--arm', 'a=http://localhost:1/', '--arm', 'b=http://localhost:2/'],
    ['--scene'],
  ]) {
    assert.throws(() => parseArgs(bad), `expected parseArgs(${JSON.stringify(bad)}) to throw`)
  }
})

test('resolveWebviewPackage selects debuggable packages in priority order and rejects signed release APKs', () => {
  assert.deepEqual(DEFAULT_DEBUG_WEBVIEW_PACKAGES, ['cc.mira.beta.dev', 'cc.mira.beta', 'cc.mira.app.dev'])

  const debugDump = `
    Package [cc.mira.beta.dev] (1234):
      versionCode=26122008 minSdk=31 targetSdk=37
      versionName=26.12.2008
      flags=[ DEBUGGABLE HAS_CODE ALLOW_CLEAR_USER_DATA ]
  `
  const releaseDump = `
    Package [cc.mira.app] (5678):
      versionCode=26122008 minSdk=31 targetSdk=37
      versionName=26.12.2008
      flags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ]
  `
  assert.deepEqual(parsePackageDump(debugDump, 'cc.mira.beta.dev'), {
    packageName: 'cc.mira.beta.dev',
    installed: true,
    debuggable: true,
    versionName: '26.12.2008',
    versionCode: 26122008,
  })
  assert.equal(parsePackageDump(releaseDump, 'cc.mira.app').debuggable, false)
  assert.equal(parsePackageDump('Unable to find package: cc.mira.beta.dev', 'cc.mira.beta.dev').installed, false)

  // Prefers side-by-side cc.mira.beta.dev over cc.mira.beta when both are debuggable.
  const both = {
    'cc.mira.beta.dev': parsePackageDump(debugDump, 'cc.mira.beta.dev'),
    'cc.mira.beta': { packageName: 'cc.mira.beta', installed: true, debuggable: true, versionName: '26.12.1102', versionCode: 26121102 },
  }
  assert.equal(resolveWebviewPackage({ inspectPackage: pkg => both[pkg] ?? { packageName: pkg, installed: false, debuggable: false } }).packageName, 'cc.mira.beta.dev')

  // Falls back to debug cc.mira.beta if cc.mira.beta.dev is not installed.
  assert.equal(
    resolveWebviewPackage({ inspectPackage: pkg => pkg === 'cc.mira.beta' ? both['cc.mira.beta'] : { packageName: pkg, installed: false, debuggable: false } }).packageName,
    'cc.mira.beta',
  )

  // Rejects non-debuggable release packages even when explicitly requested.
  assert.throws(
    () => resolveWebviewPackage({ requested: 'cc.mira.app', inspectPackage: () => parsePackageDump(releaseDump, 'cc.mira.app') }),
    /non-debuggable release build/,
  )

  // Rejects when only non-debuggable beta is installed.
  assert.throws(
    () => resolveWebviewPackage({
      inspectPackage: pkg => pkg === 'cc.mira.beta'
        ? { packageName: pkg, installed: true, debuggable: false, versionName: '26.12.2008', versionCode: 26122008 }
        : { packageName: pkg, installed: false, debuggable: false },
    }),
    /non-debuggable/,
  )
})

test('identifyLocalBuild reads dist/index.html scripts and optional dist/build.json', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mira-device-bench-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'dist'))
  await writeFile(join(dir, 'dist/index.html'), '<script type="module" src="/assets/index-abc12345.js"></script><script src="https://example.com/ext.js"></script>')

  const plain = await identifyLocalBuild(dir)
  assert.match(plain.indexSha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(plain.entryScripts, ['/assets/index-abc12345.js'])
  assert.equal(plain.release, null)
  assert.deepEqual(extractEntryScripts('<script src="./assets/main.js"></script>'), ['/assets/main.js'])

  await writeFile(join(dir, 'dist/build.json'), JSON.stringify({ id: '20261220-120000-1f43c39', commit: '1f43c391b742a9d28640b9149982c0179f320269', version: 'v26.12.2008' }))
  const frozen = await identifyLocalBuild(dir)
  assert.equal(frozen.release.id, '20261220-120000-1f43c39')
})

test('verifyLoadedBuild enforces origin, exact build ID, stale-bundle consistency, and round stability', () => {
  const commit = '1f43c391b742a9d28640b9149982c0179f320269'
  const diag = [
    'Mira diagnostics v2',
    'Version: v26.12.2008 (beta)',
    'Freeze build ID: 20261220-120000-1f43c39',
    `Source commit: ${commit}`,
  ].join('\n')
  assert.deepEqual(parseDiagnosticBuild(diag), {
    version: 'v26.12.2008',
    freezeId: '20261220-120000-1f43c39',
    commit,
  })
  assert.deepEqual(parseDiagnosticBuild('Version: Unavailable\nFreeze build ID: Unavailable\nSource commit: Unavailable'), {
    version: null, freezeId: null, commit: null,
  })

  const actual = {
    href: 'http://localhost:5194/?planet=alpine&seed=4',
    origin: 'http://localhost:5194',
    buildJson: { id: '20261220-120000-1f43c39', commit, version: 'v26.12.2008' },
    diagnosticText: diag,
    entryScripts: ['/assets/index-abc12345.js'],
    nativeVersion: 'mira-android 26.12.2008',
  }

  const verified = verifyLoadedBuild({
    expectedOrigin: 'http://localhost:5194',
    expectedBuild: '20261220-120000-1f43c39',
    expectedLocalBuild: { release: { id: '20261220-120000-1f43c39', commit, version: 'v26.12.2008' }, entryScripts: ['/assets/index-abc12345.js'] },
    actual,
  })
  assert.equal(verified.buildId, '20261220-120000-1f43c39')
  assert.equal(verified.commit, commit)
  assert.equal(verified.version, 'v26.12.2008')
  assert.equal(verified.nativeVersion, 'mira-android 26.12.2008')

  // Matches calendar version (with or without leading v) and short commit prefix.
  verifyLoadedBuild({ expectedOrigin: 'http://localhost:5194', expectedBuild: '26.12.2008', actual })
  verifyLoadedBuild({ expectedOrigin: 'http://localhost:5194', expectedBuild: '1f43c391b', actual })

  // Fails if WebView stayed on beta.mira.cc instead of navigating to localhost.
  assert.throws(
    () => verifyLoadedBuild({ expectedOrigin: 'http://localhost:5194', actual: { ...actual, origin: 'https://beta.mira.cc', href: 'https://beta.mira.cc/' } }),
    /Loaded origin mismatch/,
  )

  // Fails if expected build ID differs.
  assert.throws(
    () => verifyLoadedBuild({ expectedOrigin: 'http://localhost:5194', expectedBuild: '20261220-999999-deadbee', actual }),
    /Build identity mismatch/,
  )

  // Fails if JS bundle commit disagrees with /build.json (stale cache).
  assert.throws(
    () => verifyLoadedBuild({
      expectedOrigin: 'http://localhost:5194',
      actual: { ...actual, diagnosticText: diag.replace(commit, '0000000000000000000000000000000000000000') },
    }),
    /differs from \/build\.json/,
  )

  // Fails if controlled local build entry scripts do not match.
  assert.throws(
    () => verifyLoadedBuild({
      expectedOrigin: 'http://localhost:5194',
      expectedLocalBuild: { release: null, entryScripts: ['/assets/index-other.js'] },
      actual,
    }),
    /do not match controlled build/,
  )

  // Fails if round 1 silently shifts to a different revision than round 0.
  assert.throws(
    () => verifyLoadedBuild({
      expectedOrigin: 'http://localhost:5194',
      previousBuild: verified,
      actual: { ...actual, buildJson: { ...actual.buildJson, id: '20261220-130000-abcdef1' }, diagnosticText: diag.replace('20261220-120000-1f43c39', '20261220-130000-abcdef1') },
    }),
    /Build changed between rounds/,
  )
})

test('sceneURL opens a scene that names a shared world by that world, not by planet and seed', () => {
  const url = new URL(sceneURL({ name: 'a', url: 'http://localhost:5186/?gfx=2' }, SCENES['alpine-grove'], 0, 1))
  assert.equal(url.searchParams.get('world'), SCENES['alpine-grove'].world)
  assert.equal(url.searchParams.has('planet'), false)
  assert.equal(url.searchParams.has('seed'), false)
  assert.equal(url.searchParams.get('gfx'), '2')
})

test('a block that ran away from its scene is refused, and a drive may end anywhere', () => {
  const parked = { motion: 'parked' }, drive = { motion: 'drive' }, here = [0.2, 19, -0.1], pad = [212, 14, -88]
  assert.equal(placeFault(parked, { start: here, end: here }), null)
  assert.equal(placeFault(drive, { start: here, end: [3, 12, -140] }), null)
  assert.match(placeFault(drive, { start: pad, end: here }), /began 229\.5 m/)
  assert.match(placeFault(parked, { start: pad, end: pad }), /began/)
  assert.match(placeFault(parked, { start: here, end: pad }), /ended/)
  assert.match(placeFault(parked, { start: [NaN, 0, 0], end: here }), /began/)
})

test('sceneURL preserves arm switches, ABBA round ordering alternates, thermal and summary stats compute accurately', () => {
  const url = sceneURL(
    { name: 'branch', url: 'http://localhost:5194/?shadows=0' },
    { planet: 'alpine', seed: 4 },
    1,
    1700000000000,
  )
  const parsed = new URL(url)
  assert.equal(parsed.searchParams.get('shadows'), '0')
  assert.equal(parsed.searchParams.get('planet'), 'alpine')
  assert.equal(parsed.searchParams.get('seed'), '4')
  assert.equal(parsed.searchParams.get('autoplay'), '1')
  assert.equal(parsed.searchParams.get('vehicle'), 'buggy')
  assert.equal(parsed.searchParams.get('daydream'), '0')
  assert.match(parsed.searchParams.get('room'), /^bench-branch-1-/)

  assert.deepEqual(armOrderForRound(['a', 'b'], 0), ['a', 'b'])
  assert.deepEqual(armOrderForRound(['a', 'b'], 1), ['b', 'a'])

  const thermal = parseThermalOutput('Thermal Status: 2\nmName=SKIN, mValue=41.5\ngpu=461000000\ncpu=1498000\n')
  assert.deepEqual(thermal, { status: 2, skin: 41.5, gpuMaxMHz: 461, cpuMaxMHz: 1498, batteryC: null, fastCoreMHz: null })
  // A cool start is status 0, a battery at 35 C or cooler and the fastest core at full; a phone that
  // gives no reading is never taken for cool.
  const cool = parseThermalOutput('Thermal Status: 0\n  temperature: 342\ncore=2016000/2016000\ncore=4190000/4190000\n')
  assert.deepEqual([cool.batteryC, cool.fastCoreMHz], [34.2, [4190, 4190]])
  assert.equal(coolStartFault(cool), null)
  assert.match(coolStartFault({ ...cool, batteryC: 35.4 }), /battery/)
  assert.match(coolStartFault({ ...cool, status: 1 }), /status 1/)
  assert.match(coolStartFault(parseThermalOutput('Thermal Status: 0\n  temperature: 342\ncore=2016000/2016000\ncore=2400000/4190000\n')), /fastest core/)
  assert.match(coolStartFault(parseThermalOutput('Thermal Status: 0\n')), /battery/)
  assert.match(coolStartFault(null), /no thermal reading/)
  assert.equal(parseThermalOutput(''), null)

  const stats = summarize({
    frames: [
      { ms: 16, gpu: 8, phys: 1.5, calls: 150 },
      { ms: 20, gpu: 10, phys: 2.0, calls: 160 },
      { ms: 24, gpu: 12, phys: 2.5, calls: 170 },
    ],
    wallMs: 60,
    ticks: 3,
    start: [0, 10, 0],
    end: [0, 10, -50],
    upY: 1,
    dom: 890,
  })
  assert.equal(stats.fps, 50)
  assert.equal(stats.frameMs, 20)
  assert.equal(stats.p95, 24)
  assert.equal(stats.gpuMs, 10)
  assert.equal(stats.physMs, 2)
  assert.equal(stats.calls, 160)
  assert.equal(stats.simLostMs, 0)

  const groups = groupSummary([
    { level: 3, arm: 'a', fps: 60, frameMs: 16.6, p95: 18, gpuMs: 8, physMs: 1.5 },
    { level: 3, arm: 'a', fps: 58, frameMs: 17.2, p95: 19, gpuMs: 8.5, physMs: 1.6 },
  ])
  const report = formatSummary(groups, { sceneName: 'alpine-drive', blocks: 2, rounds: 1 })
  assert.match(report, /summary \(alpine-drive; median \[min\.\.max\] of 2 blocks x 1 rounds\)/)
  assert.match(report, /L3 a/)
})
