// Accepted work and the train that must carry it (#1063): #943, #933 and #920 missed three or four betas
// because nothing compared a train with the list. Runs the real tools/ship.sh with its release stubbed.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseLeftBehind } from './accepted.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))

test('a branch is left behind only by name and with a reason', () => {
  assert.deepEqual([...parseLeftBehind('fix/933-audit (waits for #1050)\nfix/920-gate\n\n(why)')], [['fix/933-audit', 'waits for #1050']])
})

/** Run a program without holding up the other test. */
const runs = (cmd, args, options) => new Promise((done) => execFile(cmd, args, options, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr })))

/** A train on beta v26.12.2403, two work branches on its origin, the real accepted.mjs and ship.sh, a release that only writes that it ran. */
function fakeTrain(dir) {
  const repo = join(dir, 'repo'), origin = join(dir, 'origin.git'), bin = join(dir, 'bin'), out = join(dir, 'out')
  for (const d of [join(repo, 'tools/lib'), join(repo, 'release-notes'), bin, out]) mkdirSync(d, { recursive: true })
  for (const f of ['ship.sh', 'accepted.mjs', 'unshipped-report.mjs', 'ship-dry.mjs', 'lib/legacy-env.sh']) copyFileSync(join(HERE, f), join(repo, 'tools', f))
  writeFileSync(join(repo, 'tools/release-notes.mjs'), "console.log(process.argv[2] === 'next' ? 'v26.12.2404' : 'notes ok')\n")
  writeFileSync(join(repo, 'tools/heavy.py'), '')
  writeFileSync(join(repo, 'tools/fake-release.sh'), '#!/bin/sh\necho "$*" >> "$MIRA_SHIP_OUT/released"\n', { mode: 0o755 })
  writeFileSync(join(bin, 'sysctl'), '#!/bin/sh\necho "{ 1.0 1.0 1.0 }"\n', { mode: 0o755 })
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test',
    MIRA_SHIP_GAP_S: '0', MIRA_GATE_HOLD_S: '0', MIRA_GATE_POLL_S: '1', MIRA_GATE_TIMEOUT_S: '20', MIRA_SHIP_DRY: '0', MIRA_SHIP_RELEASE: 'tools/fake-release.sh', MIRA_SHIP_OUT: out, MIRA_SHIP_STABLE: join(dir, 'stable'), MIRA_HEAVY_ROOT: join(dir, 'heavy') }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (file, ...more) => { writeFileSync(join(repo, file), file); git('add', '-A'); git('commit', '-qm', file, ...more); return git('rev-parse', 'HEAD') }
  git('init', '-q', '-b', 'train'); git('init', '-q', '--bare', origin); git('remote', 'add', 'origin', origin)
  const beta = commit('game')
  writeFileSync(join(repo, 'release-notes/betas.tsv'), `v26.12.2403\ttag\t${beta}\t2026-12-24 11:00 PST\n`); commit('record')
  for (const name of ['fix/943-mist', 'fix/933-audit']) { git('checkout', '-q', '-b', name, beta); commit(name.replace('/', '-')); git('push', '-q', 'origin', name) }
  git('checkout', '-q', 'train')
  const accepted = (...args) => runs(process.execPath, ['tools/accepted.mjs', ...args], { cwd: repo, env, encoding: 'utf8' })
  const ship = async (mode = '--beta') => { const r = await runs('sh', ['tools/ship.sh', '9', 'note', ...(mode ? [mode] : [])], { cwd: repo, env, encoding: 'utf8' }); return { text: r.stdout + r.stderr, done: readFileSync(join(out, 'mira-ship-9.done'), 'utf8').trim(), released: existsSync(join(out, 'released')) } }
  return { dir, repo, beta, git, commit, accepted, ship }
}
const inFolder = (work) => async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mira-train-')))
  try { await work(fakeTrain(dir)) } finally { rmSync(dir, { recursive: true, force: true }) }
}

