#!/usr/bin/env node
// Clears files under .runtime that somebody has approved, each one only with a proof that its content is
// somewhere else (#1063). It lists first. It deletes only from a plan it wrote before, and only when it is
// given the checksum of that plan, so that a yes to one plan is no yes to another.
//
//   node tools/disk-clean.mjs --order <order.json> --plan <plan.json>
//       reads the approved paths, deletes nothing, and writes down what would go, with its proof, and what stays
//   node tools/disk-clean.mjs --delete <plan.json> --sha256 <its checksum> --groups github,nexus,word,empty --by <thread id>
//       lets go of the files of those groups, each after a new reading of the file and of its other copy. When that is a
//       result of the queue, the queue must first promise that thread to keep it whole
//
// The order is { keep: [paths], go: [{ path, who, there, beside, word, worktree }] }, every path whole:
//   keep      stays whatever else the order says. A path to go that touches one stops everything.
//   there     archives on Nexus to look into. Loose files there with the same content are found without it.
//   beside    folders on this Mac that stay and may hold the same content
//   word      { said, only: [names] }: what its lane said, and the names in the path or archive that it can make again
//   worktree  the path is a git worktree nobody needs. Its commits must be on GitHub, nothing in it may be new, and
//             its node_modules may hold only what the lock file installs, known caches, and copies of the main checkout's
// The groups: `github` a branch or tag has the content, `nexus` a file there that nothing clears has it, `word` a
// lane can make it again, `here` it is only in another folder on this Mac, `empty` there is none. An archive goes
// when everything in it has a proof. A link, an unreadable file and any file without a proof stay.
// What went, and how to have it again, is in .runtime/disk-clean/gone.jsonl: see writeDown() in lib/proof.mjs.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, statfsSync } from 'node:fs'
import { getPriority, setPriority } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mainCheckout, option, run, writeWhole } from './lib/lost-work.mjs'
import { contents, gone as goneList, GROUPS, guardsOf, isArchive, lasting, letGo, onGitHub, openNow, proofs, refuse, ROOTS, shelf, walk, writeDown } from './lib/proof.mjs'

const SMALL = 100 * 1024 // a smaller file on Nexus is only found inside an archive that `there` names
const INSTALLED = ['.bin', '.package-lock.json'], CACHES = ['.vitest-cache', '.vite'] // what npm writes; what is written again when it is missing (.cache is not: lanes keep their own work there)
const gb = (bytes) => `${(bytes / 1e9).toFixed(3)} GB`, total = (l) => l.reduce((n, f) => n + f.size, 0)

/** The same guards without the one worktree that may go itself. */
const but = (guards, path) => ({ ...guards, worktrees: new Set([...guards.worktrees].filter((w) => w !== path)) })

/** What git and the open files say of a worktree that nobody needs: { why } when it stays, or { commit, missing, lock }. */
async function stands(path, main, guards, github, open) {
  const tree = guards.trees.find((t) => t.path === path), git = (...a) => run('git', ['-C', path, ...a], { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, limitMs: 300_000 })
  if (!tree || tree === guards.trees[0]) return { why: 'git does not know it as a worktree' }
  const no = refuse(path, but(guards, path))
  if (no) return { why: no }
  if (tree.locked) return { why: 'it is locked' }
  if (open.under(path)) return { why: 'a program has a file in it open, or stands in it' }
  const [state, past, lock, marks] = await Promise.all([git('status', '--porcelain', '--ignored=matching', '--untracked-files=all'), git('log', '-g', '--format=%H', 'HEAD'), git('show', 'HEAD:package-lock.json'), git('ls-files', '-v')])
  if (state.code || past.code || marks.code) return { why: 'git cannot say what is in it' }
  if ([tree.head, ...past.out.split('\n').filter(Boolean)].some((id) => !github.has(id))) return { why: 'a commit of it is not on GitHub' }
  const hidden = marks.out.split('\n').filter((l) => l && !l.startsWith('H ')) // assume-unchanged and the like: git status would not say when such a file has changed
  if (hidden.length) return { why: `git does not look at ${hidden.length} files of it: ${hidden.slice(0, 3).map((l) => l.slice(2)).join(', ')}` }
  const lines = state.out.split('\n').filter(Boolean), work = lines.filter((l) => !l.startsWith(' D ') && l !== '!! node_modules/')
  if (work.length) return { why: `it holds work: ${work.length} changed or new files, ${work.slice(0, 3).map((l) => l.slice(3)).join(', ')}` }
  return { commit: tree.head, missing: lines.filter((l) => l.startsWith(' D ')).length, lock: lock.code ? {} : JSON.parse(lock.out) }
}

