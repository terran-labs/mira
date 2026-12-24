/**
 * What the mountain gives a summit place that is not a full disc (#1009).
 *
 * On 24 December 2026 three worlds (Volcanic, Obsidian and Ares, seed 349433) had no room within
 * 120 m of the landing for a 12 m bench: the fill ran to 10 m or the cut face past 14 m. The
 * lead's question: would a smaller place beside the road fit where a disc does not? This prints,
 * every --step metres down the climb from the landing to --back metres, the ground as the roads
 * pass found it (before any road was graded) against the road's own height there, so each shape
 * can be read off it:
 *
 *   the cross-section   ground minus road height at offsets across the road, crater side (-) to
 *                       view side (+), metres from the centreline. The road's flat is 9.5 m
 *                       either side, so the figures at -9.5 and +9.5 are the cut and the fill
 *                       the climb already has there.
 *   lens      (a)       a half lens on the view side: 20 m along the road, 8 m deep at its middle;
 *   lay-by    (b)       the road widened 6 m on the view side for 25 m;
 *   crater    (c)       the same widening on the crater side, with how high the lip stands over
 *                       the road between the road and the crater and how far off it is.
 *
 * For each shape: the deepest fill and the highest cut at its outer edge (m), and the earth moved
 * (cubic metres, cut and fill apart). `view` is what the summit rule would read for a 12 m disc
 * 3 m to the view side of the centreline, which is the disc a lay-by and the road's flat hold
 * between them (9.5 + 9.5 + 6 = 25 m across). Fill on ground steeper than the bank (38 degrees)
 * never meets the hillside: `sideSlopeDeg` says where that is so.
 *
 *   npx tsx tools/summit-cross-section.ts --kind volcanic --seed 349433
 *   npx tsx tools/summit-cross-section.ts --kind obsidian --seed 349433 --back 160 --step 8
 *
 * Roads that arrive are on, so the climb is the one the summit rule saw (whole where the top was
 * left classic, cut short where a place was laid). A report, not a check.
 */
import { params } from '../shared/params'
import { applyPlanet } from '../src/world/planets'
import { defaultPasses, generateTerrain, rimRadius, type TerrainData } from '../src/world/terrain/generate'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const kind = arg('--kind') ?? 'volcanic'
const seed = Number(arg('--seed') ?? 349433)
const step = Number(arg('--step') ?? 8)
const back = Number(arg('--back') ?? 120)
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })

applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
for (const [id, value] of sets) params.set(id, value)

// The ground as the roads pass found it.
let natural: Float32Array | null = null
const passes = defaultPasses().map(pass => ({
  name: pass.name,
  run(data: TerrainData) {
    if (pass.name === 'roads') natural = data.heights.slice()
    pass.run(data)
  },
}))
const world = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 1 }, { passes })
const ground = natural as Float32Array | null
if (!ground) throw new Error('no roads pass ran')
const n = world.resolution, c = world.cell, half = world.size / 2
/** The natural ground at a point: the four cells round it, blended. */
function g(x: number, z: number): number {
  const fx = Math.min(n - 1.001, Math.max(0, (x + half) / c)), fz = Math.min(n - 1.001, Math.max(0, (z + half) / c))
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j
  const k = j * n + i
  return (ground![k] * (1 - u) + ground![k + 1] * u) * (1 - w) + (ground![k + n] * (1 - u) + ground![k + n + 1] * u) * w
}

const v = world.layout.volcano
const climb = world.roads.find(road => road.kind === 'volcano')
if (!climb) throw new Error(`${kind} seed ${seed} has no climb`)
const road = climb.points, top = road.length - 1
const along = new Float64Array(road.length)
for (let i = 1; i <= top; i++) along[i] = along[i - 1] + Math.hypot(road[i].x - road[i - 1].x, road[i].z - road[i - 1].z)
const before = (k: number, metres: number) => { let j = k; while (j > 0 && along[k] - along[j] < metres) j--; return j }
const after = (k: number, metres: number) => { let j = k; while (j < top && along[j] - along[k] < metres) j++; return j }

const summit = world.roadSummit
console.log(`${kind} seed ${seed}: the climb is ${Math.round(along[top])} m long and tops out at x ${Math.round(road[top].x)} z ${Math.round(road[top].z)} y ${road[top].y.toFixed(1)}, ${Math.round(Math.hypot(road[top].x - v.x, road[top].z - v.z))} m from the mountain's centre. Crater radius ${v.calderaRadius.toFixed(0)} m, rim crest at ${rimRadius(v).toFixed(0)} m. Summit place by the present rule: ${summit ? `${summit.where}${summit.refused ? ` (${summit.refused})` : ''}` : 'none'}.`)

