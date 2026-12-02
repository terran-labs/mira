/**
 * Deterministic procedural placement of explorable secondary monolith architecture (#request):
 * multi-stage angular launch ramps, twin-ended spine bridges, cantilevered sky overlooks,
 * chevron drive-through arcades, and dual staggered kickers.
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports so terrain generation matches
 * identically across Web Workers, headless tests, and clients. Never modifies `data.heights`.
 */
import { defineParam } from '../../../shared/params'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { SPAWN_BLEND_RADIUS, type TerrainData, type TerrainPass } from './generate'
import { hash2, rng, smoothstep, subSeed } from './noise'
import { distanceToPolyline, normalize2 } from './raster'
import { ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'

export const worldArchitecture = defineParam({
  id: 'world.architecture',
  label: 'Procedural monolith architecture and ramps',
  group: 'World',
  scope: 'world',
  default: true as boolean,
})

export type ArchitectureKind =
  | 'launch-ramp'
  | 'spine-ramp'
  | 'sky-overlook'
  | 'chevron-arcade'
  | 'split-kickers'

export interface ArchitecturePlacement {
  x: number
  y: number
  z: number
  /** Unit facing direction in XZ (+Z local in architectureShapes.ts). */
  dirX: number
  dirZ: number
  kind: ArchitectureKind
  /** World `terrain.look` index (0..8) for biome rock/obsidian/inlay palette. */
  look: number
  /** Approximate horizontal clearing radius (metres before `scale`). */
  radius: number
  scale: number
  seed: number
}

export const ARCH_FOOTPRINT_RADIUS: Record<ArchitectureKind, number> = {
  'launch-ramp': 20,
  'spine-ramp': 22,
  'sky-overlook': 22,
  'chevron-arcade': 24,
  'split-kickers': 24,
}

const PLAN_SEQUENCE: readonly ArchitectureKind[] = [
  'launch-ramp',
  'spine-ramp',
  'launch-ramp',
  'chevron-arcade',
  'sky-overlook',
  'split-kickers',
  'launch-ramp',
  'chevron-arcade',
  'spine-ramp',
]

const unit = (bits: number): number => (bits >>> 0) / 4294967296

function sampleRoadDist(data: TerrainData, x: number, z: number): number {
  const half = data.size / 2
  const wx = wrapCoord(x, data.size)
  const wz = wrapCoord(z, data.size)
  const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((wx + half) / data.cell)))
  const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((wz + half) / data.cell)))
  return data.roadDist[iz * data.resolution + ix]
}

function liquidClear(data: TerrainData, x: number, z: number, pad: number): boolean {
  const v = data.layout.volcano
  const lake = data.lava.lake
  if (lake && Math.hypot(wrapDelta(x, lake.x, data.size), wrapDelta(z, lake.z, data.size)) < lake.radius + pad + 18) return false
  if (Math.hypot(wrapDelta(x, v.x, data.size), wrapDelta(z, v.z, data.size)) < v.calderaRadius * 1.45 + pad + 12) return false
  for (const p of data.lava.pools) {
    if (Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < p.radius + pad) return false
  }
  for (const r of data.lava.rivers) {
    const b = r.bounds
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    if (distanceToPolyline(r.points, false, x, z) - r.width * 0.5 < pad) return false
  }
  return true
}

function footprintRelief(s: HeightSampler, x: number, z: number, y: number, r: number, wet: boolean): number {
  let worst = 0
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2
    const h = s.heightAt(x + Math.cos(a) * r, z + Math.sin(a) * r)
    if (wet && h < 1.2) return Infinity
    worst = Math.max(worst, Math.abs(h - y))
  }
  return worst
}

