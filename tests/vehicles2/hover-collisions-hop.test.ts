/**
 * Hovercraft bumper-car height, buggy-vs-hovercraft momentum transfer, hover-to-hover bounce,
 * and Space maglev hop with Zorb-exit suppression (#108, #109).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { hoverJumpFeedback } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { createVehicle } from '../../src/vehicles'
import { Hovercraft, hoverPadDamping, hoverPadStrength } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function stepAll(world: ReturnType<typeof harness>['world'], vehicles: { fixedUpdate(dt: number): void; postPhysics(dt: number): void }[], n = 1) {
  for (let i = 0; i < n; i++) {
    for (const v of vehicles) v.fixedUpdate(FIXED_DT)
    world.step()
    for (const v of vehicles) v.postPhysics(FIXED_DT)
  }
}

describe('hovercraft height, mass, bounce, and Space hop (#108, #109)', () => {
  it('rests in bumper-car overlap range with buggy and has lower mass than buggy', () => {
    const h = harness()
    const buggy = createVehicle(h.game, h.terrain, 'buggy', new T.Vector3(-6, 1.5, 0), 0)
    const hover = new Hovercraft(h.game, h.terrain, new T.Vector3(6, 2, 0), 0)
    buggy.isLocal = false; hover.isLocal = false
    try {
      stepAll(h.world, [buggy, hover], 300)
      const hoverY = hover.body.translation().y
      const buggyY = buggy.body.translation().y
      expect(hoverY).toBeGreaterThan(0.65)
      expect(hoverY).toBeLessThan(1.15)
      // Hovercraft hull bottom (~hoverY + 0.013) overlaps buggy roof top (~buggyY + 1.07).
      expect(hoverY + 0.02).toBeLessThan(buggyY + 1.07)
      expect(buggy.body.mass()).toBeGreaterThan(hover.body.mass() * 1.5)
    } finally {
      buggy.dispose(); hover.dispose(); h.world.free()
    }
  })

  it('buggy ramming hovercraft at speed pushes hovercraft decisively instead of stopping flat', () => {
    const h = harness()
    const hover = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 1.5, -10), 0)
    const buggy = createVehicle(h.game, h.terrain, 'buggy', new T.Vector3(0, 1.2, 10), 0)
    hover.isLocal = false; buggy.isLocal = false
    try {
      stepAll(h.world, [buggy, hover], 180)
      buggy.input.y = 1
      buggy.body.setLinvel({ x: 0, y: 0, z: -35 }, true)
      let hitSpeed = 0
      let launchSpeed = 0
      for (let i = 0; i < 60; i++) {
        stepAll(h.world, [buggy, hover], 1)
        const hv = hover.body.linvel()
        hitSpeed = Math.max(hitSpeed, -hv.z)
        launchSpeed = Math.max(launchSpeed, Math.hypot(hv.x, hv.y, hv.z))
      }
      // Buggy at Baja ride height punts the hovercraft decisively forward and upward without stalling.
      expect(hitSpeed).toBeGreaterThan(16)
      expect(launchSpeed).toBeGreaterThan(19)
      expect(-buggy.body.linvel().z).toBeGreaterThan(10)
    } finally {
      buggy.dispose(); hover.dispose(); h.world.free()
    }
  })

  it('hovercraft bounce briskly off each other while staying non-bouncy against ground', () => {
    const h = harness()
    const a = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 1.5, 4), 0)
    const b = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 1.5, -4), 0)
    a.isLocal = false; b.isLocal = false
    try {
      stepAll(h.world, [a, b], 180)
      a.body.setLinvel({ x: 0, y: 0, z: -20 }, true)
      b.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      let bouncedBack = false
      for (let i = 0; i < 60; i++) {
        stepAll(h.world, [a, b], 1)
        if (-b.body.linvel().z > 10 && a.body.linvel().z > -5) { bouncedBack = true; break }
      }
      expect(bouncedBack).toBe(true)

      // Terrain drops stay non-bouncy (Min combine with ground restitution 0).
      params.set(hoverPadStrength.def.id, 0)
      params.set(hoverPadDamping.def.id, 0)
      const c = new Hovercraft(h.game, h.terrain, new T.Vector3(20, 1.2, 0), 0)
      c.isLocal = false
      c.body.setLinvel({ x: 0, y: -5, z: 0 }, true)
      let maxPostImpactUp = 0
      let touchedDown = false
      for (let i = 0; i < 60; i++) {
        stepAll(h.world, [c], 1)
        const vy = c.body.linvel().y
        if (vy > -1 && c.body.translation().y < 0.2) touchedDown = true
        if (touchedDown) maxPostImpactUp = Math.max(maxPostImpactUp, vy)
      }
      expect(touchedDown).toBe(true)
      expect(maxPostImpactUp).toBeLessThan(1.5)
      c.dispose()
    } finally {
      a.dispose(); b.dispose(); h.world.free()
    }
  })

  it('reports only accepted jumps and clears their wash when the craft is reset or parked', () => {
    params.set(hoverJumpFeedback.def.id, true)
    const h = harness()
    const craft = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
    craft.isLocal = false
    const data = craft.object.userData
    try {
      expect(data.hoverJumpSeq).toBe(0)
      h.step(craft, 240)
      craft.input.special = true
      h.step(craft)
      expect(data.hoverJumpSeq).toBe(1)
      expect(data.hoverJumpWash).toBe(1)
      craft.input.special = false
      h.step(craft)
      craft.object.visible = false
      craft.update(0.25, 1)
      expect(data.hoverJumpSeq).toBe(1)
      expect(data.hoverJumpWash).toBeGreaterThan(0)
      expect(data.hoverJumpWash).toBeLessThan(1)
      craft.teleport(new T.Vector3(0, 1, 0))
      expect(data.hoverJumpWash).toBe(0)
      h.step(craft, 240)
      craft.input.special = true
      h.step(craft)
      expect(data.hoverJumpSeq).toBe(2)
      craft.setParked(true)
      expect(data.hoverJumpWash).toBe(0)
      expect(data.hoverJumpSeq).toBe(2)
    } finally { craft.dispose(); h.world.free() }
  })

  it('synchronizes a kinematic peer on arrival and shows just one pulse per eligible jump', () => {
    params.set(hoverJumpFeedback.def.id, true)
    params.set('hover.subMode', 1)
    const h = harness()
    const craft = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 1, 0))
    craft.isLocal = false
    craft.zorb.followsRemotePose = true
    craft.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true)
    const data = craft.object.userData
    try {
      craft.input.special = true
      craft.update(FIXED_DT, 1)
      expect(data.hoverJumpSeq).toBe(0)
      craft.input.special = false
      craft.update(FIXED_DT, 1)
      expect(data.hoverJumpSeq).toBe(1)
      craft.input.special = true
      craft.update(FIXED_DT, 1)
      expect(data.hoverJumpSeq).toBe(1)
      craft.update(1, 1)
      expect(data.hoverJumpWash).toBe(0)
      craft.wingsOpen = true
      craft.input.special = false
      craft.update(FIXED_DT, 1)
      craft.wingsOpen = false
      craft.input.special = true
      craft.update(FIXED_DT, 1)
      expect(data.hoverJumpSeq).toBe(1)
      // A delayed jump edge can arrive after the proxy has already risen clear of its pads.
      craft.teleport(new T.Vector3(0, 8, 0))
      craft.update(FIXED_DT, 1)
      expect(data.hoverJumpSeq).toBe(1)
      craft.input.special = false
      craft.update(FIXED_DT, 1)
      expect(data.hoverJumpSeq).toBe(2)
    } finally { craft.dispose(); h.world.free() }
  })

  it('Space triggers maglev hop with pad glow flare when grounded and suppresses hop on Zorb exit', () => {
    const h = harness()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0), 0)
    v.isLocal = false
    try {
      h.step(v, 240)
      const restY = v.body.translation().y
      v.input.special = true
      h.step(v, 1)
      v.update(FIXED_DT, 1)
      expect(v.body.linvel().y).toBeGreaterThan(3)
      const pushVec = (v as unknown as { study: { plume: { mesh: { userData: { thrusterPush: T.Vector4 } } } } }).study.plume.mesh.userData.thrusterPush
      expect(Math.min(pushVec.x, pushVec.y, pushVec.z, pushVec.w)).toBeGreaterThan(0.9)
      let peakY = restY
      for (let i = 0; i < 60; i++) {
        h.step(v, 1)
        peakY = Math.max(peakY, v.body.translation().y)
      }
      expect(peakY).toBeGreaterThan(restY + 1.2)

      // Settle back down, enter Zorb (letting the lively deploy bounce settle), exit via Space: no extra hop.
      h.step(v, 200)
      v.input.zorb = true
      h.step(v, 220)
      const seqBefore = Number(v.object.userData.hoverJumpSeq ?? 0)
      const exitStartY = v.body.translation().y
      v.input.zorb = false
      v.input.special = !v.input.special
      let peakAfterZorb = -Infinity
      let maxVyOnExit = -Infinity
      for (let i = 0; i < 90; i++) {
        h.step(v, 1)
        if (!v.zorbed) {
          peakAfterZorb = Math.max(peakAfterZorb, v.body.translation().y)
          maxVyOnExit = Math.max(maxVyOnExit, v.body.linvel().y)
        }
      }
      expect(Number(v.object.userData.hoverJumpSeq ?? 0)).toBe(seqBefore)
      expect(maxVyOnExit).toBeLessThan(3)
      expect(peakAfterZorb).toBeLessThan(exitStartY + 0.5)
    } finally {
      v.dispose(); h.world.free()
    }
  })
})
