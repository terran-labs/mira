// The local rescue tool (#1063). Each test names the fault it is for. The repositories, the remote
// and "Nexus" are throwaway folders: `ssh` on the PATH is a stand-in that runs the command there.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dueFiles, folderFor, heldBecause, holdsSecret, looksSecret, parseStatus, quickList, sortFile } from './local-rescue.mjs'

const TOOL = fileURLToPath(new URL('./local-rescue.mjs', import.meta.url))
const FAKE_TOKEN = 'ghp_' + 'a1'.repeat(18) // put together here, so no scanner takes this file for a leak

// Bug: a key was copied or published because its name was not on the list, or an edited test about
// "secrets" in a cave was left out of the backup and lost.
test('files named like secrets are caught, and known source files are not', () => {
  for (const p of ['.env', 'server/.env.local', '.dev.vars', 'creator-links.txt', 'a/AuthKey_9X.p8', 'cert.pem', 'id_ed25519', 'my-api-token.txt', 'cloudflareToken.json', '.ssh/config', 'notes/credentials.md', 'signing key.txt']) assert.ok(looksSecret(p), p)
  for (const p of ['src/ui/keycap.ts', 'docs/keyframes.css', 'src/monkey.png', 'tests/ui/pause-keys.test.ts', 'src/tokenizer.ts']) assert.ok(!looksSecret(p), p)
  assert.ok(!looksSecret('tests/world/spring-cave-secrets-519.test.ts', true))
  assert.ok(looksSecret('server/.env', true))
  assert.ok(holdsSecret(`x = "${FAKE_TOKEN}"`))
  assert.ok(!holdsSecret('const token = readToken()'))
})

// Bug: two days of frames filled the disk on Nexus, or an edit to a tracked picture was left out.
test('build output and the pictures under .runtime are left out; tracked and ordinary files are kept', () => {
  const sort = (path, known = false, size = 10) => sortFile({ path, size, known })
  assert.equal(sort('node_modules/x/index.js'), 'buildOutput')
  assert.equal(sort('.runtime/1008/frame.png'), 'evidence')
  assert.equal(sort('.runtime/1008/notes.md'), 'keep')
  assert.equal(sort('public/about/one.webp', true), 'keep')
  assert.equal(sort('big.json', false, 51 * 1024 * 1024), 'tooLarge')
  assert.equal(sort('.env.local'), 'secretLike')
})

// Bug: work went to the public repository that should not have, or a branch was forced over another.
test('a branch is held for every reason the coordinator named', () => {
  const base = { branch: 'fix/1008-new-world', lastCommit: 1000, adds: [{ blob: 'b', path: 'src/a.ts' }], sizes: new Map([['b', 10]]), published: new Set(['tests/cave-secrets.test.ts']), remoteTip: null, follows: true }
  const why = (more, options = {}) => heldBecause({ ...base, ...more }, { now: 1000, all: false, ...options })
  const adds = (path) => ({ adds: [{ blob: 'b', path }] })
  assert.equal(why({}), null)
  assert.equal(why({ remoteTip: 'abc', follows: true }), null)
  for (const branch of ['main', 'release/beta-3538']) assert.match(why({ branch }), /never pushed/)
  assert.match(why({ remoteTip: 'abc', follows: false }), /never forces/)
  assert.match(why({ branch: 'ui/player-panel' }), /git branch -m ui\/player-panel ui\/<issue>-player-panel/)
  assert.match(why(adds('docs/shot.png')), /media or archives: docs\/shot\.png/)
  assert.match(why(adds('server/api-token.ts')), /looks like a secret/)
  assert.equal(why(adds('tests/cave-secrets.test.ts')), null)
  assert.match(why({ secretBlobs: new Set(['b']) }), /looks like a secret/)
  assert.match(why(adds('.runtime/look.mjs')), /private working files/)
  assert.match(why({ sizes: new Map([['b', 51 * 1024 * 1024]]) }), /over 50 MB/)
  assert.match(why({ sizes: new Map() }), /over 50 MB/) // a size nobody could read is no permission
  assert.match(why({}, { now: 1000 + 8 * 86400 }), /over 7 days old/)
  assert.equal(why({}, { now: 1000 + 8 * 86400, all: true }), null)
  assert.match(why(adds('shot.png'), { all: true }), /media/) // --all lifts the age, nothing else
})

test('git status is read whole, with odd names and deletions', () => {
  assert.deepEqual(parseStatus(' M a b.ts\0?? new "file".md\0 D gone.ts\0D  gone2.ts\0MM both.ts\0'), { changed: ['a b.ts', 'both.ts'], deleted: ['gone.ts', 'gone2.ts'], untracked: ['new "file".md'] })
})

