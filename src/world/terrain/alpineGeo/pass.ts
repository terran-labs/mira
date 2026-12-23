import type { TerrainPass } from '../generate'
import { alpineRevision, KIND_ALPINE } from '../settings'
import { alpineGeomorph } from './geomorph'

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
