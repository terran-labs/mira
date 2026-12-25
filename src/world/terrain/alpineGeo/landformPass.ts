/**
 * The glaciated Alpine range (#1009): the mountains of every Alpine world of revision 2 or later.
 *
 * The owner, 24 December 2026, after driving Kanis Alpine: "Your tallest mountains are also way too
 * tall. Think more about how to generate a photorealistic alpine landscape." and "Your alpine
 * mountains are currently generally too steep everywhere."
 *
 * Measured that night on seeds 349433 and 894493 (tools/alpine-landform-stats.ts): the central horn
 * stood 695 m on a world 2 km across, and from 40 m up the ground averaged 64 to 67 degrees, with
 * 4% of it standable by a Buggy. Three quarters of the world was mountain, spent on needles.
 *
 * This pass keeps where the mountains are and rebuilds what they are: broad alps a Buggy can climb,
 * rock peaks standing on them at a summit height the owner can set, cirques and bedded ledges cut
 * into the rock, with the horn held to a multiple of the summits. It took the place of the #807 pass for every
 * world, and runs before roads, lakes, springs and the forest, so everything after it is planned on
 * its ground.
 */
import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE, type TerrainSettings } from '../settings'
import { alpineGeomorph, GLACIATED } from './geomorph'

/** The glaciated range's named landforms, for whatever dresses or routes over them. */
export interface AlpineLandforms {
  /** Armchair hollows at the foot of the rock: a floor the Buggy can stand on, a headwall behind it. */
  cirques: { x: number; z: number; radius: number; floorY: number }[]
  /**
   * The height the elevation zones are measured against (elevationZones.ts zoneTop), metres. Above
   * the real summits on purpose: forest on the lower alps, meadow on the upper, bare rock above
   * them and snow only on the highest third of the peaks.
   */
  zoneTop: number
  /** The ground as the range left it, before roads: read and dropped by the road banks pass (roadBanks.ts). */
  ground?: Float32Array
  /**
   * The side valleys through the trough wall, the ways a Buggy climbs onto the shelves: where each
   * leaves the open ground (world metres), the unit direction it runs into the massif, its length,
   * and how far to either side of that line its floor is open before the walls close in.
   */
  sideValleys: { x: number; z: number; ux: number; uz: number; length: number; halfWidth: number }[]
  /**
   * The trough wall as drawn: its height in metres at each cell on its face or lip, 0 elsewhere, on
   * a square lattice of n cells a side across the world (wrapping), row by row from -size / 2.
   */
  wall: { n: number; high: Float32Array }
  /**
   * Room beside the mountains: metres from each cell of open ground to the nearest mountain's foot
   * (0 inside a mountain, 255 at most), on the same lattice as `wall`. A lake keeps a shore by it.
   */
  shore: { n: number; room: Uint8Array }
}

/**
 * The zones' reference height over the valley floor, as a multiple of the summit height setting.
 * With the bands' fixed shares (ZONE_BANDS: tree limit 0.37, snow 0.42) and summits that stand about
 * 1.1 times the setting, this puts the tree limit near 0.6 of a summit and the snow line near 0.7.
 */
const ZONE_REACH = 1.75
/** The same snow line for everything that reads terrain.snowLine against the layout's summit. */
const SNOW_SHARE = 0.42

/** Clear ground round each arrival pad, metres: the pad and its flat. The shape pass already keeps crags 70 to 150 m off it. */
const PAD_CLEAR = 60

/**
 * The horn's built height over its recipe height setting: its crown stands this much taller than
 * the number it is given (measured: 681 m over the pad from a setting of 600).
 */
const HORN_CROWN = 1.135

type RangeSettings = Pick<TerrainSettings, 'kind' | 'alpineRevision' | 'alpineSummit' | 'alpineHorn' | 'alpineRock'>

/** Whether this world's mountains are the glaciated range. */
export function glaciatedRange(s: RangeSettings): boolean {
  return s.kind === KIND_ALPINE && alpineRevision(s) >= 2
}

const summitOf = (s: RangeSettings) => s.alpineSummit ?? 200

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
    // More rock: the faces begin further out on the massif, and more of their foot is cut into cirques.
    // (At half the massif's width in grass, measured from the air and from the arrival pad, the
    // range was a green plain with a few horns stood on it. A quarter is a range with shelves.)
    alpShare: 0.5 - 0.2 * rock,
    cirque: 0.25 + 0.65 * rock,
    // And the valley's walls stand taller: 70 to 130 m. Under about 95 m a wall 150 m off is hidden
    // by the trees round the pad, on the planet the game draws.
    trough: 70 + 60 * rock,
  }
}

/** The glaciated range's pass. `over` replaces tuning values by name: the laboratory tools pass it
 * so that a trial setting runs the whole pass, with everything it hands the later passes. */
export const alpineGlaciatedPassWith = (over: Partial<ReturnType<typeof glaciatedTuning>> = {}): TerrainPass => ({
  name: 'alpineGlaciated',
  run(data) {
    const s = data.settings
    if (!glaciatedRange(s)) return
    const { volcano } = data.layout
    // The horn has its own climbing road and ring, planned on its own shape: it is lowered by its
    // height setting (generate.ts terrainGenerationSettings), not carved here.
    const keep = [{ x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 }]
    const made = alpineGeomorph(data, { seed: data.seed, pads: data.layout.spawns, padClear: PAD_CLEAR, keep, timings: data.timings }, { ...glaciatedTuning(s), ...over })
    if (!made) return
    // What was built, for the passes and lanes that dress it: each cirque with its floor as the
    // finished ground has it.
    const half = data.size / 2, last = data.resolution - 1
    const pad = data.layout.spawns[0]
    const padI = Math.min(last, Math.max(0, Math.round((pad.x + half) / data.cell))), padJ = Math.min(last, Math.max(0, Math.round((pad.z + half) / data.cell)))
    const zoneTop = data.heights[padJ * data.resolution + padI] + summitOf(s) * ZONE_REACH
    // The map, the boulders, cold water and the ice read the snow line as a share of the layout's
    // summit, which on this range is the horn's setting and not the scale of the mountains: restate
    // it so they agree with the zones. A world with no snow (2) keeps none.
    if (s.snowLine < 2 && data.layout.summitHeight > 1) data.settings = { ...s, snowLine: Math.min(1.95, zoneTop * SNOW_SHARE / data.layout.summitHeight) }
    data.alpineLandforms = {
      zoneTop,
      ground: Float32Array.from(data.heights),
      sideValleys: made.sideValleys,
      wall: { n: made.fineN, high: made.wallHigh },
      shore: { n: made.fineN, room: made.shoreRoom },
      cirques: made.cirques.map(c => {
        const i = Math.min(last, Math.max(0, Math.round((c.x + half) / data.cell))), j = Math.min(last, Math.max(0, Math.round((c.z + half) / data.cell)))
        return { x: c.x, z: c.z, radius: c.radius, floorY: data.heights[j * data.resolution + i] }
      }),
    }
  },
})

export const alpineGlaciatedPass: TerrainPass = alpineGlaciatedPassWith()