function orientationClear(
  s: HeightSampler,
  data: TerrainData,
  x: number,
  y: number,
  z: number,
  dx: number,
  dz: number,
  kind: ArchitectureKind,
  wet: boolean,
): number {
  const backDist = kind === 'split-kickers' || kind === 'chevron-arcade' ? 24 : 20
  const fwdDist = kind === 'sky-overlook' ? 28 : 30
  const entryBack = s.heightAt(x - dx * backDist, z - dz * backDist)
  const entryMid = s.heightAt(x - dx * (backDist * 0.55), z - dz * (backDist * 0.55))
  const landNear = s.heightAt(x + dx * 18, z + dz * 18)
  const landFar = s.heightAt(x + dx * fwdDist, z + dz * fwdDist)

  if (wet) {
    if (entryBack < 1.5 || entryMid < 1.8) return -Infinity
    if (kind !== 'sky-overlook' && landFar < 0.8) return -Infinity
  }
  // Never bury the entry under a cliff wall or steep drop.
  if (Math.abs(entryMid - y) > 2.4 || Math.abs(entryBack - y) > 3.6) return -Infinity
  if (entryBack > y + 2.6 || entryMid > y + 1.8) return -Infinity
  if (!liquidClear(data, x - dx * 14, z - dz * 14, 12)) return -Infinity

  if (kind === 'sky-overlook') {
    // Prefer a cantilevered view facing lower ground, canyons, or sea.
    const drop = y - landFar
    return drop * 0.9 - Math.abs(entryMid - y) * 1.4
  }
  // Ensure the far side (exit or landing corridor) isn't blocked by a rising cliff wall.
  if (landNear > y + 4.5 || landFar > y + 7.5) return -Infinity
  if (kind === 'chevron-arcade' || kind === 'spine-ramp' || kind === 'split-kickers') {
    if (Math.abs(landNear - y) > 3.6 || Math.abs(landFar - y) > 5.0) return -Infinity
  }
  return 10 - Math.abs(entryMid - y) * 1.5 - Math.max(0, landNear - y) * 1.2
}

