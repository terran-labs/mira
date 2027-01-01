// The local rescue tool (#1063). Each test names the fault it is for. The repositories, the remote
// and "Nexus" are throwaway folders: `ssh` on the PATH is a stand-in that runs the command there.
import { createHash } from 'node:crypto'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { placesToSkip } from './lib/lost-work.mjs'
import { dueFiles, folderFor, harmless, heldBecause, holdsSecret, looksSecret, parseStatus, quickList, searched, sortFile } from './local-rescue.mjs'

const TOOL = fileURLToPath(new URL('./local-rescue.mjs', import.meta.url))
const FAKE_TOKEN = 'ghp_' + 'a1'.repeat(18) // put together here, so no scanner takes this file for a leak

// Bug: a key was copied or published because its name was not on the list, or an edited test about
// "secrets" in a cave was left out of the backup and lost.
test('files named like secrets are caught, and known source files are not', () => {
  for (const p of ['.env', 'server/.env.local', '.dev.vars', 'creator-links.txt', 'a/AuthKey_9X.p8', 'cert.pem', 'id_ed25519', 'my-api-token.txt', 'cloudflareToken.json', '.ssh/config', 'notes/credentials.md', 'signing key.txt', '.envrc', 'prod.env', 'server/production.env.local', '.git-credentials', 'service-account-x.json']) assert.ok(looksSecret(p), p)
  for (const p of ['src/ui/keycap.ts', 'docs/keyframes.css', 'src/monkey.png', 'tests/ui/pause-keys.test.ts', 'src/tokenizer.ts', 'src/env.ts', 'src/environment.ts', 'src/vite-env.d.ts']) assert.ok(!looksSecret(p), p)
  assert.ok(!looksSecret('tests/world/spring-cave-secrets-519.test.ts', true))
  assert.ok(looksSecret('server/.env', true))
  assert.ok(holdsSecret(`x = "${FAKE_TOKEN}"`))
})

// Bug: a key went out because its text was written in another way than the few the list knew. Each is put together here.
test('a secret is known by its shape or by the name before it, and code that handles one is not', () => {
  const v = 'a1B2'.repeat(12)
  for (const text of [`token: ${v.slice(0, 12)}`, `apiKey = "${v.slice(0, 20)}"`, `"password": "correct-horse"`, `client_secret=${v}`, 'eyJ' + `${v}.${v}.${v}`, 'sk_' + `live_${v.slice(0, 24)}`, 'npm_' + v.slice(0, 36),
    `Authorization: Bearer ${v.slice(0, 40)}`, 'https://me:' + `${v.slice(0, 8)}@example.com/x`, `API_TOKEN=${v.slice(0, 16)}`, [...`token: ${v}`].join('\0')]) assert.ok(holdsSecret(text), text.slice(0, 12))
  for (const text of ['const token = readToken()', 'token: string', 'password: process.env.PASSWORD', 'if (token === null) return', 'headers.set("authorization", `Bearer ${token}`)', 'apiKey?: string', 'const secret = crypto.randomUUID()', 'http://localhost:5173/x@2']) assert.ok(!holdsSecret(text), text)
})

// Bug: two days of frames filled the disk on Nexus, or an edit to a tracked picture was left out.
test('build output is left out; tracked and ordinary files are kept', () => {
  const sort = (path, known = false, size = 10) => sortFile({ path, size, known })
  assert.equal(sort('node_modules/x/index.js'), 'buildOutput')
  assert.equal(sort('docs/plan.md'), 'keep')
  assert.equal(sort('public/about/one.webp', true), 'keep')
  assert.equal(sort('big.json', false, 51 * 1024 * 1024), 'tooLarge')
  assert.equal(sort('.env.local'), 'secretLike')
  // Bug: 500 MB of build output under other names went along.
  for (const path of ['dist-build1/assets/a.js', '.vite-glass-cache/deps/b.js', '.runtime/7/web/index.js.map']) assert.equal(sort(path), 'buildOutput', path)
  for (const path of ['tests/build/new.test.ts', 'src/cache/tiles.ts', 'src/distant-roof.ts', 'src/world/dist-fade.ts', 'tools/dist-size.mjs', 'src/dist.ts']) assert.equal(sort(path), 'keep', path)
  for (const path of ['output/playwright/run/film.webm', 'output/playwright/entry.html', 'tools/output/playwright/a.json']) assert.equal(sort(path), 'buildOutput', path)
  for (const path of ['output/playwright/run/record.mjs', 'output/playwright/look.py', 'output/playwright/run/findings.md', 'output/playwright/fix.patch', 'output/playwright/fix.diff', 'output/notes.md', 'src/output/playwright.png', 'myoutput/playwright/a.png']) assert.equal(sort(path), 'keep', path)
  assert.equal(sort('output/playwright/base.png', true), 'keep')
})

// Bug: a search passes over a binary, so a token in one was saved without a word (the reviewer, 24 December 2026).
test('a file goes to the private folder only when a search can see what is in it', () => {
  const utf16 = (text) => `\xff\xfe${[...text].join('\0')}\0`
  assert.equal(searched('a.txt', 'nothing here'), null)
  assert.equal(searched('a.txt', utf16('nothing here')), null)
  assert.equal(searched('a.txt', utf16(`see ${FAKE_TOKEN}`)), 'secret')
  assert.equal(searched('rock.glb', 'glTF\x02\0\0\0mesh'), null)
  assert.equal(searched('rock.glb', `glTF\x02\0\0\0${FAKE_TOKEN}`), 'secret')
  for (const path of ['a.zip', 'saves.sqlite', 'notes.pdf']) assert.equal(searched(path, 'x'), 'sealed', path)
  assert.equal(searched('shot.png', 'PK\x03\x04\0\0'), 'sealed') // an archive, whatever its name says
})

// Bug: made-up words from a public test kept four branches on one disk; or a real key passes, because its file is a familiar one.
test('what looks like a secret passes only when origin has that very value in that file, or by one name in one file', () => {
  const say = (name, value) => `const ${name} = "${value}"\n`, words = 'made-up-' + 'words-for-a-test', other = 'quite-' + 'another-value', long = 'aB3'.repeat(11)
  const block = `-----BEGIN ${'PRIVATE'} KEY-----\n`, single = (end) => `const TOKEN = '${words}"${end}'\n`, onMain = `${say('TOKEN', words)}API_TOKEN=${long}one\n${block}${say('TOKEN', `${words}'s one`)}${single('one')}`, path = 'tests/net/a.test.ts', no = (text, at = path) => harmless(at, text, onMain)
  assert.equal(no(`// edited\n${say('TOKEN', words)}`)?.length, 1)
  assert.equal(no(say('TOKEN', other)), null, 'a changed value')
  assert.equal(no(say('TOKEN', words) + say('TOKEN', other)), null, 'a new value beside a known one')
  assert.equal(no(say('TOKEN', other) + say('TOKEN', words)), null, 'a new value before a known one')
  assert.equal(no(`API_TOKEN=${long}two\n`), null, 'a value that only begins like a known one')
  assert.equal(no(say('TOKEN', `${words}'s one`))?.length, 1)
  assert.equal(no(say('TOKEN', `${words}'s two`)), null, 'a value that differs only after an apostrophe')
  assert.equal(no(single('one'))?.length, 1)
  assert.equal(no(single('two')), null, 'or only after a double quote')
  assert.equal(no(`${say('TOKEN', words)}${block}`), null, 'a key in a block, of which only the first line is known')
  assert.equal(harmless(path, say('TOKEN', words), ''), null, 'a file that origin does not have')
  const count = (name, value) => `{ "${name}": ${value}, "x": 1 }`, stats = 'dashboard/stats.json', presence = 'src/ui/galaxy/presence.ts', option = (name, value) => `fetch(url, { ${name}: '${value}' })`
  assert.equal(no(count('tokens', '123456789'), stats)?.length, 1)
  assert.equal(no(option('credentials', 'same-origin'), presence)?.length, 1)
  for (const [text, at, what] of [[count('tokens', '123456789'), path, 'the count in another file'], [count('tokens', `"${other}"`), stats, 'words in place of the count'], [count('old_tokens', '123456789'), stats, 'a count of another name'],
    [option('credentials', 'same-origin'), path, 'the option in another file'], [option('credentials', other), presence, 'another value in place of the option'], [count('tokens', '123456789') + say('TOKEN', other), stats, 'a value beside the count']]) assert.equal(no(text, at), null, what)
})

// Bug: work went to the public repository that should not have, or a branch was forced over another.
test('a branch is held for every reason the coordinator named', () => {
  const origin = (tips = {}, deleted = {}) => ({ tips: new Map(Object.entries(tips)), deleted: new Map(Object.entries(deleted)), takenDown: new Map([['c-old', 'fix/7-old']]) })
  const checked = (more) => ({ checked: { secret: new Set(), sealed: new Set(), text: new Set(['b']), message: false, ...more } })
  const base = { branch: 'fix/1008-new-world', lastCommit: 1000, adds: [{ blob: 'b', path: 'src/a.ts' }], sizes: new Map([['b', 10]]), published: new Set(['tests/cave-secrets.test.ts']), origin: origin({ main: 'm' }), follows: true, unpushed: new Set(['c1']), ...checked() }
  const why = (more, options = {}) => heldBecause({ ...base, ...more }, { now: 1000, all: false, ...options })
  const adds = (path) => ({ adds: [{ blob: 'b', path }] }), there = { origin: origin({ 'fix/1008-new-world': 'abc' }, { 'fix/1008-new-world': '2026-12-20T01:02:03Z' }) }
  assert.equal(why({}), null)
  assert.equal(why(there), null) // deleted once, and back since
  for (const branch of ['main', 'release/beta-3538']) assert.match(why({ branch }), /never pushed/)
  assert.match(why({ ...there, follows: false }), /never forces/)
  assert.match(why({ origin: origin({ main: 'm' }, { 'fix/1008-new-world': '2026-12-20T01:02:03Z' }) }), /was deleted on origin on 2026-12-20/)
  assert.match(why({ unpushed: new Set(['c1', 'c-old']), origin: origin({ main: 'm' }, { 'fix/7-old': '2026-12-24T01:02:03Z' }) }), /it holds fix\/7-old, which was deleted on origin on 2026-12-24/)
  assert.match(why({ branch: 'ui/player-panel' }), /git branch -m ui\/player-panel ui\/<issue>-player-panel/)
  for (const path of ['docs/shot.png', 'a/rock.PLY', 'a/rock.dae', 'a/rock.usda', 'a.ttf']) assert.match(why(adds(path)), /media, meshes, data or archives/, path)
  for (const path of ['notes.pdf', 'saves.sqlite', 'a.zip']) assert.match(why(adds(path)), /cannot be searched for secrets/, path)
  assert.match(why(adds('server/api-token.ts')), /looks like a secret/)
  assert.equal(why(adds('tests/cave-secrets.test.ts')), null)
  assert.match(why(checked({ secret: new Set(['b']) })), /add what looks like a secret/)
  assert.match(why(checked({ message: true })), /the message of an unpushed commit/)
  assert.match(why(checked({ text: new Set() })), /binary files: src\/a\.ts/) // whatever its name says
  for (const path of ['.runtime/look.mjs', '.runtime-1097/look.mjs', 'tools/.runtime-old/look.mjs']) assert.match(why(adds(path)), /private working files/, path)
  assert.match(why({ sizes: new Map([['b', 51 * 1024 * 1024]]) }), /over 50 MB/)
  assert.match(why({ sizes: new Map() }), /over 50 MB/) // a size nobody could read is no permission
  assert.match(why({ adds: ['b', 'c', 'd'].map((blob) => ({ blob, path: `src/${blob}.ts` })), sizes: new Map([['b', 8e6], ['c', 8e6], ['d', 8e6]]), ...checked({ text: new Set(['b', 'c', 'd']) }) }), /23 MB in all/)
  // Bug: a search for secrets that was stopped, or an origin that did not answer, read as permission.
  assert.match(why({ checked: null }), /could not be checked for secrets/)
  assert.match(why({ origin: null }), /origin could not be asked/)
  assert.match(why({}, { now: 1000 + 8 * 86400 }), /over 7 days old/)
  assert.equal(why({}, { now: 1000 + 8 * 86400, all: true }), null)
  for (const more of [adds('shot.png'), { checked: null }, { origin: null }]) assert.ok(why(more, { all: true })) // --all lifts the age, nothing else
})

