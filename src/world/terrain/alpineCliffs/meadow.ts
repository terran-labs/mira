/**
 * Meadow outcrops as bedrock knobs (#1033).
 *
 * The owner, 24 December 2026, of a pale lump in his headlights on an Alpine meadow: "What was this
 * rock even supposed to be? It looks terrible. Do better." It was a cliff buttress: the one shell
 * every Alpine outcrop is drawn with, sunk until only its rounded cap stood out of the slope, and
 * shaded as ground because the cliff shader flattens the first 10 m above the ground.
 *
 * A meadow outcrop is now its own thing: a knob of bedded granite standing out of the slope. Its
 * beds dip gently back into the hill, so the top bed is a slab that runs into the slope uphill, and
 * downhill the beds end one after another in a short broken face. The ledges therefore cross the
 * rock as lines that follow the dip. Two joints cut right through it and offset the ledges, and its
 * features are sized for a few metres of rock above the ground, where the wall shell keeps them
 * for a face tens of metres high. The first knob (24 December 2026) stepped radially and read as a
 * stack of discs: beds must run across a rock, never round it. The second had level beds of like
 * thickness, upright, evenly spaced joints and a level top, and from 30 m by day read as a ruined
 * block wall (the coordinator, 24 December 2026: the owner asked what the old rock was supposed to
 * be, and "this one answers 'masonry'"). So nothing on the rock is level or plumb. The bedding
 * rises across the slope, and the top is the top bed, tilted with the rest: low where the beds come
 * out of the turf, high at the other end. The two through joints lean with the bedding at uneven
 * spacing, a short cross joint cuts only the lower beds, the beds' ends slant across the face, thick
 * beds alternate with thin ones, and each knob is turned off its fall line by its own amount.
 *
 * The shell is built on the cliff shell's grid (buttress.ts buildShell), so it shares the material,
 * the pipeline, the levels of detail and the contact table. Every Alpine world with outcrops
 * (revision 1 and later, bands.ts) gets it, a saved or shared one too: there is no
 * setting and no old seat (the owner, 24 December 2026, #1054: better terrain reaches every
 * world). Where a wall took the anchor it stays a wall.
 */
import { clearsWater } from '../rockWater'
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../shared/params'
import { nearCavern } from '../caves/cavernLayout'
import { forestOccupancy } from '../forest'
import type { TerrainData } from '../generate'
import { asLaid, laidOnce, madeGround, settled } from '../madeGround'
import { clamp01, hash2, perlin, rng, smoothstep } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import type { GraniteInstance } from '../ShoreBoulders'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import { waterBodyAt } from '../../water/waterBody'
import { buildShell, COLUMNS, ROWS, type ShellSample } from './buttress'

/** Share of the loose chips at a knob's foot that are planted: 0 none, 1 all. Blocks with colliders always are. Read when a world's scenery is built. */
export const knobScreeShare = defineParam<number>({
  group: 'Terrain', scope: 'client', id: 'terrain.knobScree',
  label: 'Scree at meadow outcrops', default: 1, min: 0, max: 1, step: 0.05,
})

/** How far a meadow outcrop's stone, and the scree round it, is taken from fresh pale granite toward weathered grey: 0 the cliff's own colour, 1 fully weathered. */
export const meadowRockTone = defineParam<number>({
  group: 'Terrain', scope: 'client', id: 'terrain.meadowRockTone',
  label: 'Meadow outcrop weathering', default: 0.65, min: 0, max: 1, step: 0.05,
})
/** The tint a fully weathered meadow outcrop and its scree are multiplied by. */
export const WEATHERED_TINT = [0.6, 0.62, 0.65] as const

/** Metres above the ground over which a cliff wall's shading runs into the ground's. Walls keep this. */
export const WALL_LAP = 10
/** The same for a knob, whose whole height is less than a wall's lap. */
export const KNOB_LAP = 1.1

const SEED = 1033
const TAU = Math.PI * 2

