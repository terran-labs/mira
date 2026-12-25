/**
 * Forest maps for #1044: a fresh Alpine world from above with its kinds of forest, every tree a dot
 * at its true crown size, a closer sheet of each redwood grove, and a table of what was planted.
 *
 *   npx tsx tools/forest-kinds-map.ts <outDir> <seed>[:<planted hectares before>] ...
 *
 * The hectares before, from an earlier report, give the change in planted ground. One world takes
 * about five seconds on one thread. It reports and never judges.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { freshwaterLakesOf } from '../src/world/terrain/forestLayout'
import { SPECIES, TREE_STRIDE } from '../src/world/terrain/forest'
import { ROAD_FLAT_HALF } from '../src/world/terrain/roadConstants'
import { LOG_HEADINGS, REDWOOD_LOG, logHeading, FOREST_KIND, PINE_CROWN_RADIUS, REDWOOD_FLARE_RADIUS, REDWOOD_YOUNG_FOOT_RADIUS, forestKindWeights, forestKindsOf, newKindWeights } from '../src/world/terrain/forestKinds'
import { FERN_STRIDE, GROVE_FERN, groveFernSites } from '../src/world/terrain/groveFernSites'
import { fernReaches } from '../src/world/terrain/groveFerns'
import { presetCell, type QualityLevel } from '../src/core/quality'
import { HeightSampler } from '../src/world/terrain/sampler'
import { sampleGrid } from '../src/world/terrain/surface'
import { wrapDelta } from '../shared/wrap'

const [outDir, ...seedArgs] = process.argv.slice(2)
const seeds = seedArgs.map(a => Number(a.split(':')[0])).filter(Number.isFinite)
const plantedBefore = new Map(seedArgs.filter(a => a.includes(':')).map(a => [Number(a.split(':')[0]), Number(a.split(':')[1])] as const))
if (!outDir || !seeds.length) { console.error('usage: forest-kinds-map.ts <outDir> <seed>...'); process.exit(1) }
mkdirSync(outDir, { recursive: true })

/** Metres per pixel. */
const WORLD_MPP = 1.6
/** Crown radius in metres at scale 1, by species, and the map colour. */
const LOOK: Record<number, { crown: number; rgb: [number, number, number]; kind: number }> = {
  [SPECIES.alpineFir]: { crown: 3.4, rgb: [22, 92, 44], kind: FOREST_KIND.firHemlock },
  [SPECIES.alpineHemlock]: { crown: 3.6, rgb: [40, 122, 92], kind: FOREST_KIND.firHemlock },
  [SPECIES.broadleaf]: { crown: 3.8, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
  [SPECIES.alpineKrum]: { crown: 2.2, rgb: [150, 80, 215], kind: FOREST_KIND.treeline },
  [SPECIES.bush]: { crown: 1.2, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
  [SPECIES.redwood]: { crown: 9.0, rgb: [170, 40, 28], kind: FOREST_KIND.redwood },
  [SPECIES.redwoodYoung]: { crown: 6.5, rgb: [215, 80, 60], kind: FOREST_KIND.redwood },
  [SPECIES.alpinePine]: { crown: 3.6, rgb: [235, 135, 20], kind: FOREST_KIND.pine },
  [SPECIES.aspen]: { crown: 2.6, rgb: [250, 215, 0], kind: FOREST_KIND.aspen },
  [SPECIES.cottonwood]: { crown: 4.0, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
  [SPECIES.willow]: { crown: 3.5, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
}
const KIND_NAMES = ['open', 'redwood', 'fir+hemlock', 'pine', 'aspen', 'bank', 'treeline']

function build(seed: number): { data: TerrainData; forestMs: number; totalMs: number } {
  applyPlanet('alpine', seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const settings = currentTerrainSettings()
  // Processor time, not the clock: a busy machine moves it far less.
  const before = process.cpuUsage()
  const data = generateTerrain(seed, settings)
  const used = process.cpuUsage(before)
  return { data, forestMs: data.timings.forest as number, totalMs: (used.user + used.system) / 1000 }
}

/** A square of the world from above: the whole of it, or `span` metres about a point at `mpp` metres a pixel. */
function render(data: TerrainData, view?: { x: number; z: number; span: number; mpp: number }): Buffer {
  const size = data.size, half = size / 2
  const MPP = view?.mpp ?? WORLD_MPP, span = view?.span ?? size, vx = view?.x ?? 0, vz = view?.z ?? 0
  const w = Math.round(span / MPP)
  const px = Buffer.alloc(w * w * 3)
  const res = data.resolution, period = res - 1
  const hAt = (x: number, z: number): number => {
    const fx = (x + half) / data.cell, fz = (z + half) / data.cell
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
    const g = (a: number, b: number) => data.heights[(((b % period) + period) % period) * res + (((a % period) + period) % period)]
    return (g(ix, iz) * (1 - tx) + g(ix + 1, iz) * tx) * (1 - tz) + (g(ix, iz + 1) * (1 - tx) + g(ix + 1, iz + 1) * tx) * tz
  }
  const lakes = freshwaterLakesOf(data)
  const tint = forestKindsOf(data)
  const tw = newKindWeights()
  let top = 1
  for (let i = 0; i < data.heights.length; i++) if (data.heights[i] > top) top = data.heights[i]
  for (let pz = 0; pz < w; pz++) for (let pxl = 0; pxl < w; pxl++) {
    const x = vx - span / 2 + (pxl + 0.5) * MPP, z = vz - span / 2 + (pz + 0.5) * MPP
    const y = hAt(x, z)
    const gx = (hAt(x + 3, z) - hAt(x - 3, z)) / 6, gz = (hAt(x, z + 3) - hAt(x, z - 3)) / 6
    // Light from the north west, as on a printed map.
    const len = Math.sqrt(gx * gx + gz * gz + 1)
    const shade = Math.min(1.12, Math.max(0.62, 0.86 + 0.42 * (gx + gz) / len))
    // Low ground pale green, rising through buff to grey rock and snow.
    const e = Math.min(1, y / (top * 0.6))
    const ramp = [[0, 214, 226, 196], [0.12, 226, 224, 190], [0.3, 214, 200, 172], [0.5, 190, 186, 180], [0.8, 244, 245, 250], [1, 250, 250, 255]]
    let r = 0, g = 0, b = 0
    for (let k = 0; k + 1 < ramp.length; k++) if (e >= ramp[k][0] && e <= ramp[k + 1][0]) {
      const u = (e - ramp[k][0]) / (ramp[k + 1][0] - ramp[k][0])
      r = ramp[k][1] + (ramp[k + 1][1] - ramp[k][1]) * u; g = ramp[k][2] + (ramp[k + 1][2] - ramp[k][2]) * u; b = ramp[k][3] + (ramp[k + 1][3] - ramp[k][3]) * u
    }
    {
      // The kind of forest the ground would hold, as a wash under the trees.
      forestKindWeights(tint, x, z, tw)
      const wash = (rgb: number[], a: number) => { r += (rgb[0] - r) * a; g += (rgb[1] - g) * a; b += (rgb[2] - b) * a }
      wash([255, 170, 60], 0.32 * tw.pine * (1 - tw.redwood) * (1 - tw.aspen)); wash([225, 70, 50], 0.3 * tw.redwood); wash([250, 230, 40], 0.4 * tw.aspen)
    }
    r *= shade; g *= shade; b *= shade
    const wrap = (v: number) => ((Math.round((v + half) / data.cell) % period) + period) % period
    const i = wrap(z) * res + wrap(x)
    if (data.roadDist[i] < ROAD_FLAT_HALF) { r = 120; g = 96; b = 84 }
    for (const lake of lakes) {
      const dx = wrapDelta(lake.x, x, size), dz = wrapDelta(lake.z, z, size)
      if (dx * dx + dz * dz < lake.radius * lake.radius && y < lake.elevation) { r = 70; g = 120; b = 205 }
    }
    const o = (pz * w + pxl) * 3
    px[o] = Math.min(255, r); px[o + 1] = Math.min(255, g); px[o + 2] = Math.min(255, b)
  }
  const disc = (x: number, z: number, radius: number, rgb: readonly [number, number, number], ring = 0) => {
    const cx = (wrapDelta(vx, x, size) + span / 2) / MPP, cz = (wrapDelta(vz, z, size) + span / 2) / MPP, rp = Math.max(0.6, radius / MPP), reach = Math.ceil(rp) + 1
    for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
      const ix = Math.floor(cx) + dx, iz = Math.floor(cz) + dz
      const d = Math.hypot(ix + 0.5 - cx, iz + 0.5 - cz)
      if (d > rp || (ring && d < rp - ring)) continue
      if (ix < 0 || iz < 0 || ix >= w || iz >= w) continue
      const o = (iz * w + ix) * 3
      px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]
    }
  }
  for (const river of data.lava.rivers) {
    for (let i = 0; i + 1 < river.points.length; i++) {
      const a = river.points[i], dx = wrapDelta(a.x, river.points[i + 1].x, size), dz = wrapDelta(a.z, river.points[i + 1].z, size)
      const steps = Math.ceil(Math.hypot(dx, dz) / MPP)
      if (Math.abs(wrapDelta(vx, a.x, size)) > span || Math.abs(wrapDelta(vz, a.z, size)) > span) continue
      for (let k = 0; k <= steps; k++) disc(a.x + dx * k / steps, a.z + dz * k / steps, Math.max(2.4, river.width / 2), [50, 100, 220])
    }
  }
  const t = data.trees
  // Small crowns over large, so a giant does not hide what stands beside it.
  const order = [...Array(t.length / TREE_STRIDE).keys()].sort((a, b) => (LOOK[t[b * 5 + 4]]?.crown ?? 1) * t[b * 5 + 3] - (LOOK[t[a * 5 + 4]]?.crown ?? 1) * t[a * 5 + 3])
  for (const k of order) {
    const i = k * TREE_STRIDE, look = LOOK[t[i + 4]]
    if (t[i + 4] === SPECIES.redwoodLog) {
      // A fallen log: a pale bar along the way it lies, its root plate the wider end.
      const dir = LOG_HEADINGS[logHeading(t[i], t[i + 2], data.seed)]
      for (let at = -1; at <= 1; at += 0.125) {
        disc(t[i] + dir[0] * at * REDWOOD_LOG.half * t[i + 3], t[i + 2] + dir[1] * at * REDWOOD_LOG.half * t[i + 3],
          (at < -0.8 ? REDWOOD_LOG.rootRadius : REDWOOD_LOG.radius) * t[i + 3], [240, 205, 150])
      }
    }
    if (!look) continue
    // A bank tree takes the bank's colour whatever its species: an aspen outside every clone is one.
    const bankAspen = t[i + 4] === SPECIES.aspen && !(forestKindWeights(tint, t[i], t[i + 2], tw).aspen > 0.02)
    // A pine outside every park is one of the wood's own, a muted olive among the firs.
    const woodPine = t[i + 4] === SPECIES.alpinePine && !(forestKindWeights(tint, t[i], t[i + 2], tw).pine > 0.02)
    disc(t[i], t[i + 2], look.crown * t[i + 3], bankAspen ? [60, 200, 215] : woodPine ? [96, 118, 44] : look.rgb)
    if (t[i + 4] === SPECIES.redwood) disc(t[i], t[i + 2], REDWOOD_FLARE_RADIUS * t[i + 3], [60, 12, 8])
    if (t[i + 4] === SPECIES.redwoodYoung) disc(t[i], t[i + 2], REDWOOD_YOUNG_FOOT_RADIUS * t[i + 3], [60, 12, 8])
  }
  // The large ferns of the grove floor, each at its frond reach.
  const ferns = fernsOf(data)
  for (let i = 0; i < ferns.length; i += FERN_STRIDE) disc(ferns[i], ferns[i + 2], GROVE_FERN.reach * ferns[i + 3], [150, 255, 90])
  for (const pad of data.layout.spawns) { disc(pad.x, pad.z, 30, [255, 0, 200], 3); disc(pad.x, pad.z, 5, [255, 0, 200]) }
  {
    const kinds = tint
    for (const grove of kinds.groves) disc(grove.x, grove.z, grove.radius, grove.pad ? [255, 0, 200] : grove.forest ? [255, 230, 60] : [255, 255, 255], 1.7)
    for (const stump of kinds.stumps) disc(stump.x, stump.z, stump.radius, [250, 235, 200])
    for (const park of kinds.parks) disc(park.x, park.z, park.radius, [235, 135, 20], 1.7)
    // A fir and hemlock wood: a pale green ring at its nominal radius.
    for (const wood of kinds.woods) disc(wood.x, wood.z, wood.radius, [150, 255, 170], 1.7)
  }
  return px
}

const fernCache = new WeakMap<TerrainData, Float32Array>()
function fernsOf(data: TerrainData): Float32Array {
  let ferns = fernCache.get(data)
  if (!ferns) fernCache.set(data, ferns = groveFernSites(data, new HeightSampler(data)))
  return ferns
}

function stats(data: TerrainData) {
  const size = data.size, half = size / 2, cell = 2, n = Math.round(size / cell)
  const t = data.trees
  const kinds = forestKindsOf(data)
  const w = newKindWeights()
  const trees = new Array(7).fill(0), masks = Array.from({ length: 7 }, () => new Uint8Array(n * n))
  const all = new Uint8Array(n * n)
  const paint = (mask: Uint8Array, x: number, z: number, r: number) => {
    const cx = (x + half) / cell, cz = (z + half) / cell, rp = r / cell, reach = Math.ceil(rp)
    for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
      const ix = Math.floor(cx) + dx, iz = Math.floor(cz) + dz
      if (Math.hypot(ix + 0.5 - cx, iz + 0.5 - cz) > rp) continue
      mask[(((iz % n) + n) % n) * n + (((ix % n) + n) % n)] = 1
    }
  }
  const redwoods: { x: number; z: number; flare: number }[] = []
  const parkPines: { x: number; z: number; crown: number }[] = []
  let woodPines = 0
  // Each fir wood and the redwood forest, by the same measure of planted ground.
  const firWoods = (kinds?.woods ?? []).map(wood => ({ x: Math.round(wood.x), z: Math.round(wood.z), radius: Math.round(wood.radius), trees: 0, mask: new Uint8Array(n * n) }))
  const forestMask = new Uint8Array(n * n)
  const nearestPatch = (patches: readonly { x: number; z: number; radius: number }[], x: number, z: number): number => {
    let best = -1, bestD = Infinity
    for (let k = 0; k < patches.length; k++) {
      const d = Math.hypot(wrapDelta(patches[k].x, x, size), wrapDelta(patches[k].z, z, size)) / patches[k].radius
      if (d < bestD) { bestD = d; best = k }
    }
    return best
  }
  for (let i = 0; i < t.length; i += TREE_STRIDE) {
    const look = LOOK[t[i + 4]]
    if (!look) continue
    let kind = look.kind
    // An aspen outside every clone is a bank tree.
    if (t[i + 4] === SPECIES.aspen && kinds && !(forestKindWeights(kinds, t[i], t[i + 2], w).aspen > 0.02)) kind = FOREST_KIND.bank
    const woodPine = t[i + 4] === SPECIES.alpinePine && !(forestKindWeights(kinds, t[i], t[i + 2], w).pine > 0.02)
    if (woodPine) { kind = FOREST_KIND.firHemlock; woodPines++ } else if (t[i + 4] === SPECIES.alpinePine) parkPines.push({ x: t[i], z: t[i + 2], crown: PINE_CROWN_RADIUS * t[i + 3] })
    trees[kind]++
    // Planted ground: under a crown or within 4 m of one.
    paint(masks[kind], t[i], t[i + 2], look.crown * t[i + 3] + 4)
    paint(all, t[i], t[i + 2], look.crown * t[i + 3] + 4)
    if (kind === FOREST_KIND.firHemlock && firWoods.length && forestKindWeights(kinds, t[i], t[i + 2], w).wood > 0.25) {
      const wood = firWoods[nearestPatch(kinds.woods, t[i], t[i + 2])]
      wood.trees++
      paint(wood.mask, t[i], t[i + 2], look.crown * t[i + 3] + 4)
    }
    if (kind === FOREST_KIND.redwood && kinds.groves[nearestPatch(kinds.groves, t[i], t[i + 2])]?.forest) paint(forestMask, t[i], t[i + 2], look.crown * t[i + 3] + 4)
    if (t[i + 4] === SPECIES.redwood || t[i + 4] === SPECIES.redwoodYoung) redwoods.push({ x: t[i], z: t[i + 2], flare: (t[i + 4] === SPECIES.redwood ? REDWOOD_FLARE_RADIUS : REDWOOD_YOUNG_FOOT_RADIUS) * t[i + 3] })
  }
  const ha = (mask: Uint8Array) => { let c = 0; for (let i = 0; i < mask.length; i++) c += mask[i]; return c * cell * cell / 10000 }
  let gap = Infinity
  for (let a = 0; a < redwoods.length; a++) for (let b = a + 1; b < redwoods.length; b++) {
    const d = Math.hypot(wrapDelta(redwoods[a].x, redwoods[b].x, size), wrapDelta(redwoods[a].z, redwoods[b].z, size)) - redwoods[a].flare - redwoods[b].flare
    if (d < gap) gap = d
  }
  // Pines: the tightest pair, as a multiple of the sum of their crown radii.
  const pinesAt = parkPines
  let pineGap = Infinity
  for (let a = 0; a < pinesAt.length; a++) for (let b = a + 1; b < pinesAt.length; b++) {
    const d = Math.hypot(wrapDelta(pinesAt[a].x, pinesAt[b].x, size), wrapDelta(pinesAt[a].z, pinesAt[b].z, size)) / (pinesAt[a].crown + pinesAt[b].crown)
    if (d < pineGap) pineGap = d
  }
  // The avenue: giants whose foot stands within 12 m of a road's verge, and the nearest foot to any verge.
  let avenue = 0, verge = Infinity
  for (let i = 0; i < t.length; i += TREE_STRIDE) {
    if (t[i + 4] !== SPECIES.redwood) continue
    let best = Infinity
    for (const road of data.roads) {
      const pts = road.points, count = road.closed ? pts.length : pts.length - 1
      for (let k = 0; k < count; k++) {
        const a = pts[k], b = pts[(k + 1) % pts.length]
        const dx = wrapDelta(a.x, b.x, size), dz = wrapDelta(a.z, b.z, size), px = wrapDelta(a.x, t[i], size), pz = wrapDelta(a.z, t[i + 2], size)
        const u = Math.max(0, Math.min(1, (px * dx + pz * dz) / (dx * dx + dz * dz || 1)))
        best = Math.min(best, Math.hypot(px - dx * u, pz - dz * u) - road.width / 2 - REDWOOD_FLARE_RADIUS * t[i + 3])
      }
    }
    if (best < 12) avenue++
    verge = Math.min(verge, best)
  }
  const pad = data.layout.spawns[0]
  let nearestTree = Infinity
  for (const r of redwoods) nearestTree = Math.min(nearestTree, Math.hypot(wrapDelta(pad.x, r.x, size), wrapDelta(pad.z, r.z, size)))
  const groves = (kinds?.groves ?? []).map(g => {
    const count = g.trees ?? 0
    return { x: Math.round(g.x), z: Math.round(g.z), radius: Math.round(g.radius), score: +g.score.toFixed(2), pad: !!g.pad, forced: !!g.forced, forest: !!g.forest, trees: count,
      fromPad: Math.round(Math.hypot(wrapDelta(pad.x, g.x, size), wrapDelta(pad.z, g.z, size))) }
  })
  const clones = (kinds?.clones ?? []).map(c => c.trees ?? 0)
  const prospects = String(kinds?.prospects.groves.length ?? 0)
  const fernStart = performance.now()
  const fernSites = groveFernSites(data, new HeightSampler(data))
  const ferns = { count: fernSites.length / FERN_STRIDE, tip: Infinity, ms: performance.now() - fernStart }
  for (let i = 0; i < fernSites.length; i += FERN_STRIDE) {
    ferns.tip = Math.min(ferns.tip, sampleGrid(data, data.roadDist, fernSites[i], fernSites[i + 2]) - GROVE_FERN.reach * fernSites[i + 3])
  }
  // Ferns a player beside each giant has in reach, at the level that draws ferns the least far.
  let fernReach = Infinity
  for (const profile of ['desktop', 'mobile'] as const) {
    for (let level = 0; level <= 5; level++) fernReach = Math.min(fernReach, fernReaches(Number(presetCell('trees.coniferMidReach', level as QualityLevel, profile))).far)
  }
  const inReach: number[] = []
  for (let i = 0; i < t.length; i += TREE_STRIDE) {
    if (t[i + 4] !== SPECIES.redwood) continue
    let near = 0
    for (let f = 0; f < fernSites.length; f += FERN_STRIDE) if (Math.hypot(wrapDelta(t[i], fernSites[f], size), wrapDelta(t[i + 2], fernSites[f + 2], size)) < fernReach) near++
    inReach.push(near)
  }
  inReach.sort((a, b) => a - b)
  const fernsNear = { reach: fernReach, least: inReach[0] ?? 0, median: inReach[inReach.length >> 1] ?? 0, most: inReach[inReach.length - 1] ?? 0 }
  let fernWidth = 0
  for (let i = 0; i < fernSites.length; i += FERN_STRIDE) fernWidth += 2 * GROVE_FERN.reach * fernSites[i + 3]
  fernWidth /= Math.max(1, ferns.count)
  return { ferns, fernsNear, fernWidth, total: t.length / TREE_STRIDE, trees, ha: masks.map(ha), planted: ha(all), gap, nearestTree, groves, clones, prospects, parks: (kinds?.parks ?? []).map(p => p.trees ?? 0), pineGap, avenue, verge, logs: kinds?.logs ?? 0, stumps: kinds?.stumps.length ?? 0, woodPines, tally: kinds.tally, cloneSites: kinds.prospects.clones.length,
    firWoods: firWoods.map(wood => ({ x: wood.x, z: wood.z, radius: wood.radius, trees: wood.trees, ha: ha(wood.mask) })), forestHa: ha(forestMask), firErode: kinds.firErode }
}

const report: string[] = []
for (const seed of seeds) {
  const made = build(seed)
  const w = Math.round(made.data.size / WORLD_MPP)
  await sharp(render(made.data), { raw: { width: w, height: w, channels: 3 } }).jpeg({ quality: 90 }).toFile(`${outDir}/alpine-${seed}-kinds.jpg`)
  const b = stats(made.data)
  // Each grove closer, at 0.4 m a pixel, so single trunks, the avenue and the rings can be judged.
  for (let k = 0; k < b.groves.length; k++) {
    const g = b.groves[k], span = Math.max(360, Math.round(g.radius * 2.7)), mpp = 0.4, side = Math.round(span / mpp)
    await sharp(render(made.data, { x: g.x, z: g.z, span, mpp }), { raw: { width: side, height: side, channels: 3 } }).jpeg({ quality: 86 }).toFile(`${outDir}/alpine-${seed}-grove${k}.jpg`)
  }
  const before = plantedBefore.get(seed)
  const lines = [`## Alpine ${seed}`, '', '| Kind | Trees | Hectares |', '|---|---|---|']
  for (let k = 1; k < 7; k++) lines.push(`| ${KIND_NAMES[k]} | ${b.trees[k]} | ${b.ha[k].toFixed(2)} |`)
  lines.push(`| all | ${b.total} | ${b.planted.toFixed(2)}${before ? ` (${((b.planted / before - 1) * 100).toFixed(1)}% on ${before.toFixed(2)} before)` : ''} |`, '')
  lines.push(`Redwood groves ${b.groves.length}: ${b.groves.map(g => `${g.trees} trees at (${g.x}, ${g.z}) r ${g.radius} m, score ${g.score}, ${g.fromPad} m from the pad${g.pad ? ' [pad grove]' : ''}${g.forest ? ' [forest]' : ''}${g.forced ? ' [forced]' : ''}`).join('; ')}.`)
  lines.push(`Nearest redwood trunk to the pad ${b.nearestTree.toFixed(0)} m. Least gap between redwood trunks ${b.gap.toFixed(1)} m. Aspen clones ${b.clones.length} (stems ${b.clones.join(', ')}; of ${b.cloneSites} sites surveyed ${b.tally.clonesAtEdge} lie at a wood's edge, and ${b.tally.aspenStems} stems stood in them). Pine parks ${b.parks.length} (pines ${b.parks.join(', ')}), and ${b.woodPines} pines among the firs and hemlocks, counted with that wood; tightest pair of park pines ${b.pineGap.toFixed(2)} times the sum of their crown radii. Avenue: ${b.avenue} giants with a foot within 12 m of a road's verge, the nearest ${b.verge.toFixed(1)} m off it. Ring stumps ${b.stumps}. Fallen logs ${b.logs}. Large ferns ${b.ferns.count}, ${b.fernWidth.toFixed(2)} m across on average, the nearest frond tip ${b.ferns.tip.toFixed(1)} m from a road's centre line, placed in ${b.ferns.ms.toFixed(1)} ms. Within ${b.fernsNear.reach} m of a giant's foot (the least far any level draws them): ${b.fernsNear.least} at the fewest, ${b.fernsNear.median} at the median, ${b.fernsNear.most} at the most. Grove sites surveyed: ${b.prospects}.`)
  lines.push(`Fir and hemlock woods ${b.firWoods.length}: ${b.firWoods.map(wood => `${wood.trees} trees planting ${wood.ha.toFixed(2)} ha at (${wood.x}, ${wood.z}) r ${wood.radius} m`).join('; ')}. The redwood forest plants ${b.forestHa.toFixed(2)} ha. The copses between are worn back at stand density ${b.firErode.toFixed(3)}.`)
  lines.push(`Whole world build, processor time ${made.totalMs.toFixed(0)} ms; forest pass on the clock ${made.forestMs.toFixed(0)} ms (not a quiet measurement).`, '')
  report.push(lines.join('\n'))
  console.log(lines.join('\n'))
}
writeFileSync(`${outDir}/report-${seeds.join('-')}.md`, report.join('\n'))
