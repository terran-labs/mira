/**
 * The world's own trees after somebody shapes it (#542).
 *
 * The bug this catches: the forest was planted again on the ground as it now is. A bank raised at one
 * end of a lake took trees from the far shore, one stroke could move a redwood grove across the planet,
 * and a tree that stayed could change its look, because its look comes from its place in the list.
 * So here the edits are at a shore, and every tree is followed by its slot.
 *
 * And what a tree touched by a stroke must do: ride with its ground, and go where a pond, a river, a
 * road or a cliff face now is, so none floats, drowns or stands in a lane.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { SPECIES, TREE_STRIDE, onCliffFace, plannedTrees, riverEdgeDistance } from '../../src/world/terrain/forest'
import { LOG_HEADINGS, REDWOOD_LOG, REDWOOD_TRUNK_GAP, logHeading } from '../../src/world/terrain/forestKinds'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCATTER, keepOffPieces, type ScatterStamp } from '../../src/world/terrain/scatter'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { groundUnderFoot, isBroad, mostFall, treeFoot } from '../../src/world/terrain/standingForest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { wrapDelta } from '../../shared/wrap'

const settingsOf = (id: string) => {
  const s = settingsForRecipe(PLANETS.find(p => p.id === id)!)
  if (id === 'alpine') {
    for (const [name, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
      const key = name.replace(/^terrain\./, '') as keyof typeof s
      if (name.startsWith('terrain.') && key in s) s[key] = value
    }
  } else s.treeCover = 0.6 // The other planets are bare until somebody raises their plant cover, a slider in the World panel.
  return s
}
type Tree = readonly [x: number, y: number, z: number, scale: number, species: number]
/** Every tree by the slot its look and its stem come from. */
function bySlot(d: TerrainData): Map<number, Tree> {
  const out = new Map<number, Tree>()
  for (let i = 0, j = 0; i < d.trees.length; i += TREE_STRIDE, j++) out.set(d.treeOriginalSlots?.[j] ?? j, Array.from(d.trees.subarray(i, i + TREE_STRIDE)) as unknown as Tree)
  return out
}
const apart = (d: TerrainData, ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapDelta(ax, bx, d.size), wrapDelta(az, bz, d.size))
/** The ground's height change in metres at the grid samples within `reach` of a place, largest. */
function stirred(plain: TerrainData, shaped: TerrainData, x: number, z: number, reach: number): number {
  const n = plain.resolution, c = Math.ceil(reach / plain.cell), at = (v: number) => (((Math.round((v + plain.size / 2) / plain.cell)) % (n - 1)) + n - 1) % (n - 1)
  let most = 0
  for (let dz = -c; dz <= c; dz++) for (let dx = -c; dx <= c; dx++) {
    const k = at(z + dz * plain.cell) * n + at(x + dx * plain.cell)
    most = Math.max(most, Math.abs(shaped.heights[k] - plain.heights[k]))
  }
  return most
}

/** A place on the shore of each of the largest lakes, or of the sea: ground that a player would build a bank or dig a cove at. */
function shores(d: TerrainData): { x: number; z: number }[] {
  const lakes = [...(d.lava.lake ? [d.lava.lake] : []), ...d.lava.pools].filter(p => p.radius > 25).sort((a, b) => b.radius - a.radius)
  const out = lakes.slice(0, 4).map(p => ({ x: p.x + p.radius, z: p.z }))
  if (out.length) return out
  // No lake: where the land meets the sea, one spot a quarter of the tile.
  const n = d.resolution, half = d.size / 2
  for (let j = 4; j < n - 4; j += 3) for (let i = 4; i < n - 4; i += 3) {
    const h = d.heights[j * n + i], x = -half + i * d.cell, z = -half + j * d.cell
    if (h > 1 && h < 5 && out.every(o => apart(d, x, z, o.x, o.z) > d.size / 4)) out.push({ x, z })
  }
  return out.slice(0, 4)
}

/** The most air under any root of a tree whose foot is `foot` wide, m: its height less the ground there. */
function overhang(ground: HeightSampler, x: number, y: number, z: number, foot: number): number {
  let most = -Infinity
  for (let a = 0; a < 16; a++) most = Math.max(most, y - ground.heightAt(x + foot * Math.cos(a * Math.PI / 8), z + foot * Math.sin(a * Math.PI / 8)))
  return most
}

