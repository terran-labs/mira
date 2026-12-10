/**
 * Bot jets never fly into the mountains (issue 525).
 *
 * The bug it catches: on Alpine and Badlands a bot jet flew straight into steep hillsides,
 * cliffs and the central peak instead of climbing over or turning away, worst of all while
 * towing a grappled vehicle. The hover pilot only scanned along its velocity and climbed at its
 * limit without ever slowing for a rise it could not climb in time, and the winged pilot judged
 * walls with no clearance and no allowance for a dive or a turn already under way.
 *
 * Each flight crosses the real generated island's highest peak from a few headings, in winged
 * flight (a grapple ride's goal) and in hover (a sky tow's), alone and with a load hanging on a
 * rope. The invariant: the jet's hull never touches the ground and nothing goes non-finite. How
 * high it flies, how fast and where it ends up are tuning and are not asserted.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER } from '../../../src/core/physics'
import { Jet } from '../../../src/vehicles/Jet'
import { createJetPilot } from '../../../src/bots/pilot/jet'
import type { DriveGoal } from '../../../src/bots/pilot/types'
import { island } from '../nav/fixtures'
import { testWorld } from './world'

beforeAll(initPhysics)

/** Window around the peak, metres, and the collider grid. */
const WINDOW = 1400, CELL = 4
/** Rope and load standing in for a grappled vehicle: heavier than a buggy, pulled at the jet's centre as a ridden cord is. */
const ROPE = 14, LOAD_KG = 60
const FLIGHT_S = 24

type Mode = 'wings' | 'hover'

function fly(kind: string, seed: number, mode: Mode, tow: boolean, angle: number): { contacts: number; finite: boolean; below: number } {
  const t = island(kind, seed)
  let peak = -Infinity, mx = 0, mz = 0
  const half = t.size / 2
  for (let x = -half; x < half; x += 16) for (let z = -half; z < half; z += 16) {
    const h = t.heightAt(x, z)
    if (h > peak) { peak = h; mx = x; mz = z }
  }
  const w = testWorld((x, z) => t.heightAt(x + mx, z + mz), WINDOW, CELL)
  const dx = Math.cos(angle), dz = Math.sin(angle)
  const start = mode === 'wings' ? 600 : 380
  const sx = -dx * start, sz = -dz * start
  // Start clear of the ground just ahead, so the flight is about the mountain, not the spawn.
  let sy = -Infinity
  for (let d = -24; d <= 200; d += 6) for (let o = -24; o <= 24; o += 12) {
    sy = Math.max(sy, w.terrain.heightAt(sx + dx * d - dz * o, sz + dz * d + dx * o) + 38)
  }
  const jet = new Jet(w.game, w.terrain, new THREE.Vector3(sx, sy, sz), Math.atan2(-dx, -dz))
  jet.isLocal = false
  const v0 = mode === 'wings' ? 50 : 15
  jet.body.setLinvel({ x: dx * v0, y: 0, z: dz * v0 }, true)
  let load: RAPIER.RigidBody | null = null
  if (tow) {
    load = w.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(sx, sy - ROPE, sz).setLinvel(dx * v0, 0, dz * v0))
    w.world.createCollider(RAPIER.ColliderDesc.ball(1.2).setMass(LOAD_KG), load)
    w.world.createImpulseJoint(RAPIER.JointData.rope(ROPE, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }), jet.body, load, true)
  }
  const pilot = createJetPilot(jet, w.terrain)
  const far = WINDOW / 2 - 60
  const goal: DriveGoal = mode === 'wings'
    ? { x: dx * far, z: dz * far, speed: 60, altitude: 38, special: true, keepWings: true, tow }
    : { x: dx * far, z: dz * far, speed: 18, altitude: 45, tow }

  let ground: RAPIER.Collider | null = null
  w.world.forEachCollider((c) => { if (!c.parent()) ground = c })
  const hull: RAPIER.Collider[] = []
  for (let k = 0; k < jet.body.numColliders(); k++) hull.push(jet.body.collider(k))
  let contacts = 0, finite = true, below = 0
  try {
    for (let i = 0; i < Math.round(FLIGHT_S / FIXED_DT); i++) {
      w.step(jet, pilot, goal)
      const p = jet.body.translation(), v = jet.body.linvel()
      if (!Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)) { finite = false; break }
      if (load) {
        const q = load.translation()
        if (!Number.isFinite(q.x + q.y + q.z)) { finite = false; break }
      }
      if (p.y < w.terrain.heightAt(p.x, p.z)) below++
      let touching = false
      for (const c of hull) {
        w.world.contactPair(c, ground!, (m) => {
          for (let k = 0; k < m.numContacts(); k++) if (m.contactDist(k) < .05) touching = true
        })
      }
      if (touching) contacts++
      if (Math.hypot(p.x - goal.x, p.z - goal.z) < 60) break
    }
  } finally {
    jet.dispose()
    w.free()
  }
  return { contacts, finite, below }
}

describe('bot jets clear steep terrain (issue 525)', () => {
  const headings = [0.3, 0.3 + 2 * Math.PI / 3, 0.3 + 4 * Math.PI / 3]
  for (const [kind, seed] of [['alpine', 4242], ['badlands', 4242]] as const) {
    for (const mode of ['wings', 'hover'] as const) {
      for (const tow of [false, true]) {
        it(`${kind} ${mode}${tow ? ' towing a load' : ''}: never touches the ground`, () => {
          for (const angle of headings) {
            const r = fly(kind, seed, mode, tow, angle)
            expect(r.finite, `non-finite at heading ${angle.toFixed(2)}`).toBe(true)
            expect(r.below, `below the ground at heading ${angle.toFixed(2)}`).toBe(0)
            expect(r.contacts, `hit the ground at heading ${angle.toFixed(2)}`).toBe(0)
          }
        }, 60_000)
      }
    }
  }
})
