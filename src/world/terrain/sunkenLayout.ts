/**
 * Pure sunken structure layout planner and ring-gate current force extracted from sunkenStructures.ts.
 * Zero geometry or Three.js dependencies so terrain boot and seabed layout stay lightweight.
 */
import { defineParam } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { hasMarineEcosystem } from './worldTraits'
import { nearCavern } from './caves/cavernLayout'
import { madeGround } from './madeGround'
import { hash2, rng, smoothstep, subSeed } from './noise'
import { HeightSampler } from './sampler'
import { hasMarsOceans } from './settings'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'

export const worldSunkenGateBoost = defineParam({
  id: 'world.sunkenGateBoost',
  label: 'Sunken gate current',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export const worldSunkenGlow = defineParam({
  id: 'world.sunkenGlow',
  label: 'Sunken beacon glow',
  group: 'World',
  scope: 'world',
  default: 1,
  min: 0,
  max: 2,
  step: 0.1,
})

export const SUNKEN_KIND = {
  starship: 0,
  ringGate: 1,
  beacon: 2,
  ribs: 3,
  sunkenTemple: 4,
  hydroObservatory: 5,
  sporeSpire: 6,
} as const
export const SUNKEN_KIND_COUNT = 7
export const SUNKEN_KIND_NAMES = [
  'Starship hull',
  'Alien ring gate',
  'Beacon tower',
  'Hull ribs',
  'Sunken colonnade',
  'Deep observatory',
  'Bioluminescent sanctuary',
] as const
/** Footprint radius of each design, metres before scale. The reef keeps clear of it. */
export const SUNKEN_KIND_RADIUS: readonly number[] = [40, 28, 17, 28, 26, 24, 24]
/** Top of each design above the bed, metres before scale. Submerged placement keeps it under the sea. */
export const SUNKEN_KIND_HEIGHT: readonly number[] = [15.5, 22, 25, 12.5, 17.5, 18, 21]

/** Biome-curated structure set for each world look (`terrain.look` 0..8). */
export function biomeSunkenKinds(look: number): readonly number[] {
  if (look === 3) return [0, 1, 2, 3, 4]
  if (look === 8) return [6, 4, 1, 3, 2]
  if (look === 2 || look === 4) return [5, 2, 1, 0, 4]
  return [5, 6, 0, 1, 2]
}
/** Water kept over the top of every structure, metres. None breaks the surface (#228). */
export const SUNKEN_HEADROOM = 2.5
/** Map marker colour for creators (Minimap 'landmark'): sea cyan against the monument's gold. */
export const SUNKEN_MARKER_COLOR = '#5fe3ff'

export interface SunkenSite {
  x: number
  y: number
  z: number
  /** Unit facing vector in XZ. */
  dirX: number
  dirZ: number
  kind: number
  /** World biome `terrain.look` (0..8), used to style ancient alien gates. */
  look: number
  /** Footprint radius, metres, scale applied. */
  radius: number
  scale: number
  /** Per-site seed: it shapes the design. */
  seed: number
}

const unit01 = (bits: number): number => (bits >>> 0) / 4294967296
const TAU = Math.PI * 2
const FOOTPRINT_X = Float64Array.from({ length: 12 }, (_, k) => Math.cos((k / (k < 8 ? 8 : 4)) * TAU) * (k < 8 ? 1 : 0.5))
const FOOTPRINT_Z = Float64Array.from({ length: 12 }, (_, k) => Math.sin((k / (k < 8 ? 8 : 4)) * TAU) * (k < 8 ? 1 : 0.5))

const layouts = new WeakMap<TerrainData, Map<number, SunkenSite[]>>()
const ringGatesByLayout = new WeakMap<readonly SunkenSite[], { gates: SunkenSite[]; maxY: number }>()

/** Whether the bed under a wreck is near enough level, and far enough down. */
function liesLevel(bed: HeightSampler, sea: number, x: number, z: number, y: number, radius: number): boolean {
  for (let k = 0; k < 12; k++) {
    const h = bed.heightAt(x + FOOTPRINT_X[k] * radius, z + FOOTPRINT_Z[k] * radius)
    if (Math.abs(h - y) >= 2.5 + radius * 0.05 || sea - h < SUNKEN_HEADROOM) return false
  }
  return true
}

/**
 * Where this world's sunken structures lie for a sea level: deterministic, fleet wrecks and
 * alien gates spread a fifth of the world apart, every one whole under the sea with
 * `SUNKEN_HEADROOM` of water over its top. One of each design appears before any repeats. Dry
 * worlds get none.
 */
export function buildSunkenLayout(data: TerrainData, sea: number): readonly SunkenSite[] {
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings, sea, seaKind: 1 }), 'geology:sunken-structures')) return []
  if (data.settings.dry > 0 || hasMarsOceans(data.settings) || !hasMarineEcosystem(data) || !Number.isFinite(sea)) return []
  let bySea = layouts.get(data)
  if (!bySea) layouts.set(data, (bySea = new Map()))
  const cached = bySea.get(sea)
  if (cached) return cached

  if (data.made) {
    // Chosen on the world as it was made (madeGround.ts): one whose bed was shaped since stays while it still lies whole under the sea.
    const now = new HeightSampler(data), made = madeGround(now)
    const kept = buildSunkenLayout(data.made, sea).flatMap(w => {
      const y = w.y + now.heightAt(w.x, w.z) - made.heightAt(w.x, w.z)
      if (sea - y < SUNKEN_KIND_HEIGHT[w.kind] * w.scale + SUNKEN_HEADROOM || !liesLevel(now, sea, w.x, w.z, y, w.radius)) return []
      return [y === w.y ? w : { ...w, y }]
    })
    bySea.set(sea, kept)
    return kept
  }

  const s = new HeightSampler(data)
  const seed = subSeed(data.seed, 87)
  const next = rng(seed)
  const size = data.size, half = size / 2
  const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
  const want = Math.max(5, Math.min(8, Math.round(size / 460)))
  // The biome-curated order designs are handed out in: a seeded shuffle per world seed.
  const order = [...biomeSunkenKinds(look)]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const t = order[i]; order[i] = order[j]; order[j] = t
  }

  const n = { x: 0, y: 0, z: 0 }
  const grid = 36
  interface Candidate { x: number; y: number; z: number; depth: number; ny: number; tie: number }
  const deep: Candidate[] = []
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const x = wrapCoord(-half + ((gx + next()) / grid) * size, size)
      const z = wrapCoord(-half + ((gz + next()) / grid) * size, size)
      const tie = next()
      const y = s.heightAt(x, z)
      const depth = sea - y
      const ny = s.normalAt(x, z, n).y
      if (depth >= 12 && ny >= 0.9) deep.push({ x, y, z, depth, ny, tie })
    }
  }

  const clearOfMonument = (x: number, z: number, radius: number): boolean => {
    const m = data.monument
    if (!m) return true
    const dx = wrapDelta(x, m.x, size), dz = wrapDelta(z, m.z, size), lim = m.radius + radius + 24
    return dx * dx + dz * dz >= lim * lim
  }
  const clearOfSpawns = (x: number, z: number, minPad0: number, minOther: number): boolean => {
    const spawns = data.layout.spawns
    const lim0Sq = minPad0 * minPad0, limOSq = minOther * minOther
    for (let i = 0; i < spawns.length; i++) {
      const sp = spawns[i]
      const dx = wrapDelta(x, sp.x, size), dz = wrapDelta(z, sp.z, size)
      if (dx * dx + dz * dz < (i === 0 ? lim0Sq : limOSq)) return false
    }
    return true
  }
  const spacing = size * 0.18
  const spacingSq = spacing * spacing
  const sites: SunkenSite[] = []

  for (let slot = 0; slot < want; slot++) {
    const kind = order[slot % order.length]
    const wish = 0.9 + 0.25 * unit01(hash2(slot, 3, seed))
    let best: SunkenSite | null = null
    let bestScore = -Infinity
    for (let ci = 0; ci < deep.length; ci++) {
      const c = deep[ci]
      const scale = Math.min(wish, (c.depth - SUNKEN_HEADROOM) / SUNKEN_KIND_HEIGHT[kind])
      if (scale < 0.7) continue
      // Shallower beds catch more daylight; deep ones still invite exploration by glow beams.
      const light = 1 - Math.min(1, Math.max(0, (c.depth - 22) / 36))
      const score = scale * 2 + light * 3 + c.tie * 0.8
      if (score <= bestScore) continue
      let tooClose = false
      for (let si = 0; si < sites.length; si++) {
        const dx = wrapDelta(c.x, sites[si].x, size), dz = wrapDelta(c.z, sites[si].z, size)
        if (dx * dx + dz * dz < spacingSq) { tooClose = true; break }
      }
      if (tooClose) continue
      const radius = SUNKEN_KIND_RADIUS[kind] * scale
      if (!clearOfMonument(c.x, c.z, radius)) continue
      // Never over or in a cave's lane (#705): the wreck's footprint plus room to swim round it.
      if (nearCavern(data, c.x, c.z, radius + 16)) continue
      if (!clearOfSpawns(c.x, c.z, radius + 35, radius + 30)) continue
      if (!liesLevel(s, sea, c.x, c.z, c.y, radius)) continue
      const turn = unit01(hash2(slot, 5, seed)) * TAU
      bestScore = score
      best = {
        x: c.x, y: c.y, z: c.z,
        dirX: Math.sin(turn), dirZ: Math.cos(turn),
        kind, look, radius, scale,
        seed: hash2(slot, 7, seed) >>> 0,
      }
    }
    if (best) sites.push(best)
  }
  bySea.set(sea, sites)
  return sites
}

