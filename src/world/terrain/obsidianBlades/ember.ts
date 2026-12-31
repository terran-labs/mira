import { flashSwitches } from '../../../core/flashSwitches'
import { fissureAt, type FireFissures } from '../fireFissures'
import { wrapDelta } from '../landforms'
import type { LavaFeatures, LavaRiverPoint } from '../lava'
import type { Bounds } from './draw'

export interface GlassSources {
  scree?: { data: import('../generate').TerrainData; banks: import('../lavaBanks').BankSources }
  cell?: number
  lava: LavaFeatures
  rivers?: readonly (readonly LavaRiverPoint[])[]
  fissures?: FireFissures | null
  sea: number
}

interface Source {
  x: number; y: number; z: number
  dx: number; dy: number; dz: number; inv: number
  heat: number; change: number; radius: number; reach: number; bound: number
}

/** Reduce the drawn centrelines to short pieces for the one-time light
 * bake. A pool is a piece of zero length. Read the ground's final heat
 * field, so covering a crack with the terrain brush also kills its light. */
export function glassSources({ lava, rivers, fissures, sea }: GlassSources) {
  const sources: Source[] = []
  function add(a: LavaRiverPoint, b: LavaRiverPoint, radius: number, reach: number, heat = 1, end = 1) {
    if (Math.max(a.y, b.y) < sea || !(heat || end)) return
    const dx = b.x - a.x, dz = b.z - a.z, length2 = dx * dx + dz * dz
    sources.push({ ...a, dx, dy: b.y - a.y, dz, inv: length2 ? 1 / length2 : 0,
      heat, change: end - heat, radius, reach, bound: radius + reach + Math.sqrt(length2) * .5 })
  }
  function pool(disc: { x: number; z: number; radius: number; surface: number }) {
    const p = { x: disc.x, y: disc.surface, z: disc.z }
    add(p, p, disc.radius, 68)
  }
  if (lava.lake) pool(lava.lake)
  for (const p of lava.pools) pool(p)
  for (const [k, r] of lava.rivers.entries()) {
    if (r.source) pool(r.source)
    const points = rivers?.[k] ?? r.points
    let a = points[0]
    for (let j = 1; j < points.length; j++) {
      const b = points[j]
      if (j + 1 < points.length && (b.x - a.x) ** 2 + (b.z - a.z) ** 2 < 36) continue
      add(a, b, r.width * .5, 68)
      a = b
    }
  }
  if (fissures && !flashSwitches.fissures0) for (const { points: p } of fissures.lines) {
    let a = { x: p[0], y: p[1], z: p[2] }, heat = 0
    for (let j = 4; j < p.length; j += 4) {
      if (j % 12 && j + 4 < p.length) continue
      const b = { x: p[j], y: p[j + 1], z: p[j + 2] }
      const end = j + 4 < p.length ? Math.abs(fissureAt(fissures, b.x, b.z).heat) : 0
      add(a, b, .6, 21, heat * .68, end * .68)
      a = b
      heat = end
    }
  }
  return sources
}

/** The channel width includes the banks. At a drop the actual melt is
 * much narrower. Measure against the two curved streams in three
 * dimensions so the rock beyond their rims stays dark. */
function curtainLight(f: NonNullable<Bounds['fall']>, x: number, y: number, z: number,
  nx: number, ny: number, nz: number) {
  const u = (z - f.p.z) * f.dx - (x - f.p.x) * f.dz
  let best = 0
  for (const r of f.rows) {
    const { half, split, gap } = r.fall
    const side = u - half * split
    const across = Math.max(0, Math.abs(u) - half, gap - Math.abs(side))
    const forward = (r.x - x) * f.dx + (r.z - z) * f.dz
    const dy = r.y - y
    const distance2 = forward * forward + across * across + dy * dy
    if (distance2 >= 16) continue
    const toward = side > 0 ? half * (1 + split) * .5 : half * (split - 1) * .5
    const facing = ((nz * f.dx - nx * f.dz) * (toward - u) + (nx * f.dx + nz * f.dz) * forward + ny * dy)
      / Math.sqrt((toward - u) ** 2 + forward * forward + dy * dy + .01)
    best = Math.max(best, (.265 + .59 * Math.max(0, facing)) * (1 - distance2 / 16) / (1 + .58 * distance2))
  }
  return best
}

/** Bake once per level while packing. The same attribute then follows a
 * site across the world seam and through every change of light and LOD. */
export function* bakeGlassSteps(sources: readonly Source[], size: number, site: Bounds, first: number, end: number,
  position: Float32Array, normal: Float32Array, light: Float32Array) {
  if (site.fall) {
    for (let i = first; i < end; i++) {
      const j = i * 3
      light[i] = curtainLight(site.fall, position[j], position[j + 1], position[j + 2], normal[j], normal[j + 1], normal[j + 2])
    }
    return
  }
  const nearby: Source[] = []
  for (const s of sources) {
    const dx = wrapDelta(s.x + s.dx * .5, site.x, size), dz = wrapDelta(s.z + s.dz * .5, site.z, size)
    if (dx * dx + dz * dz > (site.radius + s.bound) ** 2) continue
    nearby.push({ ...s, x: site.x + dx - s.dx * .5, z: site.z + dz - s.dz * .5 })
  }
  if (!nearby.length) return
  // A tall cluster can have several thousand vertices facing a bend
  // with dozens of nearby segments. Keep the shortlist across slices.
  for (let start = first; start < end; start += 256) {
    if (start > first) yield
    bakeRange(nearby, start, Math.min(start + 256, end), position, normal, light)
  }
}

function bakeRange(nearby: Source[], first: number, end: number,
  position: Float32Array, normal: Float32Array, light: Float32Array) {
  for (let i = first; i < end; i++) {
    const j = i * 3, x = position[j], y = position[j + 1], z = position[j + 2]
    let best = 0
    for (const s of nearby) {
      const u = s.x - x, v = s.z - z
      const t = Math.min(1, Math.max(0, -(u * s.dx + v * s.dz) * s.inv))
      const dx = u + t * s.dx, dz = v + t * s.dz, r2 = dx * dx + dz * dz
      if (r2 > (s.radius + s.reach) ** 2) continue
      const r = Math.sqrt(r2), edge = Math.max(0, r - s.radius)
      // The root of a blade can be buried several metres. Give it the
      // light at the foot and let interpolation carry that up the face.
      const up = Math.max(0, y - (s.y + t * s.dy))
      const left = 1 - (edge * edge + 3 * up * up) / (s.reach * s.reach)
      if (left <= 0) continue
      const facing = (dx * normal[j] + dz * normal[j + 2]) / Math.max(.1, r) - normal[j + 1] * .65
      const weight = Math.min(1, Math.max(0, .15 + .85 * facing))
      best = Math.max(best, (s.heat + t * s.change) * weight * left / (1 + edge * .027 + up * .12))
    }
    light[i] = best
  }
}
