/**
 * Meadow outcrops as bedrock knobs (#1033).
 *
 * The owner, 24 December 2026, of a pale lump in his headlights on an Alpine meadow: "What was this
 * rock even supposed to be? It looks terrible. Do better." It was a cliff buttress: the one shell
 * every Alpine outcrop is drawn with, sunk until only its rounded cap stood out of the slope, and
 * shaded as ground because the cliff shader flattens the first 10 m above the ground.
 *
 * A meadow outcrop is now its own thing: a glaciated bedrock knob (roche moutonnee). Ice rode up the
 * uphill side and ground it into a smooth whaleback; on the downhill side it froze onto the jointed
 * rock and plucked blocks away, leaving a stepped face. So the shell here has a smooth back, a lee
 * face of real steps bounded by two joint sets (sheeting parallel to the back, and near vertical
 * joints that cut the face into blocks), and its features are sized for a few metres of rock above
 * the ground, where the wall shell keeps them for a face tens of metres high.
 *
 * The shell is built on the cliff shell's grid (buttress.ts buildShell), so it shares the material,
 * the pipeline, the levels of detail and the contact table. Which pieces get it is a world setting,
 * `terrain.meadowKnobs`: an old world keeps the shell and seat it had, so nothing a player can hit
 * moves; a fresh world gets the knob, its seat and the scree at its foot.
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

/** How far a meadow outcrop's stone is taken from fresh pale granite toward weathered grey: 0 the cliff's own colour, 1 fully weathered. */
export const meadowRockTone = defineParam<number>({
  group: 'Terrain', scope: 'client', id: 'terrain.meadowRockTone',
  label: 'Meadow outcrop weathering', default: 0.5, min: 0, max: 1, step: 0.05,
})

/** Metres above the ground over which a cliff wall's shading runs into the ground's. Walls keep this. */
export const WALL_LAP = 10
/** The same for a knob, whose whole height is less than a wall's lap. */
export const KNOB_LAP = 1.1
/** The same for a meadow outcrop an old world still draws with the wall shell. */
export const LEGACY_MEADOW_LAP = 2.2

const SEED = 1033
const TAU = Math.PI * 2
/** Near vertical joints round the shell: they bound the blocks of the plucked face. */
const BLOCKS = 9
/** Steps up the plucked face. Eight rows each on the finest shell. */
const STEPS = 4
const blockUnit = (block: number, salt: number) => (hash2(((block % BLOCKS) + BLOCKS) % BLOCKS, salt, SEED) & 1023) / 1023

/**
 * One closed, star-shaped knob. Local +Z is downhill (the plucked face), -Z the whaleback. Y is in
 * units of the height from the seat ring to the crown; rows below the ring are the buried skirt.
 */
function sculptKnob(i: number, j: number): ShellSample {
  const angle = i * TAU / COLUMNS
  const ax = Math.sin(angle), az = Math.cos(angle)
  const t = (j - 8) / 32
  const s = Math.max(0, t)

  // Where the ice plucked: the downhill side, with a wandering edge so the face is not a half circle.
  const lee = smoothstep(-0.2, 0.42, az + perlin(ax * 1.3 + 3.1, az * 1.3 - 1.7, SEED) * 0.42)
  // Joint-bounded blocks. The warp is a function of the direction, so it closes round the shell.
  const u = angle / TAU * BLOCKS + perlin(ax * 2.3 - 0.6, az * 2.3 + 4.2, SEED + 1) * 0.55
  const block = Math.floor(u), along = u - block
  const joint = 1 - smoothstep(0, 0.17, Math.min(along, 1 - along))

  // The whaleback: half an ellipse, steep where the slope buries it and flat on the back.
  const theta = s * Math.PI / 2
  const domeR = Math.cos(theta), domeY = Math.sin(theta)

  // The plucked face: risers and treads, each block broken at its own height and set back its own
  // distance, so the steps do not run round the rock as rings.
  const sp = Math.max(0, s * STEPS + (blockUnit(block, 1) - 0.5) * 0.62)
  const step = Math.floor(sp), phase = sp - step
  const rise = (step + smoothstep(0, 0.42, phase)) / STEPS
  const run = (step + smoothstep(0.42, 1, phase)) / STEPS
  // Treads fall outward, as sheeting joints do, so no tread is a level plane.
  const tread = smoothstep(0.42, 1, phase) * (1 - smoothstep(0.9, 1, phase))
  const stairR = 1 - Math.min(1, run) * 0.47 - blockUnit(block, 2) * 0.07
  const stairY = Math.min(1, rise) * 0.8 + tread * 0.022
  const stepped = lee * smoothstep(0, 0.05, s) * (1 - smoothstep(0.68, 0.96, s))

  // Weathering at three scales rounds every face and edge.
  const bend = perlin(ax * 1.6 + s * 1.2, az * 1.6 - s, SEED + 2)
  const mid = perlin(ax * 4.1 + s * 5, az * 4.1 - s * 6, SEED + 3)
  const fine = perlin(ax * 9.5 + s * 14, az * 9.5 - s * 17, SEED + 4)
  const outline = 1 + perlin(ax * 0.9 + 7.3, az * 0.9 - 2.4, SEED + 5) * 0.11
  // Exfoliation sheets on the back end in low lips.
  const sheet = s * 5 + bend * 0.8
  const lip = smoothstep(0.78, 0.97, sheet - Math.floor(sheet)) * (1 - lee) * smoothstep(0.08, 0.3, s) * (1 - smoothstep(0.8, 1, s))
  // The inside corner where a tread meets the next riser holds shade and grit.
  const heel = Math.max(0, 1 - Math.min(phase, 1 - phase) * 6) * stepped

  const crown = 1 - smoothstep(0.9, 1, s)
  const relief = (bend * 0.07 + mid * 0.035 + fine * 0.014 - joint * stepped * 0.06 + lip * 0.02) * (0.35 + 0.65 * crown)
  const radius = Math.max(0, Math.min(1, (domeR + (stairR - domeR) * stepped) * outline + relief * (s > 0 ? 1 : 0.4)))
  const y = j === 0 ? -0.75 : t < 0 ? t * 3
    : Math.min(1, domeY + (stairY - domeY) * stepped
      + (mid * 0.022 + fine * 0.009 - joint * stepped * 0.035 - lip * 0.012) * crown * smoothstep(0, 0.1, s))
  return {
    // The crown stands toward the brink of the plucked face, so the back is long and the face steep.
    x: ax * radius, y, z: az * radius + s * 0.16 * (1 - radius), tilt: 0,
    cavity: clamp01(0.99 - joint * stepped * 0.85 - heel * 0.4 - lip * 0.3 - Math.max(0, -t)),
  }
}

