/**
 * New springs for a world made before them (#819).
 *
 * The owner, 24 December 2026, of the domed hollows older worlds have at the head of every river:
 * "I do not want pre-generated structures stamped into the terrain. I want every single cave to be
 * unique and emergent." Making such a world again with the new springs would do it, but everything
 * placed after its rivers would choose its ground again, and caves and buildings elsewhere would
 * move. So the world is made exactly as it was, and then only its rivers' own cuts are undone and
 * laid again: each river keeps its course below its spring, and each spring gets the cave a new
 * world would give it, clear of whatever already stands there. The rest of the ground is untouched.
 *
 * Pure TypeScript with no Three.js or Rapier imports: workers, tests and the server agree.
 */
import { cutCascade } from '../archipelagoCascades'
import type { TerrainData, TerrainPass } from '../generate'
import { type LavaPool, type LavaRiver, layRivers, ventsPass } from '../lava'
import { smoothstep } from '../noise'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../roadConstants'
import type { Road } from '../roads'
import { captureGround } from './cavernLayout'
import { CAVERN_REACH, planDistance, toLocal } from './cavernShape'
import { COARSE } from './springCaves'

/** The passes that cut a river's bed, its falls and its spring. */
const CUTS = ['lava', 'archipelagoCascades', 'springCaves']
const GROUND = ['heights', 'volcanic'] as const
const ROAD_EDGE = ROAD_FLAT_HALF + ROAD_SHOULDER

/** A world as its rivers found it, and what they have cut from it. */
interface Before {
  ground: Float32Array[]
  cut: Float32Array[]
  roadDist: Float32Array
  roads: Road[]
  rivers: LavaRiver[]
  pools: LavaPool[]
}

/** The passes of an older world, with its springs laid again at the end, before anything grows. */
export function withNewSprings(passes: readonly TerrainPass[]): TerrainPass[] {
  let before: Before | undefined
  return passes.flatMap((pass): TerrainPass[] => {
    if (pass.name === 'forest') return [{ name: 'springRenewal', run: data => { if (before) layAgain(data, before); before = undefined } }, pass]
    if (!CUTS.includes(pass.name)) return [pass]
    return [{ name: pass.name, run(data) {
      const from = GROUND.map(k => data[k].slice())
      if (pass.name === 'lava') before = {
        ground: from, cut: from.map(a => new Float32Array(a.length)),
        roadDist: data.roadDist.slice(), roads: data.roads.map(r => ({ ...r })), rivers: [], pools: [],
      }
      pass.run(data)
      if (!before) return
      for (const [g, cut] of before.cut.entries()) {
        const now = data[GROUND[g]], was = from[g]
        for (let i = 0; i < cut.length; i++) cut[i] += now[i] - was[i]
      }
      // The passes after this one lengthen a river back to its spring and step its falls, in place.
      if (pass.name === 'lava') {
        before.rivers = data.lava.rivers.map(r => ({ ...r, points: r.points.map(p => ({ ...p })) }))
        before.pools = data.lava.pools.slice()
      }
    } }]
  })
}

/** How far a point is from the nearest thing a new spring's hill must leave alone, metres. */
function standing(data: TerrainData): (x: number, z: number) => number {
  const { cell, resolution: n, size, roadDist } = data
  const things: { x: number; z: number; r: number }[] = []
  const add = (at: { x: number; z: number }, r: number) => things.push({ x: at.x, z: at.z, r })
  if (data.monument) add(data.monument, data.monument.radius + 4)
  for (const a of data.arches ?? []) add(a, a.halfSpan + 2 * a.pierRadius)
  for (const a of data.architectures ?? []) add(a, a.radius * a.scale)
  for (const b of data.spaceBases ?? []) add(b, Math.max(b.gradeRadius ?? 0, b.footprintRadius, b.plinthRadius) + 6)
  for (const p of data.lava.pools) add(p, p.radius + 6)
  const caves = data.caverns ?? [], at = { s: 0, t: 0 }
  return (x, z) => {
    // Roads laid since the rivers were; the rest are kept clear of as in a new world.
    let least = roadDist[Math.round((z + size / 2) / cell) * n + Math.round((x + size / 2) / cell)] - ROAD_EDGE
    for (const t of things) least = Math.min(least, Math.sqrt((x - t.x) ** 2 + (z - t.z) ** 2) - t.r)
    // From a cave's own outline: a circle round a long tunnel would turn away hills it never touches.
    // To a sixteenth of a metre, which every machine agrees on.
    for (const c of caves) {
      const round = Math.sqrt((x - c.centreX) ** 2 + (z - c.centreZ) ** 2) - c.clearRadius - CAVERN_REACH - cell
      if (round >= least) continue
      toLocal(c, x, z, at)
      least = Math.min(least, Math.max(round, Math.floor(planDistance(c, at.s, at.t) * 16) / 16 - CAVERN_REACH - cell))
    }
    return least
  }
}

