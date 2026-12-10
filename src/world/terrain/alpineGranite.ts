import { smoothstep } from './noise'

/**
 * Shape a parent mountain's normalized height into broad benches separated by steep faces.
 * Warp the height of the joints with the parent's seeded noise so the ledges tilt, split and
 * peter out along the range. The continuous profile is sampled by the terrain mesh and collider.
 */
export function graniteBench(relief: number, warp: number, joint: number, exposure: number): number {
  const beds = 8
  const shift = warp * 0.055
  const layer = (relief + shift) * beds
  const base = Math.floor(layer)
  const face = smoothstep(0.38, 0.64, layer - base)
  const bench = (base + face) / beds - shift
  const split = 0.035 * smoothstep(0.13, 0.015, Math.abs(joint))
  return relief + (bench - relief - split) * exposure
}
