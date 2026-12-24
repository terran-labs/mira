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
 * stack of discs: beds must run across a rock, never round it.
 *
 * The shell is built on the cliff shell's grid (buttress.ts buildShell), so it shares the material,
 * the pipeline, the levels of detail and the contact table. Every Alpine world with lakes
 * throughout (revision 2 and later, bands.ts) gets it, a saved or shared one too: there is no
 * setting and no old seat (the owner, 24 December 2026, #1054: better terrain reaches every
 * world). Where a wall took the anchor it stays a wall.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../shared/params'
import { nearCavern } from '../caves/cavernLayout'
import { forestOccupancy } from '../forest'
import type { TerrainData } from '../generate'
import { clamp01, hash2, perlin, rng, smoothstep } from '../noise'
import type { HeightSampler } from '../sampler'
import { structuralOccupancy } from '../sceneryOccupancy'
import type { GraniteInstance } from '../ShoreBoulders'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import { waterBodyAt } from '../../water/waterBody'
import { buildShell, COLUMNS, type ShellSample } from './buttress'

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
const LEDGE_AT = [0, 0.08, 0.24, 0.42, 0.58, 0.78, 1]
/** How far down the face each ledge stands, as a share of its height. Beds differ in thickness. */
const LEDGE_DROP = [0.1, 0.3, 0.42, 0.66, 0.8, 1]
/** Two joints run right through the rock. Each of the three parts between them breaks at its own brink and stands at its own height. */
const PART_BRINK = [-0.13, 0.08, -0.04]
const PART_LIFT = [0.8, 0.93, 0.69]

/**
 * The height of the rock over its seat ring, 0 to 1, at a point of its plan (x across the slope,
 * z downhill, both -1 to 1), with the shade its joints and ledge feet hold.
 *
 * The beds dip gently back into the hill and across it. Uphill of the brink the top bed is the
 * surface, a slab one can drive onto from the slope. Downhill of it the beds end one after another
 * in a broken face, so the ledges run across the rock as lines that follow the dip, not round it.
 */
function knobSurface(x: number, z: number): { y: number; cavity: number } {
  const j1 = -0.34 + perlin(z * 1.7 + 2, 0.5, SEED + 6) * 0.09
  const j2 = 0.29 + perlin(z * 1.9 - 4, 1.5, SEED + 7) * 0.09
  const part = x < j1 ? 0 : x < j2 ? 1 : 2
  const groove = 1 - smoothstep(0, 0.05, Math.min(Math.abs(x - j1), Math.abs(x - j2)))
  const brink = 0.2 + PART_BRINK[part] + perlin(x * 1.6 + 3.3, 0.2, SEED + 8) * 0.1
  // The top bed: highest at the brink, falling back toward the hill and to one side, and bowed.
  const bed = PART_LIFT[part] * (1 - 0.2 * clamp01((brink - z) / (brink + 1)) + 0.07 * x - 0.05 * x * x)
  // Down the face: a riser where a bed ends, then the top of the bed below, falling outward.
  const d = clamp01((z - brink) / (0.97 - brink))
  let drop = 0, foot = 0
  if (d > 0) {
    let k = 0
    while (k < LEDGE_DROP.length - 1 && d > LEDGE_AT[k + 1]) k++
    const phase = (d - LEDGE_AT[k]) / (LEDGE_AT[k + 1] - LEDGE_AT[k])
    // The bed top above ended 0.02 lower than its riser's foot, having fallen outward.
    const above = k === 0 ? 0 : LEDGE_DROP[k - 1] + 0.02
    drop = above + (LEDGE_DROP[k] - above) * smoothstep(0, 0.34, phase) + 0.02 * smoothstep(0.34, 1, phase)
    foot = Math.max(0, 1 - Math.abs(phase - 0.36) * 7)
  }
  return { y: Math.max(0, bed * (1 - Math.min(1, drop))), cavity: clamp01(0.99 - groove * 0.8 - foot * 0.42) }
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

const RING = 16
/** The most rock a knob shows on its downhill side, in metres. More than this is a wall's work. */
const MAX_SHOWN = 11
/** A knob's crown over the ground at its middle, in metres: the least, the most its size asks for, and the most the standing rule may raise it to. */
const CROWN_MIN = 3.2, CROWN_SIZED = 5.5, CROWN_MAX = 6.5
/**
 * The least a knob stands, as a share of its width: the rock showing on its downhill side over its
 * widest span. Below about a third a knob on gentle ground reads as a paving slab from a vehicle
 * (seed 853714, the first knob seen from the driving pose, 24 December 2026).
 */
export const KNOB_STAND = 1 / 3

/**
 * Seat a knob on its site: the plucked face turned downhill, the seat ring just under the lowest
 * ground round the footprint, and a crown 3.2 to 6.5 m over the ground at its middle. The uphill
 * side of the back therefore runs into the slope. A footprint whose downhill fall would show more
 * than a knob's worth of rock is drawn smaller round the same centre. One that would stand lower
 * than KNOB_STAND of its width, as on gentle ground, has its crown raised and is then drawn
 * narrower until it does.
 */
export function seatKnob(sampler: HeightSampler, it: TerrainOutcropping): TerrainOutcropping {
  const h = (x: number, z: number) => sampler.heightAt(x, z)
  const reach = Math.min(it.sx, it.sz)
  const gx = (h(it.x + reach, it.z) - h(it.x - reach, it.z)) / (2 * reach)
  const gz = (h(it.x, it.z + reach) - h(it.x, it.z - reach)) / (2 * reach)
  const yaw = Math.hypot(gx, gz) > 0.03 ? Math.atan2(-gx, -gz) : it.yaw
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const centre = h(it.x, it.z)
  let crown = Math.max(CROWN_MIN, Math.min(CROWN_SIZED, reach * 0.34))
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
  let scale = 1, foot = survey(scale)
  if (centre + crown - foot.low > MAX_SHOWN) {
    scale = Math.max(0.45, Math.min(1, (MAX_SHOWN - crown) / Math.max(1e-3, centre - foot.low)))
    foot = survey(scale)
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
  const sy = top - y
  return {
    ...it, sx, sy, sz, yaw, y, pitch: 0, roll: 0, radius: it.radius * scale, solid: true, dipCorrection: 0,
    footMinY: foot.low, footMaxY: foot.high, topY: top, skirtBottomY: y - 0.75 * sy, variant: 1, lap: KNOB_LAP,
  }
}

/**
 * Broken rock round each knob: blocks the face has shed lying against its foot, largest nearest,
 * chips trailing downhill from them, and a few slabs half buried where the back runs into the
 * slope. The same stones as the cliffs' talus (graniteBoulders/talus.ts). Each lies on the slope
 * and is sunk into the turf; blocks and slabs are solid, chips are not.
 */
export function plantKnobAprons(data: TerrainData, sampler: HeightSampler, knobs: readonly TerrainOutcropping[], share = 1): GraniteInstance[] {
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
    // Shed blocks against the foot of the face, the largest first and nearest.
    const foot = knob.sz * 0.95
    const blocks = 3 + Math.floor(random() * 3)
    for (let i = 0; i < 24 && apron.length < blocks; i++) {
      const r = Math.max(0.68, 1.35 - apron.length * 0.17 - random() * 0.2)
      const off = foot + r * 0.35 + apron.length * 0.5 + random() * 0.9
      const across = (random() - 0.5) * knob.sx * 1.2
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
    for (let i = 0; i < apron.length; i++) if (apron[i].solid || rolls[i] < share) out.push(apron[i])
  }
  return out
}
