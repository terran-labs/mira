// The Nexus runner is tested on Nexus (tools/nexus/README.md). This only holds that every file in it
// still parses, which is safe on any machine and catches a broken edit before it is installed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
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
