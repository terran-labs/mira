#!/usr/bin/env node
// The shared drop folder .runtime/nexus (#1063). Every lane makes its job bundles there and puts the results it
// pulls back there, 10 GB in the first day. This lists what may go by the rule the owner approved on
// 24 December 2026, and with --delete lets go of it. The rule is for this one folder.
//
//   node tools/nexus-drop-list.mjs                  the counts, then every file the rule would let go
//   node tools/nexus-drop-list.mjs --at 2026-12-26  the same as if it were that time already
//   node tools/nexus-drop-list.mjs --folder <path>  another folder than .runtime/nexus
//   node tools/nexus-drop-list.mjs --delete --by <thread id>   lets go of what the rule names now, in .runtime/nexus only
//
// The rule:
//   1. A job bundle that has been here for 24 hours, when Nexus has the same file and all its commits are on GitHub.
//   2. A pulled archive that has been here for 48 hours, when Nexus has the same file.
//   3. Nothing else: other files are counted, unpacked folders are named with their size and never let go.
// "The same file" is one with the same SHA-256, whatever its name. Size alone only finds what to compare.
// Files under 100 KB are only counted. Right before a file goes, it and the one on Nexus are read once more.
// After that Nexus holds the only one: .runtime/disk-clean/gone.jsonl says where, for each file. When that one is a
// result of the queue, the queue must first promise the thread to keep it whole, or it would lose its pictures there.
import { closeSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import { getPriority, setPriority } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mainCheckout, option, run } from './lib/lost-work.mjs'
import { contents, gone as goneList, guardsOf, isArchive, lasting, letGo, ROOTS, shelf } from './lib/proof.mjs'

const HOUR = 3_600_000, SMALL = 100 * 1024
const gb = (bytes) => `${(bytes / 1e9).toFixed(2)} GB`

/** What the rule says of one file: 'twice' may go. `same` is where Nexus has it, `onGitHub` whether its commits are public. */
export function judge(f, { now, same, onGitHub }) {
  if (f.size < SMALL) return 'small'
  if (!f.bundle && !f.archive) return 'other'
  if (now - f.since < (f.bundle ? 24 : 48) * HOUR) return 'young'
  if (!same) return 'only here'
  return f.bundle && !onGitHub ? 'not on GitHub' : 'twice'
}

/**
 * The loose files of the folder and of its results/, and every unpacked folder with its size. Opens nothing.
 * `since` is when a file was written or came here, whichever is later: scp -p and rsync -a keep the old date.
 */
export function look(folder) {
  const files = [], unpacked = []
  const inside = (path) => readdirSync(path, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? inside(join(path, e.name)) : [lstatSync(join(path, e.name))]))
  for (const at of [folder, join(folder, 'results')]) {
    let entries
    try { entries = readdirSync(at, { withFileTypes: true }) } catch (e) { if (at === folder) throw e; continue }
    for (const e of entries) {
      const path = join(at, e.name), name = relative(folder, path)
      if (e.isFile()) { const s = lstatSync(path); files.push({ path, name, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, since: Math.max(s.mtimeMs, s.ctimeMs), bundle: name.endsWith('.bundle'), archive: isArchive(name) }) }
      if (!e.isDirectory() || name === 'results') continue
      const all = inside(path)
      unpacked.push({ name, files: all.length, size: all.reduce((n, s) => n + s.size, 0), changed: Math.max(lstatSync(path).mtimeMs, ...all.map((s) => s.mtimeMs)) })
    }
  }
  return { files, unpacked }
}

const must = async (what, ...how) => { const r = await run(...how); if (r.code) throw new Error(`${what}: ${r.err.split('\n')[0] || `ended ${r.code}`}`); return r.out }

/** Whether a file is a git bundle, whatever it is called. */
function isBundle(path) {
  const start = Buffer.alloc(16), file = openSync(path, 'r')
  try { readSync(file, start, 0, 16, 0) } finally { closeSync(file) }
  return /^# v\d git bundle/.test(start.toString('latin1'))
}

/** Where Nexus has the same file, by our path. Gives each file its checksum. */
async function onNexus(files) {
  if (!files.length) return new Map()
  const theirs = shelf(await contents({ roots: ROOTS, sizes: [...new Set(files.map((f) => f.size))] }, { nexus: true }), lasting), ours = await contents({ whole: files.map((f) => f.path) })
  for (const f of files) f.sha256 = ours.get(f.path)?.sha256
  return new Map(files.filter((f) => theirs.has(f.sha256)).map((f) => [f.path, theirs.get(f.sha256)]))
}

