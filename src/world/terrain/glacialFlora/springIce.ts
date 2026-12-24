/**
 * The frozen lip of a Glacial spring (#819, the owner: every cave its own place). The seep over the door has
 * been freezing for as long as it has run: icicles in ranks along the brow, longest where most water comes
 * out, and at the sides, where nobody drives, curtains of ice down to the floor.
 */
import { springBrow, springRoofAt } from '../caves/springBrow'
import { fbm, rng, subSeed } from '../noise'
import type { HeightSampler } from '../sampler'
import { type PlacedGlacialPlant, isGlacialWorld } from './glacialPlacement'

/** Half the way in, and what hangs over it stays this high over the floor: every vehicle passes under. */
const LANE = 5, LANE_HIGH = 6.2

export function planSpringIce({ data }: HeightSampler): PlacedGlacialPlant[] {
  const ice: PlacedGlacialPlant[] = []
  if (!isGlacialWorld(data)) return ice
  for (const c of data.caverns ?? []) {
    const m = c.mouths?.[0]
    if (!c.solved || !m) continue
    const seed = subSeed(c.seed, 8061), rand = rng(seed), face = Math.atan2(m.outX, m.outZ)
    let fell = -Infinity
    for (const p of springBrow(data, c, 0.45)) {
      const wet = fbm(p.side * 0.21 + 3.1, 0.5, seed, 2), room = Math.abs(p.side) - LANE
      // Curtains first: two to four at a mouth, well apart, each on its own wettest place.
      if (room > 0.8 && p.drop > 1.6 && p.side - fell > 3.4 && wet > -0.08 && rand() < 0.3) {
        fell = p.side
        const back = 0.5 + 0.7 * rand(), x = p.x - m.outX * back, z = p.z - m.outZ * back, roof = springRoofAt(data, c, x, z)
        if (roof) ice.push({ x, y: roof.y + 0.15, z, yaw: face + 0.5 * (rand() - 0.5), girth: 0.9 + 0.7 * rand(), height: roof.drop + 0.4, tint: 0.92 + 0.12 * rand(), kind: 'icefall' })
      }
      for (let k = 0; k < 2; k++) {
        if (rand() > 0.62 + wet) continue
        const back = 0.1 + 0.9 * rand() ** 2, along = (rand() - 0.5) * 0.45
        const x = p.x - m.outX * back + m.outZ * along, z = p.z - m.outZ * back - m.outX * along, roof = springRoofAt(data, c, x, z)
        if (!roof) continue
        const free = Math.abs(p.side + along) < LANE ? roof.drop - LANE_HIGH : roof.drop * 0.85
        const length = Math.min(free, (0.35 + 3.4 * rand() ** 2.2) * (0.7 + Math.max(0, wet) * 2))
        if (length < 0.25) continue
        ice.push({ x, y: roof.y + 0.06, z, yaw: rand() * Math.PI * 2, girth: 0.55 + 0.4 * Math.sqrt(length), height: length, tint: 0.9 + 0.14 * rand(), kind: 'icicles' })
      }
    }
  }
  return ice
}
