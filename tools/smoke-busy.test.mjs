// tools/smoke-busy.py: the reading around a release's smoke test waits for a busy machine, but never holds
// or fails a release. Bug caught: a machine that stays busy, or a reading that breaks, stopping a good build.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TOOL = fileURLToPath(new URL('./smoke-busy.py', import.meta.url))

/** Run the tool with stand-ins: `iostat` runs the shell given; every `ps` finds the backup one second further on. */
function fixture(iostat, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-busy-'))
  try {
    writeFileSync(join(dir, 'iostat'), `#!/bin/sh\necho x >> "${dir}/reads"; n=$(wc -l < "${dir}/reads")\n${iostat}\n`, { mode: 0o755 })
    writeFileSync(join(dir, 'ps'), `#!/bin/sh\necho x >> "${dir}/ps-reads"; n=$(wc -l < "${dir}/ps-reads")\necho "  1 232:40.14 /sbin/launchd"\necho "756 1-02:00:$(printf %02d $n).00 /System/Time Machine/backupd"\n`, { mode: 0o755 })
    const run = (wait, ...args) => {
      const r = spawnSync('python3', [TOOL, ...args], { encoding: 'utf8', timeout: 60000,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, MIRA_BUSY_SAMPLE_S: '1', MIRA_BUSY_WAIT_S: wait } })
      assert.equal(r.status, 0, r.stdout + r.stderr)
      return r.stdout
    }
    return fn(run, join(dir, 'smoke.busy'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
// The columns of `iostat -n 0`: user, system, idle, three load averages. The first row is since the start.
const rows = (idle) => `echo " us sy id 1m 5m 15m"; echo " 1 1 98 1.00 1.00 1.00"; echo " 30 10 ${idle} 8.26 9.00 9.00"; sleep .1`

test('a machine that stays busy is waited for, then the release goes on with a warning', () => fixture(rows(40), (run, file) => {
  const out = run('1', 'start', file, 'smoke')
  assert.match(out, /smoke start: busy, waiting up to 1 s/)
  assert.match(out, /smoke start: WARNING, still busy after \d+ s, going on\. idle 40% .*load 8\.26, busiest: backupd/)
  assert.match(run('1', 'end', file, 'smoke'), /smoke end: idle 40% .*during the test: backupd/)
}))

test('it goes on as soon as the machine is quiet', () => fixture(rows('$([ "$n" -lt 3 ] && echo 40 || echo 70)'), (run, file) => {
  assert.match(run('60', 'start', file, 'smoke'), /quiet after \d+ s, going on\. idle 70%/)
}))

test('after a deploy it reads without waiting', () => fixture(rows(5), (run, file) => {
  assert.doesNotMatch(run('0', 'start', file, 'smoke'), /waiting/)
  assert.ok(existsSync(file))
}))

test('a reading that fails says so and never fails the release', () => fixture('exit 1', (run, file) => {
  for (const args of [['wait', 'staging'], ['start', file, 'smoke'], ['end', file, 'smoke']])
    assert.match(run('60', ...args), /^SMOKE MACHINE not read: /)
}))
