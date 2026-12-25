/**
 * What grows over a Tropic spring (#819, the owner: every cave its own place): roots that have found the
 * water hang from the brow in curtains, vines trail among them, and ferns crowd the ledge over the door and
 * the wet ground beside it. Every plant hangs from rock that is there and leaves the way in clear.
 */
import { SPAWN_BLEND_RADIUS, type TerrainData } from '../generate'
import { springBrow, springDrips, springFooting, springHoldAt, springRoofAt } from '../caves/springBrow'
import { fbm, rng, subSeed } from '../noise'
import { HeightSampler } from '../sampler'
import { distanceToPolyline } from '../raster'
import { sampleGrid } from '../surface'
import { wrapDelta } from '../../../../shared/wrap'

export type SpringPlantKind = 'spring-roots' | 'spring-vine' | 'brow-fern' | 'sunscroll'
export interface SpringPlant {
  x: number
  y: number
  z: number
  yaw: number
  scale: number
  /** Height over width: how far a root reaches down. */
  tall: number
  tint: number
  variant: number
  kind: SpringPlantKind
  /** The way it leans, as the ground's normal there. Straight up for what hangs. */
  lean: { x: number; y: number; z: number }
}
/** Species numbers (tropicSpecies.ts). */
export const SPRING_ROOTS = 4, SPRING_VINE = 5, BROW_FERN = 6
/** How long a curtain of roots is at a scale of 1, metres (tropicSpecies.ts). */
export const ROOT_LENGTH = 4.1
/** Half the way in, and what hangs over it stays this high over the floor: every vehicle passes under. */
const LANE = 5, LANE_HIGH = 6.2

export function buildSpringGarden(data: TerrainData): SpringPlant[] {
  const plants: SpringPlant[] = [], up = { x: 0, y: 1, z: 0 }
  if (!data.caverns?.some(c => c.solved)) return plants
  const ground = new HeightSampler(data), hill = (x: number, z: number) => ground.heightAt(x, z)
  for (const c of data.caverns ?? []) {
    const m = c.mouths?.[0], s = c.solved
    if (!s || !m) continue
    const seed = subSeed(c.seed, 8060), rand = rng(seed)
    const put = (kind: SpringPlantKind, variant: number, x: number, y: number, z: number, scale: number, tall = 1, lean = up) =>
      plants.push({ x, y, z, yaw: rand() * Math.PI * 2, scale, tall, tint: (kind === 'sunscroll' ? 0.88 : 0.62) + 0.3 * rand(), variant, kind, lean })
    const normal = (x: number, z: number) => {
      const dx = hill(x - 0.7, z) - hill(x + 0.7, z), dz = hill(x, z - 0.7) - hill(x, z + 0.7), l = Math.sqrt(dx * dx + dz * dz + 1.96)
      return { x: dx / l, y: 1.4 / l, z: dz / l }
    }
    const brow = springBrow(data, c)
    // Two to four thick places along the brow, nothing between them: a curtain drawn back, never a fringe.
    const thick = (side: number) => fbm(side * 0.16 + 7.3, 0.5, seed, 2) + 0.35 * Math.min(1, Math.abs(side) / Math.max(4, m.half)) ** 2
    // Roots come out where the water does, along the low edges of the overhang. Out of its sloping face they
    // looked like posts sawn off against the rock.
    for (const p of springDrips(data, c)) {
      const much = thick(p.side)
      for (let k = 0; k < 2; k++) {
        if (rand() > 0.24 + much * 1.05) continue
        const off = (rand() - 0.5) * 0.5, along = (rand() - 0.5) * 0.45
        const x = p.x + m.outX * off + m.outZ * along, z = p.z + m.outZ * off - m.outX * along
        const roof = springHoldAt(data, c, x, z, 0.35)
        if (!roof) continue
        const free = Math.abs(p.side + along) < LANE ? roof.drop - LANE_HIGH : roof.drop * 0.94
        const length = Math.min(free, 1.3 + 6 * rand() ** 1.5 * (0.6 + much))
        if (length < 0.9) continue
        // A short one is a small one, not a long one pressed flat.
        const vine = rand() < 0.36, scale = Math.min(1.25, Math.max(0.3, length / ROOT_LENGTH)) * (0.8 + 0.3 * rand()), whole = length + roof.sink
        put(vine ? 'spring-vine' : 'spring-roots', vine ? SPRING_VINE : SPRING_ROOTS, x, roof.y + roof.sink, z, scale, whole / (ROOT_LENGTH * scale))
        // A small fern holds to the same wet seam and hides where the roots leave the rock.
        if (!vine && rand() < 0.6) put('brow-fern', BROW_FERN, x + m.outX * 0.2, roof.y + 0.12, z + m.outZ * 0.2, 0.22 + 0.2 * rand(), 1, { x: m.outX * 0.8, y: 0.6, z: m.outZ * 0.8 })
      }
    }
    for (const p of brow) {
      const much = thick(p.side)
      // Ferns on the ledge above, thickest over the curtains.
      for (let k = 0; k < 2; k++) {
        if (rand() > 0.12 + much * 1.3) continue
        const back = 0.2 + 3.4 * rand() ** 1.6, along = (rand() - 0.5) * 1.2
        const x = p.x - m.outX * back + m.outZ * along, z = p.z - m.outZ * back - m.outX * along
        const scale = 0.3 + 1.05 * rand() ** 2.2, stand = springFooting(data, c, x, z, 0.3)
        if (stand) put('brow-fern', BROW_FERN, x, stand.y - 0.08, z, scale, 1, normal(x, z))
      }
    }
    // The wet ground on both sides of the door, out of the water and the way in.
    const rivers = data.lava.rivers.filter(r => distanceToPolyline(r.points, false, m.x, m.z) < 40)
    const open = (x: number, y: number, z: number, room: number) => {
      if (y < s.water + 0.3 || y > s.water + 16 || sampleGrid(data, data.roadDist, x, z) < 10) return false
      if (springRoofAt(data, c, x, z)) return false
      if (rivers.some(r => distanceToPolyline(r.points, false, x, z) < r.width * 0.5 + room)) return false
      return !data.layout.spawns.some(p => Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < SPAWN_BLEND_RADIUS + 6)
    }
    let trees = 0
    for (let i = 0; i < 90; i++) {
      const hand = rand() < 0.5 ? -1 : 1, tree = i % 9 === 0 && trees < 4
      const side = hand * (LANE + 1 + (m.half + (tree ? 9 : 6)) * rand()), out = (tree ? 2 : -1) + 14 * rand()
      const x = m.x + m.outX * out + m.outZ * side, z = m.z + m.outZ * out - m.outX * side
      // On the ground as the water has left it, and on a slope with the whole foot in it.
      const stand = springFooting(data, c, x, z, tree ? 0.6 : 0.3)
      if (!stand || !open(x, stand.foot, z, tree ? 2.4 : 0.5)) continue
      const n = normal(x, z)
      if (tree ? n.y < 0.74 : n.y < 0.42) continue
      if (tree) { trees++; put('sunscroll', 0, x, stand.foot - 0.12, z, 0.42 + 0.4 * rand()) }
      else put('brow-fern', BROW_FERN, x, stand.y - 0.06, z, 0.3 + 1.1 * rand() ** 2, 1, n)
    }
  }
  return plants
}
