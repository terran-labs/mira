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
 *   - along part of its length a fault is a crack a metre or two wide with the beds offset
 *     across it; its throw dies out into a fold along the rest, so no line runs the height or
 *     the length of a cliff;
 *   - the whole stack dips by the planet's own angle.
 *
 * The offset is continuous everywhere: at a crack it is a ramp half a metre wide, inside the
 * crack's own dark, never a step, so it cannot alias. Beds run right up to the crack and stop
 * there: faded out short of it they left a bald strip that read as a smear. The crack's walls
 * slope to a dark middle, for an even one read as a ribbon laid on the rock, and its width is
 * measured on the ground's own surface. It moves colour, light and bed normals only. No
 * geometry, no collider.
 *
 * Joints (the full geology tier only) are the thin dark cracks inside a block, one to a side of
 * its fault, the second in some blocks only. Each comes and goes up the face.
 *
 * Dip and faults alone still read as ruled while every bed weighs the same and every parting runs
 * from edge to edge. So beds come in packages, one massive bed and then a run of thin ones, whose
 * shares swell and pinch along the face; a parting is open on about 40 percent of its length and
 * healed on the rest; and the massive beds carry the joints.
 *
 * What the rock looks like from afar is drawn from the same beds (`bedWide`), in place of the two evenly spaced waves
 * of height that drew it before, one in colour and one in ledges: most beds do not stand out, and one that does is a
 * lens that swells and ends along the face.
 *
 * Badlands is banded rock, so its cream and rose bands stay a wave of height, but an uneven one (`bandPhase`) whose
 * bands each come and go along the face (`bandRun`).
 *
 * The Moon has no sediment, so it has no beds: `rockBlocks` breaks its rock into blocks along three leaning joint sets.
 *
 * It reads no texture and no noise of its own: sines and hashes of the position, and the slow noise the colour already read.
 *
 * The plain functions here are for tests; the `Fn` copies below them are the shader's.
 */
import { Fn, If, cos, float, floor, fract, max, min, mix, round, select, sin, smoothstep, sqrt, vec2, vec3, vec4 } from 'three/tsl'
import { BED_HARD, BED_UNEVEN, BED_WAVE, NOSE_HEIGHT, NOSE_ROUND, bedExposure } from './cliffGeology'

export const BED_BREAK = {
  /** The strike's direction on the map (cos and sin of 35 degrees) and the dip's (cos and sin of 105). */
  strikeX: 0.819, strikeZ: 0.574, dipX: -0.259, dipZ: 0.966,
  /** The strike wanders by these many metres along its length, on two waves. */
  bendK: 0.0087, bend: 22, bendK2: 0.0031, bend2: 35,
  /** One cell of the block grid, metres. A block is 0.6 to 1.4 cells wide. */
  cell: 40,
  /** Where in its cell a fault lies: `faultLo` to `faultLo + faultSpan`, by hash. */
  faultLo: 0.34, faultSpan: 0.32,
  /** Rock breaks in straight lengths with corners: a fault jogs by `jog` and `jogFine` metres, on zigzags of so many turns a metre, times `jogSlow` and up to `jogOwn` more by hash, so no two faults are drawn alike. */
  jog: 1.1, jogK: 0.11, jogFine: 0.25, jogFineK: 0.37, jogSlow: 0.5, jogOwn: 0.5,
  /** A fault's throw is shared between a crack, whose ramp is `rampSharp` cells wide, and a fold, `rampFold`. The crack's share changes along the fault at `sharpK` radians a metre and up it at `sharpUpK`: none below `sharpFrom` of that wave, all above `sharpTo`. */
  rampSharp: 0.012, rampFold: 0.5, sharpK: 0.041, sharpUpK: 0.079, sharpFrom: 0.35, sharpTo: 0.7,
  /** A block's tilt along the strike, as a share of its throw across one cell. */
  tilt: 0.6,
  /** A joint's half width, metres, and the rates (radians a metre) at which joints come and go up the face and along it. */
  jointWidth: 0.16, jointUpK: 0.06, jointAlongK: 0.043,
  /** A cell has a second joint when its hash is above this. */
  secondFrom: 0.55,
  /** Beds come in packages this many nominal beds thick: one massive bed, then `thin` thin ones. */
  pack: 5, thin: 4,
  /** The massive bed's share of its package: `massLo` plus up to `massHash` by hash, give or take `massWave` twice along the face, so beds swell and pinch. */
  massLo: 0.42, massHash: 0.16, massWave: 0.08, massKx: 0.023, massKz: 0.019,
  /** A parting shows where two waves along it, plus the fine grain, pass these: about 40 percent of its length. */
  openKx: 0.13, openKz: 0.11, openLo: 0.1, openHi: 0.5, openGrain: 0.3,
  /** A fault plane leans, metres along the strike per metre of height, and wanders by these many metres on a wave of height and the distance across. */
  lean: 0.4, wanderK: 0.11, wanderX: 0.083, wander: 1.8,
  /** The crack: half its width in metres where it is widest, and the share of that where it pinches, on a zigzag of so many turns a metre. It opens where it moves the beds by `crackFrom` metres and is full by `crackTo`. */
  crack: 0.95, crackPinch: 0.4, crackPinchK: 0.23, crackFrom: 0.25, crackTo: 2.5,
  /** Ground that lies along the fault plane would show the crack and the jump in the beds as a scribble, so there the crack closes and the beds fold: how squarely the ground cuts the fault, metres across it per metre walked. */
  grazeFrom: 0.78, grazeTo: 1,
  /** Where a block's joints stand, in cells to either side of its fault: `jointOff` and up to `jointSpan` more, by hash. */
  jointOff: 0.08, jointSpan: 0.18,
  /** The rock seen from afar is the same beds: how a massive bed or a run of thin ones stands out. Few do (`strongLo` to `strongHi` of the hash), each a lens that swells and ends along the face. */
  strongLo: 0.4, strongHi: 0.78, lensKx: 0.061, lensKz: 0.053, lensLo: -0.1, lensHi: 1.1, lensBig: 3, lensMid: 0.8, lensGrain: 0.6,
  massTone: 1, runTone: 1.2, noseShare: 0.15, runNose: 0.5,
} as const

