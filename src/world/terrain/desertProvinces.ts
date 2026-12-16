/** Periodic terrain provinces for the private combined Desert prototype. */
export const DESERT_TURN = Math.PI * 2
export const DESERT_SAND = { dark: 0xb89356, light: 0xf1d399 } as const
export const DESERT_PROTOTYPE = { gravity: 9.81, sea: -65 } as const

export interface DesertProvinces {
  phase: number
  shieldZ: number
  shieldEdge: number
}

export function desertProvinces(seed: number, shieldZ: number, shieldRadius: number, size: number): DesertProvinces {
  // The chord field is periodic and its inner edge stays outside the whole shield.
  const foot = Math.min(Math.PI, shieldRadius * 1.3 * DESERT_TURN / size)
  return {
    phase: (Math.imul(seed | 0, 0x9e3779b1) >>> 0) / 0x100000000 * DESERT_TURN,
    shieldZ,
    shieldEdge: 1 - Math.cos(foot),
  }
}

interface Fields<T> {
  add(a: T, b: T): T
  scale(a: T, scale: number): T
  sin(a: T): T
  cos(a: T): T
  smooth(low: T, high: T, x: T): T
  constant(value: number): T
  mul(a: T, b: T): T
}

/** The same expression runs over numbers in the generator/map and TSL nodes on the ground. */
export function desertErgMask<T>(f: Fields<T>, u: T, v: T, phase: T, shieldEdge: T): T {
  const east = f.add(u, f.scale(f.sin(f.add(v, phase)), 0.57))
  const north = f.add(v, f.scale(f.cos(f.add(u, phase)), 0.42))
  const main = f.cos(f.add(f.add(east, north), phase))
  const shoulder = f.sin(f.add(f.add(f.scale(east, 2), f.scale(north, -1)), phase))
  const basin = f.smooth(f.constant(0.02), f.constant(0.19), f.add(main, f.scale(shoulder, 0.34)))
  const chord = f.add(f.constant(2), f.scale(f.add(f.cos(u), f.cos(v)), -1))
  const shield = f.smooth(shieldEdge, f.add(shieldEdge, f.constant(0.18)), chord)
  return f.mul(basin, shield)
}

const numbers: Fields<number> = {
  add: (a, b) => a + b,
  scale: (a, b) => a * b,
  sin: Math.sin,
  cos: Math.cos,
  smooth: (lo, hi, x) => {
    const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)))
    return t * t * (3 - 2 * t)
  },
  mul: (a, b) => a * b,
  constant: value => value,
}

export function desertErgAt(x: number, z: number, size: number, field: DesertProvinces): number {
  const scale = DESERT_TURN / size
  return desertErgMask(numbers, x * scale, (z - field.shieldZ) * scale, field.phase, field.shieldEdge)
}

/** A long windward climb, a rounded crest and a shorter lee slip face. */
export function desertDuneHeight(x: number, z: number, size: number, field: DesertProvinces): number {
  const u = x * DESERT_TURN / size
  const v = (z - field.shieldZ) * DESERT_TURN / size
  const ridge = (8 * u + 2 * v + field.phase + 0.68 * Math.sin(2 * v + field.phase)
    + 0.35 * Math.sin(u - 3 * v)) / DESERT_TURN
  const run = ridge - Math.floor(ridge)
  const crest = 0.68
  const profile = run < crest
    ? numbers.smooth(0, crest, run)
    : 1 - numbers.smooth(crest, 1, run)
  const height = 38 * size / 2048
  return height * profile * (0.84 + 0.16 * Math.cos(v - field.phase))
}
