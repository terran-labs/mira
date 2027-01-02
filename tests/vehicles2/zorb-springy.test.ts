/**
 * The springy Zorb (`zorb.lively`, #483), headless with real Rapier.
 *
 * What a player would notice if it broke, however the springy feel is tuned:
 *  - Opening on the ground lifts the vehicle off it and lets it come back to rest upright on the
 *    ball within a few seconds; the pop is positive and never more than `zorb.deployBounce`
 *    allows, the same for every vehicle kind.
 *  - On water the pop is livelier than on the ground and still bounded by its settings.
 *  - Closing leaves the vehicle to gravity from the first step: no carried, slowed descent.
 *  - Nothing tunnels into the ground, nothing is non-finite, a remote copy gets no lift.
 *  - With the preview off the shipped opening and carried set-down hold.
 * Every bound comes from the registry, so retuning moves the expectation with it.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { ZorbShield, ZORB_FLOAT_DEPTH, ZORB_REST_ALPHA, ZORB_SHRINK_SPEED, openEase, openEaseInverse } from '../../src/vehicles/zorb'
import { params } from '../../shared/params'
import { harness } from './harness'

beforeAll(initPhysics)
const PARAMS = ['zorb.lively', 'zorb.morph', 'zorb.morphTime', 'zorb.constantOpening', 'zorb.deployBounce', 'zorb.waterPop',
  'zorb.collapseTime', 'zorb.openEase', 'zorb.lockFlash', 'zorb.meltTime', 'zorb.lockWobble']
afterEach(() => { for (const id of PARAMS) params.set(id, params.get(id)?.def.default) })

const G = 9.81
const KINDS: VehicleKind[] = [...new Set<VehicleKind>([...VEHICLE_KINDS.map(k => k.kind), 'tank'])].filter(kind => kind !== 'rey')
const num = (id: string) => Number(params.get(id)!.value)
const UP = new THREE.Vector3(0, 1, 0)
const upright = (v: Vehicle) => UP.clone().applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y
const finite = (v: Vehicle) => [v.body.translation(), v.body.linvel(), v.body.angvel()].every(p => Number.isFinite(p.x + p.y + p.z))
  && Number.isFinite(v.body.rotation().w) && Number.isFinite(v.zorb.radius)
const centreY = (v: Vehicle) => v.zorb.centre(new THREE.Vector3()).y
const morphSteps = () => Math.ceil(num('zorb.morphTime') / FIXED_DT) + 1
const probe: Record<string, unknown> = {}
afterEach(() => { try { writeFileSync('/tmp/mira483-probe.json', JSON.stringify(probe, null, 1)) } catch { /* scratch only */ } })

function spawn(kind: VehicleKind, y = 2) {
  const h = harness(G)
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, y, 0))
  v.isLocal = false
  return { h, v, done() { v.dispose(); h.world.free() } }
}

/**
 * Open the Zorb on flat ground from rest and follow the ball's base (its centre less its present
 * radius, so the pop is seen even when it comes before the opening ends) from the toggle until
 * `seconds` after the ball is whole.
 */
function deployOnGround(kind: VehicleKind, seconds = 4) {
  const { h, v, done } = spawn(kind)
  try {
    h.step(v, 120)
    v.input.zorb = true
    let peak = -Infinity, low = Infinity, left = false, allFinite = true, after = -1
    const trace: number[] = []
    for (let i = 0; i < 2000 && after < Math.round(seconds / FIXED_DT); i++) {
      h.step(v)
      if (after >= 0 || (v.zorb.morphDir === 0 && v.zorb.radius === v.zorb.target)) after++
      const base = centreY(v) - v.zorb.radius
      if (i % 6 === 0) trace.push(+base.toFixed(3))
      // Before the ball reaches the ground it hangs inside it; count only once it bears.
      if (v.zorb.carried || after >= 0) { peak = Math.max(peak, base); low = Math.min(low, base) }
      if (base > 0.05 && v.zorb.radius > 0.5 * v.zorb.target) left = true
      allFinite &&= finite(v)
    }
    return { peak, low, left, allFinite, rest: centreY(v) - v.zorb.target, vy: v.body.linvel().y, up: upright(v), trace }
  } finally { done() }
}