const worlds = [['alpine', 6], ['alpine', 42], ['volcanic', 7], ['archipelago', 5]] as const
describe.each(worlds)('trees on %s, seed %i, after its shores are shaped', (id, seed) => {
  const settings = settingsOf(id)
  const plain = generateTerrain(seed, settings)
  const before = bySlot(plain)
  const at = shores(plain)
  const sculpt: SculptStamp[] = at.flatMap(({ x, z }) => [
    { t: SCULPT.raise, x: x + 14, z, r: 40, a: 8 }, { t: SCULPT.carve, x, z: z + 80, r: 36, a: 7 },
  ])
  const shaped = generateTerrain(seed, settings, { sculpt })

  it('plants none, and keeps each one the ground still takes: its place, its kind and its look', () => {
    expect(at.length, 'shores to shape').toBeGreaterThan(0)
    expect(before.size, 'trees to follow').toBeGreaterThan(100)
    const after = bySlot(shaped)
    for (const [slot, tree] of after) {
      const was = before.get(slot)
      if (!was) { expect.fail(`a tree nobody planted, at ${tree[0].toFixed(0)}, ${tree[2].toFixed(0)}`); continue }
      expect([tree[0], tree[2], tree[3], tree[4]], `tree ${slot}`).toEqual([was[0], was[2], was[3], was[4]])
    }
    const lost = [...before].filter(([slot, t]) => !after.has(slot) && stirred(plain, shaped, t[0], t[2], 16) === 0)
    expect(lost.map(([slot]) => slot), 'trees gone where no ground changed').toEqual([])
    // Rocks and animals keep clear of the trees as they were planted.
    expect(Array.from(plannedTrees(shaped))).toEqual(Array.from(plannedTrees(plain)))
  }, 60_000)

  it('stands each one on its ground, out of the water and off a cliff face', () => {
    const was = new HeightSampler(plain), now = new HeightSampler(shaped)
    let rode = 0
    for (const [slot, [x, y, z, scale, species]] of bySlot(shaped)) {
      const old = before.get(slot)!, foot = treeFoot(species, scale)
      if (stirred(plain, shaped, x, z, 12) === 0) { expect(y, `tree ${slot} moved on ground nobody touched`).toBe(old[1]); continue }
      if (isBroad(species, foot)) expect(overhang(now, x, y, z, foot), `giant ${slot} has its roots in the air`).toBeLessThan(overhang(was, x, old[1], z, foot) + 0.2)
      else if (species !== SPECIES.redwoodLog) expect(y - now.heightAt(x, z), `tree ${slot} left its ground`).toBeCloseTo(old[1] - was.heightAt(x, z), 2)
      if (y !== old[1]) rode++
      // A lava crystal is planted at the very edge of its river: only liquid that has come since counts.
      const over = (d: TerrainData, top: number) => top - lavaSurfaceAt({ ...d.lava, size: d.size }, x, z, id === 'alpine' ? -Infinity : 0)
      if (over(plain, old[1]) > 0) expect(over(shaped, y), `tree ${slot} stands in water`).toBeGreaterThan(0)
      if (onCliffFace((px, pz) => now.heightAt(px, pz), x, y, z)) expect(onCliffFace((px, pz) => was.heightAt(px, pz), x, old[1], z), `tree ${slot} on a new cliff face`).toBe(true)
    }
    if (id === 'alpine') expect(rode, 'trees carried by the ground').toBeGreaterThan(0)
  }, 60_000)
})