/**
 * A joint against the pixel, metres a pixel spans. Its groove in the surface leaves between five pixels wide and
 * three (`cut` to `dark`): finer than that the slope between two pixels breaks it into dots. Its darkness leaves by one.
 */
export const JOINT_PIXELS = { cut: 0.064, dark: 0.107, gone: 0.32 } as const

/**
 * The crack at a fault: how dark its middle is and how much of the sky's light it keeps out; the pixel spans, metres,
 * over which it closes (narrower than about five pixels it read as a scratch on the picture, and the beds meet there
 * instead); how deep it is, metres, and the spans over which its depth leaves
 * (later than this its lower wall is a pixel wide, turns from one pixel to the next, and hangs as a row of pale dots); and how far down its walls the beds still show.
 */
export const FAULT_CRACK = { dark: 0.72, shade: 0.9, seenFrom: 0.13, seenGone: 0.4, deep: 0.55, deepFrom: 0.02, deepGone: 0.08, bedsTo: 0.12, bedsGone: 0.5 } as const

/**
 * The worlds whose ground has been looked at with broken beds and signed off (terrain.look): where the near beds are
 * drawn, and where they are not, as on a phone at Medium. `terrain.bedBreakup` at 1 breaks the beds of these and no
 * others. Which levels ask for it at all is the level's own row (src/core/quality.ts).
 */
export const BED_LOOKS: { readonly near: readonly number[]; readonly phone: readonly number[] } = {
  near: [0, 1, 2, 3, 4, 6, 8], // Fire, Desert, Alpine, Tropic, Glacial, Badlands, Mire
  phone: [0, 6], // Fire, Badlands
}

/** Broken, unbedded rock (the Moon): blocks cut by three leaning joint sets, each row of blocks shifted against the next. */
export const ROCK_BLOCKS = {
  /** The three joint sets' directions. None is level or upright, so no crack draws a level line. */
  a: [0.77, 0.38, 0.51], b: [-0.55, 0.62, 0.56], c: [-0.14, -0.66, 0.74],
  /** Block sizes along each, as shares of the planet's block size. */
  size: [1, 0.7, 0.85],
  /** The joints wander with the slow noise, metres. */
  wander: 3.5,
  /** This share of the pairs along the second set is one block, and this share of the third set's joints is healed, so blocks come in every size. */
  paired: 0.6, healed: 0.6,
  /** Half a crack's width, how far in from it a block rounds over, and how far its middle stands proud, metres. */
  crack: 0.12, round: 2.4, nose: 0.34,
  /** How much of the rock's tone a crack takes. */
  crackTone: 0.9,
  /** The blocks stand out in patches, and never less than `least`: rock with none reads as a smooth egg. */
  kx: 0.043, ky: 0.031, kz: 0.037, patchLo: -0.2, patchHi: 0.9, least: 0.28,
} as const

/** Badlands' painted bands: how uneven their spacing is (radians of the wave), and where along the face each one shows. */
export const BAND_RUN = { uneven: 1.4, unevenK: 0.37, kx: 0.075, kz: 0.066, lo: -0.6, hi: 0.6, grain: 0.4 } as const

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0)
const smooth = (lo: number, hi: number, x: number): number => {
  const u = clamp01((x - lo) / (hi - lo))
  return u * u * (3 - 2 * u)
}
const fr = (x: number): number => x - Math.floor(x)
/** A zigzag, -1 to 1, one turn a unit. */
const zig = (x: number): number => Math.abs(fr(x) - 0.5) * 4 - 1
/** A cell's hash, 0 to 1. `seed` differs by planet so two planets do not share a fault map. */
export const cellHash = (cell: number, seed: number): number => fr(Math.sin(cell * 12.9898 + seed) * 43758.5453)
const cellHash2 = (cell: number, seed: number): number => fr(Math.sin(cell * 78.233 + seed * 1.7) * 24634.6345)

/** A planet's fault blocks: the dip's slope (rise over run), the throw in metres, joint darkness 0 to 1, its seed, and its block size in metres (40 without one). */
export interface BedBreakStyle { slope: number; throwMetres: number; joints: number; seed: number; block?: number }
const blockOf = (style: BedBreakStyle): number => style.block ?? BED_BREAK.cell

