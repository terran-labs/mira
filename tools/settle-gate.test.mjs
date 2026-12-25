// The release settle gate (tools/settle-gate.mjs, #723). Release 3452 passed its entry check five
// times in a row, then failed its frozen-version check because the edge still answered the new
// release's Referer-routed build.json and some of its hashed files from the previous deployment.
//
// Bugs caught: a good release failed (and rolled back) because the full frozen check started while
// the edge was still mixing generations; a release accepted while it never converged; a mismatch
// logged without the route, build id or CF-Ray that names the layer; a hard fault waited on.
//
// The release cases run tools/release.sh's own staging gate (its settle, fail, staging rollback and
// exit trap, cut from the script as written) against a local stand-in for the staging Worker.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEADLINE_MS, FROZEN_DEADLINE_MS, settleGate } from './settle-gate.mjs'
import { settleVerdict } from './frozen-versions.mjs'

const TOOLS = realpathSync(fileURLToPath(new URL('.', import.meta.url)))

/** A fake clock: sleeping advances it, so a three minute deadline costs nothing. */
function clock() {
  let t = 0
  return { now: () => t, sleep: async (ms) => { t += ms } }
}

test('the gate waits through stale frozen passes after five entry passes, then settles', async () => {
  const { now, sleep } = clock()
  const verdicts = ['retry', 'retry', 'pass']
  const order = []
  const result = await settleGate({
    entry: async () => { order.push('entry'); return true },
    frozen: async () => { order.push('frozen'); return verdicts.shift() },
    now, sleep,
  })
  assert.equal(result.ok, true)
  assert.equal(result.frozenRuns, 3)
  // Five entry passes before every frozen pass: a stale frozen pass starts the count again.
  assert.deepEqual(order.slice(0, 6), ['entry', 'entry', 'entry', 'entry', 'entry', 'frozen'])
  assert.equal(result.entryRuns, 15)
  assert.ok(result.ms < 180_000)
})

test('a frozen settle has its own 300 s window: a deploy that converges late but inside it passes', async () => {
  // Entry settles at about 125 s (the last passing release), then the edge mixes generations
  // for a while longer: this converges after 180 s, which the entry-only deadline would have failed.
  const { now, sleep } = clock()
  const result = await settleGate({
    entry: async () => now() >= 100_000,
    frozen: async () => (now() < 200_000 ? 'retry' : 'pass'),
    now, sleep,
  })
  assert.equal(result.ok, true, result.reason)
  assert.ok(result.ms > 180_000 && result.ms < 300_000, `converged at ${result.ms} ms`)
  assert.equal(FROZEN_DEADLINE_MS, 300_000)
  assert.equal(DEADLINE_MS, 180_000)
})

test('the gate fails at its deadline when the edge never converges, and at once on a hard fault', async () => {
  const slow = clock()
  const never = await settleGate({ entry: async () => true, frozen: async () => 'retry', now: slow.now, sleep: slow.sleep })
  assert.equal(never.ok, false)
  assert.match(never.reason, /timed out after 300 s/)
  const entryOnly = clock()
  const neverEntry = await settleGate({ entry: async () => false, now: entryOnly.now, sleep: entryOnly.sleep })
  assert.equal(neverEntry.ok, false)
  assert.match(neverEntry.reason, /timed out after 180 s/)
  const fast = clock()
  const hard = await settleGate({ entry: async () => true, frozen: async () => 'fail', now: fast.now, sleep: fast.sleep })
  assert.equal(hard.ok, false)
  assert.equal(hard.frozenRuns, 1)
  assert.match(hard.reason, /waiting cannot mend/)
})

test('without --frozen the gate is the old entry settle: five in a row, any failure restarts', async () => {
  const { now, sleep } = clock()
  const answers = [true, true, false, true, true, true, true, true]
  const result = await settleGate({ entry: async () => answers.shift() ?? true, now, sleep })
  assert.equal(result.ok, true)
  assert.equal(result.entryRuns, 8)
  assert.equal(result.frozenRuns, 0)
})

test('only missing or stale findings are worth waiting for', () => {
  assert.equal(settleVerdict({ problems: [], findings: [] }), 'pass')
  assert.equal(settleVerdict({ problems: ['a', 'b'], findings: [{ kind: 'missing' }, { kind: 'stale' }] }), 'retry')
  assert.equal(settleVerdict({ problems: ['a', 'b'], findings: [{ kind: 'stale' }, { kind: 'hard' }] }), 'fail')
})

// ---- tools/release.sh's staging gate, run as written against a stand-in staging Worker ----

