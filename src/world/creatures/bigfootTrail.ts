/** A crossing a driver can actually see. Choose an existing tree at the
 * edge of a clearing. The walker passes behind it, never through it. */
import { worldLavaAltitude } from '../../../shared/params'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { BIGFOOT_ASIDE_SECONDS, GOAT_ASIDE_WALK, toQuarters } from '../../../shared/creatureEvents'
import { cyclePhaseFromSolarHour, effectiveDayLength } from '../sky/dayCycle'
import { dailyLightAt, hourWhere } from '../sky/hourWhere'
import { sunDayEpoch, sunTimeOfDay } from '../sky/skyParams'
import { forestOccupancy, SPECIES, TREE_STRIDE } from '../terrain/forest'
import { ALPINE_CROWN_RADIUS } from '../terrain/alpineCanopy'
import { freshwaterLakesOf, SIERRA_WILLOW_RADIUS } from '../terrain/forestLayout'
import { lavaSurfaceAt } from '../terrain/lava'
import { sameWorld } from '../terrain/madeGround'
import { hash2 } from '../terrain/noise'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { SceneryOccupancy, type Footprint } from '../terrain/sceneryOccupancy'
import { isLandlocked } from '../terrain/settings'
import { materializationPointOf } from '../terrain/spawn'
import type { WorldFaunaContext } from './worldFauna'
import { bigfootSpecies } from './bigfoot'
import { redwoodWalk, type RedwoodSurvey } from './bigfootGrove'
import { creatureOrigin, planAside } from './makeWay'
import { MEET_LATER, type Whereabouts } from './meet'
import { buildGridSteps, legOn, prepareReturns, turnOnSpot, type CreatureGroup, type CreatureWorld } from './plan'

interface Point { x: number; z: number }
interface Site extends Point { dx: number; dz: number }
type Habitat = Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear'>

export function at(site: Site, along: number, side = 0): Point {
  return { x: site.x + site.dx * along - site.dz * side, z: site.z + site.dz * along + site.dx * side }
}

export const bigfootSliceMs = 1.25
const slope = .29

// The room's target level, never a frame of the local sea animation.
// Current Alpine is landlocked. Older revisions can still have a coast.
function forestWater({ data }: Habitat) {
  return isLandlocked(data.settings) || data.settings.dry > 0 ? 0 : worldLavaAltitude.value
}

/** A log can stand beyond a saved walking grid. Check its bank on the current ground. */
export function bigfootGround(ctx: Habitat) {
  return groundAt(ctx, forestWater(ctx)).world
}

function groundAt({ data, sampler, clear }: Habitat, water: number) {
  const { seed, size, cell, resolution, layout } = data
  const lakes = freshwaterLakesOf(data)
  const open = clear ?? ((x: number, z: number, r: number) => !forestOccupancy(data).overlaps(x, z, r))
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const index = (v: number) => Math.round((v + size * .5) / cell)
  const world: CreatureWorld = {
    seed, ground, water: -Infinity,
    clear(x, z, r) {
      x = wrapCoord(x, size)
      z = wrapCoord(z, size)
      if (!open(x, z, r)) return false
      if (!(data.roadDist[index(z)*resolution + index(x)] > ROAD_FLAT_HALF + cell*.71 + r)) return false
      return onLand(x, z, r)
    },
  }
  function onLand(x: number, z: number, r: number) {
    const height = ground(x, z)
    if (!(height > Math.max(water, lavaSurfaceAt(data.lava, x, z, -Infinity)))) return false
    const near = (p: Point, radius: number) =>
      wrapDelta(x, p.x, size)**2 + wrapDelta(z, p.z, size)**2 < (radius + r)**2
    for (const lake of lakes) if (height < lake.elevation + .15 && near(lake, lake.radius)) return false
    for (const pad of layout.spawns) if (near(pad, 26)) return false
    for (const base of data.spaceBases ?? [])
      if (near(base, Math.max(base.footprintRadius, base.plinthRadius, base.gradeRadius ?? 0))) return false
    return true
  }
  return { world, onLand, open }
}

// The middle sixty metres run across the meadow. Ease back under the boughs
// at each end, then continue behind the trunk on the driver's sightline.
const behind = 4
const turnRadius = bigfootSpecies().turnRadius
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z)

function crossingPoint(line: Site, reach: number, depth: number, half: number, along: number, bend = Infinity) {
  const t = Math.max(0, Math.min(1, (Math.abs(along) - half) / (reach - half)))
  const tucked = Math.max(0, Math.abs(along) - bend)
  return at(line, along, -(depth + behind) * t*t*(3 - 2*t) - tucked*tucked/(2*turnRadius))
}