interface Block { cell: number; into: number; across: number; fault: number; sharp: number; pinch: number; climb: number }
/** Where a point lies in the block grid. */
export function blockAt(x: number, z: number, seed: number, y = 0): Block {
  const B = BED_BREAK
  const across = z * B.strikeX - x * B.strikeZ, phase = y * B.wanderK - across * B.wanderX + 1.7
  const along = x * B.strikeX + z * B.strikeZ + Math.sin(across * B.bendK + 0.9) * B.bend + Math.sin(across * B.bendK2 + 2.3) * B.bend2 + y * B.lean
    + Math.sin(phase) * B.wander
  const w = along / B.cell
  const cell = Math.floor(w)
  const pick = cellHash2(cell, seed), up = (y + across * 0.6) * (B.jogSlow + pick * B.jogOwn)
  const sharp = smooth(B.sharpFrom, B.sharpTo, Math.sin(across * B.sharpK + y * B.sharpUpK + pick * 40) * 0.5 + 0.5)
  return {
    cell, into: w - cell, across, sharp,
    fault: B.faultLo + pick * B.faultSpan + (zig(up * B.jogK + pick * 7) * B.jog + zig(up * B.jogFineK + pick * 13) * B.jogFine) / B.cell,
    // How wide the crack is here, a share of its widest, and how far the fault plane moves along the strike per metre up.
    pinch: B.crackPinch + (1 - B.crackPinch) * (zig(up * B.crackPinchK + pick * 3) * 0.5 + 0.5),
    climb: B.lean + Math.cos(phase) * B.wander * B.wanderK,
  }
}

/** How squarely ground with the normal `n` cuts a fault whose plane climbs `climb` along the strike per metre up: metres across the fault per metre walked, 0 where the ground lies along it. */
export function faultCut(n: readonly [number, number, number], climb: number): number {
  const through = n[0] * BED_BREAK.strikeX + n[2] * BED_BREAK.strikeZ + n[1] * climb
  return Math.sqrt(Math.max(0, 1 + climb * climb - through * through))
}
/** Metres to add to a point's height before a bedded term reads it, and how deep into a fault's crack the point is, 0 on whole beds to 1 in its middle. `n` is the ground's normal, square to the strike without one. */
export function bedMove(x: number, z: number, style: BedBreakStyle, y = 0, foot = 0,
  n: readonly [number, number, number] = [-BED_BREAK.strikeZ, 0, BED_BREAK.strikeX], exposure = 1): { shift: number; crack: number } {
  if (!Number.isFinite(x + y + z)) return { shift: 0, crack: 0 }
  const B = BED_BREAK, g = B.cell / blockOf(style), k = blockAt(x * g, z * g, style.seed, y * g)
  const side = (h: number, into: number): number => (h * 2 - 1) * style.throwMetres * (1 + (fr(h * 91.7) * 2 - 1) * B.tilt * into)
  const s0 = side(cellHash(k.cell, style.seed), k.into), s1 = side(cellHash(k.cell + 1, style.seed), k.into - 1)
  const off = k.into - k.fault, over = (ramp: number): number => smooth(-ramp / 2, ramp / 2, off)
  const cut = faultCut(n, k.climb), sharp = k.sharp * smooth(B.grazeFrom, B.grazeTo, cut) * exposure
  const open = smooth(B.crackFrom, B.crackTo, Math.abs(s1 - s0) * sharp)
  const rim = Math.max(B.crack * k.pinch * open, foot, 0.02)
  return {
    shift: s0 + (s1 - s0) * (over(B.rampFold) + (over(B.rampSharp) - over(B.rampFold)) * sharp) + (x * B.dipX + z * B.dipZ) * style.slope,
    crack: smooth(0, 0.15, open) * (1 - smooth(FAULT_CRACK.seenFrom, FAULT_CRACK.seenGone, foot)) * (1 - smooth(rim * 0.2, rim, Math.abs(off) * blockOf(style) / Math.max(cut, 0.2))),
  }
}
/** The height offset alone. Continuous everywhere. */
export const bedShift = (x: number, z: number, style: BedBreakStyle, y = 0): number => bedMove(x, z, style, y).shift

/** How dark a joint is at a point, 0 to 1. `foot` is the pixel's span in metres, so a joint never goes finer than a pixel. */
export function bedJoint(x: number, y: number, z: number, style: BedBreakStyle, foot = 0): number {
  if (!Number.isFinite(x + y + z)) return 0
  const B = BED_BREAK, g = B.cell / blockOf(style), k = blockAt(x * g, z * g, style.seed, y * g)
  const h = cellHash(k.cell, style.seed)
  const line = (at: number): number => 1 - smooth(B.jointWidth, B.jointWidth + Math.max(0.05, foot * 1.5), Math.abs((k.into - at) * blockOf(style)))
  const up = (phase: number): number => smooth(-0.2, 0.5, Math.sin(y * B.jointUpK + phase))
  const main = line(k.fault + B.jointOff + B.jointSpan * fr(h * 37.3)) * up(h * 11)
  const second = h > B.secondFrom
    ? line(k.fault - B.jointOff - B.jointSpan * fr(h * 53.9)) * up(h * 17 + 2) * smooth(0, 0.6, Math.sin(k.across * B.jointAlongK + h * 29))
    : 0
  return clamp01(Math.max(main, second) * style.joints) * (1 - smooth(JOINT_PIXELS.dark, JOINT_PIXELS.gone, foot))
}