/** Where each ledge of the broken face ends, as a share of the way from the brink to the foot. */
const LEDGE_AT = [0, 0.07, 0.3, 0.4, 0.66, 0.8, 1]
/** How far down the face each ledge stands, as a share of its height. Thick beds alternate with thin ones. */
const LEDGE_DROP = [0.08, 0.36, 0.44, 0.74, 0.82, 1]
/** Two joints run right through the rock. Each of the three parts between them breaks at its own brink and stands at its own height. */
const PART_BRINK = [-0.13, 0.08, -0.04]
// With BED_DIP the high end reaches about 0.88 of the shell's height, the middle about 0.82 and the
// low end about 0.52. It stops short of 1 so the swell never meets the clamp there, and the seat
// divides by the shell's own top (shellTop) so the rock still reaches the crown the seat names.
const PART_LIFT = [0.72, 0.78, 0.68]
/**
 * How much the bedding rises across the slope, from the middle of the rock to its end, as a share of
 * its height. Every bed, every ledge and the top tilt together: 15 to 20 degrees in the face of a
 * knob 28 m wide, more on a narrower one. The low end's beds run into the turf.
 */
const BED_DIP = 0.46
/**
 * A bedding plane in granite is not flat: it swells and sags by a decimetre or two over a few metres.
 * This is the swell's height as a share of the rock's height (about 0.3 m on a knob 7.5 m high),
 * with a finer one at a third of it. Every bed carries it, so a ledge follows the top's warp. Without
 * it the tilted top is one plane 40 m2 across, which the art guide bans on natural rock.
 */
const BED_SWELL = 0.045
/**
 * How far a bed's top rolls over toward the lip where it ends, as a share of the rock's height: the
 * edge of a bed is worn round, not cut square. The roll is in the bed's top only; the joints stay crisp.
 */
const BED_LIP = 0.03
/**
 * The bed under the lowest ledge, which the turf covers: its height over the seat ring as a share of
 * the rock's height. It swells like the others, so the foot of the low end is not a level floor.
 */
const BED_UNDER = 0.03
/** The thickness of the stack of beds the face cuts through, as a share of the rock's height. */
const FACE_STACK = 0.8
/** Where the joints cross the brink, across the slope: the two through joints, then a short one that cuts only the lower beds. Unevenly spaced. */
const JOINT_AT = [-0.45, 0.13, 0.56]
/** How far each joint runs across the slope per unit downhill. On the face the two through joints lean 10 to 20 degrees, square to the bedding, and the short one crosses them. */
const JOINT_LEAN = [0.26, 0.17, -0.3]
/** How far the beds' ends slant across the face at the brink, as a share of the face's length, easing to nothing at the foot. Level ledges read as courses. */
const FACE_SLANT = 0.22

/**
 * The height of the rock over its seat ring, 0 to 1, at a point of its plan (x across the slope,
 * z downhill, both -1 to 1), with the shade its joints and ledge feet hold.
 *
 * The beds dip gently back into the hill and across it. Uphill of the brink the top bed is the
 * surface, a slab one can drive onto from the slope. Downhill of it the beds end one after another
 * in a broken face, so the ledges run across the rock as lines that follow the dip, not round it.
 */
