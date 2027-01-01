/**
 * Cave guard report: does the ground guard (`Vehicle.guardGround`) take for solid what a cave leaves open? (#1364)
 *
 * The guard asks the cave's shape (`supportBelowAt`, `buriedInCaveRock`), the car drives on the mesh made from it. Where
 * the two disagree, a car standing in open air is put up on the hill's roof; once that was 38 m. No drive finds such a
 * place but by luck, so this samples points off the finished driving mesh, and answers with places and heights.
 *
 *   npx tsx tools/cave-guard-report.ts                        the nine public worlds with caves, 40 seconds
 *   npx tsx tools/cave-guard-report.ts --fresh 30 --jobs 8    and thirty fresh seeds of each, six minutes
 *   npx tsx tools/cave-guard-report.ts --against ed18883f7    and the rock that commit's caves had and these have not
 *   npx tsx tools/cave-guard-report.ts --worlds desert,ice    these biomes only
 *
 * Run it after any change to the rock of a cave, to its mesh, its skylights or the guard. It reports and does not block a
 * release. It exits 1 when a car would be lifted in rock the change cleared or where the mesh lies off the shape, when a
 * wall does not read solid, or when the mesh does not lie on its cave at all. To judge the rest, run it on live too and
 * compare: a handful of points in the open air lift a car by under two metres on every build so far.
 *
 * What each line counts, points that lift a car against all points:
 *   air       0.6 m in front of every corner of a land cave's mesh
 *   other     the same in grottos, flooded caves and magma chambers, which the guard's queries never look at
 *   shaft     open air under the cut hill round every skylight
 *   off       in front of corners the mesher set off the shape, where a car can come
 *   cleared   rock of `--against` that is open now
 *   wall      1.6 m behind a land cave's walls: here the first number must be all of them
 *   control   those same points taken for air. If this one says 0, the report cannot find a fault.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import '../src/world/terrain/settings'
import { canonicalNameSeed, canonicalSeed } from '../shared/publicWorldIdentity'
import { applyPlanet } from '../src/world/planets'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../src/world/terrain/sampler'
import { FLOOR_LIFT, floorAt, rockField, toLocal } from '../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings, buriedInCaveRock, supportBelowAt, surfaceField, terrainSurfaceAt } from '../src/world/terrain/caves/realHoles'
import { buildCavernVolume, cavernRoofAt } from '../src/world/terrain/caves/cavernVolume'

/** `GUARD_DEPTH` in Vehicle.ts, and how far over the car's centre it asks. */
const DEPTH = 0.25, ASK = 0.25
const LINES = ['air', 'other', 'shaft', 'off', 'cleared', 'wall', 'control'] as const
type Line = typeof LINES[number]
interface Tally { n: number; lifted: number; most: number; at: string }
interface Row { id: string; seed: number; land: number; others: number; corners: number; astray: number; tallies: Record<Line, Tally> }

const arg = (name: string): string | undefined => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1] }
const freshSeeds = Number(arg('fresh') ?? 0), jobs = Number(arg('jobs') ?? 1), against = arg('against')
const [part, parts] = (arg('part') ?? '0/1').split('/').map(Number)
const biomes = (arg('worlds') ?? 'volcanic,desert,alpine,archipelago,ice,obsidian,badlands,swamp,ares').split(',')

/** The shape's `rockField` as another commit has it. */
async function shapeOf(commit: string): Promise<typeof rockField> {
  const file = 'src/world/terrain/caves/cavernShape.ts', dir = mkdtempSync(join(tmpdir(), 'cave-guard-'))
  try {
    const text = execFileSync('git', ['show', `${commit}:${file}`], { encoding: 'utf8', maxBuffer: 1 << 26 })
    const at = join(dir, 'cavernShape.ts')
    writeFileSync(at, text.replace(/from '(\.[^']+)'/g, (_, path: string) => `from '${resolve(dirname(file), path)}.ts'`))
    return ((await import(pathToFileURL(at).href)) as { rockField: typeof rockField }).rockField
  } finally { rmSync(dir, { recursive: true }) }
}

