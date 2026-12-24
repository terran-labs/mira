import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE } from '../settings'
import { alpineGeomorph } from './geomorph'
import { carveGraniteShelves, ROAD_ENVELOPE } from './shelves'
import { alpineRoadClearance } from '../alpineLandform'

/** Clear ground round each arrival pad, metres: the pad and its flat. The shape pass already keeps crags 70 to 150 m off it. */
const PAD_CLEAR = 60

/** Runs straight after the shape pass, so roads, lakes and the forest are planned on the carved ground. */
export const alpineGeomorphPass: TerrainPass = {
  name: 'alpineGeomorph',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || s.alpineGeomorph !== 1) return
    const { volcano } = data.layout
    // The central horn is designed with its own climbing road and ring: leave it as it stands.
    const keep = [{ x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 }]
    alpineGeomorph(data, { seed: data.seed, pads: data.layout.spawns, padClear: PAD_CLEAR, keep, timings: data.timings })
  },
}

/** Clear ground round each arrival pad for the shelves, metres: the pad's flat and its first approach. */
const SHELF_PAD_CLEAR = 90

/**
 * Granite shelves (#820), after the roads are laid (shelves keep off them, approaches may end on
 * them) and before lakes, caves and the forest, which are planned on the carved ground. Fresh Alpine worlds only (terrain.alpineShelves, stamped at
 * creation), so a saved world keeps its ground.
 */
export const graniteShelvesPass: TerrainPass = {
  name: 'graniteShelves',
  run(data) {
    const s = data.settings
    if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || s.alpineShelves !== 1) return
    const { volcano } = data.layout
    const keep = [
      { x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 },
      ...data.layout.spawns.map(p => ({ x: p.x, z: p.z, radius: SHELF_PAD_CLEAR })),
    ]
    // True distance to every road out to 40 m: data.roadDist reads a sentinel past 21.5 m.
    const n = data.resolution
    const roadClear = alpineRoadClearance(data, { firstX: 1, lastX: n - 2, firstZ: 1, lastZ: n - 2 }, ROAD_ENVELOPE + 16)
    const { shelves, clear } = carveGraniteShelves(data, { seed: data.seed, keep, roadClear, pads: data.layout.spawns, timings: data.timings })
    data.graniteShelves = shelves
    data.graniteShelfClear = clear
  },
}
