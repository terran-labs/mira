// The small job on the release Mac (#1063): it must stay out of the way, and never run twice at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const mac = { skip: process.platform === 'darwin' ? false : 'launchd and stat -f are only on a Mac' }
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (done, what) => { for (let i = 0; i < 200; i++) { if (done()) return; await pause(50) } assert.fail(what) }

test('a turn reads the worktrees only on a quiet Mac, waits an hour after any attempt, ends what it started, and leaves no trace when removed', mac, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mira-job-')))
  const children = []
  try {
    const repo = join(dir, 'repo'), bin = join(dir, 'bin'), home = join(dir, 'home'), out = join(repo, '.runtime/ledger'), log = join(dir, 'log'), grandchild = join(dir, 'grandchild')
    for (const d of [join(repo, 'tools/lib'), bin, home, out]) mkdirSync(d, { recursive: true })
    const files = /^FILES="(.+)"$/m.exec(readFileSync(join(HERE, 'ledger-job.sh'), 'utf8'))[1].split(' ')
    for (const f of files) copyFileSync(join(HERE, '..', f), join(repo, f))
    const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    fake('sysctl', 'echo "{ $(cat "$FAKE_LOAD_FILE" 2>/dev/null || echo "${FAKE_LOAD:-3.0}") 1.0 1.0 }"')
    const works = 'case "$*" in *--waiting*) how=" --waiting" ;; *) how= ;; esac; echo "node $(basename "$1")$how $([ "$(ps -o nice= -p $$)" -ge 19 ] && echo low || echo HIGH)" >> "$FAKE_LOG"'
    fake('node', works)
    fake('launchctl', 'echo "launchctl $1" >> "$FAKE_LOG"; [ "$1" != print ]')
    const env = { ...process.env, HOME: home, PATH: bin + delimiter + process.env.PATH, FAKE_LOG: log, FAKE_LOAD_FILE: join(dir, 'load'), MIRA_HEAVY_ROOT: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init', '-q', '-b', 'main'); git('add', 'tools'); git('commit', '-qm', 'tools')
    const job = (args, more = {}) => spawnSync('sh', [join(repo, 'tools/ledger-job.sh'), ...args], { cwd: repo, env: { ...env, ...more }, encoding: 'utf8' })
    const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [])
    const old = (...names) => { for (const n of names) utimesSync(join(out, n), Date.now() / 1000 - 3600, Date.now() / 1000 - 3600) }
    const [collect, rescue, ledger] = ['node nexus-collector.mjs low', 'node local-rescue.mjs low', 'node lost-work-ledger.mjs low']

    const running = spawn('sh', ['-c', 'sleep 30; : ledger-job.sh'], { stdio: 'ignore' }); children.push(running)
    writeFileSync(join(out, 'job.pid'), `${running.pid}\n`)
    assert.match(job(['run']).stdout, /SKIPPED: turn \d+ is still running/)
    assert.deepEqual(calls(), [])
    // A lock left by a crash, its number since given to some other process, holds nothing up.
    writeFileSync(join(out, 'job.pid'), `${process.pid}\n`)
    // A turn would keep a release waiting at its gate, so none starts. A file from hours ago holds nothing, nor does one whose release is gone.
    const hold = join(dir, 'hold'), gate = (pid) => writeFileSync(hold, `${pid}\ngate\n`)
    gate(process.pid); assert.match(job(['run'], { FAKE_LOAD: '12.5' }).stdout, /WAITS: a release holds this Mac\n$/)
    assert.deepEqual([calls(), existsSync(join(out, 'page.tried'))], [[], false])
    utimesSync(hold, Date.now() / 1000 - 4 * 3600, Date.now() / 1000 - 4 * 3600)
    // On a busy Mac the page is still rebuilt, without reading the worktrees.
    assert.match(job(['run'], { FAKE_LOAD: '12.5' }).stdout, /START load 12.5[\s\S]*END rc=0/)
    assert.deepEqual(calls(), [collect, ledger])
    gate(spawnSync('true').pid) // stays for the turns below
    assert.equal(existsSync(join(out, 'job.pid')), false)
    assert.equal(job(['run'], { FAKE_LOAD: '12.5' }).stdout, '')
    // The first quiet moment reads them, even while the page is new, and then not again for an hour.
    assert.match(job(['run']).stdout, /reading worktrees, load 3.0[\s\S]*END rc=0/)
    assert.deepEqual(calls().slice(2), [rescue, ledger])
    assert.equal(job(['run']).stdout, '')
    // Bug: a backup at work on the same record counted as a failure, and the worktrees waited another hour. The next turn reads them.
    old('worktrees.tried', 'page.tried'); fake('node', `${works}\ncase "$1" in *local-rescue*) exit 75 ;; esac`)
    assert.match(job(['run']).stdout, /worktrees not read: another run of the rescue is at work\n.*END rc=0\n$/)
    assert.deepEqual([calls().splice(4), existsSync(join(out, 'worktrees.tried'))], [[collect, rescue, ledger], false])
    // Bug: the page was built again at every look for as long as that backup lasted. It keeps to its hour.
    assert.match(job(['run']).stdout, /worktrees not read: another run of the rescue is at work\n.*END rc=0, the page is not due\n$/)
    assert.deepEqual([calls().slice(7), existsSync(join(out, 'worktrees.tried'))], [[rescue], false])
    fake('node', works); assert.match(job(['run']).stdout, /reading worktrees[\s\S]*END rc=0/); assert.deepEqual(calls().slice(8), [rescue, ledger])
    writeFileSync(log, calls().slice(0, 4).join('\n') + '\n')
    // The Mac got busy while the first steps ran: the load is asked for again.
    old('worktrees.tried', 'page.tried'); fake('node', `${works}\necho 40 > "$FAKE_LOAD_FILE"`)
    assert.match(job(['run']).stdout, /START load 3.0[\s\S]*worktrees not read: load 40[\s\S]*END rc=0$/m)
    assert.deepEqual(calls().slice(4), [collect, ledger])
    // Bug: a load that swings around the limit rebuilt the page every ten minutes. Now the page keeps to its hour.
    rmSync(join(dir, 'load')); fake('sysctl', 'n=$(cat "$FAKE_LOAD_FILE" 2>/dev/null || echo 3); echo 40 > "$FAKE_LOAD_FILE"; echo "{ $n 1.0 1.0 }"')
    assert.match(job(['run']).stdout, /START load 3[\s\S]*worktrees not read: load 40\n.*END rc=0, the page is not due\n$/)
    assert.equal(calls().length, 6)
    fake('sysctl', 'echo "{ ${FAKE_LOAD:-3.0} 1.0 1.0 }"')
    // A release that begins during a turn: the step that runs ends, the next does not start, the page says why it is old, and it is due again.
    writeFileSync(join(out, 'ledger.json'), '{}'); old('page.tried'); utimesSync(join(out, 'worktrees.tried'), new Date(), new Date()); fake('node', `${works}\nprintf '${process.pid}\\ngate\\n' > ${hold}`)
    assert.match(job(['run']).stdout, /WAITS: a release holds this Mac\n$/)
    assert.deepEqual([calls().slice(6), existsSync(join(out, 'page.tried')), existsSync(join(out, 'job.pid'))], [[collect, 'node lost-work-ledger.mjs --waiting low'], false, false])
    rmSync(hold); rmSync(join(out, 'ledger.json')); writeFileSync(join(out, 'page.tried'), '')

    // Bug: a step that hangs was ended, and the git and gh it had started went on. And a failed turn came back every ten minutes.
    old('page.tried'); utimesSync(join(out, 'worktrees.tried'), new Date(), new Date()); fake('node', `sleep 30 & echo $! > ${grandchild}; wait`)
    assert.match(job(['run'], { MIRA_LEDGER_LIMIT_S: '1' }).stdout, /the Nexus collector failed[\s\S]*END rc=142/)
    assert.equal(alive(Number(readFileSync(grandchild, 'utf8'))), false)
    assert.equal(existsSync(join(out, 'job.pid')), false)
    assert.equal(job(['run']).stdout, '')
    // Bug: a step that ignores the request to stop held the lock for ever.
    old('page.tried'); fake('node', `case "$1" in *collector*) trap "" TERM; echo $$ > ${grandchild}; sleep 30; sleep 30 ;; esac`)
    assert.match(job(['run'], { MIRA_LEDGER_LIMIT_S: '1' }).stdout, /the Nexus collector failed[\s\S]*END rc=0/)
    assert.equal(alive(Number(readFileSync(grandchild, 'utf8'))), false)
    fake('node', `sleep 30 & echo $! > ${grandchild}; wait`)
    // Stopped by launchd in the middle of a step: the same, at once.
    old('page.tried'); rmSync(grandchild)
    const turn = spawn('sh', [join(repo, 'tools/ledger-job.sh'), 'run'], { cwd: repo, env, stdio: 'ignore' }); children.push(turn)
    const gone = new Promise((done) => turn.on('exit', done))
    await until(() => existsSync(grandchild) && readFileSync(grandchild, 'utf8').trim(), 'the step started')
    turn.kill('SIGTERM')
    assert.equal(await gone, 143)
    assert.equal(alive(Number(readFileSync(grandchild, 'utf8'))), false)
    assert.equal(existsSync(join(out, 'job.pid')), false)
    // The start is written by the first install that works, before the first turn, and stays as it was written.
    const begun = join(out, 'start.json')
    fake('node', `case "$*" in *--start*) [ ! -f "$NO_PAGE" ] || exit 1; [ -f ${begun} ] || date > ${begun} ;; esac`)

    const file = join(home, 'Library/LaunchAgents/cc.mira.lost-work-ledger.plist'), copy = join(out, 'job')
    for (const flag of ['--push', '--nudge']) assert.equal(job(['run', flag]).status, 1)
    assert.notEqual(job(['install']).status, 0)
    assert.equal(job(['install', 'HEAD'], { NO_PAGE: log }).status, 1); assert.deepEqual([existsSync(file), existsSync(copy)], [false, false])
    fake('launchctl', '[ "$1" != print ] && [ "$1" != bootstrap ]')
    assert.equal(job(['install', 'HEAD']).status, 1); assert.deepEqual([existsSync(begun), existsSync(file)], [false, false]) // or launchd would load it at the next login, with no start
    fake('launchctl', 'echo "launchctl $1" >> "$FAKE_LOG"; [ "$1" != print ]')
    const done = job(['install', 'HEAD'])
    assert.equal(done.status, 0, done.stderr)
    execFileSync('plutil', ['-lint', file])
    const plist = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }))
    assert.deepEqual([plist.Nice, plist.LowPriorityIO, plist.ProcessType, plist.StartInterval], [19, true, 'Background', 600])
    assert.ok(existsSync(plist.ProgramArguments[1]) && dirname(plist.ProgramArguments[1]) === join(copy, 'tools'))
    assert.equal(readFileSync(join(copy, 'COMMIT'), 'utf8').trim(), git('rev-parse', 'HEAD'))
    // The copy has every file its tools ask for, and finds the same checkout and folder by itself.
    for (const tool of files.filter((f) => /^tools\/[^/]+\.mjs$/.test(f))) execFileSync(process.execPath, ['--input-type=module', '-e', `process.argv.length = 1; await import(${JSON.stringify(join(copy, tool))})`], { cwd: repo, env: { ...env, PATH: process.env.PATH }, stdio: 'pipe' })
    old('page.tried')
    assert.match(spawnSync('sh', plist.ProgramArguments.slice(1), { cwd: '/', env, encoding: 'utf8' }).stdout, /END rc=0/)
    // Bug: a commit without the tools took the working copy away.
    git('rm', '-q', '-r', '--cached', 'tools/lib'); git('commit', '-qm', 'no tools')
    assert.equal(job(['install', 'HEAD']).status, 1)
    assert.equal(readFileSync(join(copy, 'COMMIT'), 'utf8').trim(), git('rev-parse', 'HEAD^'))
    writeFileSync(begun, 'the first'); git('reset', '-q', '--hard', 'HEAD^'); assert.equal(job(['install', 'HEAD']).status, 0)
    assert.equal(job(['uninstall']).status, 0); assert.equal(readFileSync(begun, 'utf8'), 'the first')
    assert.deepEqual([existsSync(file), existsSync(copy), existsSync(`${copy}.new`)], [false, false, false])
    const load = ['launchctl bootout', 'launchctl print', 'launchctl bootstrap']
    assert.deepEqual(calls().filter((l) => l.startsWith('launchctl')), [...load, ...load, 'launchctl bootout'])
  } finally { for (const c of children) c.kill(); rmSync(dir, { recursive: true, force: true }) }
})
