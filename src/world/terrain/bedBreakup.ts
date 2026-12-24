/**
 * Bed breakup (issue 898, preview `terrain.bedBreakup`).
 *
 * Every bedded term in the ground's rock is keyed on height alone: the 21 m colour wave, the near
 * beds (cliffGeology.ts) and the far ledges (macroRelief.ts). A cliff a kilometre long therefore
 * shows the same bed at the same height from end to end, as if drawn with a ruler.
 *
 * Rock does not lie like that. It is cut into fault blocks, each dropped or lifted a few metres
 * against its neighbour and tilted a little, and the whole stack dips. This module gives one
 * number per point, metres to add to its height before any bedded term reads it, so all three
 * terms break along the same faults:
 *
 *   - the ground is cut into blocks along a strike that bends, 24 to 56 m wide, each width from
 *     a hash of the block's number;
 *   - each block has its own throw and its own tilt along the strike;
 *   - a fault is sharp along part of its length and eases into a fold along the rest, so no
 *     line runs the height or the length of a cliff;
 *   - the whole stack dips by the planet's own angle.
 *
 * The offset is continuous everywhere: a sharp fault is a ramp a metre or two wide, never a step,
 * so it cannot alias. It moves colour and bed normals only. No geometry, no collider.
 *
 * Joints (the full geology tier only) are the dark cracks along the sharp part of a fault, and a
 * second, sparser set inside some blocks. Each fades along its length and up the face.
 *
 * It reads no texture and no noise: sines and hashes of the position.
 *
 * The formulas here are the shader's (`makeBedBreakup` below), as plain functions for tests.
 */
import { Fn, float, floor, fract, max, min, mix, sin, smoothstep } from 'three/tsl'

export const BED_BREAK = {
  /** The strike's direction on the map (cos and sin of 35 degrees) and the dip's (cos and sin of 105). */
  strikeX: 0.819, strikeZ: 0.574, dipX: -0.259, dipZ: 0.966,
  /** The strike wanders by these many metres along its length, on two waves. */
  bendK: 0.0087, bend: 22, bendK2: 0.0031, bend2: 35,
  /** One cell of the block grid, metres. A block is 0.6 to 1.4 cells wide. */
  cell: 40,
  /** Where in its cell a fault lies: `faultLo` to `faultLo + faultSpan`, by hash. */
  faultLo: 0.3, faultSpan: 0.4,
  /** A fault's ramp, in cells: sharp at `rampSharp`, a fold at `rampFold`. How sharp changes along the fault at `sharpK` radians a metre. */
  rampSharp: 0.03, rampFold: 0.5, sharpK: 0.019,
  /** A block's tilt along the strike, as a share of its throw across one cell. */
  tilt: 0.6,
  /** A joint's half width, metres, and the rates (radians a metre) at which joints come and go up the face and along it. */
  jointWidth: 0.16, jointUpK: 0.06, jointAlongK: 0.043,
  /** A cell has a second joint when its hash is above this. */
  secondFrom: 0.55,
} as const

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0)
const smooth = (lo: number, hi: number, x: number): number => {
  const u = clamp01((x - lo) / (hi - lo))
  return u * u * (3 - 2 * u)
}
const fr = (x: number): number => x - Math.floor(x)
/** A cell's hash, 0 to 1. `seed` differs by planet so two planets do not share a fault map. */
export const cellHash = (cell: number, seed: number): number => fr(Math.sin(cell * 12.9898 + seed) * 43758.5453)
const cellHash2 = (cell: number, seed: number): number => fr(Math.sin(cell * 78.233 + seed * 1.7) * 24634.6345)

/** A planet's fault blocks: the dip's slope (rise over run), the throw in metres, joint darkness 0 to 1, and its seed. */
export interface BedBreakStyle { slope: number; throwMetres: number; joints: number; seed: number }

interface Block { cell: number; into: number; across: number; fault: number; ramp: number; sharp: number }
/** Where a point lies in the block grid. */
export function blockAt(x: number, z: number, seed: number): Block {
  const B = BED_BREAK
  const across = z * B.strikeX - x * B.strikeZ
  const along = x * B.strikeX + z * B.strikeZ + Math.sin(across * B.bendK + 0.9) * B.bend + Math.sin(across * B.bendK2 + 2.3) * B.bend2
  const w = along / B.cell
  const cell = Math.floor(w)
  const pick = cellHash2(cell, seed)
  const sharp = Math.sin(across * B.sharpK + pick * 40) * 0.5 + 0.5
  return { cell, into: w - cell, across, fault: B.faultLo + pick * B.faultSpan, ramp: B.rampSharp + (B.rampFold - B.rampSharp) * (1 - sharp), sharp }
}

/** Metres to add to a point's height before a bedded term reads it. Continuous in x and z. */
export function bedShift(x: number, z: number, style: BedBreakStyle): number {
  if (!Number.isFinite(x + z)) return 0
  const B = BED_BREAK, k = blockAt(x, z, style.seed)
  const h0 = cellHash(k.cell, style.seed), h1 = cellHash(k.cell + 1, style.seed)
  const side = (h: number, into: number): number => (h * 2 - 1) * style.throwMetres * (1 + (fr(h * 91.7) * 2 - 1) * B.tilt * into)
  const t = smooth(k.fault - k.ramp * 0.5, k.fault + k.ramp * 0.5, k.into)
  const blocks = side(h0, k.into) * (1 - t) + side(h1, k.into - 1) * t
  return blocks + (x * B.dipX + z * B.dipZ) * style.slope
}

