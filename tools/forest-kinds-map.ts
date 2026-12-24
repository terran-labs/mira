/**
 * Forest maps for #1044: a fresh Alpine world from above, today's planting beside the kinds of forest,
 * every tree a dot at its true crown size, with a table of what was planted.
 *
 *   npx tsx tools/forest-kinds-map.ts <outDir> <seed> [<seed> ...]
 *
 * One world takes about five seconds on one thread. It reports and never judges.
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
import { FOREST_KIND, REDWOOD_FLARE_RADIUS, REDWOOD_YOUNG_FOOT_RADIUS, forestKindWeights, forestKindsOf } from '../src/world/terrain/forestKinds'
import { wrapDelta } from '../shared/wrap'

const [outDir, ...seedArgs] = process.argv.slice(2)
const seeds = seedArgs.map(Number).filter(Number.isFinite)
if (!outDir || !seeds.length) { console.error('usage: forest-kinds-map.ts <outDir> <seed>...'); process.exit(1) }
mkdirSync(outDir, { recursive: true })

/** Metres per pixel. */
const MPP = 1.6
/** Crown radius in metres at scale 1, by species, and the map colour. */
const LOOK: Record<number, { crown: number; rgb: [number, number, number]; kind: number }> = {
  [SPECIES.alpineFir]: { crown: 3.4, rgb: [22, 92, 44], kind: FOREST_KIND.firHemlock },
  [SPECIES.alpineHemlock]: { crown: 3.6, rgb: [40, 122, 92], kind: FOREST_KIND.firHemlock },
  [SPECIES.broadleaf]: { crown: 3.8, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
  [SPECIES.alpineKrum]: { crown: 2.2, rgb: [150, 80, 215], kind: FOREST_KIND.treeline },
  [SPECIES.bush]: { crown: 1.2, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
  [SPECIES.redwood]: { crown: 7.5, rgb: [170, 40, 28], kind: FOREST_KIND.redwood },
  [SPECIES.redwoodYoung]: { crown: 4.5, rgb: [215, 80, 60], kind: FOREST_KIND.redwood },
  [SPECIES.alpinePine]: { crown: 3.6, rgb: [235, 135, 20], kind: FOREST_KIND.pine },
  [SPECIES.aspen]: { crown: 2.6, rgb: [250, 215, 0], kind: FOREST_KIND.aspen },
  [SPECIES.cottonwood]: { crown: 4.0, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
  [SPECIES.willow]: { crown: 3.5, rgb: [60, 200, 215], kind: FOREST_KIND.bank },
}
const KIND_NAMES = ['open', 'redwood', 'fir+hemlock', 'pine', 'aspen', 'bank', 'treeline']

function build(seed: number, forestKinds: number): { data: TerrainData; forestMs: number; totalMs: number } {
  applyPlanet('alpine', seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const settings = { ...currentTerrainSettings(), forestKinds }
  // Processor time, not the clock: a busy machine moves it far less.
  const before = process.cpuUsage()
  const data = generateTerrain(seed, settings)
  const used = process.cpuUsage(before)
  return { data, forestMs: data.timings.forest as number, totalMs: (used.user + used.system) / 1000 }
}

function render(data: TerrainData, withKinds: boolean): Buffer {
  const size = data.size, half = size / 2, w = Math.round(size / MPP)
  const px = Buffer.alloc(w * w * 3)
  const res = data.resolution, period = res - 1
  const hAt = (x: number, z: number): number => {
    const fx = (x + half) / data.cell, fz = (z + half) / data.cell
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
    const g = (a: number, b: number) => data.heights[(((b % period) + period) % period) * res + (((a % period) + period) % period)]
    return (g(ix, iz) * (1 - tx) + g(ix + 1, iz) * tx) * (1 - tz) + (g(ix, iz + 1) * (1 - tx) + g(ix + 1, iz + 1) * tx) * tz
  }
  const lakes = freshwaterLakesOf(data)
  const tint = withKinds ? forestKindsOf(data) : undefined
  const tw = { redwood: 0, aspen: 0, pine: 0 }
  let top = 1
  for (let i = 0; i < data.heights.length; i++) if (data.heights[i] > top) top = data.heights[i]
  for (let pz = 0; pz < w; pz++) for (let pxl = 0; pxl < w; pxl++) {
    const x = -half + (pxl + 0.5) * MPP, z = -half + (pz + 0.5) * MPP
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
    if (tint) {
      // The kind of forest the ground would hold, as a wash under the trees.
      forestKindWeights(tint, x, z, tw)
      const wash = (rgb: number[], a: number) => { r += (rgb[0] - r) * a; g += (rgb[1] - g) * a; b += (rgb[2] - b) * a }
      wash([255, 170, 60], 0.32 * tw.pine * (1 - tw.redwood) * (1 - tw.aspen)); wash([225, 70, 50], 0.3 * tw.redwood); wash([250, 230, 40], 0.4 * tw.aspen)
    }
    r *= shade; g *= shade; b *= shade
    const i = Math.round((z + half) / data.cell) * res + Math.round((x + half) / data.cell)
    if (data.roadDist[i] < ROAD_FLAT_HALF) { r = 120; g = 96; b = 84 }
    for (const lake of lakes) {
      const dx = wrapDelta(lake.x, x, size), dz = wrapDelta(lake.z, z, size)
      if (dx * dx + dz * dz < lake.radius * lake.radius && y < lake.elevation) { r = 70; g = 120; b = 205 }
    }
    const o = (pz * w + pxl) * 3
    px[o] = Math.min(255, r); px[o + 1] = Math.min(255, g); px[o + 2] = Math.min(255, b)
  }
  const disc = (x: number, z: number, radius: number, rgb: readonly [number, number, number], ring = 0) => {
    const cx = (x + half) / MPP, cz = (z + half) / MPP, rp = Math.max(0.6, radius / MPP), reach = Math.ceil(rp) + 1
    for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
      const ix = Math.floor(cx) + dx, iz = Math.floor(cz) + dz
      const d = Math.hypot(ix + 0.5 - cx, iz + 0.5 - cz)
      if (d > rp || (ring && d < rp - ring)) continue
      const o = ((((iz % w) + w) % w) * w + (((ix % w) + w) % w)) * 3
      px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]
    }
  }
  for (const river of data.lava.rivers) {
    for (let i = 0; i + 1 < river.points.length; i++) {
      const a = river.points[i], dx = wrapDelta(a.x, river.points[i + 1].x, size), dz = wrapDelta(a.z, river.points[i + 1].z, size)
      const steps = Math.ceil(Math.hypot(dx, dz) / MPP)
      for (let k = 0; k <= steps; k++) disc(a.x + dx * k / steps, a.z + dz * k / steps, Math.max(2.4, river.width / 2), [50, 100, 220])
    }
  }
  const t = data.trees
  // Small crowns over large, so a giant does not hide what stands beside it.
  const order = [...Array(t.length / TREE_STRIDE).keys()].sort((a, b) => (LOOK[t[b * 5 + 4]]?.crown ?? 1) * t[b * 5 + 3] - (LOOK[t[a * 5 + 4]]?.crown ?? 1) * t[a * 5 + 3])
  for (const k of order) {
    const i = k * TREE_STRIDE, look = LOOK[t[i + 4]]
    if (!look) continue
    // A bank tree takes the bank's colour whatever its species: an aspen outside every clone is one.
    const bankAspen = t[i + 4] === SPECIES.aspen && tint && !(forestKindWeights(tint, t[i], t[i + 2], tw).aspen > 0.02)
    disc(t[i], t[i + 2], look.crown * t[i + 3], bankAspen ? [60, 200, 215] : look.rgb)
    if (t[i + 4] === SPECIES.redwood) disc(t[i], t[i + 2], REDWOOD_FLARE_RADIUS * t[i + 3], [60, 12, 8])
    if (t[i + 4] === SPECIES.redwoodYoung) disc(t[i], t[i + 2], REDWOOD_YOUNG_FOOT_RADIUS * t[i + 3], [60, 12, 8])
  }
  for (const pad of data.layout.spawns) { disc(pad.x, pad.z, 30, [255, 0, 200], 3); disc(pad.x, pad.z, 5, [255, 0, 200]) }
  if (withKinds) {
    const kinds = forestKindsOf(data)
    for (const grove of kinds.groves) disc(grove.x, grove.z, grove.radius, grove.pad ? [255, 0, 200] : [255, 255, 255], 1.7)
    for (const park of kinds.parks) disc(park.x, park.z, park.radius, [235, 135, 20], 1.7)
  }
  return px
}

function stats(data: TerrainData) {
  const size = data.size, half = size / 2, cell = 2, n = Math.round(size / cell)
  const t = data.trees
  const kinds = data.settings.forestKinds === 1 ? forestKindsOf(data) : undefined
  const w = { redwood: 0, aspen: 0, pine: 0 }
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
  for (let i = 0; i < t.length; i += TREE_STRIDE) {
    const look = LOOK[t[i + 4]]
    if (!look) continue
    let kind = look.kind
    // An aspen outside every clone is a bank tree.
    if (t[i + 4] === SPECIES.aspen && kinds && !(forestKindWeights(kinds, t[i], t[i + 2], w).aspen > 0.02)) kind = FOREST_KIND.bank
    trees[kind]++
    // Planted ground: under a crown or within 4 m of one.
    paint(masks[kind], t[i], t[i + 2], look.crown * t[i + 3] + 4)
    paint(all, t[i], t[i + 2], look.crown * t[i + 3] + 4)
    if (t[i + 4] === SPECIES.redwood || t[i + 4] === SPECIES.redwoodYoung) redwoods.push({ x: t[i], z: t[i + 2], flare: (t[i + 4] === SPECIES.redwood ? REDWOOD_FLARE_RADIUS : REDWOOD_YOUNG_FOOT_RADIUS) * t[i + 3] })
  }
  const ha = (mask: Uint8Array) => { let c = 0; for (let i = 0; i < mask.length; i++) c += mask[i]; return c * cell * cell / 10000 }
  let gap = Infinity
  for (let a = 0; a < redwoods.length; a++) for (let b = a + 1; b < redwoods.length; b++) {
    const d = Math.hypot(wrapDelta(redwoods[a].x, redwoods[b].x, size), wrapDelta(redwoods[a].z, redwoods[b].z, size)) - redwoods[a].flare - redwoods[b].flare
    if (d < gap) gap = d
  }
  const pad = data.layout.spawns[0]
  let nearestTree = Infinity
  for (const r of redwoods) nearestTree = Math.min(nearestTree, Math.hypot(wrapDelta(pad.x, r.x, size), wrapDelta(pad.z, r.z, size)))
  const groves = (kinds?.groves ?? []).map(g => {
    const count = g.trees ?? 0
    return { x: Math.round(g.x), z: Math.round(g.z), radius: Math.round(g.radius), score: +g.score.toFixed(2), pad: !!g.pad, forced: !!g.forced, trees: count,
      fromPad: Math.round(Math.hypot(wrapDelta(pad.x, g.x, size), wrapDelta(pad.z, g.z, size))) }
  })
  const clones = (kinds?.clones ?? []).map(c => c.trees ?? 0)
  const prospects = String(kinds?.prospects.groves.length ?? 0)
  return { total: t.length / TREE_STRIDE, trees, ha: masks.map(ha), planted: ha(all), gap, nearestTree, groves, clones, prospects, parks: kinds?.parks.length ?? 0 }
}

// One throwaway build so the first world's timings are not the engine warming up.
build(seeds[0], 1)
const report: string[] = []
for (const seed of seeds) {
  const before = build(seed, 0), after = build(seed, 1)
  const w = Math.round(before.data.size / MPP)
  const left = render(before.data, false), right = render(after.data, true)
  const both = Buffer.alloc(w * 2 * w * 3)
  for (let row = 0; row < w; row++) {
    left.copy(both, row * w * 2 * 3, row * w * 3, (row + 1) * w * 3)
    right.copy(both, (row * w * 2 + w) * 3, row * w * 3, (row + 1) * w * 3)
  }
  await sharp(both, { raw: { width: w * 2, height: w, channels: 3 } }).jpeg({ quality: 88 }).toFile(`${outDir}/alpine-${seed}.jpg`)
  await sharp(right, { raw: { width: w, height: w, channels: 3 } }).jpeg({ quality: 90 }).toFile(`${outDir}/alpine-${seed}-kinds.jpg`)
  const a = stats(before.data), b = stats(after.data)
  const lines = [`## Alpine ${seed}`, '', '| Kind | Trees today | Trees new | Hectares today | Hectares new |', '|---|---|---|---|---|']
  for (let k = 1; k < 7; k++) lines.push(`| ${KIND_NAMES[k]} | ${a.trees[k]} | ${b.trees[k]} | ${a.ha[k].toFixed(2)} | ${b.ha[k].toFixed(2)} |`)
  lines.push(`| all | ${a.total} | ${b.total} | ${a.planted.toFixed(2)} | ${b.planted.toFixed(2)} (${((b.planted / a.planted - 1) * 100).toFixed(1)}%) |`, '')
  lines.push(`Redwood groves ${b.groves.length}: ${b.groves.map(g => `${g.trees} trees at (${g.x}, ${g.z}) r ${g.radius} m, score ${g.score}, ${g.fromPad} m from the pad${g.pad ? ' [pad grove]' : ''}${g.forced ? ' [forced]' : ''}`).join('; ')}.`)
  lines.push(`Nearest redwood trunk to the pad ${b.nearestTree.toFixed(0)} m. Least gap between redwood trunks ${b.gap.toFixed(1)} m. Aspen clones ${b.clones.length} (stems ${b.clones.join(', ')}). Forced pine parks ${b.parks}. Grove sites surveyed: ${b.prospects}.`)
  lines.push(`Whole world build, processor time: ${before.totalMs.toFixed(0)} ms today, ${after.totalMs.toFixed(0)} ms new. Forest pass on the clock: ${before.forestMs.toFixed(0)} and ${after.forestMs.toFixed(0)} ms.`, '')
  report.push(lines.join('\n'))
  console.log(lines.join('\n'))
}
writeFileSync(`${outDir}/report-${seeds.join('-')}.md`, report.join('\n'))
