/**
 * Deterministic procedural placement of natural drive-through stone and glacier-ice arches (#21).
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports so terrain generation matches
 * identically across Web Workers, headless tests, and clients. Never modifies `data.heights`,
 * leaving terrain checksums, road grades, and spawn pads unchanged.
 */
import { defineParam } from '../../../shared/params'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { type TerrainData, type TerrainPass, SPAWN_BLEND_RADIUS } from './generate'
import { distanceToPolyline } from './raster'
import { rng, smoothstep, subSeed } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'

export const worldArches = defineParam({
  id: 'world.arches',
  label: 'Natural stone and ice arches',
  group: 'World',
  scope: 'world',
  default: true as boolean,
})

export const worldArchDraft = defineParam({
  id: 'world.archDraft',
  label: 'Natural arch slipstream',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export interface ArchPlacement {
  /** Center ground position in canonical tile metres. */
  x: number
  y: number
  z: number
  /** Orientation around +Y in radians (`+Z` local drives straight through the opening). */
  yaw: number
  /** Inner half-width from center to pier face in metres (open portal >= `2 * halfSpan`). */
  halfSpan: number
  /** Clear interior crown height above `y` in metres. */
  archHeight: number
  /** Horizontal stone/ice pier thickness radius in metres. */
  pierRadius: number
  /** Crown bridge thickness above `archHeight` in metres. */
  crownThick: number
  /** Terrain height under left pier (`-X` local). */
  footLeftY: number
  /** Terrain height under right pier (`+X` local). */
  footRightY: number
  /** True when the arch spans a road. */
  roadSpanning: boolean
  /** True on ice worlds (`look === 4`) so the shader adds cool glacier-ice undertones. */
  ice: boolean
  /** Deterministic sub-seed for craggy cross-sections. */
  seed: number
}

/** Exact canonical XZ positions of left and right arch piers (`-X` and `+X` in local space). */
export function archPierPositions(a: Pick<ArchPlacement, 'x' | 'z' | 'yaw' | 'halfSpan' | 'pierRadius'>): [{ x: number; z: number }, { x: number; z: number }] {
  const cosY = Math.cos(a.yaw)
  const sinY = Math.sin(a.yaw)
  const off = a.halfSpan + a.pierRadius * 0.9
  return [
    { x: a.x - off * cosY, z: a.z + off * sinY },
    { x: a.x + off * cosY, z: a.z - off * sinY },
  ]
}

function archSlipstreamSample(
  data: TerrainData,
  x: number,
  y: number,
  z: number,
  out: { x: number; y: number; z: number } | null,
  vx = 0,
  vz = 0,
  strength: number = worldArchDraft.value,
): number {
  if (!worldArches.value || !(strength > 0) || !data.arches?.length) return 0
  const sClamped = Math.min(2, strength)
  let peak = 0
  for (const a of data.arches) {
    const dx = wrapDelta(a.x, x, data.size)
    const dz = wrapDelta(a.z, z, data.size)
    const sinY = Math.sin(a.yaw)
    const cosY = Math.cos(a.yaw)
    const along = dx * sinY + dz * cosY
    const across = dx * cosY - dz * sinY
    const relY = y - a.y
    const maxAlong = Math.max(12, a.pierRadius * 2.4 + 6)
    const maxAcross = a.halfSpan * 0.85
    if (Math.abs(along) >= maxAlong || Math.abs(across) >= maxAcross || relY < -1.0 || relY > a.archHeight * 0.94) continue

    const vAlong = (Number.isFinite(vx) ? vx : 0) * sinY + (Number.isFinite(vz) ? vz : 0) * cosY
    const speedAlong = Math.abs(vAlong)
    if (speedAlong < 2.5) continue

    const axial = smoothstep(maxAlong, maxAlong * 0.25, Math.abs(along))
    const lateral = smoothstep(maxAcross, maxAcross * 0.2, Math.abs(across))
    const vert = smoothstep(a.archHeight * 0.94, a.archHeight * 0.55, relY)
    const speedScale = smoothstep(2.5, 14, speedAlong)
    const env = axial * lateral * vert * speedScale
    if (env <= 0) continue
    if (env > peak) peak = env

    if (out) {
      const push = 11.0 * env * sClamped * (vAlong >= 0 ? 1 : -1)
      const center = -(across / maxAcross) * 2.0 * env * sClamped
      out.x += sinY * push + cosY * center
      out.z += cosY * push - sinY * center
    }
  }
  return Math.min(1, peak * sClamped)
}

/** Smooth Venturi slipstream acceleration and centering while threading any natural arch opening. */
export function archSlipstreamForceAt(
  data: TerrainData,
  x: number,
  y: number,
  z: number,
  out: { x: number; y: number; z: number },
  vx = 0,
  vz = 0,
  strength: number = worldArchDraft.value,
): number {
  return archSlipstreamSample(data, x, y, z, out, vx, vz, strength)
}

/** Normalized [0, 1] tunnel slipstream intensity at a position and horizontal velocity. */
export function archDraftIntensityAt(
  data: TerrainData,
  x: number,
  y: number,
  z: number,
  vx = 0,
  vz = 0,
  strength: number = worldArchDraft.value,
): number {
  return archSlipstreamSample(data, x, y, z, null, vx, vz, strength)
}

function targetArchCount(look: number): number {
  if (look === 4 || look === 2) return 6
  if (look === 6 || look === 1) return 5
  if (look === 7) return 3
  return 4
}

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
  if (lake && Math.hypot(wrapDelta(x, lake.x, data.size), wrapDelta(z, lake.z, data.size)) < lake.radius + 30) return false
  if (Math.hypot(wrapDelta(x, v.x, data.size), wrapDelta(z, v.z, data.size)) < v.calderaRadius * 1.45 + 30) return false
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

function clearsFeatures(
  data: TerrainData,
  placed: readonly ArchPlacement[],
  x: number,
  z: number,
  extraSpawnPad: number,
): boolean {
  const size = data.size
  const spawnMin = SPAWN_BLEND_RADIUS + extraSpawnPad
  for (const sp of data.layout.spawns) {
    const dx = wrapDelta(x, sp.x, size), dz = wrapDelta(z, sp.z, size)
    if (dx * dx + dz * dz < spawnMin * spawnMin) return false
  }
  if (data.monument) {
    const mr = data.monument.radius + 35
    const dx = wrapDelta(x, data.monument.x, size), dz = wrapDelta(z, data.monument.z, size)
    if (dx * dx + dz * dz < mr * mr) return false
  }
  if (data.caves) {
    for (const c of data.caves) {
      const cr = c.clearRadius + 25
      const dx = wrapDelta(x, c.x, size), dz = wrapDelta(z, c.z, size)
      if (dx * dx + dz * dz < cr * cr) return false
    }
  }
  for (const prev of placed) {
    const dx = wrapDelta(x, prev.x, size), dz = wrapDelta(z, prev.z, size)
    if (dx * dx + dz * dz < 120 * 120) return false
  }
  return true
}

export const archPass: TerrainPass = {
  name: 'arches',
  run(data) {
    const s = new HeightSampler(data)
    const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
    const wantCount = targetArchCount(look)
    const ice = look === 4
    const wet = data.settings.dry <= 0
    const next = rng(subSeed(data.seed, 86))
    const placed: ArchPlacement[] = []
    const n = { x: 0, y: 0, z: 0 }

    // 1. Place up to 2 road-spanning arches on straight, gentle road stretches.
    const roadCandidates: { x: number; y: number; z: number; yaw: number; score: number }[] = []
    for (const road of data.roads) {
      if (road.kind !== 'plain' && road.kind !== 'volcano' && road.kind !== 'hill') continue
      const pts = road.points
      if (pts.length < 24) continue
      const fordSet = new Set<number>()
      if (road.fords) {
        for (const f of road.fords) {
          for (let k = f.start - 4; k <= f.end + 4; k++) fordSet.add(k)
        }
      }
      for (let i = 10; i < pts.length - 10; i += 6) {
        if (fordSet.has(i)) continue
        const pPrev = pts[i - 4]
        const pMid = pts[i]
        const pNext = pts[i + 4]
        const d1x = pMid.x - pPrev.x, d1z = pMid.z - pPrev.z
        const d2x = pNext.x - pMid.x, d2z = pNext.z - pMid.z
        const l1 = Math.hypot(d1x, d1z), l2 = Math.hypot(d2x, d2z)
        if (l1 < 8 || l2 < 8) continue
        const dot = (d1x * d2x + d1z * d2z) / (l1 * l2)
        if (dot < 0.96) continue
        const grade = Math.abs(pNext.y - pPrev.y) / (l1 + l2)
        if (grade > 0.1) continue
        const wx = wrapCoord(pMid.x, data.size)
        const wz = wrapCoord(pMid.z, data.size)
        const gy = s.heightAt(wx, wz)
        if (wet && gy < 2.5) continue
        if (!liquidClear(data, wx, wz, 22)) continue
        const yaw = Math.atan2((d1x / l1 + d2x / l2) * 0.5, (d1z / l1 + d2z / l2) * 0.5)
        roadCandidates.push({ x: wx, y: gy, z: wz, yaw, score: dot - grade * 2 + next() * 0.15 })
      }
    }
    roadCandidates.sort((a, b) => b.score - a.score)

    for (const c of roadCandidates) {
      if (placed.length >= 2) break
      const halfSpan = 10.5 + next() * 2.0
      const archHeight = 11.5 + next() * 4.0
      const pierRadius = 2.6 + next() * 0.9
      const crownThick = 2.2 + next() * 0.8
      if (!clearsFeatures(data, placed, c.x, c.z, 26)) continue
      const [leftP, rightP] = archPierPositions({ x: c.x, z: c.z, yaw: c.yaw, halfSpan, pierRadius })
      const footLeftY = s.heightAt(leftP.x, leftP.z)
      const footRightY = s.heightAt(rightP.x, rightP.z)
      if (wet && (footLeftY < 2.2 || footRightY < 2.2)) continue
      if (Math.abs(footLeftY - c.y) > 4 || Math.abs(footRightY - c.y) > 4) continue
      if (!liquidClear(data, leftP.x, leftP.z, pierRadius + 4)) continue
      if (!liquidClear(data, rightP.x, rightP.z, pierRadius + 4)) continue
      placed.push({
        x: c.x, y: c.y, z: c.z, yaw: c.yaw,
        halfSpan, archHeight, pierRadius, crownThick,
        footLeftY, footRightY, roadSpanning: true, ice,
        seed: (subSeed(data.seed, 200 + placed.length) ^ 0x9e3779b9) >>> 0,
      })
    }

    // 2. Place remaining natural landscape arches on open, drivable terrain.
    const half = data.size * 0.44
    for (let attempt = 0; attempt < 420 && placed.length < wantCount; attempt++) {
      const x = (next() * 2 - 1) * half
      const z = (next() * 2 - 1) * half
      const y = s.heightAt(x, z)
      if (wet && y < 3) continue
      const ny = s.normalAt(x, z, n).y
      if (ny < 0.88) continue
      const halfSpan = 9.0 + next() * 4.0
      const archHeight = 10.0 + next() * 5.0
      const pierRadius = 2.5 + next() * 1.1
      const crownThick = 2.2 + next() * 0.9
      if (sampleRoadDist(data, x, z) < ROAD_FLAT_HALF + halfSpan + 12) continue
      if (!clearsFeatures(data, placed, x, z, 20)) continue
      if (!liquidClear(data, x, z, halfSpan + pierRadius + 8)) continue

      let chosen: ArchPlacement | null = null
      const yawBase = next() * Math.PI
      for (let t = 0; t < 4; t++) {
        const yaw = yawBase + (t * Math.PI) / 4
        const [leftP, rightP] = archPierPositions({ x, z, yaw, halfSpan, pierRadius })
        const footLeftY = s.heightAt(leftP.x, leftP.z)
        const footRightY = s.heightAt(rightP.x, rightP.z)
        if (wet && (footLeftY < 2.0 || footRightY < 2.0)) continue
        if (Math.abs(footLeftY - y) > 5 || Math.abs(footRightY - y) > 5) continue
        if (sampleRoadDist(data, leftP.x, leftP.z) < ROAD_FLAT_HALF + pierRadius + 6) continue
        if (sampleRoadDist(data, rightP.x, rightP.z) < ROAD_FLAT_HALF + pierRadius + 6) continue
        if (!liquidClear(data, leftP.x, leftP.z, pierRadius + 4)) continue
        if (!liquidClear(data, rightP.x, rightP.z, pierRadius + 4)) continue
        // Ensure the forward/aft axis through the portal sits over dry, gently graded ground.
        const sinY = Math.sin(yaw), cosY = Math.cos(yaw)
        const frontY = s.heightAt(x + sinY * 14, z + cosY * 14)
        const backY = s.heightAt(x - sinY * 14, z - cosY * 14)
        if (wet && (frontY < 2.0 || backY < 2.0)) continue
        if (Math.abs(frontY - y) > 3.5 || Math.abs(backY - y) > 3.5) continue
        chosen = {
          x, y, z, yaw, halfSpan, archHeight, pierRadius, crownThick,
          footLeftY, footRightY, roadSpanning: false, ice,
          seed: (subSeed(data.seed, 220 + placed.length * 7 + t) ^ 0x85ebca6b) >>> 0,
        }
        break
      }
      if (chosen) placed.push(chosen)
    }

    data.arches = placed
  },
}