/** How dark a joint is at a point, 0 to 1. `foot` is the pixel's span in metres, so a joint never goes finer than a pixel. */
export function bedJoint(x: number, y: number, z: number, style: BedBreakStyle, foot = 0): number {
  if (!Number.isFinite(x + y + z)) return 0
  const B = BED_BREAK, k = blockAt(x, z, style.seed)
  const h = cellHash(k.cell, style.seed)
  const line = (at: number): number => 1 - smooth(B.jointWidth, B.jointWidth + Math.max(0.05, foot * 1.5), Math.abs(k.into - at) * B.cell)
  const up = (phase: number): number => smooth(-0.2, 0.5, Math.sin(y * B.jointUpK + phase))
  const main = line(k.fault) * k.sharp * (0.35 + 0.65 * up(h * 11))
  const second = h > B.secondFrom
    ? line(fr(k.fault + 0.5)) * up(h * 17 + 2) * smooth(0, 0.6, Math.sin(k.across * B.jointAlongK + h * 29))
    : 0
  return clamp01(Math.max(main, second) * style.joints)
}

/** Slope of a dip of `degrees`. */
export const dipSlope = (degrees: number): number => Math.tan((Number.isFinite(degrees) ? degrees : 0) * Math.PI / 180)

// The shader's copy. `style` is vec4(slope, throw metres, joint darkness, seed).
// Typed signatures, so each is one WGSL function however many places call it.
/* eslint-disable @typescript-eslint/no-explicit-any */
const B = BED_BREAK
const hashOf = (cell: any, seed: any): any => fract(sin(cell.mul(12.9898).add(seed)).mul(43758.5453))
const blockNodes = (pos: any, seed: any) => {
  const across = pos.z.mul(B.strikeX).sub(pos.x.mul(B.strikeZ)).toVar()
  const w = pos.x.mul(B.strikeX).add(pos.z.mul(B.strikeZ))
    .add(sin(across.mul(B.bendK).add(0.9)).mul(B.bend)).add(sin(across.mul(B.bendK2).add(2.3)).mul(B.bend2)).div(B.cell).toVar()
  const cell = floor(w).toVar()
  const into = w.sub(cell).toVar()
  const pick = fract(sin(cell.mul(78.233).add(seed.mul(1.7))).mul(24634.6345)).toVar()
  const sharp = sin(across.mul(B.sharpK).add(pick.mul(40))).mul(0.5).add(0.5).toVar()
  const fault = pick.mul(B.faultSpan).add(B.faultLo).toVar()
  return { across, cell, into, sharp, fault }
}

/** `bedShift` in the shader: metres to add to the height. */
export const bedShiftFn = Fn(([pos, style]: [any, any]) => {
  const k = blockNodes(pos, style.w)
  const side = (h: any, into: any): any =>
    h.mul(2).sub(1).mul(style.y).mul(float(1).add(fract(h.mul(91.7)).mul(2).sub(1).mul(B.tilt).mul(into)))
  const h0 = hashOf(k.cell, style.w).toVar(), h1 = hashOf(k.cell.add(1), style.w).toVar()
  const ramp = mix(float(B.rampFold), float(B.rampSharp), k.sharp).mul(0.5).toVar()
  const t = smoothstep(k.fault.sub(ramp), k.fault.add(ramp), k.into)
  return mix(side(h0, k.into), side(h1, k.into.sub(1)), t).add(pos.x.mul(B.dipX).add(pos.z.mul(B.dipZ)).mul(style.x))
}, { pos: 'vec3', style: 'vec4', return: 'float' })

/** `bedJoint` in the shader: how dark a joint is, 0 to 1. */
export const bedJointFn = Fn(([pos, style, foot]: [any, any, any]) => {
  const k = blockNodes(pos, style.w)
  const h = hashOf(k.cell, style.w).toVar()
  const soft = max(foot.mul(1.5), float(0.05)).add(B.jointWidth).toVar()
  const line = (at: any): any => float(1).sub(smoothstep(float(B.jointWidth), soft, k.into.sub(at).abs().mul(B.cell)))
  const up = (phase: any): any => smoothstep(-0.2, 0.5, sin(pos.y.mul(B.jointUpK).add(phase)))
  const main = line(k.fault).mul(k.sharp).mul(up(h.mul(11)).mul(0.65).add(0.35))
  const second = line(fract(k.fault.add(0.5))).mul(up(h.mul(17).add(2)))
    .mul(smoothstep(0, 0.6, sin(k.across.mul(B.jointAlongK).add(h.mul(29))))).mul(smoothstep(B.secondFrom, B.secondFrom + 0.01, h))
  return min(max(main, second).mul(style.z), float(1))
}, { pos: 'vec3', style: 'vec4', foot: 'float', return: 'float' })
/* eslint-enable @typescript-eslint/no-explicit-any */
