// disk-guard.py stands between our jobs and a full disk on the owner's laptop. It runs here with a made-up free space.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const GUARD = join(dirname(fileURLToPath(import.meta.url)), 'disk-guard.py')
// argv[1] is the guard, argv[2] the free space as a Python expression of n, how many times it was asked before.
const LOAD = `import itertools, sys
source, free, looks = open(sys.argv[1]).read().replace('sys.exit(main())', ''), sys.argv[2], itertools.count()
exec(compile(source, sys.argv[1], 'exec'))
free_gb = lambda: eval(free, {'n': next(looks)})
sys.argv = sys.argv[:1] + ['--load', '9999'] + sys.argv[3:]
sys.exit(main())`

function guard(free, command, detached = true) {
  return new Promise((done) => {
    const child = spawn('python3', ['-I', '-c', LOAD, GUARD, free, '--', ...command], { detached, stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.on('close', (code) => done({ code, out, pid: child.pid }))
  })
}

test('the disk guard starts nothing without room, or where it does not lead its own process group', async () => {
  const [full, shared] = await Promise.all([guard('129.9', ['echo', 'JOB RAN']), guard('500.0', ['echo', 'JOB RAN'], false)])
  for (const r of [full, shared]) {
    assert.equal(r.code, 75, r.out)
    assert.doesNotMatch(r.out, /JOB RAN/)
  }
})

test('the disk guard hands on the exit code, and ends its whole job when the disk fills', async () => {
  const [plain, filling] = await Promise.all([
    guard('140.0', ['bash', '-c', 'exit 7']),
    guard('140.0 if n < 1 else 119.9', ['bash', '-c', 'sleep 60 & sleep 60; sleep 60']),
  ])
  assert.equal(plain.code, 7, plain.out)
  assert.equal(filling.code, 76, filling.out)
  assert.throws(() => process.kill(-filling.pid, 0), { code: 'ESRCH' }, 'something of the job is still running')
})