const VERSION = '26.12.1506'
const NEW = { version: `v${VERSION}`, id: '20261215-075548-5a1e7d28d', commit: '5a1e7d28d7386e836093233b7945870eb1d282c9' }
const OLD = { version: 'v26.12.1505', id: '20261215-063254-e07e58d04', commit: 'e07e58d04df76eda5980c8125ff561bc4f9422f3', note: 'the previous deployment' }

/** A frozen copy: a page, its build.json, an entry bundle and a lazy chunk. */
function frozenCopy(dir) {
  const dist = join(dir, 'dist')
  mkdirSync(join(dist, 'assets', 'lab'), { recursive: true })
  writeFileSync(join(dist, 'index.html'), '<!doctype html><script type="module" src="/assets/index-CqNyLnB_.js"></script>\n')
  writeFileSync(join(dist, 'build.json'), JSON.stringify(NEW))
  writeFileSync(join(dist, 'assets', 'index-CqNyLnB_.js'), 'console.log("new entry")\n')
  writeFileSync(join(dist, 'assets', 'lab', 'page-CRvgJ85W.js'), 'console.log("new lab page")\n')
  return dir
}

/**
 * The staging Worker after a deploy. Its entry (no Referer) is the new build at once. While
 * `mixed` frozen passes remain, a request routed by the new page's Referer reaches the previous
 * deployment: build.json is the old one and the new hashed chunk is missing. Each frozen pass ends
 * on /v/versions.json, which uses one up.
 */
function stagingWorker(copy, mixed) {
  const dist = join(copy, 'dist')
  let remaining = mixed, ray = 0
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const routed = (req.headers.referer ?? '').includes(`?v=${VERSION}`)
    const stale = routed && remaining > 0
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'cf-ray': `test-ray-${++ray}`, 'content-type': 'application/octet-stream', ...headers })
      res.end(body)
    }
    const v = url.searchParams.get('v')
    if (url.pathname === '/' && v !== null) {
      const bare = v.replace(/^v/, '')
      if (bare !== VERSION) return send(404, 'unknown version')
      return send(200, readFileSync(join(dist, 'index.html')), { 'content-type': 'text/html', 'x-syn3h-version': VERSION, 'x-robots-tag': 'noindex' })
    }
    if (url.pathname === '/') return send(200, readFileSync(join(dist, 'index.html')), { 'content-type': 'text/html', 'x-robots-tag': 'noindex' })
    if (url.pathname === '/releases.json') return send(200, JSON.stringify({ releases: [{ version: NEW.version, summary: 'A test release' }] }), { 'content-type': 'application/json' })
    if (url.pathname === '/v/versions.json') { remaining--; return send(200, JSON.stringify({ versions: [VERSION] }), { 'content-type': 'application/json' }) }
    if (url.pathname === `/v/${VERSION}/build.json`) return send(200, readFileSync(join(dist, 'build.json')), { 'content-type': 'application/json', 'x-syn3h-version': VERSION })
    if (stale && url.pathname === '/build.json') return send(200, JSON.stringify(OLD), { 'content-type': 'application/json', 'x-syn3h-version': '26.12.1505' })
    if (stale && url.pathname === '/assets/lab/page-CRvgJ85W.js') return send(404, '')
    const file = join(dist, url.pathname)
    if (!file.startsWith(dist + '/') || !existsSync(file)) return send(404, '')
    return send(200, readFileSync(file), routed ? { 'x-syn3h-version': VERSION } : {})
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, url: `http://127.0.0.1:${server.address().port}/` })))
}

/** release.sh's own functions and its staging gate, cut from the script as written. */
function stagingGateScript() {
  const release = readFileSync(join(TOOLS, 'release.sh'), 'utf8')
  const fn = (name) => {
    const start = release.search(new RegExp(`^${name}\\(\\) \\{`, 'm'))
    assert.ok(start >= 0, `release.sh no longer defines ${name}(): update this test`)
    const line = release.slice(start, release.indexOf('\n', start))
    if (line.trimEnd().endsWith('}')) return line
    return release.slice(start, release.indexOf('\n}\n', start) + 2)
  }
  const from = release.indexOf('echo "Staging address: $STAGING_URL"')
  const to = release.indexOf('tail -2 "$LOG-staging-frozen.log"', from)
  assert.ok(from > 0 && to > from, 'the staging gate moved in release.sh: update this test')
  return [
    ...['fail', 'killtree', 'cleanup', 'settle', 'roll_back_staging', 'on_exit'].map(fn),
    'trap on_exit EXIT',
    'STAGING_DEPLOYED=1',
    release.slice(from, to) + 'tail -2 "$LOG-staging-frozen.log"',
    'STAGING_DEPLOYED=""',
    'echo "STAGING GATE PASSED"',
    'FINISHED=1', // the exit handler fails a script that stops without saying it finished
  ].join('\n')
}