/** Every public world, then the fresh ones: the same seeds on every build, so two reports can be compared. */
function worlds(): [string, number, boolean][] {
  let roll = 0x1364_2812
  const fresh = (): number => { roll = (Math.imul(roll ^ (roll >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return 1 + ((roll ^ (roll >>> 12)) >>> 0) % 999998 }
  return biomes.flatMap(id => [[id, canonicalSeed(id), true], ...Array.from({ length: freshSeeds }, () => [id, fresh(), false])] as [string, number, boolean][])
}

function survey(id: string, seed: number, open: boolean, before: typeof rockField | null): Row {
  applyPlanet(id, seed, { fresh: true, resetWorld: true, ...(open ? { nameSeed: canonicalNameSeed(id) } : {}) })
  const data = generateTerrain(seed, currentTerrainSettings()); sealSeam(data); applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data), sample = { value: 0, skin: 0 }, local = { s: 0, t: 0 }
  const tallies = Object.fromEntries(LINES.map(l => [l, { n: 0, lifted: 0, most: 0, at: '' }])) as Record<Line, Tally>
  const row: Row = { id, seed, land: 0, others: 0, corners: 0, astray: 0, tallies }
  /** How far the guard would put up a car that stands at this height, as ProceduralTerrain.guardSupport answers it. */
  const lift = (x: number, y: number, z: number): number => {
    const ref = y + ASK, h = sampler.heightAt(x, z), s = supportBelowAt(data, x, ref, z, h)
    if (s.kind === 'none' && !(ref < h && buriedInCaveRock(data, x, ref, z, h))) return 0
    return s.y - y > DEPTH ? s.y - y : 0
  }
  const count = (line: Line, x: number, y: number, z: number): void => {
    const t = tallies[line], up = lift(x, y, z); t.n++
    if (up > 0) { t.lifted++; if (up > t.most) { t.most = up; t.at = `${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}` } }
  }
  for (const c of data.caverns ?? []) {
    const volume = buildCavernVolume(data, c), p = Float64Array.from(volume.collider.vertices), n = volume.rock.normals
    // The mesh is measured from the cave's centre.
    for (let i = 0; i < p.length; i += 3) { p[i] += c.centreX; p[i + 2] += c.centreZ }
    const value = (f: typeof rockField, x: number, y: number, z: number): number => { toLocal(c, x, z, local); return f(c, local.s, local.t, y, cavernRoofAt(data, c, x, z), sample).value }
    const overFloor = (x: number, y: number, z: number): boolean => { toLocal(c, x, z, local); return y > floorAt(c, local.s) + FLOOR_LIFT + 0.4 && y > sampler.heightAt(x, z) - 60 }
    if (c.realHole) row.land++; else row.others++
    // Which way the normals look: into the air.
    let way = 0
    for (let i = 0; i < p.length; i += 300) way += Math.sign(value(rockField, p[i] - n[i], p[i + 1] - n[i + 1], p[i + 2] - n[i + 2]) - value(rockField, p[i] + n[i], p[i + 1] + n[i + 1], p[i + 2] + n[i + 2]))
    const out = way < 0 ? -1 : 1, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2]
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[i + k]); hi[k] = Math.max(hi[k], p[i + k]) }
      const away = Math.abs(value(rockField, x, y, z)); row.corners++; if (away > 8) row.astray++
      const ax = x + out * 0.6 * n[i], ay = y + out * 0.6 * n[i + 1], az = z + out * 0.6 * n[i + 2]
      if (overFloor(ax, ay, az)) {
        if (value(rockField, ax, ay, az) < -0.2) count(c.realHole ? 'air' : 'other', ax, ay, az)
        // The hill's skin dives under the ground by design: with ground still over it no car comes there.
        else if (away > 0.9 && !(c.realHole ? terrainSurfaceAt(data, ax, az) > ay && surfaceField(data, c, ax, az) >= 0 : sampler.heightAt(ax, az) > ay)) count('off', ax, ay, az)
      }
      if (!c.realHole) continue
      const bx = x - out * 1.6 * n[i], by = y - out * 1.6 * n[i + 1], bz = z - out * 1.6 * n[i + 2]
      if (value(rockField, bx, by, bz) <= 1.2) continue
      count('control', bx, by, bz)
      tallies.wall.n++; if (buriedInCaveRock(data, bx, by, bz, sampler.heightAt(bx, bz))) tallies.wall.lifted++
    }
    if (before) for (let x = lo[0]; x <= hi[0]; x += 1) for (let z = lo[2]; z <= hi[2]; z += 1) {
      const roof = cavernRoofAt(data, c, x, z); toLocal(c, x, z, local)
      const { s, t } = local
      for (let y = Math.max(lo[1], floorAt(c, s) + FLOOR_LIFT + 0.4); y <= Math.min(hi[1], roof + 6); y += 0.75)
        if (rockField(c, s, t, y, roof, sample).value < -0.1 && before(c, s, t, y, roof, sample).value > 0) count('cleared', x, y, z)
    }
    if (c.realHole) for (const k of c.skylights ?? []) for (let dx = -9; dx <= 9; dx += 0.5) for (let dz = -9; dz <= 9; dz += 0.5) {
      const x = k.worldX + dx, z = k.worldZ + dz, h = terrainSurfaceAt(data, x, z)
      if (surfaceField(data, c, x, z) > -0.1) continue
      toLocal(c, x, z, local)
      const { s, t } = local
      for (const d of [0.4, 0.8, 1.2, 2, 3, 5, 8, 12, 18]) if (rockField(c, s, t, h - d, h, sample).value < -0.2 && overFloor(x, h - d, z)) count('shaft', x, h - d, z)
    }
  }
  return row
}