// Bug: a tar was deleted on Nexus and its files still counted as saved; or a file edited after the copy did.
test('a file is copied again when it changed or when its tar is gone', () => {
  const files = [{ path: 'a', size: 1, mtime: 5 }, { path: 'b', size: 1, mtime: 9 }]
  const index = { a: { size: 1, mtime: 5, in: 'x.tgz' }, b: { size: 1, mtime: 8, in: 'x.tgz' } }
  assert.deepEqual(dueFiles(files, index, new Set(['x.tgz'])).take.map((f) => f.path), ['b'])
  assert.deepEqual(dueFiles(files, index, new Set()).take.map((f) => f.path), ['b', 'a'])
  assert.deepEqual(dueFiles(files, {}, new Set(), 1), { take: [files[1]], left: 1 }) // newest first, the rest next time
})

// Bug: a quick run never looked at a worktree again, so an edit there stayed unseen for ever.
test('a quick run reads what holds something, what git touched and the longest unread', () => {
  const worktrees = Array.from({ length: 300 }, (_, i) => ({ path: `/w${i}` }))
  const readAt = Object.fromEntries(worktrees.map((w, i) => [w.path, 1000 + i]))
  const touched = new Map(worktrees.map((w) => [w.path, 1]))
  touched.set('/w250', 5000)
  delete readAt['/w299']
  const picked = new Set(quickList(worktrees, { readAt, held: new Set(['/w280']), touched }).map((w) => w.path))
  for (const p of ['/w250', '/w280', '/w299', '/w0', '/w99']) assert.ok(picked.has(p), p)
  assert.ok(!picked.has('/w200'))
})

test('two worktrees of the same name get different folders that are safe in a shell', () => {
  const [a, b] = [folderFor('/tmp/x/before', '/dev/Syn3h'), folderFor('/tmp/y/before', '/dev/Syn3h')]
  assert.notEqual(a, b)
  assert.match(folderFor('/tmp/a $(rm) b', '/dev/Syn3h'), /^[\w.-]+$/)
})

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rescue-')))
after(() => rmSync(root, { recursive: true, force: true }))

