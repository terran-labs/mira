/**
 * Faster filming for tools/cinema.mjs (issue 619, item 9): skip a shot nothing has changed, and
 * resume a take from the frame it stopped at.
 *
 * A shot's identity is one hash (`shotIdentity`): the scene as the tool will film it (every
 * option already applied), the encoder and channel, the game's source tree at the served
 * checkout's HEAD and the filming tool's own source. The clip record carries it as
 * `contentHash`; a later run whose hash matches a record whose film (and matte) still exist is
 * skipped (`findUnchanged`).
 *
 * A take is written in parts of `segment` frames under a hidden folder named by that hash beside
 * the film (`.parts-<name>-<hash>`): each part a complete clip of its own, renamed from
 * `.partial` only once its encoder has closed it. If the take is interrupted, the finished parts
 * stay; the next run of the same shot steps the capture through the frames they hold without
 * reading them back or encoding them, and records from the first missing frame. When every part
 * is there they are joined by stream copy (`joinParts`), which for ProRes, an all-intra codec, and
 * for drafts, whose parts each open on a key frame, puts the same frames in the film as one
 * uninterrupted encode, and the folder goes.
 *
 * Stepping through the done frames runs every sub-frame exactly as the first run did (the same
 * clock, inputs, lens and matte draws); only the frame grab, the readback and the encode are
 * left out, and none of those changes the game. A resumed take's hashed frames match an
 * uninterrupted one's (checked 11 December 2026, see the issue 619 report).
 */
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, rename, rm, mkdir, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { GAME_SOURCE } from './cinema-build.mjs'

/** Frames a part holds unless --segment says otherwise. */
export const DEFAULT_SEGMENT_FRAMES = 60

const sha = (text) => createHash('sha256').update(text).digest('hex')

/** The source of the filming tool itself: cinema.mjs and its libraries, tests aside. */
export async function toolVersion(root) {
  const lib = join(root, 'tools', 'lib')
  const files = [join(root, 'tools', 'cinema.mjs'), ...(await readdir(lib)).filter((f) => /^cinema-.*\.mjs$/.test(f) && !f.endsWith('.test.mjs')).sort().map((f) => join(lib, f))]
  const h = createHash('sha256')
  for (const f of files) h.update(f.slice(root.length)).update(await readFile(f))
  return h.digest('hex')
}