function layAgain(data: TerrainData, before: Before): void {
  const { rivers, pools } = data.lava
  if (data.cell > COARSE || rivers.length !== before.rivers.length || !rivers.some(r => !r.overflow)) return
  const others = (data.caverns ?? []).filter(c => c.kind !== 'spring-outlet')
  data.caverns = others
  const again: TerrainData = {
    ...data, heights: before.ground[0].slice(), volcanic: before.ground[1].slice(), roadDist: before.roadDist, roads: before.roads,
    lava: { lake: null, rivers: [], pools: [] }, caverns: [], caves: [], vents: [],
  }
  layRivers(again, { rivers: before.rivers, pools: before.pools, taken: standing(data) })
  // The stepped falls stay at the same ledges.
  const stepped = rivers.findIndex(r => r.cascade)
  if (stepped >= 0) {
    const river = again.lava.rivers[stepped], at = river.points
    const shelves = pools.filter(p => p.cascadeShelf).flatMap(p => {
      const point = at.findIndex((a, i) => i + 1 < at.length && (a.x + at[i + 1].x) * 0.5 === p.x && (a.z + at[i + 1].z) * 0.5 === p.z)
      return point < 0 ? [] : [{ point, pool: { ...p, surface: Math.min(p.surface, at[point + 1].y) } }]
    })
    if (shelves.length) cutCascade(again, river, shelves)
  }

  // Swap the rivers' old cuts for the new, and keep what everything since has done to the ground.
  const { cell, resolution: n, size } = data, half = size / 2
  const caves = again.caverns ?? []
  for (const [g, key] of GROUND.entries()) {
    const now = data[key], fresh = again[key], was = before.ground[g], cut = before.cut[g]
    for (let i = 0; i < now.length; i++) {
      const by = fresh[i] - was[i] - cut[i]
      // A road laid since the rivers has levelled its own ground.
      cut[i] = Math.abs(by) <= 1e-4 ? 0 : data.roadDist[i] < before.roadDist[i] ? by * smoothstep(ROAD_EDGE, ROAD_EDGE + 10, data.roadDist[i]) : by
    }
    // Another cave keeps the hill over it as it was before its own floor was cut: that hill moves, the floor does not.
    const floors = new Set<number>()
    for (const { ground } of others) {
      for (let iz = 0; iz < ground.nz; iz++) for (let ix = 0; ix < ground.nx; ix++) {
        const i = (ground.iz0 + iz) * n + ground.ix0 + ix, k = iz * ground.nx + ix
        if (cut[i] === 0) continue
        if (now[i] < ground[key][k] - 0.02) floors.add(i)
        ground[key][k] += cut[i]
      }
    }
    for (let i = 0; i < now.length; i++) {
      if (cut[i] === 0 || floors.has(i)) continue
      now[i] += cut[i]
      if (key === 'volcanic') now[i] = Math.max(0, Math.min(1, now[i]))
    }
    // A cave is solved from the ground at its door, so that ground is what it was solved from.
    for (const { solved: c } of caves) {
      if (!c) continue
      const EASE = 6 * cell
      const from = (v: number) => Math.max(0, Math.floor((v - EASE + half) / cell)), to = (v: number) => Math.min(n - 1, Math.ceil((v + EASE + half) / cell))
      for (let iz = from(c.z); iz <= to(c.z + c.nz); iz++) for (let ix = from(c.x); ix <= to(c.x + c.nx); ix++) {
        const x = ix * cell - half, z = iz * cell - half, i = iz * n + ix
        const dx = Math.max(c.x - x, x - c.x - c.nx, 0), dz = Math.max(c.z - z, z - c.z - c.nz, 0)
        now[i] = fresh[i] + (now[i] - fresh[i]) * smoothstep(cell, EASE, Math.sqrt(dx * dx + dz * dz))
      }
    }
  }

  data.lava.rivers = rivers.map((river, k) => river.overflow ? river : { ...again.lava.rivers[k], ...(before.pools.includes(river.pool) && { pool: river.pool }) })
  for (const [k, p] of before.pools.entries()) p.surface = again.lava.pools[k].surface
  data.lava.pools = [...pools.filter(p => !p.cascadeShelf), ...again.lava.pools.filter(p => p.cascadeShelf)]
  for (const [k, r] of before.roads.entries()) data.roads[k].fords = r.fords
  for (const c of caves) captureGround(data, c)
  data.caverns = [...caves, ...others]
  data.caves = []
  ventsPass.run(data)
}