test('git status is read whole, with odd names and deletions', () => {
  assert.deepEqual(parseStatus(' M a b.ts\0?? new "file".md\0 D gone.ts\0D  gone2.ts\0MM both.ts\0!! notes/\0'), { changed: ['a b.ts', 'both.ts'], deleted: ['gone.ts', 'gone2.ts'], untracked: ['new "file".md'], ignored: ['notes/'] })
})

// Bug: a tar was deleted on Nexus and its files still counted as saved; or a file edited after the copy did.
test('a file is copied again when it changed or when its tar is gone', () => {
  const files = [{ path: 'a', size: 1, mtime: 5 }, { path: 'b', size: 1, mtime: 9 }]
  const index = { a: { size: 1, mtime: 5, in: 'x.tgz' }, b: { size: 1, mtime: 8, in: 'x.tgz' } }
  assert.deepEqual(dueFiles(files, index, new Set(['x.tgz'])).map((f) => f.path), ['b'])
  assert.deepEqual(dueFiles(files, index, new Set()).map((f) => f.path), ['b', 'a']) // newest first
  assert.deepEqual(dueFiles(files, { a: { size: 1, mtime: 5, blob: 'gone' } }, new Set(['x.tgz'])).length, 2) // nor when origin lost it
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
  // Bug: every worktree that held anything was read every hour, 200 of them for nothing new.
  const hour = 3_600_000, now = 50 * hour, read = { '/w200': now - hour, '/w210': now - 6 * hour, '/w220': now - hour, '/w230': now - hour }
  const later = new Set(quickList(worktrees, { readAt: { ...readAt, ...read }, held: new Set(Object.keys(read)), touched: new Map([...touched, ['/w230', now]]), resting: new Set(['/w200', '/w210', '/w230']), now }).map((w) => w.path))
  assert.deepEqual(Object.keys(read).filter((p) => later.has(p)), ['/w210', '/w220', '/w230'], 'rested long enough, not saved, touched by git')
  // Bug: all that had been read in one run came due in one run again.
  const saved = worktrees.map((w) => w.path), dueAfter = (h) => quickList(worktrees, { readAt: Object.fromEntries(saved.map((p) => [p, now - h * hour])), held: new Set(saved), touched: new Map(saved.map((p) => [p, 1])), resting: new Set(saved), now }).length
  assert.deepEqual([dueAfter(2.9), dueAfter(5.6)], [0, 300])
  const [some, more] = [3.5, 4.5].map(dueAfter)
  assert.ok(some > 0 && some < 150 && more > some && more < 300, `${some}, then ${more}, of 300`)
})

test('two worktrees of the same name get different folders that are safe in a shell', () => {
  const [a, b] = [folderFor('/tmp/x/before', '/dev/Syn3h'), folderFor('/tmp/y/before', '/dev/Syn3h')]
  assert.notEqual(a, b)
  assert.match(folderFor('/tmp/a $(rm) b', '/dev/Syn3h'), /^[\w.-]+$/)
})

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rescue-')))
after(() => rmSync(root, { recursive: true, force: true }))

/** A bare origin, a checkout of it and a stand-in for Nexus. */
function setUp(name, nodeArgs = []) {
  const at = join(root, name), repo = join(at, 'repo'), nexus = join(at, 'nexus'), bin = join(at, 'bin')
  for (const d of [repo, nexus, bin]) mkdirSync(d, { recursive: true })
  const env = { ...process.env, HOME: at, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', PATH: `${bin}${delimiter}${process.env.PATH}`, MIRA_HEAVY_ROOT: join(at, 'heavy') }
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\ncd "${nexus}" && exec sh -c "$*"\n`)
  chmodSync(join(bin, 'ssh'), 0o755)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat "${join(at, 'deleted')}" 2>/dev/null || true\n`) // what GitHub says was deleted
  chmodSync(join(bin, 'gh'), 0o755)
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (path, text, where = repo) => { mkdirSync(dirname(join(where, path)), { recursive: true }); writeFileSync(join(where, path), text) }
  const commit = (path, text) => { write(path, text); git('add', '-A'); git('commit', '-qm', path); return git('rev-parse', 'HEAD') }
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(at, 'origin.git')], { env })
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', join(at, 'origin.git'))
  commit('src/a.ts', 'one\n')
  git('push', '-q', 'origin', 'main')
  const record = join(at, 'record.json')
  writeFileSync(join(at, 'local-rescue-skip.txt'), '# places that are never opened\n')
  const tool = (...args) => {
    const r = spawnSync(process.execPath, [...nodeArgs, TOOL, '--out', record, ...args, ...(args.includes('--load') ? [] : ['--load', '1000'])], { // however busy the machine is that tests it
      cwd: repo, env, encoding: 'utf8' })
    assert.ok(existsSync(record), `the tool wrote no record: ${r.stderr}`)
    return { ...r, record: JSON.parse(readFileSync(record, 'utf8')) }
  }
  const remote = () => Object.fromEntries(git('ls-remote', 'origin', 'refs/heads/*').split('\n').map((l) => l.split('\t').reverse()).map(([ref, sha]) => [ref.replace('refs/heads/', ''), sha]))
  return { at, repo, nexus, bin, env, git, write, commit, tool, remote }
}

/**
 * Takes one file out of git. Only the two commands that make ids can read it from now on, so whatever else
 * looks inside a closed commit fails. While `broken` is there, git patch-id does what that file says.
 */
function hide({ at, repo, bin }, blob) {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), dir = blob.slice(0, 2), vault = join(at, 'vault')
  mkdirSync(join(vault, dir), { recursive: true })
  renameSync(join(repo, '.git/objects', dir, blob.slice(2)), join(vault, dir, blob.slice(2)))
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in\n*" patch-id "*) [ -e "${at}/broken" ] && . "${at}/broken" ;;\n*" diff-tree "*|*" --objects "*) export GIT_ALTERNATE_OBJECT_DIRECTORIES="${vault}" ;;\nesac\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
}

