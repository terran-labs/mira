import { smoothstep } from './noise'

/** Low-frequency structure shared by the heightfield and the cliff material. */
export const GRANITE_FRACTURE = {
  strikeX: 0.0123, strikeY: 0.0087, strikeZ: 0.0068,
  bendX: 0.018, bendZ: -0.013, bend: 0.115,
  panelPhase: 2.41, closeOfGroup: 0.63, groupVariation: 0.14,
  jointCore: 0.012, jointEdge: 0.065, fullSheet: 0.14, feather: 0.16,
}

/**
 * Bend individual shelves with the parent mountain, then cut them into groups along an oblique
 * fracture. Broad faces between groups follow the parent relief. Snow, the visual mesh and the
 * collider all see this same heightfield.
 */
export function graniteBench(relief: number, warp: number, exposure: number, x: number, y: number, z: number): number {
  if (exposure <= 0) return relief
  const f = GRANITE_FRACTURE
  const strike = x * f.strikeX + y * f.strikeY + z * f.strikeZ
    + Math.sin(x * f.bendX + z * f.bendZ) * f.bend
  const panel = Math.floor(strike)
  const into = strike - panel
  const variation = Math.sin(panel * f.panelPhase)
  const end = f.closeOfGroup + f.groupVariation * variation
  const sheets = smoothstep(f.jointCore, f.fullSheet, into) * smoothstep(end + f.feather, end, into)
  const joint = smoothstep(f.jointEdge, f.jointCore, Math.min(into, 1 - into))
  const beds = 7
  const shift = warp * 0.066 + variation * 0.041
  const layer = (relief + shift) * beds
  const base = Math.floor(layer)
  const face = smoothstep(0.24, 0.76, layer - base)
  const bench = (base + face) / beds - shift
  const taper = smoothstep(0.54, 0.83, relief) * (1 - sheets) * 0.046
  return relief + ((bench - relief) * sheets - joint * 0.014 - taper) * exposure
}