/** The massive bed's share of package `pack` at a point. */
export function massiveShare(pack: number, x: number, z: number, seed: number): number {
  const B = BED_BREAK
  return B.massLo + B.massHash * cellHash(pack, seed) + B.massWave * (Math.sin(x * B.massKx + pack * 2.3) + Math.sin(z * B.massKz + pack * 3.1))
}
/** A level counted in even beds, recounted in packages: the whole part is the bed's number, the fraction how far through it. Never falls as the level rises. */
export function packBeds(b: number, x: number, z: number, seed: number): number {
  if (!Number.isFinite(b + x + z)) return 0
  const B = BED_BREAK, pack = Math.floor(b / B.pack), t = b / B.pack - pack
  const m = massiveShare(pack, x, z, seed)
  return pack * (B.thin + 1) + (t < m ? t / m : 1 + Math.min((t - m) / (1 - m) * B.thin, B.thin - 1e-6))
}
/** What a packed bed coordinate says: its package, whether it is the massive bed, and its thickness in nominal beds. */
export function bedState(coord: number, x: number, z: number, seed: number): { pack: number; massive: boolean; thick: number } {
  const B = BED_BREAK, id = Math.floor(coord), pack = Math.floor(id / (B.thin + 1))
  const m = massiveShare(pack, x, z, seed), massive = id - pack * (B.thin + 1) < 0.5
  return { pack, massive, thick: massive ? B.pack * m : B.pack * (1 - m) / B.thin }
}
/** How open the parting at bed boundary `line` is at a point, 0 healed to 1 open. `seam` is the planet's share. */
export function partingOpen(line: number, x: number, z: number, seam: number, grain = 0): number {
  const B = BED_BREAK
  return smooth(B.openLo, B.openHi, Math.sin(x * B.openKx + line * 2.4) + Math.sin(z * B.openKz + line * 4.1) + grain * B.openGrain) * clamp01(seam)
}

/** What a point's rock looks like from afar: its tone (0.5 is plain rock, more is a pale massive bed, less a dark run of thin ones) and how far it stands proud, metres. */
export function bedWide(b: number, x: number, z: number, seed: number, bedMetres: number, big = 0, mid = 0, foot = 0): { tone: number; nose: number } {
  if (!Number.isFinite(b + x + z)) return { tone: 0.5, nose: 0 }
  const B = BED_BREAK, pack = Math.floor(b / B.pack), t = b / B.pack - pack, m = massiveShare(pack, x, z, seed)
  const mass = t < m, unit = pack * 2 + (mass ? 0 : 1)
  const c = Math.abs((mass ? t / m : (t - m) / (1 - m)) * 2 - 1), thick = B.pack * (mass ? m : 1 - m) * bedMetres
  const along = Math.sin(x * B.lensKx + unit * 2.1 + big * B.lensBig) + Math.sin(z * B.lensKz + unit * 3.7 + mid * B.lensMid) + mid * B.lensGrain
  const lens = smooth(B.strongLo, B.strongHi, cellHash(unit, seed + 5)) * smooth(B.lensLo, B.lensHi, along)
  // A pixel's share of the bed. The lens fills its bed where it is strong and thins to nothing where it ends.
  const px = foot / thick, soft = Math.min(0.5, px * 2)
  const body = lens * (1 - smooth(0.25 + 0.6 * lens - soft, 0.45 + 0.6 * lens + soft, c)) * (1 - smooth(0.2, 0.5, px))
  return {
    tone: 0.5 + (mass ? B.massTone : -B.runTone) * body,
    nose: (mass ? 1 : -B.runNose) * lens * (1 - c * c) * thick * B.noseShare * (1 - smooth(0.1, 0.25, px)),
  }
}

/** Broken rock at a point: its block's tone (0 to 1), how dark the crack beside it is (0 to 1) and how far the block stands proud, metres. */
export function rockBlocks(x: number, y: number, z: number, seed: number, block: number, big = 0, mid = 0, foot = 0): { tone: number; crack: number; nose: number } {
  if (!Number.isFinite(x + y + z)) return { tone: 0.5, crack: 0, nose: 0 }
  const R = ROCK_BLOCKS, w = R.wander, X = x + mid * w, Y = y + (big - mid * 0.6) * w, Z = z
  const along = (a: readonly number[], size: number): number => (X * a[0] + Y * a[1] + Z * a[2]) / (block * size)
  const a = along(R.a, R.size[0]), ia = Math.floor(a), ha = cellHash(ia, seed)
  const b = along(R.b, R.size[1]) * (0.7 + 0.6 * ha) + ha * 7, even = Math.floor(Math.floor(b) / 2) * 2
  // The joint inside a pair, and whether it is healed. A joined pair has one number, so nothing changes across the join.
  const joined = cellHash(even + ia * 11, seed + 6) < R.paired, ib = joined ? even : Math.floor(b), hb = cellHash(ib + ia * 17, seed + 2)
  const c = along(R.c, R.size[2]) * (0.7 + 0.6 * hb) + hb * 5
  /** Metres to the nearest joint of a set. */
  const rim = (v: number, size: number): number => Math.abs(v - Math.round(v)) * block * size
  // Whether a joint is healed hangs on the joint, not on the block, so nothing steps at one.
  const healed = cellHash(Math.round(c) + ib * 13 + ia * 7, seed + 4) < R.healed ? 9 : 0
  const da = rim(a, R.size[0]), db = rim(b, R.size[1]) + (joined && Math.round(b) === even + 1 ? 9 : 0), dc = rim(c, R.size[2]) + healed
  const patch = R.least + (1 - R.least) * smooth(R.patchLo, R.patchHi, Math.sin(X * R.kx + Y * R.ky) + Math.sin(Z * R.kz - Y * R.ky * 1.4) + big)
  const px = foot / (block * R.size[1]), round = (d: number): number => smooth(0, R.round, d)
  const crack = (1 - smooth(R.crack * 0.4, R.crack + Math.max(0.12, foot * 1.5), Math.min(da, db, dc))) * patch * (1 - smooth(JOINT_PIXELS.dark, JOINT_PIXELS.gone, foot))
  return {
    // The crack darkens the tone too: a phone draws the tone and nothing finer.
    tone: 0.5 + (hb - 0.5) * smooth(0, 1.2 + foot * 2, Math.min(da, db)) * patch * (1 - smooth(0.2, 0.5, px)) - crack * R.crackTone,
    crack,
    nose: round(da) * round(db) * round(dc) * R.nose * patch * (1 - smooth(0.1, 0.25, px)),
  }
}