/** A bare origin, a checkout of it and a stand-in for Nexus. */
function setUp(name) {
  const at = join(root, name), repo = join(at, 'repo'), nexus = join(at, 'nexus'), bin = join(at, 'bin')
  for (const d of [repo, nexus, bin]) mkdirSync(d, { recursive: true })
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', PATH: `${bin}${delimiter}${process.env.PATH}` }
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\ncd "${nexus}" && exec sh -c "$*"\n`)
  chmodSync(join(bin, 'ssh'), 0o755)
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (path, text, where = repo) => { mkdirSync(dirname(join(where, path)), { recursive: true }); writeFileSync(join(where, path), text) }
  const commit = (path, text) => { write(path, text); git('add', '-A'); git('commit', '-qm', path); return git('rev-parse', 'HEAD') }
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(at, 'origin.git')], { env })
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', join(at, 'origin.git'))
  commit('src/a.ts', 'one\n')
  git('push', '-q', 'origin', 'main')
  const record = join(at, 'record.json')
  const tool = (...args) => {
    const r = spawnSync(process.execPath, [TOOL, '--out', record, ...args], { cwd: repo, env, encoding: 'utf8' })
    assert.ok(existsSync(record), `the tool wrote no record: ${r.stderr}`)
    return { ...r, record: JSON.parse(readFileSync(record, 'utf8')) }
  }
  const remote = () => Object.fromEntries(git('ls-remote', 'origin', 'refs/heads/*').split('\n').map((l) => l.split('\t').reverse()).map(([ref, sha]) => [ref.replace('refs/heads/', ''), sha]))
  return { at, repo, nexus, bin, git, write, commit, tool, remote }
}

// Bug: a scheduled job that already runs at low priority stopped before it read anything (Nexus, 24 December 2026).
test('it runs when it is started at a lower priority than its own', () => {
  const { repo, at } = setUp('nice')
  const r = spawnSync('nice', ['-n', '15', process.execPath, TOOL, '--out', join(at, 'nice.json')], { cwd: repo, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(readFileSync(join(at, 'nice.json'), 'utf8')).ok, true)
})

test('push sends the ready branches and nothing else; a plain run sends nothing', () => {
  const { git, commit, tool, remote, write, repo } = setUp('push')
  const main = git('rev-parse', 'main')
  const branch = (name, path, text = 'x\n') => { git('checkout', '-q', '-b', name, main); return commit(path, text) }
  const good = branch('fix/12-good', 'src/b.ts')
  branch('fix/13-picture', 'docs/shot.png')
  commit('src/later.ts', 'the picture is in an older commit of the branch\n')
  branch('fix/14-token', 'src/c.ts', `const k = '${FAKE_TOKEN}'\n`)
  branch('ui/no-number', 'src/d.ts')
  const theirs = branch('fix/15-moved', 'src/e.ts')
  git('push', '-q', 'origin', 'fix/15-moved')
  git('reset', '-q', '--hard', main)
  commit('src/e.ts', 'another way\n')
  git('checkout', '-q', 'main')
  commit('src/only-here.ts', 'x\n') // a commit on main that nobody pushed
  git('worktree', 'add', '-q', '--detach', join(repo, '..', 'loose'), main)
  write('src/f.ts', 'x\n', join(repo, '..', 'loose'))
  execFileSync('git', ['-C', join(repo, '..', 'loose'), 'add', '-A'])
  execFileSync('git', ['-C', join(repo, '..', 'loose'), '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'loose'])

  const before = remote()
  const { record } = tool()
  assert.deepEqual(remote(), before)
  const row = (b) => record.rows.find((r) => r.branch === b)
  assert.equal(row('fix/12-good').push, 'ready')
  assert.match(row('fix/13-picture').heldBecause, /shot\.png/)
  assert.match(row('fix/14-token').heldBecause, /looks like a secret/)
  assert.match(row('fix/15-moved').heldBecause, /never forces/)
  assert.match(row('main').heldBecause, /never pushed/)
  assert.match(record.rows.find((r) => r.branch === null).pushCommand, /refs\/heads\/rescue\/loose-/)

  assert.equal(tool('--push', '--all').status, 0)
  assert.deepEqual(remote(), { main, 'fix/12-good': good, 'fix/15-moved': theirs })
})

test('backup copies uncommitted files, leaves secrets unread, and sends only what changed after that', () => {
  const { at, repo, nexus, write, tool, git } = setUp('backup')
  write('src/a.ts', 'edited\n'); write('src/new file.ts', 'new\n'); write('.env', 'K=1\n'); write('note.md', `see ${FAKE_TOKEN}\n`); write('node_modules/x.js', 'x\n')
  chmodSync(join(repo, '.env'), 0o000) // opening it would fail loudly
  assert.ok(!existsSync(join(nexus, 'mira-rescue')))
  assert.equal(tool().record.rows[0].copiedAt, null)
  assert.ok(!existsSync(join(nexus, 'mira-rescue')), 'a plain run copied something')

  const tars = () => (existsSync(join(nexus, 'mira-rescue')) ? readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).filter((f) => f.endsWith('.tgz')).sort() : [])
  const inside = (tar) => execFileSync('tar', ['-tzf', join(nexus, 'mira-rescue', tar)], { encoding: 'utf8' }).trim().split('\n').sort()
  const first = tool('--backup')
  assert.equal(first.status, 0, first.stderr)
  assert.equal(tars().length, 1)
  assert.deepEqual(inside(tars()[0]), ['src/a.ts', 'src/new file.ts'])
  const row = first.record.rows[0]
  assert.ok(row.copiedAt >= row.newestEdit)
  assert.deepEqual(row.skipped.secretLike.sort(), ['.env', 'note.md'])
  assert.ok(!(first.stdout + first.stderr + JSON.stringify(first.record)).includes(FAKE_TOKEN))
  const manifest = JSON.parse(readFileSync(join(nexus, 'mira-rescue', `${tars()[0]}.json`), 'utf8'))
  assert.equal(manifest.head, git('rev-parse', 'HEAD'))

  // Bug: every run copied everything again, until the disk on Nexus was full.
  tool('--backup')
  assert.equal(tars().length, 1)

  // Bug: a copy that arrived damaged counted as saved.
  spawnSync('sleep', ['1.1']) // tars are named by the second
  appendFileSync(join(repo, 'src/a.ts'), 'more\n')
  const ssh = readFileSync(join(at, 'bin', 'ssh'), 'utf8')
  writeFileSync(join(at, 'bin', 'ssh'), ssh.replace('exec sh -c "$*"', 'sh -c "$(printf %s "$*" | sed \'s/cat >/head -c 20 >/\')"'))
  const damaged = tool('--backup')
  assert.equal(damaged.status, 1)
  assert.match(damaged.stderr, /was not copied/)
  assert.equal(damaged.record.rows[0].copiedAt, null)
  assert.equal(damaged.record.ok, false)

  writeFileSync(join(at, 'bin', 'ssh'), ssh)
  assert.equal(tool('--backup').status, 0)
  assert.equal(tars().length, 2)
  assert.deepEqual(inside(tars()[1]), ['src/a.ts'])
})