/** Use the nearest tree to the arrival with a clear walk. Check
 * the whole crown of each tree in the view. */
interface Meadow {
  half: number; tree: Footprint; line: Site; parking: Point; world: CreatureWorld
  from: Point; to: Point; slope: number; depth: number; reach: number; extent: number; bend: number
  views: number[]; cover: Footprint[]; grove: Footprint[]
}

export function crownRadius(kind: number, scale: number) {
  return scale * (kind === SPECIES.bush ? SIERRA_WILLOW_RADIUS : kind >= SPECIES.alpineFir ? ALPINE_CROWN_RADIUS : 3.3)
}

// Check the gap between the boughs as the lens follows the walker. Only
// collect nearby crowns once, when the link actually asks for a lens.
export function forestView({ trees, size }: Habitat['data'], at: Point): Whereabouts['lensCost'] {
  let crowns: { x: number; z: number; radius: number }[] | undefined
  return (angle, back, looks) => {
    if (!looks.length) return 0
    if (!crowns) {
      crowns = []
      for (let i = 0; i < trees.length; i += TREE_STRIDE) {
        const x = trees[i], z = trees[i + 2], radius = crownRadius(trees[i + 4], trees[i + 3])
        if (wrapDelta(at.x, x, size)**2 + wrapDelta(at.z, z, size)**2 <= (30 + radius)**2)
          crowns.push({ x, z, radius })
      }
    }
    const ux = Math.sin(angle), uz = Math.cos(angle)
    let blocked = 0
    // The first few seconds are under cover. A fast phone can see his
    // face before he turns to set off, a slower one sees the next steps.
    const opening = Math.min(4, looks.length - 1)
    for (let i = opening; i < looks.length; i += 3) {
      const p = looks[i]
      for (const tree of crowns) {
        const x = wrapDelta(p.x, tree.x, size), z = wrapDelta(p.z, tree.z, size)
        const along = Math.min(back, x*ux + z*uz)
        if (along <= 0) continue
        const gap = Math.hypot(x - along*ux, z - along*uz)
        blocked = Math.max(blocked, 1 - gap / (tree.radius + .6))
      }
    }
    const first = looks[opening]
    return 10 * blocked + 3 * Math.max(0, 1 - ux*first.hx - uz*first.hz)
  }
}