const OFFSETS = [-25.5, -20, -15.5, -12, -9.5, 0, 9.5, 12, 15.5, 17.5, 21.5]
const FLAT = 9.5
const BANK_DEG = 38
const rows: Record<string, string | number>[] = []
const sections: Record<string, string | number>[] = []
for (let k = top; k >= 2 && along[top] - along[k] <= back; k = before(k, step)) {
  const p = road[k], a = road[before(k, 6)], b = road[after(k, 6)]
  const tl = Math.hypot(b.x - a.x, b.z - a.z) || 1
  const tx = (b.x - a.x) / tl, tz = (b.z - a.z) / tl
  // Across the road, pointing away from the mountain's centre: the view side.
  let nx = -tz, nz = tx
  if (nx * (p.x - v.x) + nz * (p.z - v.z) < 0) { nx = -nx; nz = -nz }
  const L = p.y
  const at = (s: number, w: number) => g(p.x + tx * s + nx * w, p.z + tz * s + nz * w) - L
  const down = Math.round(along[top] - along[k])

  const section: Record<string, string | number> = { mDown: down }
  for (const w of OFFSETS) section[w > 0 ? `+${w}` : `${w}`] = +at(0, w).toFixed(1)
  sections.push(section)

  /** Deepest fill, highest cut and earth moved over a patch sampled every 2 m. */
  const shape = (inside: (s: number, w: number) => boolean, s0: number, s1: number, w0: number, w1: number) => {
    let fill = 0, face = 0, fillVolume = 0, cutVolume = 0
    for (let s = s0; s <= s1 + 1e-6; s += 2) for (let w = w0; w <= w1 + 1e-6; w += 2) {
      if (!inside(s, w)) continue
      const d = at(s, w)
      if (-d > fill) fill = -d
      if (d > face) face = d
      if (d < 0) fillVolume += -d * 4; else cutVolume += d * 4
    }
    return { fill, face, fillVolume, cutVolume }
  }
  const lens = shape((s, w) => w <= FLAT + 8 * (1 - (s / 10) * (s / 10)) + 1e-6, -10, 10, FLAT, FLAT + 8)
  const layby = shape(() => true, -12.5, 12.5, FLAT, FLAT + 6)
  const crater = shape(() => true, -12.5, 12.5, -FLAT - 6, -FLAT)
  // The lip: the highest ground between the road's flat and the crater, straight across.
  const offCrater = Math.hypot(p.x - v.x, p.z - v.z) - v.calderaRadius
  let lip = -Infinity, lipAt = 0
  for (let w = FLAT; w <= Math.max(FLAT, offCrater); w += 1) {
    const d = at(0, -w)
    if (d > lip) { lip = d; lipAt = w }
  }
  // The view the summit rule would read for the 12 m disc a lay-by holds: ground 12 m and 24 m
  // beyond its edge more than 1 m below it, over the widest unbroken run of 24 bearings.
  const cx = p.x + nx * 3, cz = p.z + nz * 3
  let run = 0, widest = 0
  const open: boolean[] = []
  for (let d = 0; d < 24; d++) {
    const bx = Math.cos(d * Math.PI / 12), bz = Math.sin(d * Math.PI / 12)
    open.push(g(cx + bx * 24, cz + bz * 24) < L - 1 && g(cx + bx * 36, cz + bz * 36) < L - 1)
  }
  for (let d = 0; d < 48 && widest < 24; d++) { run = open[d % 24] ? run + 1 : 0; if (run > widest) widest = run }
  const slope = Math.atan2(at(0, -12) - at(0, 12), 24) * 180 / Math.PI
  rows.push({
    mDown: down, roadY: +L.toFixed(1), offCraterM: Math.round(offCrater), sideSlopeDeg: Math.round(slope), fillMeetsHill: slope < BANK_DEG ? 'yes' : 'NO',
    roadCutM: +Math.max(0, at(0, -FLAT)).toFixed(1), roadFillM: +Math.max(0, -at(0, FLAT)).toFixed(1),
    lensFillM: +lens.fill.toFixed(1), lensFaceM: +lens.face.toFixed(1), lensFillM3: Math.round(lens.fillVolume),
    laybyFillM: +layby.fill.toFixed(1), laybyFaceM: +layby.face.toFixed(1), laybyFillM3: Math.round(layby.fillVolume), laybyView: `${Math.round(widest / 24 * 100)}%`,
    craterFaceM: +crater.face.toFixed(1), craterFillM: +crater.fill.toFixed(1), craterCutM3: Math.round(crater.cutVolume),
    lipOverRoadM: +lip.toFixed(1), lipAtM: lipAt,
  })
}
console.log('Ground minus road height across the road at each point (m): crater side negative, view side positive, metres from the centreline. The road\'s flat ends at 9.5 either side.')
console.table(sections)
console.log('The shapes at each point. roadCutM and roadFillM: what the climb itself cuts and fills at the edges of its flat. lens: 20 m by 8 m on the view side. layby: 6 m wider on the view side for 25 m. crater: 6 m wider on the crater side for 25 m. FillM and FaceM are the deepest fill and highest cut within the shape; M3 the earth moved. fillMeetsHill NO: the ground falls away steeper than a fill bank lies, so a fill there never meets the hillside and needs a wall. lipOverRoadM: the highest ground between the road\'s flat and the crater, against the road, and how far from the centreline (a parapet is 1 to 3 m).')
console.table(rows)
