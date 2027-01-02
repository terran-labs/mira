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
import { FIXED_HZ, FIXED_DT, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { cleanKind } from '../../shared/protocol'
import { VEHICLE_KINDS, canonicalVehicleKind, createVehicle, isVehicleAvailable } from '../../src/vehicles'
import { isVehicleSelectable, setCreatorSession } from '../../src/vehicles/available'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { Cyber, CYBER_WHEELS, OFFROAD_WHEELS, LEVIATHAN_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT } from '../../src/vehicles/cyber/params'
import { COLD_GAS } from '../../src/vehicles/accessories'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { ThrottleLatch } from '../../src/core/ThrottleLatch'
import { OFFROAD_SHAPE, BAJA_WHEEL_OUTSET, CYBER_BAJA_TYRE_HALF_WIDTH, CYBER_SHAPE, FENDER_MARGIN, LEVIATHAN_SHAPE, cyberArches, cyberShapeFor } from '../../src/vehicles/cyber/shape'
import { RAPIER } from '../../src/core/physics'
import { PAGES, PAGE_FRONT, coverFrame, pageSize, solarPhases } from '../../src/vehicles/cyber/solarTonneau'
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

  it('is offered in the switcher to every player beside Omega while vehicles.newTrucks is on, with config 0 as default', () => {
    expect(params.get('vehicles.newTrucks')?.def.default).toBe(1)
    // Explicitly disabled: hidden remotely and in switcher.
    params.set('vehicles.newTrucks', 0)
    expect(isVehicleAvailable('cyber')).toBe(false)
    expect(isVehicleSelectable('cyber')).toBe(false)
    expect(playVehicles().some(v => v.id === 'cyber')).toBe(false)
    expect(sanitizeVehicleChoice({ vehicleKind: 'cyber' }).vehicleKind).toBe('buggy-syn3h')
    expect(canonicalVehicleKind('cyber')).toBe('buggy')
    // Default (on), regular player (not creator/admin, #450): offered beside Omega with Standard (0) as default.
    params.set('vehicles.newTrucks', 1)
    setCreatorSession(false)
    expect(isVehicleAvailable('cyber')).toBe(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    const ids = playVehicles().map(v => v.id)
    expect(ids.indexOf('cyber')).toBe(ids.indexOf('omega') - 1)
    const guestSaved = sanitizeVehicleChoice({ vehicleKind: 'cyber' })
    expect(guestSaved.vehicleKind).toBe('cyber')
    expect(vehicleConfigFor(guestSaved, 'cyber')).toBe(0)
    expect(canonicalVehicleKind('cyber')).toBe('cyber')
    // Authenticated admin/creator: offered the same way.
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

  it.each([CYBER_CONFIG.standard, CYBER_CONFIG.knobby, CYBER_CONFIG.leviathan])(
    'config %i follows both legs of a fast S-turn without spinning or rolling over',
    config => {
      const { h, v, input, up, finite } = truck(config)
      try {
        h.step(v, FIXED_HZ)
        v.body.setLinvel({ x: 0, y: 0, z: -40 }, true)
        input.state.y = 1
        for (const direction of [1, -1, 1, -1]) {
          input.state.x = direction
          for (let i = 0; i < FIXED_HZ; i++) {
            h.step(v)
            const q = v.body.rotation(), velocity = v.body.linvel()
            const noseX = -2 * (q.x * q.z + q.w * q.y)
            const noseZ = 2 * (q.x * q.x + q.y * q.y) - 1
            expect(finite() && v.steer.every(Number.isFinite)).toBe(true)
            expect(up()).toBeGreaterThan(0)
            expect(noseX * velocity.x + noseZ * velocity.z).toBeGreaterThan(0)
          }
          expect(-direction * v.body.angvel().y).toBeGreaterThan(0)
        }
      } finally {
        v.dispose()
        h.world.free()
      }
    },
  )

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

  it('aligns the Standard stand-in with the measured body and ground', () => {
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
    ['Baja', OFFROAD_WHEELS, OFFROAD_SHAPE, CYBER_CONFIG.knobby],
    ['Tracks', OFFROAD_WHEELS, OFFROAD_SHAPE, CYBER_CONFIG.tracks],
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

describe('Cyber live configurations (Standard, Behemoth, Tracks, Leviathan 6x6)', () => {
  it('registers all four configurations in order (Tracks lab-only), with thrusters strictly on Standard only', () => {
    expect(vehicleConfigs('cyber').map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Behemoth'],
      [3, 'Leviathan'],
    ])
    const cfgs = vehicleConfigs('cyber', { includeLabOnly: true })
    expect(cfgs.map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Behemoth'],
      [2, 'Tracks'],
      [3, 'Leviathan'],
    ])
    expect(truck(CYBER_CONFIG.standard).v.hasThrusters).toBe(true)
    for (const cfg of [CYBER_CONFIG.knobby, CYBER_CONFIG.tracks, CYBER_CONFIG.leviathan]) {
      expect(truck(cfg).v.hasThrusters).toBe(false)
    }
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

describe('Cyber cold-gas thrusters (Space, 9-DOF)', () => {
  /** A truck high in the air, falling, past the near-ground window. */
  function airborne(cfg = CYBER_CONFIG.standard) {
    const t = truck(cfg)
    t.v.teleport(new THREE.Vector3(0, 120, 0), 0)
    t.h.step(t.v, 30)
    expect(t.v.wheelsGrounded).toBe(0)
    return t
  }
  const axes = (v: Cyber) => {
    const q = v.body.rotation(), m = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w))
    const right = new THREE.Vector3(), up = new THREE.Vector3(), back = new THREE.Vector3()
    m.extractBasis(right, up, back)
    return { right, up, forward: back.negate() }
  }

  it('Space alone pops Standard straight up off the ground, burns the tank and refills it (disabled on non-Standard configs)', () => {
    const { h, v, input, finite } = truck(CYBER_CONFIG.standard)
    h.step(v, 100)
    const p0 = v.body.translation()
    input.state.special = true
    h.step(v, 2)
    expect(v.thrusterMode).toBe('lift')
    const burn = Number(params.get('cyber.thrusterBurn')!.value)
    let peak = p0.y
    for (let i = 0; i < Math.ceil(burn / FIXED_DT) + 2; i++) { h.step(v, 1); peak = Math.max(peak, v.body.translation().y) }
    expect(peak - p0.y).toBeGreaterThan(5)
    // Straight up: it has not been pushed along.
    expect(Math.abs(v.body.translation().z - p0.z)).toBeLessThan(3)
    // Spent while Space stays held: off, not pulsing.
    expect(v.thrusterFuel).toBe(0)
    expect(v.thrusterActive).toBe(0)
    input.state.special = false
    h.step(v, 200)
    expect(v.thrusterFuel).toBeGreaterThan(0)
    expect(v.object.userData.thrusterLoad).toBe(0)
    expect(finite()).toBe(true)

    for (const cfg of [CYBER_CONFIG.knobby, CYBER_CONFIG.tracks, CYBER_CONFIG.leviathan]) {
      const other = truck(cfg)
      other.h.step(other.v, 60)
      other.input.state.special = true
      other.h.step(other.v, 30)
      expect(other.v.thrusterMode).toBe('off')
      expect(other.v.thrusterActive).toBe(0)
      expect(other.v.thrusterFuel).toBe(1)
    }
  })

  it('W + Space fires only the rear thrusters: a forward boost, not a lift', () => {
    const plain = truck()
    const boost = truck()
    for (const t of [plain, boost]) { t.h.step(t.v, 100); t.input.state.y = 1 }
    boost.input.state.special = true
    plain.h.step(plain.v, 3); boost.h.step(boost.v, 3)
    expect(boost.v.thrusterMode).toBe('boost')
    plain.h.step(plain.v, 90); boost.h.step(boost.v, 90)
    expect(boost.v.body.translation().z).toBeLessThan(plain.v.body.translation().z - 3)
    expect(boost.v.body.translation().y).toBeLessThan(2)
    expect(Math.abs(boost.v.steer[0])).toBeLessThan(1e-3)
  })

  it('in the air W pitches the nose down and S up, A / D roll, Q / E yaw', () => {
    const nose = (key: Partial<{ y: number; w: number; x: number }>) => {
      const t = airborne()
      Object.assign(t.input.state, key)
      // A third of a second: long enough to turn well past the threshold, short of a half roll.
      t.h.step(t.v, 20)
      expect(t.v.thrusterMode).toBe('attitude')
      expect(t.finite()).toBe(true)
      return t
    }
    expect(axes(nose({ y: 1 }).v).forward.y).toBeLessThan(-0.2)
    expect(axes(nose({ y: -1 }).v).forward.y).toBeGreaterThan(0.2)
    // D rolls right (the right side drops), A left.
    expect(axes(nose({ x: 1 }).v).right.y).toBeLessThan(-0.2)
    expect(axes(nose({ x: -1 }).v).right.y).toBeGreaterThan(0.2)
    // E yaws right: the nose swings toward +X.
    expect(axes(nose({ w: 1 }).v).forward.x).toBeGreaterThan(0.2)
    expect(axes(nose({ w: -1 }).v).forward.x).toBeLessThan(-0.2)
  })

  it('in the air W + Space boosts along the nose and Shift lifts along belly +Y, so a rolled truck lifts sideways (#778)', () => {
    const boosted = airborne()
    const vz0 = boosted.v.body.linvel().z
    boosted.input.state.y = 1
    boosted.input.state.special = true
    boosted.h.step(boosted.v, 30)
    expect(boosted.v.thrusterMode).toBe('boost')
    expect(boosted.v.body.linvel().z).toBeLessThan(vz0 - 2)

    const level = airborne(), rolled = airborne()
    rolled.input.state.x = 1
    rolled.h.step(rolled.v, 25)
    rolled.input.state.x = 0
    const vy0 = level.v.body.linvel().y
    level.input.state.brakes = true; rolled.input.state.brakes = true
    level.h.step(level.v, 30); rolled.h.step(rolled.v, 30)
    expect(level.v.thrusterMode).toBe('lift')
    expect(level.v.body.linvel().y).toBeGreaterThan(vy0 + 2)
    // Rolled right, belly lift's sideways share pushes toward +X.
    expect(rolled.v.body.linvel().x).toBeGreaterThan(1)
  })

  it('holds Space: the key\'s release stops the thrusters on a real Input', () => {
    const h = harness()
    const target = new EventTarget() as unknown as Window
    const input = new Input(target)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, 0) as Cyber
    v.isLocal = true
    const key = (type: string) => { const ev = new Event(type); Object.defineProperty(ev, 'code', { value: 'Space' }); ;(target as unknown as EventTarget).dispatchEvent(ev) }
    h.step(v, 60)
    key('keydown'); input.poll()
    h.step(v, 10)
    expect(v.thrusterActive).toBeGreaterThan(0)
    key('keyup'); input.poll()
    h.step(v, 5)
    expect(input.state.special).toBe(false)
    expect(v.thrusterActive).toBe(0)
  })

  it('is strictly disabled on Leviathan 6x6 (no lift, no plume, accessory hidden)', () => {
    const { h, v, input, finite } = truck(CYBER_CONFIG.leviathan)
    h.step(v, 150)
    const y0 = v.body.translation().y
    input.state.special = true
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

  it('shows the THRUSTERS row on Space with the tank as its gauge, only on trucks with thrusters', () => {
    const { h, v, input } = truck()
    expect(COLD_GAS.cap).toBe('Space')
    expect(COLD_GAS.name.toUpperCase()).toBe('THRUSTERS')
    const out = { on: false, value: '', moving: -1, level: -1, unavailable: '' }
    h.step(v, 60)
    COLD_GAS.read(v, input.state, out)
    expect(out.level).toBe(1)
    expect(out.value).toBe('Ready')
    input.state.special = true
    h.step(v, 40)
    COLD_GAS.read(v, input.state, out)
    expect(out.on).toBe(true)
    expect(out.level).toBeLessThan(1)
    expect(COLD_GAS.shown?.(truck(CYBER_CONFIG.leviathan).v)).toBe(false)
  })

  it('lights the belly pair opposite the dropping side and yaw jets on opposing corners', () => {
    const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
    const idle = { pitch: 0, roll: 0, yaw: 0, belly: 0, boost: 0, retro: 0 }
    const push = skin.coveredExtraMeshes[0].userData.thrusterPush as THREE.Vector4
    const gas = skin.coveredExtraMeshes[2].geometry as THREE.InstancedBufferGeometry
    const points = gas.getAttribute('gasBall')
    const corners = () => {
      const result = new Set<string>()
      for (let i = 0; i < gas.instanceCount; i++) {
        const x = points.getX(i), z = points.getZ(i)
        result.add(Math.sign(x) + ',' + Math.sign(z))
      }
      return result
    }
    for (const sign of [-1, 1]) {
      skin.setThrusters({ ...idle, pitch: sign }, 0.1)
      expect(Math.sign(push.x - push.z)).toBe(sign)
      expect(Math.sign(push.y - push.w)).toBe(sign)
      skin.setThrusters({ ...idle, roll: sign }, 0.1)
      expect(Math.sign(push.y - push.x)).toBe(sign)
      expect(Math.sign(push.w - push.z)).toBe(sign)
      skin.setThrusters(null, 0)
      skin.setThrusters({ ...idle, yaw: sign }, 0.1)
      expect(corners()).toEqual(new Set([`1,${-sign}`, `-1,${sign}`]))
    }
    skin.setThrusters(null, 0)
    skin.setThrusters({ ...idle, retro: 1 }, 0.1)
    expect(corners()).toEqual(new Set(['1,-1', '-1,-1']))
    skin.setThrusters(null, 0)
    expect(gas.instanceCount).toBe(0)
    skin.dispose()
  })

  it('attaches water-ordered cold-gas plumes on Standard and exposes them during covered warm draws', () => {
    const std = truck(CYBER_CONFIG.standard)
    expect(COLD_GAS.shown?.(std.v)).toBe(true)
    const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
    const [near, far, gas] = skin.coveredExtraMeshes
    expect(far.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(near.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
    let warmedStrength = 0
    expect(near.visible).toBe(false)
    skin.drawCoveredParts(() => {
      expect(near.visible).toBe(true)
      expect(gas.visible).toBe(true)
      warmedStrength = (near.userData.plume as THREE.Vector4).w
    })
    expect(near.visible).toBe(false)
    expect(gas.visible).toBe(false)
    skin.setThrusters({ boost: 1, pitch: 0, roll: 0, yaw: 0, belly: 0, retro: 0 }, .1)
    expect(near.visible).toBe(false)
    expect(gas.visible).toBe(true)
    skin.setThrusters(null, 1 / 60)
    expect((near.userData.plume as THREE.Vector4).y).toBeGreaterThan(0)
    expect(gas.visible).toBe(true)
    for (let i = 0; i < 60; i++) skin.setThrusters(null, 1 / 60)
    expect(gas.visible).toBe(false)
    expect((near.userData.plume as THREE.Vector4).y).toBe(0)
    expect(warmedStrength).toBeGreaterThan(0)
    expect((near.userData.plume as THREE.Vector4).w).toBe(0)
    skin.dispose()
  })

  it('exposes the Leviathan solar tonneau during covered warm draws on both Standard and Leviathan when enabled (#408)', () => {
    const prev = params.get('cyber.solarArray')
    params.set('cyber.solarArray', 1)
    try {
      const std = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
      expect(std.solar.isEnabled).toBe(false)
      let stdShown = false
      std.drawCoveredParts(() => { stdShown = std.solar.isEnabled && std.solar.arrayShown })
      expect(stdShown).toBe(true)
      expect(std.solar.isEnabled).toBe(false)
      std.dispose()

      const levi = new CyberSkin(LEVIATHAN_WHEELS, LEVIATHAN_SHAPE, CYBER_CONFIG.leviathan)
      expect(levi.solar.isEnabled).toBe(true)
      expect(levi.solar.arrayShown).toBe(false)
      let leviShown = false
      levi.drawCoveredParts(() => { leviShown = levi.solar.arrayShown })
      expect(leviShown).toBe(true)
      expect(levi.solar.arrayShown).toBe(false)
      levi.dispose()
    } finally {
      params.set('cyber.solarArray', prev)
    }
  })

  it('keeps Q/E off the throttle latch while ThrottleLatch still listens to R/F', () => {
    const target = new EventTarget() as unknown as Window
    const input = new Input(target)
    const latch = new ThrottleLatch()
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
    fireKey('keydown', 'KeyR', 400); fireKey('keyup', 'KeyR', 420)
    fireKey('keydown', 'KeyR', 500)
    input.poll()
    const cmdR = { ...input.state }
    latch.apply(input, cmdR, false, 0.02, true)
    expect(latch.value).toBe(1)
    expect(cmdR.y).toBe(1)
  })
})

describe('Cyber stance, landings and fenders', () => {
  it.each([
    ['Standard', CYBER_CONFIG.standard, CYBER_SHAPE.ground],
    ['Baja', CYBER_CONFIG.knobby, CYBER_SHAPE.ground + 0.527 - 0.31],
    ['Leviathan', CYBER_CONFIG.leviathan, LEVIATHAN_SHAPE.ground],
  ])('%s rests on its drawing\'s ground, so its tyres fill the arches as drawn', (_l, cfg, drawn) => {
    const { h, v, up } = truck(cfg)
    h.step(v, 300)
    expect(up()).toBeGreaterThan(0.98)
    expect(Math.abs(v.body.translation().y - drawn)).toBeLessThan(0.04)
  })

  it.each([
    ['Standard', CYBER_CONFIG.standard, 9.81], ['Baja', CYBER_CONFIG.knobby, 9.81], ['Baja on Mars', CYBER_CONFIG.knobby, 3.71], ['Leviathan', CYBER_CONFIG.leviathan, 9.81],
  ])('%s dropped 100 m soaks the landing up instead of rebounding high (gravity %s)', (_l, cfg, g) => {
    const h = harness(g)
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, 100, 0), 0, cfg) as Cyber
    v.isLocal = true
    let landed = false, peak = 0
    for (let i = 0; i < 60 * 20; i++) {
      h.step(v, 1)
      if (v.wheelsGrounded > 0) landed = true
      if (landed) peak = Math.max(peak, v.body.translation().y)
    }
    expect(landed).toBe(true)
    // A 100 m fall once bounced 16 m back up. Now a few metres at most.
    expect(peak).toBeLessThan(6)
    expect(v.body.translation().y).toBeLessThan(1.5)
  })

  it.each([
    ['Standard', CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard],
    ['Baja', OFFROAD_WHEELS, OFFROAD_SHAPE, CYBER_CONFIG.knobby],
    ['Leviathan', LEVIATHAN_WHEELS, LEVIATHAN_SHAPE, CYBER_CONFIG.leviathan],
  ])('%s never draws a wheel into its fender, however far the suspension compresses', (_l, layout, shape, cfg) => {
    const skin = new CyberSkin(layout, shape, cfg)
    const tyre = cfg === CYBER_CONFIG.knobby ? 1.17 : 1
    skin.setTyreScale(tyre, 1)
    const arches = cyberArches(cfg)
    const wheels = skin.object.getObjectByName('cyber-wheels')!.children.filter(c => c.name.startsWith('cyber-wheel-'))
    const hubZ = (i: number) => -layout[i].axle * shape.hub.z
    const r = shape.wheelRadius * tyre
    for (let i = 0; i < layout.length; i++) {
      const z = hubZ(i)
      const rest = skin.restHubY() - shape.ground
      // Room to compress above the drawn rest before the clamp holds the wheel.
      expect(skin.maxHubY(i, z) - rest).toBeGreaterThan(0.05)
      // Rammed up 1 m (full compression and then some): held under the arch.
      skin.setWheel(i, new THREE.Vector3(layout[i].side, rest + 1, z), 0, 0)
      const y = wheels[i].position.y
      expect(y).toBeLessThanOrEqual(skin.maxHubY(i, z) + 1e-9)
      const arch = arches.find(a => a.axleZ.some(az => Math.abs(az - z) < 1e-3))!
      for (let k = 0; k + 1 < arch.points.length; k++) {
        const [az, ay] = arch.points[k], [bz, by] = arch.points[k + 1]
        const dz = bz - az, dy = by - ay
        const t = Math.max(0, Math.min(1, ((z - az) * dz + (y + shape.ground - ay) * dy) / (dz * dz + dy * dy)))
        const d = Math.hypot(z - (az + dz * t), y + shape.ground - (ay + dy * t))
        expect(d).toBeGreaterThanOrEqual(r + FENDER_MARGIN - 1e-3)
      }
    }
    skin.dispose()
  })

  it('draws the Baja knobbies wider than the road tyres with the same outer track', () => {
    expect(CYBER_BAJA_TYRE_HALF_WIDTH).toBeGreaterThan(OFFROAD_SHAPE.tyreHalfWidth * 1.3)
    const outer = (outset: number, half: number) => OFFROAD_SHAPE.hub.x + outset + half * (1 + 0.17 * 0.5)
    expect(outer(BAJA_WHEEL_OUTSET, CYBER_BAJA_TYRE_HALF_WIDTH)).toBeCloseTo(outer(0.14, OFFROAD_SHAPE.tyreHalfWidth), 6)
  })
})

describe('Leviathan solar tonneau (3 x 3 book fold)', () => {
  /** A truck with its skin attached (createVehicle builds none without a DOM). */
  async function skinned(cfg: number = CYBER_CONFIG.leviathan) {
    const t = truck(cfg)
    const layout = cfg === CYBER_CONFIG.leviathan ? LEVIATHAN_WHEELS : cfg === CYBER_CONFIG.standard ? CYBER_WHEELS : OFFROAD_WHEELS
    const shape = cyberShapeFor(cfg)
    const v = new Cyber(t.h.game, t.h.terrain, new THREE.Vector3(0, 1.8, 0), 0, () => new CyberSkin(layout, shape, cfg), cfg)
    v.isLocal = true
    t.v.dispose()
    for (let i = 0; i < 20 && !(v as unknown as { currentSkin: unknown }).currentSkin; i++) await new Promise(r => setTimeout(r, 0))
    const skin = (v as unknown as { currentSkin: CyberSkin }).currentSkin
    expect(skin).toBeTruthy()
    const run = (n: number) => { for (let i = 0; i < n; i++) { t.h.step(v, 1); v.update(1 / 60, 1) } }
    return { ...t, v, skin, run }
  }

  it('unfolds after standing still with room around it, and folds back when it drives', async () => {
    params.set('cyber.solarArray', 1)
    const { v, input, skin, run } = await skinned()
    run(60)
    expect(skin.solar.fold).toBe(0)
    expect(skin.solar.coverOpen).toBe(0)
    run(60 * 10)
    expect(skin.solar.fold).toBe(1)
    input.state.y = 1
    run(60 * 4)
    // Stowed and shut: the pages back in the vault, the cover rolled closed over them.
    expect(skin.solar.fold).toBe(0)
    expect(skin.solar.coverOpen).toBe(0)
    expect(skin.solar.arrayShown).toBe(false)
    expect(v.parkedTime).toBe(0)
  })

  it.each([1, -1])('keeps the array out while steering in brake-held creep (%i)', async direction => {
    params.set('cyber.solarArray', 1)
    const { h, v, input, skin, run } = await skinned()
    try {
      run(60 * 10)
      expect(skin.solar.fold).toBe(1)
      const start = v.body.translation()
      const heading = v.body.rotation().y
      input.state.brakes = true
      input.state.y = direction
      input.state.x = .5
      run(90)
      expect(v.creeping).toBe(true)
      expect((start.z - v.body.translation().z) * direction).toBeGreaterThan(.1)
      expect(Math.abs(v.body.rotation().y - heading)).toBeGreaterThan(.01)
      expect(skin.solar.fold).toBe(1)
      input.state.brakes = false
      run(60 * 4)
      expect(skin.solar.fold).toBe(0)
    } finally {
      v.dispose()
      h.world.free()
    }
  })

  it('stows the array when clearance closes during brake-held creep', async () => {
    params.set('cyber.solarArray', 1)
    const { h, v, input, skin, run } = await skinned()
    try {
      run(60 * 10)
      expect(skin.solar.fold).toBe(1)
      input.state.brakes = true
      input.state.y = 1
      run(20)
      expect(v.creeping).toBe(true)
      const pos = v.body.translation()
      h.world.createCollider(RAPIER.ColliderDesc.cuboid(.15, 3, 8).setTranslation(pos.x + 2.4, pos.y, pos.z))
      run(15)
      expect(skin.solar.fold).toBeLessThan(1)
    } finally {
      v.dispose()
      h.world.free()
    }
  })

  it.each([
    ['a wall 1 m off its right side', [2.4, 2, 2.5, 0.2, 3, 4]],
    ['a wall 1 m behind its tailgate', [0, 2, 5.2, 4, 3, 0.2]],
  ])('stays folded with %s', async (_l, [x, y, z, hx, hy, hz]) => {
    params.set('cyber.solarArray', 1)
    const { h, skin, run } = await skinned()
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z))
    run(60 * 10)
    expect(skin.solar.fold).toBe(0)
  })

  it('is built only on the Leviathan', () => {
    params.set('cyber.solarArray', 1)
    for (const [layout, shape, cfg] of [[CYBER_WHEELS, CYBER_SHAPE, 0], [OFFROAD_WHEELS, OFFROAD_SHAPE, 1], [OFFROAD_WHEELS, OFFROAD_SHAPE, 2]] as const) {
      const skin = new CyberSkin(layout, shape, cfg)
      expect(skin.solar.triangles()).toBe(0)
      skin.dispose()
    }
    const levi = new CyberSkin(LEVIATHAN_WHEELS, LEVIATHAN_SHAPE, CYBER_CONFIG.leviathan)
    expect(levi.solar.triangles()).toBeGreaterThan(0)
    expect(levi.solar.triangles()).toBeLessThan(8000)
    levi.dispose()
  })

  /** The Leviathan's array, its deck plane in the body frame, and its parts at a fold value. */
  function array() {
    params.set('cyber.solarArray', 1)
    const skin = new CyberSkin(LEVIATHAN_WHEELS, LEVIATHAN_SHAPE, CYBER_CONFIG.leviathan)
    const c = coverFrame(true), ground = LEVIATHAN_SHAPE.ground
    // The deck plane, carried on forward as the roof up to its peak and back past the tailgate.
    const deck = (z: number) => c.y0 - ground + (c.y1 - c.y0) / (c.z1 - c.z0) * (z - c.z0)
    const half = (z: number) => c.half0 + (c.half1 - c.half0) * Math.max(0, Math.min(1, (z - c.z0) / (c.z1 - c.z0)))
    const parts = (t: number, part?: string) => skin.solar.exportParts(t).filter(p => !part || p.part === part)
    const points = function* (list: ReturnType<typeof parts>) {
      for (const p of list) for (let i = 0; i < p.positions.length; i += 3) yield [p.positions[i], p.positions[i + 1], p.positions[i + 2]] as const
    }
    return { skin, c, deck, half, parts, points }
  }

  it('places the nine deployed collecting faces in one world plane even on a slope', () => {
    const { skin } = array()
    try {
      skin.solar.object.updateMatrixWorld(true)
      const slope = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(.22, .4, -.12))
      slope.setPosition(4, 2, -9)
      const world = slope.multiply(skin.solar.object.matrixWorld)
      const plate = new THREE.Matrix4()
      const plane = new THREE.Plane()
      for (let i = 0; i < PAGES.length; i++) {
        skin.solar.pageMatrix(i, 1, plate).premultiply(world)
        const normal = new THREE.Vector3(0, 1, 0).transformDirection(plate)
        const center = new THREE.Vector3(0, .0008, 0).applyMatrix4(plate)
        if (i === 0) plane.setFromNormalAndCoplanarPoint(normal, center)
        expect(normal.dot(plane.normal)).toBeCloseTo(1, 8)
        expect(plane.distanceToPoint(center)).toBeCloseTo(0, 8)
      }
    } finally {
      skin.dispose()
    }
  })

  it('driving: the ribbed cover is closed over the whole vault and nothing under it is drawn', () => {
    const { skin, c, parts, points } = array()
    expect(skin.solar.coverOpen).toBe(0)
    skin.solar.pose(0)
    expect(skin.solar.arrayShown).toBe(false)
    const drawn = parts(0)
    expect(drawn.every(p => p.part === 'cover')).toBe(true)
    // The slats and the housing lip reach from the cover's front edge to the tailgate.
    let zMin = Infinity, zMax = -Infinity
    for (const [, , z] of points(drawn)) { zMin = Math.min(zMin, z); zMax = Math.max(zMax, z) }
    expect(zMin).toBeLessThan(c.z0 + 0.03)
    expect(zMax).toBeGreaterThan(c.z1 - 0.03)
    skin.dispose()
  })

  it('parked: the cover rolls up, then the stack lifts out on its struts, then 1 -> 3, then 3 -> 9, in that order', () => {
    // Each phase finishes before the next begins (the two book pages overlap by design, the right
    // starting once the left is past upright).
    let last = { roll: 0, lift: 0, left: 0, right: 0, aft: 0, fore: 0 }
    for (let t = 0; t <= 1.0001; t += 0.01) {
      const ph = solarPhases(t)
      if (ph.lift > 0) expect(ph.roll).toBe(1)
      if (ph.left > 0) expect(ph.lift).toBe(1)
      if (ph.right > 0) expect(ph.left).toBeGreaterThan(0.5)
      if (ph.aft > 0) expect(ph.right).toBe(1)
      if (ph.fore > 0) expect(ph.aft).toBeGreaterThan(0.5)
      for (const k of Object.keys(ph) as (keyof typeof ph)[]) expect(ph[k]).toBeGreaterThanOrEqual(last[k])
      last = ph
    }
    expect(Object.values(solarPhases(1)).every(v => v === 1)).toBe(true)

    const { skin, c, deck, half, parts, points } = array()
    const { w, l } = pageSize(c)
    // Cover rolled away, stack not yet lifted: no slat left on the deck, every page down in the vault.
    const rolled = parts(0.18)
    expect(rolled.filter(p => p.part === 'cover')).toHaveLength(1)
    for (const [x, y, z] of points(rolled.filter(p => p.part === 'cells'))) {
      expect(y - deck(z)).toBeLessThan(-0.1)
      expect(Math.abs(x)).toBeLessThanOrEqual(half(z) + 1e-3)
    }
    // Lifted, before the first page opens: the whole stack clear of the rails on its struts.
    const lifted = parts(0.36)
    expect(lifted.some(p => p.part === 'strut')).toBe(true)
    for (const [, y, z] of points(lifted.filter(p => p.part === 'frame'))) expect(y - deck(z)).toBeGreaterThan(0.2)
    // Deployed: nine pages, a 3 x 3 grid a page apart, every point over the deck plane (so over the roof's peak).
    const centres = parts(1, 'cells').map(p => {
      let x = 0, z = 0
      for (let i = 0; i < p.positions.length; i += 3) {
        x += p.positions[i]; z += p.positions[i + 2]
        expect(p.positions[i + 1] - deck(p.positions[i + 2])).toBeGreaterThan(0.05)
      }
      const n = p.positions.length / 3
      return [x / n, z / n]
    })
    expect(centres).toHaveLength(9)
    const mid = c.z0 + 0.03 + PAGE_FRONT + l / 2
    const xs = [...new Set(centres.map(([x]) => Math.round(x / w)))].sort(), zs = [...new Set(centres.map(([, z]) => Math.round((z - mid) / l)))].sort()
    expect(xs).toEqual([-1, 0, 1])
    expect(zs).toEqual([-1, 0, 1])

    // The fore row must stay above the cab during its swing, including its lowered final pose.
    const [windscreen, roof, cabBack] = LEVIATHAN_SHAPE.cab.map(i => LEVIATHAN_SHAPE.stations[i])
    const cabHalf = Math.max(windscreen.top[0], roof.top[0], cabBack.top[0])
    const peak = roof.top[1] - LEVIATHAN_SHAPE.ground
    let minOverCab = Infinity
    for (const t of [.76, .80, .85, .90, .94, 1]) {
      for (const [x, y, z] of points(parts(t, 'frame'))) {
        if (Math.abs(x) <= cabHalf && z >= windscreen.z && z <= cabBack.z) minOverCab = Math.min(minOverCab, y)
      }
    }
    expect(Number.isFinite(minOverCab)).toBe(true)
    expect(minOverCab).toBeGreaterThan(peak)
    skin.dispose()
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
    // Paddles forward (how fast is tuning: cyber.waterPaddle).
    expect(v.body.translation().z).toBeLessThan(z0 - 5)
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
