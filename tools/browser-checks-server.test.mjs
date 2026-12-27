// The dev server of the browser checks watches no files (#1103). On 25 December 2026 late file events
// from macOS reloaded and restarted it under a release's checks, and galaxy failed for no fault of the
// game. This runs the real runner in a small project whose one check changes the Vite config while it
// runs: a server that watches restarts then, and reads the config a second time.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repo = resolve(new URL('..', import.meta.url).pathname)

test('a file that changes during a browser check does not restart its server', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mira-checks-server-')))
  try {
    for (const folder of ['tools/nexus', 'tests/ui', 'logs']) mkdirSync(join(dir, folder), { recursive: true })
    for (const file of ['tools/browser-checks.mjs', 'tools/nexus/nexus-serve.mjs']) copyFileSync(join(repo, file), join(dir, file))
    symlinkSync(realpathSync(join(repo, 'node_modules')), join(dir, 'node_modules'))
    writeFileSync(join(dir, 'package.json'), '{ "type": "module" }')
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>check</title>')
    // Each reading of the config is one line in starts.txt. It also answers as the room server the runner waits for.
    writeFileSync(join(dir, 'vite.config.mjs'), `
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
appendFileSync(${JSON.stringify(join(dir, 'starts.txt'))}, 'start\\n')
createServer((_, res) => res.end('{}')).on('error', () => {}).listen(Number(process.env.MIRA_ROOM_PORT), '127.0.0.1').unref()
export default { cacheDir: process.env.MIRA_VITE_CACHE }
`)
    // The runner knows a check by the words in the first line of this one.
    writeFileSync(join(dir, 'tests/ui/late-file.mjs'), `// a check that needs nothing from 'playwright-core'
import { appendFileSync } from 'node:fs'
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
await wait(1000)
appendFileSync('vite.config.mjs', '// changed during the check\\n')
await wait(2500)
`)
    const { MIRA_BROWSER_CHECKS_SERVER: _, MIRA_VITE_CACHE: __, ...env } = process.env
    const run = spawnSync(process.execPath, ['tools/browser-checks.mjs', 'late-file'], {
      cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...env, MIRA_BROWSER_CHECKS_LOGS: join(dir, 'logs') },
    })
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`)
    assert.equal(readFileSync(join(dir, 'starts.txt'), 'utf8'), 'start\n', 'the server restarted while the check ran')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