/** Run the staging gate in a scratch directory whose tools/ is this checkout's. */
function runGate(url, copy, { deadlineMs }) {
  const work = mkdtempSync(join(tmpdir(), 'mira-settle-gate-'))
  symlinkSync(TOOLS, join(work, 'tools'))
  mkdirSync(join(work, 'archive'))
  const log = join(work, 'release')
  writeFileSync(join(work, 'gate.sh'), stagingGateScript())
  return new Promise((done) => {
    const child = spawn('/bin/sh', [join(work, 'gate.sh')], {
      cwd: work,
      env: {
        ...process.env, STUB: '1', N: '3452', ID: 'settle-gate-test', PREV_CURRENT: '', PIDS: '', DEPLOYED: '', STAGING_DEST: '',
        STAGING_URL: url, STAGING_CHECK: copy, LOG: log, STAGING_PREV_VERSION: 'prev-version', STAGING_LIVE_ID: OLD.id,
        MIRA_VERSION_ARCHIVE: join(work, 'archive'), MIRA_SETTLE_INTERVAL_MS: '20', MIRA_SETTLE_DEADLINE_MS: String(deadlineMs),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (status) => {
      const read = (f) => existsSync(f) ? readFileSync(f, 'utf8') : null
      const result = { status, stdout, stderr, assets: read(`${log}-staging-assets.log`) ?? '', frozen: read(`${log}-staging-frozen.log`) }
      rmSync(work, { recursive: true, force: true })
      done(result)
    })
  })
}

test('release.sh waits when the routed manifest is stale and a chunk is missing after five clean entry passes, then passes', async () => {
  const copy = frozenCopy(mkdtempSync(join(tmpdir(), 'mira-settle-copy-')))
  const { server, url } = await stagingWorker(copy, 2)
  try {
    const out = await runGate(url, copy, { deadlineMs: 60_000 })
    assert.equal(out.status, 0, out.stdout + out.stderr + out.assets)
    assert.match(out.stdout, /STAGING GATE PASSED/)
    assert.doesNotMatch(out.stderr, /Rolling staging back/)
    // Five clean entry passes came before the first stale frozen pass.
    const before = out.assets.slice(0, out.assets.indexOf('FROZEN SETTLE PASS RETRY'))
    assert.ok((before.match(/^PUBLIC BUILD OK/gm) ?? []).length >= 5, out.assets)
    assert.equal((out.assets.match(/^FROZEN SETTLE PASS RETRY/gm) ?? []).length, 2)
    assert.match(out.assets, /^FROZEN SETTLE PASS OK/m)
    // Every mismatch names the layer: route, build id, CF-Ray, time.
    assert.match(out.assets, new RegExp(`MISMATCH stale: route /build\\.json \\(Referer \\?v=${VERSION.replaceAll('.', '\\.')}\\), HTTP 200, build ${OLD.id}, marked 26\\.12\\.1505, cf-ray test-ray-\\d+, at \\d{4}-`))
    assert.match(out.assets, /MISMATCH missing: route \/assets\/lab\/page-CRvgJ85W\.js \(Referer \?v=26\.12\.1506\), HTTP 404, build not a build\.json, marked unmarked, cf-ray test-ray-\d+, at /)
    assert.match(out.assets, /^SETTLED: .* full frozen check, frozen pass 3/m)
    // The final frozen check ran once, with no tolerance, and was clean.
    assert.match(out.frozen ?? '', /FROZEN VERSIONS OK/)
  } finally {
    server.close()
    rmSync(copy, { recursive: true, force: true })
  }
})

test('release.sh fails and rolls staging back when the edge never converges', async () => {
  const copy = frozenCopy(mkdtempSync(join(tmpdir(), 'mira-settle-copy-')))
  const { server, url } = await stagingWorker(copy, Infinity)
  try {
    const out = await runGate(url, copy, { deadlineMs: 2_000 })
    assert.equal(out.status, 1)
    assert.doesNotMatch(out.stdout, /STAGING GATE PASSED/)
    assert.match(out.stderr, /RELEASE FAILED: staging did not settle on the frozen build \(production untouched\)/)
    assert.match(out.stderr, /Rolling staging back to Worker version prev-version/)
    assert.match(out.stderr, /STUB: rollback staging syn3h-staging to prev-version/)
    assert.match(out.assets, /^NOT SETTLED: .*timed out/m)
    assert.equal(out.frozen, null, 'the final frozen check never ran')
  } finally {
    server.close()
    rmSync(copy, { recursive: true, force: true })
  }
})