/** The bundles whose every commit is on GitHub now, by path. One that git cannot read, or that holds a commit this Mac lacks, is not. */
async function published(main, bundles) {
  const git = (args, input) => run('git', ['-C', main, ...args], { input, limitMs: 120_000 }), known = async (ids) => (await git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], ids.join('\n') + '\n')).out.split('\n').filter((l) => l.endsWith(' commit')).map((l) => l.split(' ')[0])
  const heads = new Map()
  for (const f of bundles) { const r = await git(['bundle', 'list-heads', f.path]); heads.set(f.path, r.code ? [] : r.out.split('\n').filter(Boolean).map((l) => l.split(' ')[0])) }
  const ours = new Set(await known([...new Set([...heads.values()].flat())]))
  if (!ours.size) return new Set()
  const tips = await known((await must('GitHub could not be asked', 'git', ['-C', main, 'ls-remote', 'origin', 'refs/heads/*'])).split('\n').filter(Boolean).map((l) => l.split('\t')[0]))
  const missing = new Set((await must('git could not compare', 'git', ['-C', main, 'rev-list', '--stdin'], { input: [...ours, ...tips.map((t) => `^${t}`)].join('\n') + '\n' })).split('\n').filter(Boolean))
  return new Set([...heads].filter(([, ids]) => ids.length && ids.every((id) => ours.has(id) && !missing.has(id))).map(([path]) => path))
}

async function main() {
  if (getPriority() < 10) setPriority(10) // behind everything the owner is doing
  const root = realpathSync.native(await mainCheckout()), remove = process.argv.includes('--delete')
  if (remove && (option('--folder') || option('--at'))) throw new Error('--delete works on the drop folder itself and on the time it is now')
  const folder = option('--folder') ?? join(root, '.runtime', 'nexus'), now = option('--at') ? Date.parse(option('--at')) : Date.now()
  if (Number.isNaN(now)) throw new Error(`--at takes a date, not ${option('--at')}`)
  const { files, unpacked } = look(folder)
  for (const f of files) if (f.size >= SMALL) f.bundle ||= isBundle(f.path)
  const due = files.filter((f) => judge(f, { now, same: true, onGitHub: true }) === 'twice')
  const same = await onNexus(due), onGitHub = await published(root, due.filter((f) => f.bundle && same.has(f.path)))
  const groups = Map.groupBy(files, (f) => judge(f, { now, same: same.get(f.path), onGitHub: onGitHub.has(f.path) })), size = (l) => l.reduce((n, f) => n + f.size, 0)
  const say = (key, what) => { const l = groups.get(key) ?? []; console.log(`${String(l.length).padStart(6)} files ${gb(size(l)).padStart(9)}  ${what}`) }
  console.log(`${folder}, as of ${new Date(now).toISOString()}: ${gb(size(files) + size(unpacked))}`)
  say('twice', `the rule ${remove ? 'lets' : 'would let'} go: old enough, and Nexus has the same file`)
  say('young', 'too new: a bundle under 24 hours, an archive under 48')
  say('only here', 'nowhere on Nexus, so they stay')
  say('not on GitHub', 'bundles with a commit that GitHub lacks, so they stay')
  say('other', 'neither a bundle nor an archive, so they stay')
  say('small', 'under 100 KB, only counted')
  console.log(`${String(unpacked.length).padStart(6)} folders ${gb(size(unpacked)).padStart(7)}  unpacked: only their lane knows what is in them`)
  for (const f of (groups.get('twice') ?? []).sort((a, b) => b.size - a.size)) console.log(`twice     ${gb(f.size)}  ${f.name}  =  ${same.get(f.path).path}`)
  for (const f of unpacked.sort((a, b) => b.size - a.size)) console.log(`unpacked  ${gb(f.size)}  ${f.files} files, last changed ${new Date(f.changed).toISOString().slice(0, 16)}Z  ${f.name}`)
  if (!remove) return console.log('Nothing was deleted.')
  const rows = (groups.get('twice') ?? []).map((f) => ({ ...f, group: 'nexus', at: [same.get(f.path)], twin: true }))
  const { gone, stays } = rows.length ? await letGo(rows, { guards: () => guardsOf(root), groups: ['nexus'], by: option('--by'), say: console.log }) : { gone: [], stays: [] }
  for (const f of stays) console.log(`STAYS  ${f.path}: ${f.why}`)
  console.log(`${gone.length} files of ${gb(size(gone))} are gone. Nexus holds each of them, and ${goneList(root + '/.runtime')} says where.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main().catch((e) => { console.error(`PROBLEM  ${e.message}`); process.exitCode = 1 })