function knobSurface(x: number, z: number): { y: number; cavity: number } {
  const j1 = JOINT_AT[0] + JOINT_LEAN[0] * (z - 0.2) + perlin(z * 1.7 + 2, 0.5, SEED + 6) * 0.09
  const j2 = JOINT_AT[1] + JOINT_LEAN[1] * (z - 0.2) + perlin(z * 1.9 - 4, 1.5, SEED + 7) * 0.09
  const j3 = JOINT_AT[2] + JOINT_LEAN[2] * (z - 0.2) + perlin(z * 2.3 + 9, 2.5, SEED + 9) * 0.06
  const part = x < j1 ? 0 : x < j2 ? 1 : 2
  const brink = 0.2 + PART_BRINK[part] + perlin(x * 1.6 + 3.3, 0.2, SEED + 8) * 0.1
  // Every bed swells and sags together, by decimetres over metres.
  const swell = perlin(x * 2.7 + 11.1, z * 2.1 - 3.7, SEED + 12) + perlin(x * 6.1 - 4.2, z * 4.7 + 8.3, SEED + 13) * 0.33
  // Down the face: a riser where a bed ends, then the top of the bed below, falling outward.
  const along = (z - brink) / (0.97 - brink)
  const reach = along + FACE_SLANT * x * (1 - clamp01(along))
  const d = clamp01(reach)
  // The top bed: tilted, rising across the slope, highest just behind the brink, falling back toward
  // the hill, bowed, warped by the swell, and rolled over where it ends.
  const bed = PART_LIFT[part] * (1 - 0.2 * clamp01((brink - z) / (brink + 1)) - 0.05 * x * x) + BED_DIP * x
    + BED_SWELL * swell - BED_LIP * smoothstep(-0.3, 0, reach) ** 2
  // The short joint cuts the lower beds only: it opens at the second thick bed and is not there above it.
  const through = 1 - smoothstep(0, 0.05, Math.min(Math.abs(x - j1), Math.abs(x - j2)))
  const groove = Math.max(through, (1 - smoothstep(0, 0.04, Math.abs(x - j3))) * smoothstep(0.4, 0.5, d) * 0.8)
  let drop = 0, foot = 0
  if (d > 0) {
    let k = 0
    while (k < LEDGE_DROP.length - 1 && d > LEDGE_AT[k + 1]) k++
    const phase = (d - LEDGE_AT[k]) / (LEDGE_AT[k + 1] - LEDGE_AT[k])
    // The bed top above ended lower than its riser's foot, having fallen outward and rolled over.
    const fall = 0.02 + BED_LIP
    const above = k === 0 ? 0 : LEDGE_DROP[k - 1] + fall
    // The bed's top falls outward a little all the way, then rolls over into its lip.
    const out = clamp01((phase - 0.34) / 0.66)
    drop = above + (LEDGE_DROP[k] - above) * smoothstep(0, 0.34, phase) + 0.02 * smoothstep(0.34, 1, phase) + BED_LIP * out ** 3
    foot = Math.max(0, 1 - Math.abs(phase - 0.36) * 7)
  }
  // Each ledge is a bedding plane parallel to the top, so its line across the face tilts with it,
  // and at the low end the lower beds are under the ground, down to the one the turf covers.
  const under = Math.max(0, BED_UNDER + BED_SWELL * swell)
  return { y: Math.max(under, bed - FACE_STACK * Math.min(1, drop)), cavity: clamp01(0.99 - groove * 0.8 - foot * 0.42) }
}

/**
 * One closed, star-shaped knob. Local +Z is downhill (the broken face), -Z the back that runs into
 * the hill. Rows above the seat ring run inward from the outline to the middle, so the shell is the
 * rock's surface drawn over its plan; rows below the ring are the buried skirt. Y is in units of
 * the height from the seat ring to the crown.
 */
function sculptKnob(i: number, j: number): ShellSample {
  const angle = i * TAU / COLUMNS
  const ax = Math.sin(angle), az = Math.cos(angle)
  const t = (j - 8) / 32
  const s = Math.max(0, t)
  const outline = Math.min(1, 0.93 + perlin(ax * 1.1 + 7.3, az * 1.1 - 2.4, SEED + 5) * 0.13)
  const rho = 1 - s
  const x = ax * outline * rho, z = az * outline * rho
  if (t <= 0) return { x, y: j === 0 ? -0.75 : t * 3, z, tilt: 0, cavity: clamp01(0.99 + t) }

  const surface = knobSurface(x, z)
  // The rock's rounded ends and back: nothing stands above this cap, which meets the ring at 0.
  const cap = 1.15 * (1 - rho ** 2.2) ** 0.75
  const shown = smoothstep(0, 0.12, cap)
  // Weathering at three scales rounds every bed top, riser and edge.
  const bend = perlin(x * 1.6 + 1.2, z * 1.6 - 0.4, SEED + 2)
  const mid = perlin(x * 4.1 + 5, z * 4.1 - 6, SEED + 3)
  const fine = perlin(x * 9.5 + 14, z * 9.5 - 17, SEED + 4)
  const groove = (0.99 - surface.cavity) * smoothstep(0.05, 0.2, surface.y)
  const y = Math.min(surface.y, cap) + (bend * 0.035 + mid * 0.018 + fine * 0.007 - groove * 0.05) * shown
  return { x, y: Math.max(0, Math.min(1, y)), z, tilt: 0, cavity: surface.cavity }
}

export const buildKnob = (lod: number): THREE.BufferGeometry => buildShell(lod, sculptKnob)

let knobTop = 0
/**
 * The shell's own highest point, as a share of its height, read from the shell on its full grid. A
 * tilted top bed reaches its full height only at its high end, so the shell no longer tops out at 1
 * as the level one did. The seat divides by this, so the drawn rock reaches the crown the seat names
 * and the standing rule holds for the rock, not for a box round it, however the shell is reshaped.
 * Sized as if the top were at 1, every knob stood 12 percent short (bounds on seed 853714, 24
 * December 2026: the owner's knob 4.1 m high where the level one stood 5.8).
 */
