#!/usr/bin/env node
// Clears files under .runtime that somebody has approved, each one only with a proof that its content is
// somewhere else (#1063). It lists first. It deletes only from a plan it wrote before, and only when it is
// given the checksum of that plan, so that a yes to one plan is no yes to another.
//
//   node tools/disk-clean.mjs --order <order.json> --plan <plan.json>
//       reads the approved paths, deletes nothing, and writes down what would go, with its proof, and what stays
//   node tools/disk-clean.mjs --delete <plan.json> --sha256 <its checksum> --groups nexus,github,word
//       lets go of the files of those groups, each after a new reading of the file and of its other copy
//
// The order is { keep: [paths], go: [{ path, who, there, beside, word, worktree }] }, every path whole:
//   keep      stays whatever else the order says. A path to go that touches one stops everything.
//   there     files or folders in our home folder on Nexus that may hold the same content, read whole
//   beside    folders on this Mac that stay and may hold the same content
//   word      what its lane said, when the path is something it can make again. No other copy is asked for.
//   worktree  the path is a git worktree nobody needs: its commit must be on GitHub, with nothing changed in it
// The groups: `nexus` the content is there, `github` a branch or tag has it, `word` a lane can make it again,
// `here` it is only in another folder on this Mac. An archive goes when everything in it has a proof.
// A link, an unreadable file, and any file without a proof stay, and so does the folder around them.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync, statfsSync } from 'node:fs'
import { getPriority, setPriority } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mainCheckout, option, run, writeWhole } from './lib/lost-work.mjs'
import { contents, GROUPS, guardsOf, letGo, onGitHub, openNow, prove, refuse, shelf, walk } from './lib/proof.mjs'

const ROOTS = ['bundles', 'mira-queue/results', 'mira-out'], SMALL = 100 * 1024 // a smaller file is only looked for where `there` says
const gb = (bytes) => `${(bytes / 1e9).toFixed(3)} GB`, total = (l) => l.reduce((n, f) => n + f.size, 0)

/** The same guards without the one worktree that may go itself. */
const but = (guards, path) => ({ ...guards, worktrees: new Set([...guards.worktrees].filter((w) => w !== path)) })

/** Why this worktree may not go, or null. `guards` are of now. */
async function worktreeStays(path, guards, github, open) {
  const tree = guards.trees.find((t) => t.path === path), others = but(guards, path)
  if (!tree || tree === guards.trees[0]) return 'git does not know it as a worktree'
  const why = refuse(path, others)
  if (why) return why
  if (tree.locked) return 'it is locked'
  if (!github.has(tree.head)) return 'its commit is not on GitHub'
  if ([...open].some((f) => f.startsWith(`${path}/`))) return 'a program has a file in it open'
  const r = await run('git', ['-C', path, 'status', '--porcelain', '--ignored'], { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, limitMs: 300_000 })
  if (r.code) return 'git cannot say what changed in it'
  const work = r.out.split('\n').filter((l) => l && !l.startsWith(' D ') && l !== '!! node_modules/')
  return work.length ? `it holds work: ${work.length} changed or new files` : null
}

