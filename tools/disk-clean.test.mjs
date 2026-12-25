import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const TOOL = fileURLToPath(new URL('./disk-clean.mjs', import.meta.url))
const roots = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** A repository with a GitHub, a home folder on Nexus, and a .runtime with one lane's folder, all in a new place. */
function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'clean-'))), repo = join(root, 'repo'), home = join(root, 'home'), bin = join(root, 'bin'), rt = join(repo, '.runtime'), lane = join(rt, 'lane')
  roots.push(root)
  const put = (path, data) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data); return path }
  for (const d of ['bundles', 'mira-queue/results', 'mira-out']) mkdirSync(join(home, d), { recursive: true })
  put(join(bin, 'ssh'), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\n[ -e "${root}/asleep" ] && { echo "no route" >&2; exit 255; }\ncd "${home}" && exec sh -c "$*"\n`)
  chmodSync(join(bin, 'ssh'), 0o755)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', PATH: `${bin}${delimiter}${process.env.PATH}` }
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'origin.git')], { env })
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env }); git('remote', 'add', 'origin', join(root, 'origin.git'))
  put(join(repo, '.gitignore'), '.runtime\nnode_modules\n'); put(join(repo, 'source.ts'), 'export const source = 1\n'); git('add', '.'); git('commit', '-qm', 'one'); git('push', '-q', 'origin', 'main')
  put(join(rt, 'ledger/local-rescue-skip.txt'), '# nothing\n'); put(join(rt, 'kept/film.mp4'), randomBytes(500)); mkdirSync(lane)
  const file = (name, data = randomBytes(900)) => put(join(lane, name), data), nexus = (name, data) => put(join(home, name), data)
  const tar = (name, files, flags = '-czf') => { const from = mkdtempSync(join(root, 'tar-')); for (const [n, d] of Object.entries(files)) put(join(from, n), d); execFileSync('tar', [flags, join(lane, name), '-C', from, ...Object.keys(files)], { env: { ...env, COPYFILE_DISABLE: '1' } }); return join(lane, name) }
  const tool = (...a) => spawnSync(process.execPath, [TOOL, ...a], { cwd: repo, env, encoding: 'utf8' })
  let n = 0
  const list = (order) => {
    const asked = put(join(root, `order-${++n}.json`), JSON.stringify({ keep: [join(rt, 'kept')], ...order })), path = join(root, `plan-${n}.json`), r = tool('--order', asked, '--plan', path)
    return { r, path, plan: existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null, sum: /checksum is (\w{64})/.exec(r.stdout)?.[1] }
  }
  const names = (l) => l.map((f) => f.path.slice(lane.length + 1)).sort(), left = () => readdirSync(lane, { recursive: true }).sort()
  return { root, repo, home, rt, lane, env, git, put, file, nexus, tar, tool, list, names, left }
}

// Bug: a file is deleted that exists nowhere else: one with only the size or the name of another, one whose
// commit was never pushed, an archive with one file of its own, or a copy that has changed since the list.
test('lists every file with its proof, and lets go only of the proven ones of the groups that were named', async (t) => {
  const w = world(), film = randomBytes(150_000), note = randomBytes(700), pair = randomBytes(800)
  w.file('results/renamed.mp4', film); w.nexus('mira-out/deep/other name.mp4', film)
  w.file('same-size.bin', randomBytes(150_000)); w.file('note.txt', note); w.nexus('named/note.txt', note)
  w.file('source.ts', 'export const source = 1\n'); w.file('alone.png')
  w.put(join(w.repo, 'draft.ts'), 'export const draft = 1\n'); w.git('add', '.'); w.git('commit', '-qm', 'not pushed'); w.file('draft.ts', 'export const draft = 1\n')
  w.tar('tree.tgz', { 'a/source.ts': 'export const source = 1\n', 'b.txt': note }); w.tar('mixed.tgz', { 'source.ts': 'export const source = 1\n', 'own.txt': 'only here' })
  w.put(join(w.rt, 'beside/x.png'), pair); w.tar('pair.tar', { 'x.png': pair }, '-cf'); w.file('empty/mark', ''); w.file('takes/build.js'); w.file('takes/again.js')
  symlinkSync(join(w.rt, 'kept/film.mp4'), join(w.lane, 'link.mp4'))
  w.file('changed.txt', note); w.file('held.txt', note); const lost = randomBytes(150_000); w.file('lost.tgz', lost); w.nexus('bundles/lost.tgz', lost)
  const day = new Date('2026-12-01T00:00:00Z'), again = (name) => { writeFileSync(join(w.lane, name), randomBytes(statSync(join(w.lane, name)).size)); utimesSync(join(w.lane, name), day, day) }
  for (const f of ['changed.txt', 'takes/again.js']) utimesSync(join(w.lane, f), day, day)
  const before = w.left()
  const { r, path, plan, sum } = w.list({ go: [{ path: w.lane, who: 'a lane', there: ['named/note.txt'], beside: [join(w.rt, 'beside')] }] })
  assert.deepEqual([r.status, r.stderr], [0, ''])
  const of = (g) => w.names(plan.go.filter((f) => f.group === g))
  assert.deepEqual([of('empty'), of('nexus'), of('github'), of('here')], [['empty/mark'], ['changed.txt', 'held.txt', 'lost.tgz', 'note.txt', 'results/renamed.mp4'], ['source.ts', 'tree.tgz'], ['pair.tar']])
  assert.deepEqual(w.names(plan.stays), ['alone.png', 'draft.ts', 'link.mp4', 'mixed.tgz', 'same-size.bin', 'takes/again.js', 'takes/build.js'])
  assert.match(r.stdout, /mixed\.tgz: 1 of the 2 files in it are nowhere else/)
  assert.deepEqual(w.left(), before)

  // A second plan, for what a lane can make again. Then the world moves on before the word comes.
  const word = w.list({ go: [{ path: join(w.lane, 'takes'), word: 'a build of this commit' }] })
  assert.deepEqual(word.plan.go.map((f) => f.group), ['word', 'word'])
  again('changed.txt'); again('takes/again.js') // another content with the same size and date
  w.nexus('bundles/lost.tgz', randomBytes(150_000)); w.file('new.txt', note)
  const holder = spawn(process.execPath, ['-e', `require('fs').openSync(${JSON.stringify(join(w.lane, 'held.txt'))}); console.log('open'); setInterval(() => {}, 1000)`])
  t.after(() => holder.kill())
  await new Promise((done) => holder.stdout.once('data', done))
  const rest = w.left()
  for (const wrong of [['--sha256', word.sum, '--groups', 'nexus'], ['--sha256', sum], ['--sha256', sum, '--groups', 'nexus,everything'], ['--groups', 'nexus']]) assert.equal(w.tool('--delete', path, ...wrong).status, 1)
  writeFileSync(join(w.root, 'asleep'), ''); assert.match(w.tool('--delete', path, '--sha256', sum, '--groups', 'nexus').stderr, /Nexus could not read the files: no route/); rmSync(join(w.root, 'asleep'))
  assert.deepEqual(w.left(), rest)
  const d = w.tool('--delete', path, '--sha256', sum, '--groups', 'nexus,github')
  assert.deepEqual([d.status, d.stderr], [0, ''])
  assert.deepEqual(w.left(), ['alone.png', 'changed.txt', 'draft.ts', 'held.txt', 'link.mp4', 'lost.tgz', 'mixed.tgz', 'new.txt', 'pair.tar', 'same-size.bin', 'takes', 'takes/again.js', 'takes/build.js'])
  for (const why of [/changed\.txt: it is not the file that was listed/, /held\.txt: a program has it open/, /lost\.tgz: its other copy is not there now/]) assert.match(d.stdout, why)
  const gone = readFileSync(`${path}.gone.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(gone.find((g) => g.path.endsWith('renamed.mp4')).copy, ['mira-out/deep/other name.mp4'])
  assert.equal(w.tool('--delete', word.path, '--sha256', word.sum, '--groups', 'word').status, 0)
  assert.deepEqual(readdirSync(join(w.lane, 'takes')), ['again.js'])
  assert.deepEqual([existsSync(join(w.lane, 'results')), existsSync(join(w.rt, 'kept/film.mp4')), readdirSync(join(w.rt, 'beside'))], [false, true, ['x.png']])

  // Bug: a yes to files that Nexus has takes one that Nexus had when it was listed.
  w.file('source.ts', 'export const source = 1\n'); const copy = w.nexus('named/source.ts', 'export const source = 1\n')
  const last = w.list({ go: [{ path: join(w.lane, 'source.ts'), there: ['named/source.ts'] }] }); rmSync(copy)
  assert.match(w.tool('--delete', last.path, '--sha256', last.sum, '--groups', 'nexus').stdout, /source\.ts: its proof is now only github/)
  assert.equal(existsSync(join(w.lane, 'source.ts')), true)
  assert.match(w.tool('--order', join(w.root, 'order-1.json'), '--plan', path).stderr, /there already/)
  assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), sum)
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
  const all = () => readdirSync(w.rt, { recursive: true }).sort(), before = all(), good = { path: join(w.lane, 'source.ts') }
  for (const [path, why] of [[w.rt, /not inside/], [join(w.repo, 'mine.txt'), /not inside/], ['.runtime/lane', /not a whole/], [`${w.lane}/../kept`, /not a whole/], [`${w.lane}/*`, /not there/], [join(w.rt, 'kept/film.mp4'), /closed place/], [join(w.rt, 'closed/a.txt'), /closed place/], [join(w.rt, 'mira-rescue-1'), /rescue/], [join(w.lane, 'way/film.mp4'), /a link/], [join(tree, 'source.ts'), /git worktree/], [tree, /git worktree/]]) {
    const { r, plan } = w.list({ go: [good, { path, word: 'can go' }] })
    assert.deepEqual([r.status, plan], [1, null], path); assert.match(r.stderr, why)
  }
  for (const [order, why] of [[{ keep: [] }, /must name what is kept/], [{ keep: [join(w.rt, 'kpet')] }, /cannot be kept: it is not there/], [{ go: [{ path: join(w.rt, 'kept') }] }, /closed place/], [{ go: [good, { path: w.lane, beside: [join(w.lane, 'source.ts')] }] }, /closed place/]]) {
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

// Bug: a worktree goes with work in it that nobody else has.
test('a leftover worktree goes only when its commit is on GitHub and nothing in it is new', () => {
  const w = world(), tree = (name) => { const path = join(w.rt, 'trees', name); w.git('worktree', 'add', '-q', '--detach', path); w.put(join(path, 'node_modules/x.js'), 'x'); return path }
  const [clean, work, locked, late] = ['clean', 'work', 'locked', 'late'].map(tree); rmSync(join(clean, 'source.ts'))
  w.put(join(work, 'idea.ts'), 'x'); w.git('worktree', 'lock', locked)
  writeFileSync(join(w.repo, 'source.ts'), 'export const source = 2\n'); w.git('commit', '-qam', 'not pushed'); const ahead = tree('ahead')
  const { plan, path, sum } = w.list({ go: [clean, work, locked, late, ahead].map((p) => ({ path: p, worktree: true, word: 'nobody needs it' })) })
  assert.deepEqual(plan.worktrees.map((t) => t.path), [clean, late])
  assert.deepEqual(plan.stays.map((s) => s.why), ['it holds work: 1 changed or new files', 'it is locked', 'its commit is not on GitHub'])
  w.put(join(late, 'idea.ts'), 'x')
  assert.match(w.tool('--delete', path, '--sha256', sum, '--groups', 'word').stdout, /late: it holds work/)
  assert.deepEqual([clean, work, locked, late, ahead].map(existsSync), [false, true, true, true, true])
  assert.equal(w.git('worktree', 'list').includes(clean), false)
})