/** Runs the worlds in `jobs` processes of their own and gathers their rows. */
async function spread(): Promise<Row[]> {
  const mine = process.argv.slice(2).filter((a, i, all) => a !== '--jobs' && all[i - 1] !== '--jobs')
  const texts = await Promise.all(Array.from({ length: jobs }, (_, i) => new Promise<string>((done, fail) => {
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...mine, '--part', `${i}/${jobs}`], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''; child.stdout.on('data', d => { text += d }); child.on('error', fail)
    child.on('close', code => code ? fail(new Error(`part ${i} ended with ${code}`)) : done(text))
  })))
  return texts.flatMap(t => t.split('\n').filter(l => l.startsWith('{"id"')).map(l => JSON.parse(l) as Row))
}

const list = worlds()
let rows: Row[]
if (jobs > 1) rows = await spread()
else { const before = against ? await shapeOf(against) : null; rows = list.filter((_, i) => i % parts === part).map(w => survey(...w, before)) }
if (arg('part')) { for (const r of rows) console.log(JSON.stringify(r)); process.exit(0) }
if (rows.length !== list.length) throw new Error(`${rows.length} of ${list.length} worlds came back`)

const total = (rs: Row[], line: Line): Tally => rs.reduce((a, r) => { const t = r.tallies[line]; return { n: a.n + t.n, lifted: a.lifted + t.lifted, most: Math.max(a.most, t.most), at: t.most > a.most ? `${r.id} ${r.seed}: ${t.at}` : a.at } }, { n: 0, lifted: 0, most: 0, at: '' })
const sum = (f: (r: Row) => number): number => rows.reduce((a, r) => a + f(r), 0)
console.log(`${rows.length} worlds, ${sum(r => r.land)} land caves, ${sum(r => r.others)} others, ${sum(r => r.corners)} corners of driving mesh.\n`)
console.log('| Points | Lift a car | Of | Most, m | Where |\n| --- | --- | --- | --- | --- |')
for (const l of LINES) { const t = total(rows, l); if (l !== 'cleared' || against) console.log(l === 'wall' ? `| wall (reads solid) | ${t.lifted} | ${t.n} | | |` : `| ${l} | ${t.lifted} | ${t.n} | ${t.most.toFixed(1)} | ${t.at} |`) }
console.log(''); for (const r of rows) for (const l of ['air', 'other', 'shaft', 'off', 'cleared'] as const) if (r.tallies[l].lifted) console.log(`- ${r.id} ${r.seed}, ${l}: ${r.tallies[l].lifted}, up to ${r.tallies[l].most.toFixed(2)} m at ${r.tallies[l].at}`)
const faults = [total(rows, 'cleared').lifted && 'a car is lifted in rock that was cleared', total(rows, 'off').lifted && 'a car is lifted where the mesh lies off the shape',
  total(rows, 'wall').lifted !== total(rows, 'wall').n && 'a wall does not read solid', !total(rows, 'control').lifted && 'the control found nothing: this report cannot see a fault',
  sum(r => r.astray) > sum(r => r.corners) * 0.001 && 'the mesh does not lie on its caves'].filter(Boolean)
console.log(faults.length ? `\nFAULT: ${faults.join('; ')}.` : '\nNo fault.')
process.exit(faults.length ? 1 : 0)
