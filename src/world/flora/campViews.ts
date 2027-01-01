import { MAX_ROOM_PLAYERS } from '../../../shared/protocol'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'
import { campArrivalSlots, MEET_CAMERA_BACK, meetCampApproach } from '../creatures/meet'
import type { WorldPlant } from '../creatures/plantClearance'
import { SEA_LEVEL } from '../terrain/generate'
import { GLACIAL_GROVE, glacialPlantStack, type PlacedGlacialPlant } from '../terrain/glacialFlora/glacialPlacement'
import { campPlantings, glacialFootprint, type CampPlanting } from '../terrain/glacialFlora/plantFootprints'
import { stacksClash } from '../terrain/plantSpace'
import type { HeightSampler } from '../terrain/sampler'
import { FESTIVE_CAMP_LAYOUT } from '../yetiCamp/celebration'
import { campClearing } from '../yetiCamp/life/site'

type Point = { x: number; z: number }

// Protect a crown's full horizontal spread, even if the camera could see
// underneath a high branch. A change of vehicle must not close the view.
function sightLines(site: YetiGathering, sampler: HeightSampler) {
  const { hearth: h, approach: a } = site, { size } = sampler.data
  const camp = { ...site, seated: true }, up = { x: 0, y: 1, z: 0 }
  const ground = {
    size, heightAt: (x: number, z: number) => sampler.heightAt(x, z),
    upAt: (x: number, z: number) => sampler.normalAt(x, z, up).y,
    liquidHeightAt: () => SEA_LEVEL, lavaAt: () => false,
  }
  const hero = meetCampApproach(camp, ground)
  const starts = campArrivalSlots(camp, ground, undefined, undefined, hero, MAX_ROOM_PLAYERS)
  const local = (p: Point) => ({ x: wrapDelta(h.x, p.x, size), z: wrapDelta(h.z, p.z, size) })
  const tents = [FESTIVE_CAMP_LAYOUT.leftTent, FESTIVE_CAMP_LAYOUT.rightTent]
  const targets = [local(h), ...site.seats.map(local), ...tents.map(({ x, z }) =>
    ({ x: x*a.z + z*a.x, z: z*a.z - x*a.x }))]
  const spread = Math.max(...targets.map(p => Math.hypot(p.x, p.z)))
  const lenses = starts.map(local).map(spot => {
    const k = 1 + MEET_CAMERA_BACK / Math.hypot(spot.x, spot.z)
    const ex = spot.x*k, ez = spot.z*k
    const rays = targets.map(({ x, z }) => {
      const dx = ex - x, dz = ez - z
      return { x, z, dx, dz, inv: 1 / (dx*dx + dz*dz) }
    })
    return { ex, ez, length: Math.hypot(ex, ez), rays }
  })
  return (x: number, z: number, r: number) => {
    for (const { ex, ez, length, rays } of lenses) {
      if (Math.abs(x*ez - z*ex) > (spread + r)*length || x*ex + z*ez < -(spread + r)*length) continue
      for (const line of rays) {
        const u = x - line.x, v = z - line.z
        const t = Math.max(0, Math.min(1, (u*line.dx + v*line.dz)*line.inv))
        if ((u - t*line.dx)**2 + (v - t*line.dz)**2 < r*r) return true
      }
    }
    return false
  }
}

function movePatches(site: YetiGathering, sampler: HeightSampler, plants: readonly WorldPlant[],
  move: NonNullable<CampPlanting['move']>, blocks: ReturnType<typeof sightLines>) {
  const { hearth: h } = site, { size } = sampler.data
  const nearby: (Point & { i: number; r: number })[] = []
  for (let i = 0; i < plants.length; i++) {
    const p = plants[i]
    const x = wrapDelta(h.x, p.x, size), z = wrapDelta(h.z, p.z, size)
    if (x*x + z*z < 150**2) nearby.push({ x, z, i, r: p.reach })
  }
  const gap = GLACIAL_GROVE.minRadius ** 2
  const moves = new Map<number, PlacedGlacialPlant>()
  const seen = new Set<number>()
  for (const root of nearby) {
    if (seen.has(root.i) || !blocks(root.x, root.z, root.r)) continue
    const patch = [root]
    seen.add(root.i)
    for (const p of patch) for (const q of nearby) {
      if (!seen.has(q.i) && (p.x-q.x)**2 + (p.z-q.z)**2 < gap) {
        seen.add(q.i)
        patch.push(q)
      }
    }
    // Keep the patch together. Start beside the lane on its own side
    // of camp and search progressively wider rings if the ground refuses it.
    const d = Math.hypot(root.x, root.z)
    const side = root.z*site.approach.x > root.x*site.approach.z ? 1 : -1
    const angle = Math.atan2(site.approach.z, site.approach.x) + side*Math.PI/2
    const others = nearby.filter(p => !patch.includes(p))
    search: for (let ring = 0; ring < 9; ring++) {
      const radius = Math.max(24, d) + ring*4
      for (let step = 0; step < 24; step++) {
        const turn = angle + Math.ceil(step/2) * (step%2 ? -side : side) * Math.PI/12
        const dx = radius*Math.cos(turn) - root.x, dz = radius*Math.sin(turn) - root.z
        if (patch.some(p => {
          const x = p.x + dx, z = p.z + dz
          return x*x + z*z < (16 + p.r)**2 || blocks(x, z, p.r) ||
            others.some(q => (x-q.x)**2 + (z-q.z)**2 < gap)
        })) continue
        const next: PlacedGlacialPlant[] = []
        for (const p of patch) {
          const plant = move(p.i, wrapCoord(h.x+p.x+dx, size), wrapCoord(h.z+p.z+dz, size))
          if (!plant) break
          next.push(plant)
        }
        if (next.length !== patch.length) continue
        // A gap between sight lines can still be in the buggy's path.
        // Keep the same clearance for leaves that the original site passed.
        if (!campClearing(size, next.map(glacialFootprint))(site)) continue
        const stacks = next.map(glacialPlantStack)
        if (stacks.some((s, i) => stacks.some((t, j) => j < i && stacksClash(s, t, size)))) continue
        patch.forEach((p, i) => {
          p.x += dx
          p.z += dz
          moves.set(p.i, next[i])
        })
        break search
      }
    }
  }
  return moves
}

// Repeat surveys use the original planting for site selection, then the
// settled plants for the walks. Release the placement grids after use.
export function* clearCampViews(site: YetiGathering, sampler: HeightSampler, plants: readonly WorldPlant[]) {
  const layout = campPlantings.get(plants[0])
  if (!layout || layout.plants.length !== plants.length) return false
  if (!layout.move) return !!layout.survey
  const blocks = sightLines(site, sampler)
  yield
  const moves = movePatches(site, sampler, plants, layout.move, blocks)
  layout.move = undefined
  if (!moves.size) return false
  const survey = plants.slice()
  layout.survey = survey
  for (const [i, p] of moves) {
    survey[i] = { ...plants[i] }
    Object.assign(layout.plants[i], p)
    Object.assign(plants[i], { x: p.x, z: p.z })
  }
  layout.changed?.()
  layout.changed = undefined
  return true
}
