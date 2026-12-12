/**
 * A film for the previs: an edit description's cut (tools/cinema-edit README; a hand-cut
 * timeline, or a cut planned by beats) read into an ordered shot list, each shot tied to the scene
 * file it was filmed from. Node only (reads files).
 *
 * A shot's clip is a capture (tools/cinema.mjs); beside it is the run's record (`<clip>.json`),
 * which holds the scene as filmed and the file it came from. The scene is looked for, in order:
 * a file in the scenes folder whose `name` is the record's scene name, the record's own file,
 * then the scene inside the record (read only: nothing to write a dragged key back to).
 */
import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseYaml } from './yaml-lite.mjs'

/** Every scene JSON under `dir`: [{ file (relative), name }]. */
export async function listScenes(dir) {
  const out = []
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== 'node_modules') await walk(p); continue }
      if (extname(e.name) !== '.json') continue
      try {
        const raw = JSON.parse(await readFile(p, 'utf8'))
        if (raw && typeof raw === 'object' && (raw.camera || raw.bots || raw.duration)) out.push({ file: relative(dir, p), name: String(raw.name ?? basename(p, '.json')), duration: raw.duration ?? null, about: raw.about ?? '' })
      } catch { /* not a scene */ }
    }
  }
  await walk(dir)
  return out.sort((a, b) => a.file.localeCompare(b.file))
}

const exists = (p) => stat(p).then(() => true, () => false)

/**
 * The shot list of `cut` (default `long`, else the first cut) in `shotsFile`: a hand-cut
 * `timeline`, or a cut planned by beats through its work/<cut>-plan.json (read only).
 * { cut, editable, song, until, entries: [{ kind: 'shot' | 'card', index, id, songAt, songOut, clipIn, speed, scene }] }.
 * `scene` is { file } (relative to scenesDir, editable), { path } (elsewhere, editable) or
 * { embedded } (from the record), or null with a `problem`.
 */
export async function readFilm(shotsFile, scenesDir, cutName = null) {
  const text = await readFile(shotsFile, 'utf8')
  const doc = shotsFile.endsWith('.json') ? JSON.parse(text) : parseYaml(text)
  const week = dirname(shotsFile)
  const cuts = doc.cuts ?? {}
  const name = cutName ?? (cuts.long ? 'long' : Object.keys(cuts)[0])
  const cut = cuts[name]
  if (!cut) throw new Error(`${basename(shotsFile)}: no cut${cutName ? ` named ${cutName}` : ''}`)
  const shots = new Map((doc.shots ?? []).map((s) => [s.id, s]))
  const scenes = await listScenes(scenesDir)
  const byName = new Map(scenes.map((s) => [s.name, s.file]))
  const songFile = doc.music?.file ? resolve(week, doc.music.file) : null
  const musicIn = Number(cut.musicIn ?? 0)
  let rows, editable
  if (Array.isArray(cut.timeline)) {
    // Hand cut: each entry from its `at` (or the end of the one before) to the next entry's `at`
    // (or its own `length`, or the cut's `until`). `index` is its place in the file's timeline.
    editable = true
    rows = []
    let prevEnd = musicIn
    cut.timeline.forEach((e, index) => {
      if (!e) return
      const songAt = Number.isFinite(Number(e.at)) && e.at !== null ? Number(e.at) : prevEnd
      const next = cut.timeline[index + 1]
      const songOut = next && next.at !== null && next.at !== undefined ? Number(next.at) : e.length ? songAt + Number(e.length) : Number(cut.until ?? songAt + 5)
      rows.push({ index, e, songAt, songOut })
      prevEnd = songOut
    })
  } else {
    // Planned by beats: the plan tools/cinema-edit wrote (work/<cut>-plan.json), read only.
    const planFile = join(week, 'work', `${name}-plan.json`)
    if (!(await exists(planFile))) throw new Error(`${basename(shotsFile)}: cut ${name} is planned by beats and has no work/${name}-plan.json yet (run the edit once)`)
    const plan = JSON.parse(await readFile(planFile, 'utf8'))
    editable = false
    rows = (plan.segments ?? []).map((g, index) => ({ index, songAt: Number(plan.musicIn ?? musicIn) + g.start, songOut: Number(plan.musicIn ?? musicIn) + g.end,
      e: g.card ? { card: g.cardKind ?? 'end', text: g.entry?.text } : { shot: typeof g.shot === 'string' ? g.shot : g.shot?.id, in: g.srcIn, speed: g.speed ?? 1 } }))
  }
  const entries = []
  for (const { index, e, songAt, songOut } of rows) {
    if (!e.shot) { entries.push({ kind: 'card', index, id: e.card ?? 'card', songAt, songOut, text: e.text ?? e.card ?? '' }); continue }
    const def = shots.get(e.shot) ?? {}
    const entry = { kind: 'shot', index, id: e.shot, songAt, songOut, clipIn: Number(e.in ?? 0), speed: Number(e.speed ?? def.speed ?? 1) || 1, clip: def.clip ?? null, scene: null, problem: null }
    try { entry.scene = await sceneFor(def.clip, week, scenesDir, byName) } catch (err) { entry.problem = err.message }
    entries.push(entry)
  }
  return { cut: name, editable, song: songFile, musicIn, until: Number(cut.until ?? entries.at(-1)?.songOut ?? 0), entries }
}

async function sceneFor(clip, week, scenesDir, byName) {
  if (!clip) throw new Error('the shot has no clip')
  const clipPath = isAbsolute(clip) ? clip : resolve(week, clip)
  const recordPath = clipPath.slice(0, clipPath.length - extname(clipPath).length) + '.json'
  if (!(await exists(recordPath))) throw new Error(`no capture record beside ${basename(clipPath)}`)
  const record = JSON.parse(await readFile(recordPath, 'utf8'))
  const name = record.scene?.name
  if (name && byName.has(name)) return { file: byName.get(name), name }
  if (record.scene?.file && await exists(record.scene.file)) return { path: record.scene.file, name }
  if (record.scene) return { embedded: record.scene, name }
  throw new Error(`the record ${basename(recordPath)} has no scene`)
}
