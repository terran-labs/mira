// Guards against #265: the local dry run's Worker server must never attach file watchers to a
// frozen copy's dist/ directory (where false macOS FSEvents notifications on dist/assets/*.js.map
// reloaded workerd and dropped every live WebSocket with close code 1006).
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { dryRunWorkerOptions, parseDryRunArgs, startDryRunWorker } from './dry-run-server.mjs'

test('dryRunWorkerOptions disables all Wrangler file watchers, live reload, and frozen-dir persistence (#265)', () => {
  const opts = dryRunWorkerOptions({ configPath: '/frozen/wrangler.toml', host: '127.0.0.1', port: 8795 })
  assert.equal(opts.config, '/frozen/wrangler.toml')
  assert.equal(opts.dev.remote, false)
  assert.equal(opts.dev.watch, false)
  assert.equal(opts.dev.liveReload, false)
  assert.equal(opts.dev.inspector, false)
  assert.equal(opts.dev.persist, false)
  assert.deepEqual(opts.dev.server, { hostname: '127.0.0.1', port: 8795 })

  const customPersist = dryRunWorkerOptions({ configPath: '/frozen/wrangler.toml', persistDir: '/tmp/state' })
  assert.equal(customPersist.dev.persist, '/tmp/state')

  const parsed = parseDryRunArgs(['--dir', '/tmp/frozen-copy', '--port', '8811', '--ip', '127.0.0.1'])
  assert.equal(parsed.port, 8811)
  assert.equal(parsed.host, '127.0.0.1')
  assert.throws(() => parseDryRunArgs(['--port', '']), /Invalid port/)
  assert.throws(() => parseDryRunArgs(['--port', 'not-a-port']), /Invalid port/)
  assert.throws(() => parseDryRunArgs(['--port', '70000']), /Invalid port/)
  assert.throws(() => parseDryRunArgs(['--bogus']), /Unknown or incomplete option/)
})

test('tools/release.sh never invokes bare wrangler dev --local and routes both local server sites through dry-run-server.mjs', () => {
  const release = readFileSync(new URL('./release.sh', import.meta.url), 'utf8')
  assert.doesNotMatch(release, /"\$WRANGLER" dev --local/)
  const matches = release.match(/dry-run-server\.mjs" --dir "\$DEST" --port "\$PORT" --ip 127\.0\.0\.1/g) ?? []
  assert.equal(matches.length, 2, 'both dry-run and stub local server paths use dry-run-server.mjs')
})

test('frozen local Worker keeps live WebSockets open when dist/assets/*.js.map timestamps are touched (#265)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-265-dryrun-'))
  let worker
  let ws
  try {
    mkdirSync(join(dir, 'dist', 'assets'), { recursive: true })
    const mapFile = join(dir, 'dist', 'assets', 'index-test.js.map')
    writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><title>frozen</title>')
    writeFileSync(join(dir, 'dist', '.assetsignore'), '*.map\n')
    writeFileSync(mapFile, '{"version":3,"sources":[]}')
    writeFileSync(join(dir, 'worker.mjs'), `
      export default {
        fetch(request, env) {
          const url = new URL(request.url)
          if (url.pathname === '/ws') {
            const pair = new WebSocketPair()
            const [client, server] = Object.values(pair)
            server.accept()
            server.addEventListener('message', (ev) => server.send('echo:' + ev.data))
            return new Response(null, { status: 101, webSocket: client })
          }
          return env.ASSETS.fetch(request)
        },
      }
    `)
    writeFileSync(join(dir, 'wrangler.toml'), [
      'name = "dryrun-265-test"',
      'main = "worker.mjs"',
      'compatibility_date = "2026-11-01"',
      '[assets]',
      'directory = "./dist"',
      'binding = "ASSETS"',
      'run_worker_first = ["/ws"]',
    ].join('\n'))

    worker = await startDryRunWorker({ dir, host: '127.0.0.1', port: 0 })
    const url = await worker.url

    // Static asset serves cleanly from the unchanged frozen dist/.
    const page = await fetch(url.href)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /frozen/)

    // Open a live WebSocket, touch dist/assets/index-test.js.map twice, and confirm zero 1006 drop.
    ws = new WebSocket(`ws://127.0.0.1:${url.port}/ws`)
    let closedCode = null
    ws.on('close', (code) => { closedCode = code })
    await new Promise((res, rej) => {
      ws.once('open', res)
      ws.once('error', rej)
    })

    const roundTrip = (payload) => new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`echo timeout for ${payload}`)), 5000)
      ws.once('message', (data) => { clearTimeout(timer); res(data.toString()) })
      ws.once('close', (code) => { clearTimeout(timer); rej(new Error(`socket closed (${code})`)) })
      ws.send(payload)
    })

    assert.equal(await roundTrip('before-touch'), 'echo:before-touch')

    // Simulate repeated macOS FSEvents notifications on the frozen source map.
    const t1 = new Date(Date.now() + 2000)
    utimesSync(mapFile, t1, t1)
    await new Promise((r) => setTimeout(r, 150))
    const t2 = new Date(Date.now() + 4000)
    utimesSync(mapFile, t2, t2)
    await new Promise((r) => setTimeout(r, 400))

    assert.equal(closedCode, null, `expected socket to stay open after .js.map touch, got close ${closedCode}`)
    assert.equal(await roundTrip('after-touch'), 'echo:after-touch')
    assert.equal(existsSync(join(dir, '.wrangler', 'state')), false, 'persist: false must not create .wrangler/state in the frozen directory')
    await worker.dispose()
    worker = null
    assert.equal(existsSync(join(dir, '.wrangler')), false, 'dispose must leave no .wrangler directory behind in the frozen copy')
  } finally {
    try { ws?.close() } catch {}
    if (worker) await worker.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI SIGTERM teardown from inside the frozen copy leaves zero .wrangler directory behind (#265)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-265-sigterm-'))
  const script = fileURLToPath(new URL('./dry-run-server.mjs', import.meta.url))
  let child = null
  try {
    mkdirSync(join(dir, 'dist'), { recursive: true })
    writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><title>sigterm</title>')
    writeFileSync(join(dir, 'worker.mjs'), 'export default { fetch(req, env) { return env.ASSETS.fetch(req) } }\n')
    writeFileSync(join(dir, 'wrangler.toml'), [
      'name = "dryrun-265-sigterm"',
      'main = "worker.mjs"',
      'compatibility_date = "2026-11-01"',
      '[assets]',
      'directory = "./dist"',
      'binding = "ASSETS"',
    ].join('\n'))

    child = spawn(process.execPath, [script, '--dir', dir, '--port', '0', '--ip', '127.0.0.1'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    await new Promise((res, rej) => {
      let out = ''
      const timer = setTimeout(() => rej(new Error(`server ready timeout; output:\n${out}`)), 15000)
      child.stdout.on('data', (chunk) => {
        out += chunk.toString()
        if (out.includes('Serving frozen Worker')) {
          clearTimeout(timer)
          res()
        }
      })
      child.stderr.on('data', (chunk) => { out += chunk.toString() })
      child.once('exit', (code, sig) => {
        clearTimeout(timer)
        rej(new Error(`server exited before ready (code=${code}, sig=${sig}):\n${out}`))
      })
    })

    const exited = new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('SIGTERM exit timeout')), 10000)
      child.once('exit', (code, sig) => {
        clearTimeout(timer)
        res({ code, sig })
      })
    })
    child.kill('SIGTERM')
    await exited
    child = null

    assert.equal(existsSync(join(dir, '.wrangler')), false, 'SIGTERM teardown must leave no .wrangler directory inside the frozen copy')
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL') } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