// Bug: a scheduled job that already runs at low priority stopped before it read anything (Nexus, 24 December 2026).
test('it runs when it is started at a lower priority than its own', () => {
  const { repo, at, env } = setUp('nice')
  const r = spawnSync('nice', ['-n', '15', process.execPath, TOOL, '--out', join(at, 'nice.json')], { cwd: repo, env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(readFileSync(join(at, 'nice.json'), 'utf8')).ok, true)
})

test('push sends the ready branches and nothing else; a plain run sends nothing', () => {
  const { at, bin, env, git, commit, tool, remote, write, repo } = setUp('push')
  const main = git('rev-parse', 'main')
  const branch = (name, path, text = 'x\n') => { git('checkout', '-q', '-b', name, main); return commit(path, text) }
  const good = branch('fix/12-good', 'src/b.ts')
  branch('fix/13-picture', 'docs/shot.png')
  commit('src/later.ts', 'the picture is in an older commit of the branch\n')
  branch('fix/14-token', 'src/c.ts', `const k = '${FAKE_TOKEN}'\n`)
  branch('ui/no-number', 'src/d.ts')
  const deleted = branch('fix/16-deleted', 'src/g.ts')
  // Bug: a branch that had just been deleted on origin came back, because a local one kept its commit under another name.
  const old = branch('fix/32-kept', 'src/j.ts')
  commit('src/more.ts', 'x\n')
  // The same with a part of it: the deleted branch went on after the commit that a local one kept.
  branch('fix/34-part', 'src/k.ts')
  git('checkout', '-q', '--detach')
  const whole = commit('src/even-more.ts', 'x\n')
  writeFileSync(join(at, 'deleted'), `refs/heads/feat/34-whole\t2026-12-24T02:02:03Z\t${whole}\nrefs/heads/fix/16-deleted\t2026-12-20T01:02:03Z\t${deleted}\nrefs/heads/rescue/32-old\t2026-12-24T01:02:03Z\t${old}\n`)
  branch('fix/17-disguised', 'src/h.ts', 'a\0b\n')
  branch('fix/18-told', 'src/i.ts')
  git('commit', '-q', '--amend', '-m', `use ${FAKE_TOKEN}`)
  // A repository inside this one, committed by accident. Bug: git grep stops at it, and it held every branch.
  git('checkout', '-q', '-b', 'fix/19-nested', main)
  git('update-index', '--add', '--cacheinfo', `160000,${main},nested`)
  git('commit', '-qm', 'nested')
  // Deleted on origin because of what it held. This Mac still remembers it, and another branch stands on it.
  const bare = join(at, 'origin.git'), onOrigin = (...a) => execFileSync('git', ['-C', bare, ...a], { env, encoding: 'utf8' }).trim()
  const gone = branch('feat/30-private', 'src/key.ts', `const k = '${FAKE_TOKEN}'\n`)
  git('push', '-q', 'origin', 'feat/30-private')
  onOrigin('update-ref', '-d', 'refs/heads/feat/30-private')
  git('checkout', '-q', '-b', 'fix/31-on-top')
  git('branch', '-qD', 'feat/30-private')
  commit('src/clean.ts', 'x\n')
  // The same with a ref that is no branch of origin's at all.
  branch('fix/33-parked', 'src/key2.ts', `const k = '${FAKE_TOKEN}'\n`)
  git('update-ref', 'refs/remotes/npc/parked', 'HEAD')
  commit('src/clean2.ts', 'x\n')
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
  assert.match(row('fix/16-deleted').heldBecause, /deleted on origin/)
  assert.match(row('fix/32-kept').heldBecause, /it holds rescue\/32-old, which was deleted on origin/)
  assert.match(row('fix/34-part').heldBecause, /it holds feat\/34-whole, which was deleted on origin/)
  assert.match(row('fix/17-disguised').heldBecause, /binary files/)
  assert.match(row('fix/18-told').heldBecause, /message of an unpushed commit/)
  // Bug: a held branch came with a command to push it, ready to be pasted.
  for (const r of record.rows) assert.equal(Boolean(r.pushCommand), r.push === 'ready', r.branch)
  // Bug: it was a plain git push, which checks nothing at the time it is pasted.
  assert.match(row('fix/12-good').pushCommand, /local-rescue\.mjs --push --only fix\/12-good$/)
  assert.match(record.rows.find((r) => r.branch === null).heldBecause, /git branch fix\/<issue>-<name>/)
  assert.match(row('fix/19-nested').heldBecause, /another repository/)
  // Bug: commits that origin had deleted counted as public, so they were neither listed nor searched, and went out below a clean one.
  assert.equal(git('rev-parse', 'refs/remotes/origin/feat/30-private'), gone)
  for (const b of ['fix/31-on-top', 'fix/33-parked']) { assert.equal(row(b).unpushed, 2, b); assert.match(row(b).heldBecause, /looks like a secret/, b) }

  // Bug: the search for secrets was stopped by its time limit, which read as "none found", and everything was pushed.
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" grep "*) kill -TERM $$ ;; esac\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  const stopped = tool('--push', '--all')
  assert.equal(stopped.status, 1)
  assert.match(stopped.stderr, /could not be checked for secrets/)
  assert.ok(stopped.record.rows.every((r) => r.push !== 'ready' && !r.pushCommand))
  assert.deepEqual(remote(), before)
  rmSync(join(bin, 'git'))
  // Bug: nobody asked origin, so a branch deleted there came back.
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n')
  const unasked = tool('--push', '--all')
  assert.equal(unasked.status, 1)
  // Bug: a scheduled run that could not reach GitHub wrote a record marked good every hour.
  const plain = tool()
  assert.deepEqual([plain.status, plain.record.ok, plain.record.goodAt], [1, false, record.at])
  assert.deepEqual(remote(), before)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat "${join(at, 'deleted')}"\n`)

  // Bug: a branch went from origin after the commits had been looked at, and what stood on it went out unseen.
  branch('feat/40-base', 'src/key3.ts', `const k = '${FAKE_TOKEN}'\n`)
  git('push', '-q', 'origin', 'feat/40-base')
  git('checkout', '-q', '-b', 'fix/41-on-base')
  git('branch', '-qD', 'feat/40-base')
  commit('src/clean3.ts', 'x\n')
  git('checkout', '-q', 'main')
  assert.equal(tool('--only', 'fix/41-on-base').record.rows[0].push, 'ready')
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" grep "*) "${real}" -C "${bare}" update-ref -d refs/heads/feat/40-base ;; esac\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  const raced = tool('--push', '--only', 'fix/41-on-base')
  rmSync(join(bin, 'git'))
  assert.equal(raced.status, 1)
  assert.match(raced.stderr, /origin has changed since/)
  assert.deepEqual(remote(), before)
  git('update-ref', '-d', 'refs/remotes/origin/feat/40-base')
  git('branch', '-qD', 'fix/41-on-base')

  assert.equal(tool('--push', '--all').status, 0)
  assert.deepEqual(remote(), { main, 'fix/12-good': good, 'fix/15-moved': theirs })
})

// Bug: the hourly run and one started by hand wrote over each other's index, and files copied by one counted as lost.
test('a second run on the same record does nothing, and a lock left by a dead one is taken over', () => {
  const { at, tool } = setUp('lock')
  const lock = join(at, 'record-index.json.lock')
  const first = tool().record
  assert.ok(!existsSync(lock))
  writeFileSync(lock, String(process.pid))
  const second = tool()
  assert.equal(second.status, 75)
  assert.equal(second.record.at, first.at)
  writeFileSync(lock, String(spawnSync('true').pid)) // ended
  assert.notEqual(tool().record.at, first.at)
  assert.ok(!existsSync(lock))
  writeFileSync(lock, '') // Bug: an empty lock named process 0, which always answers, and the run went on without a lock of its own.
  assert.equal(tool().status, 0)
  assert.ok(!existsSync(lock))
})

// Bug: one git command that failed ended the run without a word, and the page went on showing the old list as if it were new.
test('when the repository cannot be read the old rows stay, and the record says so', () => {
  const { bin, write, tool } = setUp('unread')
  write('src/a.ts', 'edited\n')
  const good = tool().record
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" log "*) exit 128 ;; esac\nexec "${execFileSync('which', ['git'], { encoding: 'utf8' }).trim()}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  const bad = tool()
  assert.equal(bad.status, 1)
  assert.deepEqual([bad.record.ok, bad.record.goodAt, bad.record.rows.length], [false, good.at, 1])
})

// Bug: one broken worktree kept the whole record from ever being good again.
test('a worktree that cannot be read is named, and the rest of the record is good', () => {
  const { at, repo, git, write, tool } = setUp('broken')
  write('src/a.ts', 'edited\n')
  git('worktree', 'add', '-q', '-b', 'fix/2-broken', join(at, 'broken'))
  writeFileSync(join(repo, '.git/worktrees/broken/index'), 'not an index')
  const r = tool()
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual([r.record.ok, r.record.goodAt], [true, r.record.at])
  assert.deepEqual(r.record.unreadable.map((u) => u.path), [join(at, 'broken')])
  assert.deepEqual(r.record.rows.map((row) => row.path), [repo])
  // Bug: a backup that had to leave a worktree out ended well.
  const copied = tool('--backup')
  assert.deepEqual([copied.status, copied.record.ok], [1, false])
  assert.match(copied.stderr, /broken was not copied/)
  assert.equal(tool('--only', join(at, 'broken')).record.ok, false) // nothing at all was read
})

test('backup copies uncommitted files, leaves secrets unread, and sends only what changed after that', () => {
  const { at, repo, nexus, write, tool, git } = setUp('backup')
  write('src/a.ts', 'edited\n'); write('src/new file.ts', 'new\n'); write('.env', 'K=1\n'); write('note.md', `see ${FAKE_TOKEN}\n`); write('node_modules/x.js', 'x\n')
  write('copy/a.ts', 'one\n'); write('data.zip', 'PK\n'); write('wide.txt', Buffer.from(`\ufeffsee ${FAKE_TOKEN}`, 'utf16le'))
  appendFileSync(join(repo, '.git/info/exclude'), 'private.txt\n'); write('private.txt', 'x\n')
  chmodSync(join(repo, '.env'), 0o000) // opening it would fail loudly
  assert.ok(!existsSync(join(nexus, 'mira-rescue')))
  assert.equal(tool().record.rows[0].copiedAt, null)
  assert.ok(!existsSync(join(nexus, 'mira-rescue')), 'a plain run copied something')

  const tars = () => (existsSync(join(nexus, 'mira-rescue')) ? readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).filter((f) => f.endsWith('.tgz')).sort() : [])
  const inside = (tar) => execFileSync('tar', ['-tzf', join(nexus, 'mira-rescue', tar)], { encoding: 'utf8' }).trim().split('\n').sort()
  const first = tool('--backup')
  // Bug: a file was left out, and the run ended as if everything had been saved.
  assert.deepEqual([first.status, first.record.ok], [1, true], first.stderr)
  assert.match(first.stderr, /NOT SAVED {2}3 files in .* that look like secrets: .*\n/)
  assert.match(first.stderr, /NOT SAVED {2}1 files in .* cannot be searched for secrets: data\.zip/)
  assert.equal(tars().length, 1)
  assert.deepEqual(inside(tars()[0]), ['src/a.ts', 'src/new file.ts'])
  const row = first.record.rows[0]
  assert.ok(row.copiedAt >= row.newestEdit)
  assert.deepEqual(row.skipped.secretLike.sort(), ['.env', 'note.md', 'wide.txt'])
  assert.deepEqual(row.skipped.ignored, ['private.txt']) // Bug: a file git ignores was neither copied nor named, so nobody knew it had no copy.
  assert.ok(!(first.stdout + first.stderr + JSON.stringify(first.record)).includes(FAKE_TOKEN))
  const manifest = JSON.parse(readFileSync(join(nexus, 'mira-rescue', `${tars()[0]}.json`), 'utf8'))
  assert.equal(manifest.head, git('rev-parse', 'HEAD'))
  // Bug: 50,000 unchanged copies of the repository's own files were on their way to Nexus.
  assert.equal(manifest.files['copy/a.ts'].blob, git('rev-parse', 'HEAD:src/a.ts'))
  // Bug: another user of Nexus could read it.
  assert.equal(execFileSync('find', [join(nexus, 'mira-rescue'), '(', '-perm', '-040', '-o', '-perm', '-004', '-o', '-perm', '-010', '-o', '-perm', '-001', ')'], { encoding: 'utf8' }), '')

  // Bug: the next list opens no file, so it called the ones held back "not copied yet" and forgot why.
  const listed = tool().record.rows[0]
  assert.deepEqual([listed.skipped.secretLike.sort(), listed.skipped.sealed, listed.stillToCopy], [['.env', 'note.md', 'wide.txt'], ['data.zip'], 0])
  assert.ok(listed.copiedAt)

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
  // Bug: the newest manifest no longer named the tar with a file's last good copy.
  write('src/new file.ts', `now ${FAKE_TOKEN}\n`)
  assert.equal(tool('--backup').record.ok, true)
  assert.equal(tars().length, 2)
  assert.equal(JSON.parse(readFileSync(join(nexus, 'mira-rescue', `${tars()[1]}.json`), 'utf8')).files['src/new file.ts'].in, tars()[0])
  assert.deepEqual(inside(tars()[1]), ['src/a.ts'])
})

// Bug: two recordings of a browser test were 86 of the 116 MB on their way to Nexus. And left out without a word, they would look saved.
test('what a browser test left stays out, its folder is named with count and size, and a script in it is saved', () => {
  const { repo, nexus, write, tool } = setUp('playwright')
  write('output/playwright/run/film.webm', Buffer.alloc(3 * 1024 * 1024)); write('output/playwright/entry.html', 'x\n'); write('output/playwright/run/record.mjs', 'hand written\n')
  const named = `browser test output, not copied: 2 files, 3.0 MB, in ${join(repo, 'output/playwright')}\n`
  for (const args of [[], ['--counts'], ['--backup']]) {
    const r = tool(...args)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stdout.includes(named), r.stdout)
    assert.deepEqual(r.record.rows[0].skipped.testOutput, { [join(repo, 'output/playwright')]: { files: 2, bytes: 3 * 1024 * 1024 + 2 } })
  }
  const tar = readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).find((f) => f.endsWith('.tgz'))
  assert.equal(execFileSync('tar', ['-tzf', join(nexus, 'mira-rescue', tar)], { encoding: 'utf8' }), 'output/playwright/run/record.mjs\n')
})

// Bug: the same, in a real run. And an excuse that nobody sees is a hole: every one is counted, and no value is ever shown.
test('a branch with a known value is saved and the excuse is named; with a new value beside it, it stays here', () => {
  const { git, commit, tool, nexus } = setUp('known'), path = 'tests/net/a.test.ts', words = 'made-up-' + 'words-for-a-test', other = 'quite-' + 'another-value', say = (value) => `const TOKEN = "${value}"\n`
  commit(path, say(words)); git('push', '-q', 'origin', 'main')
  git('checkout', '-q', '-b', 'fix/1-known'); commit(path, `// edited\n${say(words)}`)
  git('checkout', '-q', '-b', 'fix/2-new', 'main'); commit(path, say(words) + say(other))
  git('checkout', '-q', '-b', 'fix/3-elsewhere', 'main'); commit('src/b.ts', `// edited\n${say(words)}`) // the very blob of the first branch
  const r = tool('--backup'), row = (branch) => r.record.rows.find((x) => x.branch === branch), all = r.stdout + r.stderr + JSON.stringify(r.record)
  assert.equal(r.status, 1)
  assert.ok(row('fix/1-known').bundledAt && !row('fix/1-known').bundleHeld, 'the known value held its branch')
  assert.equal(row('fix/2-new').bundledAt, null)
  assert.match(row('fix/2-new').bundleHeld, /looks like a secret: tests\/net\/a\.test\.ts/)
  assert.equal(row('fix/2-new').push, 'held')
  assert.match(row('fix/3-elsewhere').bundleHeld, /looks like a secret: src\/b\.ts/)
  assert.ok(all.includes(`allowed: 1 in 1 versions of ${path} that look like a secret and are none: the same file on origin's main has it too`), 'the excuse was not named')
  assert.deepEqual(r.record.allowed.map((a) => [a.path, a.times, a.versions]), [[path, 1, 1]])
  assert.ok(![words, other].some((v) => all.includes(v)), 'a value was shown')
  assert.equal(readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).filter((f) => f.endsWith('.bundle')).length, 1)
})

