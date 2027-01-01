// The one way a disk tool deletes a file here (#1063): only when its content is somewhere else, seen by
// checksum right before it goes. A name, a size or a date is never proof. A file without proof stays.
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, unlinkSync, writeSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { placesToSkip, run, SSH } from './lost-work.mjs'

const READER = readFileSync(new URL('./contents.py', import.meta.url))
const READ = 'import sys;exec(sys.stdin.buffer.read(int(sys.stdin.buffer.readline())))' // the reader's length, the reader, the question
const PYTHON = '/usr/bin/python3' // the system's own: another one in the PATH may be a wrapper that prints

/** What the reader found, by path: { size, sha256, blob, members, trouble }. `question` is described in contents.py. */
export async function contents(question, { nexus = false } = {}) {
  const input = Buffer.concat([Buffer.from(`${READER.length}\n`), READER, Buffer.from(JSON.stringify(question))])
  const r = await (nexus ? run('ssh', [...SSH, `nice -n 10 ${PYTHON} -I -c '${READ}'`], { input, limitMs: 900_000 }) : run(PYTHON, ['-I', '-c', READ], { input, limitMs: 900_000 }))
  if (r.code) throw new Error(`${nexus ? 'Nexus' : 'this Mac'} could not read the files: ${r.err.split('\n').at(-1) || `ended ${r.code}`}`)
  return new Map(r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).map(([path, size, sha256, blob, members, trouble]) => [path, { size, sha256, blob, trouble, members: members?.map(([name, bytes, sum, id]) => ({ name, size: bytes, sha256: sum, blob: id })) }]))
}

/** What GitHub has now: `ids`, every commit and file content that a branch or tag leads to, and `main`, those of main and the tags. */
export async function onGitHub(main) {
  const git = async (what, args, input) => { const r = await run('git', ['-C', main, ...args], { input, limitMs: 300_000 }); if (r.code) throw new Error(`${what}: ${r.err.split('\n')[0]}`); return r.out.split('\n').filter(Boolean) }
  const tips = (await git('GitHub could not be asked', ['ls-remote', 'origin', 'refs/heads/*', 'refs/tags/*'])).map((l) => l.split('\t'))
  const here = new Set((await git('git could not look', ['cat-file', '--batch-check=%(objectname) %(objecttype)'], tips.map((t) => t[0]).join('\n') + '\n')).filter((l) => / (commit|tag)$/.test(l)).map((l) => l.split(' ')[0]))
  const [ids, lasting] = await Promise.all([tips, tips.filter(([, ref]) => ref === 'refs/heads/main' || ref.startsWith('refs/tags/'))].map((l) => l.map((t) => t[0]).filter((id) => here.has(id)))
    .map((l) => (l.length ? git('git could not list', ['rev-list', '--objects', '--no-object-names', '--stdin'], l.join('\n') + '\n') : [])))
  return { ids: new Set(ids), main: new Set(lasting) }
}

/**
 * The files on Nexus that nothing there clears: loose ones, never a folder. The queue tidies the folders in mira-out,
 * unpacked builds are taken away (packed ones are not), and bundles/queue-turn holds the homes of a test (its lead,
 * 24 December 2026). Only names that the queue can keep are among them (nexus_keep.py, #1066), because a file here goes only
 * when keep() has the queue's promise for the other one: the disk there is cleaned too.
 */
export const lasting = (path) => /^(bundles\/\w[\w.~+-]*|mira-builds\/\w[\w.~+-]*\.tgz|mira-queue\/results\/\d{4}-\d{6}-[a-z]+-[0-9a-z~]+\.(tgz|txt))$/.test(path)
const isResult = (path) => path.startsWith('mira-queue/results/')
export const ROOTS = ['bundles', 'mira-queue/results', 'mira-builds'] // where those lie, in our home folder

/** The groups, best proof first. `word` is no copy at all: a lane says that it can make this part again. */
export const GROUPS = ['empty', 'github', 'nexus', 'word', 'here']
const rank = (p) => GROUPS.indexOf(p.group)
export const isArchive = (path) => /\.(tar|tgz|tar\.gz)$/.test(path)

/** By checksum, where a reading has each content: { path, sha256 } of the file that is it or holds it. `only` says which files count. A result of the queue comes first: its name belongs to one job, while anybody can write another file over a bundle or a build. */
export function shelf(read, only = () => true) {
  const by = new Map()
  for (const [path, f] of [...read].sort(([a], [b]) => isResult(b) - isResult(a))) if (f.sha256 && only(path, f)) for (const c of [f, ...(f.members ?? [])]) if (c.size && !by.has(c.sha256)) by.set(c.sha256, { path, sha256: f.sha256 })
  return by
}