/** A band wave's phase with its spacing made uneven. Always rises with the phase, so no band folds back. */
export const bandPhase = (phase: number): number => phase + Math.sin(phase * BAND_RUN.unevenK) * BAND_RUN.uneven
/** How much of the band at `phase` shows at a point, 0 where it has ended to 1. The band's number changes where the wave is at its lowest, so nothing steps. */
export function bandRun(phase: number, x: number, z: number, salt: number, grain = 0): number {
  if (!Number.isFinite(phase + x + z)) return 0
  const R = BAND_RUN, band = Math.floor(phase / (Math.PI * 2) + 0.25)
  return smooth(R.lo, R.hi, Math.sin(x * R.kx + band * 2.1 + salt) + Math.sin(z * R.kz + band * 3.7 + salt) + grain * R.grain)
}

/** Slope of a dip of `degrees`. */
export const dipSlope = (degrees: number): number => Math.tan((Number.isFinite(degrees) ? degrees : 0) * Math.PI / 180)

/**
 * Ledge relief height (metres) for a broken bed, matching `ledge` in `src/world/terrain/material.ts` (#898).
 * Continuous across bed boundaries (including hard/soft rib transitions, massive/thin pixel fades, and joints)
 * so screen-space derivatives (dFdx/dFdy) never spike into 1-pixel dotted lines.
 */
export function bedLedgeHeight(
  coord: number,
  x: number,
  z: number,
  seed: number,
  bedWidth: number,
  foot: number,
  cliff: number,
  ribBand: number,
  seam = 1,
  jointRaw = 0,
  glass = false,
): number {
  if (!Number.isFinite(coord + x + z + bedWidth + foot + cliff + ribBand)) return 0
  const bedPixel = foot / bedWidth * 1.3
  const seenBase = (1 - smooth(0.25, 0.6, bedPixel / 3.7)) * bedExposure(cliff)
  if (seenBase <= 0.001) return 0
  const id = Math.floor(coord)
  const hard = Math.sin(id * BED_HARD.k + BED_HARD.p) * 0.5 + 0.5
  const through = coord - id
  const rock = cliff + (1 - cliff) * ribBand * smooth(0.45, 0.7, hard * through * (1 - through) * 4)
  if (seenBase * rock <= 0.002) return 0
  const st = bedState(coord, x, z, seed)
  const open = partingOpen(Math.floor(coord + 0.5), x, z, seam)
  const u = through * 2 - 1, u2 = u * u
  const tall = hard * 0.55 + 0.45
  const thin = Math.min(st.thick, 1)
  const edge = smooth(0, 1, Math.abs(u))
  const edgeDist = Math.min(through, 1 - through)
  const bedFade = 1 - smooth(0.045, 0.145, foot / (bedWidth * st.thick))
  const round = glass ? smooth(NOSE_ROUND[0], NOSE_ROUND[1], foot / bedWidth) : 0
  const baseNose = (1 - u2 * u2 - (u2 - u2 * u2) * round) * tall
  const ribNose = baseNose * thin * bedFade
  let nose = (tall * thin + (0.4 - tall * thin) * edge) * (1 - open) + baseNose * thin * open
  const flat = 0.4 - edge * open * 0.4
  nose = flat + (nose - flat) * bedFade
  if (jointRaw > 0) {
    const massExtra = (st.massive ? 0.85 : 0) * smooth(0, 0.12, edgeDist)
    const joint = jointRaw * (massExtra + 0.15)
    nose -= joint * 0.6 * (1 - smooth(JOINT_PIXELS.cut, JOINT_PIXELS.dark, foot))
  }
  const whole = glass ? 1 - smooth(0.045, 0.145, foot / bedWidth) : 1
  nose = 0.4 + (nose - 0.4) * whole
  const ribExtra = Math.max(0, rock - cliff)
  return (nose * cliff + ribNose * whole * ribExtra) * NOSE_HEIGHT * bedWidth * seenBase
}

// The shader's copy. `style` is vec4(slope, throw metres, joint darkness, seed).
// Typed signatures, so each is one WGSL function however many places call it.
/* eslint-disable @typescript-eslint/no-explicit-any */
const B = BED_BREAK
const hashOf = (cell: any, seed: any): any => fract(sin(cell.mul(12.9898).add(seed)).mul(43758.5453))
const zigOf = (x: any): any => fract(x).sub(0.5).abs().mul(4).sub(1)
const acrossOf = (pos: any): any => pos.z.mul(B.strikeX).sub(pos.x.mul(B.strikeZ))
const phaseOf = (pos: any, across: any): any => pos.y.mul(B.wanderK).sub(across.mul(B.wanderX)).add(1.7)
const upOf = (pos: any, across: any, pick: any): any => across.mul(0.6).add(pos.y).mul(pick.mul(B.jogOwn).add(B.jogSlow))

/**
 * `blockAt` in the shader, once a pixel for every term that reads the fault blocks: vec4(the block's cell, how far into
 * it, how far past its fault, that fault's own number). `pos` is scaled so that a block is one cell of `BED_BREAK.cell`.
 */
