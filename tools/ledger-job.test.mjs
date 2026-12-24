// The small job on the release Mac (#1063): it must stay out of the way, and never run twice at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const mac = { skip: process.platform === 'darwin' ? false : 'launchd and stat -f are only on a Mac' }

test('a turn does nothing while the page is fresh, the Mac is busy or another turn runs; install and uninstall leave no trace', mac, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mira-job-')))
  const children = []
  try {
    const repo = join(dir, 'repo'), bin = join(dir, 'bin'), home = join(dir, 'home'), out = join(repo, '.runtime/ledger'), log = join(dir, 'log')
    for (const d of [join(repo, 'tools/lib'), bin, home, out]) mkdirSync(d, { recursive: true })
    const files = /^FILES="(.+)"$/m.exec(readFileSync(join(HERE, 'ledger-job.sh'), 'utf8'))[1].split(' ')
    for (const f of files) copyFileSync(join(HERE, '..', f), join(repo, f))
    const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    fake('sysctl', 'echo "{ ${FAKE_LOAD:-3.0} 1.0 1.0 }"')
    fake('node', 'echo "node $(basename "$1") nice=$(ps -o nice= -p $$ | tr -d " ")" >> "$FAKE_LOG"')
    fake('launchctl', 'echo "launchctl $1" >> "$FAKE_LOG"')
    const env = { ...process.env, HOME: home, PATH: bin + delimiter + process.env.PATH, FAKE_LOG: log, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init', '-q', '-b', 'main'); git('add', 'tools'); git('commit', '-qm', 'tools')
    const job = (args, more = {}) => spawnSync('sh', [join(repo, 'tools/ledger-job.sh'), ...args], { cwd: repo, env: { ...env, ...more }, encoding: 'utf8' })
    const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [])

    assert.match(job(['run'], { FAKE_LOAD: '12.5' }).stdout, /SKIPPED: load 12.5/)
    const running = spawn('sh', ['-c', 'sleep 30; : ledger-job.sh'], { stdio: 'ignore' }); children.push(running)
    writeFileSync(join(out, 'job.pid'), `${running.pid}\n`)
    assert.match(job(['run']).stdout, /SKIPPED: turn \d+ is still running/)
    assert.deepEqual(calls(), [])
    // A lock left by a crash, its number since given to some other process, holds nothing up.
    writeFileSync(join(out, 'job.pid'), `${process.pid}\n`)
    assert.match(job(['run']).stdout, /START load 3.0[\s\S]*END rc=0/)
    assert.deepEqual(calls(), ['node lost-work-ledger.mjs nice=19'])
    assert.equal(existsSync(join(out, 'job.pid')), false)
    writeFileSync(join(out, 'ledger.json'), '{}')
    assert.equal(job(['run']).stdout, '')
    utimesSync(join(out, 'ledger.json'), Date.now() / 1000 - 3600, Date.now() / 1000 - 3600)
    assert.match(job(['run']).stdout, /END rc=0/)

    // A tool that hangs is ended, and the lock goes with it.
    utimesSync(join(out, 'ledger.json'), Date.now() / 1000 - 3600, Date.now() / 1000 - 3600)
    fake('node', 'exec sleep 30')
    assert.match(job(['run'], { MIRA_LEDGER_LIMIT_S: '1' }).stdout, /END rc=142/)
    assert.equal(existsSync(join(out, 'job.pid')), false)
    fake('node', 'exit 0')

    const file = join(home, 'Library/LaunchAgents/cc.mira.lost-work-ledger.plist')
    assert.equal(job(['run', '--push']).status, 1)
    assert.notEqual(job(['install']).status, 0)
    const done = job(['install', 'HEAD'])
    assert.equal(done.status, 0, done.stderr)
    execFileSync('plutil', ['-lint', file])
    const plist = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }))
    assert.deepEqual([plist.Nice, plist.LowPriorityIO, plist.ProcessType, plist.StartInterval], [19, true, 'Background', 600])
    assert.ok(existsSync(plist.ProgramArguments[1]) && dirname(plist.ProgramArguments[1]) === join(out, 'job/tools'))
    assert.equal(readFileSync(join(out, 'job/COMMIT'), 'utf8').trim(), git('rev-parse', 'HEAD'))
    // The installed copy finds the same checkout and folder by itself.
    utimesSync(join(out, 'ledger.json'), Date.now() / 1000 - 3600, Date.now() / 1000 - 3600)
    assert.match(spawnSync('sh', plist.ProgramArguments.slice(1), { cwd: '/', env, encoding: 'utf8' }).stdout, /END rc=0/)
    assert.equal(job(['uninstall']).status, 0)
    assert.deepEqual([existsSync(file), existsSync(join(out, 'job')), existsSync(join(out, 'ledger.json'))], [false, false, true])
    assert.deepEqual(calls().filter((l) => l.startsWith('launchctl')), ['launchctl bootout', 'launchctl bootstrap', 'launchctl bootout'])
  } finally { for (const c of children) c.kill(); rmSync(dir, { recursive: true, force: true }) }
})