describe('the real tools on a small train', { concurrency: true }, () => {
  test('a beta train stops when it leaves accepted work behind, and goes when it carries it or says so', inFolder(async ({ dir, repo, beta, git, commit, accepted, ship }) => {
    const said = await accepted('accept', 'fix/943-mist')
    assert.equal(said.status, 0, said.stderr)
    assert.match(said.stdout, /For issue #943, one line:\nAccepted: `[0-9a-f]{9}` on `fix\/943-mist`/)
    assert.equal((await accepted('accept', 'fix/933-audit')).status, 0)
    assert.equal((await accepted('accept', 'fix/404-nothing')).status, 1)

    const stopped = await ship()
    assert.match(stopped.text, /MISSING fix\/943-mist .*#943/)
    assert.match(stopped.text, /TRAIN CHECK: STOP, 0 accepted in the train, 0 left behind by name, 2 missing/)
    assert.equal(stopped.done, 'the train leaves accepted work behind; nothing released (see TRAIN CHECK above)')
    assert.equal(stopped.released, false)

    // A parked work branch says what is left with the same trailer. Merged in, it must not excuse itself.
    git('checkout', '-q', '-b', 'fix/12-parked', beta); commit('parked', '-m', 'Left-behind: fix/933-audit (frames)')
    git('checkout', '-q', 'train'); git('merge', '-q', '--no-ff', '-m', 'Merge parked', 'fix/12-parked')
    git('merge', '-q', '--no-ff', '-m', 'Merge 943', 'fix/943-mist')
    assert.match((await ship()).text, /STOP, 1 accepted in the train, 0 left behind by name, 1 missing/)

    git('commit', '-q', '--allow-empty', '-m', 'Leave the audit', '-m', 'Left-behind: fix/933-audit (waits for #1050)')
    const gone = await ship()
    assert.match(gone.text, /left behind by name: fix\/933-audit .*waits for #1050/)
    assert.equal(gone.done, 'release rc=0', gone.text)
    assert.equal(gone.released, true)

    // The next train starts at the next beta, and is asked again.
    writeFileSync(join(repo, 'release-notes/betas.tsv'), `v26.12.2404\ttag\t${git('rev-parse', 'HEAD')}\t2026-12-24 12:00 PST\n`); commit('record-2')
    assert.match((await ship()).text, /STOP, 1 accepted in the train, 0 left behind by name, 1 missing/)
    // A list that cannot be read is not an empty list.
    git('remote', 'set-url', 'origin', join(dir, 'gone.git'))
    assert.equal((await ship()).done, 'the accepted list could not be read; nothing released (see TRAIN CHECK above)')
  }))

  // Bug: #1004's job said passed while a test in it failed. Neither its branch nor one that contains it is accepted by accident.
  test('a branch with a hidden test failure is not accepted', inFolder(async ({ repo, beta, git, commit, accepted }) => {
    git('checkout', '-q', '-b', 'feat/1004-daylight', beta); const failed = commit('daylight'); git('checkout', '-q', '-b', 'feat/1002-sliders'); commit('sliders')
    git('checkout', '-q', '-b', 'fix/7-other', beta); commit('other'); git('push', '-q', 'origin', 'feat/1004-daylight', 'feat/1002-sliders', 'fix/7-other'); git('checkout', '-q', 'train')
    mkdirSync(join(repo, '.runtime/ledger'), { recursive: true }); writeFileSync(join(repo, '.git/info/exclude'), '.runtime\n')
    const pageOf = (...rows) => writeFileSync(join(repo, '.runtime/ledger/ledger.json'), JSON.stringify({ at: '2026-12-24T20:00:00Z', rows }))
    pageOf({ key: 'hidden:1224-093409-run-3c2d797ad', branch: 'feat/1004-daylight', tip: failed.slice(0, 9), sha: failed, reasons: [{ kind: 'hidden-failure', text: 'Reported pass, test failed, no later pass.' }], notes: ['Nexus job.'] })
    for (const name of ['feat/1004-daylight', 'feat/1002-sliders']) {
      const refused = await accepted('accept', name)
      assert.equal(refused.status, 1)
      assert.match(refused.stderr, /Reported pass, test failed[\s\S]*Nothing was accepted[\s\S]*--answer 1224-093409-run-3c2d797ad/)
    }
    assert.match((await accepted('list')).stdout, /^0 accepted\.$/m)
    assert.equal((await accepted('accept', 'fix/7-other')).status, 0)
    pageOf()
    assert.equal((await accepted('accept', 'feat/1004-daylight')).status, 0)
  }))
})
