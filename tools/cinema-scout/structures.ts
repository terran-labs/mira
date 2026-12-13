/**
 * Every built thing in a world with its footprint, and the launch ramps with their real deck
 * geometry, read from the same generators and shape builders the game draws and collides with
 * (MonumentSystem.ts builds ramps with buildArchitectureShape and exactly this ground function).
 */
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { ARCH_FOOTPRINT_RADIUS, type ArchitecturePlacement } from '../../src/world/terrain/architectureLayout'
import type { MonumentShape } from '../../src/world/terrain/monumentShapes'
import { launchRampProfile } from '../../src/world/terrain/launchRampProfile'
import { rng } from '../../src/world/terrain/noise'
import { headingOf, type World } from './world'

export interface Structure {
  kind: string
  x: number
  y: number
  z: number
  /** Horizontal footprint radius, metres. */
  radius: number
  /** Top above the placement's ground, metres, when known. */
  height?: number
}

/** All structures: the monument, secondary architecture (ramps, overlooks, arcades), space bases, arches, spawn pads. */
export function structures(w: World): Structure[] {
  const d = w.data, out: Structure[] = []
  const m = d.monument
  if (m) out.push({ kind: 'monument', x: m.x, y: m.y, z: m.z, radius: m.radius })
  for (const a of d.architectures ?? []) out.push({ kind: a.kind, x: a.x, y: a.y, z: a.z, radius: Math.max(a.radius, ARCH_FOOTPRINT_RADIUS[a.kind]) * a.scale })
  for (const b of d.spaceBases ?? []) out.push({ kind: `space-base:${b.archetype}`, x: b.x, y: b.y, z: b.z, radius: b.footprintRadius })
  for (const a of d.arches ?? []) out.push({ kind: 'arch', x: a.x, y: a.y, z: a.z, radius: a.halfSpan + a.pierRadius * 2, height: a.archHeight })
  for (const s of d.layout.spawns) out.push({ kind: 'spawn-pad', x: s.x, y: w.ground(s.x, s.z), z: s.z, radius: 26 })
  return out
}

/** Distance in the ground plane across the torus. */
export function flatDist(w: World, ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(w.delta(ax, bx), w.delta(az, bz))
}

/** Nearest structure to (x, z) and the clear distance to its footprint edge. */
export function nearestStructure(w: World, list: Structure[], x: number, z: number): { s: Structure | null; clear: number } {
  let best: Structure | null = null, clear = Infinity
  for (const s of list) {
    const c = flatDist(w, x, z, s.x, s.z) - s.radius
    if (c < clear) { clear = c; best = s }
  }
  return { s: best, clear }
}

/** The ground function the game passes the shape builder (MonumentSystem.ts), in local unscaled metres. */
export function archGround(w: World, a: ArchitecturePlacement) {
  const yaw = Math.atan2(a.dirX, a.dirZ), sinY = Math.sin(yaw), cosY = Math.cos(yaw)
  return (lx: number, lz: number) => {
    const x = lx * a.scale, z = lz * a.scale
    return (w.ground(a.x + x * cosY + z * sinY, a.z - x * sinY + z * cosY) - a.y) / a.scale
  }
}

export function archShape(w: World, a: ArchitecturePlacement): MonumentShape {
  return buildArchitectureShape(a, archGround(w, a))
}

export interface Ramp {
  kind: string
  placement: ArchitecturePlacement
  /** Unit launch direction on the ground (the deck rises along it). */
  dirX: number
  dirZ: number
  /** Launch heading, radians, game convention, and degrees. */
  heading: number
  bearingDeg: number
  /** The lip: the deck's highest edge, centre, world metres. */
  lip: { x: number; y: number; z: number }
  /** Deck pitch at the lip, degrees above horizontal. */
  lipAngleDeg: number
  /** Where a vehicle starts its run: on the ground before the deck, world metres. */
  approach: { x: number; z: number }
  /** Deck width at the lip, metres. */
  width: number
}

const RAMP_KINDS = new Set(['launch-ramp', 'spine-ramp', 'split-kickers'])

/**
 * The launch ramps, with their lip measured from the drawn mesh: the highest vertices near the
 * deck's centre line, and the pitch from the deck vertices just behind the lip.
 */
export function ramps(w: World): Ramp[] {
  const out: Ramp[] = []
  for (const a of w.data.architectures ?? []) {
    if (!RAMP_KINDS.has(a.kind)) continue
    const shape = archShape(w, a)
    const s = a.scale, P = shape.position
    // Local frame: +Z is the facing (dirX, dirZ); local x is across. The game's yaw maps local to world.
    // Deck points near the centre line (|x| < 2 m local), as (z, y).
    const pts: [number, number, number][] = []
    for (let i = 0; i < P.length; i += 3) pts.push([P[i], P[i + 1], P[i + 2]])
    const centre = pts.filter(p => Math.abs(p[0]) < 2.5)
    if (!centre.length) continue
    let top = centre[0]
    for (const p of centre) if (p[1] > top[1]) top = p
    let profilePitch: number | null = null
    if (a.kind === 'launch-ramp') {
      // Exact: the deck profile the builder draws (architectureShapes.ts buildLaunchRamp), same stream.
      const prof = launchRampProfile(archGround(w, a), rng(a.seed))
      const n = prof.samples.length, last = prof.samples[n - 1], prev = prof.samples[n - 2]
      top = [0, last.y, last.z]
      profilePitch = Math.atan2(last.y - prev.y, last.z - prev.z) * 180 / Math.PI
    }
    // Pitch: the highest deck point roughly 3 to 6 m behind the lip along the facing.
    const behind = centre.filter(p => top[2] - p[2] > 2.5 && top[2] - p[2] < 6.5)
    let pitch = profilePitch ?? 0
    if (profilePitch === null && behind.length) {
      let b = behind[0]
      for (const p of behind) if (p[1] > b[1]) b = p
      pitch = Math.atan2(top[1] - b[1], top[2] - b[2]) * 180 / Math.PI
    }
    const xs = pts.filter(p => Math.abs(p[2] - top[2]) < 1.5 && Math.abs(p[1] - top[1]) < 0.6).map(p => p[0])
    const width = xs.length ? (Math.max(...xs) - Math.min(...xs)) * s : 0
    const yaw = Math.atan2(a.dirX, a.dirZ), sinY = Math.sin(yaw), cosY = Math.cos(yaw)
    const toWorld = (lx: number, lz: number) => ({ x: a.x + (lx * cosY + lz * sinY) * s, z: a.z + (-lx * sinY + lz * cosY) * s })
    const lipXZ = toWorld(top[0], top[2])
    let minZ = Infinity
    for (const p of centre) minZ = Math.min(minZ, p[2])
    const app = toWorld(0, minZ - 25 / s)
    const heading = headingOf(a.dirX, a.dirZ)
    out.push({
      kind: a.kind, placement: a, dirX: a.dirX, dirZ: a.dirZ, heading, bearingDeg: ((heading * 180 / Math.PI) % 360 + 360) % 360,
      lip: { x: lipXZ.x, y: a.y + top[1] * s, z: lipXZ.z }, lipAngleDeg: pitch, approach: app, width,
    })
  }
  return out
}
