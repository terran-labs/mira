// node --test tools/run-tool-tests.test.mjs
// The bug this catches (#1975): tools/run-tool-tests.mjs resolving on child `exit` instead of
// `close`, which can truncate trailing `node --test` summary lines and falsely fail a release gate.
import assert from 'node:assert/strict'
import test from 'node:test'
import { run } from './run-tool-tests.mjs'

test('run waits for child stdio close so trailing stdout and stderr summary lines are never lost (#1975)', async () => {
  // Emit enough buffered output to fill OS pipe buffers (>128 KiB) followed immediately by
  // summary lines matching `node --test` right before exit. Repeat several times to catch races.
  const script = [
    'const pad = "ok " + "x".repeat(120) + "\\n";',
    'for (let i = 0; i < 1400; i++) process.stdout.write(pad);',
    'process.stdout.write("ℹ tests 574\\nℹ pass 574\\nℹ fail 0\\n");',
    'for (let i = 0; i < 400; i++) process.stderr.write("err " + "y".repeat(120) + "\\n");',
    'process.stderr.write("TRAILING_STDERR_SENTINEL\\n");',
  ].join(' ')

  for (let round = 0; round < 5; round++) {
    const result = await run(process.execPath, ['-e', script])
    assert.equal(result.code, 0)
    assert.match(result.stdout, /ℹ tests 574\nℹ pass 574\nℹ fail 0\n$/, `stdout summary intact (round ${round})`)
    assert.match(result.stderr, /TRAILING_STDERR_SENTINEL\n$/, `stderr sentinel intact (round ${round})`)
  }
})

test('run preserves trailing output and non-zero exit code when a child fails', async () => {
  const result = await run(process.execPath, [
    '-e',
    'process.stdout.write("x".repeat(100000) + "\\nFINAL_FAIL_LINE\\n"); process.exitCode = 3;',
  ])
  assert.equal(result.code, 3)
  assert.match(result.stdout, /FINAL_FAIL_LINE\n$/)
})

test('run resolves cleanly with a non-zero exit code on spawn error', async () => {
  const result = await run('nonexistent-binary-for-mira-1975-test', [])
  assert.notEqual(result.code, 0)
  assert.ok(result.stderr.length > 0)
})