// Bug: --backup copied files only, so a commit that no remote has would have ended with this Mac's disk.
test('backup saves the commits origin lacks, and a clone of origin gets them back from the bundle alone', () => {
  const { at, repo, nexus, bin, env, git, write, commit, tool, remote } = setUp('bundle')
  const main = git('rev-parse', 'main'), branch = (name, path, text = 'x\n', from = main) => { git('checkout', '-q', '-b', name, from); return commit(path, text) }
  branch('fix/50-two', 'src/b.ts')
  const two = commit('docs/shot.png', 'a picture may go to the private folder, though never to GitHub\n')
  const base = branch('feat/51-base', 'src/c.ts')
  git('push', '-q', 'origin', 'feat/51-base')
  const onBase = branch('fix/52-on-base', 'src/d.ts', 'x\n', base)
  git('branch', '-qD', 'feat/51-base')
  // A bundle carries every file of its commits, so one that was deleted again is still in it, and in what stands on top.
  const token = branch('fix/53-token', 'src/key.ts', `const k = '${FAKE_TOKEN}'\n`)
  git('checkout', '-q', '-b', 'fix/54-on-token')
  git('rm', '-q', 'src/key.ts')
  const onToken = commit('src/clean.ts', 'x\n')
  const told = branch('fix/55-told', 'src/e.ts')
  git('commit', '-q', '--amend', '-m', `use ${FAKE_TOKEN}`)
  branch('fix/56-wide', 'src/wide.txt', Buffer.from(`\ufeffsee ${FAKE_TOKEN}`, 'utf16le'))
  branch('fix/57-packed', 'src/data.ts', 'PK\x03\x04\0\0')
  // Held by a tag, a stash entry and another ref only.
  branch('gone', 'src/tagged.ts')
  git('tag', '-a', 'approved', '-m', 'x')
  git('tag', 'on-origin', branch('gone-too', 'src/tagged2.ts'))
  git('push', '-q', 'origin', 'on-origin')
  git('update-ref', 'refs/trial/one', branch('gone-three', 'src/tried.ts'))
  git('checkout', '-q', 'main')
  git('branch', '-qD', 'gone', 'gone-too', 'gone-three')
  for (const text of ['older\n', 'newer\n']) { write('src/a.ts', text); write('src/untracked.ts', text); git('stash', 'push', '-qu') } // this throwaway repository's own stash
  git('worktree', 'add', '-q', '--detach', join(at, 'loose'), main)
  const inLoose = (...a) => execFileSync('git', ['-C', join(at, 'loose'), ...a], { env, encoding: 'utf8' }).trim()
  inLoose('commit', '-q', '--allow-empty', '-m', 'on no branch')
  const loose = inLoose('rev-parse', 'HEAD')
  git('checkout', '-q', 'main')

  const refs = git('for-each-ref'), before = remote(), folder = join(nexus, 'mira-rescue')
  const bundles = () => (existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((f) => f.endsWith('.bundle')).sort() : [])
  const row = (r, name) => r.record.rows.find((x) => x.branch === name || x.path?.endsWith(`/${name}`) || x.ref === name)
  const restore = (r, name) => {
    const clone = join(at, `clone-${name.replace(/\W/g, '-')}-${bundles().length}`), g = (...a) => execFileSync('git', ['-C', clone, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    execFileSync('git', ['clone', '-q', '--no-local', join(at, 'origin.git'), clone], { env, stdio: 'ignore' })
    g('fetch', '-q', join(nexus, row(r, name).bundledTo), 'rescued:refs/heads/back')
    g('fsck', '--connectivity-only')
    return g('rev-parse', 'back')
  }
  const plain = tool()
  assert.deepEqual([bundles(), row(plain, 'fix/50-two').bundledAt, row(plain, 'fix/50-two').bundledTo], [[], null, null], 'a plain run saved something')

  const first = tool('--backup')
  const older = git('rev-parse', 'stash@{1}')
  for (const [name, head] of [['fix/50-two', two], ['fix/52-on-base', onBase], ['loose', loose], ['refs/tags/approved', git('rev-parse', 'approved^{}')], ['refs/trial/one', git('rev-parse', 'refs/trial/one')], ['stash@{0}', git('rev-parse', 'stash@{0}')], ['stash@{1}', older]]) {
    assert.ok(row(first, name)?.bundledAt, name)
    assert.equal(restore(first, name), head, name)
    const beside = JSON.parse(readFileSync(join(nexus, `${row(first, name).bundledTo}.json`), 'utf8'))
    assert.deepEqual([beside.head, beside.base], [head, [name === 'fix/52-on-base' ? base : main]], name)
  }
  // Bug: a commit with a token in it went to Nexus inside a bundle, or was left out and nobody was told.
  const count = bundles().length
  assert.equal(count, 7)
  assert.equal(row(first, 'refs/tags/on-origin'), undefined)
  assert.match(row(first, 'stash@{1}').heldBecause, /pushes branches only/)
  assert.deepEqual([first.status, first.record.ok], [1, true])
  for (const name of ['fix/53-token', 'fix/54-on-token', 'fix/55-told', 'fix/56-wide', 'fix/57-packed']) {
    assert.match(row(first, name).bundleHeld, name === 'fix/57-packed' ? /cannot be searched for secrets/ : /looks like a secret/, name)
    assert.equal(row(first, name).bundledAt, null, name)
    assert.match(first.stderr, new RegExp(`NOT SAVED  the \\d+ commits of ${name}: `), name)
  }
  for (const h of [token, onToken, told]) assert.ok(!bundles().some((f) => f.includes(h.slice(0, 9))))
  assert.ok(!(first.stdout + first.stderr + JSON.stringify(first.record)).includes(FAKE_TOKEN))
  // It publishes nothing, leaves no ref behind and does not send the same commits twice.
  assert.deepEqual([remote(), git('for-each-ref')], [before, refs])
  tool('--backup')
  assert.equal(bundles().length, count)

  // Bug: a branch counted as saved after a new commit, or after origin had lost what its bundle stands on.
  git('checkout', '-q', 'fix/50-two')
  const three = commit('src/g.ts', 'x\n')
  execFileSync('git', ['-C', join(at, 'origin.git'), 'update-ref', '-d', 'refs/heads/feat/51-base'], { env })
  const later = tool()
  assert.deepEqual([row(later, 'fix/50-two').bundledAt, row(later, 'fix/52-on-base').bundledAt], [null, null])

  // Bug: a backup went on while the owner needed the machine, or stopped and said nothing.
  const busy = tool('--backup', '--load', '-1')
  assert.equal(busy.status, 1)
  assert.match(busy.stderr, /did not start, because the load of this Mac is/)
  assert.equal(tool('--backup', '--load', 'abc').status, 2) // Bug: no load is above that, so it never stopped
  assert.equal(bundles().length, count)

  // Bug: a bundle that git could not write was passed over.
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" bundle create "*) echo "no room" >&2; exit 1 ;; esac\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  const failed = tool('--backup')
  assert.deepEqual([failed.status, failed.record.ok, bundles().length], [1, false, count])
  assert.match(failed.stderr, /PROBLEM {2}the commits of fix\/52-on-base could not be saved: .*no room/)
  assert.equal(row(failed, 'fix/50-two').bundledAt, null)
  // Bug: the search for secrets was stopped, and everything was saved unseen.
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" grep "*) kill -TERM $$ ;; esac\nexec "${real}" "$@"\n`)
  assert.match(tool('--backup').stderr, /no commits were saved, because they could not be checked/)
  // Bug: it bundled against what this Mac remembers of origin.
  const gh = readFileSync(join(bin, 'gh'), 'utf8')
  rmSync(join(bin, 'git'))
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n')
  assert.match(tool('--backup').stderr, /no commits were saved, because origin could not be asked/)
  writeFileSync(join(bin, 'gh'), gh)
  assert.equal(bundles().length, count)
  // Bug: it ran on beside a release. This one begins while the first bundle is made.
  mkdirSync(join(at, 'heavy'), { recursive: true })
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" bundle create "*) printf '%s\\ngate\\n' ${process.pid} > "${join(at, 'heavy', 'hold')}" ;; esac\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  spawnSync('sleep', ['1.1']) // bundles are named by the second
  const beside = tool('--backup', '--commits')
  assert.equal(beside.status, 1)
  assert.match(beside.stderr, /NOT SAVED {2}1 of 2 bundles left to do\. The backup stopped, because a release holds this Mac \(gate/)
  assert.equal(bundles().length, count + 1)
  assert.match(tool('--backup').stderr, /did not start, because a release holds this Mac/)
  rmSync(join(at, 'heavy', 'hold'))
  rmSync(join(bin, 'git'))
  assert.ok(!readdirSync(folder, { recursive: true }).some((f) => f.endsWith('.part')))
  // Bug: a bundle that was damaged on the way, or on the disk there, counted as saved.
  const ssh = readFileSync(join(bin, 'ssh'), 'utf8')
  const list = tool(), stopped = ['fix/50-two', 'fix/52-on-base'].find((name) => !row(list, name).bundledAt) // the one the stop left out, and only that one
  assert.ok(stopped && ['fix/50-two', 'fix/52-on-base'].some((name) => row(list, name).bundledAt))
  for (const [what, how] of [['on the way', 's/cat >/head -c 20 >/'], ['on the disk', 's/&& (cd/\\&\\& for f in $(find mira-rescue -name "*.bundle" -newer mira-rescue\\/then); do echo x >> $f; done \\&\\& (cd/']]) {
    writeFileSync(join(folder, 'then'), '')
    spawnSync('sleep', ['1.1']) // bundles are named by the second
    writeFileSync(join(bin, 'ssh'), ssh.replace('exec sh -c "$*"', `sh -c "$(printf %s "$*" | sed '${how}')"`))
    const damaged = tool('--backup')
    assert.equal(damaged.status, 1, what)
    assert.match(damaged.stderr, /1 bundles were not saved/, what)
    assert.equal(row(damaged, stopped).bundledAt, null, what)
  }
  writeFileSync(join(bin, 'ssh'), ssh)
  const damaged = bundles().length

  spawnSync('sleep', ['1.1']) // bundles are named by the second
  const second = tool('--backup')
  assert.equal(restore(second, 'fix/50-two'), three)
  assert.equal(restore(second, 'fix/52-on-base'), onBase) // now with the commit that origin lost
  assert.equal(bundles().length, damaged + 1)
})

// Bug: nobody could save the commits first, and look at the result before any file was sent.
test('a backup of the commits alone sends no file, and leaves the record as it was', () => {
  const { at, bin, nexus, git, commit, write, tool } = setUp('commits', ['--require', '../watch-git.cjs'])
  git('checkout', '-q', '-b', 'fix/60-only')
  commit('src/b.ts', 'x\n')
  write('src/c.ts', 'nobody committed this\n')
  // Bug: a backup ran several git processes at once while the owner was at work on this Mac.
  // Count calls until the close event that releases the tool's slot. Two concurrent
  // searches can finish in separate time slices before a shell wrapper sees its peer.
  writeFileSync(join(at, 'watch-git.cjs'), `
    let running = 0, peak = 0
    require('node:diagnostics_channel').subscribe('child_process', ({ process: child }) => {
      child.once('spawn', () => {
        if (child.spawnfile !== 'git') return
        peak = Math.max(peak, ++running)
        child.once('close', () => running--)
      })
    })
    process.on('exit', () => require('node:fs').writeFileSync(__dirname + '/peak', String(peak)))
  `)
  const peak = () => Number(readFileSync(join(at, 'peak'), 'utf8'))
  const before = tool().record, sent = () => readdirSync(join(nexus, 'mira-rescue'), { recursive: true })
  const commits = tool('--backup', '--commits')
  assert.deepEqual([commits.status, commits.record], [0, before], commits.stderr)
  assert.equal(peak(), 1, 'commit backup runs one git at a time')
  assert.deepEqual([sent().filter((f) => f.endsWith('.bundle')).length, sent().filter((f) => f.endsWith('.tgz')).length], [1, 0])
  git('worktree', 'add', '-q', '--detach', join(at, 'second'), 'main')
  const list = tool()
  assert.equal(list.status, 0, list.stderr)
  const after = list.record.rows[0]
  assert.ok(after.bundledAt && !after.copiedAt)
  assert.ok(peak() > 1, 'a plain list runs concurrent git calls')
  assert.equal(tool('--backup', '--files').status, 0)
  assert.equal(peak(), 1, 'file backup runs one git at a time')
  assert.deepEqual([sent().filter((f) => f.endsWith('.bundle')).length, sent().filter((f) => f.endsWith('.tgz')).length], [1, 1])
  assert.equal(tool('--backup', '--commits', '--files').status, 2) // each leaves the other out, so nothing was saved
  // Bug: a release began while a backup was still reading 1,700 worktrees, and it read on.
  const last = tool().record
  mkdirSync(join(at, 'heavy'), { recursive: true })
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" status "*) printf '%s\\ngate\\n' ${process.pid} > "${join(at, 'heavy', 'hold')}" ;; esac\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  const stopped = tool('--backup')
  assert.deepEqual([stopped.status, stopped.record], [1, last])
  assert.match(stopped.stderr, /everything is left to do\. The backup stopped while it was still looking, because a release holds this Mac/)
})

// Bug: a worktree that is left alone for some hours vanished from the record, or work in it was never copied.
test('a saved and quiet worktree rests between readings, and one that needs a look does not', () => {
  const { at, nexus, env, git, write, tool } = setUp('resting'), quiet = join(at, 'quiet'), shut = join(at, 'shut'), list = join(at, 'local-rescue-skip.txt'), indexFile = join(at, 'record-index.json')
  for (const w of [quiet, shut]) git('worktree', 'add', '-q', '--detach', w)
  const on = (where, ...a) => execFileSync('git', ['-C', where, ...a], { env, encoding: 'utf8' }).trim()
  write('own.ts', 'x\n', quiet); on(quiet, 'add', '-A'); on(quiet, 'commit', '-qm', 'own')
  const put = (name, days = 10) => { const when = new Date(Date.now() - days * 86_400_000); write(name, 'x\n', quiet); utimesSync(join(quiet, name), when, when) }
  const look = (...args) => { const r = tool('--quick', ...args), row = r.record.rows.find((x) => x.path === quiet); return { row, files: row.untracked, saved: !!row.copiedAt, oldest: r.record.oldestReadAt, said: r.stdout } }
  const shows = (r, files, saved, why) => assert.deepEqual([r.files, r.saved], [files, saved], why)
  put('a.ts')
  shows(look('--backup', '--files'), 1, true)
  const first = look()
  put('b.ts')
  const second = look()
  shows(second, 1, true, 'it rests, and its row stays')
  assert.equal(second.oldest, first.oldest)
  assert.match(second.said, /not read again: 1 worktrees/)
  shows(look('--backup', '--files'), 2, true, 'a backup leaves none out')

  // Bug: a backup that found its tar gone from Nexus, and could not send the file again, left the row saying saved.
  look(); rmSync(join(nexus, 'mira-rescue'), { recursive: true }); chmodSync(join(quiet, 'a.ts'), 0o000)
  look('--backup', '--files')
  shows(look(), 2, false, 'the tar is gone and the file could not be sent again')
  chmodSync(join(quiet, 'a.ts'), 0o600)
  shows(look('--backup', '--files'), 2, true)
  look(); rmSync(join(nexus, 'mira-rescue'), { recursive: true }); tool('--backup', '--files', '--only', shut)
  shows(look(), 2, false, 'a backup of another worktree found the tar gone, and this one still rests')
  shows(look('--backup', '--files'), 2, true)

  look(); put('c.ts')
  shows(look(), 2, true)
  writeFileSync(list, `${shut}\n`)
  shows(look(), 3, false, 'the closed places changed')
  put('d.ts')
  shows(look(), 4, false, 'not all of it is saved')

  look('--backup', '--files'); look(); put('e.ts')
  const index = JSON.parse(readFileSync(indexFile, 'utf8'))
  writeFileSync(indexFile, JSON.stringify({ ...index, readAt: { ...index.readAt, [quiet]: index.readAt[quiet] + 1 } }))
  shows(look(), 5, false, 'another version of the tool has read it since')

  put('f.ts', 1); look('--backup', '--files'); look(); put('g.ts')
  shows(look(), 7, false, 'somebody worked there this week')

  put('f.ts'); put('g.ts'); look('--backup', '--files'); look()
  on(shut, 'checkout', '-q', '--detach', on(quiet, 'rev-parse', 'HEAD'))
  const { row } = look()
  assert.deepEqual([row.closed, Object.keys(row.skipped.places)], [true, [quiet]], 'a closed worktree stands on its commit now')
})

// Bug: a tar or bundle that was gone from Nexus stayed in the index when it could not be sent again, so the next
// listing called the work saved (the reviewer, 24 December 2026).
test('what is gone from Nexus is not called saved, also when it cannot be sent again', () => {
  const { at, repo, nexus, bin, git, commit, write, tool } = setUp('gone'), there = join(nexus, 'mira-rescue'), day = new Date().toLocaleDateString('sv')
  git('checkout', '-q', '-b', 'fix/80-gone'); commit('src/b.ts', 'two\n'); write('new.ts', 'x\n')
  let said
  const saved = (...args) => { said = tool(...args); const row = said.record.rows.find((x) => x.branch === 'fix/80-gone'); return [!!row.bundledAt, !!row.copiedAt] }
  assert.deepEqual([saved('--backup'), saved()], [[true, true], [true, true]])

  rmSync(there, { recursive: true }); mkdirSync(there); writeFileSync(join(there, day), 'no folder can be made here')
  const ssh = readFileSync(join(bin, 'ssh'), 'utf8'), lost = /^GONE {2}1 files of .*\/repo, saved in mira-rescue\/\S+, is not there any more\..*\nGONE {2}the commits up to \w{9}, saved in mira-rescue\/\S+\.bundle, is not/m
  const index = join(at, 'record-index.json'), before = readFileSync(index)
  writeFileSync(join(bin, 'ssh'), ssh.replace('#!/bin/sh\n', '#!/bin/sh\ncase "$*" in *.part*) kill -9 $PPID ;; esac\n')) // the tool, at the first thing it sends
  const killed = tool('--backup')
  assert.equal(killed.signal, 'SIGKILL')
  assert.match(killed.stderr, lost, 'the index has forgotten them already')
  writeFileSync(join(bin, 'ssh'), ssh); writeFileSync(index, before)

  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *--filter=object:type=blob*) exit 3 ;; esac\nexec "${execFileSync('which', ['git'], { encoding: 'utf8' }).trim()}" "$@"\n`, { mode: 0o700 })
  assert.deepEqual(saved('--backup'), [false, false], 'git failed before the first file')
  assert.match(said.stderr, /the files were not all saved/)
  assert.match(said.stderr, lost)
  rmSync(join(bin, 'git'))
  assert.deepEqual([saved(), saved('--backup'), saved()], [[false, false], [false, false], [false, false]], 'nothing could be sent')
  rmSync(join(there, day)); chmodSync(join(repo, 'new.ts'), 0o000)
  assert.deepEqual([saved('--backup'), saved()], [[true, false], [true, false]], 'the file could not be read')
  chmodSync(join(repo, 'new.ts'), 0o600)
  assert.deepEqual([saved('--backup'), saved()], [[true, true], [true, true]])

  const tars = () => readdirSync(there, { recursive: true }).filter((f) => f.endsWith('.tgz')), first = tars()
  write('later.ts', 'y\n'); saved('--backup')
  assert.equal(tars().length, first.length + 1)
  const named = readdirSync(there, { recursive: true }).filter((f) => /\.(tgz|bundle)$/.test(f))
  for (const f of named) assert.match(f, /\/\d{6}-\d{3}(\.tgz|-\w{9}\.bundle)$/, 'a second one within the same second would never arrive')
  for (const f of first) rmSync(join(there, f))
  rmSync(join(repo, 'new.ts'))
  assert.deepEqual(saved('--backup'), [true, true], 'all that is still here is held, so it is saved')
  assert.equal(said.status, 1)
  assert.match(said.stderr, /^GONE {2}the archive \S+\.tgz, .*\nGONE {2}1 files of .*\n$/)
  assert.deepEqual([saved(), said.status], [[true, true], 0])
  assert.match(said.stderr, /^KNOWN {2}.* found 1 archives gone or changed: \S+\.tgz\n$/)

  // Bug: "mv -n" does nothing and says nothing when the name is taken, and the file counted as saved.
  writeFileSync(join(bin, 'mv'), '#!/bin/sh\n', { mode: 0o700 }); write('last.ts', 'z\n')
  assert.deepEqual(saved('--backup'), [true, false])
  assert.match(said.stderr, /was sent but not named on Nexus: the name is taken there already/)
  assert.deepEqual(saved(), [true, false])
  rmSync(join(bin, 'mv'))
  assert.deepEqual([saved('--backup'), saved()], [[true, true], [true, true]])
})

