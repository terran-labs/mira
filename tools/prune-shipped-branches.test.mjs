// Deleting shipped branches (tools/prune-shipped-branches.mjs): what may go and what never does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectPrunable } from './prune-shipped-branches.mjs'

const TOOL = fileURLToPath(new URL('./prune-shipped-branches.mjs', import.meta.url))
const ref = (branch, shipped = true) => ({ branch, sha: `sha-${branch}`, shipped })
const names = (list) => list.map((p) => p.branch)

// Bug this guards: deleting a branch whose work exists nowhere else.
test('only a branch whose tip is in the live beta is ever listed', () => {
  const { prune, refused } = selectPrunable({ refs: [ref('fix/11-live'), ref('fix/14-unshipped', false)] })
  assert.deepEqual(names(prune), ['fix/11-live'])
  assert.deepEqual(refused, [])
})

// Bug: issue-media is embedded by closed issues, film lanes are never for main, and main is main.
test('main, issue media, lanes and release branches are never listed', () => {
  const refs = ['main', 'issue-media', 'cinema/scenes-w50', 'study/556-alpine-sunrise', 'exp/4-trial', 'probe/first-world', 'release/notes', 'release/beta-3461-ledger', 'release/beta-3400'].map((b) => ref(b))
  assert.deepEqual(names(selectPrunable({ refs }).prune), [])
})

// Bug: a shipped branch whose worktree still holds an unsaved experiment lost its home.
test('a branch with uncommitted or untracked work in its worktree is refused', () => {
  const { prune, refused } = selectPrunable({
    refs: [ref('fix/11-live'), ref('fix/12-dirty'), ref('fix/13-ahead')],
    worktrees: [
      { branch: 'fix/11-live', path: '/wt/11', dirty: false, ahead: 0 },
      { branch: 'fix/12-dirty', path: '/wt/12', dirty: true, ahead: 0 },
      { branch: 'fix/13-ahead', path: '/wt/13', dirty: false, ahead: 2 },
    ],
  })
  assert.deepEqual(prune, [{ branch: 'fix/11-live', sha: 'sha-fix/11-live', worktree: '/wt/11' }])
  assert.deepEqual(names(refused), ['fix/12-dirty', 'fix/13-ahead'])
  assert.match(refused[0].why, /uncommitted or untracked work \(\/wt\/12\)/)
  assert.match(refused[1].why, /2 commits the remote does not/)
})

// Bug: a rollback or a production promote needing a pin that was swept away.
test('release pins go only when asked, keeping the newest and the one production was built from', () => {
  const refs = [3435, 3500, 3501, 3502, 3503].map((n) => ref(`release/beta-${n}`))
  assert.deepEqual(names(selectPrunable({ refs }).prune), [])
  const { prune } = selectPrunable({ refs, pins: true, keepPins: 2, productionPin: 'release/beta-3435' })
  assert.deepEqual(names(prune), ['release/beta-3500', 'release/beta-3501'])
})