function shellTop(): number {
  if (!knobTop) for (let j = 0; j <= ROWS; j++) for (let i = 0; i < COLUMNS; i++) knobTop = Math.max(knobTop, sculptKnob(i, j).y)
  return knobTop
}

const RING = 16
/**
 * The most rock a knob shows on its downhill side, in metres. More than this is a wall's work. It was
 * 11 until a knob had to stand over the slope behind it (KNOB_OVER): on ground as steep as 0.5 that
 * needs up to 14.
 */
const MAX_SHOWN = 14
/** A knob's crown over the ground at its middle, in metres: the least, and the most its size alone asks for. */
const CROWN_MIN = 3.2, CROWN_SIZED = 5.5
/**
 * The most the two standing rules may raise a crown to, in metres. A wide site on gentle ground is
 * narrowed to three times this, so it is also what such a knob may keep of its width: at 8.5 the
 * gentlest framed site of seed 853714 showed 31 percent of the old lump's area from its capture
 * pose, at 9.5 it shows 40 (24 December 2026).
 */
export const CROWN_MAX = 9.5
/**
 * The least a knob's top stands over the highest ground round its footprint, in metres. KNOB_STAND
 * measures from the lowest ground, so on a steep site the hill's own fall met it, the knob got the
 * least crown and its top lay level with the slope behind it or below: a notch with a face, not a
 * rock. Seen from the capture poses of 24 December 2026 the owner's knob (seed 853714, slope 0.43,
 * top 0.7 m over the ground behind) showed 35 percent of the area the old lump had, and one on seed
 * 349433 (slope 0.52, top 0.8 m below it) 27 percent. The knob the review accepted as the look, on
 * a slope of 0.31, stands 3.6 m over the ground behind it, and this asks the same of every knob.
 */
export const KNOB_OVER = 3.5
/**
 * The least a knob stands, as a share of its width: the rock showing on its downhill side over its
 * widest span. Below about a third a knob on gentle ground reads as a paving slab from a vehicle
 * (seed 853714, the first knob seen from the driving pose, 24 December 2026).
 */
export const KNOB_STAND = 1 / 3

/**
 * Seat a knob on its site: the plucked face turned downhill, give or take its own turn, the seat ring just under the lowest
 * ground round the footprint, and a crown 3.2 to 9.5 m over the ground at its middle, high enough
 * that the top stands KNOB_OVER over the highest ground round the footprint. The uphill side of the
 * back still runs into the slope. A footprint whose downhill fall would show more
 * than a knob's worth of rock is drawn smaller round the same centre. One that would stand lower
 * than KNOB_STAND of its width, as on gentle ground, has its crown raised and is then drawn
 * narrower until it does.
 */