function* forestEdge(ctx: Habitat, water: number): Generator<void, Meadow | undefined> {
  let half: number
  const { trees, size } = ctx.data
  const pad = materializationPointOf(ctx.sampler)
  const { world, onLand, open } = groundAt(ctx, water), { ground } = world
  const canopy = new SceneryOccupancy(size)
  const forest = new SceneryOccupancy(size)
  const pairs = new SceneryOccupancy(size)
  const conifers: (Footprint & { distance: number })[] = []
  const width = bigfootSpecies().radius
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    if (i % (TREE_STRIDE*16) === 0) yield
    const kind = trees[i + 4], scale = trees[i + 3]
    const x = pad.x + wrapDelta(pad.x, trees[i], size), z = pad.z + wrapDelta(pad.z, trees[i + 2], size)
    const radius = crownRadius(kind, scale)
    canopy.register({ x, z, radius, clearance: 0, category: 'crown' })
    if (kind !== SPECIES.alpineFir && kind !== SPECIES.alpineHemlock && kind !== SPECIES.conifer &&
        kind !== SPECIES.alpinePine && kind !== SPECIES.alpineKrum) continue
    const fir = { x, z, radius: scale, clearance: 32, category: 'tree' }
    forest.register(fir)
    if (scale >= .6) conifers.push({ ...fir, distance: distance(fir, pad) })
  }
  yield
  conifers.sort((a, b) => a.distance - b.distance)

  for (let i = 0; i < conifers.length; i++) {
    if (i % 16 === 0) yield
    pairs.register({ ...conifers[i], clearance: 128 })
  }

  function footing({ x, z }: Point) {
    if (!world.clear!(x, z, width + .26)) return false
    const gx = ground(x + .5, z) - ground(x - .5, z)
    const gz = ground(x, z + .5) - ground(x, z - .5)
    return gx*gx + gz*gz < slope*slope
  }
  function park({ x, z }: Point) {
    if (!open(x, z, 4) || canopy.overlaps(x, z, 4)) return false
    const y = ground(x, z)
    if (!onLand(x, z, 4)) return false
    for (const d of [-3, 3]) {
      if (Math.abs(ground(x + d, z) - y) > .88 || Math.abs(ground(x, z + d) - y) > .88) return false
    }
    return true
  }
  // A whole shoulder must clear the nearest bough. Check down to the
  // ankles, including any convex rise between the vehicle and the walker.
  function visible(eye: Point, p: Point) {
    // The standard parked buggy rests at .69 m, its ride lens another .94 m up.
    const y = ground(eye.x, eye.z) + 1.63, ankle = ground(p.x, p.z) + .16
    const n = Math.ceil(distance(eye, p) - 1e-6) // Keep whole metres on the same sample count across browsers.
    for (let j = 1; j <= n; j++) {
      const f = j/n, x = eye.x + f*(p.x - eye.x), z = eye.z + f*(p.z - eye.z)
      const r = width*f + .55
      if (canopy.overlaps(x, z, r) || !open(x, z, r) || ground(x, z) > y + f*(ankle - y)) return false
    }
    return true
  }
  function* view(line: Site, eye: Point) {
    for (const u of [0, -half, half, -half/2, half/2]) {
      yield
      if (!visible(eye, at(line, u))) return false
    }
    for (let u = -half; u <= half; u += .5) {
      if (Number.isInteger(u)) yield
      if (u % (half/2) && !visible(eye, at(line, u))) return false
    }
    return true
  }
  // Check for a clearing before testing hundreds of footholds.
  function opening(line: Site) {
    const { x, z, dx, dz } = line
    // Every sightline fan contains this disc, even from the closest
    // parking place. Reject a blocked centre before trying levels or hills.
    const r = half === 30 ? 10 : 8
    if (canopy.overlaps(x - dz*r, z + dx*r, r) || !open(x - dz*r, z + dx*r, r)) return false
    for (let i = -2; i <= 2; i++) {
      const u = i * half / 2
      if (canopy.overlaps(x + dx*u, z + dz*u, width + .55)) return false
    }
    // A conifer behind each third of the walk, 2 to 30 m back.
    for (let i = -1; i <= 1; i++) {
      const p = at(line, i*half*2/3, -16)
      if (!forest.candidates(p.x, p.z).some(f => {
        const sx = f.x - p.x, sz = f.z - p.z
        return Math.abs(dx*sx + dz*sz) <= 14 && Math.abs(dx*sz - dz*sx) < 14
      })) return false
    }
    return true
  }
  function* candidate(a: Footprint, b: Footprint, line: Site, reach: number, depth: number, both: boolean) {
    const point = (u: number) => crossingPoint(line, reach, depth, half, u)
    // Check the bends and the whole meadow at four metre intervals
    // first. A rock at either end can rule out an otherwise clear walk.
    const steps = Math.ceil(reach * 4)
    for (let i = 0; i <= steps; i += 16) {
      const u = Math.min(reach, i/4)
      if (!footing(point(u)) || !footing(point(-u))) return
    }
    yield
    const eyes = (both ? [25, 45] : [25, 30, 35, 40, 45]).filter(d => park(at(line, 0, d)))
    if (both ? eyes.length < 2 : !eyes.length) return
    for (let i = 1; i <= steps; i++) {
      if ((i & 15) === 0) yield
      if ((i & 15) === 0) continue
      const u = Math.min(reach, i/4)
      if (!footing(point(u)) || !footing(point(-u))) return
    }
    const views: number[] = []
    for (const d of eyes) {
      if (yield* view(line, at(line, 0, d))) views.push(d)
      else if (both) return
    }
    // The closer eye needs the longest walk behind the trunk. If the
    // extension is blocked, only the more distant views remain possible.
    for (const d of views) {
      // At the end of the bend the tangent runs directly away from the
      // driver, behind the trunk. The last slowing step is in cover too.
      const slopeToEye = (d + depth)/reach
      const onRay = reach + behind/slopeToEye
      // The tangent meets the level path halfway along the bend in meadow coordinates.
      const halfBend = turnRadius*slopeToEye/2
      const bend = onRay - halfBend, extent = onRay + halfBend
      if (bend < reach) continue
      const finish = (u: number) => crossingPoint(line, reach, depth, half, u, bend)
      let clear = true
      for (let u = reach; u < extent + .25; u += .25) {
        const s = Math.min(u, extent)
        if (!footing(finish(s)) || !footing(finish(-s))) { clear = false; break }
      }
      yield
      if (!clear) continue
      const from = finish(-extent), to = finish(extent), parking = at(line, 0, d)
      const grove = forest.candidates(to.x, to.z).filter(t => (t.x !== b.x || t.z !== b.z) && distance(t, to) < GOAT_ASIDE_WALK)
      const valid = views.filter(v => v >= d)
      return { half, tree: b, line, parking, world, from, to, slope, depth, reach, extent, bend, views: valid, cover: [a, b], grove }
    }
  }
  // Only settle for a shorter walk once all the long openings are ruled out.
  for (half of [30, 15]) {
    const depths = half === 30 ? [8, 12, 16, 6, 10, 14, 18, 20] : [6, 8, 10, 12, 14]
    const line = { x: 0, z: 0, dx: 0, dz: 0 }
    let tried = 0
    for (const a of conifers) {
      // Stay at the first tree that works. Among its neighbours prefer
      // a crossing with parking at both ends of the viewing range.
      let first: Meadow | undefined
      for (const b of pairs.candidates(a.x, a.z)) {
        if ((tried++ & 1) === 0) yield
        const dx = a.x - b.x, dz = a.z - b.z
        const d2 = dx*dx + dz*dz
        if (d2 < 4*(half + 10)**2 || d2 > 4*(half + 34)**2) continue
        const reach = Math.sqrt(d2)/2
        line.dx = -dx/(2*reach)
        line.dz = -dz/(2*reach)
        for (const depth of depths) {
          // Bound peak curvature of the cubic by the walking turn radius.
          if ((depth + behind)*6*turnRadius > (reach - half)**2) continue
          line.x = a.x + line.dx * reach - line.dz * depth
          line.z = a.z + line.dz * reach + line.dx * depth
          if (!opening(line)) continue
          yield
          const result = yield* candidate(a, b, { ...line }, reach, depth, !!first)
          if (!result) continue
          if (result.views.includes(25) && result.views.includes(45)) return result
          first ??= result
        }
      }
      if (first) return first
    }
  }
}