// Bug: bundles of deleted branches were put there by hand, the only copy, and nothing would have noticed their loss
// (the coordinator, 24 December 2026). Nor did anything notice a saved tar that was damaged later.
test('an archive on Nexus that is lost or changed is told of, whoever put it there', () => {
  const { at, repo, nexus, git, commit, write, tool } = setUp('watched'), there = join(nexus, 'mira-rescue'), copy = join(at, 'mira-rescue', 'by-hand', 'deleted.bundle'), name = 'by-hand/deleted.bundle', hand = join(there, name)
  const ours = (end) => readdirSync(there, { recursive: true }).filter((f) => f.endsWith(end) && f !== name)
  const backup = () => { const r = tool('--backup'); return { ok: r.record.ok, saved: !!r.record.rows.find((x) => x.branch === 'main').copiedAt, said: r.stderr, out: r.stdout, trouble: r.record.nexus.trouble } }
  const fine = () => { const { out, ...r } = backup(); assert.deepEqual(r, { ok: true, saved: true, said: '', trouble: [] }); return out }
  const put = (text) => { writeFileSync(hand, text); writeFileSync(`${hand}.json`, `{"sha256": "${createHash('sha256').update('the only copy').digest('hex')}"}\n`) }
  mkdirSync(dirname(hand), { recursive: true }); write('new.ts', 'x\n')
  put('the only') // still on its way
  const early = backup()
  assert.deepEqual([early.ok, early.saved, early.trouble], [false, true, [name]])
  assert.match(early.said, /^PROBLEM {2}by-hand\/deleted\.bundle on Nexus does not match the checksum beside it, or has none\./)
  put('the only copy')
  assert.match(backup().said, /^PROBLEM {2}the copy of by-hand\/deleted\.bundle in ~\/mira-rescue on this Mac is not there\..*\n$/)
  mkdirSync(dirname(copy), { recursive: true }); writeFileSync(copy, 'cut')
  const bad = backup()
  assert.deepEqual([bad.ok, bad.trouble], [false, [name]])
  assert.match(bad.said, /^PROBLEM {2}the copy of by-hand\/deleted\.bundle in ~\/mira-rescue on this Mac is not the same as when it was saved\..*\n$/)
  writeFileSync(copy, 'the only copy')
  assert.match(fine(), /^on Nexus: 2 archives, .*, 1 of them put there by hand: by-hand\/deleted\.bundle$/m)

  // Damaged right after they were sent, before another run could see them whole.
  git('checkout', '-q', '-b', 'fix/81-damaged'); commit('src/b.ts', 'two\n'); git('checkout', '-q', 'main'); write('later.ts', 'y\n')
  const known = ours('.tgz'); fine()
  const damaged = [ours('.tgz').find((f) => !known.includes(f)), ours('.bundle')[0]]
  for (const f of damaged) writeFileSync(join(there, f), 'cut')
  const again = backup()
  assert.deepEqual([again.ok, again.saved, again.trouble.sort(), ours('.tgz').length, ours('.bundle').length], [false, true, damaged.sort(), 3, 2], 'both are sent again')
  for (const f of damaged) { assert.ok(again.said.includes(`${f} on Nexus has changed since it was saved. If that is meant: --forget ${f}\n`), f); tool('--forget', f) }
  fine()

  for (const [does, says] of [[() => writeFileSync(hand, 'cut'), 'has changed since it was saved'], [() => rmSync(hand), 'is gone. It was put there by hand and may have been the only copy']]) {
    does()
    for (const time of ['first', 'second']) {
      const r = backup()
      assert.deepEqual([r.ok, r.saved, r.trouble], [false, true, [name]], time)
      assert.ok(r.said.includes(`PROBLEM  ${name} on Nexus ${says}.`), time)
    }
  }
  const listed = tool()
  assert.deepEqual([listed.status, listed.record.ok, listed.record.nexus.trouble], [0, true, [name]], 'a listing never asks Nexus, and still knows')
  assert.match(listed.stderr, /^KNOWN {2}the backup of \S+ found 1 archives gone or changed: by-hand\/deleted\.bundle\n$/)
  assert.equal(tool('--forget', 'by-hand/another.bundle').status, 2)
  tool('--forget', name)
  assert.equal(tool().stderr, '')
  fine()

  // A file that is gone from this Mac since, and only an older tar has it.
  const before = ours('.tgz'); write('gone.ts', 'z\n'); fine()
  const older = ours('.tgz').find((f) => !before.includes(f))
  rmSync(join(repo, 'gone.ts')); write('last.ts', 'w\n'); fine()
  rmSync(join(there, older))
  const lost = backup()
  assert.deepEqual([lost.ok, lost.saved, lost.said], [true, true, `GONE  the archive ${older}, is not there any more. What it held is sent again only if this Mac still has it\n`])

  chmodSync(join(there, ours('.tgz')[0]), 0o000); write('not-sent.ts', 'v\n')
  const unread = backup()
  assert.deepEqual([unread.ok, unread.saved, unread.said], [false, false, `PROBLEM  nothing was copied, because ${ours('.tgz')[0]} on Nexus could not be read\n`])
})

