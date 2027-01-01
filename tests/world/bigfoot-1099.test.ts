import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { bigfootSpecies, createBigfoot } from '../../src/world/creatures/bigfoot'
import { wrapDelta } from '../../shared/wrap'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { BIGFOOT_ASIDE_SECONDS, CREATURE_CHAIN_SECONDS, CREATURE_PLAN_SHAPES, CREATURE_PLANS, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { creatureTrip, planHold, receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { createWorld, FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { drain } from '../../src/core/sliced'
import { LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { createCreatureShieldState, createShieldBounce, stepCreatureShield } from '../../src/world/creatures/shield'
import { roomSeconds } from '../../src/core/clock'
import { flashSwitches } from '../../src/core/flashSwitches'
import type { Game } from '../../src/core/Game'
import { BIGFOOT_CAST, createForestWalker } from '../../src/world/creatures/bigfootAlpine'
import { prepareHomeDay } from '../../src/world/creatures/bigfootDay'
import { carveHome } from '../../src/world/creatures/bigfootHomeShapes'
import { bigfootHomeSite } from '../../src/world/creatures/bigfootHomeSite'
import { homeSolids } from '../../src/world/creatures/bigfootHomeSolids'
import { besideValley, CAST } from '../../src/world/creatures/cast'
import { at, bigfootPlacement, planBigfoot } from '../../src/world/creatures/bigfootTrail'
import { approach, bigfootWalker } from '../../src/world/creatures/bigfootWalker'
import { asideUntil } from '../../src/world/creatures/makeWay'
import { planetDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { planetHourFor } from '../../src/world/linkStart'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { daylightWhere, hourWhere } from '../../src/world/sky/hourWhere'
import { forestOccupancy, groveShade, SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { stemCircle, stems } from '../../src/world/terrain/forestWood'
import { GroveFerns } from '../../src/world/terrain/groveFerns'
import { hash2 } from '../../src/world/terrain/noise'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { CREATURE_SOURCES, trackCreature } from '../../src/world/guide/creatures'
import { creatureFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { MEET_LATER, meetAnimal } from '../../src/world/creatures/meet'
import { WildlifeMarks } from '../../src/ui/wildlifeMarks'
import { forEachWildlifeNear, wildlifeCompanyAt } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'
import { onPlanetDay } from './planetDay'

// His round is planned by Alpine's own day, as the page binds it, and not by the 720 s a fresh page has on Fire.
onPlanetDay('alpine')

function edge(seed = 373048) {
  const alpine = planetById('alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  // Preserve the original crossing contract on worlds without redwood stands.
  const alpineData = sharedTerrain(seed, { ...settings, spaceBases: 2 })
  const data = { ...alpineData, trees: alpineData.trees.filter((_, i, trees) => {
    const kind = trees[i-i%TREE_STRIDE+4]
    return kind !== SPECIES.redwood && kind !== SPECIES.redwoodYoung && kind !== SPECIES.redwoodStump && kind !== SPECIES.redwoodLog
  }) }
  const ctx = { data, sampler: new HeightSampler(data) }
  const trail = planBigfoot(ctx)
  if (!trail || trail.redwoods) throw Error('No walkable forest edge in the Alpine study')
  return { ctx, trail, data }
}

describe('Alpine tree line without redwoods', () => {
  it('keeps the walk and detours clear of occupied ground even across the world edge', () => {
    const { data, ctx, trail } = edge()
    const { group, from } = trail
    const neighbour = { ...group.members[0], x: from.x + data.size, z: from.z, legs: [] }
    const clear = besideValley(ctx, [{ ...group, grid: undefined, members: [neighbour] }])
    expect(clear(from.x, from.z, .75)).toBe(false)
    const rerouted = planBigfoot({ ...ctx, clear })!
    let nearest = Infinity
    for (const { path } of rerouted.member.legs) {
      for (let i = 0; i < path.n; i++) {
        const dx = wrapDelta(path.x[i], neighbour.x, data.size)
        const dz = wrapDelta(path.z[i], neighbour.z, data.size)
        nearest = Math.min(nearest, Math.hypot(dx, dz))
      }
    }
    expect(Number.isFinite(nearest)).toBe(true)
    expect(nearest).toBeGreaterThan(bigfootSpecies().radius + neighbour.spec.species.radius * neighbour.spec.scale)
    const occupied = besideValley(ctx, [group])
    expect(occupied(trail.line.x, trail.line.z, .75)).toBe(false)
  })

  it.each([373048, 894493])('offers the first visitor a short wait where the afternoon allows it on Alpine %i', seed => {
    const { data, trail } = edge(seed)
    const { group, line, member } = trail
    const anchor = sunTimeOfDay.value, length = sunDayLength.value
    const epoch = sunDayEpoch.value
    function wait(hour: number) {
      sunTimeOfDay.value = planetHourFor(line.x, data.size, hour, epoch)
      trail.sync()
      const leg = member.legs[0]
      const until = leg.start + leg.pre - group.phase - epoch - MEET_LATER
      return (until % group.cycle + group.cycle) % group.cycle
    }
    try {
      sunDayLength.value = planetDayLength('alpine')
      trail.sync()
      const hour = trail.visitHour()
      expect(hour).toBeGreaterThanOrEqual(14.5)
      expect(hour).toBeLessThanOrEqual(16.5)
      const seconds = wait(hour)
      expect(trail.visitHour()).toBe(hour)
      const first = wait(14.5), last = wait(16.5)
      // If the last opening misses the departure it sees the next cycle.
      if (last > 40 && last <= first) expect(seconds).toBeCloseTo(last)
      else {
        expect(seconds).toBeGreaterThanOrEqual(12)
        expect(seconds).toBeLessThanOrEqual(40)
      }
    } finally {
      sunTimeOfDay.value = anchor
      sunDayLength.value = length
    }
  })

  it.each([373048, 894493, 4242])('crosses at dusk and rests behind a trunk at each end on Alpine %i', seed => {
    const { ctx, trail, data } = edge(seed)
    const { plan, world, group, member, tree, parking, crossing, dusk, line } = trail
    const start = crossing - group.phase
    const speed = member.spec.species.walk.speed
    const pose = newCreaturePose(2)
    expect(hourWhere(line.x, data.size, start)).toBeCloseTo(dusk)
    expect(Math.abs(dusk - daylightWhere(line.z, data.size, start).sunset)).toBeLessThan(.5)
    expect(planBigfoot(ctx)?.member.legs).toEqual(member.legs)
    const walker = bigfootWalker(trail, data.size)
    const car = { ...parking, id: 1, y: world.ground(parking.x, parking.z) }
    let turn = 0
    let behind = false
    const dx = tree.x - parking.x, dz = tree.z - parking.z
    const out = member.legs[0], cruiseEnd = out.start + out.pre + out.move - out.ramp
    for (let i = 0; i < (cruiseEnd - crossing) * 20; i++) {
      creaturePose(plan, 0, 0, start + i/20, world.ground, pose)
      walker.advance(start + i/20, [car], [car])
      expect(walker.pose.x).toBeCloseTo(pose.x)
      expect(walker.pose.z).toBeCloseTo(pose.z)
      if (!i) expect(Math.abs(walker.look.turn)).toBeLessThan(.4)
      turn = Math.max(turn, Math.abs(walker.look.turn))
      expect(pose.speed).toBeCloseTo(speed)
      expect(world.clear?.(pose.x, pose.z, member.spec.species.radius)).toBe(true)
      const x = pose.x - parking.x, z = pose.z - parking.z
      const side = (dx*z - dz*x) / Math.hypot(dx, dz)
      behind ||= Math.abs(side) < .5 && dx*x + dz*z > dx*dx + dz*dz
    }
    expect(behind).toBe(true)
    expect(turn).toBeGreaterThan(Math.PI/2)
    // Look down the driver's sightline at each stop, after the walker
    // has settled. A tree beside or behind the resting body won't do.
    for (const leg of member.legs) {
      const rest = leg.start + leg.pre + leg.move + leg.post + 4 - group.phase
      walker.advance(rest, [], [])
      const { x, z, moving } = walker.pose
      expect(moving).toBe(false)
      const cover = trail.cover[leg.to]
      const u = cover.x - parking.x, v = cover.z - parking.z
      const depth = Math.hypot(u, v)
      const across = (u*(z - parking.z) - v*(x - parking.x))/depth
      expect(Math.abs(across)).toBeLessThan(member.spec.species.radius / 2)
      expect((u*(x - parking.x) + v*(z - parking.z))/depth).toBeGreaterThan(depth)
      expect(walker.look.glance).toBeGreaterThan(0)
    }
    // The same viewer can follow a whole open stretch. A glimpse through
    // a hole in the trees, or only a clear view of the head, is not enough.
    const eye = world.ground(car.x, car.z) + 1.63
    expect(2 * trail.half).toBeGreaterThanOrEqual(60)
    for (let m = 0; m <= 2 * trail.half; m++) {
      creaturePose(plan, 0, 0, start + m/speed, world.ground, pose)
      const p = at(line, m - trail.half)
      expect(Math.hypot(pose.x - p.x, pose.z - p.z)).toBeLessThan(.02)
      const ankle = world.ground(p.x, p.z) + .16
      const steps = Math.ceil(Math.hypot(p.x - car.x, p.z - car.z))
      for (let j = 1; j <= steps; j++) {
        const f = j/steps
        if (world.ground(car.x + (p.x - car.x)*f, car.z + (p.z - car.z)*f) > eye + (ankle - eye)*f)
          throw Error('The rise hides the walker from the driver')
      }
    }
  })

  it('discards the unfinished trail when the same sampler switches worlds', () => {
    const { ctx } = edge()
    const search = bigfootPlacement(ctx)
    expect(search.next().done).toBe(false)
    ctx.sampler.data = { ...ctx.data, seed: ctx.data.seed + 1 }
    expect(search.next()).toEqual({ done: true, value: undefined })
  })

  it.each([25, 45])('looks over a shoulder without breaking stride for a driver %i metres away', range => {
    const { trail, data } = edge()
    const { world, line, member, crossing, group } = trail
    const p = at(line, 0, range)
    const driver = { ...p, id: 3, y: world.ground(p.x, p.z) }
    const actor = bigfootWalker(trail, data.size)
    const speed = member.spec.species.walk.speed
    const middle = crossing - group.phase + trail.half/speed
    let head = 0, chest = 0
    for (let i = -40; i <= 300; i++) {
      actor.advance(middle + i/20, [driver], [driver])
      head = Math.max(head, Math.abs(actor.look.turn))
      chest = Math.max(chest, Math.abs(actor.look.gaze!.chest))
      expect(actor.pose.speed).toBeCloseTo(speed)
      expect(actor.state.trip).toBeUndefined()
    }
    expect(head).toBeGreaterThan(Math.PI/2)
    expect(chest).toBeGreaterThan(1)
    expect(Math.abs(actor.look.turn)).toBeLessThan(.1)
  })

  it('walks on when a driver follows the glimpse and takes the same path in the room', () => {
    const { trail, data } = edge()
    const { group, member, world, parking, to, cover } = trail
    expect(CREATURE_PLAN_SHAPES[CREATURE_PLANS.alpineBigfoot]).toEqual(trail.plan.groups.map(g => g.members.length))
    const leg = member.legs[0], trunk = cover[1]
    const start = leg.start + leg.pre + leg.move + leg.post + 3 - group.phase + group.cycle
    const dx = trunk.x - parking.x, dz = trunk.z - parking.z, d = Math.hypot(dx, dz)
    const car = { ...parking, id: 2, vx: 2*dx/d, vz: 2*dz/d, y: world.ground(parking.x, parking.z) }
    const walk = bigfootWalker(trail, data.size)
    const echo = bigfootWalker(trail, data.size)
    const events: CreatureEvent[] = []
    setCreatureRoom({ active: () => true, speaksFor: id => id === car.id, send: e => events.push(e) })
    try {
      const dt = .05
      let x = to.x, z = to.z
      for (let i = 0; i*dt < (d - trunk.radius - 2)/2; ++i) {
        car.x = parking.x + car.vx*i*dt
        car.z = parking.z + car.vz*i*dt
        car.y = world.ground(car.x, car.z)
        walk.advance(start + i*dt, [car], [car])
        const p = walk.pose
        if (Math.hypot(p.x-x, p.z-z) > member.spec.species.walk.speed*dt + .001) throw Error('Broke stride')
        if (!world.clear?.(p.x,p.z,member.spec.species.radius)) throw Error('Walked through a tree')
        x = p.x
        z = p.z
        // Both screens receive the echo. The observer consumes its copy
        // here and the driver gets the other on the next frame.
        const sent = events.shift()
        const record = sent && decodeCreatureEvent(encodeCreatureEvent(sent))!
        if (record) receiveCreatureEvent(record)
        echo.advance(start + i*dt, [], [])
        if (record) receiveCreatureEvent(record)
        expect(Math.hypot(echo.pose.x-x, echo.pose.z-z)).toBeLessThan(.001)
      }
      expect(walk.state.trip?.gaze).toBe(false)
      expect(Math.hypot(x-to.x, z-to.z)).toBeGreaterThan(2 * member.spec.species.radius)
    } finally {
      setCreatureRoom(undefined)
      resetCreatureEvents()
    }
  })

  it('deflects a fast buggy before the next step reaches the coat and leaves a passing car alone', () => {
    const walker = { x: 0, y: 1, z: 0, radius: 1.7, naturalEscape: false }
    const speed = 15, radius = 1.5
    const gap = speed * FIXED_DT / 2
    const car = { id: 1, x: walker.radius + radius + gap, y: 1, z: 0, vx: -speed, vz: 0, radius }
    const state = createCreatureShieldState(), bounce = createShieldBounce()
    const swept = { ...walker, sweepSeconds: FIXED_DT }
    expect(stepCreatureShield(state, walker, [car], 1, 1, bounce)).toBe(false)
    const passing = { ...car, vx: -1, vz: speed }
    expect(stepCreatureShield(state, swept, [passing], 1, 1, bounce)).toBe(false)
    expect(stepCreatureShield(state, swept, [car], 1, 1, bounce)).toBe(true)
    expect(bounce.vx).toBeGreaterThan(0)
  })

  it('makes room for a crossing vehicle at walking speed and shortens the distance on later visits', () => {
    const { trail, data } = edge()
    const { member, crossing, group, world, line } = trail
    const start = crossing - group.phase
    const walker = bigfootWalker(trail, data.size)
    const speed = member.spec.species.walk.speed
    walker.advance(start, [], [])
    const { x, z } = walker.pose, { dx, dz } = line
    const car = { id: 2, x, z, y: world.ground(x, z), vx: -6*dz, vz: 6*dx }
    let previousX = x, previousZ = z, aside = false
    for (let i = 1; i <= 20*12; i++) {
      const t = i/20
      car.x = x + 5*speed*dx + (t - 5)*car.vx
      car.z = z + 5*speed*dz + (t - 5)*car.vz
      walker.advance(start + t, [car], [car])
      const { pose, state } = walker
      if (!aside && state.trip && !state.trip.gaze) {
        const trip = state.trip
        walker.advance(start + t - .02, [car], [car])
        expect(state.trip).toBe(trip)
        aside = true
      }
      expect(Math.hypot(pose.x - previousX, pose.z - previousZ)*20).toBeLessThanOrEqual(speed*1.05)
      previousX = pose.x
      previousZ = pose.z
    }
    expect(aside).toBe(true)
    expect(approach(12, 1)).toBeGreaterThan(approach(12, 0))
    expect(approach(12, 2)).toBeGreaterThan(approach(12, 1))
  })

  it('replays the same step aside when the room record arrives before the meadow is ready', () => {
    const { ctx, data, trail } = edge()
    const search = bigfootPlacement(ctx)
    expect(search.next().done).toBe(false)
    const { line, member, crossing, group, world } = trail
    const speed = member.spec.species.walk.speed
    const t = crossing - group.phase + trail.half/speed + 3*group.cycle
    const p = at(line, 2*speed, 10)
    const car = { ...p, id: 3, y: world.ground(p.x, p.z), vx: 5*line.dz, vz: -5*line.dx }
    const first = bigfootWalker(trail, data.size)
    const sent: CreatureEvent[] = []
    setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => sent.push(e) })
    try {
      first.advance(t, [car], [car])
      expect(sent).toHaveLength(1)
      const record = sent[0]
      // A proposal alone must not take the driver off the shared walk.
      first.advance(record.start + .25, [], [])
      expect(first.state.trip).toBeUndefined()
      receiveCreatureEvent(decodeCreatureEvent(encodeCreatureEvent(record))!)
      first.advance(record.start + 1, [], [])
      expect(first.state.trip?.out.path.length).toBeGreaterThan(0)
      receiveCreatureEvent(decodeCreatureEvent(encodeCreatureEvent(record))!)
      let step = search.next()
      while (!step.done) step = search.next()
      const late = bigfootWalker(step.value!, data.size)
      late.advance(record.start + 1, [], [])
      expect(late.state.trip?.out.path).toEqual(first.state.trip!.out.path)
      expect(late.state.trip?.back.path).toEqual(first.state.trip!.back.path)
      for (let now = record.start + 1.5; now < record.end; now += .5) {
        first.advance(now, [], [])
        late.advance(now, [], [])
        if (first.pose.x !== late.pose.x || first.pose.z !== late.pose.z) throw Error('The two players see different walks')
      }
    } finally {
      setCreatureRoom(undefined)
      resetCreatureEvents()
    }
  })

  it('keeps a second driver and a spectator on the same return within the room clock limit', () => {
    const { trail: { group, plan, member } } = edge()
    const [out, back] = member.legs
    // Give both drivers a long stop to interrupt, independent of the day's length.
    group.phase = 0
    group.cycle += 2 * CREATURE_CHAIN_SECONDS
    back.start += CREATURE_CHAIN_SECONDS
    if (back.turn) back.turn.start += CREATURE_CHAIN_SECONDS
    const start = Math.ceil(out.start + out.pre + out.move + out.post) + 3
    const events: CreatureEvent[] = []
    const send = (e: CreatureEvent) => events.push(e)
    const ask = (driver: number, at: number, prior?: ReturnType<typeof planHold>) =>
      planHold(plan, CREATURE_PLANS.alpineBigfoot, 0, 0, at, at + BIGFOOT_ASIDE_SECONDS, driver, prior, send)
    const first = ask(1, start)
    expect(first?.end).toBe(start + BIGFOOT_ASIDE_SECONDS)
    const second = ask(2, start + 40, first)
    expect(second?.end).toBe(start + CREATURE_CHAIN_SECONDS)
    expect(events).toHaveLength(2)
    const echo = creatureTrip(plan, events[1], creatureTrip(plan, events[0]))
    expect(echo?.end).toBe(second?.end)
    // Releasing the previous motion after the change must not restart the allowance.
    second!.prior = undefined
    expect(ask(1, start + 80, second)).toBeUndefined()
    expect(events).toHaveLength(2)
  })

  it('looks at the same visitor on both screens when two cars are equally near', () => {
    const { trail, data } = edge()
    const leg = trail.member.legs[0]
    const rest = leg.start + leg.pre + leg.move + leg.post + 4 - trail.group.phase
    const a = bigfootWalker(trail, data.size), b = bigfootWalker(trail, data.size)
    for (const walker of [a, b]) walker.advance(rest, [], [])
    const { x, y, z } = a.pose
    const left = { id: 1, x: x - 30, y, z }, right = { id: 2, x: x + 30, y, z }
    for (let i = 1; i <= 120; i++) {
      a.advance(rest + i/20, [left, right], [])
      b.advance(rest + i/20, [right, left], [])
      expect(a.look.gaze).toEqual(b.look.gaze)
      expect(a.look.glance).toBe(b.look.glance)
      expect(a.look.alert).toBe(b.look.alert)
    }
  })

  it('prepares a link in pieces and joins the same walk as a driver arriving later', () => {
    const { ctx, trail, data } = edge()
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const game = { scene, camera, worldInView: false, isPaused: false, add() {}, remove() {} }
    const crossing = trail.crossing - trail.group.phase
    let now = crossing - 12, step = 0
    const sampled = new Set<number>(), trees = forestOccupancy(data)
    const previous = flashSwitches.meet
    let actor: ReturnType<typeof createForestWalker> | undefined
    setDayClock(() => now)
    try {
      flashSwitches.meet = 'Bigfoot'
      const loading = BIGFOOT_CAST.create({
        ...ctx, game: game as unknown as Game, liquidHeightAt: () => -Infinity,
        clear(x, z, radius) { sampled.add(step); return !trees.overlaps(x, z, radius) },
      })
      for (;;) {
        const part = loading.next()
        if (part.done) { actor = part.value; break }
        step++
        now = crossing - 12 / (1 + step)
      }
      expect(sampled.size).toBeGreaterThan(1)
      expect(actor.trail).toBeDefined()
      expect(actor.whereabouts('bigfoot', now)).toBeDefined()
      game.worldInView = true
      const driver = bigfootWalker(trail, data.size)
      for (let i = 1; i <= 12; i++) {
        now = crossing + i / 2
        driver.advance(now, [], [])
        actor.update(i / 2)
        expect(actor.walker!.pose.x).toBeCloseTo(driver.pose.x, 6)
        expect(actor.walker!.pose.z).toBeCloseTo(driver.pose.z, 6)
      }
    } finally {
      flashSwitches.meet = previous
      actor?.dispose()
      setDayClock(roomSeconds)
    }
  })

  it('tracks Bigfoot by either name and on the map, crossing the meadow and resting', () => {
    const { ctx, data, trail } = edge()
    const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene()
    const game = { camera, scene, isPaused: false, worldInView: false, add() {}, remove() {} }
    let t = trail.crossing - trail.group.phase + trail.half / trail.member.legs[0].speed
    setDayClock(() => t)
    const actor = createForestWalker({ ...ctx, game: game as unknown as Game, liquidHeightAt: () => -Infinity })
    try {
      expect(actor.whereabouts('yeti', t)).toBeUndefined()
      expect(actor.trail).toBeUndefined()
      const at = actor.whereabouts(meetAnimal('bigfoot')!, t)!
      expect(at.about?.().hour).toBeLessThan(trail.dusk)
      camera.position.set(trail.parking.x, trail.world.ground(trail.parking.x, trail.parking.z) + 1.63, trail.parking.z)
      camera.lookAt(at.x, at.y + 1.5, at.z)
      camera.updateMatrixWorld()
      game.worldInView = true
      actor.update(1)
      expect(actor.root.visible).toBe(true)
      const nearby = new Map<string, boolean | undefined>()
      forEachWildlifeNear(at.x, at.z, 2, (_x, _y, _z, _radius, _buffer, id, _label, admire) => {
        if (id) nearby.set(id, admire)
      }, data.size)
      expect(nearby.get('bigfoot')).toBe(false)
      const marks = new WildlifeMarks()
      for (const moving of [true, false]) {
        if (!moving) {
          const leg = trail.member.legs[0]
          t = leg.start + leg.pre + leg.move + leg.post + 4 - trail.group.phase
          actor.update(2)
        }
        const pose = actor.walker!.pose
        expect(pose.moving).toBe(moving)
        const found = creatureFinds(CREATURE_SOURCES, at, data.size)
        for (const name of ['Bigfoot', 'Sasquatch']) {
          const [hit] = searchFinds(found, name, at, data.size)
          expect(hit).toMatchObject({ live: 'bigfoot', x: pose.x, z: pose.z })
          const marker = vi.fn()
          trackCreature(hit.live!, marker)
          expect(marker).toHaveBeenCalledWith(pose.x, hit.y, pose.z)
        }
        marks.update(data.size, true)
        const mark = marks.points.slice(0, marks.count).find(p => p.kind === 'bigfoot')!
        expect(mark.x).toBeCloseTo(pose.x)
        expect(mark.z).toBeCloseTo(pose.z)
        expect(mark.heading).toBe(pose.yaw)
        marks.update(data.size, false)
        expect(marks.count).toBe(0)
      }
    } finally {
      actor.dispose()
      setDayClock(roomSeconds)
    }
    const marker = vi.fn()
    trackCreature('bigfoot', marker)
    expect(marker).not.toHaveBeenCalled()
    const marks = new WildlifeMarks()
    marks.update(data.size, true)
    expect(marks.points.slice(0, marks.count).some(p => p.kind === 'bigfoot')).toBe(false)
  })

  it('prepares the body, eyes and shield at entry and on a quality change, then releases them', async () => {
    const { ctx, trail } = edge()
    expect(CAST.filter(family => family.matches(ctx.data))).toContain(BIGFOOT_CAST)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    camera.position.set(trail.parking.x, trail.world.ground(trail.parking.x, trail.parking.z) + 2, trail.parking.z)
    type Warm = { precompileMeshes(): Iterable<THREE.Mesh>; precompileQualityMeshes(): Iterable<THREE.Mesh> }
    const systems = new Set<Warm>()
    const game = { scene, camera, isPaused: false, worldInView: false, add: systems.add.bind(systems), remove: systems.delete.bind(systems) }
    setDayClock(() => trail.crossing - trail.group.phase)
    let actor: ReturnType<typeof createForestWalker> | undefined
    try {
      actor = createForestWalker({ ...ctx, game: game as unknown as Game, liquidHeightAt: () => -Infinity })
      if (!('root' in actor) || !actor.root) throw Error('The forest walker did not mount')
      const warm = [...systems][0]
      for (const pass of [warm.precompileMeshes(), warm.precompileQualityMeshes()]) {
        const warmed = Array.from(pass)
        expect(warmed.some(m => m instanceof THREE.SkinnedMesh)).toBe(true)
        expect(warmed.some(m => !(m instanceof THREE.SkinnedMesh))).toBe(true)
        const materials = new Set(warmed.map(m => m.material))
        actor.root.parent!.traverse(o => {
          if (o instanceof THREE.Mesh) expect(materials.has(o.material), o.name).toBe(true)
        })
        actor.update(1)
        expect(actor.trail).toBeUndefined()
        expect(actor.root.visible).toBe(false)
      }
      game.worldInView = true
      actor.update(2)
      await vi.waitFor(() => expect(actor?.trail).toBeDefined(), { timeout: 6000 })
      const first = at(trail.line, -trail.half)
      camera.lookAt(first.x, trail.world.ground(first.x, first.z) + 1.6, first.z)
      camera.updateMatrixWorld()
      actor.update(3)
      expect(actor.root.visible).toBe(false)
      const marker = vi.fn()
      trackCreature('bigfoot', marker)
      expect(marker).not.toHaveBeenCalled()
      // Once the walker is out of range the marker leads straight to
      // him, even if the driver keeps looking at him all the way back.
      const near = camera.position.clone()
      const target = new THREE.Vector3(first.x, trail.world.ground(first.x, first.z) + 1.6, first.z)
      camera.position.copy(near).sub(target).setLength(500).add(target)
      camera.updateMatrixWorld()
      actor.update(4)
      trackCreature('bigfoot', marker)
      expect(marker).toHaveBeenCalledOnce()
      camera.position.copy(near)
      camera.updateMatrixWorld()
      actor.update(5)
      expect(actor.root.visible).toBe(true)
      expect(wildlifeCompanyAt(first.x + 45, first.z, ctx.data.size)).toBe(true)
      expect(actor.trail && !actor.trail.redwoods && actor.trail.parking).toEqual(trail.parking)
      expect(actor.walker?.pose.moving).toBe(true)
    } finally {
      actor?.dispose()
      setDayClock(roomSeconds)
    }
    const first = at(trail.line, -trail.half)
    expect(wildlifeCompanyAt(first.x, first.z, ctx.data.size)).toBe(false)
    expect(systems.size).toBe(0)
    expect(scene.getObjectByName('Alpine tree line')).toBeUndefined()
  })

  it('keeps walking through the glance and lands on the same pose when scrubbed', () => {
    for (const study of [0, 1, 2] as const) {
      const model = createBigfoot({ study })
      try {
        const species = bigfootSpecies(study)
        const head = model.root.getObjectByName('Skull')!
        const facing = () => new THREE.Vector3(1, 0, 0).transformDirection(head.matrixWorld)
        const pose = (t: number) => {
          model.update(t)
          model.object.updateMatrixWorld(true)
          return facing()
        }
        const before = pose(6.5), z = model.root.position.z
        const turned = pose(8.5)
        expect(model.root.position.z - z).toBeCloseTo(2 * species.walk.speed)
        expect(before.dot(turned)).toBeLessThan(.7)
        pose(.3)
        expect(pose(8.5).distanceTo(turned)).toBeLessThan(1e-5)
        expect(species.fast.speed).toBe(species.walk.speed)
      } finally { model.dispose() }
    }
  })

  it('shows the same walker at all distances within the family budget', () => {
    for (const mobile of [false, true]) {
      const model = createBigfoot({ mobile })
      try {
        for (const level of [0, 1, 2] as const) {
          model.setLevel(level)
          const shown = model.object.children.filter(m => m instanceof THREE.SkinnedMesh && m.visible)
          expect(shown.length).toBeGreaterThan(0)
          expect(model.triangles[level]).toBeLessThanOrEqual([mobile ? 9000 : 24000, mobile ? 4000 : 6000, 1300][level])
        }
      } finally { model.dispose() }
    }
  })
})

function valley(seed: number) {
  const alpine = planetById('alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  const data = sharedTerrain(seed, { ...settings, spaceBases: 2 })
  const trail = planBigfoot({ data, sampler: new HeightSampler(data) })
  if (!trail?.redwoods) throw Error('No redwood patrol on Alpine ' + seed)
  const { member, group, world } = trail
  const leg = member.legs[1]
  const rest = leg.start + leg.pre + leg.move + leg.post + 4 - group.phase + group.cycle
  const { x, z } = group.stops[0]
  const tree = trail.redwoods.reduce((a, b) => Math.hypot(x - a.x, z - a.z) < Math.hypot(x - b.x, z - b.z) ? a : b)
  const d = Math.hypot(x - tree.x, z - tree.z), dx = (x - tree.x) / d, dz = (z - tree.z) / d
  const car = { id: 1, x: x + 13 * dx, z: z + 13 * dz, y: world.ground(x, z) + .6, vx: 0, vz: 0, hull: 2, honked: false }
  return { trail, data, tree, car, rest, dx, dz }
}

describe('Alpine redwood patrol and hollow home (#1385)', () => {
  it.each([856324, 373048, 894493, 4242])('keeps Bigfoot under real redwood cover between round trips on %i', seed => {
    const { trail, data } = valley(seed)
    const shade = groveShade(data)!, { group, world, member, plan } = trail
    const pose = newCreaturePose(2)
    let home = 0, samples = 0
    for (let t = 0; t < group.cycle; t += 2) {
      creaturePose(plan, 0, 0, t, world.ground, pose)
      if (shade.at(pose.x, pose.z) >= .5) home++
      samples++
      if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)) throw Error('Invalid walk')
    }
    expect(home / samples).toBeGreaterThanOrEqual(.85)
    const away = member.legs.filter(l => group.stops[l.to].activity !== 'rest')
    expect(away.length).toBeGreaterThan(0)
    for (const leg of away) {
      const goal = group.stops[leg.to]
      expect(shade.at(goal.x, goal.z)).toBeLessThan(.5)
      const hour = hourWhere(member.x, data.size, leg.start + leg.pre + leg.move + leg.post - group.phase)
      if (goal.activity === 'look') {
        expect(world.ground(goal.x, goal.z)).toBeGreaterThan(world.ground(member.x, member.z))
        expect(hour >= 20 || hour < 5).toBe(true)
      } else if (goal.activity === 'graze') expect(hour > 7 && hour < 17).toBe(true)
      const next = member.legs[member.legs.indexOf(leg) + 1]
      expect(next.to).toBe(0)
      expect(next.path.x.at(-1)).toBeCloseTo(member.x)
      expect(next.path.z.at(-1)).toBeCloseTo(member.z)
    }
  })

  it('keeps the home off his feet on every outing, including the night walk', () => {
    const { trail, data } = valley(373048)
    const site = drain(bigfootHomeSite(trail, data))
    if (!site?.hollow || !site.plants.length) throw Error('Missing Sierra home')
    expect(trail.redwoods).toContain(site.hollow.tree)
    // A fir between the driver and the scar used to fill the entire frame.
    // Project onto the finite approach, including both ends and the world seam.
    const { approach, tree } = site.hollow, { trees, size } = data
    const vx = approach.x - site.hollow.x, vz = approach.z - site.hollow.z
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      const kind = trees[i + 4]
      if (!stems[kind]) continue
      const x = wrapDelta(site.hollow.x, trees[i], size), z = wrapDelta(site.hollow.z, trees[i + 2], size)
      if (Math.hypot(x, z) > 40 || Math.hypot(x + site.hollow.x - tree.x, z + site.hollow.z - tree.z) < .01) continue
      const t = Math.min(1, Math.max(0, (vx * x + vz * z) / (vx * vx + vz * vz)))
      const slot = data.treeOriginalSlots?.[i / TREE_STRIDE] ?? i / TREE_STRIDE
      const stem = stemCircle(kind, trees[i + 3], hash2(slot, 7, data.seed), true)
      const reach = kind === SPECIES.alpineFir || kind === SPECIES.alpineHemlock ? 5 * stem.girth : stem.radius
      expect(Math.hypot(x - t * vx, z - t * vz)).toBeGreaterThan(reach)
    }
    const { world, member } = trail
    for (const p of site.solids) {
      // The root flare is the only part that encloses a living tree.
      if (p !== site.hollow.skirt) expect(world.clear!(p.x, p.z, p.radius)).toBe(true)
      for (const path of trail.paths) for (let i = 0; i < path.n; i++) {
        if (Math.hypot(path.x[i] - p.x, path.z[i] - p.z) < member.spec.species.radius + p.radius)
          throw Error('The trail crosses a fixture')
      }
    }
    for (const p of [site.log, site.stand, ...site.plants])
      expect(p.y).toBeCloseTo(world.ground(p.x, p.z))
  })

  it('keeps the trunk rooted through each handover and leaves water to the terrain', () => {
    const { trail, data } = valley(373048)
    const site = drain(bigfootHomeSite(trail, data))!
    const h = site.hollow!
    if (site.shore) {
      const { x, y, z } = site.shore
      expect(y).toBeGreaterThan(trail.world.ground(x, z))
      expect(freshwaterLakesOf(data).some(l => l.elevation === y && Math.hypot(x - l.x, z - l.z) < l.radius)).toBe(true)
    }
    for (const detail of ['near', 'mid', 'far'] as const) {
      const { body, finds } = drain(carveHome(site, trail.world.ground, detail, data.settings.look))
      try {
        const pos = body.getAttribute('position')
        let buried = false, joined = false
        for (let i = 0; i < pos.count; i++) {
          const x = site.log.x + pos.getX(i), z = site.log.z + pos.getZ(i), y = site.log.y + pos.getY(i)
          const r = Math.hypot(x - h.tree.x, z - h.tree.z)
          if (r < h.tree.bark && y > h.y + 3.5) joined = true
          if (r > h.tree.radius && r < h.tree.radius + 3 && y < trail.world.ground(x, z)) buried = true
        }
        if (!Number.isFinite(body.boundingSphere?.radius)) throw Error('Broken redwood')
        expect(buried && joined).toBe(true)
      } finally {
        body.dispose()
        finds?.dispose()
      }
    }
  })

  it.each([373048, 856324, 894493, 4242])('reaches the shelf and exchanges one find each round wherever a hollow is built on %i', seed => {
    const { trail, data } = valley(seed)
    const site = drain(bigfootHomeSite(trail, data))!
    if (!site.hollow) return
    const day = prepareHomeDay(trail, site, data.size)!
    const h = site.hollow, stations = LEVIATHAN_SHAPE.stations
    const beam = Math.max(...stations.map(s => s.belt[0]))
    const length = stations[stations.length - 1].z - stations[0].z
    const path = site.shelfWalk![0].path
    const direct = Math.hypot(path.x[0] - path.x[path.n - 1], path.z[0] - path.z[path.n - 1])
    expect(path.length).toBeLessThanOrEqual(2 * direct)
    for (const p of site.solids) if (p.low) {
      // A saved vehicle can start in the doorway before the house loads.
      // Its tail must clear the mouth before its nose meets the log.
      const x = p.x - h.x, z = p.z - h.z
      const along = x * h.dx + z * h.dz, across = Math.abs(x * h.dz - z * h.dx)
      if (along >= -p.radius && along <= length + p.radius) expect(across - p.radius).toBeGreaterThan(beam)
      for (let i = 0; i < path.n; i++) {
        if (Math.hypot(path.x[i] - p.x, path.z[i] - p.z) < p.radius + trail.member.spec.species.radius)
          throw Error('The log or a seedling blocks the shelf')
      }
    }
    const walker = bigfootWalker(trail, data.size, day)
    const { cycle, phase } = trail.group
    let completed = 0
    for (const w of day.windows) {
      if (!Number.isFinite(w.shelf)) continue
      const reach = cycle - phase + w.start + w.shelf
      walker.advance(reach + 1, [], [])
      const before = day.places
      expect(day.atShelf).toBeCloseTo(1)
      walker.advance(reach + 12, [], [])
      expect(day.atShelf).toBeCloseTo(12)
      expect(day.places.slice(0, 3)).toContain(before[3])
      expect(before.slice(0, 3)).toContain(day.places[3])
      completed++
    }
    expect(completed).toBeGreaterThan(0)
  })

  // Somebody builds by the log and he is made again out of the walk he had (#542). His day at the hollow was once written into
  // that walk itself, and a second day on top of the first broke off with an error: no Bigfoot until the page was loaded again.
  it.each([373048, 794358])('keeps his timetable when he is made again out of the same walk on %i', seed => {
    const { trail, data } = valley(seed), site = drain(bigfootHomeSite(trail, data))!
    const made = () => {
      const again = trail.again!()
      return { ...again, day: prepareHomeDay({ ...trail, ...again }, site, data.size)! }
    }
    const first = made(), next = made()
    expect(first.day.windows.length).toBeGreaterThan(0)
    expect(next.day.windows).toEqual(first.day.windows)
    expect(next.member.legs).toEqual(first.member.legs)
    expect(next.group.stops).toEqual(first.group.stops)
  })

  it('keeps a blocked find in hand and agrees with a late guest after the next exchange', () => {
    function observer() {
      const { trail, data } = valley(373048)
      const site = drain(bigfootHomeSite(trail, data))!
      const day = prepareHomeDay(trail, site, data.size)!
      const walker = bigfootWalker(trail, data.size, day)
      return { day, walker, group: trail.group }
    }
    const first = observer(), late = observer()
    const { day, walker, group } = first
    const { x, y, z } = day.site.hollow!
    const car = { id: 1, x, y: y + .5, z, hull: 2 }
    const windows = day.windows.filter(w => Number.isFinite(w.shelf))
    expect(windows.length).toBeGreaterThan(0)
    const t = group.cycle - group.phase + windows[0].start + windows[0].shelf
    const next = t + (windows[1] ? windows[1].start + windows[1].shelf - windows[0].start - windows[0].shelf : group.cycle)
    walker.advance(t + 1, [], [car])
    expect(day.waiting).toBe(true)
    const carried = day.places[3]
    walker.advance(t + 10, [], [car])
    expect(day.places[3]).toBe(carried)
    late.walker.advance(t + 10, [], [])
    expect(late.day.places).not.toEqual(day.places)
    walker.advance(next + 1, [], [])
    expect(day.places[3]).toBe(carried)
    for (let i = 0; i <= 240; i++) {
      const at = next + 1 + i / 20
      walker.advance(at, [], [])
      late.walker.advance(at, [], [])
      expect(day.atShelf).toBeCloseTo(at - next)
      expect([...day.places].sort()).toEqual([0, 1, 2, 3])
      expect(walker.pose.x).toBeCloseTo(late.walker.pose.x)
      expect(walker.pose.z).toBeCloseTo(late.walker.pose.z)
    }
    expect(day.places).toEqual(late.day.places)
    expect(day.places[3]).not.toBe(carried)
  })

  it('lets a saved driver out and blocks driving back into the hollow', async () => {
    await initPhysics()
    const { trail, data } = valley(373048)
    const site = drain(bigfootHomeSite(trail, data))!
    const h = site.hollow!
    const world = createWorld(0)
    try {
      const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(h.x, h.y + .6, h.z))
      world.createCollider(RAPIER.ColliderDesc.ball(.62), car)
      const before = world.colliders.len(), house = homeSolids(world, data.size, site)
      const drive = (speed: number) => {
        car.setLinvel({ x: speed * h.dx, y: 0, z: speed * h.dz }, true)
        for (let i = 0; i < 30; i++) {
          house.syncColliders(car, [])
          world.step()
        }
        const p = car.translation()
        return (p.x - h.x) * h.dx + (p.z - h.z) * h.dz
      }
      expect(drive(6)).toBeGreaterThan(3)
      expect(drive(-10)).toBeGreaterThan(.6)
      house.dispose()
      expect(world.colliders.len()).toBe(before)
    } finally { world.free() }
  })

  it('keeps fronds out of the room across the world seam and restores them when it leaves', () => {
    const camera = new THREE.PerspectiveCamera()
    camera.position.x = 511
    const material = new THREE.MeshStandardNodeMaterial()
    const ferns = new GroveFerns(Float32Array.of(-511, 0, 0, 1, 0, 508, 0, 0, 1, 0), 1024, material)
    try {
      ferns.update(camera, null, 200)
      expect(ferns.stats.near).toBe(2)
      ferns.update(camera, null, 200, [{ x: 511, z: 0, radius: 1 }])
      expect(ferns.stats.near).toBe(1)
      ferns.update(camera, null, 200)
      expect(ferns.stats.near).toBe(2)
    } finally {
      ferns.dispose()
      material.dispose()
    }
  })

  it('stops on dry ground within reach of lake water at twilight', () => {
    const { trail, data } = valley(1)
    const { member, world, group } = trail
    const stop = group.stops.findIndex(s => s.activity === 'drink')
    expect(stop).toBeGreaterThan(0)
    const { x, z } = group.stops[stop]
    const lake = freshwaterLakesOf(data).find(l => Math.hypot(l.x - x, l.z - z) <= l.radius + 4)!
    const d = Math.hypot(lake.x - x, lake.z - z)
    expect(world.ground(x, z)).toBeGreaterThan(lake.elevation)
    expect(world.ground(x + 4 * (lake.x - x) / d, z + 4 * (lake.z - z) / d)).toBeLessThan(lake.elevation)
    const leg = member.legs.find(l => l.to === stop)!
    const hour = hourWhere(member.x, data.size, leg.start + leg.pre + leg.move + leg.post - group.phase)
    expect(Math.abs(hour - daylightWhere(member.z, data.size).sunset)).toBeLessThan(.5)
  })

  it.each(['rush', 'toot', 'park'])('replays a %s on the same feet and with the same gesture for a late observer', action => {
    // By his first stop on 373048 stands a redwood he can get behind. Where none is in reach, as on 856324, he steps aside instead.
    const { trail, data, tree, car, rest, dx, dz } = valley(action === 'rush' ? 373048 : 856324)
    if (action === 'rush') { car.vx = -9 * dx; car.vz = -9 * dz }
    car.honked = action === 'toot'
    const walker = bigfootWalker(trail, data.size)
    const events: CreatureEvent[] = []
    resetCreatureEvents()
    setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => events.push(e) })
    try {
      for (let i = 0; i <= 80 && !events.length; i++) walker.advance(rest + i / 10, [car], [car])
      expect(events).toHaveLength(1)
      const record = decodeCreatureEvent(encodeCreatureEvent(events[0]))!
      if (car.honked) expect(record.start - rest).toBeLessThan(2)
      receiveCreatureEvent(record)
      walker.advance(record.start, [], [])
      const trip = walker.state.trip!
      const late = bigfootWalker(trail, data.size)
      const hold = asideUntil(trip) - trip.hold
      let gesture = 0
      for (let t = record.start + .1; t < record.end; t += .1) {
        walker.advance(t, [], [])
        const { pose, look } = walker
        if (!trail.world.clear!(pose.x, pose.z, trail.member.spec.species.radius)) throw Error('Entered a trunk')
        if (!Number.isFinite(pose.y + pose.yaw + look.tilt + look.wave)) throw Error('Invalid posture')
        if (t < hold) continue
        if (!late.state.trip) receiveCreatureEvent(record)
        late.advance(t, [], [])
        expect(late.pose.x).toBeCloseTo(pose.x)
        expect(late.pose.z).toBeCloseTo(pose.z)
        expect(late.look.wave).toBe(look.wave)
        expect(late.look.rock).toBe(look.rock)
        gesture = Math.max(gesture, action === 'rush' ? Math.abs(look.rock!) : look.wave)
      }
      expect(gesture).toBeGreaterThan(0)
      const { x, z } = trip.far
      if (action === 'rush') {
        expect(trip.gaze).toBe(false)
        expect((x - tree.x) * dx + (z - tree.z) * dz).toBeLessThan(-tree.radius)
        expect(Math.abs((x - tree.x) * dz - (z - tree.z) * dx)).toBeLessThan(tree.radius)
      } else {
        expect(trip.gaze).toBe(true)
        const d = Math.hypot(x - car.x, z - car.z)
        expect(d).toBeGreaterThanOrEqual(7)
        expect(d).toBeLessThanOrEqual(12)
      }
    } finally {
      setCreatureRoom(undefined)
      resetCreatureEvents()
    }
  })
})
