/**
 * Bot jets see space bases (#1208).
 *
 * The bug it catches: a bot jet read only the terrain on its way somewhere, so a base standing between
 * it and its place was flown into. Each flight sends a jet past a base's real collider with the base
 * squarely in the way, on every design, from two sides, the way a bot travels: to hold a place, and
 * wandering on wings. Then a jet keeps up with somebody parked at the base, where it has to come down
 * among the towers without touching one: hanging above the highest would leave them alone. And a jet
 * sent to hold a hill beside a base stays on it: climbing for a tower behind its place would lose it.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { computeHillZone } from '../../src/modes/hill'
import { Mind } from '../../src/bots/mind/Mind'
import { createNavigator } from '../../src/bots/nav/grid'
import { createJetPilot } from '../../src/bots/pilot/jet'
import { createVehicle } from '../../src/vehicles'
import { Jet } from '../../src/vehicles/Jet'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { spaceBaseOverhangs, spaceBaseSolids, spaceBaseTop } from '../../src/world/architecture/baseFootprint'
import { ARES_BASE_IDS, BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, type SpaceBaseArchetypeId, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'
import type { TerrainStaticObstacle } from '../../src/world/Terrain'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

const DESIGNS: readonly SpaceBaseArchetypeId[] = [...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, ...ARES_BASE_IDS, 'tropic-harbour', 'shard-crown']
/** The four that differ most: lowest, tallest, widest, and one of leaning blades. */
const FEW: readonly SpaceBaseArchetypeId[] = ['geodesic-overpass', 'celestial-onion-citadel', 'tropic-harbour', 'shard-crown']
const START = 330

type Listed = TerrainStaticObstacle[]
/** A base in the middle, as ProceduralTerrain.staticObstacles lists it: the whole, its parts, and what they hold out over open ground. */
function listed(plan: SpaceBasePlan): Listed {
  const base = { x: 0, y: 0, z: 0, yaw: 0, plan, footprintRadius: plan.footprintRadius, plinthRadius: 0 } as unknown as SpaceBasePlacement
  return [{ x: 0, z: 0, radius: plan.footprintRadius + 6, topY: spaceBaseTop(base), airOnly: true },
    ...spaceBaseSolids(base).map(d => ({ x: d.x, z: d.z, radius: d.r, topY: d.top, groundOnly: true })),
    ...spaceBaseOverhangs(base).map(d => ({ x: d.x, z: d.z, radius: d.r, topY: d.top, airOnly: true, groundOnly: true }))]
}

/** Flat ground with a base in the middle, and a bot's jet at the start of a leg. */
function stage(id: SpaceBaseArchetypeId | null, x: number, z: number, y: number, heading: number) {
  const w = testWorld(() => 0, 1400, 20)
  const solid = new Set<number>()
  if (id) {
    const made = generateWorldSpaceBase(id, 1, 42)
    const before = new Set<number>()
    w.world.forEachCollider(c => before.add(c.handle))
    attachSpaceBaseCollider(w.world, buildSpaceBaseGeometry(made, 1))
    w.world.forEachCollider(c => { if (!before.has(c.handle)) solid.add(c.handle) })
    const things = listed(made)
    w.terrain.staticObstacles = () => things
  }
  w.world.step()
  const jet = new Jet(w.game, w.terrain, new THREE.Vector3(x, y, z), heading)
  jet.isLocal = false; jet.botDriven = true
  const mind = new Mind(jet, w.terrain, createJetPilot(jet, w.terrain), { seed: `jets:${id}`, navigator: createNavigator(w.terrain) })
  const hull: RAPIER.Collider[] = []
  for (let k = 0; k < jet.body.numColliders(); k++) hull.push(jet.body.collider(k))
  const touching = () => {
    let hit = false
    for (const c of hull) w.world.contactPairsWith(c, other => {
      if (solid.has(other.handle)) w.world.contactPair(c, other, m => { for (let k = 0; k < m.numContacts(); k++) if (m.contactDist(k) < .05) hit = true })
    })
    return hit
  }
  return { w, jet, mind, touching }
}

const where = (p: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }) => `${p.x.toFixed(0)},${p.y.toFixed(0)},${p.z.toFixed(0)} at ${Math.hypot(v.x, v.y, v.z).toFixed(0)} m/s`