/**
 * Gentle underwater ocean current & buoyant push through ancient alien ring gates. Continuous finite
 * acceleration (m/s^2) written to `out`; bi-directional along the driver's crossing direction.
 */
export function sunkenGateForceAt(
  data: TerrainData,
  sea: number,
  seaKind: number,
  clockSec: number,
  x: number,
  y: number,
  z: number,
  out: { x: number; y: number; z: number },
  vx = 0,
  vz = 0,
  strength: number = worldSunkenGateBoost.value,
): boolean {
  if (
    data.settings.dry > 0 || seaKind !== 1
    || !Number.isFinite(strength) || !(strength > 0)
    || !Number.isFinite(clockSec) || !Number.isFinite(sea)
    || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
  ) return false
  const sites = buildSunkenLayout(data, sea)
  let info = ringGatesByLayout.get(sites)
  if (!info) {
    const gates: SunkenSite[] = []
    let maxY = -Infinity
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i]
      if (s.kind !== SUNKEN_KIND.ringGate) continue
      gates.push(s)
      const top = s.y + (4.6 + 12.5) * s.scale
      if (top > maxY) maxY = top
    }
    info = { gates, maxY }
    ringGatesByLayout.set(sites, info)
  }
  const gates = info.gates
  if (gates.length === 0 || y >= info.maxY) return false
  let applied = false
  const sClamped = Math.min(2, strength)
  const size = data.size, half = size * 0.5
  for (let i = 0; i < gates.length; i++) {
    const site = gates[i]
    const maxAlong = 14 * site.scale
    const maxRadial = 12.5 * site.scale
    const cy = site.y + 4.6 * site.scale
    const dy = y - cy
    if (y < site.y - 1.0 || dy >= maxRadial || dy <= -maxRadial) continue
    const maxBound = 18.8 * site.scale
    let dx = x - site.x
    if (dx > half || dx < -half) dx = nearestImage(x, site.x, size) - site.x
    if (dx >= maxBound || dx <= -maxBound) continue
    let dz = z - site.z
    if (dz > half || dz < -half) dz = nearestImage(z, site.z, size) - site.z
    if (dz >= maxBound || dz <= -maxBound) continue
    const along = dx * site.dirX + dz * site.dirZ
    if (along >= maxAlong || along <= -maxAlong) continue
    const across = dx * site.dirZ - dz * site.dirX
    if (across >= maxRadial || across <= -maxRadial) continue
    const radSq = across * across + dy * dy
    if (radSq >= maxRadial * maxRadial) continue
    const radial = Math.sqrt(radSq)

    const axialFall = smoothstep(maxAlong, maxAlong * 0.2, Math.abs(along))
    const radFall = smoothstep(maxRadial, maxRadial * 0.3, radial)
    const env = axialFall * radFall * sClamped
    if (env <= 0) continue

    const phase = (site.seed & 1023) * 0.006 + clockSec * 1.9
    const pulse = 0.78 + 0.22 * Math.sin(phase)
    const vAlong = (Number.isFinite(vx) ? vx : 0) * site.dirX + (Number.isFinite(vz) ? vz : 0) * site.dirZ
    const push = Math.abs(vAlong) >= 0.5
      ? 6.5 * env * pulse * (vAlong >= 0 ? 1 : -1)
      : 3.0 * env * pulse

    out.x += site.dirX * push
    out.z += site.dirZ * push
    out.y += 2.2 * env * pulse

    // Gentle radial centering inside the bore.
    const centerScaled = 1.2 * env / Math.max(1, maxRadial)
    out.x += -site.dirZ * across * centerScaled
    out.z += site.dirX * across * centerScaled
    out.y += -dy * centerScaled * 0.6
    applied = true
  }
  return applied
}