describe('springy zorb (zorb.lively)', () => {
  it('eases its opening and the inverse undoes it', () => {
    for (const k of [1, 2, 3, 4.5]) {
      for (const s of [0, 0.1, 0.5, 0.9, 1]) expect(openEaseInverse(openEase(s, k), k)).toBeCloseTo(s, 9)
      // A burst that slows: ahead of a steady opening all the way.
      if (k > 1) expect(openEase(0.3, k)).toBeGreaterThan(0.3)
    }
    expect(Number.isFinite(openEaseInverse(2, 3) + openEaseInverse(-1, 3) + openEase(NaN, 3) * 0)).toBe(true)
  })

  for (const constant of [true, false]) {
    it(`pops every vehicle off flat ground and lets it settle upright (constant opening ${constant})`, () => {
      params.set('zorb.lively', true); params.set('zorb.constantOpening', constant)
      const bounce = num('zorb.deployBounce')
      const peaks: number[] = []
      const out: Record<string, unknown> = {}
      for (const kind of KINDS) {
        const r = deployOnGround(kind)
        out[kind] = r
        expect(r.allFinite, kind).toBe(true)
        expect(r.left, `${kind} leaves the ground`).toBe(true)
        expect(r.peak, `${kind} pop bounded by zorb.deployBounce`).toBeLessThan(bounce * 1.1 + 0.1)
        expect(r.low, `${kind} not buried`).toBeGreaterThan(-0.3)
        expect(Math.abs(r.vy), `${kind} at rest`).toBeLessThan(0.3)
        expect(Math.abs(r.rest), `${kind} resting on the ball`).toBeLessThan(0.15)
        expect(r.up, `${kind} upright`).toBeGreaterThan(0.8)
        peaks.push(r.peak)
      }
      probe[`ground constant=${constant}`] = out
      // Mass does not matter: every kind pops about as high.
      expect(Math.max(...peaks) - Math.min(...peaks)).toBeLessThan(0.25 + bounce * 0.2)
    })
  }

  it.each([0.1, 1.5])('keeps the pop bounded at a %s s opening', time => {
    params.set('zorb.lively', true); params.set('zorb.morphTime', time)
    const r = deployOnGround('buggy')
    expect(r.allFinite).toBe(true)
    expect(r.left).toBe(true)
    expect(r.peak).toBeLessThan(num('zorb.deployBounce') * 1.1 + 0.1)
    expect(Math.abs(r.vy)).toBeLessThan(0.3)
    expect(r.up).toBeGreaterThan(0.8)
  })

  it('pops higher on water than on the ground, bounded, and settles afloat', () => {
    params.set('zorb.lively', true)
    const depth = 8
    const ground = deployOnGround('buggy').peak
    const { h, v, done } = spawn('buggy', depth + 1.5)
    try {
      Object.assign(h.terrain, { liquidHeightAt: () => depth, liquidKindAt: () => 'water' })
      v.input.zorb = true
      h.step(v, morphSteps())
      const afloat = depth + v.zorb.target - ZORB_FLOAT_DEPTH
      let peak = -Infinity
      const trace: number[] = []
      for (let i = 0; i < 480; i++) {
        h.step(v)
        peak = Math.max(peak, centreY(v) - afloat)
        if (i % 6 === 0) trace.push(+(centreY(v) - afloat).toFixed(3))
        expect(finite(v)).toBe(true)
      }
      probe.water = { ground, peak, trace, rest: centreY(v) - afloat }
      expect(peak, 'livelier than on the ground').toBeGreaterThan(ground)
      expect(peak, 'bounded').toBeLessThan((num('zorb.deployBounce') + num('zorb.waterPop')) * 1.1 + 0.2)
      expect(Math.abs(centreY(v) - afloat), 'afloat').toBeLessThan(0.3)
    } finally { done() }
  })

  it('drops at gravity from the first step after closing, on the ground and in the air', () => {
    params.set('zorb.lively', true)
    const out: Record<string, unknown> = {}
    for (const site of ['ground', 'air'] as const) {
      const { h, v, done } = spawn('buggy', site === 'air' ? 200 : 2)
      try {
        h.step(v, site === 'air' ? 2 : 120)
        v.input.zorb = true
        h.step(v, site === 'air' ? morphSteps() : morphSteps() + 240)
        expect(v.zorb.radius).toBe(v.zorb.target)
        v.input.zorb = false
        const accel: number[] = []
        let last = v.body.linvel().y
        // While nothing but the falling ball's own collapse and then the open air is around it.
        const steps = site === 'air' ? 60 : 20
        for (let i = 0; i < steps; i++) {
          h.step(v)
          const vy = v.body.linvel().y
          accel.push((vy - last) / FIXED_DT)
          last = vy
        }
        out[site] = { accel: accel.map(a => +a.toFixed(3)), closedIn: v.zorb.active ? 'open' : 'closed' }
        expect(v.zorb.active, `${site} collapsed`).toBe(false)
        // Gravity within 3 percent (the bare hull's air drag) on every step, the first included.
        for (const a of accel) expect(a, site).toBeLessThan(-G * 0.97)
        for (const a of accel) expect(a, site).toBeGreaterThan(-G * 1.03)
      } finally { done() }
    }
    probe.drop = out
  })

  it.each(KINDS)('closes over the ground without tunnelling: %s lands finite and above the surface', kind => {
    params.set('zorb.lively', true)
    for (const slope of [0, Math.PI / 9]) {
      const h = harness(G, false)
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), slope)
      const floor = h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, .5, 200).setTranslation(.5 * Math.sin(slope), -.5 * Math.cos(slope), 0)
        .setRotation(q).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
      h.terrain.heightAt = x => Math.tan(slope) * x
      h.terrain.normalAt = (_x, _z, o) => o.set(-Math.tan(slope), 1, 0).normalize()
      h.world.step()
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 3, 0))
      try {
        v.isLocal = false
        h.step(v, 90)
        v.input.zorb = true
        h.step(v, morphSteps() + 120)
        v.input.zorb = false
        let worst = 0
        for (let i = 0; i < 300; i++) {
          h.step(v)
          expect(finite(v), kind).toBe(true)
          for (let c = 0; c < v.body.numColliders(); c++) {
            const contact = floor.contactCollider(v.body.collider(c), 0)
            if (contact) worst = Math.min(worst, contact.distance)
          }
        }
        expect(v.zorb.active).toBe(false)
        expect(worst, `${kind} on slope ${slope.toFixed(2)} penetration`).toBeGreaterThan(-0.2)
        const p = v.body.translation()
        expect(p.y, `${kind} above the surface`).toBeGreaterThan(Math.tan(slope) * p.x - 0.2)
        if (slope === 0) {
          // Dropped from the middle of the ball onto flat ground, it lands the right way up.
          expect(upright(v), `${kind} lands upright`).toBeGreaterThan(0.9)
          if (kind === 'buggy') {
            expect(v.wheelsGrounded).toBeGreaterThanOrEqual(3)
            const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).setY(0).normalize()
            v.input.y = 1; h.step(v, 150)
            expect(new THREE.Vector3().copy(v.body.linvel()).dot(nose), 'drives away').toBeGreaterThan(4)
          }
        }
      } finally { v.dispose(); h.world.free() }
    }
  })

  it('gives a remote copy no lift and no drop of its own: it follows its owner', () => {
    params.set('zorb.lively', true)
    const { h, v, done } = spawn('buggy')
    try {
      h.step(v, 120)
      v.zorb.followsRemotePose = true
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      for (const on of [true, false]) {
        for (let i = 0; i < morphSteps() + 30; i++) {
          v.zorb.sync(on, FIXED_DT, h.terrain)
          const w = v.body.linvel()
          expect(Math.abs(w.x) + Math.abs(w.y) + Math.abs(w.z)).toBe(0)
        }
      }
    } finally { done() }
  })

  it('locks with a flash and a wobble that melt into the resting shield', () => {
    params.set('zorb.lively', true)
    const { h, v, done } = spawn('buggy')
    const shield = new ZorbShield(h.game.scene)
    try {
      h.step(v, 60)
      v.input.zorb = true
      let fold = 0, light = 0, wobble = 0
      for (let i = 0; i < morphSteps() + 120; i++) {
        h.step(v)
        shield.update(FIXED_DT, v.zorb, v.object, 0xffffff, false)
        expect(shield.fold).toBeGreaterThanOrEqual(fold - 1e-9)
        fold = shield.fold
        light = Math.max(light, shield.morphLight)
        wobble = Math.max(wobble, Math.abs(shield.wobble))
        expect(Number.isFinite(shield.mesh.scale.x + shield.alpha + shield.morphLight)).toBe(true)
      }
      expect(fold).toBe(1)
      if (num('zorb.lockFlash') > 0) expect(light, 'brightens as it locks').toBeGreaterThan(1)
      if (num('zorb.lockWobble') > 0) expect(wobble).toBeGreaterThan(0)
      expect(wobble).toBeLessThan(num('zorb.lockWobble') + 0.01)
      // Two seconds on: the resting look, no ringing.
      for (let i = 0; i < 120; i++) { h.step(v); shield.update(FIXED_DT, v.zorb, v.object, 0xffffff, false) }
      expect(shield.wobble).toBe(0)
      expect(shield.alpha).toBeCloseTo(ZORB_REST_ALPHA, 2)
      expect(shield.morph.visible).toBe(false)
    } finally { shield.dispose(); done() }
  })

  it('with the preview off keeps the flat settle and the carried set-down', () => {
    params.set('zorb.lively', false)
    const r = deployOnGround('buggy', 2)
    probe.off = r
    expect(r.peak, 'settles flat on the ball').toBeLessThan(0.1)
    const { h, v, done } = spawn('buggy')
    try {
      h.step(v, 120)
      v.input.zorb = true
      h.step(v, morphSteps() + 120)
      v.input.zorb = false
      let fastest = 0
      while (v.zorb.active) { h.step(v); fastest = Math.max(fastest, -v.body.linvel().y) }
      expect(fastest, 'carried no faster than the shipped shrink').toBeLessThan(ZORB_SHRINK_SPEED + 0.5)
    } finally { done() }
  })
})