/** A real remote with a shipped branch, an unshipped one stacked on it, and a dirty worktree. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mira-prune-'))
  const origin = join(dir, 'origin.git'), repo = join(dir, 'repo')
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (file, text) => { writeFileSync(join(repo, file), text); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD') }
  execFileSync('git', ['init', '-q', '--bare', origin], { env })
  mkdirSync(join(repo, 'release-notes'), { recursive: true })
  git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', origin)
  const base = commit('game', 'base')
  const live = commit('live', 'in the beta')
  const dirty = commit('dirty', 'shipped, with a worktree in use')
  const record = commit('release-notes/betas.tsv', `v26.12.2312\ttag\t${dirty}\t2026-12-23 20:34 PST\n`)
  const stacked = commit('stacked', 'built on the shipped branch, not shipped')
  const push = (branch, at) => git('push', '-q', 'origin', `${at}:refs/heads/${branch}`)
  push('main', base); push('fix/11-live', live); push('fix/12-dirty', dirty); push('release/beta-3531', record); push('feat/14-stacked', stacked)
  git('fetch', '-q', 'origin')
  git('branch', '-q', 'fix/12-dirty', dirty)
  git('worktree', 'add', '-q', join(dir, 'wt12'), 'fix/12-dirty')
  writeFileSync(join(dir, 'wt12', 'notes.txt'), 'an unsaved experiment')
  const remote = () => execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: origin, env, encoding: 'utf8' }).trim().split('\n').sort()
  const tool = (...args) => spawnSync(process.execPath, [TOOL, ...args], { cwd: repo, env, encoding: 'utf8' })
  return { dir, origin, repo, git, remote, tool, live, stacked, env }
}
const ALL = ['feat/14-stacked', 'fix/11-live', 'fix/12-dirty', 'main', 'release/beta-3531']

// Bug: a look at what would go must change nothing, and a delete must name the beta that was verified.
test('a dry run and a delete that names the wrong beta change nothing', () => {
  const f = fixture()
  try {
    const dry = f.tool()
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /would delete {2}fix\/11-live/)
    assert.match(dry.stdout, /REFUSED {2}fix\/12-dirty/)
    assert.doesNotMatch(dry.stdout, /feat\/14-stacked|release\/beta-3531|would delete {2}main/)
    for (const args of [['--delete'], ['--delete', '--beta', 'v26.12.2311']]) {
      const wrong = f.tool(...args)
      assert.equal(wrong.status, 2)
      assert.match(wrong.stderr, /FAILED, nothing was deleted.*--beta v26\.12\.2312/)
    }
    assert.deepEqual(f.remote(), ALL)
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})

// Bug: deleting a shipped branch must not take unshipped work, a branch built on it, or a dirty worktree with it.
test('a delete removes the shipped branch only, records its sha, and leaves what is built on it whole', () => {
  const f = fixture()
  try {
    const run = f.tool('--delete', '--beta', 'v26.12.2312')
    assert.equal(run.status, 0, run.stdout + run.stderr)
    assert.deepEqual(f.remote(), ALL.filter((b) => b !== 'fix/11-live'))
    // The branch stacked on the shipped one still has every commit, the shipped ones included.
    const kept = execFileSync('git', ['rev-list', 'feat/14-stacked'], { cwd: f.origin, env: f.env, encoding: 'utf8' })
    assert.ok(kept.includes(f.live) && kept.includes(f.stacked))
    assert.ok(existsSync(join(f.dir, 'wt12', 'notes.txt')))
    const log = readFileSync(join(f.repo, '.git', 'pruned-branches.tsv'), 'utf8')
    assert.match(log, new RegExp(`\\tv26\\.12\\.2312\\tfix/11-live\\t${f.live}\\n$`))
    // The record restores it.
    f.git('push', '-q', 'origin', `${f.live}:refs/heads/fix/11-live`)
    assert.deepEqual(f.remote(), ALL)
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})

// Bug: a branch that gained a commit after the check was deleted with it.
test('a branch whose remote tip moved after it was checked is not deleted', () => {
  const f = fixture()
  try {
    // Another clone pushes to the shipped branch; this checkout has not fetched it.
    const other = join(f.dir, 'other')
    execFileSync('git', ['clone', '-q', '--branch', 'fix/11-live', f.origin, other], { env: f.env })
    writeFileSync(join(other, 'more'), 'new work')
    execFileSync('git', ['add', '-A'], { cwd: other, env: f.env })
    execFileSync('git', ['commit', '-qm', 'more'], { cwd: other, env: f.env })
    execFileSync('git', ['push', '-q', 'origin', 'HEAD:fix/11-live'], { cwd: other, env: f.env })
    const run = f.tool('--delete', '--beta', 'v26.12.2312')
    assert.equal(run.status, 1, run.stdout + run.stderr)
    assert.match(run.stdout, /NOT DELETED {2}fix\/11-live/)
    assert.deepEqual(f.remote(), ALL)
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})