// Bug: when origin did not answer, or had a newer main than this Mac, every file that is on the release line counted
// as gone and was sent once more (the reviewer, 24 December 2026).
test('a file on the release line counts as gone only when origin says so', () => {
  const { at, repo, nexus, env, git, commit, write, tool } = setUp('lasting')
  git('checkout', '-q', '-b', 'release/1'); commit('src/there.ts', 'on the release line\n'); git('push', '-q', 'origin', 'release/1'); git('checkout', '-q', 'main')
  write('copy.ts', 'on the release line\n')
  const backup = () => {
    const r = tool('--backup', '--files'), sent = readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).filter((f) => f.endsWith('.tgz')).length
    return [!!r.record.rows.find((x) => x.branch === 'main').copiedAt, sent, /^GONE {2}1 files of .*\/repo, /m.test(r.stderr)]
  }
  assert.deepEqual(backup(), [true, 0, false])
  git('remote', 'set-url', 'origin', join(at, 'nowhere'))
  assert.deepEqual(backup(), [true, 0, false], 'origin did not answer')
  git('remote', 'set-url', 'origin', join(at, 'origin.git'))
  const other = join(at, 'other'), there = (...a) => execFileSync('git', ['-C', other, ...a], { env })
  execFileSync('git', ['clone', '-q', '-b', 'release/1', join(at, 'origin.git'), other], { env })
  write('src/more.ts', 'x\n', other); there('add', '-A'); there('commit', '-qm', 'more'); there('push', '-q')
  assert.deepEqual(backup(), [true, 0, false], 'its newest commit is not on this Mac')
  git('push', '-q', 'origin', ':release/1'); git('branch', '-qD', 'release/1')
  assert.deepEqual(backup(), [true, 1, true], 'the branch is gone')
})

