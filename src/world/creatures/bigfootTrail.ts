/** A crossing a driver can actually see. Choose an existing tree at the
 * edge of a clearing. The walker passes behind it, never through it. */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { cyclePhaseFromSolarHour, effectiveDayLength } from '../sky/dayCycle'
import { hourWhere } from '../sky/hourWhere'
import { sunDayEpoch, sunTimeOfDay } from '../sky/skyParams'
import { forestOccupancy, SPECIES, TREE_STRIDE } from '../terrain/forest'
import { freshwaterLakesOf } from '../terrain/forestLayout'
import { lavaSurfaceAt } from '../terrain/lava'
import { hash2 } from '../terrain/noise'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { at, circle, type Habitat, type Point, type Site } from './alpineBig/habitat'
import { bigfootSpecies, bigfootWalk } from './bigfoot'
import { buildGrid, turnOnSpot, type CreatureGroup, type CreatureWorld } from './plan'

const start = -14, end = 6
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

function clearing(world: CreatureWorld, line: Site, parking: Point) {
  const { ground, clear } = world
  if (!clear?.(parking.x, parking.z, 4)) return false
  const eye = ground(parking.x, parking.z) + 2
  const width = bigfootSpecies().radius
  // Check both feet along the whole crossing, including the two planted turns.
  for (let d = start; d <= end; d += .5) {
    const { x, z } = at(line, d)
    if (!clear(x, z, width + .26)) return false
    const gx = ground(x + .5, z) - ground(x - .5, z)
    const gz = ground(x, z + .5) - ground(x, z - .5)
    if (!(gx*gx + gz*gz < slope*slope)) return false
    if (d === -10 || d === -6 || d === -3) {
      // Look from the parked vehicle at the chest before the tree cuts
      // across the view. A low ridge can hide the walker as well as a fir.
      const chest = ground(x, z) + 1.45
      for (let j = 0; j < 16; j++) {
        const t = j/16, u = x + (parking.x - x)*t, v = z + (parking.z - z)*t
        if (!clear(u, v, 2.1) || ground(u, v) > chest + (eye - chest)*t - .55) return false
      }
    }
  }
  return true
}

export function forestEdge(ctx: Habitat) {
  const { trees, seed } = ctx.data
  const world = groundAt(ctx)
  const count = trees.length / TREE_STRIDE
  if (!count) return
  // Use the trees left after the cliff cull for the visible screen. Ground
  // clearance still includes every planned trunk, like the other residents.
  const first = hash2(1099, 0, seed) % count
  for (let n = 0; n < count; n++) {
    const i = ((first + n) % count) * TREE_STRIDE
    const kind = trees[i + 4]
    if (kind !== SPECIES.alpineFir && kind !== SPECIES.alpineHemlock && kind !== SPECIES.conifer) continue
    const tree = { x: trees[i], z: trees[i + 2] }
    const bearing = hash2(i, 1099, seed) % 12
    for (let j = 0; j < 12; j++) {
      const dir = circle(((bearing + j) % 12) / 12)
      const axis = { ...tree, dx: dir.x, dz: dir.z }
      const line = { ...axis, ...at(axis, 0, -3.5) }
      const parking = at(line, -8.5, 12.25)
      if (!clearing(world, line, parking)) continue
      return { tree, line, parking, world, from: at(line, start), to: at(line, end), slope }
    }
  }
}

/** The walker crosses into the trees at local dusk. Even a stopped sun
 * leaves the clock running, so a fixed evening can keep the same walk. */
export function planBigfoot(ctx: Habitat) {
  const edge = forestEdge(ctx)
  if (!edge) return
  const { from, to, line, world } = edge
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
    id: group.id, home: { ...at(line, (start + end)/2), radius: 20 }, members: [spec],
    drinks: false, stops: 1, cell: .625, maxSlope: slope, reach: end-start, linger: [30, 60],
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
  return { ...edge, plan, member, group, sync, crossing, dusk }
}

export type BigfootTrail = NonNullable<ReturnType<typeof planBigfoot>>
