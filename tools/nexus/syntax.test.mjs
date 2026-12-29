// The Nexus runner is tested on Nexus (tools/nexus/README.md). Check syntax and scratch setup here without starting a worker.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const files = [...readdirSync(HERE), ...readdirSync(join(HERE, 'tests')).map((f) => join('tests', f))]

test('every runner shell script parses', () => {
  const shell = files.filter((f) => f.endsWith('.sh'))
  assert.ok(shell.length > 10)
  for (const f of shell) {
    const r = spawnSync('bash', ['-n', join(HERE, f)], { encoding: 'utf8' })
    assert.equal(r.status, 0, `${f}: ${r.stderr}`)
  }
})

test('every runner Python file compiles', () => {
  const py = files.filter((f) => f.endsWith('.py'))
  assert.ok(py.length >= 4)
  for (const f of py) {
    // compile() in memory, so no __pycache__ is written beside the tracked files
    const r = spawnSync('python3', ['-I', '-c', 'import sys; compile(open(sys.argv[1]).read(), sys.argv[1], "exec")', join(HERE, f)], { encoding: 'utf8' })
    assert.equal(r.status, 0, `${f}: ${r.stderr}`)
  }
})

test('the runner creates logs under job scratch and exports it to child processes', () => {
  const home = mkdtempSync(join(tmpdir(), 'runner-'))
  try {
    const temp = join(home, 'temporary disk')
    for (const override of ['', join(home, 'worker disk')]) {
      const result = spawnSync('bash', ['-c', `
        iostat() { echo "0 0 100"; }
        sysctl() { echo 8; }
        . "$1"
        printenv TMPDIR
        echo "$NEXUS_LOGS"
      `, 'runner', join(HERE, 'nexus-lib.sh')], {
        encoding: 'utf8', env: { HOME: home, TMPDIR: temp, MIRA_TMP_DIR: override },
      })
      const scratch = override || temp, logs = join(scratch, 'mira-logs')
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(result.stdout.trim().split('\n'), [scratch, logs])
      assert.ok(existsSync(logs))
      assert.ok(!existsSync(join(home, 'mira-logs')))
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
