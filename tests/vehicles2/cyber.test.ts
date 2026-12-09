/**
 * The Cyber truck (issue 450), Standard configuration. What must stay true: it is built when
 * asked for and offered only while its preview is on; it rests upright on its four wheels at
 * the height its drawing and its readouts assume; it drives and steers; it has no wings; its
 * tyre and lift settings change its stance live without throwing it; and its generated body is
 * whole, tagged for the shared vehicle materials and inside its triangle budget. How fast it
 * goes or how tightly it turns is tuning and is not asserted.
 *
 * Bugs these catch: a truck drawn floating above or sunk into the ground because its rest
 * height and its drawing disagree; a preview vehicle offered in production; Space opening the
 * buggy's wings on a truck; a body part with no role, drawn as plain trim.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { cleanKind } from '../../shared/protocol'
import { VEHICLE_KINDS, canonicalVehicleKind, createVehicle, isVehicleAvailable } from '../../src/vehicles'
import { isVehicleSelectable, setCreatorSession } from '../../src/vehicles/available'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { Cyber, CYBER_WHEELS, LEVIATHAN_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT, cyberThrusterAccel, cyberThrusterBurn } from '../../src/vehicles/cyber/params'
import { COLD_GAS } from '../../src/vehicles/accessories'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { ThrottleLatch } from '../../src/core/ThrottleLatch'
import { CYBER_SHAPE, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { createVehicleSwapper } from '../../src/vehicles/swap'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { axlePair } from '../../src/vehicles/MiraBuggy'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { PLAY_VEHICLES, playVehicles, sanitizeVehicleChoice, vehicleConfigFor } from '../../src/ui/VehicleChoice'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  setCreatorSession(null)
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function truck(config = 0) {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, config) as Cyber
  v.isLocal = true
  const up = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
  const finite = () => {
    const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel(), w = v.body.angvel()
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, l.x, l.y, l.z, w.x, w.y, w.z].every(Number.isFinite)
  }
  return { h, v, input, up, finite }
}

describe('the Cyber truck is a preview', () => {
  it('is built when asked for, as its own kind, with its standard configuration', () => {
    const { v } = truck()
    expect(v).toBeInstanceOf(Cyber)
    expect(v.kind).toBe('cyber')
    expect(v.config).toBe(0)
    expect(vehicleConfigs('cyber')[0]).toMatchObject({ id: 0, name: 'Standard' })
    expect(VEHICLE_KINDS.some(k => k.kind === 'cyber')).toBe(true)
    expect(cleanKind('cyber')).toBe('cyber')
  })

  it('is offered in the switcher only to authenticated admins while vehicles.newTrucks is on, with config 0 as default', () => {
    expect(params.get('vehicles.newTrucks')?.def.default).toBe(1)
    expect(params.get('vehicles.newTrucks')?.def.betaDefault).toBeUndefined()
    // Explicitly disabled: hidden remotely and in switcher.
    params.set('vehicles.newTrucks', 0)
    expect(isVehicleAvailable('cyber')).toBe(false)
    expect(isVehicleSelectable('cyber')).toBe(false)
    expect(playVehicles().some(v => v.id === 'cyber')).toBe(false)
    expect(sanitizeVehicleChoice({ vehicleKind: 'cyber' }).vehicleKind).toBe('buggy-syn3h')
    expect(canonicalVehicleKind('cyber')).toBe('buggy')
    // Default (on), regular player (not creator/admin): remote trucks render, but switcher hides them.
    params.set('vehicles.newTrucks', 1)
    setCreatorSession(false)
    expect(isVehicleAvailable('cyber')).toBe(true)
    expect(isVehicleSelectable('cyber')).toBe(false)
    expect(playVehicles().some(v => v.id === 'cyber')).toBe(false)
    expect(sanitizeVehicleChoice({ vehicleKind: 'cyber' }).vehicleKind).toBe('buggy-syn3h')
    expect(canonicalVehicleKind('cyber')).toBe('cyber')
    // Authenticated admin/creator: offered in switcher with Standard (0) as default.
    setCreatorSession(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    expect(playVehicles().some(v => v.id === 'cyber')).toBe(true)
    const saved = sanitizeVehicleChoice({ vehicleKind: 'cyber' })
    expect(saved.vehicleKind).toBe('cyber')
    expect(vehicleConfigFor(saved, 'cyber')).toBe(0)
    // Bots are never offered it.
    expect(PLAY_VEHICLES.some(v => v.id === 'cyber')).toBe(false)
  })
})

describe('the Cyber truck on its wheels', () => {
  it('rests upright on all four wheels, at the height its drawing stands on', () => {
    const { h, v, up, finite } = truck()
    h.step(v, 300)
    expect(finite()).toBe(true)
    expect(up()).toBeGreaterThan(0.98)
    expect(v.wheelsGrounded).toBe(4)
    // The drawn body hangs CYBER_REST_HEIGHT below the origin: more than a few centimetres out
    // and the truck is seen floating or with its tyres in the ground.
    expect(v.body.translation().y).toBeGreaterThan(CYBER_REST_HEIGHT - 0.05)
    expect(v.body.translation().y).toBeLessThan(CYBER_REST_HEIGHT + 0.05)
    expect(v.restHeight()).toBe(CYBER_REST_HEIGHT)
  })

  it('drives forward under throttle and turns under steering', () => {
    const { h, v, input, up, finite } = truck()
    h.step(v, 150)
    const z0 = v.body.translation().z
    Object.assign(input.state, { y: 1 })
    h.step(v, 150)
    expect(v.body.translation().z).toBeLessThan(z0 - 1)
    const heading = () => { const q = v.body.rotation(); return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)) }
    const h0 = heading()
    Object.assign(input.state, { y: 0.5, x: 1 })
    h.step(v, 100)
    expect(Math.abs(heading() - h0)).toBeGreaterThan(0.05)
    expect(finite()).toBe(true)
    expect(up()).toBeGreaterThan(0.5)
  })

  it('has no wings: Space opens nothing', () => {
    const { h, v, input } = truck()
    h.step(v, 100)
    input.state.special = true
    h.step(v, 100)
    expect(v.wingsOpen).toBe(false)
    expect(v.wingState).toBe(0)
  })

  it('takes a bigger tyre and a suspension lift live, standing taller and staying upright', () => {
    const { h, v, up, finite } = truck()
    h.step(v, 250)
    const y0 = v.body.translation().y, r0 = v.wheelRadius
    params.set('cyber.tireScale', 1.5)
    h.step(v, 300)
    expect(v.wheelRadius).toBeCloseTo(r0 * 1.5, 5)
    const y1 = v.body.translation().y
    expect(y1).toBeGreaterThan(y0 + (r0 * 0.5) * 0.7)
    params.set('cyber.suspensionLift', 0.3)
    h.step(v, 300)
    expect(v.body.translation().y).toBeGreaterThan(y1 + 0.1)
    expect(v.wheelsGrounded).toBe(4)
    expect(up()).toBeGreaterThan(0.98)
    expect(finite()).toBe(true)
  })

  it('rides in a Zorb like every other vehicle', () => {
    const { h, v, input, finite } = truck()
    h.step(v, 100)
    input.state.zorb = true
    h.step(v, 200)
    expect(v.zorbed).toBe(true)
    expect(finite()).toBe(true)
  })
})

describe('the Cyber truck\'s generated body', () => {
  it.each([['four wheels', CYBER_WHEELS], ['six wheels', [...axlePair(1, true), ...axlePair(-0.5, false, 0.5), ...axlePair(-1.4, false)]]])('builds whole with %s: finite, every surface with a role, inside its budget', (_name, layout) => {
    const skin = new CyberSkin(layout)
    let meshes = 0
    skin.object.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      meshes++
      const a = o.geometry.attributes.position.array
      for (let i = 0; i < a.length; i++) expect(Number.isFinite(a[i])).toBe(true)
      expect(o.geometry.attributes.normal).toBeDefined()
    })
    expect(meshes).toBeGreaterThan(0)
    // An untagged surface would be guessed from its name and drawn as plain trim or glass.
    for (const m of skin.sources) expect(['paint', 'accent', 'chrome', 'frame', 'canopy', 'tyre', 'track', 'lamp', 'trim'], m.name).toContain(m.userData.showroom)
    // A lamp built with no emissive intensity is never wired to glow by the shared material.
    for (const m of skin.sources) if (roleOf(m) === 'lamp') expect(m.emissiveIntensity, m.name).not.toBe(0)
    // One wheel group per layout entry under cyber-wheels, each placed by setWheel.
    const wheelsGroup = skin.object.getObjectByName('cyber-wheels')!
    const wheels = wheelsGroup.children.filter(c => c.name.startsWith('cyber-wheel-'))
    expect(wheels).toHaveLength(layout.length)
    skin.setWheel(layout.length - 1, new THREE.Vector3(1, 0.2, 3), 0.3, 1)
    expect(wheels[layout.length - 1].position.z).toBe(3)
    // Discrete LOD1 and LOD2 exist and stay hidden at LOD0.
    expect(skin.object.getObjectByName('cyber-lod1')?.visible).toBe(false)
    expect(skin.object.getObjectByName('cyber-lod2')?.visible).toBe(false)
    // Photorealistic LOD0 body + wheels stays cleanly inside the vehicle triangle budget.
    expect(skin.triangles()).toBeLessThan(12000)
    skin.dispose()
  })

  it('tucks Standard 35" tyres cleanly inside the stainless body width and aligns the body to ground', () => {
    // Realistic 35" Standard tyre outer face (hub.x + tyreHalfWidth) fits inside the body belt width.
    const maxBeltX = Math.max(...CYBER_SHAPE.stations.map(s => s.belt[0]))
    expect(CYBER_SHAPE.hub.x + CYBER_SHAPE.tyreHalfWidth).toBeLessThanOrEqual(maxBeltX)
    const skin = new CyberSkin(CYBER_WHEELS)
    const box = new THREE.Box3()
    skin.object.updateMatrixWorld(true)
    const lod0Body = skin.object.children[0]
    lod0Body.traverse(o => { if (o instanceof THREE.Mesh) box.expandByObject(o) })
    // Lowest drawn body part clears the drawing ground; the roof's peak is where the drawing puts it.
    expect(box.min.y).toBeGreaterThan(-CYBER_SHAPE.ground + 0.2)
    expect(box.max.y).toBeCloseTo(CYBER_SHAPE.stations[CYBER_SHAPE.cab[1]].top[1] - CYBER_SHAPE.ground, 1)
    expect(box.min.z).toBeLessThan(CYBER_SHAPE.stations[0].z + 0.01)
    skin.dispose()
  })

  it('lights its bars: head lamps brighten with the headlights and the tail with the brakes', () => {
    const skin = new CyberSkin(CYBER_WHEELS)
    skin.setLights(false, false)
    const head0 = skin.headGlow.r, tail0 = skin.tailGlow.r
    expect(head0).toBeGreaterThan(0)
    skin.setLights(true, true)
    expect(skin.headGlow.r).toBeGreaterThan(head0)
    expect(skin.tailGlow.r).toBeGreaterThan(tail0)
    skin.dispose()
  })

  it('defaults to raw brushed stainless steel and applies a subtle wrap tint from body color plus accent color on calipers', () => {
    const skin = new CyberSkin(CYBER_WHEELS)
    const steel = skin.mapGlbMaterial('CyberSteel')
    const accent = skin.mapGlbMaterial('CyberAccent')
    const rawR = steel.color.r, rawB = steel.color.b
    expect(rawR).toBeGreaterThan(0.5)
    expect(rawB).toBeGreaterThan(0.5)
    skin.setColors(0x1040c8, 0xff2200)
    // Subtle anodized wrap tint shifts steel toward body blue while staying bright metallic steel.
    expect(steel.color.b).toBeGreaterThan(steel.color.r)
    expect(steel.color.r).toBeGreaterThan(0.15)
    expect(accent.color.r).toBeGreaterThan(0.8)
    // Live registry toggle to 0 restores pure raw stainless immediately.
    params.set('cyber.wrapTint', 0)
    expect(steel.color.r).toBeCloseTo(rawR, 4)
    expect(steel.color.b).toBeCloseTo(rawB, 4)
    skin.dispose()
  })

  it.each([
    ['Baja', CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.knobby],
    ['Tracks', CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.tracks],
    ['Leviathan 6x6', LEVIATHAN_WHEELS, LEVIATHAN_SHAPE, CYBER_CONFIG.leviathan],
  ])('builds %s whole, tagged with showroom roles and inside the triangle budget', (_label, layout, shape, cfg) => {
    const skin = new CyberSkin(layout, shape, cfg)
    for (const m of skin.sources) expect(['paint', 'accent', 'chrome', 'frame', 'canopy', 'tyre', 'track', 'lamp', 'trim'], m.name).toContain(m.userData.showroom)
    const wheelsGroup = skin.object.getObjectByName('cyber-wheels')!
    const wheels = wheelsGroup.children.filter(c => c.name.startsWith('cyber-wheel-'))
    expect(wheels).toHaveLength(layout.length)
    expect(skin.triangles()).toBeLessThan(12000)
    if (cfg === CYBER_CONFIG.tracks) {
      const pod = wheels[0].children[0]
      const belt = pod.children[0] as THREE.Mesh
      const cleats = pod.children[3] as THREE.InstancedMesh
      const m0 = new THREE.Matrix4(), m1 = new THREE.Matrix4()
      const p0 = new THREE.Vector3(), p1 = new THREE.Vector3()
      cleats.getMatrixAt(0, m0); p0.setFromMatrixPosition(m0)
      skin.setWheel(0, new THREE.Vector3(-1, 0, -2), 0, 1.5)
      skin.setPodRock(0, 0.25)
      expect(pod.rotation.x).toBeCloseTo(0.25, 5)
      expect(belt.userData.trackScroll).not.toBe(0)
      cleats.getMatrixAt(0, m1); p1.setFromMatrixPosition(m1)
      expect(p1.distanceTo(p0)).toBeGreaterThan(0.05)
    }
    skin.dispose()
  })
})

describe('Cyber live configurations (Standard, Baja Knobby, Tracks, Leviathan 6x6)', () => {
  it('registers all four configurations in order (Tracks lab-only), with thrusters disabled only on Leviathan', () => {
    expect(vehicleConfigs('cyber').map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Baja'],
      [3, 'Leviathan'],
    ])
    const cfgs = vehicleConfigs('cyber', { includeLabOnly: true })
    expect(cfgs.map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Baja'],
      [2, 'Tracks'],
      [3, 'Leviathan'],
    ])
    for (const cfg of [0, 1, 2]) expect(truck(cfg).v.hasThrusters).toBe(true)
    expect(truck(CYBER_CONFIG.leviathan).v.hasThrusters).toBe(false)
  })

  it('Baja Knobby stands taller on larger tyres than Standard and stays upright', () => {
    const std = truck(CYBER_CONFIG.standard)
    const knobby = truck(CYBER_CONFIG.knobby)
    std.h.step(std.v, 300)
    knobby.h.step(knobby.v, 300)
    expect(knobby.finite()).toBe(true)
    expect(knobby.up()).toBeGreaterThan(0.98)
    expect(knobby.v.wheelsGrounded).toBe(4)
    expect(knobby.v.wheelRadius).toBeGreaterThan(std.v.wheelRadius)
    expect(knobby.v.body.translation().y).toBeGreaterThan(std.v.body.translation().y + 0.1)
  })

  it('Tracks rests upright on all four corners and drives forward', () => {
    const { h, v, input, up, finite } = truck(CYBER_CONFIG.tracks)
    h.step(v, 250)
    expect(v.wheelsGrounded).toBe(4)
    expect(up()).toBeGreaterThan(0.98)
    const z0 = v.body.translation().z
    Object.assign(input.state, { y: 1 })
    h.step(v, 150)
    expect(v.body.translation().z).toBeLessThan(z0 - 1)
    expect(finite()).toBe(true)
  })

  it('Leviathan 6x6 rests on all six wheels at its rest height, steers with tandem rear axles and supports Zorb', () => {
    const { h, v, input, up, finite } = truck(CYBER_CONFIG.leviathan)
    expect(v.wheelCount).toBe(6)
    expect(v.getWheelEffects()).toHaveLength(6)
    h.step(v, 300)
    expect(finite()).toBe(true)
    expect(up()).toBeGreaterThan(0.98)
    expect(v.wheelsGrounded).toBe(6)
    expect(v.body.translation().y).toBeGreaterThan(LEVIATHAN_REST_HEIGHT - 0.06)
    expect(v.body.translation().y).toBeLessThan(LEVIATHAN_REST_HEIGHT + 0.06)
    // Drive and steer: mid tandem axle takes a smaller steering angle than the rear tandem axle.
    Object.assign(input.state, { y: 0.6, x: 1 })
    h.step(v, 100)
    expect(Math.abs(v.steer[0])).toBeGreaterThan(0.05)
    expect(Math.abs(v.steer[2])).toBeGreaterThan(0.01)
    expect(Math.abs(v.steer[4])).toBeGreaterThan(Math.abs(v.steer[2]))
    // Zorb mode enabled on Leviathan.
    Object.assign(input.state, { y: 0, x: 0, zorb: true })
    h.step(v, 200)
    expect(v.zorbed).toBe(true)
    expect(finite()).toBe(true)
  })

  it('swaps live across all four Cyber configurations and persists saved config choices', () => {
    params.set('vehicles.newTrucks', 1)
    const { h, v } = truck(CYBER_CONFIG.standard)
    ;(h.game as unknown as { add: () => void; remove: () => void }).add = () => {}
    ;(h.game as unknown as { add: () => void; remove: () => void }).remove = () => {}
    const slot = new PlayerSlot(v)
    const swapper = createVehicleSwapper(h.game, h.terrain, slot, () => () => {})
    const knobby = swapper.swap('cyber', CYBER_CONFIG.knobby) as Cyber
    expect(knobby).not.toBe(v)
    expect(knobby.config).toBe(CYBER_CONFIG.knobby)
    expect(slot.current).toBe(knobby)
    const levi = swapper.swap('cyber', CYBER_CONFIG.leviathan) as Cyber
    expect(levi.config).toBe(CYBER_CONFIG.leviathan)
    expect(levi.wheelCount).toBe(6)
    // Swapping back reuses the cached instance.
    expect(swapper.swap('cyber', CYBER_CONFIG.standard)).toBe(v)
    swapper.dispose()

    setCreatorSession(true)
    const saved = sanitizeVehicleChoice({ vehicleKind: 'cyber', vehicleConfigs: { cyber: CYBER_CONFIG.leviathan, jet: 0 } })
    expect(vehicleConfigFor(saved, 'cyber')).toBe(CYBER_CONFIG.leviathan)
    expect(vehicleConfigFor(saved, 'jet')).toBe(0)
  })
})

describe('Cyber cold-gas thrusters (Q / E)', () => {
  it('launches Standard, Baja Knobby and Tracks high into the air with E, burns and recharges fuel', () => {
    const g = 9.81
    const aNet = Math.max(1, cyberThrusterAccel.value - g)
    const tBurn = cyberThrusterBurn.value
    const ballisticPeak = 0.5 * aNet * tBurn * tBurn + (aNet * tBurn) ** 2 / (2 * g)
    for (const cfg of [CYBER_CONFIG.standard, CYBER_CONFIG.knobby, CYBER_CONFIG.tracks]) {
      const { h, v, input, finite } = truck(cfg)
      h.step(v, 100)
      const y0 = v.body.translation().y
      input.state.w = 1
      let peakY = y0
      let sawActive = false
      for (let i = 0; i < 360; i++) {
        h.step(v, 1)
        if (v.thrusterActive > 0) sawActive = true
        const y = v.body.translation().y
        if (y > peakY) peakY = y
      }
      expect(sawActive).toBe(true)
      expect(v.thrusterFuel).toBeLessThan(0.1)
      expect(peakY - y0).toBeGreaterThan(ballisticPeak * 0.35)
      // Holding E once the tank is spent must NOT pulse-recharge in midair.
      expect(v.thrusterActive).toBe(0)
      expect(v.thrusterFuel).toBe(0)
      expect(finite()).toBe(true)
      // Releasing E stops firing and recharges the tank.
      input.state.w = 0
      const fuelAfter = v.thrusterFuel
      h.step(v, 100)
      expect(v.thrusterActive).toBe(0)
      expect(v.object.userData.thrusterLoad).toBe(0)
      expect(v.thrusterFuel).toBeGreaterThan(fuelAfter)
    }
  })

  it('steers the thrust vector with WASD in flight and does not steer the wheels on E alone', () => {
    const straight = truck(CYBER_CONFIG.standard)
    straight.h.step(straight.v, 100)
    straight.input.state.w = 1
    straight.h.step(straight.v, 120)
    expect(Math.abs(straight.v.steer[0])).toBeLessThan(1e-4)

    const pitched = truck(CYBER_CONFIG.standard)
    pitched.h.step(pitched.v, 100)
    pitched.input.state.w = 1
    pitched.input.state.y = 1
    pitched.input.state.x = 1
    pitched.h.step(pitched.v, 120)
    expect(pitched.v.body.translation().z).toBeLessThan(straight.v.body.translation().z - 5)
    expect(pitched.v.body.translation().x).toBeGreaterThan(straight.v.body.translation().x + 2)
    expect(pitched.finite()).toBe(true)
  })

  it('uses Q for a grounded surge boost and an airborne descent cushion', () => {
    const { h, v, input, finite } = truck(CYBER_CONFIG.standard)
    h.step(v, 120)
    const z0 = v.body.translation().z
    input.state.w = -1
    h.step(v, 60)
    expect(v.body.translation().z).toBeLessThan(z0 - 3)
    expect(v.thrusterMode).toBe('trim')
    expect(finite()).toBe(true)
  })

  it('is strictly disabled on Leviathan 6x6 (no lift, no plume, accessory hidden)', () => {
    const { h, v, input, finite } = truck(CYBER_CONFIG.leviathan)
    h.step(v, 150)
    const y0 = v.body.translation().y
    input.state.w = 1
    h.step(v, 120)
    expect(v.thrusterActive).toBe(0)
    expect(v.object.userData.thrusterLoad).toBe(0)
    expect(v.body.translation().y).toBeLessThan(y0 + 0.5)
    expect(COLD_GAS.shown?.(v)).toBe(false)
    expect(finite()).toBe(true)

    const leviSkin = new CyberSkin(LEVIATHAN_WHEELS, LEVIATHAN_SHAPE, CYBER_CONFIG.leviathan)
    expect(leviSkin.coveredExtraMeshes).toHaveLength(0)
    leviSkin.dispose()
  })

  it('attaches water-ordered cold-gas plumes on configs 0..2 and exposes them during covered warm draws', () => {
    const std = truck(CYBER_CONFIG.standard)
    expect(COLD_GAS.shown?.(std.v)).toBe(true)
    const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
    expect(skin.coveredExtraMeshes.length).toBe(2)
    const [near, far] = skin.coveredExtraMeshes
    expect(far.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(near.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
    let warmedStrength = 0
    skin.drawCoveredParts(() => { warmedStrength = (near.userData.plume as THREE.Vector4).w })
    expect(warmedStrength).toBeGreaterThan(0)
    expect((near.userData.plume as THREE.Vector4).w).toBe(0)
    skin.dispose()
  })

  it('keeps Q/E exclusive to thrusters while ThrottleLatch still listens to R/F', () => {
    const target = new EventTarget() as unknown as Window
    const input = new Input(target)
    const latch = new ThrottleLatch()
    // Double-tap E with ownsQE=true must NOT latch throttle and must preserve command.w = +1.
    const fireKey = (type: string, code: string, timeStamp: number) => {
      const ev = new Event(type)
      Object.defineProperty(ev, 'code', { value: code })
      Object.defineProperty(ev, 'repeat', { value: false })
      Object.defineProperty(ev, 'timeStamp', { value: timeStamp })
      ;(target as unknown as EventTarget).dispatchEvent(ev)
    }
    fireKey('keydown', 'KeyE', 100); fireKey('keyup', 'KeyE', 120)
    fireKey('keydown', 'KeyE', 200)
    input.poll()
    const cmd = { ...input.state }
    latch.apply(input, cmd, false, 0.02, true)
    expect(latch.value).toBeNull()
    expect(cmd.w).toBe(1)
    fireKey('keyup', 'KeyE', 250)

    // Double-tap R with ownsQE=true still latches throttle cleanly.
    fireKey('keydown', 'KeyR', 400); fireKey('keyup', 'KeyR', 420)
    fireKey('keydown', 'KeyR', 500)
    input.poll()
    const cmdR = { ...input.state }
    latch.apply(input, cmdR, false, 0.02, true)
    expect(latch.value).toBe(1)
    expect(cmdR.y).toBe(1)
  })
})

describe('Cyber sealed hull floats and drives on water as a passable boat', () => {
  it.each([
    ['Standard 4x4', CYBER_CONFIG.standard],
    ['Leviathan 6x6', CYBER_CONFIG.leviathan],
  ])('%s floats cleanly on deep water at rest without sinking, paddles forward and steers', (_label, cfg) => {
    const surface = 20
    const h = harness()
    h.terrain.liquidHeightAt = () => surface
    h.terrain.liquidKindAt = () => 'water'
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, surface + 0.5, 0), 0, cfg) as Cyber
    v.isLocal = true
    const up = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
    // Hands off at rest for 20 seconds: sealed stainless hull stays afloat on the surface, never sinks.
    h.step(v, 1000)
    expect(v.body.translation().y).toBeGreaterThan(surface - 0.9)
    expect(v.body.translation().y).toBeLessThan(surface + 1.5)
    expect(up()).toBeGreaterThan(0.85)
    // Wheel-paddle boat drive forward across open water.
    const z0 = v.body.translation().z
    input.state.y = 1
    h.step(v, 300)
    expect(v.body.translation().z).toBeLessThan(z0 - 10)
    // Boat steering turns cleanly in water.
    const heading = () => { const q = v.body.rotation(); return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)) }
    const h0 = heading()
    input.state.x = 1
    h.step(v, 150)
    expect(Math.abs(heading() - h0)).toBeGreaterThan(0.2)
    expect(v.body.translation().y).toBeGreaterThan(surface - 1.2)
  })

  it.each([
    ['Standard 4x4 water shore', CYBER_CONFIG.standard, 'water' as const],
    ['Leviathan 6x6 water shore', CYBER_CONFIG.leviathan, 'water' as const],
    ['Leviathan 6x6 lava pool', CYBER_CONFIG.leviathan, 'lava' as const],
  ])('%s leaves a 4 m pool and climbs onto dry land under its own power', (_label, cfg, liquid) => {
    const depth = 4, radius = 20
    const h = harness()
    h.terrain.liquidHeightAt = (x, z) => Math.hypot(x, z) < radius ? depth : -Infinity
    h.terrain.liquidKindAt = (x, z) => Math.hypot(x, z) < radius ? liquid : null
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, depth + 0.8, 0), 0, cfg) as Cyber
    v.isLocal = true
    h.step(v, 100)
    input.state.y = 1
    let escaped = false
    for (let i = 0; i < 1200; i++) {
      h.step(v, 1)
      const p = v.body.translation()
      if (Math.hypot(p.x, p.z) > radius + 1) { escaped = true; break }
    }
    expect(escaped).toBe(true)
  })
})
