/**
 * Bot jets see space bases (#1208).
 *
 * The bug it catches: a bot jet read only the terrain on its way somewhere, so a base standing between
 * it and its place was flown into. Each flight sends a jet past a base's real collider with the base
 * squarely in the way, on every design, from two sides, the way a bot travels: to hold a place, and
 * wandering on wings. Then a jet keeps up with somebody parked at the base, where it has to come down
 * among the towers without touching one: hanging above the highest would leave them alone.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { Mind } from '../../src/bots/mind/Mind'
import { createNavigator } from '../../src/bots/nav/grid'
import { createJetPilot } from '../../src/bots/pilot/jet'
import { createVehicle } from '../../src/vehicles'
import { Jet } from '../../src/vehicles/Jet'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { spaceBaseSolids, spaceBaseTop } from '../../src/world/architecture/baseFootprint'
import { ARES_BASE_IDS, BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, type SpaceBaseArchetypeId } from '../../src/world/architecture/grammar'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

const DESIGNS: readonly SpaceBaseArchetypeId[] = [...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, ...ARES_BASE_IDS, 'tropic-harbour', 'shard-crown']
const START = 330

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
    // As ProceduralTerrain.staticObstacles lists a base: the whole, then its parts.
    const base = { x: 0, y: 0, z: 0, yaw: 0, plan: made, footprintRadius: made.footprintRadius, plinthRadius: 0 } as unknown as SpaceBasePlacement
    const listed = [{ x: 0, z: 0, radius: made.footprintRadius + 6, topY: spaceBaseTop(base), airOnly: true },
      ...spaceBaseSolids(base).map(d => ({ x: d.x, z: d.z, radius: d.r, topY: d.top, groundOnly: true }))]
    w.terrain.staticObstacles = () => listed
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

const LOG = process.env.JET_LOG
describe('bot jets see space bases (#1208)', () => {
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
  for (const place of ['pad', 'road'] as const) for (const id of DESIGNS) it(`keeps somebody company at the ${place}: ${id}`, () => {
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
})