/** One checksum over every file and link in a folder with its size and when it last changed. Opens none. */
const trace = (found) => createHash('sha256').update(JSON.stringify([...found.files.map((f) => [f.path, f.size, f.ctimeMs]), ...found.others].sort())).digest('hex')

/**
 * Looks at such a worktree as a whole: { why }, or { commit, parts, seen }. `parts` says of each name in its node_modules why it
 * may go. Every file of a name that neither the lock file nor the caches know must be read, and the main checkout must
 * have it. For a package it is only counted how many files differ from there: somebody may have changed them by hand.
 * `seen` is the trace of node_modules from before it was read, because git ignores what is done there.
 */
async function worktree(path, main, guards, github, open) {
  const is = await stands(path, main, guards, github, open)
  if (is.why) return is
  const at = join(path, 'node_modules'), seen = existsSync(at) ? trace(walk(at)) : null, theirs = join(main, 'node_modules'), installed = new Set([...INSTALLED, ...Object.keys(is.lock.packages ?? {}).map((k) => k.replace(/^node_modules\//, ''))])
  const names = !existsSync(at) ? [] : readdirSync(at).flatMap((n) => (n.startsWith('@') ? readdirSync(join(at, n)).map((m) => `${n}/${m}`) : [n])), parts = []
  const looks = names.filter((n) => !CACHES.includes(n)), [mine, other] = await Promise.all([at, theirs].map((where) => (looks.length ? contents({ whole: looks.map((n) => join(where, n)) }) : new Map())))
  const link = (p) => { try { return readlinkSync(p) } catch { return null } }
  for (const name of names) {
    const { files, others } = walk(join(at, name)), part = { name, files: files.length, size: total(files), why: installed.has(name) ? 'the lock file installs it' : CACHES.includes(name) ? 'a cache' : 'the main checkout has the same' }
    parts.push(part)
    if (part.why === 'a cache') continue
    const has = shelf([...other].filter(([p]) => p === join(theirs, name) || p.startsWith(`${join(theirs, name)}/`))), read = files.map((f) => [f.path, mine.get(f.path)])
    const alone = read.filter(([, f]) => !f?.sha256 || (f.size && !has.has(f.sha256))).map(([p]) => p)
    if (part.why === 'the lock file installs it') { part.differ = alone.length; continue }
    alone.push(...others.filter((p) => link(p) === null || link(p) !== link(join(theirs, relative(at, p)))))
    if (alone.length) return { why: `its node_modules holds ${name}, ${alone.length} files of it nowhere else: ${alone.slice(0, 3).map((p) => relative(at, p)).join(', ')}`, parts }
    part.copies = read.map(([p, f]) => ({ path: p, size: f.size, sha256: f.sha256, blob: f.blob, here: has.get(f.sha256)?.path }))
  }
  return { commit: is.commit, seen, parts: parts.sort((a, b) => b.size - a.size) }
}

async function makePlan(main, order, file) {
  if (!Array.isArray(order.keep) || !order.keep.length || !order.go?.length) throw new Error('the order must name what is kept and what may go')
  const beside = order.go.flatMap((g) => g.beside ?? []), kept = [...order.keep, ...beside], there = [...new Set(order.go.flatMap((g) => g.there ?? []))]
  const guards = await guardsOf(main, kept)
  for (const path of kept) { const why = refuse(path, { root: guards.root }); if (why) throw new Error(`${path} cannot be kept: ${why}`) }
  for (const g of order.go) {
    const why = refuse(g.path, g.worktree ? but(guards, g.path) : guards) ?? (g.word && !(g.word.said && (g.worktree || g.word.only?.length)) ? 'a word needs what was said and the names it is for' : null)
    if (why) throw new Error(`${g.path} cannot go: ${why}`)
  }
  for (const at of there) if (!lasting(at)) throw new Error(`${at} proves nothing: it may be cleared on Nexus`)
  const plain = order.go.filter((g) => !g.worktree), found = plain.map((g) => walk(g.path)), files = found.flatMap((f) => f.files)
  const [github, mine, kin, read] = await Promise.all([onGitHub(main), contents({ whole: files.map((f) => f.path), open: true }), beside.length ? contents({ whole: beside, open: true }) : new Map(), contents({ whole: there, open: true, roots: ROOTS, sizes: [...new Set(files.map((f) => f.size).filter((n) => n >= SMALL))] }, { nexus: true })])
  for (const at of there) if (read.get(at)?.trouble) console.log(`NOT ON NEXUS  ${at}: ${read.get(at).trouble}`)
  const nexus = shelf(read, lasting), here = shelf(kin), go = [], stays = [], worktrees = [], some = (l) => `${l.slice(0, 5).join(', ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''}`
  let branch = 0
  plain.forEach((g, i) => {
    for (const path of found[i].others) stays.push({ path, size: 0, why: 'it is a link or no plain file' })
    for (const f of found[i].files) {
      const now = mine.get(f.path), word = g.word ?? null, name = relative(g.path, f.path) || f.path.split('/').at(-1), has = { nexus, github: github.ids, here }, proof = now?.size === f.size && proofs(now, { ...has, word, name, path: f.path })[0]
      if (proof) {
        go.push({ ...f, sha256: now.sha256, blob: now.blob, group: proof.group, at: proof.at, ...(proof.group === 'word' && { word, name, onlyByWord: proof.members?.filter((m) => m.proof === 'word').map((m) => m.name) ?? [name] }) })
        if (proof.group === 'github' && (proof.members ?? [now]).some((m) => m.size && !github.main.has(m.blob))) branch++
      } else {
        const alone = now?.members?.filter((m) => !proofs(m, has).length).map((m) => m.name)
        stays.push({ path: f.path, size: f.size, why: now?.trouble ?? (alone?.length ? `${alone.length} of the ${now.members.length} files in it are nowhere else: ${some(alone)}` : 'its content was found nowhere else') })
      }
    }
  })
  const open = openNow(guards.root)
  for (const g of order.go.filter((g) => g.worktree)) {
    const size = total(walk(g.path).files), look = g.word ? await worktree(g.path, main, guards, github.ids, open) : { why: 'no lane has said that it is not needed' }
    if (look.why) stays.push({ path: g.path, size, why: look.why }); else worktrees.push({ path: g.path, size, group: 'word', word: g.word, commit: look.commit, parts: look.parts.map(({ copies, ...part }) => part) })
  }
  writeWhole(file, { made: new Date().toISOString(), keep: kept, folders: plain.map((g) => g.path), go, worktrees, stays })

  for (const g of order.go) {
    const of = (l) => l.filter((f) => f.path === g.path || f.path.startsWith(`${g.path}/`)), by = Map.groupBy([...of(go), ...of(worktrees)], (f) => f.group), left = of(stays)
    console.log(`${g.path}${g.who ? `  (${g.who})` : ''}`)
    for (const group of GROUPS) if (by.has(group)) console.log(`    may go  ${group.padEnd(6)} ${String(by.get(group).length).padStart(6)} files ${gb(total(by.get(group))).padStart(10)}`)
    if (left.length) console.log(`    stays          ${String(left.length).padStart(6)} files ${gb(total(left)).padStart(10)}`)
  }
  for (const f of go.filter((f) => f.group === 'word' && isArchive(f.path))) console.log(`WORD   ${gb(f.size)}  ${f.path}: no copy of ${some(f.onlyByWord)}`)
  for (const w of worktrees) {
    console.log(`WORKTREE  ${w.path} at ${w.commit}`)
    for (const part of w.parts.filter((x) => x.why !== 'the lock file installs it')) console.log(`    ${gb(part.size)} ${String(part.files).padStart(7)} files  node_modules/${part.name}: ${part.why}`)
    const rest = w.parts.filter((x) => x.why === 'the lock file installs it'); console.log(`    ${gb(total(rest))} ${String(rest.reduce((n, x) => n + x.files, 0)).padStart(7)} files  ${rest.length} packages of the lock file, ${rest.reduce((n, x) => n + x.differ, 0)} files of them not as in the main checkout`)
  }
  for (const f of stays.sort((a, b) => b.size - a.size).slice(0, 60)) console.log(`STAYS  ${gb(f.size)}  ${f.path}: ${f.why}`)
  if (stays.length > 60) console.log(`STAYS  ${stays.length - 60} more, all in the plan`)
  for (const group of GROUPS) { const l = [...go, ...worktrees].filter((f) => f.group === group); console.log(`${group.padEnd(6)} ${String(l.length).padStart(6)} files ${gb(total(l)).padStart(10)}`) }
  console.log(`${branch} of the files on GitHub are only on a branch, not on main or a tag. Sizes are the files' own: what a clone or a snapshot shares does not come back as free space.`)
  console.log(`Nothing was deleted. The plan is ${file}\nIts checksum is ${createHash('sha256').update(readFileSync(file)).digest('hex')}`)
}

/** Removes the folders that a deletion has left empty, from the file outwards and no further than `top`. */
function dropEmpty(file, top) {
  for (let at = dirname(file); at === top || at.startsWith(`${top}/`); at = dirname(at)) try { rmdirSync(at) } catch (e) { if (e.code !== 'ENOENT') return }
}

async function carryOut(main, file, sum, groups, by) {
  const text = readFileSync(file)
  if (createHash('sha256').update(text).digest('hex') !== sum) throw new Error('this is not the plan with that checksum')
  if (!groups.length || groups.some((g) => !GROUPS.includes(g))) throw new Error(`--groups takes some of ${GROUPS.join(', ')}`)
  const plan = JSON.parse(text), free = () => { const s = statfsSync(main); return s.bavail * s.bsize }, before = free(), guards = () => guardsOf(main, plan.keep), { root } = await guards(), github = (await onGitHub(main)).ids
  const { gone, stays } = await letGo(plan.go.filter((f) => groups.includes(f.group)), { guards, groups, github, by, say: console.log })
  for (const w of plan.worktrees.filter((w) => groups.includes(w.group))) {
    let look, last, differ = 0
    const others = (parts) => parts.reduce((n, x) => n + (x.differ ?? 0), 0), at = join(w.path, 'node_modules')
    try {
      look = last = await worktree(w.path, main, await guards(), github, openNow(root))
      if (!look.why) last = await stands(w.path, main, await guards(), github, openNow(root)) // once more: reading it took a while
      if (!last.why && look.seen !== (existsSync(at) ? trace(walk(at)) : null)) last = { why: 'somebody changed its node_modules while it was read' }
      if (!last.why && (differ = others(look.parts)) > others(w.parts)) last = { why: `${differ} files of its packages are not as in the main checkout, the plan says ${others(w.parts)}` }
    } catch (e) { last = { why: `it could not be looked at: ${e.message}` } }
    const why = last.why ?? (look.commit === w.commit && last.commit === w.commit ? null : 'it is at another commit than the plan says')
    if (!why) writeDown(root, { path: w.path, worktree: look.commit, size: w.size, proof: 'word', said: w.word.said, parts: look.parts })
    const r = why ? { code: 1, err: why } : await run('git', ['-C', main, 'worktree', 'remove', ...(last.missing ? ['--force'] : []), w.path] /* git looks for new files itself, but not when forced */, { limitMs: 1_800_000 })
    if (r.code || existsSync(w.path)) stays.push({ path: w.path, why: r.err || 'git left it there' }); else { gone.push(w); console.log(`worktree gone  ${gb(w.size)}  ${w.path}, with ${differ} package files that were not as in the main checkout`) }
  }
  for (const f of gone) { const top = plan.folders.find((p) => f.path.startsWith(`${p}/`)); if (top) dropEmpty(f.path, top) }
  for (const f of stays) console.log(`STAYS  ${f.path}: ${f.why}`)
  console.log(`${gone.length} files of ${gb(total(gone))} are gone, ${stays.length} of the plan stay. Free space went from ${gb(before)} to ${gb(free())}.\nWhat has gone, and how to have it again: ${goneList(root)}`)
}

async function main() {
  if (getPriority() < 10) setPriority(10) // behind everything the owner is doing
  const root = realpathSync.native(await mainCheckout()), [order, plan, remove, sum] = ['--order', '--plan', '--delete', '--sha256'].map((o) => option(o))
  if (remove && !order && !plan && sum) return carryOut(root, remove, sum, (option('--groups') ?? '').split(',').filter(Boolean), option('--by'))
  if (!order || !plan || remove) throw new Error('give --order and --plan to list, or --delete with --sha256 and --groups')
  if (existsSync(plan)) throw new Error(`${plan} is there already, and a plan is never written over`)
  return makePlan(root, JSON.parse(readFileSync(order, 'utf8')), plan)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main().catch((e) => { console.error(`PROBLEM  ${e.message}`); process.exitCode = 1 })