/**
 * Whether a path is git data, which may hold commits that nobody pushed: a pack, a bundle, anything under a name that
 * ends in .git, and anything under a folder laid out like a repository, whatever its name. `there` says what exists.
 */
export function gitData(path, there) {
  if (/\.(pack|idx|bundle)$/.test(path) || path.split('/').some((part) => part.endsWith('.git'))) return true
  for (let at = path; ;) { const up = dirname(at); if (there(join(up, 'HEAD')) && there(join(up, 'objects'))) return true; if (up === at || up === '.') return false; at = up }
}

/**
 * Every way to have the content of one file again, best first: { group, at: [places], members }. An archive also counts
 * when each file in it is somewhere: its group is then that of its weakest member, and `members` says it for each.
 * `word` is { said, only: [names] }: what lies under those names the lane can make again; `name` is what the file is
 * called there and `path` where it is. It never covers git data, and an archive goes by it only when everything else in
 * it has a copy. The HEAD of a repository has no proof at all while its objects are there: without it nobody would know
 * them for what they are.
 */
export function proofs(f, { nexus = new Map(), github = new Set(), here = new Map(), word = null, name = '', path = name }) {
  if (!f.sha256 || (basename(path) === 'HEAD' && existsSync(join(dirname(path), 'objects')))) return []
  const may = word && !gitData(path, existsSync), made = (n) => may && word.only.some((o) => !o || `${n}/`.startsWith(`${o.replace(/\/$/, '')}/`))
  const ways = (c) => [!c.size && ['empty'], github.has(c.blob) && ['github'], nexus.has(c.sha256) && ['nexus', nexus.get(c.sha256)], here.has(c.sha256) && ['here', here.get(c.sha256)]].filter(Boolean).map(([group, at]) => ({ group, at: at ? [at] : [] }))
  const all = ways(f)
  if (f.members?.length) {
    const plain = (n) => join('.', n), inIt = new Set(); if (word) for (const m of f.members) for (let at = plain(m.name); at !== '.' && at !== '/'; at = dirname(at)) inIt.add(at)
    const each = f.members.map((m) => ways(m)[0] ?? (made(plain(m.name)) && !isArchive(m.name) && !gitData(plain(m.name), (p) => inIt.has(p)) ? { group: 'word', at: [] } : null))
    if (each.every(Boolean)) all.push({ group: GROUPS[Math.max(...each.map(rank))], at: [...new Map(each.flatMap((p) => p.at).map((a) => [a.path, a])).values()], members: f.members.map((m, i) => ({ ...m, proof: each[i].group, at: each[i].at[0]?.path })) })
  } else if (!isArchive(name) && made(name)) all.push({ group: 'word', at: [] })
  return all.sort((a, b) => rank(a) - rank(b))
}

/** Why no tool may touch this path, or null. `root` is .runtime, `closed` places nobody opens, `worktrees` other than the main checkout. */
export function refuse(path, { root, closed = new Set(), worktrees = new Set() }) {
  const touches = (places) => { for (let p = path; p !== root; p = dirname(p)) if (places.has(p)) return true; return lstatSync(path).isDirectory() && [...places].some((p) => p.startsWith(`${path}/`)) }
  if (!isAbsolute(path) || resolve(path) !== path) return 'it is not a whole, plain path'
  if (!path.startsWith(`${root}/`)) return `it is not inside ${root}`
  if (path.split('/').some((part) => part.startsWith('mira-rescue'))) return 'it is part of the rescue copies'
  try { if (realpathSync.native(path) !== path) return 'a link or another spelling is part of the path' } catch { return 'it is not there' }
  if (touches(closed)) return 'it touches a closed place'
  if (touches(worktrees)) return 'it touches a git worktree'
  return null
}