export const bedBlockFn = Fn(([pos, seed]: [any, any]) => {
  const across = acrossOf(pos).toVar()
  const w = pos.x.mul(B.strikeX).add(pos.z.mul(B.strikeZ))
    .add(sin(across.mul(B.bendK).add(0.9)).mul(B.bend)).add(sin(across.mul(B.bendK2).add(2.3)).mul(B.bend2)).add(pos.y.mul(B.lean))
    .add(sin(phaseOf(pos, across)).mul(B.wander)).div(B.cell).toVar()
  const cell = floor(w).toVar(), into = w.sub(cell).toVar()
  const pick = fract(sin(cell.mul(78.233).add(seed.mul(1.7))).mul(24634.6345)).toVar(), up = upOf(pos, across, pick).toVar()
  const fault = pick.mul(B.faultSpan).add(B.faultLo)
    .add(zigOf(up.mul(B.jogK).add(pick.mul(7))).mul(B.jog / B.cell)).add(zigOf(up.mul(B.jogFineK).add(pick.mul(13))).mul(B.jogFine / B.cell))
  return vec4(cell, into, into.sub(fault), pick)
}, { pos: 'vec3', seed: 'float', return: 'vec4' })

/** `bedJoint` in the shader: how dark a joint is, 0 to 1. `block` is `bedBlockFn`'s, `size` the block's, metres. */
export const bedJointFn = Fn(([block, pos, style, foot, size]: [any, any, any, any, any]) => {
  const h = hashOf(block.x, style.w).toVar(), across = acrossOf(pos.mul(float(B.cell).div(size)))
  const soft = max(foot.mul(1.5), float(0.05)).add(B.jointWidth).toVar()
  const line = (past: any): any => float(1).sub(smoothstep(float(B.jointWidth), soft, past.mul(size).abs()))
  const up = (phase: any): any => smoothstep(-0.2, 0.5, sin(pos.y.mul(B.jointUpK).add(phase)))
  const main = line(block.z.sub(B.jointOff).sub(fract(h.mul(37.3)).mul(B.jointSpan))).mul(up(h.mul(11)))
  const second = line(block.z.add(B.jointOff).add(fract(h.mul(53.9)).mul(B.jointSpan))).mul(up(h.mul(17).add(2)))
    .mul(smoothstep(0, 0.6, sin(across.mul(B.jointAlongK).add(h.mul(29))))).mul(smoothstep(B.secondFrom, B.secondFrom + 0.01, h))
  return min(max(main, second).mul(style.z), float(1)).mul(float(1).sub(smoothstep(JOINT_PIXELS.dark, JOINT_PIXELS.gone, foot)))
}, { block: 'vec4', pos: 'vec3', style: 'vec4', foot: 'float', size: 'float', return: 'float' })

const massiveShareOf = (pack: any, pos: any, seed: any): any =>
  hashOf(pack, seed).mul(B.massHash).add(B.massLo)
    .add(sin(pos.x.mul(B.massKx).add(pack.mul(2.3))).add(sin(pos.z.mul(B.massKz).add(pack.mul(3.1)))).mul(B.massWave))

/** The massive bed's share of the package that holds an uneven level, for a reader whose beds are not the ones `bedMoveFn` counted (Alpine's sheeted granite). */
export const bedShareFn = Fn(([level, pos, seed]: [any, any, any]) => massiveShareOf(floor(level.div(B.pack)), pos, seed),
  { level: 'float', pos: 'vec3', seed: 'float', return: 'float' })

/** `packBeds` in the shader, given the package's massive `share`: vec2(the packed bed coordinate, that bed's thickness in nominal beds). */
export const packBedsFn = Fn(([level, share]: [any, any]) => {
  const pack = floor(level.div(B.pack)).toVar()
  const t = level.div(B.pack).sub(pack).toVar()
  const inMass = t.lessThan(share), rest = float(1).sub(share).toVar()
  const within = select(inMass, t.div(share), min(t.sub(share).div(rest).mul(B.thin), float(B.thin - 0.001)).add(1))
  return vec2(pack.mul(B.thin + 1).add(within), select(inMass, share.mul(B.pack), rest.mul(B.pack / B.thin)))
}, { level: 'float', share: 'float', return: 'vec2' })

/** `partingOpen` in the shader, before the planet's own share: how open the parting nearest a packed coordinate is. */
export const partingOpenFn = Fn(([coord, pos, grain]: [any, any, any]) => {
  const line = floor(coord.add(0.5)).toVar()
  return smoothstep(B.openLo, B.openHi, sin(pos.x.mul(B.openKx).add(line.mul(2.4)))
    .add(sin(pos.z.mul(B.openKz).add(line.mul(4.1)))).add(grain.mul(B.openGrain)))
}, { coord: 'float', pos: 'vec3', grain: 'float', return: 'float' })

/**
 * The bed at a packed coordinate: vec4(package index, 1 in the massive bed, its thickness in nominal beds, how open the
 * nearest parting is). `share` is the package's massive share and `open` the parting's, both already worked out.
 */
export const bedStateFn = Fn(([coord, share, open]: [any, any, any]) => {
  const id = floor(coord).toVar(), pack: any = floor(id.add(0.5).div(B.thin + 1)).toVar()
  const massive: any = select(id.sub(pack.mul(B.thin + 1)).lessThan(0.5), float(1), float(0)).toVar()
  const thin: any = float(1).sub(share).mul(B.pack / B.thin).toVar()
  return vec4(pack, massive, thin.add(share.mul(B.pack).sub(thin).mul(massive)), open)
}, { coord: 'float', share: 'float', open: 'float', return: 'vec4' })

/**
 * `bedMove` in the shader, once a pixel for every term that reads the beds: vec4(metres to add to the height, how deep into
 * a fault's crack the point is, its level counted in uneven beds, the massive bed's share of the package there).
 * `block` is `bedBlockFn`'s, `rock` vec3(bed thickness, fault block size, the pixel's span), `wave` vec3(the beds' warp,
 * the slow noise, the middle noise), `normal` the ground's own xyz and the exposed cliff share in w.
 */