function fly(id: SpaceBaseArchetypeId | null, act: 'hold' | 'explore', angle: number, aside: number, startY: number) {
  const dx = Math.cos(angle), dz = Math.sin(angle), ox = -dz * aside, oz = dx * aside
  const { w, jet, mind, touching } = stage(id, ox - dx * START, oz - dz * START, startY, Math.atan2(-dx, -dz))
  const goal = { x: ox + dx * START, y: 0, z: oz + dz * START }
  mind.hold(goal, 20, 1e4)
  // The same journey on wings, as a bot that explores makes it.
  if (act === 'explore') mind.activity.kind = 'explore'
  let hits = 0, first = '', arrived = Infinity, high = 0, path = 0, hang = 0, t = 0
  let lx = jet.body.translation().x, lz = jet.body.translation().z
  try {
    for (let i = 0; i < 90 / FIXED_DT; i++) {
      mind.step(FIXED_DT, jet.input)
      jet.fixedUpdate(FIXED_DT); w.world.step(); jet.postPhysics(FIXED_DT)
      t += FIXED_DT
      const p = jet.body.translation(), v = jet.body.linvel()
      if (!Number.isFinite(p.x + p.y + p.z)) throw new Error('not finite')
      path += Math.hypot(p.x - lx, p.z - lz); lx = p.x; lz = p.z
      high = Math.max(high, p.y)
      if (Math.hypot(v.x, v.z) < 2 && Math.hypot(p.x - goal.x, p.z - goal.z) > 60) hang += FIXED_DT
      if (Math.hypot(p.x, p.z) < 160 && touching()) { if (!hits) first = where(p, v); hits++ }
      if (Math.hypot(p.x - goal.x, p.z - goal.z) < 40) { arrived = t; break }
    }
  } finally { jet.dispose(); w.free() }
  return { hits, first, arrived, high, path, hang }
}

/** Somebody stands at the base, and a jet from the far side of it keeps them company for a minute and a half. */
function company(id: SpaceBaseArchetypeId, place: 'pad' | 'road', turn: number) {
  const plan = generateWorldSpaceBase(id, 1, 42)
  // The arrival pad, or ground just off the base; or halfway along its longest road.
  const roads = plan.primitives.flatMap(p => 'points' in p && Array.isArray(p.points) ? [p.points as readonly (readonly [number, number, number])[]] : [])
  const long = roads.sort((p, q) => q.length - p.length)[0], mid = long[Math.floor(long.length / 2)]
  const pad = plan.arrivalDisc ?? { x: plan.footprintRadius + 12, y: 0, z: 0 }
  const [x, y, z] = place === 'pad' ? [pad.x, 0, pad.z] : mid
  const a = Math.atan2(-z, -x) + turn
  const { w, jet, mind, touching } = stage(id, x + Math.cos(a) * START, z + Math.sin(a) * START, 14, Math.atan2(Math.cos(a), Math.sin(a)))
  const friend = createVehicle(w.game, w.terrain, 'buggy', new THREE.Vector3(x, y + 1.5, z))
  friend.isLocal = false
  let hits = 0, first = '', came = Infinity, low = Infinity, t = 0
  try {
    for (let i = 0; i < 90 / FIXED_DT; i++) {
      // The bot's brain says it again each time the mind has had enough (BotBrain, chasing).
      if (mind.activity.kind !== 'follow') mind.pursue(friend, 30)
      mind.step(FIXED_DT, jet.input)
      jet.fixedUpdate(FIXED_DT); friend.fixedUpdate(FIXED_DT); w.world.step(); jet.postPhysics(FIXED_DT); friend.postPhysics(FIXED_DT)
      t += FIXED_DT
      const p = jet.body.translation(), q = friend.body.translation()
      if (!Number.isFinite(p.x + p.y + p.z)) throw new Error('not finite')
      if (touching()) { if (!hits) first = where(p, jet.body.linvel()); hits++ }
      if (Math.hypot(p.x - q.x, p.z - q.z) < 45) { came = Math.min(came, t); low = Math.min(low, p.y) }
    }
  } finally { jet.dispose(); friend.dispose(); w.free() }
  return { hits, first, came, low, top: spaceBaseTop({ y: 0, plan }) }
}

/** A jet holds a hill (King of the Hill) 40 m off the edge of a base, from the open side or from across it. */
function hill(id: SpaceBaseArchetypeId, angle: number, across: boolean) {
  const reach = generateWorldSpaceBase(id, 1, 42).footprintRadius + 40, way = across ? -1 : 1
  const x = Math.cos(angle) * reach, z = Math.sin(angle) * reach
  const { w, jet, mind, touching } = stage(id, x + Math.cos(angle) * START * way, z + Math.sin(angle) * START * way, 14, Math.atan2(Math.cos(angle) * way, Math.sin(angle) * way))
  const zone = computeHillZone({ heightAt: () => 0, spawnPoint: () => ({ position: { x, z } }) })
  mind.hold({ x, y: 0, z }, 14, 1e4)
  let hits = 0, off = 0, high = 0
  try {
    for (let t = 0; t < 110; t += FIXED_DT) {
      mind.step(FIXED_DT, jet.input)
      jet.fixedUpdate(FIXED_DT); w.world.step(); jet.postPhysics(FIXED_DT)
      const p = jet.body.translation()
      if (touching()) hits++
      if (t < 80) continue
      high = Math.max(high, p.y)
      if (p.y > zone.yMax || Math.hypot(p.x - x, p.z - z) > zone.outer) off += FIXED_DT
    }
  } finally { jet.dispose(); w.free() }
  return { hits, off, high }
}