// Sample the bends by distance travelled. Equal increments along the
// meadow axis would accelerate the walker just as the trees close in.
function* meadowWalk(edge: Meadow, reverse: boolean) {
  const { line, reach, depth, extent, half } = edge
  const steps = Math.ceil(extent / .04)
  const points: Point[] = [], arc = new Float64Array(steps + 1)
  for (let i = 0; i <= steps; i++) {
    if ((i & 127) === 0) yield
    const u = (2*i/steps - 1) * extent
    points.push(crossingPoint(line, reach, depth, half, reverse ? -u : u, edge.bend))
    if (i) arc[i] = arc[i - 1] + distance(points[i - 1], points[i])
  }
  const length = arc[steps], n = Math.ceil(length / .08) + 1, ds = length / (n - 1)
  const x = new Float64Array(n), z = new Float64Array(n)
  const hx = new Float64Array(n), hz = new Float64Array(n)
  for (let i = 0, j = 1; i < n; i++) {
    if ((i & 127) === 0) yield
    const s = i*ds
    while (j < steps && arc[j] < s) j++
    const f = (s - arc[j - 1]) / (arc[j] - arc[j - 1])
    const p = points[j - 1], q = points[j]
    x[i] = p.x + f*(q.x - p.x)
    z[i] = p.z + f*(q.z - p.z)
  }
  for (let i = 0; i < n; i++) {
    if ((i & 127) === 0) yield
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1)
    const dx = x[b] - x[a], dz = z[b] - z[a], d = Math.hypot(dx, dz)
    hx[i] = dx/d
    hz[i] = dz/d
  }
  const gait = bigfootSpecies().walk
  return legOn({ length, n, ds, x, z, hx, hz, u: new Float64Array(n) }, gait, 1, gait.speed, reverse ? 0 : 1)
}

// Find the next trunk from the driver's new viewpoint. Test the way there
// and back on the same grid and quarter metres the room will use.
function* continuation(group: CreatureGroup, edge: Meadow) {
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
    yield
    const trip = planAside(group, 0, origin, start, x/4, z/4, { until: start + 24 })
    if (trip) return { x: x/4, z: z/4, trunk }
  }
  // A stand may end here. Keep walking into cover even if there is no
  // second trunk within one short trip of the first.
  for (const step of [5, 3]) {
    const x = toQuarters(to.x + step*(last.x - parking.x)/d) / 4
    const z = toQuarters(to.z + step*(last.z - parking.z)/d) / 4
    yield
    if (planAside(group, 0, origin, start, x, z, { until: start + 24 })) return { x, z, trunk: last }
  }
}

export const bigfootSeed = (seed: number) => hash2(1099, 1, seed)

/** The walker crosses into the trees at local dusk. Even a stopped sun
 * leaves the clock running, so a fixed evening can keep the same walk. */