export const architecturePass: TerrainPass = {
  name: 'architecture',
  run(data) {
    const s = new HeightSampler(data)
    const L = data.layout
    const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
    const seed = subSeed(data.seed, 87)
    const next = rng(seed)
    const dry = data.settings.dry > 0
    const size = data.size
    const half = size / 2
    const targetCount = size < 1400 ? 5 : size > 3000 ? 9 : 7
    const placed: ArchitecturePlacement[] = []
    const n = { x: 0, y: 0, z: 0 }

    const pool: [number, number][] = []
    // Near Spawn Pad 0 ring first so players always have a signature angular ramp nearby to discover.
    const pad0 = L.spawns[0]
    for (let k = 0; k < 180; k++) {
      const a = next() * Math.PI * 2
      const r = 135 + next() * 255
      pool.push([wrapCoord(pad0.x + Math.cos(a) * r, size), wrapCoord(pad0.z + Math.sin(a) * r, size)])
    }
    const grid = 34
    for (let gx = 0; gx < grid; gx++) {
      for (let gz = 0; gz < grid; gz++) {
        const cx = -half + ((gx + next()) / grid) * size
        const cz = -half + ((gz + next()) / grid) * size
        pool.push([wrapCoord(cx, size), wrapCoord(cz, size)])
      }
    }
    for (const isle of L.isles) {
      for (let k = 0; k < 10; k++) {
        const [dx, dz] = normalize2(next() * 2 - 1, next() * 2 - 1)
        const rr = isle.radius * (0.1 + next() * 0.6)
        pool.push([wrapCoord(isle.x + dx * rr, size), wrapCoord(isle.z + dz * rr, size)])
      }
    }

    const dirs: [number, number][] = []
    const C45 = 0.7071067811865476
    let ux = 1, uz = 0
    for (let k = 0; k < 8; k++) {
      dirs.push([ux, uz])
      const nx = ux * C45 - uz * C45
      uz = ux * C45 + uz * C45
      ux = nx
    }

    const mon = data.monument
    const caves = data.caves ?? []
    const arches = data.arches ?? []

    const clearsAll = (
      cx: number,
      cz: number,
      radius: number,
      roadMargin: number,
      spacing: number,
    ): boolean => {
      for (const sp of L.spawns) {
        const minR = SPAWN_BLEND_RADIUS + radius + 16
        const dx = wrapDelta(cx, sp.x, size), dz = wrapDelta(cz, sp.z, size)
        if (dx * dx + dz * dz < minR * minR) return false
      }
      const roadMin = ROAD_FLAT_HALF + radius + roadMargin
      if (sampleRoadDist(data, cx, cz) < roadMin) return false
      for (const road of data.roads) {
        if (distanceToPolyline(road.points, road.closed, cx, cz) < roadMin) return false
      }
      if (!liquidClear(data, cx, cz, radius + 14)) return false
      if (mon) {
        const mr = mon.radius + radius + 34
        const dx = wrapDelta(cx, mon.x, size), dz = wrapDelta(cz, mon.z, size)
        if (dx * dx + dz * dz < mr * mr) return false
      }
      for (const c of caves) {
        const cr = c.clearRadius + radius + 22
        const dx = wrapDelta(cx, c.x, size), dz = wrapDelta(cz, c.z, size)
        if (dx * dx + dz * dz < cr * cr) return false
      }
      for (const a of arches) {
        const ar = a.halfSpan + a.pierRadius + radius + 24
        const dx = wrapDelta(cx, a.x, size), dz = wrapDelta(cz, a.z, size)
        if (dx * dx + dz * dz < ar * ar) return false
      }
      for (const prev of placed) {
        const dx = wrapDelta(cx, prev.x, size), dz = wrapDelta(cz, prev.z, size)
        if (dx * dx + dz * dz < spacing * spacing) return false
      }
      return true
    }

    const findBest = (
      kind: ArchitectureKind,
      slotIdx: number,
      strict: boolean,
    ): ArchitecturePlacement | null => {
      const baseR = ARCH_FOOTPRINT_RADIUS[kind]
      const scale = 0.94 + unit(hash2(slotIdx, seed, 907)) * 0.14
      const radius = Math.round(baseR * scale)
      const minNy = strict ? 0.90 : 0.84
      const maxRelief = (kind === 'sky-overlook' ? (strict ? 3.8 : 5.0) : (strict ? 2.6 : 3.6))
      const roadMargin = strict ? 10 : 6
      const spacing = strict ? 125 : 95
      const nearPad0Only = slotIdx === 0 && kind === 'launch-ramp' && strict

      let bestScore = -Infinity
      let best: ArchitecturePlacement | null = null
      const startPool = nearPad0Only ? 0 : 180
      const endPool = nearPad0Only ? 180 : pool.length

      for (let i = startPool; i < endPool; i++) {
        const [cx, cz] = pool[i]
        const y = s.heightAt(cx, cz)
        if (!dry && y < 2.2) continue
        if (s.normalAt(cx, cz, n).y < minNy) continue
        if (!clearsAll(cx, cz, radius, roadMargin, spacing)) continue
        const relief = footprintRelief(s, cx, cz, y, baseR * 0.72, !dry)
        if (relief > maxRelief) continue

        let bestDir: [number, number] | null = null
        let bestOrient = -Infinity
        const rotOffset = hash2(i, slotIdx, seed) & 7
        for (let k = 0; k < 8; k++) {
          const d = dirs[(k + rotOffset) & 7]
          const sc = orientationClear(s, data, cx, y, cz, d[0], d[1], kind, !dry)
          if (sc > bestOrient) { bestOrient = sc; bestDir = d }
        }
        if (!bestDir || !Number.isFinite(bestOrient)) continue

        const d0 = Math.hypot(wrapDelta(cx, pad0.x, size), wrapDelta(cz, pad0.z, size))
        const proxBonus = slotIdx === 0
          ? smoothstep(420, 180, d0) * 8
          : (slotIdx === 1 ? smoothstep(560, 220, d0) * 3 : 0)
        const flatBonus = (n.y - minNy) * 20
        const jitter = unit(hash2(i, seed, 919 + slotIdx)) * 3.5
        const score = bestOrient + proxBonus + flatBonus + jitter
        if (score > bestScore) {
          bestScore = score
          best = {
            x: cx,
            y,
            z: cz,
            dirX: bestDir[0],
            dirZ: bestDir[1],
            kind,
            look,
            radius,
            scale,
            seed: (subSeed(data.seed, 250 + slotIdx * 17) ^ hash2(i, slotIdx, 0x9e3779b9)) >>> 0,
          }
        }
      }
      return best
    }

    for (let slot = 0; slot < targetCount; slot++) {
      const kind = PLAN_SEQUENCE[slot % PLAN_SEQUENCE.length]
      let pick = findBest(kind, slot, true)
      if (!pick) pick = findBest(kind, slot, false)
      if (pick) placed.push(pick)
    }

    data.architectures = placed
  },
}