// Bug: private notes in the main checkout, and worktrees nobody may look into, were opened to be searched
// and would have gone to Nexus (the coordinator, 24 December 2026). A file nobody may read shows an attempt.
test('a place that may not be opened is counted and nothing else', () => {
  const { at, nexus, git, write, tool } = setUp('closed')
  const shut = join(at, 'shut'), like = join(at, 'shut-not'), inner = join(at, 'repo', '.runtime-9', 'inner')
  for (const w of [shut, like, inner]) git('worktree', 'add', '-q', '--detach', w)
  write('.runtime/notes/private.md', `see ${FAKE_TOKEN}\n`); write('.runtime/.env', 'K=1\n'); write('src/open.ts', 'x\n')
  write('new.ts', 'x\n', shut); write('src/a.ts', 'edited\n', shut); write('new.ts', 'x\n', like); write('.runtime/notes.md', 'x\n', like)
  // Bug: two scripts in a folder named .runtime-1097 went to Nexus, because only .runtime itself was closed.
  write('.runtime-7/look.mjs', 'x\n', like); write('tools/.runtime_old/deep/look.mjs', 'x\n', like); write('src/a.runtime/open.ts', 'x\n', like)
  write('look.mjs', 'x\n', inner) // a worktree that lies in such a folder itself
  // And one whose folder was moved away, with a link in its place.
  const moved = join(at, 'elsewhere')
  git('worktree', 'add', '-q', '--detach', join(at, '.runtime-8', 'gone')); renameSync(join(at, '.runtime-8'), moved); symlinkSync(moved, join(at, '.runtime-8')); write('look.mjs', 'x\n', join(moved, 'gone'))
  const closed = [join(at, 'repo', '.runtime/notes/private.md'), join(at, 'repo', '.runtime/.env'), join(shut, 'new.ts'), join(like, '.runtime/notes.md'), join(like, '.runtime-7/look.mjs'), join(like, 'tools/.runtime_old/deep/look.mjs'), join(inner, 'look.mjs'), join(moved, 'gone/look.mjs')]
  for (const f of closed) chmodSync(f, 0o000)

  // Bug: a listed path in the wrong case is there for a disk that ignores case, but it closed nothing. The
  // same with a worktree that git knows by another case than the disk's.
  const typed = existsSync(join(at, 'SHUT')) ? join(at, 'SHUT') : shut, empty = join(at, 'empty')
  mkdirSync(empty)
  writeFileSync(join(at, 'local-rescue-skip.txt'), `# closed\n${typed}\n${empty}\n`)
  const known = join(at, 'repo', '.git', 'worktrees', 'shut', 'gitdir')
  writeFileSync(known, readFileSync(known, 'utf8').replace('/shut/', typed === shut ? '/shut/' : '/Shut/'))
  const r = tool('--backup', '--files'), row = (path) => r.record.rows.find((x) => x.path?.toLowerCase() === path.toLowerCase())
  assert.match(r.stdout, /closed {2}.*\/empty {2}no uncommitted files seen in it/)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /NOT SAVED {2}2 files, 1 MB, in .*repo\/\.runtime: skipped by rule and never opened/)
  assert.match(r.stderr, /NOT SAVED {2}1 files, 1 MB, in .*\/shut-not\/\.runtime: skipped by rule and never opened/)
  for (const place of [join(like, '.runtime-7'), join(like, 'tools/.runtime_old'), dirname(inner), moved]) assert.ok(r.stderr.includes(`NOT SAVED  1 files, 1 MB, in ${place}: skipped by rule and never opened`), place)
  assert.match(r.stderr, /NOT SAVED {2}2 files, 1 MB, in .*\/shut: skipped by rule and never opened/)
  for (const x of r.record.rows) assert.deepEqual([x.skipped.unreadable, x.skipped.secretLike], [[], []], x.path)
  assert.ok(!(r.stdout + r.stderr + JSON.stringify(r.record)).match(/private\.md|notes\.md|look\.mjs/))
  assert.deepEqual([row(shut).closed, row(shut).copiedAt, row(like).closed], [true, null, false])
  assert.deepEqual([r.record.closed.places, r.record.closed.commits, r.record.closed.files], [2, 0, 4])
  // Bug: a worktree with nothing but closed files had no date, so work of today counted as old.
  const [{ newestEdit, files }] = Object.values(row(shut).skipped.places)
  assert.ok(files === 2 && Date.now() - Date.parse(newestEdit) < 600_000)
  assert.ok(row(like).copiedAt && row(join(at, 'repo')).copiedAt)
  const sent = readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).filter((f) => f.endsWith('.tgz'))
  assert.deepEqual(sent.flatMap((f) => execFileSync('tar', ['-tzf', join(nexus, 'mira-rescue', f)], { encoding: 'utf8' }).trim().split('\n')).sort(), ['new.ts', 'src/a.runtime/open.ts', 'src/open.ts'])
  for (const f of closed) chmodSync(f, 0o600)
})

// Bug: every listing read the commits of a closed worktree, and they went to Nexus with a branch or tag that
// carries them (24 December 2026).
test('commits of a closed worktree, and all that stands on them, are counted and never read or sent', () => {
  const here = setUp('shut'), { at, env, nexus, git, commit, write, tool, remote } = here
  const shut = join(at, 'shut'), named = join(at, 'shut-branch'), onTop = join(at, 'on-top'), list = join(at, 'local-rescue-skip.txt')
  const inShut = (...a) => execFileSync('git', ['-C', shut, ...a], { env, encoding: 'utf8' }).trim()
  git('worktree', 'add', '-q', '--detach', shut)
  for (const name of ['one', 'two']) { write(`${name}.ts`, `const ${name} = '${FAKE_TOKEN}'\n`, shut); inShut('add', '-A'); inShut('commit', '-qm', `use ${FAKE_TOKEN}`) }
  const [second, first] = inShut('rev-list', '-2', 'HEAD').split('\n'), next = (message) => git('commit-tree', `${second}^{tree}`, '-p', second, '-m', message)
  git('branch', 'fix/70-middle', first); git('branch', 'fix/71-carries', next('more')); git('tag', 'at-second', second); git('tag', 'carries-too', next('other'))
  git('worktree', 'add', '-q', onTop, 'fix/71-carries'); write('one.ts', 'edited\n', onTop)
  git('worktree', 'add', '-q', '-b', 'fix/73-theirs', named, first)
  git('checkout', '-q', '-b', 'fix/72-open'); const open = commit('src/b.ts', 'x\n'); git('checkout', '-q', 'main')
  // On no list, but it lies in a private folder.
  const inner = join(at, '.runtime-9', 'inner'), inInner = (...a) => execFileSync('git', ['-C', inner, ...a], { env })
  git('worktree', 'add', '-q', '--detach', inner); write('three.ts', 'three\n', inner); inInner('add', '-A'); inInner('commit', '-qm', 'three')
  git('branch', 'fix/74-scratched', execFileSync('git', ['-C', inner, 'rev-parse', 'HEAD'], { env, encoding: 'utf8' }).trim())
  // One that a listed worktree stood on as well, some time ago, is closed for that reason.
  inInner('checkout', '-q', '--detach', 'main'); write('four.ts', 'four\n', inner); inInner('add', '-A'); inInner('commit', '-qm', 'four'); inInner('branch', 'fix/75-both')
  const bare = git('commit-tree', 'main^{tree}', '-p', 'main', '-m', 'nothing')
  for (const [name, from] of [['fix/76-rebased', 'fix/74-scratched'], ['fix/77-theirs', first]]) git('branch', name, git('commit-tree', `${from}^{tree}`, '-p', bare, '-m', 'the same change'))
  inShut('checkout', '-q', '--detach', 'fix/75-both'); inShut('checkout', '-q', '--detach', second)
  hide(here, git('rev-parse', `${first}:one.ts`))
  const before = remote(), sent = () => (existsSync(join(nexus, 'mira-rescue')) ? readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).filter((f) => /\.(bundle|tgz)$/.test(f)) : [])

  writeFileSync(list, `${shut}\n${named}\n`)
  const good = tool(), seen = ({ record }) => record.rows.map((r) => [r.path && dirname(r.path) === at ? r.path.slice(at.length + 1) : null, r.branch ?? r.ref, r.closed, r.unpushed, r.push]).sort()
  assert.deepEqual([good.status, good.record.ok, good.stderr], [0, true, ''])
  assert.deepEqual(seen(good), [[null, 'refs/tags/carries-too', true, 3, 'held'], [null, 'fix/74-scratched', true, 1, 'held'], [null, 'fix/75-both', true, 1, 'held'], [null, 'fix/76-rebased', true, 2, 'held'], [null, 'fix/77-theirs', true, 2, 'held'], [null, 'fix/70-middle', true, 1, 'held'], [null, 'fix/72-open', false, 1, 'ready'], ['on-top', 'fix/71-carries', true, 3, 'held'], ['shut', null, true, 2, 'held'], ['shut-branch', null, true, 1, 'held'], [null, null, true, 1, 'held']].sort())
  assert.deepEqual(good.record.closed, { places: 2, worktrees: 3, commits: 6, files: 1, bytes: 7, copies: 2, withCopies: 3, without: 2, scratched: ['fix/74-scratched', 'fix/76-rebased'], fileCopies: 0 })
  assert.match(good.stdout, /2 work branches are closed only because a worktree in a \.runtime folder stood on them, so nobody saves them: fix\/74-scratched, fix\/76-rebased\n/)
  for (const r of good.record.rows.filter((r) => r.closed)) assert.deepEqual([r.pushCommand, r.lastCommitAt, r.heldBecause], [null, null, [shut, named, inner].includes(r.path) ? null : 'it stands on commits of a closed place or on copies of them, so its own are only counted too'])

  // Without a good list nobody knows what is closed, so nothing is read or sent and the last good list stays.
  for (const text of ['\n', `${shut}-typo\n`, 'shut\n']) { writeFileSync(list, text); assert.throws(() => placesToSkip(list), /nothing was read or sent/, text) }
  rmSync(list)
  for (const args of [[], ['--backup', '--commits'], ['--push', '--all']]) {
    const refused = tool(...args)
    assert.deepEqual([refused.status, refused.stdout, refused.record.ok, refused.record.goodAt, refused.record.rows], [1, '', false, good.record.goodAt, good.record.rows], String(args))
    assert.match(refused.stderr, /^PROBLEM {2}nothing was read or sent, because the list of closed places could not be used/)
  }
  assert.deepEqual([sent(), remote()], [[], before])

  writeFileSync(list, `${shut}\n${named}\n`)
  const saved = tool('--backup')
  assert.equal(saved.status, 1)
  assert.doesNotMatch(saved.stderr, /PROBLEM/)
  for (const line of [/the 2 commits of .*\/shut: a closed place/, /the 3 commits of .*\/on-top: it stands on commits of a closed place/, /the 1 commits of fix\/70-middle: it stands/, /the 1 commits of .*\/\.runtime-9\/inner: a closed place/, /the 3 commits of refs\/tags\/carries-too: it stands/, /1 files, 1 MB, in .*\/on-top: skipped by rule/]) assert.match(saved.stderr, line)
  assert.deepEqual(sent().map((f) => f.slice(-16)), [`${open.slice(0, 9)}.bundle`])
  tool('--push', '--all', '--only', 'fix/71-carries')
  assert.deepEqual(remote(), before)
  tool('--push', '--all')
  assert.deepEqual(remote(), { ...before, 'fix/72-open': open })
  assert.ok(![good, saved].some((r) => (r.stdout + r.stderr + JSON.stringify(r.record)).match(new RegExp(`one\\.ts|two\\.ts|three\\.ts|four\\.ts|73-theirs|${FAKE_TOKEN}`))))

  // Bug: a closed worktree that lost its .git was no worktree any more, and its commits were open.
  rmSync(join(shut, '.git'))
  writeFileSync(list, `${shut}\n`)
  const lost = tool()
  assert.deepEqual([lost.status, lost.record.notWorktrees, lost.record.closed.commits], [0, [shut], 6])
})

