/**
 * The frozen lip of a Glacial spring (#819, the owner: every cave its own place). The seep over the door has
 * been freezing for as long as it has run: icicles along the drip line of the overhang, longest where most
 * water comes out, and at the sides, where nobody drives, seeps frozen from rock to floor.
 */
import { springDrips, springHoldAt } from '../caves/springBrow'
import { fbm, rng, subSeed } from '../noise'
import type { HeightSampler } from '../sampler'
import { type PlacedGlacialPlant, isGlacialWorld } from './glacialPlacement'

/** Half the way in, and what hangs over it stays this high over the floor: every vehicle passes under. */
const LANE = 5, LANE_HIGH = 6.2
/** A frozen seep is a row grown together. Fewer than this and it is posts. */
const SEEP_LEAST = 6

export function planSpringIce({ data }: HeightSampler): PlacedGlacialPlant[] {
  const ice: PlacedGlacialPlant[] = []
  if (!isGlacialWorld(data)) return ice
  for (const c of data.caverns ?? []) {
    const m = c.mouths?.[0]
    if (!c.solved || !m) continue
    const seed = subSeed(c.seed, 8061), rand = rng(seed), drips = springDrips(data, c)
    const hang = (to: PlacedGlacialPlant[], x: number, z: number, side: number, longest: number) => {
      const girth = 0.5 + 0.3 * Math.sqrt(longest), root = springHoldAt(data, c, x, z, 0.45 * girth)
      if (!root) return
      const length = Math.min(Math.abs(side) < LANE + 0.5 ? root.drop - LANE_HIGH : root.drop * 0.8, longest)
      if (length < 0.35) return
      to.push({ x, y: root.y + root.sink, z, yaw: rand() * Math.PI * 2, girth, height: length + root.sink, tint: 0.86 + 0.16 * rand(), kind: 'icicles' })
    }
    // Two or three frozen seeps a mouth, each on its own wettest place clear of the way in.
    let last = -Infinity
    // A second time along, taking the first place there is, for a mouth that chance left without one.
    for (const chance of [0.3, 1]) for (const p of last === -Infinity ? drips : []) {
      if (Math.abs(p.side) < LANE + 1.4 || p.drop < 1.8 || p.side - last < 5 || rand() > chance) continue
      const wide = 1 + 1.6 * rand(), seep: PlacedGlacialPlant[] = []
      let pipes = 0
      for (let along = -wide; along <= wide; along += 0.13 + 0.16 * rand()) {
        const side = p.side + along
        if (Math.abs(side) < LANE + 0.6) continue
        // A row follows its own drip line, a little ragged, thickest in the middle of the seep.
        const on = drips.find(q => Math.abs(q.side - side) < 0.25 && Math.abs(q.out - p.out) < 1.8)
        if (!on) continue
        const heart = 1 - (along / wide) ** 2, off = 0.4 * (rand() - 0.5), slip = side - on.side
        const x = on.x + m.outX * off + m.outZ * slip, z = on.z + m.outZ * off - m.outX * slip
        const girth = 0.09 + (0.07 + 0.15 * rand()) * heart, root = springHoldAt(data, c, x, z, 0.3)
        if (!root) continue
        if (rand() < 0.25 + 0.3 * (1 - heart)) { hang(seep, x, z, side, root.drop * (0.3 + 0.45 * rand())); continue }
        seep.push({ x, y: root.y + root.sink, z, yaw: rand() * Math.PI * 2, girth, height: root.drop + root.sink + 0.15, tint: 0.84 + 0.2 * rand(), kind: 'icefall' })
        pipes++
      }
      if (pipes < SEEP_LEAST) continue
      last = p.side
      ice.push(...seep)
    }
    for (const p of drips) {
      const wet = fbm(p.side * 0.21 + 3.1, 0.5, seed, 2)
      for (let k = 0; k < 2; k++) {
        if (rand() > 0.62 + wet) continue
        const off = (rand() - 0.5) * 0.45, along = (rand() - 0.5) * 0.45
        hang(ice, p.x + m.outX * off + m.outZ * along, p.z + m.outZ * off - m.outX * along, p.side + along, (0.4 + 3.2 * rand() ** 2.2) * (0.7 + Math.max(0, wet) * 2))
      }
    }
  }
  return ice
}