/** The game's source at `dir`'s HEAD, as git's tree ids (uncommitted changes are refused later by servedBuild). */
export function gameSourceTree(dir) {
  return execFileSync('git', ['-C', dir, 'ls-tree', 'HEAD', '--', ...GAME_SOURCE], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

/** One hash for everything that decides a shot's pixels. Pure: tested on its own. */
export function shotHash({ scene, encoder, channel, gameTree, tool }) {
  // The scene as filmed (options applied), without where it was read from.
  const { file, ...filmed } = scene
  return sha(JSON.stringify({ scene: filmed, encoder, channel, gameTree, tool })).slice(0, 20)
}

/** shotHash for a shot served from `dir` and filmed by the tool at `root`. */
export async function shotIdentity({ dir, root, scene, encoder, channel }) {
  const gameTree = gameSourceTree(dir), tool = await toolVersion(root)
  return { hash: shotHash({ scene, encoder, channel, gameTree, tool }), tool: tool.slice(0, 12) }
}

/** The newest clip record in `outDir` with this hash whose film (and matte, when asked) exist, or null. */
export async function findUnchanged(outDir, hash, { matte = false } = {}) {
  const names = (await readdir(outDir).catch(() => [])).filter((f) => f.endsWith('.json') && !f.endsWith('-boxes.json')).sort().reverse()
  for (const name of names) {
    let record
    try { record = JSON.parse(await readFile(join(outDir, name), 'utf8')) } catch { continue }
    if (record?.contentHash !== hash) continue
    const exists = async (p) => typeof p === 'string' && (await stat(p).then((s) => s.size > 0).catch(() => false))
    if (!(await exists(record.output))) continue
    if (matte && !((await exists(record.matte?.film)) && (await exists(record.matte?.boxes)))) continue
    return { file: join(outDir, name), record }
  }
  return null
}

/** Part file names: <stream>-<first>-<last>.<ext>, frames inclusive, six digits. */
export const partName = (stream, first, last, ext) => `${stream}-${String(first).padStart(6, '0')}-${String(last).padStart(6, '0')}.${ext}`
const PART = /^([a-z]+)-(\d{6})-(\d{6})\.([a-z0-9]+)$/

/**
 * The frames finished parts hold from frame 0 without a gap, for every stream named: the frame a
 * resumed take records from, and the parts that hold the frames before it. Pure: from file names.
 */
export function resumePoint(fileNames, streams) {
  const by = Object.fromEntries(streams.map((s) => [s, []]))
  for (const f of fileNames) {
    const m = PART.exec(f)
    if (m && by[m[1]]) by[m[1]].push({ file: f, first: Number(m[2]), last: Number(m[3]) })
  }
  let start = Infinity
  for (const s of streams) {
    let next = 0
    for (const p of by[s].sort((a, b) => a.first - b.first)) { if (p.first !== next) break; next = p.last + 1 }
    start = Math.min(start, next)
  }
  if (!Number.isFinite(start)) start = 0
  // Only whole parts before the resume point are kept; anything at or after it is made again.
  const keep = Object.fromEntries(streams.map((s) => [s, by[s].filter((p) => p.last < start).sort((a, b) => a.first - b.first)]))
  return { start, keep }
}

/**
 * The parts folder of one shot: made if missing; any other hash's folder for the same scene name
 * removed (stale since the scene, the build or the tool changed); parts at or after the resume
 * point removed. Returns { dir, start, keep, removed }.
 */
export async function openParts(outDir, name, hash, streams) {
  const dir = join(outDir, `.parts-${name}-${hash}`)
  const removed = []
  for (const f of await readdir(outDir).catch(() => [])) {
    if (f.startsWith(`.parts-${name}-`) && f !== `.parts-${name}-${hash}`) { await rm(join(outDir, f), { recursive: true, force: true }); removed.push(f) }
  }
  await mkdir(dir, { recursive: true })
  const files = await readdir(dir)
  const { start, keep } = resumePoint(files, streams)
  const kept = new Set(Object.values(keep).flat().map((p) => p.file))
  for (const f of files) if (!kept.has(f) && !f.endsWith('.json')) await rm(join(dir, f), { force: true })
  return { dir, start, keep, removed }
}

/**
 * An encoder that writes parts of `segment` frames from frame `start`, shaped like the ffmpeg
 * child tools/cinema.mjs drives (stdin.write with a callback, stdin.end, exitCode, signalCode,
 * kill) so the tool's frame sink needs no other change. `args(path)` gives ffmpeg's arguments
 * for one part. `done` settles when every part is closed and renamed, or on the first failure.
 * `onPart(first, last)` runs as each part is finished (cinema.mjs saves that part's boxes).
 */
export function partWriter({ ffmpeg, dir, stream, ext, start, segment, args, onPart = async () => {} }) {
  let child = null, first = start, count = 0, failed = null, ended = false, errorText = ''
  const closing = []
  let settle
  const done = new Promise((ok, fail) => { settle = { ok, fail } })
  done.catch(() => {})
  const fail = (error) => { if (!failed) { failed = error; settle.fail(error) } }
  const open = () => {
    const partial = join(dir, `${partName(stream, first, first + segment - 1, ext)}.partial.${ext}`)
    const p = spawn(ffmpeg, args(partial), { stdio: ['pipe', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err += d; errorText += d })
    p.stdin.on('error', (e) => { errorText += `\nstdin: ${e.message}` })
    const from = first
    const closed = new Promise((ok) => p.on('close', (code, signal) => ok({ code, signal, err })))
    child = { p, from, partial, closed }
  }
  const close = () => {
    const c = child, last = c.from + count - 1
    child = null; count = 0
    c.p.stdin.end()
    closing.push(c.closed.then(async ({ code, signal, err }) => {
      if (code !== 0) throw new Error(`ffmpeg (${stream} part from ${c.from}) exited ${code ?? signal}: ${err.trim().slice(0, 600)}`)
      await rename(c.partial, join(dir, partName(stream, c.from, last, ext)))
      await onPart(c.from, last)
    }).catch(fail))
  }
  const writer = {
    get exitCode() { return failed ? 1 : null },
    get signalCode() { return null },
    get errorText() { return errorText },
    done,
    stdin: {
      write(buffer, callback) {
        if (failed) { callback?.(failed); return false }
        if (!child) open()
        const c = child
        count++
        const ok = c.p.stdin.write(buffer, callback)
        if (count >= segment) { first = c.from + count; close() }
        return ok
      },
      end() {
        if (ended) return
        ended = true
        if (child) close()
        Promise.all(closing).then(() => { if (!failed) settle.ok() })
      },
    },
    /** Stop the part being written and drop it; finished parts stay for a resume. */
    kill() {
      const c = child
      child = null
      // ffmpeg waits on its input pipe and does not act on SIGTERM there: close the pipe first.
      if (c) { c.p.stdin.destroy(); c.p.kill('SIGTERM'); c.closed.then(() => rm(c.partial, { force: true })).catch(() => {}) }
      fail(new Error('stopped'))
    },
  }
  return writer
}

/**
 * Join a stream's parts, in order, into `output` by stream copy, keeping the colour tags, and
 * check the frame count. ffprobe must be beside ffmpeg.
 */
export async function joinParts({ ffmpeg, dir, stream, output, frames }) {
  const parts = resumePoint(await readdir(dir), [stream]).keep[stream]
  const covered = parts.length ? parts[parts.length - 1].last + 1 : 0
  if (covered !== frames) throw new Error(`${stream}: parts hold ${covered} of ${frames} frames`)
  const list = join(dir, `${stream}-list.txt`)
  await writeFile(list, parts.map((p) => `file '${join(dir, p.file).replace(/'/g, "'\\''")}'`).join('\n') + '\n')
  await new Promise((ok, fail) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+write_colr', output], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err += d })
    p.on('close', (code) => code === 0 ? ok() : fail(new Error(`joining ${stream}: ${err.trim().slice(0, 600)}`)))
  })
  const probe = ffmpeg.replace(/ffmpeg$/, 'ffprobe')
  const counted = Number(execFileSync(probe, ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', output], { encoding: 'utf8' }).trim())
  if (counted !== frames) throw new Error(`${output} holds ${counted} frames after joining, not ${frames}`)
  return { parts: parts.length }
}