describe('trees on alpine, seed 6, among a player\'s water, roads and pieces', () => {
  const settings = settingsOf('alpine')
  const plain = generateTerrain(6, settings)
  const before = bySlot(plain)
  const giants = [...before.values()].filter(t => t[4] === SPECIES.redwood)

  it('grows the redwoods this is about', () => {
    expect(giants.length).toBeGreaterThan(20)
    expect([...before.values()].some(t => t[4] === SPECIES.redwoodLog), 'a fallen log').toBe(true)
  })

  it('keeps every root of a giant in the ground on a hillside somebody raised beside it', () => {
    const { sculpt, made } = (() => {
      const sculpt: SculptStamp[] = giants.filter((g, i) => giants.slice(0, i).every(o => apart(plain, o[0], o[2], g[0], g[2]) > 90)).slice(0, 6)
        .map(([x, , z]) => ({ t: SCULPT.raise, x: x + 26, z, r: 40, a: 6 }))
      return { sculpt, made: generateTerrain(6, settings, { sculpt }) }
    })()
    const was = new HeightSampler(plain), now = new HeightSampler(made), after = bySlot(made)
    let rode = 0
    for (const [slot, old] of before) {
      const [x, y, z, scale, species] = after.get(slot) ?? old, foot = treeFoot(species, scale)
      if (!after.has(slot) || !isBroad(species, foot) || y === old[1]) continue
      rode++
      expect(overhang(now, x, y, z, foot), `giant ${slot}`).toBeLessThan(overhang(was, x, old[1], z, foot) + 0.2)
    }
    expect(sculpt.length, 'hills beside giants').toBeGreaterThan(0)
    expect(rode, 'giants lifted by a hillside').toBeGreaterThan(0)
  }, 60_000)

  it('leaves a painted wood as it was painted when a tree is dug out a hundred metres away', () => {
    // A brush of forty metres takes its mix of kinds from a hundred and fifty round it.
    const all = [...before.values()].filter(t => t[4] !== SPECIES.redwoodLog && t[4] !== SPECIES.redwoodStump)
    const painted = (d: TerrainData) => [...bySlot(d)].filter(([slot]) => !before.has(slot)).map(([, t]) => t).sort((a, b) => a[0] - b[0] || a[2] - b[2])
    const [gx, , gz] = giants[0], scatter: ScatterStamp[] = [{ k: SCATTER.clear, x: gx, z: gz, r: 46, d: 1, s: 2 }, { k: SCATTER.trees, x: gx, z: gz, r: 40, d: 1, s: 3 }]
    const ring = all.filter(t => { const d = apart(plain, gx, gz, t[0], t[2]); return d > 95 && d < 130 })
    const dug = ring.filter((t, i) => ring.slice(0, i).every(o => apart(plain, o[0], o[2], t[0], t[2]) > 30)).slice(0, 8)
    const first = painted(generateTerrain(6, settings, { scatter }))
    const later = generateTerrain(6, settings, { scatter, sculpt: dug.map(t => ({ t: SCULPT.carve, x: t[0] + 6, z: t[2], r: 14, a: 20 })) })
    expect(first.length, 'trees painted').toBeGreaterThan(3)
    const left = [...bySlot(later).values()]
    expect(dug.filter(d => !left.some(t => t[0] === d[0] && t[2] === d[2])).length, 'trees dug out').toBeGreaterThan(0)
    expect(painted(later)).toEqual(first)
  }, 60_000)

  it('leaves no tree in a poured pond, a drawn river or the lane of a new road', () => {
    const [gx, , gz] = giants[0]
    const wood = [...before.values()].filter(t => t[4] === SPECIES.alpineFir && apart(plain, t[0], t[2], gx, gz) > 300)
    const [px, , pz] = wood[0], [rx, , rz] = wood[wood.length >> 1]
    const made = generateTerrain(6, settings, {
      sculpt: [{ t: SCULPT.carve, x: px, z: pz, r: 40, a: 6 }, { t: SCULPT.pond, x: px, z: pz, r: 34, a: 0 }],
      paths: { v: 1, r: [[gx - 120, gz, gx + 120, gz]], s: [[rx, rz]] },
    })
    const ponds = made.lava.pools.filter(p => p.player), rivers = made.lava.rivers.filter(r => r.player), roads = made.roads.slice(plain.roads.length)
    expect(roads.length + ponds.length + rivers.length, 'the player\'s work was laid').toBeGreaterThan(1)
    const ground = new HeightSampler(made)
    const own = { ...made, lava: { ...made.lava, rivers } }
    for (const [slot, [x, y, z, scale, species]] of bySlot(made)) {
      expect(before.has(slot), `a tree nobody planted, at ${x.toFixed(0)}, ${z.toFixed(0)}`).toBe(true)
      for (const p of ponds) if (apart(made, p.x, p.z, x, z) < p.radius) expect(y, `tree ${slot} in the pond`).toBeGreaterThan(p.surface)
      if (rivers.length) expect(riverEdgeDistance(own, x, z, 20), `tree ${slot} in the river`).toBeGreaterThan(0)
      for (const road of roads) {
        expect(distanceToPolyline(road.points, road.closed, x, z), `tree ${slot} in the road`).toBeGreaterThan(road.width * 0.5 + treeFoot(species, scale))
      }
      if (species === SPECIES.redwoodLog) {
        const [dx, dz] = LOG_HEADINGS[logHeading(x, z, made.seed)], half = REDWOOD_LOG.half * scale
        expect(Math.abs(ground.heightAt(x + dx * half, z + dz * half) - ground.heightAt(x - dx * half, z - dz * half)), `log ${slot} lies level`).toBeLessThan(0.75)
      }
    }
  }, 60_000)

  it('keeps a giant\'s whole foot, and the length of a fallen log, off a built piece', () => {
    const [x, , z, scale] = giants[0]
    const edge = { x: x + 8 + treeFoot(SPECIES.redwood, scale), z, x2: x + 60, z2: z, r: 7 }
    const log = [...before.values()].find(t => t[4] === SPECIES.redwoodLog)!
    const [dx, dz] = LOG_HEADINGS[logHeading(log[0], log[2], 6)], end = REDWOOD_LOG.half * log[3]
    const tip = { x: log[0] + dx * end, z: log[2] + dz * end }
    const made = { ...plain, trees: plain.trees.slice() } as TerrainData
    keepOffPieces(made, [edge, { ...tip, x2: tip.x, z2: tip.z, r: 2 }])
    const after = [...bySlot(made).values()]
    expect(after.some(t => t[0] === x && t[2] === z), 'the giant whose roots are under the piece').toBe(false)
    expect(after.some(t => t[0] === log[0] && t[2] === log[2]), 'the log whose end is under the piece').toBe(false)
  })

  it('paints no giant on the lip of a drop, where half its roots would hang in the air', () => {
    const [gx, , gz] = giants[0], scatter: ScatterStamp[] = [], sculpt: SculptStamp[] = []
    // Pits with steep walls, close together, so that much of the wood is a rim.
    for (const [x, z] of [[-30, -30], [30, -30], [-30, 30], [30, 30], [0, 0]]) sculpt.push({ t: SCULPT.carve, x: gx + x, z: gz + z, r: 14, a: 16 })
    scatter.push({ k: SCATTER.clear, x: gx, z: gz, r: 70, d: 1, s: 2 })
    for (let s = 3; s < 9; s++) scatter.push({ k: SCATTER.trees, x: gx, z: gz, r: 60, d: 1, s })
    const made = generateTerrain(6, settings, { sculpt, scatter }), ground = new HeightSampler(made)
    const painted = [...bySlot(made)].filter(([slot, t]) => !before.has(slot) && isBroad(t[4], treeFoot(t[4], t[3]))).map(([, t]) => t)
    expect(painted.length, 'giants painted').toBeGreaterThan(3)
    for (const [x, , z, scale, species] of painted) {
      const foot = treeFoot(species, scale), under = groundUnderFoot((px, pz) => ground.heightAt(px, pz), x, z, foot)
      expect(under.high - under.low, `the fall across a giant at ${x.toFixed(0)}, ${z.toFixed(0)}`).toBeLessThan(mostFall(species, foot) + 0.05)
    }
  }, 60_000)

  it('paints redwoods a vehicle can drive between, and never a log or a stump', () => {
    const [gx, , gz] = giants[0]
    const scatter: ScatterStamp[] = [{ k: SCATTER.trees, x: gx, z: gz, r: 60, d: 1, s: 3 }]
    const made = generateTerrain(6, settings, { scatter })
    const painted = [...bySlot(made)].filter(([slot]) => !before.has(slot)).map(([, t]) => t)
    expect(painted.length, 'trees painted').toBeGreaterThan(0)
    expect(painted.some(t => t[4] === SPECIES.redwoodLog || t[4] === SPECIES.redwoodStump)).toBe(false)
    const redwood = (t: Tree) => t[4] === SPECIES.redwood || t[4] === SPECIES.redwoodYoung
    const all = [...bySlot(made).values()].filter(redwood)
    for (const t of painted.filter(redwood)) for (const o of all) {
      if (o[0] === t[0] && o[2] === t[2]) continue
      expect(apart(made, t[0], t[2], o[0], o[2]) - treeFoot(t[4], t[3]) - treeFoot(o[4], o[3]), 'gap between two trunks').toBeGreaterThan(REDWOOD_TRUNK_GAP - 0.01)
    }
  }, 60_000)
})
