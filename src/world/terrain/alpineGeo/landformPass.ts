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
 * This mode keeps where the mountains are and rebuilds what they are: broad massifs at a summit
 * height the owner can set, river valleys, then two ice ages (glaciate.ts), with the horn held to a
 * multiple of the summits. It runs in the #807 pass's place, before roads, lakes, springs and the
 * forest, so everything after it is planned on the new ground.
 */
import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE, type TerrainSettings } from '../settings'
import { alpineGeomorph, GLACIATED } from './geomorph'

/** Clear ground round each arrival pad, metres: the same as the #807 pass. */
const PAD_CLEAR = 60

/**
 * The horn's built height over its recipe height setting: its crown stands this much taller than
 * the number it is given (measured: 681 m over the pad from a setting of 600).
 */
const HORN_CROWN = 1.135

type RangeSettings = Pick<TerrainSettings, 'kind' | 'alpineRevision' | 'alpineGeomorph' | 'alpineSummit' | 'alpineHorn' | 'alpineIce'>

/** Whether this world's mountains are the glaciated range. */
export function glaciatedRange(s: RangeSettings): boolean {
  return s.kind === KIND_ALPINE && alpineRevision(s) >= 2 && s.alpineGeomorph === 2
}

const summitOf = (s: RangeSettings) => s.alpineSummit ?? 170

/** The horn's height setting that stands it at its multiple of the range's summits. */
export function hornHeightFor(s: RangeSettings): number {
  return summitOf(s) * (s.alpineHorn ?? 1.5) / HORN_CROWN
}

/** The pass's tuning for a world's settings: summit height, and how hard the ice has worked. */
export function glaciatedTuning(s: RangeSettings) {
  const ice = Math.min(1, Math.max(0, s.alpineIce ?? 0.6))
  return {
    ...GLACIATED,
    summit: summitOf(s),
    // More ice: a lower equilibrium line, thicker glaciers, more wear and a wider flood of the valley.
    // Valley glaciers, not an ice cap: ice thin beside the relief it flows through, so it wears
    // its own valley and leaves the ridges between standing.
    iceLine: 0.62 - 0.3 * ice,
    iceThickness: summitOf(s) * (0.1 + 0.12 * ice),
    iceCatchment: 24000,
    // Low melt: at this world's size a glacier must outlive a short run below the line to reach its valley.
    iceMelt: 0.35,
    iceWear: 8 * ice,
    iceSteps: ice > 0 ? 10 : 0,
    iceReach: 4 + Math.round(4 * ice),
    // More ice: more of the shoulder's head is cut into cirques, and wider ones.
    cirque: ice,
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
    alpineGeomorph(data, { seed: data.seed, pads: data.layout.spawns, padClear: PAD_CLEAR, keep, timings: data.timings }, glaciatedTuning(s))
  },
}
