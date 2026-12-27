import { alpineRevision, KIND_ALPINE } from '../settings'
import { slicedPass } from '../slicedPass'
import { alpineGeomorphSteps } from './geomorph'

/** Clear ground round each arrival pad, metres: the pad and its flat. The shape pass already keeps crags 70 to 150 m off it. */
const PAD_CLEAR = 60

/** Runs straight after the shape pass, so roads, lakes and the forest are planned on the carved ground. */
export const alpineGeomorphPass = slicedPass('alpineGeomorph', function* (data) {
  const s = data.settings
  if (s.kind !== KIND_ALPINE || alpineRevision(s) < 2 || s.alpineGeomorph !== 1) return
  const { volcano } = data.layout
  // The central horn is designed with its own climbing road and ring: leave it as it stands.
  const keep = [{ x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 }]
  yield* alpineGeomorphSteps(data, { seed: data.seed, pads: data.layout.spawns, padClear: PAD_CLEAR, keep, timings: data.timings })
})