export function seatKnob(sampler: HeightSampler, it: TerrainOutcropping): TerrainOutcropping {
  const h = (x: number, z: number) => sampler.heightAt(x, z)
  const reach = Math.min(it.sx, it.sz)
  const gx = (h(it.x + reach, it.z) - h(it.x - reach, it.z)) / (2 * reach)
  const gz = (h(it.x, it.z + reach) - h(it.x, it.z - reach)) / (2 * reach)
  // Turned off the fall line by its own amount, up to 20 degrees either way: one shell serves every
  // knob, and this is what keeps two neighbours from showing the same face to the same view.
  const turn = (hash2(Math.round(it.x * 8), Math.round(it.z * 8), SEED + 11) / 4294967296 - 0.5) * 0.7
  const yaw = (Math.hypot(gx, gz) > 0.03 ? Math.atan2(-gx, -gz) : it.yaw) + turn
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const centre = h(it.x, it.z)
  const sized = Math.max(CROWN_MIN, Math.min(CROWN_SIZED, reach * 0.34))
  const survey = (scale: number) => {
    let low = centre, high = centre
    for (let k = 0; k < RING; k++) {
      const a = k / RING * TAU
      const lx = Math.sin(a) * it.sx * scale, lz = Math.cos(a) * it.sz * scale
      const y = h(it.x + c * lx + s * lz, it.z - s * lx + c * lz)
      low = Math.min(low, y); high = Math.max(high, y)
    }
    return { low, high }
  }
  // The crown its size asks for, and no less than stands KNOB_OVER over the highest ground round it.
  const crownOn = (ground: { high: number }) => Math.min(CROWN_MAX, Math.max(sized, ground.high - centre + KNOB_OVER))
  let scale = 1, foot = survey(scale), crown = crownOn(foot)
  // Too much rock on the downhill side: draw it smaller. The fall and the rise behind both shrink
  // with it and the stand above the slope does not, so go round until it fits (three rounds left the
  // steepest site a metre over).
  for (let pass = 0; pass < 8 && centre + crown - foot.low > MAX_SHOWN + 0.05; pass++) {
    scale = Math.max(0.45, scale * MAX_SHOWN / (centre + crown - foot.low))
    foot = survey(scale)
    crown = crownOn(foot)
  }
  // The standing rule. Narrowing lifts the lowest ground of the footprint a little, so go round twice.
  const span = 2 * Math.max(it.sx, it.sz)
  const short = () => span * scale * KNOB_STAND - (centre + crown - foot.low)
  if (short() > 0) crown = Math.min(CROWN_MAX, crown + short())
  for (let pass = 0; pass < 2 && short() > 0.05; pass++) {
    scale = Math.max(0.3, (centre + crown - foot.low) / (span * KNOB_STAND))
    foot = survey(scale)
  }
  const sx = it.sx * scale, sz = it.sz * scale
  const top = centre + crown
  const y = foot.low - 0.4
  // The shell's height, such that its highest point is the top.
  const sy = (top - y) / shellTop()
  return {
    ...it, sx, sy, sz, yaw, y, pitch: 0, roll: 0, radius: it.radius * scale, solid: true, dipCorrection: 0,
    footMinY: foot.low, footMaxY: foot.high, topY: top, skirtBottomY: y - 0.75 * sy, variant: 1, lap: KNOB_LAP,
  }
}

let knobPoints: ShellSample[] | undefined
/**
 * How far downhill of a knob's centre its drawn rock still stands out of the ground, in metres,
 * anywhere within `half` metres of a place `across` the slope. Undefined where no rock shows.
 */
function faceReach(sampler: HeightSampler, knob: TerrainOutcropping, across: number, half: number): number | undefined {
  if (!knobPoints) {
    knobPoints = []
    // Row 8 is the seat ring; the rows below it are the buried skirt.
    for (let j = 8; j <= ROWS; j++) for (let i = 0; i < COLUMNS; i++) knobPoints.push(sculptKnob(i, j))
  }
  const dx = Math.sin(knob.yaw), dz = Math.cos(knob.yaw)
  let reach = -Infinity
  for (const point of knobPoints) {
    const x = point.x * knob.sx, z = point.z * knob.sz
    if (z <= reach || Math.abs(x - across) > half) continue
    if (knob.y + point.y * knob.sy > sampler.heightAt(knob.x + dx * z + dz * x, knob.z + dz * z - dx * x)) reach = z
  }
  return Number.isFinite(reach) ? reach : undefined
}

/**
 * Broken rock round each knob: blocks the face has shed lying at its foot,
 * chips trailing downhill from them, and a few slabs half buried where the back runs into the
 * slope. The same stones as the cliffs' talus (graniteBoulders/talus.ts). Each lies on the slope
 * and is sunk into the turf; blocks and slabs are solid, chips are not.
 */
export function plantKnobAprons(data: TerrainData, now: HeightSampler, knobs: readonly TerrainOutcropping[], share = 1): GraniteInstance[] {
  // Laid on the world as it was made, then carried by the ground as it now is (madeGround.ts).
  const laid = asLaid(knobs)
  return settled(now, 'knob scree', laidOnce(now, `knob scree ${laid.length} ${share}`, () => layAprons(data.made ?? data, madeGround(now), laid, share)), ROAD_FLAT_HALF + 4)
}