/** What no tool may touch, as it is now: the closed places, `keep`, and every git worktree but the main checkout. */
export async function guardsOf(main, keep = []) {
  const root = realpathSync.native(join(main, '.runtime')), r = await run('git', ['-C', main, 'worktree', 'list', '--porcelain'])
  if (r.code) throw new Error('git could not list the worktrees')
  const spelled = (path) => { try { return realpathSync.native(path) } catch { return path } } // as the disk has it: git keeps what was typed
  const trees = r.out.split('\n\n').filter(Boolean).map((b) => ({ path: spelled(/^worktree (.+)$/m.exec(b)[1]), head: /^HEAD (.+)$/m.exec(b)?.[1], locked: /^locked/m.test(b) }))
  return { root, closed: new Set([...placesToSkip(join(root, 'ledger', 'local-rescue.json')), join(root, 'ledger'), dirname(gone(root)), ...keep]), worktrees: new Set(trees.slice(1).map((t) => t.path)), trees }
}

/** A path as lsof writes it in the C locale: only plain characters, `\n` for a new line, `^G` for a bell, `\xc3\xa9` for an e with an accent. */
export const asListed = (path) => (/^[ -[\]-~]*$/.test(path) ? path : [...Buffer.from(path)].map((b) => ({ 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r', 92: '\\\\' })[b] ?? (b < 32 ? `^${String.fromCharCode(b + 64)}` : b < 127 ? String.fromCharCode(b) : `\\x${b.toString(16)}`)).join(''))

/** What some program has open or stands in now: `has(path)`, and `under(path)` for anything in it too. Without a whole answer nothing may go. */
export function openNow(root, lsof = '/usr/sbin/lsof') {
  const r = spawnSync(lsof, ['-n', '-P', '-w', '-Fpn'], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 120_000, env: { ...process.env, LC_ALL: 'C' } })
  const lines = (r.stdout ?? '').split('\n')
  if (r.error || r.signal || !lines.includes(`p${process.pid}`)) throw new Error(`it is not known which files are open: ${r.error?.message ?? r.signal ?? 'the list is not whole'}`)
  const top = asListed(root), open = new Set(lines.filter((l) => l === `n${top}` || l.startsWith(`n${top}/`)).map((l) => l.slice(1))), has = (path) => open.has(asListed(path))
  return { has, under: (path) => has(path) || [...open].some((f) => f.startsWith(`${asListed(path)}/`)) }
}

/**
 * Writes down what is about to go, before it goes: with this line it can be had again. `git cat-file blob <blob>` gives
 * back what GitHub proves, `nexus` names each file there that is now the last one, with its checksum, and `members` says
 * the same for each file of an archive. `keptFor` is the thread that alone can release those on Nexus. One list for every tool: what it names on Nexus must not be cleared there.
 */
export const gone = (root) => join(root, 'disk-clean', 'gone.jsonl')
export function writeDown(root, row) {
  mkdirSync(join(root, 'disk-clean'), { recursive: true, mode: 0o700 })
  const file = openSync(gone(root), 'a+', 0o600), last = Buffer.from('\n')
  try {
    const { size } = fstatSync(file); if (size) readSync(file, last, 0, 1, size - 1) // a run that was cut off may have left half a line
    const line = Buffer.from(`${last[0] === 10 ? '' : '\n'}${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`)
    for (let done = 0; done < line.length;) done += writeSync(file, line, done)
    fsyncSync(file)
  } finally { closeSync(file) }
}

/**
 * Asks the queue on Nexus to keep these files, for the thread `by`, and puts what it said of each into `said`, by
 * `<path>=<sha256>`: '' is its promise, anything else why there is none. Asks once for each. A promise is the command ending
 * 0 for that very file. It holds against clearing, not against somebody who writes over the file, so the file is read after
 * it. Only that thread can release it, and nothing here does.
 */
export async function keep(places, by, said = new Map()) {
  const asked = [...new Set(places.filter((a) => lasting(a.path) && /^[0-9a-f]{64}$/.test(a.sha256)).map((a) => `${a.path}=${a.sha256}`))].filter((a) => !said.has(a)) // nothing else reaches the shell there
  if (!asked.length) return said
  if (!/^[0-9a-z][\w-]{7,}$/i.test(by ?? '')) throw new Error('--by <thread id> must say for whom Nexus keeps the other copies')
  const r = await run('ssh', [...SSH, `for f in ${asked.join(' ')}; do if no=$(python3 mira-runner/nexus-queue.py keep --by ${by} "\${f#mira-queue/results/}" -- "the copy of files deleted on the Mac, #1063" 2>&1 > /dev/null); then echo "KEPT $f"; else printf 'NOT %s %s\\n' "$f" "$(printf %s "$no" | tr '\\n' ' ' | cut -c1-300)"; fi; done; echo END`], { limitMs: 900_000 })
  if (r.code || !r.out.endsWith('END\n')) throw new Error(`Nexus could not be asked to keep the other copies: ${r.err.split('\n').at(-1) || `ended ${r.code}`}`)
  const lines = r.out.split('\n')
  for (const a of asked) said.set(a, lines.includes(`KEPT ${a}`) ? '' : lines.find((l) => l.startsWith(`NOT ${a} `))?.slice(a.length + 5) || 'it gave no reason')
  return said
}

/**
 * Deletes files of a list, a few at a time: reads them and the places that prove them once more, and lets go only of
 * one that is still the listed file with a proof in `groups`. A row is { path, size, mtimeMs, ctimeMs, ino, sha256, group, at }
 * and maybe { word, name } or { twin }: then Nexus must have the very same file, not only what is in it. `guards` gives
 * what is closed at that moment. A file on Nexus counts only when the queue keeps it for the thread `by`, and it is read after that. Returns { gone, stays: [{ path, why }] }.
 */
export async function letGo(rows, { guards, groups, github, by, say = () => {} }) {
  const went = [], stays = [], said = new Map(), promise = (a) => (isAbsolute(a.path) ? '' : said.get(`${a.path}=${a.sha256}`) ?? 'it cannot keep a file of that name')
  for (let i = 0; i < rows.length;) {
    const some = [], now = await guards(), open = openNow(now.root)
    for (let bytes = 0; i < rows.length && some.length < 400 && (!some.length || bytes + rows[i].size < 500e6); i++) { some.push(rows[i]); bytes += rows[i].size }
    const allowed = some.filter((f) => { const why = refuse(f.path, now) ?? (open.has(f.path) ? 'a program has it open' : null); if (why) stays.push({ path: f.path, why }); return !why })
    if (!allowed.length) continue
    const places = [...new Set(allowed.flatMap((f) => f.at.map((a) => a.path)))], there = places.filter((p) => !isAbsolute(p)), beside = places.filter((p) => isAbsolute(p))
    const mine = await contents({ whole: allowed.map((f) => f.path), open: true })
    await keep(allowed.flatMap((f) => f.at), by, said)
    const here = shelf(beside.length ? await contents({ whole: beside, open: true }) : new Map()), nexus = shelf(there.length ? await contents({ whole: there, open: true }, { nexus: true }) : new Map(), (path, f) => promise({ path, sha256: f.sha256 }) === '')
    for (const f of allowed) {
      const is = mine.get(f.path), s = lstatSync(f.path, { throwIfNoEntry: false })
      const same = is && s?.isFile() && !refuse(f.path, now) && is.sha256 === f.sha256 && ['size', 'mtimeMs', 'ctimeMs', 'ino'].every((k) => s[k] === f[k])
      const proof = same && proofs(f.twin ? { ...is, members: null } : is, { nexus, github, here, word: f.word, name: f.name, path: f.path }).find((p) => groups.includes(p.group))
      if (!proof) { stays.push({ path: f.path, why: !same ? 'it is not the file that was listed' : f.at.some(promise) ? `the queue on Nexus does not promise to keep its other copy: ${promise(f.at.find(promise))}` : 'its other copy is not there now' }); continue }
      writeDown(now.root, { path: f.path, size: f.size, mode: (s.mode & 0o7777).toString(8), changed: s.mtime.toISOString(), sha256: is.sha256, blob: is.blob, proof: proof.group, nexus: proof.at.filter((a) => !isAbsolute(a.path)), here: proof.at.filter((a) => isAbsolute(a.path)), said: proof.group === 'word' ? f.word.said : undefined, members: proof.members, keptFor: proof.at.some((a) => !isAbsolute(a.path)) ? by : undefined })
      unlinkSync(f.path)
      went.push(f)
    }
    say(`${went.length} files, ${(went.reduce((n, f) => n + f.size, 0) / 1e9).toFixed(2)} GB gone, ${rows.length - i} still to look at`)
  }
  return { gone: went, stays }
}

/** Every plain file under a path, and what else lies there. Follows no link. */
export function walk(path) {
  const s = lstatSync(path)
  if (s.isFile()) return { files: [{ path, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino }], others: [] }
  if (!s.isDirectory()) return { files: [], others: [path] }
  const all = readdirSync(path).map((name) => walk(join(path, name)))
  return { files: all.flatMap((a) => a.files), others: all.flatMap((a) => a.others) }
}