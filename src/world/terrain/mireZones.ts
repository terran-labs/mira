/**
 * Where the Mire's shore is dry crust, wet mud and turf (#919). One function, read by the
 * generated ground (material.ts) and by the Mire's ground pack (#926), so a mud photograph lands on
 * mud and a turf photograph on turf.
 *
 * Smooth masks only. Nothing here is finer than about 3 m and no zone has a pattern inside it: the
 * surface itself comes from whoever lays the ground. Edges are soft, a metre or more wide on the
 * ground, and wander by a few metres. No texture is read.
 */
import { Fn, float, max, smoothstep, vec4 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'

// TSL's own node types do not compose across calls.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GroundNode = any

/** Heights over the water (m) where each zone gives way: all of it below the first, none above the second. */
export const MIRE_ZONES = {
  /** The dark band at the water's edge. Whole under water. */
  waterline: [0.08, 0.38],
  /** Wet mud, before the edge wanders. */
  mud: [0.4, 0.75],
  /** Bare crust, before turf comes down over it in tongues and islands. */
  crust: [2.2, 3.2],
} as const

/** How far under the water (m) the mud loses its colour and surface to the dark silt of the bed. */
export const MIRE_MUD_DROWNED = 0.5

/** How wet the mud keeps the ground, for `zones` of mireGroundZones: soaked at the water's edge, less so behind it. */
export const mireSoak = (zones: GroundNode): GroundNode => max(zones.z, zones.y.mul(0.7))

/**
 * vec4(crust, wetMud, waterline, turf), each 0 to 1. Crust, mud and turf add up to 1; the
 * waterline is separate, and lies over whichever of them is there.
 *
 * `at` is the seam-shifted world position the ground's patterns are read at (`shadeAt`), `aboveWater`
 * the metres over the nearest water (negative on the bed) and `slope` 1 - normal.y: a cut bank
 * stays bare higher up. `mid` is the ground's own 0.09 a metre noise at `at`, for a caller that has it.
 * Steep faces, roads and pads are the caller's to keep.
 */
export function mireGroundZones(at: GroundNode, aboveWater: GroundNode, slope: GroundNode, mid?: GroundNode): GroundNode {
  return Fn(() => {
    const h = float(aboveWater).toVar()
    const broad = float(mid ?? fastNoise3(at.mul(0.09))).toVar()
    const near = fastNoise3(at.mul(0.31)).toVar()
    const wander = broad.mul(0.7).add(near.mul(0.3)).toVar()
    const [m0, m1] = MIRE_ZONES.mud, [w0, w1] = MIRE_ZONES.waterline, [c0, c1] = MIRE_ZONES.crust
    // The ground at the water's edge and below it is always wet, wherever the edge has wandered.
    const mud = max(float(1).sub(smoothstep(m0, m1, h.add(wander))), float(1).sub(smoothstep(0, 0.25, h))).toVar()
    const waterline = float(1).sub(smoothstep(w0, w1, h.add(wander.mul(0.4))))
    const climbed = h.sub(broad.mul(2.4)).sub(near.mul(0.6)).sub(smoothstep(0.03, 0.12, slope).mul(2))
    const turf = smoothstep(c0, c1, climbed).mul(float(1).sub(mud)).toVar()
    return vec4(float(1).sub(mud).sub(turf), mud, waterline, turf)
  })()
}