export const bedMoveFn = Fn(([block, pos, style, rock, wave, normal]: [any, any, any, any, any, any]) => {
  const side = (cell: any, into: any): any => {
    const h: any = hashOf(cell, style.w).toVar()
    return h.mul(2).sub(1).mul(style.y).mul(float(1).add(fract(h.mul(91.7)).mul(2).sub(1).mul(B.tilt).mul(into)))
  }
  const into: any = block.y, off: any = block.z, crack: any = float(0).toVar()
  // Past its fault a cell belongs to the next block. Half a fold away from one, that block alone says how the beds lie,
  // so only the points nearer than that work out the other side, how sharp the fault is and its crack.
  const past: any = select(off.greaterThan(0), float(1), float(0)).toVar()
  const thrown: any = side(block.x.add(past), into.sub(past)).toVar()
  If(off.abs().lessThan(B.rampFold / 2), () => {
    const other: any = side(block.x.add(1).sub(past), into.sub(1).add(past)).toVar()
    const s0: any = mix(thrown, other, past).toVar(), s1: any = mix(other, thrown, past).toVar(), over = (ramp: number): any => smoothstep(-ramp / 2, ramp / 2, off)
    const at: any = pos.mul(float(B.cell).div(rock.y)).toVar(), across: any = acrossOf(at).toVar()
    const climb: any = cos(phaseOf(at, across)).mul(B.wander * B.wanderK).add(B.lean).toVar()
    const through: any = normal.x.mul(B.strikeX).add(normal.z.mul(B.strikeZ)).add(normal.y.mul(climb)).toVar()
    const cut: any = sqrt(max(climb.mul(climb).add(1).sub(through.mul(through)), float(0))).toVar()
    const sharp: any = smoothstep(B.sharpFrom, B.sharpTo, sin(across.mul(B.sharpK).add(at.y.mul(B.sharpUpK)).add(block.w.mul(40))).mul(0.5).add(0.5))
      // A sharp throw under soil cuts the raised ribs in one pixel. Their normal
      // flashes sky blue along a crack the rock mask has already hidden (#1686).
      .mul(smoothstep(B.grazeFrom, B.grazeTo, cut)).mul(normal.w).toVar()
    thrown.assign(mix(s0, s1, mix(over(B.rampFold), over(B.rampSharp), sharp)))
    const torn: any = s1.sub(s0).abs().mul(sharp).toVar(), aside: any = off.abs().mul(rock.y).toVar()
    // Few points are near a crack, so the rest skip it.
    If(torn.greaterThan(B.crackFrom).and(rock.z.lessThan(FAULT_CRACK.seenGone)).and(aside.lessThan(max(rock.z, float(B.crack)).mul(1.5))), () => {
      const open: any = smoothstep(B.crackFrom, B.crackTo, torn).toVar()
      const pinch: any = zigOf(upOf(at, across, block.w).mul(B.crackPinchK).add(block.w.mul(3))).mul(0.5).add(0.5).mul(1 - B.crackPinch).add(B.crackPinch)
      const rim: any = max(max(pinch.mul(open).mul(B.crack), rock.z), float(0.02)).toVar()
      crack.assign(smoothstep(0, 0.15, open).mul(float(1).sub(smoothstep(FAULT_CRACK.seenFrom, FAULT_CRACK.seenGone, rock.z))).mul(float(1).sub(smoothstep(rim.mul(0.2), rim, aside.div(max(cut, float(0.2)))))))
    })
  })
  const shift: any = thrown.add(pos.x.mul(B.dipX).add(pos.z.mul(B.dipZ)).mul(style.x)).toVar()
  const even: any = pos.y.add(shift).add(wave.x).add(wave.y.mul(BED_WAVE.big)).add(wave.z.mul(BED_WAVE.mid)).div(rock.x).toVar()
  const level: any = even.add(sin(even.mul(BED_UNEVEN.k).add(BED_UNEVEN.p)).mul(BED_UNEVEN.a)).toVar()
  return vec4(shift, crack, level, massiveShareOf(floor(level.div(B.pack)), pos, style.w))
}, { block: 'vec4', pos: 'vec3', style: 'vec4', rock: 'vec3', wave: 'vec3', normal: 'vec4', return: 'vec4' })

/** `bedWide` in the shader: vec2(the rock's tone from afar, metres it stands proud). `bed` is `bedMoveFn`'s; `rock` and `wave` as there. */
export const bedWideFn = Fn(([bed, pos, seed, rock, wave]: [any, any, any, any, any]) => {
  const out: any = vec2(0.5, 0).toVar(), m: any = bed.w
  const level: any = bed.z.div(B.pack).toVar(), pack: any = floor(level).toVar(), t: any = level.sub(pack).toVar()
  const mass: any = select(t.lessThan(m), float(1), float(0)).toVar()
  const unit: any = pack.mul(2).add(1).sub(mass).toVar()
  const thick: any = select(t.lessThan(m), m, float(1).sub(m)).mul(rock.x).mul(B.pack).toVar(), px: any = rock.z.div(thick).toVar()
  const strong: any = smoothstep(B.strongLo, B.strongHi, hashOf(unit, seed.add(5)))
    .mul(float(1).sub(smoothstep(FAULT_CRACK.bedsTo, FAULT_CRACK.bedsGone, bed.y))).toVar()
  // Few beds are strong, and none is seen thinner than two pixels: the rest are plain rock.
  If(strong.greaterThan(0).and(px.lessThan(0.5)), () => {
    const c: any = select(t.lessThan(m), t.div(m), t.sub(m).div(float(1).sub(m))).mul(2).sub(1).abs().toVar()
    const along: any = sin(pos.x.mul(B.lensKx).add(unit.mul(2.1)).add(wave.y.mul(B.lensBig)))
      .add(sin(pos.z.mul(B.lensKz).add(unit.mul(3.7)).add(wave.z.mul(B.lensMid)))).add(wave.z.mul(B.lensGrain))
    const lens: any = strong.mul(smoothstep(B.lensLo, B.lensHi, along)).toVar()
    const soft: any = min(px.mul(2), float(0.5)).toVar(), reach: any = lens.mul(0.6).toVar()
    const body: any = lens.mul(float(1).sub(smoothstep(reach.add(0.25).sub(soft), reach.add(0.45).add(soft), c))).mul(float(1).sub(smoothstep(0.2, 0.5, px)))
    const tone: any = mass.mul(B.massTone + B.runTone).sub(B.runTone).mul(body).add(0.5)
    const nose: any = mass.mul(1 + B.runNose).sub(B.runNose).mul(lens).mul(float(1).sub(c.mul(c))).mul(thick).mul(B.noseShare).mul(float(1).sub(smoothstep(0.1, 0.25, px)))
    out.assign(vec2(tone, nose))
  })
  return out
}, { bed: 'vec4', pos: 'vec3', seed: 'float', rock: 'vec3', wave: 'vec3', return: 'vec2' })