// Bug: a commit of a closed worktree went out under another id, from a cherry-pick, a squash, a stash entry or as
// an uncommitted file somewhere else (the reviewer, 24 December 2026).
test('copies of closed commits are found by ids alone and stay here, and what only looks alike goes', () => {
  const here = setUp('copies'), { at, env, nexus, git, commit, write, tool, remote } = here
  const within = (where) => (...a) => execFileSync('git', ['-C', where, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const text = (edits = {}) => Array.from({ length: 24 }, (_, i) => `${edits[i] ?? `line ${i}`}\n`).join('')
  write('src/long.ts', text()); write('src/p.gif', 'GIF8\0before'); commit('src/back.ts', 'as it was\n'); const older = commit('src/back.ts', 'as it is\n'), main = commit('src/top.ts', 'x\n')
  git('push', '-q', 'origin', 'main')
  const [shut, still, like] = ['shut', 'still', 'like'].map((n) => join(at, n)), inShut = within(shut)
  git('worktree', 'add', '-q', '--detach', shut); git('worktree', 'add', '-q', '--detach', still); git('worktree', 'add', '-q', '--detach', like, older)
  const shutCommit = (files, message) => { for (const [path, data] of Object.entries(files)) write(path, data, shut); inShut('add', '-A'); inShut('commit', '-qm', message); return inShut('rev-parse', 'HEAD') }
  const closed = [shutCommit({ 'src/long.ts': text({ 2: 'shut' }) }, 'one'), shutCommit({ 'src/long.ts': text({ 2: 'shut', 12: 'shut' }), 'src/whole.ts': 'as they wrote it\n' }, 'two'),
    shutCommit({ 'src/p.gif': 'GIF8\0theirs' }, 'three'), shutCommit({ 'src/back.ts': 'as it was\n' }, 'four')]
  // A commit that a closed worktree stood on once, and left to a branch.
  write('src/left.ts', 'x\n', still); within(still)('add', '-A'); within(still)('commit', '-qm', 'left'); within(still)('branch', 'fix/86-left'); within(still)('reset', '-q', '--hard', 'HEAD~1')
  // One stash entry made in a closed worktree on a pushed commit, and one made elsewhere. This throwaway repository's own stash.
  write('src/a.ts', 'theirs\n', still); within(still)('stash', 'push', '-q'); write('src/a.ts', 'mine\n', like); within(like)('stash', 'push', '-qu') // no new file, so git adds an empty commit without a parent
  const branch = (name, files, from = main) => { git('checkout', '-q', '-b', name, from); for (const [path, data] of Object.entries(files)) write(path, data); git('add', '-A'); git('commit', '-qm', name); return git('rev-parse', 'HEAD') }
  branch('fix/80-picked', { 'src/long.ts': text({ 22: 'mine' }) }); git('cherry-pick', '-n', closed[0]); git('commit', '-qm', 'said in other words')
  branch('fix/81-on-it', { 'src/on.ts': 'x\n' }, 'fix/80-picked')
  branch('fix/82-squashed', { 'src/long.ts': text({ 2: 'shut', 12: 'shut', 22: 'mine' }), 'src/other-name.ts': 'as they wrote it\n' })
  const open = { 'fix/83-changed': branch('fix/83-changed', { 'src/long.ts': text({ 2: 'shut', 12: 'shut', 22: 'mine' }), 'src/whole.ts': 'as I wrote it\n' }),
    'fix/84-same-picture': branch('fix/84-same-picture', { 'src/p.gif': 'GIF8\0mine' }), 'fix/85-old-version': branch('fix/85-old-version', { 'src/again.ts': 'as it was\n' }) }
  // Bug: commits on top of a closed one were held, and a copy of them was not (the reviewer, 24 December 2026).
  const onTop = [branch('fix/87-on-top', { 'src/long.ts': text({ 2: 'shut', 17: 'on top' }) }, closed[0]), (write('src/own.ts', 'on top of theirs\n'), git('add', '-A'), git('commit', '-qm', 'own'), git('rev-parse', 'HEAD'))]
  for (const name of ['fix/83-changed', 'fix/82-squashed']) git('merge', '-q', '-m', 'taken in', name) // one that may go, and one with a copy in it
  branch('fix/88-top-picked', { 'src/long.ts': text({ 17: 'on top' }) }); branch('fix/89-top-squashed', { 'src/on.ts': 'mine\n', 'src/taken.ts': 'on top of theirs\n' })
  branch('fix/90-popped', { 'src/a.ts': 'theirs\n' }) // from the stash entry of the closed worktree
  git('checkout', '-q', 'main'); write('renamed.ts', 'as they wrote it\n', like); write('mine.ts', 'my own\n', like)
  const patches = [...closed, ...onTop].map((c) => execFileSync('sh', ['-c', `git diff-tree -p --full-index ${c} | git patch-id --stable`], { cwd: here.repo, env, encoding: 'utf8' }).split(' ')[0]), whole = inShut('rev-parse', 'HEAD:src/whole.ts')
  assert.ok(patches.every((p) => /^\w{40}$/.test(p)))
  hide(here, whole)
  writeFileSync(join(at, 'local-rescue-skip.txt'), `${shut}\n${still}\n`)

  const before = remote(), good = tool(), shown = (r) => Object.fromEntries(r.record.rows.map((x) => [x.branch ?? x.ref ?? x.path.slice(at.length + 1), x.closed ? x.unpushed : 'open']))
  assert.deepEqual([good.status, good.stderr], [0, ''])
  assert.deepEqual(shown(good), { shut: 4, like: 'open', 'stash@{0}': 'open', 'stash@{1}': 2, 'fix/80-picked': 2, 'fix/81-on-it': 3, 'fix/82-squashed': 1, 'fix/83-changed': 'open', 'fix/84-same-picture': 'open', 'fix/85-old-version': 'open', 'fix/86-left': 1, 'fix/87-on-top': 7, 'fix/88-top-picked': 1, 'fix/89-top-squashed': 1, 'fix/90-popped': 1 })
  assert.deepEqual(good.record.closed, { places: 2, worktrees: 2, commits: 11, files: 0, bytes: 0, copies: 5, withCopies: 7, without: 4, scratched: [], fileCopies: 0 })
  assert.match(good.stdout, /^ {2}closed places: 2, with 2 worktrees, 11 commits and 0 files, .*\n {2}copies elsewhere: 5 commits, which keep 7 here, and 0 uncommitted files\n/m)
  assert.match(good.stdout, /not recognised: a copy that was changed in every file it took/)

  // Bug: a comparison that failed read as "no copies".
  const short = open['fix/83-changed'].slice(0, 9), reflog = join(here.repo, '.git/worktrees/still/logs/HEAD')
  for (const [does, why] of [['cat > /dev/null; exit 3', 'copies of closed commits could not be looked for: git patch-id did not finish'], ['cat > /dev/null; exit 0', 'copies of closed commits could not be looked for: git patch-id left a closed commit out'],
    [`"${here.git('--exec-path')}/git" patch-id --stable | grep -v ' ${short}'; exit 0`, `copies of closed commits could not be looked for: git patch-id left ${short} out`], [null, 'the commits of a closed place could not be listed']]) {
    if (does) writeFileSync(join(at, 'broken'), does); else { rmSync(join(at, 'broken')); chmodSync(reflog, 0o000) }
    const failed = tool('--backup')
    assert.deepEqual([failed.status, failed.stdout, failed.stderr], [1, '', `PROBLEM  nothing was searched or sent, because ${why}\n`])
    assert.deepEqual([failed.record.ok, failed.record.goodAt, failed.record.rows, readdirSync(nexus)], [false, good.record.goodAt, good.record.rows, []])
  }
  chmodSync(reflog, 0o600)

  const saved = tool('--backup'), later = tool(), row = (r, name) => r.record.rows.find((x) => (x.branch ?? x.ref ?? x.path) === name)
  assert.equal(saved.status, 1)
  assert.doesNotMatch(saved.stderr, /PROBLEM/)
  assert.deepEqual(saved.record.rows.filter((x) => x.bundledAt).map((x) => x.branch ?? x.ref).sort(), [...Object.keys(open), 'stash@{0}'])
  for (const line of [/the 2 commits of fix\/80-picked: it stands on/, /the 1 commits of fix\/82-squashed: it stands on/, /the 2 commits of stash@\{1\}: it stands on/, /the 7 commits of fix\/87-on-top: it stands on/, /the 1 commits of fix\/88-top-picked: it stands on/, /the 1 commits of fix\/89-top-squashed: it stands on/, /1 files in .*\/like that are copies of files of a closed place/]) assert.match(saved.stderr, line)
  const tars = readdirSync(join(nexus, 'mira-rescue'), { recursive: true }).filter((f) => f.endsWith('.tgz'))
  assert.deepEqual(tars.flatMap((f) => execFileSync('tar', ['-tzf', join(nexus, 'mira-rescue', f)], { encoding: 'utf8' }).trim().split('\n')), ['mine.ts'])
  for (const r of [saved, later]) assert.deepEqual([row(r, like).skipped.closedCopies, Boolean(row(r, like).copiedAt), r.record.closed.fileCopies], [1, true, 1])
  tool('--push', '--all')
  assert.deepEqual(remote(), { ...before, 'fix/83-changed': open['fix/83-changed'], 'fix/85-old-version': open['fix/85-old-version'] })
  // Neither an id nor a name from in there may stay behind.
  const all = [good, saved, later].map((r) => r.stdout + r.stderr + JSON.stringify(r.record)).join(), index = readFileSync(join(at, 'record-index.json'), 'utf8')
  for (const word of [...patches, whole, 'whole.ts', 'other-name.ts', 'own.ts', 'taken.ts']) assert.ok(!(all + index).includes(word), word)
  assert.ok(!all.includes('renamed.ts'))
})