async function makePlan(main, order, file) {
  if (!Array.isArray(order.keep) || !order.keep.length || !order.go?.length) throw new Error('the order must name what is kept and what may go')
  const beside = order.go.flatMap((g) => g.beside ?? []), kept = [...order.keep, ...beside]
  const guards = await guardsOf(main, kept)
  for (const path of kept) { const why = refuse(path, { root: guards.root }); if (why) throw new Error(`${path} cannot be kept: ${why}`) }
  for (const g of order.go) { const why = refuse(g.path, g.worktree ? but(guards, g.path) : guards); if (why) throw new Error(`${g.path} cannot go: ${why}`) }
  const plain = order.go.filter((g) => !g.worktree), found = plain.map((g) => walk(g.path)), files = found.flatMap((f) => f.files)
  const there = [...new Set(order.go.flatMap((g) => g.there ?? []))]
  const [github, mine, kin, read] = await Promise.all([onGitHub(main), contents({ whole: files.map((f) => f.path), open: true }), beside.length ? contents({ whole: beside, open: true }) : new Map(), contents({ whole: there, open: true, roots: ROOTS, sizes: [...new Set(files.map((f) => f.size).filter((n) => n >= SMALL))] }, { nexus: true })])
  for (const at of there) if (read.get(at)?.trouble) console.log(`NOT ON NEXUS  ${at}: ${read.get(at).trouble}`)
  const nexus = shelf(read), here = shelf(kin), go = [], stays = [], worktrees = []
  plain.forEach((g, i) => {
    for (const path of found[i].others) stays.push({ path, size: 0, why: 'it is a link or no plain file' })
    for (const f of found[i].files) {
      const now = mine.get(f.path), proof = now && prove(now, { nexus, github, here, word: Boolean(g.word) })
      if (proof && now.size === f.size) go.push({ ...f, sha256: now.sha256, group: proof.group, at: proof.at, word: g.word })
      else stays.push({ path: f.path, size: f.size, why: now?.trouble ?? (now?.members ? `${now.members.filter((m) => !prove(m, { nexus, github, here })).length} of the ${now.members.length} files in it are nowhere else` : 'its content was found nowhere else') })
    }
  })
  const open = openNow(guards.root)
  for (const g of order.go.filter((g) => g.worktree)) {
    const size = total(walk(g.path).files), why = !g.word ? 'no lane has said that it is not needed' : await worktreeStays(g.path, guards, github, open)
    if (why) stays.push({ path: g.path, size, why }); else worktrees.push({ path: g.path, size, group: 'word', word: g.word })
  }
  writeWhole(file, { made: new Date().toISOString(), keep: kept, folders: plain.map((g) => g.path), go, worktrees, stays })

  for (const g of order.go) {
    const of = (l) => l.filter((f) => f.path === g.path || f.path.startsWith(`${g.path}/`)), by = Map.groupBy([...of(go), ...of(worktrees)], (f) => f.group), left = of(stays)
    console.log(`${g.path}${g.who ? `  (${g.who})` : ''}`)
    for (const group of GROUPS) if (by.has(group)) console.log(`    may go  ${group.padEnd(6)} ${String(by.get(group).length).padStart(6)} files ${gb(total(by.get(group))).padStart(10)}`)
    if (left.length) console.log(`    stays          ${String(left.length).padStart(6)} files ${gb(total(left)).padStart(10)}`)
  }
  for (const f of stays.sort((a, b) => b.size - a.size).slice(0, 60)) console.log(`STAYS  ${gb(f.size)}  ${f.path}: ${f.why}`)
  if (stays.length > 60) console.log(`STAYS  ${stays.length - 60} more, all in the plan`)
  for (const group of GROUPS) { const l = [...go, ...worktrees].filter((f) => f.group === group); console.log(`${group.padEnd(6)} ${String(l.length).padStart(6)} files ${gb(total(l)).padStart(10)}`) }
  console.log(`Nothing was deleted. The plan is ${file}\nIts checksum is ${createHash('sha256').update(readFileSync(file)).digest('hex')}`)
}

/** Removes the folders that are empty now, from the inside out. rmdir cannot remove any other. */
function dropEmpty(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return
  for (const name of readdirSync(path)) dropEmpty(join(path, name))
  try { rmdirSync(path) } catch (e) { if (e.code !== 'ENOTEMPTY') throw e }
}

async function carryOut(main, file, sum, groups) {
  const text = readFileSync(file)
  if (createHash('sha256').update(text).digest('hex') !== sum) throw new Error('this is not the plan with that checksum')
  if (!groups.length || groups.some((g) => !GROUPS.includes(g))) throw new Error(`--groups takes some of ${GROUPS.join(', ')}`)
  const plan = JSON.parse(text), log = `${file}.gone.jsonl`, may = ['empty', ...groups], free = () => { const s = statfsSync(main); return s.bavail * s.bsize }, before = free()
  const guards = await guardsOf(main, plan.keep), github = await onGitHub(main)
  const { gone, stays } = await letGo(plan.go.filter((f) => may.includes(f.group)), { guards, groups: may, github, log, say: console.log })
  for (const w of plan.worktrees.filter((w) => may.includes(w.group))) {
    const why = await worktreeStays(w.path, await guardsOf(main, plan.keep), github, openNow(guards.root))
    const r = why ? { code: 1, err: why } : await run('git', ['-C', main, 'worktree', 'remove', '--force', w.path], { limitMs: 1_800_000 })
    if (r.code || existsSync(w.path)) stays.push({ path: w.path, why: r.err || 'git left it there' }); else { gone.push(w); console.log(`worktree gone  ${gb(w.size)}  ${w.path}`) }
  }
  for (const path of plan.folders) if (!refuse(path, guards)) dropEmpty(path)
  for (const f of stays) console.log(`STAYS  ${f.path}: ${f.why}`)
  console.log(`${gone.length} files of ${gb(total(gone))} are gone, ${stays.length} of the plan stay. Free space went from ${gb(before)} to ${gb(free())}.\nWhat has gone, and where its other copy is: ${log}`)
}

async function main() {
  if (getPriority() < 10) setPriority(10) // behind everything the owner is doing
  const root = realpathSync.native(await mainCheckout()), [order, plan, remove, sum] = ['--order', '--plan', '--delete', '--sha256'].map((o) => option(o))
  if (remove && !order && !plan && sum) return carryOut(root, remove, sum, (option('--groups') ?? '').split(',').filter(Boolean))
  if (!order || !plan || remove) throw new Error('give --order and --plan to list, or --delete with --sha256 and --groups')
  if (existsSync(plan)) throw new Error(`${plan} is there already, and a plan is never written over`)
  return makePlan(root, JSON.parse(readFileSync(order, 'utf8')), plan)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main().catch((e) => { console.error(`PROBLEM  ${e.message}`); process.exitCode = 1 })
