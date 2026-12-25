// The voice check tools/release.sh runs on a live beta (#841), run as written against a stand-in for
// node. Bugs caught: a voice failure ending the release with an error after the beta is recorded, or
// passing without a word.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const release = readFileSync(new URL('./release.sh', import.meta.url), 'utf8')
const recorded = release.indexOf('>> release-notes/betas.tsv\n')
const start = release.indexOf('    # Room voice through the real relay')
const end = release.indexOf('    FINISHED=1; exit 0\n', start)
assert.ok(recorded > 0 && start > recorded && end > start, 'the voice check must follow the beta record: update this test if it moved')

/** Runs the block to the end of the beta, with the smoke test printing `lines` and ending with `code`. */
function run(lines, code) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-voice-check-'))
  try {
    writeFileSync(join(dir, 'node'), `#!/bin/sh\ncat <<'END'\n${lines}\nEND\nexit ${code}\n`, { mode: 0o755 })
    return spawnSync('/bin/sh', ['-c', `set -eu\n${release.slice(start, end)}`], { encoding: 'utf8', env: {
      PATH: `${dir}:/usr/bin:/bin`, LOG: join(dir, 'log'), STUB: '', BETA_URL: 'https://beta.example/', CALVER: 'v1', MILESTONE: 'm', COMMIT: 'c', COMMIT_FULL: 'cfull', ID: 'i', NOTE: 'n' } })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('a voice failure is printed and the beta still ends well', () => {
  const out = run('VOICE PASS off by default\nVOICE FAIL audio flows both ways\nVOICE SMOKE FAILED (1)', 1)
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stderr, /VOICE FAIL audio flows both ways\nVOICE CHECK FAILED on https:\/\/beta\.example\//)
  assert.match(out.stdout, /BETA OK: v1/)
})

test('a smoke test that dies without a verdict is a failure too', () => {
  const out = run('Error: Cannot find module', 1)
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stderr, /Cannot find module\nVOICE CHECK FAILED/)
})

test('a pass is counted from its result lines', () => {
  const out = run('VOICE PASS one\nVOICE INFO x\nVOICE PASS two\nVOICE SMOKE PASSED', 0)
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stdout, /VOICE CHECK: passed, 2 checks/)
  assert.doesNotMatch(out.stderr, /VOICE/)
})

test('the beta ends by printing the checks to queue elsewhere, and runs none of them here', () => {
  // The fault (#1103, #1050): ten minutes of browsers on the release machine at every beta, or a beta
  // that ends without saying the promotion will refuse until the core browser checks pass.
  const out = run('VOICE PASS one\nVOICE SMOKE PASSED', 0)
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stdout, /node tools\/release-tiers\.mjs browser-core --commit cfull --result <file>/)
  assert.match(out.stdout, /Syn3h-stable\/tiers\/browser-core-cfull\.json \(the promotion refuses without it\)/) // rename-keep
  // The stand-in commit has no sweeps script, so the beta says so in one line and goes on.
  assert.match(out.stdout, /The long sweeps \(npm run test:sweeps\) are not present at c: nothing to queue\./)
  assert.doesNotMatch(out.stdout, /Running the core browser checks on this machine/)
  // BETA OK is said first: nothing optional may sit between a live beta and the line that says so.
  assert.ok(out.stdout.indexOf('BETA OK:') < out.stdout.indexOf('browser-core --commit'), out.stdout)
  assert.match(out.stdout, /The production checks run on the M5 too, ahead of the promotion/)
})
