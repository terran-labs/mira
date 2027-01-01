/**
 * Plasma Thunder's charge funnel and the plasma look's sparks (#294). What would be a bug: plasma
 * across the charging driver's line of sight, a funnel that does not follow the aim, a position
 * that is not a number reaching the renderer, another player's charge drawn along the wrong aim
 * or left hanging, or either effect drawn after the water it is behind.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { CHARGE_OFF, CHARGE_SILENCE, packChargeAim } from '../../shared/chargeAim'
import { params } from '../../shared/params'
import { BigRed } from '../../src/gear/BigRed'
import { bigRedCharge } from '../../src/gear/bigRedParams'
import { APERTURE_INNER_R2, APERTURE_OUTER_R2, CHARGE_SLOTS, ChargeField, FUNNEL_NEAR, PER_SLOT, chargeAperture, chargeFieldOf, funnelAhead, funnelLength, funnelRadius } from '../../src/gear/chargeField'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { RemoteCharges } from '../../src/gear/remoteCharges'
import { SparkBatch } from '../../src/gear/impact/SparkBatch'
import { thunderChargeFocus, thunderChargeLength } from '../../src/gear/thunderParams'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { resetWaterSplitSurface } from '../../src/world/water/sideOfSurface'

function fakeGame(): Game & { time: number } {
  return { scene: new THREE.Scene(), time: 0 } as unknown as Game & { time: number }
}
const finite = (v: THREE.Vector4) => [v.x, v.y, v.z, v.w].every(Number.isFinite)

beforeEach(() => { params.set('thunder.plasmaLook', true); params.set('bigRed.allowed', true) })
afterEach(() => { resetWaterSplitSurface() })

describe('charge funnel shape', () => {
  it('keeps the charging driver\'s line of sight clear at every charge', () => {
    const focus = thunderChargeFocus.value
    for (const charge of [0, 0.35, 0.75, 1]) {
      const length = funnelLength(charge)
      for (let u = 0; u <= 1.0001; u += 0.05) {
        const off = Math.atan2(funnelRadius(u, length, 1), funnelAhead(u, length)) * 180 / Math.PI
        expect(off).toBeGreaterThanOrEqual(focus - 1e-6)
      }
    }
  })

  it('closes on the aim for everyone else, ahead of the vehicle, and reaches further as it charges', () => {
    const length = funnelLength(1)
    expect(funnelRadius(1, length, 0)).toBeLessThan(0.1)
    expect(funnelRadius(0, length, 0)).toBeGreaterThan(funnelRadius(1, length, 0))
    expect(funnelAhead(0, length)).toBe(FUNNEL_NEAR)
    expect(funnelAhead(1, length)).toBeCloseTo(thunderChargeLength.value, 6)
    expect(funnelLength(1)).toBeGreaterThan(funnelLength(0.2))
    expect(funnelLength(7)).toBe(funnelLength(1))
  })
})

describe('charge field', () => {
  it('hides an active aim preview while filming even with world markers enabled', () => {
    const game = fakeGame(), field = new ChargeField(game)
    try {
      const slot = field.claim(true)!
      slot.set({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, .5, 1)
      for (const capturing of [false, true, false]) {
        Object.assign(game, { capturing, captureHidesMarkers: false })
        field.update()
        expect(field.active).toBe(1)
        expect(field.mesh.visible).toBe(!capturing)
      }
    } finally {
      field.dispose()
    }
  })

  it('draws a slot along its aim, as a unit vector, with finite numbers only', () => {
    const game = fakeGame(), field = new ChargeField(game)
    const slot = field.claim()!
    slot.set({ x: 10, y: 2, z: -30 }, { x: 3, y: 4, z: 0 }, 0.5, 1)
    expect(field.active).toBe(1)
    expect(field.mesh.visible).toBe(true)
    const where = field.origins[slot.index], way = field.aims[slot.index]
    expect([where.x, where.y, where.z, where.w]).toEqual([10, 2, -30, 0.5])
    expect(way.x).toBeCloseTo(0.6, 6); expect(way.y).toBeCloseTo(0.8, 6); expect(way.z).toBeCloseTo(0, 6)
    // The aim turns: so does what is drawn.
    slot.set({ x: 10, y: 2, z: -30 }, { x: 0, y: 0, z: -9 }, 0.6, 1.016)
    expect([way.x, way.y, way.z]).toEqual([0, 0, -1])
    for (let i = 0; i < 400; i++) slot.set({ x: i, y: 2, z: -30 }, { x: Math.sin(i), y: 0.3, z: Math.cos(i) }, Math.min(1.4, i / 200), 1 + i / 60)
    expect(finite(where) && finite(way)).toBe(true)
    expect(where.w).toBe(1)
    field.dispose()
    expect(game.scene.children).toHaveLength(0)
  })

  it('draws nothing for an aim with no direction or a place that is not a number', () => {
    const field = new ChargeField(fakeGame()), slot = field.claim()!
    for (const [origin, aim, charge] of [
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0.5],
      [{ x: 0, y: 0, z: 0 }, { x: NaN, y: 0, z: 1 }, 0.5],
      [{ x: NaN, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, 0.5],
      [{ x: 0, y: Infinity, z: 0 }, { x: 0, y: 0, z: -1 }, 0.5],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, NaN],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, -1],
    ] as const) {
      slot.set({ x: 1, y: 1, z: 1 }, { x: 0, y: 0, z: -1 }, 0.5, 1)
      slot.set(origin, aim, charge, 2)
      expect(slot.active).toBe(false)
      expect(field.origins[slot.index].w).toBe(-1)
      expect(finite(field.origins[slot.index]) && finite(field.aims[slot.index])).toBe(true)
      expect(field.mesh.visible).toBe(false)
    }
    field.dispose()
  })

  it('covers every charging slot with one draw, and hands slots back', () => {
    const field = new ChargeField(fakeGame())
    const slots = Array.from({ length: CHARGE_SLOTS }, () => field.claim())
    expect(slots.every(Boolean)).toBe(true)
    expect(field.claim()).toBeNull()
    slots[0]!.set({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, 0.2, 1)
    slots[4]!.set({ x: 9, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 0.9, 1)
    expect(field.active).toBe(2)
    expect(field.mesh.geometry.instanceCount).toBe(5 * PER_SLOT)
    slots[4]!.release()
    expect(field.mesh.geometry.instanceCount).toBe(PER_SLOT)
    expect(field.claim()!.index).toBe(4)
    slots[0]!.clear()
    expect(field.mesh.visible).toBe(false)
    field.dispose()
  })

  it('draws its half beyond the water before the water', () => {
    const field = new ChargeField(fakeGame())
    expect(field.mesh.userData.splitAcrossWater).toBe(true)
    expect(field.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(field.mesh.material).toBe(field.beyond.material)
    expect(field.beyond.userData.waterFarHalf).toBe(true)
    expect((field.mesh.material as THREE.Material).depthWrite).toBe(false)
    field.dispose()
  })
})

describe('Plasma Thunder gear and the funnel', () => {
  it('points the funnel where a bot aims, follows the aim as it turns, and lets go of its slot after', () => {
    const game = fakeGame(), held = chargeFieldOf(game), field = held.look
    const control = { fire: true, direction: [0, 0.6, -0.8] as [number, number, number] }
    const object = new THREE.Object3D()
    object.position.set(5, 1, 5)
    const fired: number[][] = []
    const red = new BigRed(game, { control: () => control, body: () => undefined, object: () => object, inHand: () => true, fire: d => fired.push(d) })
    red.fixedUpdate(1 / 60)
    expect(red.charge).toBeGreaterThanOrEqual(0)
    game.time = 0.1; red.update()
    expect(red.aim.toArray()).toEqual([0, 0.6, -0.8])
    expect(field.active).toBe(1)
    const way = field.aims.find((_, i) => field.origins[i].w >= 0)!
    expect([way.x, way.y, way.z]).toEqual([0, 0.6, -0.8])
    control.direction = [10, 0, 0]
    game.time = 0.2; red.update()
    expect(red.aim.toArray()).toEqual([1, 0, 0])
    control.direction = [NaN, 0, 0]
    game.time = 0.3; red.update()
    expect(red.aim.toArray().every(Number.isFinite)).toBe(true)
    expect(red.aim.length()).toBeCloseTo(1, 6)
    red.cancel()
    game.time = 0.4; red.update()
    expect(field.active).toBe(0)
    expect(field.claim()!.index).toBe(0)
    red.dispose()
    // The field outlives the gear only while something else holds it.
    expect(game.scene.children).toContain(field.mesh)
    held.release()
    expect(game.scene.children).toHaveLength(0)
  })
})

describe('other vehicles\' charges', () => {
  function rig() {
    const game = fakeGame()
    const vehicle = { body: { handle: 9 }, object: new THREE.Object3D() }
    vehicle.object.position.set(100, 5, -40)
    const present = { on: true }
    const held = chargeFieldOf(game), field = Object.assign(held.look, { dispose: () => held.release() })
    const remote = new RemoteCharges(game, { vehicleOf: id => (id === 7 && present.on ? vehicle : undefined) })
    return { game, vehicle, present, field, remote }
  }

  it('draws a relayed charge along the relayed aim, at the vehicle, and runs the charge on', () => {
    const { game, field, remote } = rig()
    const aim: [number, number, number] = [0.6, 0.64, -0.48]
    remote.apply(7, packChargeAim(0.25, aim))
    game.time = 0.05; remote.update(0.05)
    expect(field.active).toBe(1)
    const way = field.aims.find((_, i) => field.origins[i].w >= 0)!, where = field.origins.find(o => o.w >= 0)!
    expect(new THREE.Vector3(way.x, way.y, way.z).angleTo(new THREE.Vector3(...aim)) * 180 / Math.PI).toBeLessThan(1)
    expect(new THREE.Vector3(where.x, where.y, where.z).distanceTo(new THREE.Vector3(100, 5, -40))).toBeLessThan(4)
    const before = remote.chargeOf(7)
    for (let i = 0; i < 10; i++) { game.time += 0.05; remote.update(0.05) }
    expect(remote.chargeOf(7)).toBeGreaterThan(before)
    for (let i = 0; i < 20; i++) { game.time += 0.05; remote.apply(7, packChargeAim(1, aim)); remote.update(bigRedCharge.value) }
    expect(remote.chargeOf(7)).toBe(1)
    remote.dispose(); field.dispose()
  })

  it('turns toward a new aim and settles on it', () => {
    const { game, remote, field } = rig()
    remote.apply(7, packChargeAim(0.5, [0, 0, -1]))
    game.time = 0.016; remote.update(0.016)
    remote.apply(7, packChargeAim(0.5, [1, 0, 0]))
    game.time += 0.016; remote.update(0.016)
    const early = remote.aimOf(7)!.clone()
    expect(early.x).toBeGreaterThan(0)
    expect(early.x).toBeLessThan(0.9)
    for (let i = 0; i < 40; i++) { game.time += 0.016; remote.apply(7, packChargeAim(0.5, [1, 0, 0])); remote.update(0.016) }
    expect(remote.aimOf(7)!.angleTo(new THREE.Vector3(1, 0, 0)) * 180 / Math.PI).toBeLessThan(1.5)
    expect(remote.aimOf(7)!.length()).toBeCloseTo(1, 6)
    remote.dispose(); field.dispose()
  })

  it('stops drawing when told, when the charger falls silent, and when its vehicle is gone', () => {
    const { game, present, field, remote } = rig()
    remote.apply(7, packChargeAim(0.5, [0, 0, -1]))
    game.time = 0.1; remote.update(0.1)
    remote.apply(7, CHARGE_OFF)
    expect(field.active).toBe(0)
    expect(remote.chargeOf(7)).toBe(-1)

    remote.apply(7, packChargeAim(0.5, [0, 0, -1]))
    game.time += 0.1; remote.update(0.1)
    expect(field.active).toBe(1)
    game.time += CHARGE_SILENCE + 0.1; remote.update(0.1)
    expect(field.active).toBe(0)

    remote.apply(7, packChargeAim(0.5, [0, 0, -1]))
    game.time += 0.1; remote.update(0.1)
    present.on = false
    game.time += 0.1; remote.update(0.1)
    expect(field.active).toBe(0)
    // Nonsense off the wire changes nothing.
    for (const bad of [1.5, -9, 2 ** 30, NaN]) remote.apply(7, bad)
    expect(remote.chargeOf(7)).toBe(-1)
    remote.dispose(); field.dispose()
  })

  it('draws nothing with the plasma look off, and keeps the charge for when it is on', () => {
    const { game, field, remote } = rig()
    params.set('thunder.plasmaLook', false)
    remote.apply(7, packChargeAim(0.5, [0, 0, -1]))
    game.time = 0.1; remote.update(0.1)
    expect(field.active).toBe(0)
    params.set('thunder.plasmaLook', true)
    game.time = 0.2; remote.update(0.1)
    expect(field.active).toBe(1)
    remote.dispose(); field.dispose()
  })
})

describe('incandescent sparks', () => {
  it('writes finite sparks and draws its half beyond the water before the water', () => {
    for (const solid of [false, true]) {
      const sparks = new SparkBatch(8, 'test incandescent', solid, true)
      expect(sparks.incandescent).toBe(true)
      expect(sparks.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
      expect(sparks.mesh.userData.splitAcrossWater).toBe(true)
      const spec = { life: 2, width: 0.4, drag: 2, gravity: 0.35, streak: 0.05, normal: { x: 0, y: 1, z: 0 }, bounce: -1 }
      for (let i = 0; i < 12; i++) sparks.emit({ x: i, y: 50, z: -i }, { x: Math.sin(i) * 200, y: Math.cos(i) * 200, z: 0 }, spec, new THREE.Color(4, 0.4, 0.2), i * 0.1)
      sparks.flush()
      for (const name of ['sparkOrigin', 'sparkVelocity', 'sparkSettings', 'sparkPlane', 'sparkMotion', 'sparkTint']) {
        const a = sparks.mesh.geometry.getAttribute(name).array as Float32Array
        expect(a.every(Number.isFinite)).toBe(true)
      }
      // The look is a switch on the one material: both values are in range and neither rebuilds.
      const material = sparks.mesh.material
      sparks.look.value = 0; sparks.look.value = 1
      expect(sparks.mesh.material).toBe(material)
      sparks.dispose()
    }
  })
})

describe('#512 local Plasma Thunder aiming reticle aperture', () => {
  it('carves a completely clear centre over the reticle for the local charger and preserves full orb for other observers', () => {
    expect(chargeAperture(0, 1)).toEqual({ aperture: 0, coreScale: 0 })
    expect(chargeAperture(APERTURE_INNER_R2 * 0.9, 1)).toEqual({ aperture: 0, coreScale: 0 })
    const mid = chargeAperture((APERTURE_INNER_R2 + APERTURE_OUTER_R2) * 0.5, 1)
    expect(mid.aperture).toBeCloseTo(0.5, 5)
    expect(mid.coreScale).toBe(0)
    expect(chargeAperture(APERTURE_OUTER_R2, 1)).toEqual({ aperture: 1, coreScale: 0 })
    expect(chargeAperture(0.8, 1)).toEqual({ aperture: 1, coreScale: 0 })

    // Remote / non-driver observer still sees the full solid orb and core.
    expect(chargeAperture(0, 0)).toEqual({ aperture: 1, coreScale: 1 })
    expect(chargeAperture(0.1, 0)).toEqual({ aperture: 1, coreScale: 1 })
  })

  it('tracks the local player slot in ChargeField (1st and 3rd person) and never claims localSlot for bots', () => {
    const game = fakeGame()
    ;(game as unknown as { camera: THREE.PerspectiveCamera; input: { state: { fire: boolean } } }).camera = new THREE.PerspectiveCamera(60)
    ;(game as unknown as { input: { state: { fire: boolean } } }).input = { state: { fire: true } }
    const held = chargeFieldOf(game), field = held.look
    expect(field.localSlot.value).toBe(-1)

    // Bot charger (hooks.control present) must NOT claim localSlot.
    const botObj = new THREE.Object3D()
    const botControl = { fire: true, direction: [0, 0, -1] as [number, number, number] }
    const botRed = new BigRed(game, { control: () => botControl, body: () => undefined, object: () => botObj, inHand: () => true, fire: () => {} })
    botRed.fixedUpdate(1 / 60)
    game.time = 0.05; botRed.update()
    expect(field.active).toBe(1)
    expect(field.localSlot.value).toBe(-1)

    // Local player charger (no hooks.control) claims localSlot so both 1st- and 3rd-person clear the centre.
    const playerObj = new THREE.Object3D()
    const playerRed = new BigRed(game, { body: () => undefined, object: () => playerObj, inHand: () => true, fire: () => {} })
    playerRed.fixedUpdate(1 / 60)
    game.time = 0.1; playerRed.update()
    expect(field.localSlot.value).toBeGreaterThanOrEqual(0)

    // Cancelling or releasing clears localSlot back to -1.
    playerRed.cancel()
    game.time = 0.15; playerRed.update()
    expect(field.localSlot.value).toBe(-1)

    botRed.dispose()
    playerRed.dispose()
    held.release()
  })

  for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
    it(`compiles ChargeField cleanly with zero undeclared identifiers in ${lang}`, () => {
      const field = new ChargeField(fakeGame())
      try {
        const { vertex, fragment } = buildStages(field.mesh, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      } finally {
        field.dispose()
      }
    })
  }
})
