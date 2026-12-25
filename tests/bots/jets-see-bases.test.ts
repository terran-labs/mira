/**
 * Bot jets see space bases (#1208).
 *
 * The bug it catches: a bot jet read only the terrain on its way somewhere, so a base standing between
 * it and its place was flown into. Each flight sends a jet past a base's real collider with the base
 * squarely in the way, on every design, from two sides, the way a bot travels: to hold a place, and
 * wandering on wings.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { Mind } from '../../src/bots/mind/Mind'
import { createNavigator } from '../../src/bots/nav/grid'
import { createJetPilot } from '../../src/bots/pilot/jet'
import { Jet } from '../../src/vehicles/Jet'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { spaceBaseTop } from '../../src/world/architecture/baseFootprint'
import { ARES_BASE_IDS, BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, type SpaceBaseArchetypeId } from '../../src/world/architecture/grammar'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

const DESIGNS: readonly SpaceBaseArchetypeId[] = [...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS, ...ARES_BASE_IDS, 'tropic-harbour', 'shard-crown']
const START = 330

interface Flight { hits: number; first: string; arrived: number; seconds: number; high: number; path: number; hang: number }

function fly(id: SpaceBaseArchetypeId | null, act: 'hold' | 'explore', angle: number, aside: number, startY: number): Flight {
  const w = testWorld(() => 0, 1400, 20)
  const solid = new Set<number>()
  if (id) {
    const plan = generateWorldSpaceBase(id, 1, 42)
    const before = new Set<number>()
    w.world.forEachCollider(c => before.add(c.handle))
    attachSpaceBaseCollider(w.world, buildSpaceBaseGeometry(plan, 1))
    w.world.forEachCollider(c => { if (!before.has(c.handle)) solid.add(c.handle) })
    const topY = spaceBaseTop({ y: 0, plan })
    // As ProceduralTerrain.staticObstacles lists a base.
    w.terrain.staticObstacles = () => [{ x: 0, z: 0, radius: plan.footprintRadius + 6, topY, airOnly: true }]
  }
  w.world.step()
  const dx = Math.cos(angle), dz = Math.sin(angle), ox = -dz * aside, oz = dx * aside
  const jet = new Jet(w.game, w.terrain, new THREE.Vector3(ox - dx * START, startY, oz - dz * START), Math.atan2(-dx, -dz))
  jet.isLocal = false; jet.botDriven = true
  const pilot = createJetPilot(jet, w.terrain)
  const mind = new Mind(jet, w.terrain, pilot, { seed: `jets:${id}`, navigator: createNavigator(w.terrain) })
  const goal = { x: ox + dx * START, y: 0, z: oz + dz * START }
  mind.hold(goal, 20, 1e4)
  // The same journey on wings, as a bot that explores makes it.
  if (act === 'explore') mind.activity.kind = 'explore'
  const hull: RAPIER.Collider[] = []
  for (let k = 0; k < jet.body.numColliders(); k++) hull.push(jet.body.collider(k))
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
      let touching = false
      if (Math.hypot(p.x, p.z) < 160) for (const c of hull) w.world.contactPairsWith(c, other => {
        if (solid.has(other.handle)) w.world.contactPair(c, other, m => { for (let k = 0; k < m.numContacts(); k++) if (m.contactDist(k) < .05) touching = true })
      })
      if (touching) { if (!hits) first = `${p.x.toFixed(0)},${p.y.toFixed(0)},${p.z.toFixed(0)} at ${Math.hypot(v.x, v.y, v.z).toFixed(0)} m/s`; hits++ }
      if (Math.hypot(p.x - goal.x, p.z - goal.z) < 40) { arrived = t; break }
    }
  } finally { jet.dispose(); w.free() }
  return { hits, first, arrived, seconds: t, high, path, hang }
}

describe('bot jets see space bases (#1208)', () => {
  for (const act of ['hold', 'explore'] as const) {
    it(`${act}: open country, no base`, () => {
      const r = fly(null, act, 0.4, 0, 14)
      if (process.env.JET_LOG) console.log(`JET ${act} none arrived ${r.arrived.toFixed(1)} s high ${r.high.toFixed(0)} path ${r.path.toFixed(0)} hang ${r.hang.toFixed(1)}`)
      expect(r.arrived).toBeLessThan(90)
    })
    for (const id of DESIGNS) it(`${act}: ${id}`, () => {
      let touched = 0, lost = 0
      for (const angle of [0.4, 0.4 + Math.PI / 2]) for (const aside of [-18, 0, 18]) {
        const r = fly(id, act, angle, aside, 14)
        if (r.hits) touched++
        if (r.arrived === Infinity) lost++
        if (process.env.JET_LOG) console.log(`JET ${act} ${id} angle ${angle.toFixed(1)} aside ${aside} hits ${r.hits} ${r.first} arrived ${r.arrived.toFixed(1)} s high ${r.high.toFixed(0)} path ${r.path.toFixed(0)} hang ${r.hang.toFixed(1)}`)
      }
      expect(touched, `${touched} of 6 flights touched the ${id}`).toBe(0)
      expect(lost, `${lost} of 6 flights never arrived`).toBe(0)
    }, 60_000)
  }
})