const LOG = process.env.JET_LOG
describe('bot jets see space bases (#1208)', () => {
  // A blade 72 m tall leans 16 m and a dome swells past its drum. A list of where things stand missed both.
  for (const id of DESIGNS) it(`lists all a jet could touch: ${id}`, () => {
    const plan = generateWorldSpaceBase(id, 1, 42), [whole, ...parts] = listed(plan), v = buildSpaceBaseGeometry(plan, 1).collider.vertices
    let missed = 0, worst = '', most = 0, outside = 0
    for (let i = 0; i < v.length; i += 3) {
      const [x, y, z] = [v[i], v[i + 1], v[i + 2]]
      // Lower than any bot jet flies over open ground.
      if (y < 8) continue
      outside = Math.max(outside, Math.hypot(x, z) - whole.radius, y - whole.topY)
      const off = Math.min(...parts.map(o => Math.max(Math.hypot(x - o.x, z - o.z) - o.radius, y - o.topY)))
      if (off > 2) { missed++; if (off > most) { most = off; worst = `${off.toFixed(1)} m outside at ${x.toFixed(0)},${y.toFixed(0)},${z.toFixed(0)}` } }
    }
    if (LOG) console.log(`LISTED ${id} corners ${v.length / 3} missed ${missed} ${worst} outside the whole ${outside.toFixed(1)}`)
    expect(missed, `corners the list leaves out, the worst ${worst}`).toBe(0)
    expect(outside, 'm outside the whole base').toBeLessThan(2)
  })
  for (const act of ['hold', 'explore'] as const) {
    it(`${act}: open country, no base`, () => {
      const r = fly(null, act, 0.4, 0, 14)
      if (LOG) console.log(`JET ${act} none arrived ${r.arrived.toFixed(1)} s high ${r.high.toFixed(0)} path ${r.path.toFixed(0)} hang ${r.hang.toFixed(1)}`)
      expect(r.arrived).toBeLessThan(90)
    })
    for (const id of DESIGNS) it(`${act}: ${id}`, () => {
      let touched = 0, lost = 0
      for (const angle of [0.4, 0.4 + Math.PI / 2]) for (const aside of [-18, 0, 18]) {
        const r = fly(id, act, angle, aside, 14)
        if (r.hits) touched++
        if (r.arrived === Infinity) lost++
        if (LOG) console.log(`JET ${act} ${id} angle ${angle.toFixed(1)} aside ${aside} hits ${r.hits} ${r.first} arrived ${r.arrived.toFixed(1)} s high ${r.high.toFixed(0)} path ${r.path.toFixed(0)} hang ${r.hang.toFixed(1)}`)
      }
      expect(touched, `${touched} of 6 flights touched the ${id}`).toBe(0)
      expect(lost, `${lost} of 6 flights never arrived`).toBe(0)
    }, 60_000)
  }
  for (const place of ['pad', 'road'] as const) for (const id of FEW) it(`keeps somebody company at the ${place}: ${id}`, () => {
    let touched = 0, away = 0, above = 0
    for (const turn of [0, 1.2, -1.2]) {
      const r = company(id, place, turn)
      if (r.hits) touched++
      if (r.came === Infinity) away++
      if (r.low > r.top) above++
      if (LOG) console.log(`COMPANY ${place} ${id} turn ${turn} hits ${r.hits} ${r.first} came ${r.came.toFixed(1)} s low ${r.low.toFixed(0)} top ${r.top.toFixed(0)}`)
    }
    expect(touched, `${touched} of 3 jets touched the ${id}`).toBe(0)
    expect(away, `${away} of 3 jets never came near`).toBe(0)
    // A jet circles, and one pass may cross the top of a tower. One hill per base kept all three above it for good.
    expect(above, 'every jet stayed above the whole base').toBeLessThan(3)
  }, 60_000)
  for (const id of FEW) it(`holds a hill beside it: ${id}`, () => {
    for (const across of [false, true]) for (const angle of [0.4, 2.5]) {
      const r = hill(id, angle, across)
      if (LOG) console.log(`HILL ${id} ${across ? 'across' : 'open side'} angle ${angle} hits ${r.hits} off the hill ${r.off.toFixed(1)} of 30 s high ${r.high.toFixed(0)}`)
      expect(r.hits, 'touched the base').toBe(0)
      expect(r.off, 'seconds off the hill in the last thirty').toBe(0)
    }
  }, 60_000)
  // Hovering, a jet drifts a millimetre or two off its place, any way at all. That is no way ahead to climb for.
  it('asks for no climb once it is at its place, whichever way it drifts', () => {
    const { w, jet } = stage(null, 0, 0, 12, 0)
    // A base 110 m across its middle, 40 m off: at a slant, its place is outside the circle and inside its square.
    const standing = [{ x: 150, z: 0, r: 116, topY: 60, far: true }]
    try {
      jet.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      const ask = (a: number, things: typeof standing) => {
        const input = emptyInput()
        createJetPilot(jet, w.terrain).drive({ x: Math.cos(a) * 0.002, z: Math.sin(a) * 0.002, speed: 14, altitude: 12, stopWithin: 8, placeAt: 0.002, rests: true, standing: things }, input, FIXED_DT)
        return input.z
      }
      for (let k = 0; k < 48; k++) expect(ask(k * Math.PI / 24, standing), `drifting ${(k * 7.5).toFixed(1)} degrees off`).toBeCloseTo(ask(k * Math.PI / 24, []), 6)
    } finally { jet.dispose(); w.free() }
  })
})
