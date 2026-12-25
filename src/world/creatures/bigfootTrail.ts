/** A crossing a driver can actually see. Choose an existing tree at the
 * edge of a clearing. The walker passes behind it, never through it. */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { GOAT_ASIDE_WALK, toQuarters } from '../../../shared/creatureEvents'
import { cyclePhaseFromSolarHour, effectiveDayLength } from '../sky/dayCycle'
import { hourWhere } from '../sky/hourWhere'
import { sunDayEpoch, sunTimeOfDay } from '../sky/skyParams'
import { forestOccupancy, SPECIES, TREE_STRIDE } from '../terrain/forest'
import { freshwaterLakesOf } from '../terrain/forestLayout'
import { lavaSurfaceAt } from '../terrain/lava'
import { hash2 } from '../terrain/noise'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { SceneryOccupancy, type Footprint } from '../terrain/sceneryOccupancy'
import { at, type Habitat, type Point, type Site } from './alpineBig/habitat'
import { bigfootSpecies, bigfootWalk } from './bigfoot'
import { creatureOrigin, planAside } from './makeWay'
import { buildGrid, turnOnSpot, type CreatureGroup, type CreatureWorld } from './plan'

const slope = .29

function groundAt({ data, sampler, clear }: Habitat): CreatureWorld {
  const { seed, size, cell, resolution, layout } = data
  const lakes = freshwaterLakesOf(data)
  const trees = forestOccupancy(data)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const index = (v: number) => Math.round((v + size * .5) / cell)
  return {
    seed, ground, water: -Infinity,
    clear(x, z, r) {
      x = wrapCoord(x, size)
      z = wrapCoord(z, size)
      if (clear ? !clear(x, z, r) : trees.overlaps(x, z, r)) return false
      if (!(data.roadDist[index(z)*resolution + index(x)] > ROAD_FLAT_HALF + cell*.71 + r)) return false
      const height = ground(x, z)
      if (!(height > lavaSurfaceAt(data.lava, x, z, -Infinity))) return false
      const near = (p: Point, radius: number) =>
        wrapDelta(x, p.x, size)**2 + wrapDelta(z, p.z, size)**2 < (radius + r)**2
      for (const lake of lakes) if (height < lake.elevation + .15 && near(lake, lake.radius)) return false
      for (const pad of layout.spawns) if (near(pad, 26)) return false
      for (const base of data.spaceBases ?? [])
        if (near(base, Math.max(base.footprintRadius, base.plinthRadius, base.gradeRadius ?? 0))) return false
      return true
    },
  }
}

function clearing(world: CreatureWorld, line: Site, length: number, parking: Point) {
  const { ground, clear } = world
  if (!clear?.(parking.x, parking.z, 4)) return false
  const eye = ground(parking.x, parking.z) + 2
  const width = bigfootSpecies().radius
  // Check both feet along the whole crossing, including the two planted turns.
  for (let step = 0; step <= Math.ceil(length * 2); step++) {
    const d = Math.min(length, step * .5)
    const { x, z } = at(line, d)
    if (!clear(x, z, width + .26)) return false
    const gx = ground(x + .5, z) - ground(x - .5, z)
    const gz = ground(x, z + .5) - ground(x, z - .5)
    if (!(gx*gx + gz*gz < slope*slope)) return false
    if (d === 3.5 || d === 6 || d === 9) {
      // Look from the parked vehicle at the chest before the tree cuts
      // across the view. A low ridge can hide the walker as well as a fir.
      const chest = ground(x, z) + 1.45
      for (let j = 0; j < 16; j++) {
        const t = j/16, u = x + (parking.x - x)*t, v = z + (parking.z - z)*t
        if (!clear(u, v, 1.35) || ground(u, v) > chest + (eye - chest)*t - .55) return false
      }
    }
  }
  return true
}

// The first and last trees hide the walker at rest. A third tree crosses
// the driver's sightline while the walker is still in full stride.
const span = 22
const setback = 9, depth = 3.6, along = 4
const projection = (setback + depth) / setback
const maxTrees = 384

