import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { QUEUE } from './lib/fake-queue.mjs'
import { contents, guardsOf, letGo, openNow, walk } from './lib/proof.mjs'

const TOOL = fileURLToPath(new URL('./disk-clean.mjs', import.meta.url))
const roots = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** A repository with a GitHub, a home folder on Nexus, and a .runtime with one lane's folder, all in a new place. */
function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'clean-'))), repo = join(root, 'repo'), home = join(root, 'home'), bin = join(root, 'bin'), rt = join(repo, '.runtime'), lane = join(rt, 'lane')
  roots.push(root)
  const put = (path, data) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data); return path }
  for (const d of ['bundles', 'mira-queue/results', 'mira-builds']) mkdirSync(join(home, d), { recursive: true })
  put(join(bin, 'ssh'), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\n[ -e "${root}/asleep" ] && { echo "no route" >&2; exit 255; }\ncd "${home}" && exec sh -c "$*"\n`)
  chmodSync(join(bin, 'ssh'), 0o755); put(join(home, 'mira-runner/nexus-queue.py'), QUEUE)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', PATH: `${bin}${delimiter}${process.env.PATH}` }
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'origin.git')], { env })
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env }); git('remote', 'add', 'origin', join(root, 'origin.git'))
  put(join(repo, '.gitignore'), '.runtime\nnode_modules\n'); put(join(repo, 'source.ts'), 'export const source = 1\n'); put(join(repo, 'package-lock.json'), '{"packages":{"":{},"node_modules/three":{}}}'); git('add', '.'); git('commit', '-qm', 'one'); git('push', '-q', 'origin', 'main')
  put(join(rt, 'ledger/local-rescue-skip.txt'), '# nothing\n'); put(join(rt, 'kept/film.mp4'), randomBytes(500)); mkdirSync(lane)
  const file = (name, data = randomBytes(900)) => put(join(lane, name), data), nexus = (name, data) => put(join(home, name), data)
  const tar = (name, files, flags = '-czf') => { const from = mkdtempSync(join(root, 'tar-')); for (const [n, d] of Object.entries(files)) put(join(from, n), d); execFileSync('tar', [flags, join(lane, name), '-C', from, ...Object.keys(files)], { env: { ...env, COPYFILE_DISABLE: '1' } }); return join(lane, name) }
  const tool = (...a) => spawnSync(process.execPath, [TOOL, ...a, ...(a[0] === '--delete' && !a.includes('--by') ? ['--by', 'thread-of-mine'] : [])], { cwd: repo, env, encoding: 'utf8' })
  let n = 0
  const list = (order) => {
    const asked = put(join(root, `order-${++n}.json`), JSON.stringify({ keep: [join(rt, 'kept')], ...order })), path = join(root, `plan-${n}.json`), r = tool('--order', asked, '--plan', path)
    return { r, path, plan: existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null, sum: /checksum is (\w{64})/.exec(r.stdout)?.[1] }
  }
  const names = (l) => l.map((f) => f.path.slice(lane.length + 1)).sort(), left = () => readdirSync(lane, { recursive: true }).sort()
  const log = join(rt, 'disk-clean/gone.jsonl'), gone = () => readFileSync(log, 'utf8').trim().split('\n').flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
  return { root, repo, home, rt, lane, env, git, put, file, nexus, tar, tool, list, names, left, log, gone }
}

// Bug: a file is deleted that exists nowhere else: one with only the size or the name of another, one whose commit was
// never pushed, an archive with one file of its own, one whose copy is somewhere that gets cleared or has changed.
test('lists every file with its proof, and lets go only of the proven ones of the groups that were named', async (t) => {
  const w = world(), film = randomBytes(150_000), note = randomBytes(700), pair = randomBytes(800), source = 'export const source = 1\n', result = 'mira-queue/results/1224-000003-run-c.tgz', job = { there: [result] }
  w.file('results/renamed.mp4', film); w.nexus('bundles/another-name.mp4', film)
  const tidied = randomBytes(150_000); w.file('tidied.bin', tidied); for (const at of ['mira-out/job/tidied.bin', 'mira-out/tidied.bin', 'bundles/queue-turn/tidied.bin', 'bundles/a name.bin', 'mira-queue/results/tidied.bin', 'mira-builds/tidied.bin']) w.nexus(at, tidied)
  w.nexus(result, readFileSync(w.tar('job.tgz', { 'out/note.txt': note, 'out/film.mp4': randomBytes(150_000) }))) // the whole archive is here as well
  w.file('same-size.bin', randomBytes(150_000)); w.file('note.txt', note); w.file('source.ts', source); w.file('alone.png')
  w.put(join(w.repo, 'draft.ts'), 'export const draft = 1\n'); w.git('add', '.'); w.git('commit', '-qm', 'not pushed'); w.file('draft.ts', 'export const draft = 1\n')
  w.tar('tree.tgz', { 'a/source.ts': source, 'b.txt': note }); w.tar('mixed.tgz', { 'source.ts': source, 'own.txt': 'only here' })
  w.put(join(w.rt, 'beside/x.png'), pair); w.tar('pair.tar', { 'x.png': pair }, '-cf'); w.file('empty/mark', '')
  symlinkSync(join(w.rt, 'kept/film.mp4'), join(w.lane, 'link.mp4'))
  const odd = 'h\u00e9ld \\ \u{1f40b}\t\u007f\u0007.txt'; w.file(odd, note)
  w.file('changed.txt', note); w.file('held.txt', note); const lost = randomBytes(150_000); w.file('lost.tgz', lost); w.nexus('bundles/lost.tgz', lost)
  const day = new Date('2026-12-01T00:00:00Z'); utimesSync(join(w.lane, 'changed.txt'), day, day)
  const before = w.left()
  const { r, path, plan, sum } = w.list({ go: [{ path: w.lane, who: 'a lane', ...job, beside: [join(w.rt, 'beside')] }] })
  assert.deepEqual([r.status, r.stderr], [0, ''])
  const of = (g) => w.names(plan.go.filter((f) => f.group === g))
  assert.deepEqual([of('empty'), of('github'), of('nexus'), of('here')], [['empty/mark'], ['source.ts'], ['changed.txt', 'held.txt', odd, 'job.tgz', 'lost.tgz', 'note.txt', 'results/renamed.mp4', 'tree.tgz'].sort(), ['pair.tar']])
  assert.deepEqual(w.names(plan.stays), ['alone.png', 'draft.ts', 'link.mp4', 'mixed.tgz', 'same-size.bin', 'tidied.bin'])
  assert.match(r.stdout, /mixed\.tgz: 1 of the 2 files in it are nowhere else: own\.txt/)
  assert.deepEqual(w.left(), before)

  // The world moves on before the word comes.
  writeFileSync(join(w.lane, 'changed.txt'), randomBytes(700)); utimesSync(join(w.lane, 'changed.txt'), day, day)
  w.nexus('bundles/lost.tgz', randomBytes(150_000)); w.file('new.txt', note)
  const holder = spawn(process.execPath, ['-e', `for (const f of ${JSON.stringify(['held.txt', odd].map((n) => join(w.lane, n)))}) require('fs').openSync(f); console.log('open'); setInterval(() => {}, 1000)`])
  t.after(() => holder.kill())
  await new Promise((done) => holder.stdout.once('data', done))
  const rest = w.left(), wrong = [['--sha256', 'f'.repeat(64), '--groups', 'nexus'], ['--sha256', sum], ['--sha256', sum, '--groups', 'nexus,everything'], ['--groups', 'nexus']]
  for (const a of wrong) assert.equal(w.tool('--delete', path, ...a).status, 1)
  writeFileSync(join(w.root, 'asleep'), ''); assert.match(w.tool('--delete', path, '--sha256', sum, '--groups', 'nexus').stderr, /Nexus could not be asked to keep the other copies: no route/); rmSync(join(w.root, 'asleep'))
  assert.match(w.tool('--order', join(w.root, 'order-1.json'), '--plan', path).stderr, /there already/)
  assert.deepEqual([w.left(), existsSync(w.log)], [rest, false])
  const d = w.tool('--delete', path, '--sha256', sum, '--groups', 'nexus,github')
  assert.deepEqual([d.status, d.stderr], [0, ''])
  assert.deepEqual(w.left(), ['alone.png', 'changed.txt', 'draft.ts', 'empty', 'empty/mark', 'held.txt', odd, 'link.mp4', 'lost.tgz', 'mixed.tgz', 'new.txt', 'pair.tar', 'same-size.bin', 'tidied.bin'].sort())
  for (const why of [/changed\.txt: it is not the file that was listed/, /held\.txt: a program has it open/, /lost\.tgz: the queue on Nexus does not promise/]) assert.match(d.stdout, why)

  // Bug: a file has gone and nobody can say where its content still is, so it is gone for good.
  const line = (name) => w.gone().find((g) => g.path === join(w.lane, name)), sha = (data) => createHash('sha256').update(data).digest('hex')
  assert.equal(w.git('cat-file', 'blob', line('source.ts').blob), source.trim())
  assert.deepEqual(line('results/renamed.mp4').nexus, [{ path: 'bundles/another-name.mp4', sha256: sha(film) }])
  assert.deepEqual(line('tree.tgz').members.map((m) => [m.name, m.proof, m.at ?? m.blob]), [['a/source.ts', 'github', line('source.ts').blob], ['b.txt', 'nexus', result]])
  assert.deepEqual(readdirSync(join(w.rt, 'beside')), ['x.png'])
})

// Bug: a file goes because a result, a bundle or a packed build on Nexus has it, and later a cleaning there takes that one.
test('a file on Nexus proves another only while the queue promises to keep it', () => {
  const w = world(), [film, both] = [randomBytes(150_000), randomBytes(150_000)], at = 'mira-queue/results/1224-000001-capture-a~2.tgz', build = 'mira-builds/pixel-a-dist.tgz', twice = 'mira-queue/results/1224-000002-capture-b.txt', kept = join(w.home, 'mira-queue/keep.jsonl')
  w.file('film.mp4', film); w.file('both.mp4', both); w.nexus('bundles/both.mp4', both); w.nexus(twice, both)
  w.file('page.js', 'let page'); w.nexus(build, readFileSync(w.tar('../build.tgz', { 'dist/page.js': 'let page' })))
  const whole = readFileSync(w.tar('../out.tgz', { 'out/film.mp4': film })), other = readFileSync(w.tar('../other.tgz', { 'film.mp4': film, 'more.txt': 'more' })); w.nexus(at, whole)
  const { path, plan, sum } = w.list({ go: [{ path: w.lane, there: [at, build] }] }), go = (...a) => w.tool('--delete', path, '--sha256', sum, '--groups', 'nexus', ...a), row = (name) => plan.go.find((f) => f.path.endsWith(name))
  const all = ['both.mp4', 'film.mp4', 'page.js'], promised = () => readFileSync(kept, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(all.map((f) => row(f).at[0].path), [twice, at, build]) // anybody can write over a bundle

  for (const by of [[], ['--by', 'a b; rm'], ['--by', '--groups']]) { const r = spawnSync(process.execPath, [TOOL, '--delete', path, '--sha256', sum, '--groups', 'nexus', ...by], { cwd: w.repo, env: w.env, encoding: 'utf8' }); assert.equal(r.status, 1); assert.match(r.stderr, /--by <thread id> must say/) }
  assert.deepEqual([w.left(), existsSync(w.log), existsSync(kept)], [all, false, false])

  // An older queue ends 1, and nothing goes.
  w.nexus('no-keep', ''); assert.equal(go().stdout.split('the queue on Nexus does not promise to keep its other copy: unknown command').length, 4); assert.deepEqual([w.left(), existsSync(kept)], [all, false]); rmSync(join(w.home, 'no-keep'))
  // The archive is another one now, with the film in it. Only what it promised for goes.
  w.nexus(at, other); assert.match(go().stdout, /film\.mp4: the queue on Nexus does not promise .*: 1224-000001-capture-a~2\.tgz is another file nothing was changed/); assert.deepEqual([w.left(), promised().map((k) => k.file).sort()], [['film.mp4'], ['1224-000002-capture-b.txt', build]])
  // It promised, and by the time it is read the archive is another one, with the film in it but not kept.
  w.nexus(at, whole); w.nexus('swap', other); assert.match(go().stdout, /film\.mp4: its other copy is not there now/); assert.deepEqual(w.left(), ['film.mp4'])
  w.nexus(at, whole); assert.match(go().stdout, /1 files of/); assert.equal(existsSync(w.lane), false) // with its last file
  assert.deepEqual(promised().at(-1), { file: at.split('/').at(-1), sha256: createHash('sha256').update(whole).digest('hex'), by: 'thread-of-mine' }); assert.equal(w.gone().at(-1).keptFor, 'thread-of-mine')
})

// Bug: a lane says "I can build that again", and with it goes a draft, a commit, or what it has built since.
test("a lane's word covers the names it is for, and nothing else in the same place", () => {
  const w = world(), word = (...only) => ({ said: 'a build of this commit', only }), source = 'export const source = 1\n', copy = randomBytes(150_000), day = new Date('2026-12-01T00:00:00Z')
  w.file('fix/dist/a.js'); w.file('fix/dist/again.js'); w.file('fix/draft.ts'); w.file('fix/.git/objects/pack/p.pack'); w.file('fix/dist/old.tgz'); w.file('fix/copied.bin', copy); w.nexus('bundles/copied.bin', copy)
  w.tar('build.tgz', { 'dist/a.js': 'built', 'source.ts': source }); w.tar('more.tgz', { 'dist/a.js': 'built', 'idea.ts': 'only here' })
  utimesSync(join(w.lane, 'fix/dist/again.js'), day, day)
  const { r, plan, path, sum } = w.list({ go: [{ path: join(w.lane, 'fix'), word: word('') }, ...['build.tgz', 'more.tgz'].map((n) => ({ path: join(w.lane, n), word: word('dist/') }))] })
  assert.deepEqual(plan.go.map((f) => [f.path.slice(w.lane.length + 1), f.group]).sort(), [['build.tgz', 'word'], ['fix/copied.bin', 'nexus'], ['fix/dist/a.js', 'word'], ['fix/dist/again.js', 'word'], ['fix/draft.ts', 'word']])
  assert.deepEqual(w.names(plan.stays), ['fix/.git/objects/pack/p.pack', 'fix/dist/old.tgz', 'more.tgz'])
  assert.match(r.stdout, /WORD .*build\.tgz: no copy of dist\/a\.js/)
  const narrow = w.list({ go: [{ path: join(w.lane, 'fix'), word: word('dist/') }] })
  assert.deepEqual(w.names(narrow.plan.go.filter((f) => f.group === 'word')), ['fix/dist/a.js', 'fix/dist/again.js'])

  // Built again since the list, with the same size and date. And what was listed for its copy never goes on the word.
  writeFileSync(join(w.lane, 'fix/dist/again.js'), randomBytes(900)); utimesSync(join(w.lane, 'fix/dist/again.js'), day, day); rmSync(join(w.home, 'bundles/copied.bin'))
  w.put(w.log, '{"at":"2026-12-24T') // a run that was cut off in the middle of its line
  assert.match(w.tool('--delete', path, '--sha256', sum, '--groups', 'nexus').stdout, /copied\.bin: the queue on Nexus does not promise/)
  const d = w.tool('--delete', path, '--sha256', sum, '--groups', 'nexus,word').stdout
  assert.match(d, /copied\.bin: the queue on Nexus does not promise/); assert.match(d, /again\.js: it is not the file that was listed/)
  assert.deepEqual(w.left(), ['fix', 'fix/.git', 'fix/.git/objects', 'fix/.git/objects/pack', 'fix/.git/objects/pack/p.pack', 'fix/copied.bin', 'fix/dist', 'fix/dist/again.js', 'fix/dist/old.tgz', 'more.tgz'])
  assert.deepEqual(w.gone().find((g) => g.path.endsWith('build.tgz')).members.map((m) => [m.name, m.proof]), [['dist/a.js', 'word'], ['source.ts', 'github']])
  assert.deepEqual(w.names(w.gone()), ['build.tgz', 'fix/dist/a.js', 'fix/draft.ts'])
})

// Bug: an order names the git folder itself, or a repository under another name, and its commits go as "a build".
test('no word covers git data, whatever it is called', () => {
  const w = world(), word = (...only) => ({ said: 'can be made again', only })
  w.file('a/.git/objects/ab/cdef'); w.file('a/.git/refs/heads/idea'); w.file('b/copy.git/objects/ab/cdef'); w.file('c/HEAD', 'export const source = 1\n'); w.file('c/objects/ab/cdef'); w.file('c/refs/heads/idea'); w.file('d/dist/a.js'); w.file('d/dist-notes/idea.md'); w.file('d/moved.idx')
  w.tar('repo.tgz', { 'x/HEAD': 'ref', 'x/objects/ab/cdef': 'a commit' }); w.tar('top.tgz', { HEAD: 'ref', 'objects/ab/cdef': 'a commit' }); w.tar('build.tgz', { 'x/HEAD.js': 'built', 'x/objects/a.js': 'built' }); w.tar('nest.tgz', { 'dist/in.tgz': 'nobody looks into this one' })
  const { plan } = w.list({ go: [['a/.git', 'objects', 'refs'], ['b', ''], ['c', ''], ['d', 'dist', 'moved.idx'], ['repo.tgz', ''], ['top.tgz', ''], ['build.tgz', ''], ['nest.tgz', '']].map(([p, ...only]) => ({ path: join(w.lane, p), word: word(...only) })) })
  assert.deepEqual(w.names(plan.go), ['build.tgz', 'd/dist/a.js'])
})

// Bug: an archive counts as copied although part of it was never read: a second archive behind the end mark,
// a second gzip part, a missing end, or a link to something that is not in it.
test('an archive goes only when all of it was read', () => {
  const w = world(), source = 'export const source = 1\n'
  w.tar('two.tar', { 'source.ts': source }, '-cf'); w.tar('more.tar', { 'own.txt': 'only here' }, '-cf'); appendFileSync(join(w.lane, 'two.tar'), readFileSync(join(w.lane, 'more.tar')))
  w.tar('parts.tgz', { 'source.ts': source }); w.tar('more.tgz', { 'own.txt': 'only here' }); appendFileSync(join(w.lane, 'parts.tgz'), readFileSync(join(w.lane, 'more.tgz')))
  w.tar('cut.tgz', { 'source.ts': source, 'own.bin': randomBytes(50_000) }); truncateSync(join(w.lane, 'cut.tgz'), 20_000)
  w.tar('dots.tgz', { 'source.ts': source, '._own.txt': 'only here' }); w.tar('good.tgz', { 'source.ts': source }); w.file('no.tgz', source.repeat(9))
  const { plan } = w.list({ go: [{ path: w.lane }] })
  assert.deepEqual(w.names(plan.go), ['good.tgz'])
  assert.match(plan.stays.find((f) => f.path.endsWith('two.tar')).why, /something follows its end/)
})

// Bug: one wrong line in the order reaches a folder that must never be touched.
test('an order that touches a kept or closed place, a worktree or anything outside .runtime is refused whole', () => {
  const w = world(), tree = join(w.rt, 'tree'); w.git('worktree', 'add', '-q', '--detach', tree); w.file('source.ts', 'export const source = 1\n')
  w.put(join(w.rt, 'closed/a.txt'), 'a'); w.put(join(w.rt, 'mira-rescue-1/a.txt'), 'a'); w.put(join(w.repo, 'mine.txt'), 'a'); symlinkSync(join(w.rt, 'kept'), join(w.lane, 'way'))
  writeFileSync(join(w.rt, 'ledger/local-rescue-skip.txt'), `${join(w.rt, 'closed')}\n`)
  w.put(w.log, ''); const all = () => readdirSync(w.rt, { recursive: true }).sort(), before = all(), good = { path: join(w.lane, 'source.ts') }
  for (const [path, why] of [[w.rt, /not inside/], [join(w.repo, 'mine.txt'), /not inside/], ['.runtime/lane', /not a whole/], [`${w.lane}/../kept`, /not a whole/], [`${w.lane}/*`, /not there/], [join(w.rt, 'kept/film.mp4'), /closed place/], [join(w.rt, 'closed/a.txt'), /closed place/], [join(w.rt, 'mira-rescue-1'), /rescue/], [w.log, /closed place/], [join(w.rt, 'ledger'), /closed place/], [join(w.lane, 'way/film.mp4'), /a link/], [join(tree, 'source.ts'), /git worktree/], [tree, /git worktree/]]) {
    const { r, plan } = w.list({ go: [good, { path, word: { said: 'can go', only: [''] } }] })
    assert.deepEqual([r.status, plan], [1, null], path); assert.match(r.stderr, why)
  }
  for (const [order, why] of [[{ keep: [] }, /must name what is kept/], [{ keep: [join(w.rt, 'kpet')] }, /cannot be kept: it is not there/], [{ go: [{ path: join(w.rt, 'kept') }] }, /closed place/], [{ go: [good, { path: w.lane, beside: [join(w.lane, 'source.ts')] }] }, /closed place/], [{ go: [{ ...good, there: ['mira-out/job.tgz'] }] }, /proves nothing/], [{ go: [{ ...good, there: ['mira-builds/abc/dist'] }] }, /proves nothing/], [{ go: [{ ...good, word: { said: 'yes' } }] }, /a word needs/]]) {
    const { r, plan } = w.list({ go: [good], ...order }); assert.deepEqual([r.status, plan], [1, null]); assert.match(r.stderr, why)
  }
  rmSync(join(w.rt, 'ledger/local-rescue-skip.txt'))
  assert.match(w.list({ go: [good] }).r.stderr, /list of closed places/)
  assert.deepEqual(all(), before.filter((f) => f !== 'ledger/local-rescue-skip.txt'))

  // The same holds on the day of the word: what was closed since the list stays.
  writeFileSync(join(w.rt, 'ledger/local-rescue-skip.txt'), '#\n'); const { path, sum } = w.list({ go: [good] })
  writeFileSync(join(w.rt, 'ledger/local-rescue-skip.txt'), `${w.lane}\n`)
  assert.match(w.tool('--delete', path, '--sha256', sum, '--groups', 'github').stdout, /source\.ts: it touches a closed place/)
  assert.equal(existsSync(good.path), true)
})

// Bug: a worktree goes with work in it that nobody else has: a new file, a commit, or something in its node_modules.
test('a leftover worktree goes only when everything in it is accounted for', async (t) => {
  const w = world(), audit = 'what somebody found', nm = (at, notes = audit) => { w.put(join(at, 'node_modules/three/three.js'), 'three'); w.put(join(at, 'node_modules/.vitest-cache/abc'), at); w.put(join(at, 'node_modules/.audit/notes.txt'), notes) }
  const tree = (name, notes) => { const path = join(w.rt, 'trees', name); w.git('worktree', 'add', '-q', '--detach', path); nm(path, notes); return path }, say = { said: 'nobody needs it' }
  nm(w.repo); w.put(join(w.repo, 'second.ts'), '2'); w.git('add', '.'); w.git('commit', '-qm', 'two'); w.git('push', '-q', 'origin', 'main')
  const [clean, work, locked, late, own, moved, past, stood, film, shut, during, after, hidden, grown, patched] = ['clean', 'work', 'locked', 'late', 'own', 'moved', 'past', 'stood', 'film', 'shut', 'during', 'after', 'hidden', 'grown', 'patched'].map((n) => tree(n, n === 'own' ? 'other notes' : audit)); for (const p of [clean, during]) rmSync(join(p, 'source.ts'))
  w.put(join(work, 'idea.ts'), 'x'); w.git('worktree', 'lock', locked); w.put(join(film, 'node_modules/.cache/take.wav'), 'a take'); chmodSync(w.put(join(shut, 'node_modules/.cache/take.wav'), 'a take'), 0); w.put(join(moved, 'node_modules/three/three.js'), 'three, changed by hand')
  const on = (at, ...a) => execFileSync('git', ['-C', at, ...a], { env: w.env, stdio: 'ignore' }); w.put(join(past, 'idea.ts'), 'x'); on(past, 'add', '.'); on(past, 'commit', '-qm', 'an idea'); on(past, 'reset', '-q', '--hard', 'HEAD~1')
  on(hidden, 'update-index', '--assume-unchanged', 'source.ts'); w.put(join(hidden, 'source.ts'), 'changed, and git does not say so')
  const holder = spawn(process.execPath, ['-e', "console.log('here'); setInterval(() => {}, 1000)"], { cwd: stood }); t.after(() => holder.kill()); await new Promise((done) => holder.stdout.once('data', done))
  writeFileSync(join(w.repo, 'source.ts'), 'export const source = 2\n'); w.git('commit', '-qam', 'not pushed'); const ahead = tree('ahead')
  const { r, plan, path, sum } = w.list({ go: [clean, work, locked, late, own, moved, past, stood, film, shut, during, after, hidden, grown, patched, ahead].map((p) => ({ path: p, worktree: true, word: say })) })
  assert.deepEqual(plan.worktrees.map((x) => x.path), [clean, late, moved, during, after, grown, patched])
  const why = Object.fromEntries(plan.stays.map((x) => [x.path.split('/').at(-1), x.why]))
  for (const [name, text] of [['work', /holds work: 1 .*idea\.ts/], ['locked', /it is locked/], ['own', /node_modules holds \.audit, 1 files of it nowhere else/], ['film', /node_modules holds \.cache, 1 files of it nowhere else/], ['shut', /node_modules holds \.cache, 1 files of it nowhere else/], ['hidden', /git does not look at 1 files of it: source\.ts/], ['past', /a commit of it is not on GitHub/], ['ahead', /a commit of it is not on GitHub/], ['stood', /stands in it/]]) assert.match(why[name], text)
  assert.match(r.stdout, /node_modules\/\.audit: the main checkout has the same/); assert.match(r.stdout, /node_modules\/\.vitest-cache: a cache/)
  assert.deepEqual([...r.stdout.matchAll(/1 packages of the lock file, (\d) files of them not as/g)].map((m) => m[1]), ['0', '0', '1', '0', '0', '0', '0'])
  w.put(join(late, 'idea.ts'), 'x'); on(moved, 'checkout', '-q', 'HEAD~1')
  w.put(join(patched, 'node_modules/three/three.js'), 'three, changed by hand')
  // Somebody writes into three of them while the tool is at work: right after git was asked about it for the first time or the second, and right before git removes it.
  const git = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  chmodSync(w.put(join(w.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"worktree remove"*"${after}") echo x > "${after}/idea.ts";; esac\n"${git}" "$@"; rc=$?\ncase "$*" in *"${during}"*" status "*|*"${during} status "*) echo x > "${during}/idea.ts";; *"${grown} status "*) [ -e "${w.root}/asked" ] && echo x > "${grown}/node_modules/.vitest-cache/take.wav"; echo > "${w.root}/asked";; esac\nexit $rc\n`), 0o755)
  const d = w.tool('--delete', path, '--sha256', sum, '--groups', 'word')
  assert.match(d.stdout, /late: it holds work/); assert.match(d.stdout, /moved: it is at another commit/); assert.match(d.stdout, /during: it holds work: 1 .*idea\.ts/); assert.match(d.stdout, /after: .*contains modified or untracked files/)
  assert.match(d.stdout, /grown: somebody changed its node_modules/); assert.match(d.stdout, /patched: 1 files of its packages are not as in the main checkout, the plan says 0/); assert.match(d.stdout, /clean, with 0 package files/)
  assert.deepEqual([clean, work, locked, late, own, moved, past, stood, film, shut, during, after, hidden, grown, patched, ahead].map((p) => existsSync(p)), [false, ...Array(15).fill(true)])
  assert.equal(w.git('worktree', 'list').includes(clean), false)
  const [line] = w.gone(); assert.deepEqual([line.worktree, line.parts.find((x) => x.name === '.audit').copies[0].here], [w.git('rev-parse', 'HEAD~1'), join(w.repo, 'node_modules/.audit/notes.txt')])
})

// Bug: the list of open files stops halfway, and every file after that counts as closed.
test('half a list of open files is no list', () => {
  const w = world(), fake = (name, does) => { const path = w.put(join(w.root, name), `#!/bin/sh\n${does}\n`); chmodSync(path, 0o755); return path }, some = `echo p1; echo n${w.lane}/a`
  const open = openNow(w.rt, fake('whole', `${some}; echo p${process.pid}`)); assert.deepEqual([open.has(`${w.lane}/a`), open.has(`${w.lane}/b`), open.under(w.lane), open.under(`${w.lane}/b`)], [true, false, true, false])
  assert.throws(() => openNow(w.rt, fake('short', some)), /not whole/)
  assert.throws(() => openNow(w.rt, fake('killed', `${some}; echo p${process.pid}; kill -TERM $$`)), /SIGTERM/)
  assert.throws(() => openNow(w.rt, join(w.root, 'none')), /ENOENT/)
})

// Bug: the rule of the drop folder promises the identical file, and lets one go for another archive of the same files.
test('a file listed for its twin on Nexus wants the very same file there', async (t) => {
  const w = world(), files = { 'a.txt': 'one', 'b.txt': 'two' }, [path] = [w.tar('mine.tgz', files)], path0 = process.env.PATH
  w.nexus('bundles/other.tgz', readFileSync(w.tar('other.tgz', { 'b.txt': 'two', 'a.txt': 'one' })))
  process.env.PATH = w.env.PATH; t.after(() => { process.env.PATH = path0 })
  const row = { ...walk(path).files[0], sha256: (await contents({ whole: [path] })).get(path).sha256, at: [{ path: 'bundles/other.tgz', sha256: (await contents({ whole: [join(w.home, 'bundles/other.tgz')] })).get(join(w.home, 'bundles/other.tgz')).sha256 }] }, go = (more) => letGo([{ ...row, ...more }], { guards: () => guardsOf(w.repo), groups: ['nexus'], by: 'thread-of-mine' })
  // Bug: a name from a plan is run as a command on Nexus.
  assert.match((await go({ at: [{ ...row.at[0], path: 'bundles/a$(touch owned).tgz' }] })).stays[0].why, /does not promise .*: it cannot keep a file of that name/); assert.equal(existsSync(join(w.home, 'owned')), false)
  assert.deepEqual((await go({ twin: true })).stays.map((x) => x.why), ['its other copy is not there now'])
  // Bug: a long run has the queue read the same archive again for every few hundred files.
  for (let i = 0; i < 401; i++) w.file(`many/${i}.txt`, 'one')
  const many = walk(join(w.lane, 'many')).files.map((f) => ({ ...f, sha256: createHash('sha256').update('one').digest('hex'), at: row.at })), list = join(w.home, 'mira-queue/keep.jsonl'); rmSync(list)
  assert.deepEqual([(await letGo(many, { guards: () => guardsOf(w.repo), groups: ['nexus'], by: 'thread-of-mine' })).gone.length, readFileSync(list, 'utf8').trim().split('\n').length], [401, 1])
  // Listed for a copy on Nexus, but by now GitHub has it: then no thread keeps anything for it.
  const pub = w.file('public.txt', 'one'), github = new Set([(await contents({ whole: [pub] })).get(pub).blob])
  await letGo([{ ...many[0], ...walk(pub).files[0] }], { guards: () => guardsOf(w.repo), groups: ['github', 'nexus'], github, by: 'thread-of-mine' })
  assert.deepEqual([w.gone().at(-1).path, w.gone().at(-1).proof, w.gone().at(-1).keptFor], [pub, 'github', undefined])
  assert.deepEqual([existsSync(path), (await go({})).gone.length, existsSync(path)], [true, 1, false])
})
