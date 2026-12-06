import { perlin, rng, smoothstep } from '../../world/terrain/noise'

export const archetypes = {
  'breached-caldera': 'Breached shield & lava spillway',
  'rift-spine': 'Jagged rift spine & twin cones',
  'sector-collapse': 'Collapsed stratovolcano & talus aprons',
  'basalt-trap': 'Stepped basalt trap & columnar buttresses',
  'spire-crown': 'Spire crown & magma fissure caldera',
} as const
export type Archetype = keyof typeof archetypes
export interface Sculpture {
  height: number
  angle: number
  sharpness: number
  erosion: number
  vents: number
  depth: number
}
export const sculptDefaults: Sculpture = {
  height: 1,
  angle: 0,
  sharpness: 0.66,
  erosion: 0.57,
  vents: 5,
  depth: 0.7,
}
const bell = (x: number) => Math.exp(-x * x)
const cone = (r: number) => Math.max(0, 1 - r) ** 1.4
const tau = Math.PI * 2

/** Horizontal distances are in base radii. Height is in units of the recipe's summit height.
 * The returned molten mask follows the same channel, vent and basin fields that carve the relief. */
export function makeSculpture(kind: Archetype, seed: number, p: Sculpture) {
  const random = rng(seed)
  const bearing = (p.angle * Math.PI) / 180 + (random() - 0.5) * 0.85
  const cos = Math.cos(bearing),
    sin = Math.sin(bearing)
  const plugs = Array.from({ length: 12 }, (_, i) => {
    const a = ((i + random() * 0.55) * tau) / 12
    const r = 0.38 + random() * 0.16
    return { x: Math.cos(a) * r, z: Math.sin(a) * r, h: 0.28 + random() * 0.66, w: 0.055 + random() * 0.08 }
  })
  const cones = Array.from({ length: p.vents }, () => {
    const a = random() * tau,
      r = 0.58 + random() * 0.45
    return { x: Math.cos(a) * r, z: Math.sin(a) * r, w: 0.09 + random() * 0.13, h: 0.1 + random() * 0.19 }
  })
  return (east: number, north: number) => {
    const x = east * cos - north * sin,
      z = east * sin + north * cos
    const n = perlin(x * 3, z * 3, seed),
      fine = perlin(x * 13, z * 13, seed + 42)
    const u = x + 0.065 * n,
      v = z + 0.08 * perlin(x * 4, z * 4, seed + 7)
    const r = Math.hypot(u, v),
      a = Math.atan2(v, u)
    const side = smoothstep(1.27, 0.68, r)
    const spokes = Math.abs(Math.sin(5 * a + 1.8 * n + 1.6 * r))
    const gullies = bell(spokes / 0.18) * smoothstep(0.13, 0.48, r) * side
    let h = 0,
      heat = 0
    let lakeLevel: number | undefined
    let bankDistance = Infinity
    if (kind === 'breached-caldera') {
      const rim = Math.hypot(u * 1.06, v * 0.9)
      const spill = Math.abs(u - 0.2 * Math.sin(3.8 * v) + 0.09 * v)
      const gate = smoothstep(0.31, 0.06, spill) * smoothstep(-0.13, 0.28, v)
      h = 0.5 * cone(r / 1.37) + (0.5 + n * 0.19 + u * 0.15) * bell((rim - 0.41) / 0.19) * (1 - gate)
      h -= p.depth * 0.34 * bell(r / 0.29) + 0.22 * gate * side
      h += 0.048 * Math.tanh(3.5 * Math.sin(32 * rim + n * 3)) * side * smoothstep(0.41, 0.64, rim)
      bankDistance = rim / 0.21
      lakeLevel = 0.5 - p.depth * 0.34
      const braid = Math.abs(spill - 0.056 * Math.sin(v * 13))
      heat = Math.max(
        smoothstep(0.24, 0.13, r),
        smoothstep(0.068, 0.016, braid) * smoothstep(-0.04, 0.16, v) * smoothstep(1.04, 0.78, v),
      )
    } else if (kind === 'rift-spine') {
      const axis = v + 0.17 * Math.sin(3 * u) - 0.06
      const main = Math.hypot((u + 0.3) / 0.62, (axis - 0.08) / 0.5)
      const twin = Math.hypot((u - 0.4) / 0.4, (axis + 0.13) / 0.34)
      h = 0.29 * cone(Math.hypot(u / 1.3, axis / 0.54)) + Math.max(0.89 * cone(main), 0.72 * cone(twin))
      const apron = smoothstep(0.22, 0.55, Math.min(main, twin))
      h += (0.085 + 0.12 * p.sharpness) * apron * side * bell(spokes / 0.46) * smoothstep(0.09, 0.32, r)
      const vents = Math.max(bell(main / 0.25), bell(twin / 0.24))
      h -= p.depth * 0.59 * vents
      const fissure = bell(axis / 0.048) * smoothstep(0.86, 0.5, Math.abs(u))
      h -= 0.12 * fissure * apron
      heat = Math.max(vents, fissure * apron)
      bankDistance = Math.min(main / 0.23, twin / 0.21)
      lakeLevel = (main < twin ? 0.94 : 0.78) - p.depth * 0.55
    } else if (kind === 'sector-collapse') {
      const apex = Math.hypot(u + 0.18, v + 0.17)
      const chute = smoothstep(-0.22, 0.04, v + 0.2 - Math.abs(u + 0.12 + 0.2 * v) * 1.27)
      h = 1.23 * cone(apex / 1.19) * (1 - chute * (0.5 + 0.43 * p.depth))
      const toe = Math.hypot(u / 0.54, (v - 0.48) / 0.7)
      h += smoothstep(1.1, 0.56, toe) * (0.12 + 0.09 * n + 0.11 * bell(fine / 0.45))
      heat =
        bell((u + 0.14 + 0.16 * v + 0.04 * Math.sin(8 * v)) / 0.032) *
        smoothstep(-0.16, -0.04, v) *
        smoothstep(0.84, 0.57, v)
    } else if (kind === 'basalt-trap') {
      const block = (Math.abs(u * 0.93) ** 3.4 + Math.abs(v * 1.13) ** 3.4) ** (1 / 3.4)
      const tiers = block + 0.1 * n + 0.08 * u
      for (const edge of [0.94, 0.73, 0.54, 0.37]) h += 0.19 * smoothstep(edge + 0.042, edge - 0.028, tiers)
      h -= p.depth * (0.36 * smoothstep(0.38, 0.29, block) + 0.28 * smoothstep(0.23, 0.15, block))
      h -= 0.15 * bell(spokes / 0.19) * side * smoothstep(0.26, 0.52, r)
      h += 0.06 * bell(Math.sin(21 * a + 3 * n) / 0.5) * smoothstep(0.4, 0.6, r) * side
      heat = smoothstep(0.28, 0.2, block + 0.025 * fine)
      bankDistance = (block + 0.015 * fine) / 0.2
      lakeLevel = 0.79 - p.depth * 0.64
    } else {
      const wall = bell((r - 0.45) / 0.22)
      h = 0.2 * cone(r / 1.25) + wall * (0.38 + 0.13 * n) - 0.18 * p.depth * bell(r / 0.25)
      for (const plug of plugs) {
        const d = Math.hypot(u - plug.x, (v - plug.z) * 0.83) / plug.w
        h += plug.h * cone(d / (1.22 - 0.36 * p.sharpness))
      }
      const tube = Math.abs(Math.sin(2 * a + 6 * r + 3 * n))
      h += 0.19 * bell(tube / 0.38) * side * smoothstep(0.32, 0.57, r)
      heat = Math.max(smoothstep(0.32, 0.17, r + 0.045 * n), bell(tube / 0.12) * smoothstep(0.68, 0.34, r))
      bankDistance = (r + 0.025 * n) / 0.22
      lakeLevel = 0.22 - 0.14 * p.depth
    }
    for (const vent of cones) {
      const d = Math.hypot(u - vent.x, v - vent.z) / vent.w
      if (d >= 1) continue
      h += vent.h * (cone(d) - 0.57 * p.depth * bell(d / 0.2))
      heat = Math.max(heat, smoothstep(0.22, 0.04, d))
    }
    h += side * (0.043 * n + (0.012 + 0.025 * p.sharpness) * fine) - p.erosion * 0.12 * gullies
    // Meet the horizontal free surface at the inner bank. Its far edge disappears
    // behind rock from every view, including the low camera on a steep flank.
    if (lakeLevel !== undefined && bankDistance < 1.55) {
      const bowl = lakeLevel + (0.035 + 0.05 * p.depth) * (bankDistance * bankDistance - 1)
      h += smoothstep(1.55, 1.1, bankDistance) * (bowl - h)
      heat = Math.max(heat, smoothstep(1.15, 1, bankDistance))
    } else {
      lakeLevel = undefined
    }
    return {
      height: Math.max(0.008, h) * p.height,
      molten: heat,
      lakeLevel: lakeLevel === undefined ? undefined : lakeLevel * p.height,
    }
  }
}