/** Number of candidate trunks examined, for the Alpine placement report. */
export function forestEdge(ctx: Habitat, report?: { tried: number }) {
  const { trees, seed, size } = ctx.data
  if (report) report.tried = 0
  // Only standing trunks can screen the walker. The ordinary ground check
  // below still avoids every planned tree, even one culled by a cliff.
  const forest = new SceneryOccupancy(size)
  const trunks: Footprint[] = []
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    const kind = trees[i + 4], radius = trees[i + 3]
    if (kind !== SPECIES.alpineFir && kind !== SPECIES.alpineHemlock && kind !== SPECIES.conifer) continue
    if (radius < .72) continue
    const trunk = { x: trees[i], z: trees[i + 2], radius, clearance: span, category: 'tree' }
    forest.register(trunk)
    trunks.push(trunk)
  }
  if (!trunks.length) return
  const world = groundAt(ctx)
  const first = hash2(1099, 0, seed) % trunks.length
  const count = Math.min(maxTrees, trunks.length)
  // Spread the budget over the whole forest, even if the first grove is steep.
  for (let n = 0; n < count; n++) {
    if (report) report.tried++
    const a = trunks[(first + Math.floor(n * trunks.length / count)) % trunks.length]
    const nearby = forest.candidates(a.x, a.z)
    for (const b of nearby) {
      const x = b.x - a.x, z = b.z - a.z, d2 = x*x + z*z
      if (d2 < 14*14 || d2 > span*span) continue
      const d = Math.sqrt(d2), dx = x / d, dz = z / d
      // Project both trunks from the driver's eye onto a parallel path
      // behind them. This keeps each body centred on its cover at noon.
      const length = d * projection
      const tree = nearby.find(c => {
        const u = c.x - a.x, v = c.z - a.z
        const side = v*dx - u*dz
        if (side < c.radius + 1 - depth || side > setback - 4) return false
        const crossing = along*projection + (u*dx + v*dz - along)*(setback + depth)/(setback - side)
        return crossing >= 13 && crossing <= length - 4
      })
      if (!tree) continue
      const axis = { x: a.x, z: a.z, dx, dz }
      const parking = at(axis, along, setback)
      const from = at(axis, along * (1 - projection), -depth)
      const line = { ...from, dx, dz }
      if (!clearing(world, line, length, parking)) continue
      // Where the slope allows, take one more step into the wood. Keep
      // the same two sightlines while bringing the next tree within reach
      // of a single ordinary trip. Recheck every footfall on the new line.
      const end = at(line, length)
      const ray = Math.hypot(end.x-parking.x, end.z-parking.z)
      const stride = bigfootSpecies().walk.stride
      const x1 = end.x + stride*(end.x-parking.x)/ray, z1 = end.z + stride*(end.z-parking.z)/ray
      const farther = Math.hypot(x1-from.x,z1-from.z)
      const path = { ...from, dx: (x1-from.x)/farther, dz: (z1-from.z)/farther }
      const extra = clearing(world, path, farther, parking)
      const to = extra ? { x: x1, z: z1 } : end
      const grove = forest.candidates(to.x, to.z).filter(t => t !== b && Math.hypot(t.x-to.x, t.z-to.z) < GOAT_ASIDE_WALK)
      return { tree, line: extra ? path : line, parking, world, from, to, slope,
        length: extra ? farther : length, cover: [a, b], grove }
    }
  }
}