/** `rockBlocks` in the shader: vec4(0, how dark the crack is, the block's tone, metres it stands proud). `rock` is vec3(seed, block size, the pixel's span). */
export const rockBlocksFn = Fn(([pos, rock, wave]: [any, any, any]) => {
  const R = ROCK_BLOCKS, seed = rock.x, block = rock.y, foot = rock.z
  const at: any = pos.add(vec3(wave.z, wave.y.sub(wave.z.mul(0.6)), 0).mul(R.wander)).toVar()
  const along: any = (a: readonly number[], size: number): any => at.dot(vec3(a[0], a[1], a[2])).div(block.mul(size))
  const a: any = along(R.a, R.size[0]).toVar(), ia: any = floor(a).toVar(), ha: any = hashOf(ia, seed).toVar()
  const b: any = along(R.b, R.size[1]).mul(ha.mul(0.6).add(0.7)).add(ha.mul(7)).toVar(), even: any = floor(floor(b).mul(0.5)).mul(2).toVar()
  const joined: any = select(hashOf(even.add(ia.mul(11)), seed.add(6)).lessThan(R.paired), float(1), float(0)).toVar()
  const ib: any = mix(floor(b), even, joined).toVar(), hb: any = hashOf(ib.add(ia.mul(17)), seed.add(2)).toVar()
  const c: any = along(R.c, R.size[2]).mul(hb.mul(0.6).add(0.7)).add(hb.mul(5)).toVar()
  const rim = (v: any, size: number): any => v.sub(round(v)).abs().mul(block).mul(size)
  const healed: any = select(hashOf(round(c).add(ib.mul(13)).add(ia.mul(7)), seed.add(4)).lessThan(R.healed), float(9), float(0))
  const da: any = rim(a, R.size[0]).toVar(), dc: any = rim(c, R.size[2]).add(healed).toVar()
  const db: any = rim(b, R.size[1]).add(select(round(b).sub(even).sub(1).abs().lessThan(0.5), joined.mul(9), float(0))).toVar()
  const patch: any = smoothstep(R.patchLo, R.patchHi, sin(at.x.mul(R.kx).add(at.y.mul(R.ky))).add(sin(at.z.mul(R.kz).sub(at.y.mul(R.ky * 1.4)))).add(wave.y))
    .mul(1 - R.least).add(R.least).toVar()
  const px: any = foot.div(block.mul(R.size[1])).toVar(), over = (d: any): any => smoothstep(0, R.round, d)
  const tone: any = hb.sub(0.5).mul(smoothstep(float(0), foot.mul(2).add(1.2), min(da, db))).mul(patch).mul(float(1).sub(smoothstep(0.2, 0.5, px))).add(0.5)
  const crack: any = float(1).sub(smoothstep(float(R.crack * 0.4), max(foot.mul(1.5), float(0.12)).add(R.crack), min(min(da, db), dc))).mul(patch)
    .mul(float(1).sub(smoothstep(JOINT_PIXELS.dark, JOINT_PIXELS.gone, foot))).toVar()
  const nose: any = over(da).mul(over(db)).mul(over(dc)).mul(R.nose).mul(patch).mul(float(1).sub(smoothstep(0.1, 0.25, px)))
  return vec4(0, crack, tone.sub(crack.mul(R.crackTone)), nose)
}, { pos: 'vec3', rock: 'vec3', wave: 'vec3', return: 'vec4' })

/** `bandPhase` in the shader. */
export const bandPhaseOf = (phase: any): any => phase.add(sin(phase.mul(BAND_RUN.unevenK)).mul(BAND_RUN.uneven))
/** `bandRun` in the shader. */
export const bandRunFn = Fn(([phase, pos, salt, grain]: [any, any, any, any]) => {
  const R = BAND_RUN, band: any = floor(phase.div(Math.PI * 2).add(0.25)).toVar()
  return smoothstep(R.lo, R.hi, sin(pos.x.mul(R.kx).add(band.mul(2.1)).add(salt)).add(sin(pos.z.mul(R.kz).add(band.mul(3.7)).add(salt))).add(grain.mul(R.grain)))
}, { phase: 'float', pos: 'vec3', salt: 'float', grain: 'float', return: 'float' })
/* eslint-enable @typescript-eslint/no-explicit-any */
