import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { QUEUE } from './lib/fake-queue.mjs'

const TOOL = fileURLToPath(new URL('./nexus-drop-list.mjs', import.meta.url))
const root = realpathSync(mkdtempSync(join(tmpdir(), 'drop-')))
after(() => rmSync(root, { recursive: true, force: true }))

// Bug: a list to delete by names a file that exists nowhere else: one that only has the size or the name of
// a file on Nexus, a bundle with a commit GitHub lacks, one still in use, or somebody's unpacked folder.
test('only an old archive or bundle that Nexus really has is held twice, and only --delete lets it go', () => {
  const repo = join(root, 'repo'), nexus = join(root, 'home'), bin = join(root, 'bin'), drop = join(repo, '.runtime/nexus')
  for (const d of [join(drop, 'results/unpacked'), join(nexus, 'bundles/out'), join(nexus, 'mira-builds'), join(nexus, 'mira-queue/results'), join(nexus, 'mira-runner'), bin]) mkdirSync(d, { recursive: true })
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\nshift\n[ -e "${root}/asleep" ] && { echo "no route" >&2; exit 255; }\ncd "${nexus}" && exec sh -c "$*"\n`)
  chmodSync(join(bin, 'ssh'), 0o755); writeFileSync(join(nexus, 'mira-runner/nexus-queue.py'), QUEUE)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', PATH: `${bin}${delimiter}${process.env.PATH}` }
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'origin.git')], { env })
  git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', join(root, 'origin.git'))
  const noise = (seed) => Buffer.from(Array.from({ length: 150_000 }, (_, i) => (i * i * seed + (i >> 3) * 31 + seed) % 251)), hours = (path, n) => { const at = new Date(Date.now() - n * 3_600_000); utimesSync(path, at, at) }
  const here = (name, seed, age, there, seedThere = seed) => {
    writeFileSync(join(drop, name), noise(seed)); hours(join(drop, name), age)
    if (there) writeFileSync(join(nexus, there), noise(seedThere))
  }
  here('results/renamed.tgz', 3, 99, 'mira-queue/results/1224-000001-capture-a.tgz')
  here('results/by-hand.tgz', 23, 99, 'mira-queue/results/a b$(touch owned).tgz') // no result of the queue's, so it cannot be kept, and its name never reaches a shell
  here('results/same-size.tgz', 7, 99, 'mira-queue/results/same-size.tgz', 9)
  here('only.tar', 11, 99, null)
  here('in-a-folder.tar', 19, 99, 'bundles/out/in-a-folder.tar') // somebody clears those
  here('picture.png', 17, 99, 'mira-queue/results/picture.png')
  writeFileSync(join(drop, 'note.sh'), 'x\n'); hours(join(drop, 'note.sh'), 99)
  writeFileSync(join(drop, 'results/unpacked/frame.png'), noise(13))
  const bundle = (name, age) => {
    writeFileSync(join(repo, 'big.bin'), randomBytes(150_000)); git('add', 'big.bin'); git('commit', '-qm', name)
    git('bundle', 'create', '-q', join(drop, name), 'main'); copyFileSync(join(drop, name), join(nexus, 'bundles', name)); hours(join(drop, name), age)
  }
  bundle('out.bundle', 99); git('push', '-q', 'origin', 'main'); bundle('not-pushed.bundle', 99); bundle('no-such-name', 99)

  const all = () => readdirSync(root, { recursive: true }).filter((f) => !f.startsWith(join('repo', '.git'))).sort(), before = all()
  const tool = (...a) => spawnSync(process.execPath, [TOOL, ...a], { cwd: repo, env, encoding: 'utf8' }), twice = (r) => [...r.stdout.matchAll(/^twice .* GB {2}(.+?) {2}= /gm)].map((m) => m[1]).sort()
  const later = (h, ...a) => tool('--at', new Date(Date.now() + h * 3_600_000).toISOString(), ...a)
  // Bug: a file pulled five minutes ago counted as days old, because the copy kept its date.
  assert.deepEqual([tool(), later(23)].map(twice), [[], []])
  assert.deepEqual([later(25), later(47)].map(twice), [['out.bundle'], ['out.bundle']])
  const r = later(49)
  assert.deepEqual([r.status, r.stderr], [0, ''])
  assert.deepEqual(twice(r), ['out.bundle', 'results/by-hand.tgz', 'results/renamed.tgz'])
  assert.match(r.stdout, /renamed\.tgz {2}= {2}mira-queue\/results\/1224-000001-capture-a\.tgz/)
  for (const line of [/ 3 files .*would let go/, / 0 files .*too new/, / 3 files .*nowhere on Nexus/, / 2 files .*GitHub lacks/, / 1 files .*neither a bundle/, / 1 files .*only counted/, / 1 folders .*unpacked/, /unpacked {2}.* results\/unpacked/]) assert.match(r.stdout, line)

  // Without Nexus nothing is known to be held twice.
  writeFileSync(join(root, 'asleep'), '')
  const alone = later(49)
  assert.deepEqual([alone.status, alone.stdout], [1, ''])
  assert.match(alone.stderr, /PROBLEM {2}Nexus could not read the files: no route/)
  rmSync(join(root, 'asleep'))
  assert.deepEqual(all(), before)

  // Bug: the rule deletes by a pretended time, in another folder, or more than the list names.
  mkdirSync(join(repo, '.runtime/ledger')); writeFileSync(join(repo, '.runtime/ledger/local-rescue-skip.txt'), '#\n')
  assert.deepEqual([later(49, '--delete').status, tool('--delete', '--folder', drop).status, tool('--delete').status], [1, 1, 0]) // nothing is old enough by the real time
  const clock = `data:text/javascript,const now=Date.now;Date.now=()=>now()+${49 * 3_600_000}`
  const run = (...a) => spawnSync(process.execPath, ['--import', clock, TOOL, '--delete', ...a], { cwd: repo, env, encoding: 'utf8' }), kept = join(nexus, 'mira-queue/keep.jsonl')
  const nobody = run(); assert.equal(nobody.status, 1); assert.match(nobody.stderr, /--by <thread id> must say/); assert.deepEqual(all().filter((f) => !/ledger/.test(f)), before)
  const d = run('--by', 'thread-of-mine')
  assert.deepEqual([d.status, d.stderr], [0, ''])
  assert.match(d.stdout, /by-hand\.tgz: the queue on Nexus does not promise/); assert.match(readFileSync(kept, 'utf8'), /^\{"file": "1224-000001-capture-a\.tgz", .*"by": "thread-of-mine"\}\n$/)
  const went = ['out.bundle', 'results/renamed.tgz'].map((f) => join('repo/.runtime/nexus', f))
  assert.deepEqual(all().filter((f) => !/ledger|disk-clean|keep\.jsonl/.test(f)), before.filter((f) => !went.includes(f)))
  assert.match(readFileSync(join(repo, '.runtime/disk-clean/gone.jsonl'), 'utf8'), /renamed\.tgz.*1224-000001-capture-a\.tgz/)
})
