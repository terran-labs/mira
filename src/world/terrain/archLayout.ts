/**
 * Deterministic procedural placement of natural drive-through stone and glacier-ice arches (#21).
 *
 * Pure TypeScript with zero Three.js, DOM, or Rapier imports so terrain generation matches
 * identically across Web Workers, headless tests, and clients. Never modifies `data.heights`,
 * leaving terrain checksums, road grades, and spawn pads unchanged.
 */
import { defineParam } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { type TerrainData, type TerrainPass } from './generate'
import { smoothstep } from './noise'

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
  if (!worldArches.value || !Number.isFinite(x + y + z + strength) || !(strength > 0) || !data.arches?.length) return 0
  const sClamped = Math.min(2, strength)
  const arches = data.arches
  const size = data.size
  const safeVx = Number.isFinite(vx) ? vx : 0
  const safeVz = Number.isFinite(vz) ? vz : 0
  let peak = 0
  for (let i = 0; i < arches.length; i++) {
    const a = arches[i]
    const relY = y - a.y
    const topY = a.archHeight * 0.94
    if (relY < -1.0 || relY > topY) continue
    const dx = wrapDelta(a.x, x, size)
    const dz = wrapDelta(a.z, z, size)
    const maxAlong = Math.max(12, a.pierRadius * 2.4 + 6)
    const maxAcross = a.halfSpan * 0.85
    if (dx * dx + dz * dz >= maxAlong * maxAlong + maxAcross * maxAcross) continue
    const sinY = Math.sin(a.yaw)
    const cosY = Math.cos(a.yaw)
    const along = dx * sinY + dz * cosY
    const absAlong = along < 0 ? -along : along
    if (absAlong >= maxAlong) continue
    const across = dx * cosY - dz * sinY
    const absAcross = across < 0 ? -across : across
    if (absAcross >= maxAcross) continue

    const vAlong = safeVx * sinY + safeVz * cosY
    const speedAlong = vAlong < 0 ? -vAlong : vAlong
    if (speedAlong < 2.5) continue

    const axial = smoothstep(maxAlong, maxAlong * 0.25, absAlong)
    const lateral = smoothstep(maxAcross, maxAcross * 0.2, absAcross)
    const vert = smoothstep(topY, a.archHeight * 0.55, relY)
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

/**
 * Issue #168 (Part 1): all legacy procedural arches are removed pending owner approval
 * of replacement designs in Part 2.
 */
export const archPass: TerrainPass = {
  name: 'arches',
  run(data) {
    data.arches = []
  },
}
