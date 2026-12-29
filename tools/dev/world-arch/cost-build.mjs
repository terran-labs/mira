/**
 * World arch (#993): a finished build with the cost page in it, opened once here before a phone gets it.
 *
 *   node tools/dev/world-arch/cost-build.mjs <out-dir> [--levels 3,2] [farview-cost.mjs options]
 *
 * Runs on Nexus inside one capture job with `--server none`. It builds the checkout it stands in with
 * cost-build.config.ts, serves that build in the Workers runtime, runs farview-cost.mjs against it, and
 * packs `dist` as <out-dir>/arch-cost-dist.tgz whether or not the page worked, so that a failure can be
 * looked at. On the phone the page is at /tools/dev/world-arch/farview-cost.html.
 *
 * It starts one server, records its process id and stops that one at the end. Every wait has a limit.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'

const [outArg = 'arch-cost', ...options] = process.argv.slice(2), at = options.indexOf('--levels')
const levels = at < 0 ? ['3'] : options.splice(at, 2)[1].split(','), out = path.resolve(process.env.NEXUS_OUT ?? outArg)
await mkdir(out, { recursive: true })
const PAGE = 'dist/tools/dev/world-arch/farview-cost.html', sleep = ms => new Promise(r => setTimeout(r, ms))
const freePort = () => new Promise((ok, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
const run = (what, command, args, timeout, env = {}) => {
  const done = spawnSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 1 << 28, env: { ...process.env, ...env } })
  if (done.status !== 0) throw new Error(`${what} failed (${done.status ?? done.signal}): ${`${done.stdout}\n${done.stderr}`.slice(-2500)}`)
  return done.stdout.trim()
}

let server, failed = 0
try {
  const commit = run('git', 'git', ['rev-parse', 'HEAD'], 10000), id = `arch-cost-${commit.slice(0, 9)}`
  run('the build', process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'tools/dev/world-arch/cost-build.config.ts'], 900000, { MIRA_FREEZE_ID: id })
  run('the page in the build', 'test', ['-f', PAGE], 5000)
  await writeFile('dist/build.json', JSON.stringify({ id, commit, version: commit.slice(0, 9) }) + '\n')
  console.log(`BUILT ${commit}`)
  run('packing', 'tar', ['-czf', path.join(out, 'arch-cost-dist.tgz'), 'dist'], 300000)
  console.log(`PACKED ${path.join(out, 'arch-cost-dist.tgz')}`)

  const port = await freePort(), url = `http://127.0.0.1:${port}`, by = Date.now() + 90000
  let log = ''
  server = spawn(process.execPath, ['tools/dry-run-server.mjs', '--dir', '.', '--port', String(port), '--ip', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  server.stdout.on('data', d => { log += d })
  server.stderr.on('data', d => { log += d })
  for (;;) {
    try { if ((await fetch(`${url}/status`, { signal: AbortSignal.timeout(5000) })).ok) break } catch { /* not up yet */ }
    if (server.exitCode !== null || Date.now() > by) throw new Error(`the server did not answer: ${log.slice(-1500)}`)
    await sleep(500)
  }
  console.log(`SERVED by pid ${server.pid}`)
  for (const level of levels) {
    console.log(`LEVEL ${level}`)
    const page = spawn(process.execPath, ['tools/dev/world-arch/farview-cost.mjs', 'out', '--level', level, ...options], { stdio: 'inherit', env: { ...process.env, NEXUS_URL: url, NEXUS_OUT: path.join(out, `level-${level}`) } })
    failed += await new Promise(done => page.once('exit', code => done(code ?? 1)))
  }
} catch (e) {
  failed = 1
  console.log(`FAILED ${e}`)
} finally {
  // Stop the one process this script started, by its recorded id.
  if (server?.pid && server.exitCode === null) try { process.kill(server.pid) } catch { /* already gone */ }
}
process.exit(failed ? 1 : 0)