// Find the next trunk from the driver's new viewpoint. Test the way there
// and back on the same grid and quarter metres the room will use.
function continuation(group: CreatureGroup, edge: NonNullable<ReturnType<typeof forestEdge>>) {
  const { parking, to, cover, grove } = edge
  const last = cover[1], d = Math.hypot(last.x-parking.x, last.z-parking.z)
  const f = (last.radius + 2) / d
  const eyeX = last.x + (parking.x-last.x)*f, eyeZ = last.z + (parking.z-last.z)*f
  const leg = group.members[0].legs[0]
  const start = leg.start + leg.pre + leg.move + leg.post + 3 - group.phase
  const origin = creatureOrigin(group, 0, undefined, start)
  for (const trunk of grove) {
    const dx = trunk.x-eyeX, dz = trunk.z-eyeZ, depth = Math.hypot(dx,dz)
    if (depth < 5 || dx*(to.x-last.x) + dz*(to.z-last.z) < 0) continue
    const offset = (trunk.radius + 1.8) / depth
    const x = toQuarters(trunk.x + offset*dx), z = toQuarters(trunk.z + offset*dz)
    const distance = Math.hypot(x-toQuarters(to.x), z-toQuarters(to.z)) / 4
    if (distance < 3 || distance > GOAT_ASIDE_WALK) continue
    const trip = planAside(group, 0, origin, start, x/4, z/4, { until: start + 24 })
    if (trip) return { x: x/4, z: z/4, trunk }
  }
}

/** The walker crosses into the trees at local dusk. Even a stopped sun
 * leaves the clock running, so a fixed evening can keep the same walk. */
export function planBigfoot(ctx: Habitat) {
  const edge = forestEdge(ctx)
  if (!edge) return
  const { from, to, line, world, length } = edge
  const species = bigfootSpecies()
  const spec = { species, scale: 1, lag: 0, side: 0 }
  const out = bigfootWalk(species, from, to, 1), back = bigfootWalk(species, to, from, 0)
  const { dx: hx, dz: hz } = line
  for (const leg of [out, back]) {
    const p = leg.path
    leg.turn = turnOnSpot(spec, p.x[0], p.z[0], -p.hx[0], -p.hz[0], p.hx[0], p.hz[0], 1-leg.to)
  }
  const seed = hash2(1099, 1, world.seed)
  const member = { ...from, hx, hz, spec, seed, legs: [out, back] }
  const group: CreatureGroup = {
    id: 1099, stops: [{ ...from, activity: 'look' }, { ...to, activity: 'rest' }],
    members: [member], cycle: 0, phase: 0, aside: { pace: species.walk.speed / 1.5 },
  }
  // The crossing is a measured straight line. A visit or a detour still
  // has to find a way round every trunk using the herd planner.
  group.grid = buildGrid(world, {
    id: group.id, home: { ...at(line, length/2), radius: length/2 + GOAT_ASIDE_WALK + 2 }, members: [spec],
    drinks: false, stops: 1, cell: .625, maxSlope: slope, reach: length, linger: [30, 60],
  })
  const plan = { groups: [group] }
  const dusk = 17.65 + .8 * seed / 4294967296
  // Begin the study two full strides in so neither a loading screen nor a
  // timeline seek ever shows the walker accelerating from a standstill.
  const crossing = 6 + out.pre + out.ramp/2 + 2*species.walk.stride/out.speed
  function sync() {
    const day = effectiveDayLength()
    const epoch = sunDayEpoch.value, anchor = sunTimeOfDay.value
    const offset = hourWhere(line.x, ctx.data.size, epoch) - anchor
    const minimum = 2*(out.pre + out.move + out.post + 34)
    const cycle = day ? day * Math.ceil(minimum/day) : Math.ceil(minimum)
    if (group.cycle !== cycle) {
      group.cycle = cycle
      out.start = 6
      back.start = out.start + cycle/2
      for (const leg of member.legs) if (leg.turn) {
        const turn = leg.turn
        turn.start = leg.start - turn.pre - turn.move - turn.post - .1
      }
    }
    const when = (cyclePhaseFromSolarHour(dusk - offset) - cyclePhaseFromSolarHour(anchor)) * day
    group.phase = crossing - epoch % cycle - when
  }
  sync()
  return { ...edge, plan, member, group, sync, crossing, dusk, beyond: continuation(group, edge) }
}

export type BigfootTrail = NonNullable<ReturnType<typeof planBigfoot>>
