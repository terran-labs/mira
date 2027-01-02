#!/usr/bin/env node
/**
 * Run Node tool tests and Python tool tests concurrently, then print their unmodified outputs
 * in deterministic order (Node, heavy.test.py, class_a_toolkit.test.py, nexus-queue.test.py) so tools/release-tiers.mjs
 * parseToolTests() sees the exact expected summary lines while cutting wall time ~6x (#706).
 */
import { spawn } from 'node:child_process'
import { globSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function run(cmd, args) {
  return new Promise((done) => {
    const out = []
    const err = []
    const child = spawn(cmd, args, { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    child.on('exit', (code, sig) => {
      done({
        code: code ?? (sig ? 128 : 1),
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

/**
 * The filming tools' tests (cinema.mjs and its parts) run on their own, `npm run test:cinema`, and
 * not in a release: no player touches a filming tool, so a fault in one must not hold a beta (#933).
 * Run them after changing anything under tools/ whose name starts with cinema.
 */
const isCinema = (file) => /(^|\/)cinema[^/]*\//.test(file) || /(^|\/)cinema[^/]*\.test\.mjs$/.test(file)
const cinemaOnly = process.argv.includes('--cinema')

const nodeTests = [
  ...globSync('tools/*.test.mjs', { cwd: REPO }),
  ...globSync('tools/*/*.test.mjs', { cwd: REPO }),
  ...globSync('.github/scripts/*.test.mjs', { cwd: REPO }),
].filter((file) => isCinema(file) === cinemaOnly).sort()

const results = await Promise.all(cinemaOnly
  ? [run(process.execPath, ['--test', ...nodeTests])]
  : [
      run(process.execPath, ['--test', ...nodeTests]),
      run('python3', ['tools/heavy.test.py']),
      run('python3', ['tools/class_a_toolkit.test.py']),
      run('python3', ['tools/nexus/nexus-queue.test.py']),
    ])

let exitCode = 0
for (const r of results) {
  if (r.stdout) process.stdout.write(r.stdout)
  if (r.stderr) process.stderr.write(r.stderr)
  if (r.code !== 0 && exitCode === 0) exitCode = r.code
}
process.exit(exitCode)
