/**
 * The glaciated Alpine range (#1009, terrain.alpineGeomorph 2).
 *
 * The owner, 24 December 2026, after driving Kanis Alpine: "Your tallest mountains are also way too
 * tall. Think more about how to generate a photorealistic alpine landscape." and "Your alpine
 * mountains are currently generally too steep everywhere."
 *
 * Measured that night on seeds 349433 and 894493 (tools/alpine-landform-stats.ts): the central horn
 * stood 695 m on a world 2 km across, and from 40 m up the ground averaged 64 to 67 degrees, with
 * 4% of it standable by a Buggy. Three quarters of the world was mountain, spent on needles.
 *
 * This mode keeps where the mountains are and rebuilds what they are: broad alps a Buggy can climb,
 * rock peaks standing on them at a summit height the owner can set, cirques and bedded ledges cut
 * into the rock, with the horn held to a multiple of the summits. It runs in the #807 pass's place, before roads, lakes, springs and the
 * forest, so everything after it is planned on the new ground.
 */
import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE, type TerrainSettings } from '../settings'
import { alpineGeomorph, GLACIATED } from './geomorph'

/** The glaciated range's named landforms, for whatever dresses or routes over them. */
export interface AlpineLandforms {
  /** Armchair hollows at the foot of the rock: a floor the Buggy can stand on, a headwall behind it. */
  cirques: { x: number; z: number; radius: number; floorY: number }[]
}

/** Clear ground round each arrival pad, metres: the same as the #807 pass. */
const PAD_CLEAR = 60

/**
 * The horn's built height over its recipe height setting: its crown stands this much taller than
 * the number it is given (measured: 681 m over the pad from a setting of 600).
 */
const HORN_CROWN = 1.135

type RangeSettings = Pick<TerrainSettings, 'kind' | 'alpineRevision' | 'alpineGeomorph' | 'alpineSummit' | 'alpineHorn' | 'alpineRock'>

/** Whether this world's mountains are the glaciated range. */
export function glaciatedRange(s: RangeSettings): boolean {
  return s.kind === KIND_ALPINE && alpineRevision(s) >= 2 && s.alpineGeomorph === 2
}

const summitOf = (s: RangeSettings) => s.alpineSummit ?? 170

/** The horn's height setting that stands it at its multiple of the range's summits. */
export function hornHeightFor(s: RangeSettings): number {
  return summitOf(s) * (s.alpineHorn ?? 1.5) / HORN_CROWN
}

/** The pass's tuning for a world's settings: summit height, and how much of the range is rock. */
export function glaciatedTuning(s: RangeSettings) {
  const rock = Math.min(1, Math.max(0, s.alpineRock ?? 0.5))
  return {
    ...GLACIATED,
    summit: summitOf(s),
    // More rock: a peak's rock begins lower on the crag field, and more of its foot is cut into cirques.
    peakFoot: 0.36 - 0.26 * rock,
    cirque: 0.25 + 0.65 * rock,
  }
}

export const alpineGlaciatedPass: TerrainPass = {
  name: 'alpineGlaciated',
  run(data) {
    const s = data.settings
    if (!glaciatedRange(s)) return
    const { volcano } = data.layout
    // The horn has its own climbing road and ring, planned on its own shape: it is lowered by its
    // height setting (generate.ts terrainGenerationSettings), not carved here.
    const keep = [{ x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 }]
    const made = alpineGeomorph(data, { seed: data.seed, pads: data.layout.spawns, padClear: PAD_CLEAR, keep, timings: data.timings }, glaciatedTuning(s))
    if (!made) return
    // What was built, for the passes and lanes that dress it: each cirque with its floor as the
    // finished ground has it.
    const half = data.size / 2, last = data.resolution - 1
    data.alpineLandforms = {
      cirques: made.cirques.map(c => {
        const i = Math.min(last, Math.max(0, Math.round((c.x + half) / data.cell))), j = Math.min(last, Math.max(0, Math.round((c.z + half) / data.cell)))
        return { x: c.x, z: c.z, radius: c.radius, floorY: data.heights[j * data.resolution + i] }
      }),
    }
  },
}