function layAprons(data: TerrainData, sampler: HeightSampler, knobs: readonly TerrainOutcropping[], share: number): GraniteInstance[] {
  const out: GraniteInstance[] = []
  if (!knobs.length) return out
  const structures = structuralOccupancy(data), trees = forestOccupancy(data)
  const n = { x: 0, y: 1, z: 0 }
  for (const knob of knobs) {
    const random = rng(hash2(Math.floor(knob.x), Math.floor(knob.z), data.seed + SEED))
    const dx = Math.sin(knob.yaw), dz = Math.cos(knob.yaw)
    const apron: GraniteInstance[] = []
    // Each stone's own roll against the share. Every stone is seated whatever the share, and the
    // share only picks which chips are kept, so changing it never moves a stone that stays.
    const rolls: number[] = []
    /** `flat`: height against width. `sunk`: the share of its height under the turf. */
    const seat = (px: number, pz: number, r: number, form: 6 | 7, flat: number, sunk: number): boolean => {
      const radius = r * 1.17
      if (Math.max(Math.abs(px), Math.abs(pz)) > data.size / 2 - radius - data.cell) return false
      const ground = sampler.heightAndNormalAt(px, pz, n)
      if (ground < 3 || n.y < 0.58) return false
      for (const other of apron) {
        const separation = 0.62 * (r + other.sx)
        if ((px - other.x) ** 2 + (pz - other.z) ** 2 < separation * separation) return false
      }
      if (structures.overlaps(px, pz, radius, 4) || trees.overlaps(px, pz, radius, 0.3)
        || nearCavern(data, px, pz, radius + 6) || waterBodyAt(data, px, pz, ground - 2, 0, 1)) return false
      const block = r > 0.66
      const sy = r * flat
      apron.push({
        x: px, y: ground - sy * sunk, z: pz, radius, sx: r, sy, sz: r * (0.7 + random() * 0.3),
        // Laid on the slope: turned to the fall line, then tipped by the ground's own angle.
        pitch: Math.acos(Math.min(1, n.y)) * (0.75 + random() * 0.25),
        yaw: Math.atan2(n.x, n.z) + (random() - 0.5) * 1.3,
        roll: (random() - 0.5) * 0.3, form,
        kind: r < 0.41 ? 1 : 0, rank: block ? 0 : random() * 0.76, solid: block,
      })
      rolls.push(random())
      return true
    }
    // Shed blocks at the foot of the face, the largest first. Each lies where the drawn rock meets
    // the ground at its own place across the slope, give or take its own tumble. Measured from the
    // footprint's edge instead, they made a straight row standing clear of a rock that curves away.
    const blocks = 3 + Math.floor(random() * 3)
    for (let i = 0; i < 24 && apron.length < blocks; i++) {
      const r = Math.max(0.68, 1.35 - apron.length * 0.17 - random() * 0.2)
      const tumble = random() * 2.5
      const across = (random() - 0.5) * knob.sx * 1.2
      // Over the block's whole width, so it clears the rock beside it where the edge curves.
      const reach = faceReach(sampler, knob, across, r + 0.2)
      if (reach === undefined) continue
      const off = reach + r * 0.9 + tumble
      seat(knob.x + dx * off + dz * across, knob.z + dz * off - dx * across, r, random() < 0.5 ? 6 : 7, 0.5 + random() * 0.3, 0.33)
    }
    // Chips trail away downhill from each block, smaller and wider apart the farther they lie.
    const shed = apron.length
    for (let i = 0; i < shed * 7; i++) {
      const parent = apron[i % shed]
      const far = random() ** 1.5
      const r = (0.12 + random() ** 2 * 0.42) * (1 - 0.5 * far)
      const along = parent.sx * 0.8 + r + far * 7
      const across = (random() - 0.5) * (1.4 + far * 5)
      seat(parent.x + dx * along + dz * across, parent.z + dz * along - dx * across, r, random() < 0.5 ? 6 : 7, 0.55 + random() * 0.35, 0.33)
    }
    // Slabs half under the turf along the uphill edge, where the back runs into the slope.
    const slabs = 2 + Math.floor(random() * 2)
    for (let i = 0, placed = 0; i < 14 && placed < slabs; i++) {
      const r = 0.8 + random() * 0.6
      const back = knob.sz * (0.72 + random() * 0.33)
      const across = (random() - 0.5) * knob.sx * 1.3
      if (seat(knob.x - dx * back + dz * across, knob.z - dz * back - dx * across, r, 6, 0.34 + random() * 0.12, 0.55)) placed++
    }
    for (let i = 0; i < apron.length; i++) {
      const stone = apron[i]
      if ((stone.solid || rolls[i] < share) && clearsWater(data, stone.x, stone.z, stone.radius)) out.push(stone)
    }
  }
  return out
}
