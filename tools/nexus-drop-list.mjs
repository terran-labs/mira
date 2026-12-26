#!/usr/bin/env node
// Lists what the shared drop folder .runtime/nexus holds twice (#1063). Every lane makes its job bundles
// there and puts the results it pulls back there, 10 GB in the first day. This tool only lists: it cannot
// delete, and nothing may be deleted by its list until the owner has said yes to the rule.
//
//   node tools/nexus-drop-list.mjs                  the counts, then every file the rule would let go
//   node tools/nexus-drop-list.mjs --at 2026-12-26  the same as if it were that time already
//   node tools/nexus-drop-list.mjs --folder <path>  another folder than .runtime/nexus
//
// The rule it lists by:
//   1. A job bundle that has been here for 24 hours, when Nexus has the same file and all its commits are on GitHub.
//   2. A pulled archive or log that has been here for 48 hours, when Nexus has the same file.
//   3. Unpacked folders are named with their size and never let go: only their lane knows what they are.
// "The same file" is one with the same SHA-256, whatever its name. Size alone only finds what to compare.
// Files under 100 KB are only counted. The list is true when it is made: whatever deletes by it later must
// compare the two checksums again, for each file, right before it goes. After that Nexus holds the only one.
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import { getPriority, setPriority } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mainCheckout, option, run, SSH } from './lib/lost-work.mjs'

const HOUR = 3_600_000, SMALL = 100 * 1024
const THERE = ['bundles', 'mira-queue/results'] // in our home folder on Nexus
const gb = (bytes) => `${(bytes / 1e9).toFixed(2)} GB`

/** What the rule says of one file: 'twice' may go. `same` is where Nexus has it, `onGitHub` whether its commits are public. */
export function judge(f, { now, same, onGitHub }) {
  if (f.size < SMALL) return 'small'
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
      if (e.isFile()) { const s = lstatSync(path); files.push({ path, name, size: s.size, since: Math.max(s.mtimeMs, s.ctimeMs), bundle: name.endsWith('.bundle') }) }
      if (!e.isDirectory() || name === 'results') continue
      const all = inside(path)
      unpacked.push({ name, files: all.length, size: all.reduce((n, s) => n + s.size, 0), changed: Math.max(lstatSync(path).mtimeMs, ...all.map((s) => s.mtimeMs)) })
    }
  }
  return { files, unpacked }
}

const must = async (what, ...how) => { const r = await run(...how); if (r.code) throw new Error(`${what}: ${r.err.split('\n')[0] || `ended ${r.code}`}`); return r.out }
const sha = (path) => new Promise((done, fail) => { const h = createHash('sha256'); createReadStream(path).on('error', fail).on('data', (d) => h.update(d)).on('end', () => done(h.digest('hex'))) })

/** Whether a file is a git bundle, whatever it is called. */
function isBundle(path) {
  const start = Buffer.alloc(16), file = openSync(path, 'r')
  try { readSync(file, start, 0, 16, 0) } finally { closeSync(file) }
  return /^# v\d git bundle/.test(start.toString('latin1'))
}

/** Where Nexus has the same file, by our path. Two short connections: one for the sizes, one for the checksums. */
async function onNexus(files) {
  const sizes = new Set(files.map((f) => f.size)), found = new Map()
  if (!files.length) return found
  const list = await must('Nexus could not be asked', 'ssh', [...SSH, `find ${THERE.join(' ')} -type f -size +${SMALL / 512 - 1} -exec ls -ln {} +`], { limitMs: 180_000 })
  const theirs = list.split('\n').map((l) => /^-\S+\s+\d+\s+\d+\s+\d+\s+(\d+)\s+\S+\s+\S+\s+\S+ (.+)$/.exec(l)).filter((m) => m && sizes.has(Number(m[1]))).map((m) => m[2])
  if (!theirs.length) return found
  const sums = await must('Nexus could not compare', 'ssh', [...SSH, "tr '\\n' '\\0' | xargs -0 nice -n 10 shasum -a 256"], { input: theirs.join('\n') + '\n', limitMs: 600_000 })
  const at = new Map(sums.split('\n').filter(Boolean).map((l) => [l.slice(0, 64), l.slice(66)]))
  for (const f of files) { const same = at.get(await sha(f.path)); if (same) found.set(f.path, same) }
  return found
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
  const root = await mainCheckout(), folder = option('--folder') ?? join(root, '.runtime', 'nexus'), now = option('--at') ? Date.parse(option('--at')) : Date.now()
  if (Number.isNaN(now)) throw new Error(`--at takes a date, not ${option('--at')}`)
  const { files, unpacked } = look(folder), due = files.filter((f) => judge(f, { now, same: true, onGitHub: true }) === 'twice')
  for (const f of due) f.bundle ||= isBundle(f.path)
  const same = await onNexus(due), onGitHub = await published(root, due.filter((f) => f.bundle && same.has(f.path)))
  const groups = Map.groupBy(files, (f) => judge(f, { now, same: same.get(f.path), onGitHub: onGitHub.has(f.path) })), size = (l) => l.reduce((n, f) => n + f.size, 0)
  const say = (key, what) => { const l = groups.get(key) ?? []; console.log(`${String(l.length).padStart(6)} files ${gb(size(l)).padStart(9)}  ${what}`) }
  console.log(`${folder}, as of ${new Date(now).toISOString()}: ${gb(size(files) + size(unpacked))}`)
  say('twice', 'the rule would let go: old enough, and Nexus has the same file')
  say('young', 'too new: a bundle under 24 hours, anything else under 48')
  say('only here', 'nowhere on Nexus, so they stay')
  say('not on GitHub', 'bundles with a commit that GitHub lacks, so they stay')
  say('small', 'under 100 KB, only counted')
  console.log(`${String(unpacked.length).padStart(6)} folders ${gb(size(unpacked)).padStart(7)}  unpacked: only their lane knows what is in them`)
  for (const f of (groups.get('twice') ?? []).sort((a, b) => b.size - a.size)) console.log(`twice     ${gb(f.size)}  ${f.name}  =  ${same.get(f.path)}`)
  for (const f of unpacked.sort((a, b) => b.size - a.size)) console.log(`unpacked  ${gb(f.size)}  ${f.files} files, last changed ${new Date(f.changed).toISOString().slice(0, 16)}Z  ${f.name}`)
  console.log('Nothing was deleted, and this tool cannot delete. Whatever does, later, must compare both checksums again for each file.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main().catch((e) => { console.error(`PROBLEM  ${e.message}. Nothing was listed`); process.exitCode = 1 })