export const buildKnob = (lod: number): THREE.BufferGeometry => buildShell(lod, sculptKnob)

const RING = 16

/**
 * Seat a knob on its site: the plucked face turned downhill, the seat ring just under the lowest
 * ground round the footprint, and a crown a few metres over the ground at its middle. The uphill
 * side of the back therefore runs into the slope. A footprint whose downhill fall would show more
 * than a knob's worth of rock is drawn smaller round the same centre.
 */
export function seatKnob(sampler: HeightSampler, it: TerrainOutcropping): TerrainOutcropping {
  const h = (x: number, z: number) => sampler.heightAt(x, z)
  const reach = Math.min(it.sx, it.sz)
  const gx = (h(it.x + reach, it.z) - h(it.x - reach, it.z)) / (2 * reach)
  const gz = (h(it.x, it.z + reach) - h(it.x, it.z - reach)) / (2 * reach)
  const yaw = Math.hypot(gx, gz) > 0.03 ? Math.atan2(-gx, -gz) : it.yaw
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const centre = h(it.x, it.z)
  const crown = Math.max(2.4, Math.min(4.2, reach * 0.24))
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
  const MAX_SHOWN = 9
  if (centre + crown - foot.low > MAX_SHOWN) {
    scale = Math.max(0.45, Math.min(1, (MAX_SHOWN - crown) / Math.max(1e-3, centre - foot.low)))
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
 * Broken rock at the foot of each knob's plucked face: a few blocks the ice left, the wedges packed
 * against them and chips trailing downhill. The same stones and rules as the cliffs' talus
 * (graniteBoulders/talus.ts), so they share its draw; blocks are solid, wedges and chips are not.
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
    const seat = (px: number, pz: number, r: number): boolean => {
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
      const sy = r * ((block ? 0.86 : 0.66) + random() * 0.44)
      apron.push({
        x: px, y: ground - sy * 0.1, z: pz, radius, sx: r, sy, sz: r * (0.73 + random() * 0.31),
        pitch: Math.acos(Math.min(1, n.y)) * (0.4 + random() * 0.4),
        yaw: knob.yaw + (random() - 0.5) * 2.2,
        roll: (random() - 0.5) * 0.5, form: random() < 0.45 ? 6 : 7,
        kind: r < 0.41 ? 1 : 0, rank: block ? 0 : random() * 0.76, solid: block,
      })
      rolls.push(random())
      return true
    }
    // Along the foot of the face, a little out from it, on either side of its middle.
    const foot = knob.sz * 1.04
    const blocks = 2 + Math.floor(random() * 3)
    for (let i = 0; i < 18 && apron.length < blocks; i++) {
      const r = 0.7 + random() * 0.75
      const out2 = foot + r * 0.6 + random() * 2.2
      const across = (random() - 0.5) * knob.sx * 1.3
      seat(knob.x + dx * out2 + dz * across, knob.z + dz * out2 - dx * across, r)
    }
    const placed = apron.length
    for (let i = 0; i < placed * 9; i++) {
      const parent = apron[i % placed]
      const r = 0.12 + random() ** 2 * 0.5
      const a = random() * TAU
      const gap = (parent.sx + r) * (0.7 + random() * 0.9)
      const drift = random() * 1.6
      seat(parent.x + Math.sin(a) * gap + dx * drift, parent.z + Math.cos(a) * gap + dz * drift, r)
    }
    for (let i = 0; i < apron.length; i++) if (apron[i].solid || rolls[i] < share) out.push(apron[i])
  }
  return out
}