function* chooseWalk(ctx: Habitat, water: number, survey?: RedwoodSurvey) {
  const home = yield* redwoodWalk(ctx.data, groundAt(ctx, water).world, bigfootSeed(ctx.data.seed), survey)
  if (home) return home
  // Older worlds and sparse custom forests may have no walkable redwoods.
  const edge = yield* forestEdge(ctx, water)
  if (!edge) return
  const { from, to, line, world, half } = edge
  const species = bigfootSpecies()
  const spec = { species, scale: 1, lag: 0, side: 0 }
  const out = yield* meadowWalk(edge, false)
  const back = yield* meadowWalk(edge, true)
  const { length } = out.path
  const { dx: hx, dz: hz } = line
  for (const leg of [out, back]) {
    const p = leg.path
    leg.turn = turnOnSpot(spec, p.x[0], p.z[0], -p.hx[0], -p.hz[0], p.hx[0], p.hz[0], 1-leg.to)
  }
  const seed = bigfootSeed(world.seed)
  const member = { ...from, hx, hz, spec, seed, legs: [out, back] }
  const group: CreatureGroup = {
    id: 1099, stops: [{ ...from, activity: 'look' }, { ...to, activity: 'rest' }],
    members: [member], cycle: 0, phase: 0, aside: { pace: species.walk.speed / 1.5, maxSeconds: BIGFOOT_ASIDE_SECONDS },
  }
  // The crossing follows the meadow edge. A visit or a detour still
  // has to find a way round every trunk using the herd planner.
  yield
  group.grid = yield* buildGridSteps(world, {
    home: { x: line.x, z: line.z, radius: length/2 + GOAT_ASIDE_WALK + 2 },
    cell: 1, maxSlope: slope,
  })
  yield* prepareReturns(group, 0)
  yield
  const plan = { groups: [group] }
  const dusk = () => dailyLightAt(line, ctx.data.size).sunset - .35 + .8 * seed / 4294967296
  // At local dusk the walker enters the meadow at full pace.
  const crossing = 6 + out.pre + out.ramp/2 + (length/2 - half)/out.speed
  // Only the link asks for an opening hour. Try whole local minutes against
  // both planned departures.
  function visitHour() {
    const day = effectiveDayLength()
    if (!day) return 15
    const offset = hourWhere(line.x, ctx.data.size, sunDayEpoch.value) - sunTimeOfDay.value
    const evening = cyclePhaseFromSolarHour(dusk() - offset)
    let best = Infinity, hour = 15
    for (let minute = 14*60 + 30; minute <= 16*60 + 30; minute++) {
      const phase = cyclePhaseFromSolarHour(minute/60 - offset)
      const lift = crossing + (phase - evening)*day + MEET_LATER
      let wait = Infinity
      for (const leg of member.legs) {
        const until = (leg.start + leg.pre - lift) % group.cycle
        wait = Math.min(wait, until < 0 ? until + group.cycle : until)
      }
      // Leave time for a look back. Outside that window prefer the shortest wait.
      const score = wait >= 12 && wait <= 40 ? Math.abs(wait - 24) : 40 + wait
      if (score < best) { best = score; hour = minute/60 }
    }
    return hour
  }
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
    const when = (cyclePhaseFromSolarHour(dusk() - offset) - cyclePhaseFromSolarHour(anchor)) * day
    group.phase = crossing - epoch % cycle - when
  }
  sync()
  // Rehearse a moving turn once before the first car arrives. This warms
  // the pursuit code in a slice without sending a trip or moving the walker.
  const middle = crossing + half/species.walk.speed - group.phase
  const aside = at(line, 2, 4)
  yield
  planAside(group, 0, creatureOrigin(group, 0, undefined, middle), middle, aside.x, aside.z, { until: middle + 6 })
  yield
  return { redwoods: undefined, again: undefined, ...edge, length, plan, member, group, sync, crossing, get dusk() { return dusk() }, visitHour, beyond: yield* continuation(group, edge) }
}

/** The sampler changes worlds before the old cast is disposed. Leave the
 * next world to its own cast. A changed shore needs a fresh search. */
export function* bigfootPlacement(ctx: Habitat, survey?: RedwoodSurvey) {
  while (sameWorld(ctx.sampler.data, ctx.data)) {
    const water = forestWater(ctx)
    const search = chooseWalk(ctx, water, survey)
    survey = undefined
    while (sameWorld(ctx.sampler.data, ctx.data) && forestWater(ctx) === water) {
      const step = search.next()
      if (step.done) return step.value
      yield
    }
  }
}

/** Tests and offline studies can consume the same deterministic search in one pass. */
export function planBigfoot(ctx: Habitat) {
  const search = bigfootPlacement(ctx)
  for (;;) {
    const step = search.next()
    if (step.done) return step.value
  }
}

export type BigfootTrail = NonNullable<ReturnType<typeof planBigfoot>>
