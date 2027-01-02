/**
 * The Omega, driven (issue 451). What must stay true for every build (the standard truck, the
 * lifted one, the tracked one, the six-wheeler):
 *
 *  - it rests upright on every wheel with nothing non-finite, and stays where it is;
 *  - it moves under throttle and turns under steering;
 *  - crab steer turns every wheel the same way, so it moves sideways without turning;
 *  - Space takes all four roof panels off and puts them back, and never reads as flight;
 *  - it sinks in water, stands on the bed, drives there and climbs out up a slope;
 *  - nothing but physics moves it in lava or water, and it leaves a pool under its own power
 *    (AGENTS.md, the owner's rule of 18 November 2026).
 *
 * Bugs these catch: a third axle that hangs in the air or tips the truck; a build that will
 * not drive; rear wheels that fight a crab; a roof that leaves a panel behind; a truck that
 * floats like a hovercraft; a truck a player can only leave a pool in by being moved.
 * How fast, how tight or how high any build is, is tuning and is not asserted.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { params } from '../../shared/params'
import { omegaTireScale } from '../../shared/omegaParams'
import { vehicleConfigs } from '../../src/vehicles/configs'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { LocalRescue } from '../../src/modes/Koth'
import { BoundsGuard } from '../../src/modes/Tag'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_COLOURS, OMEGA_EYE } from '../../src/vehicles/omega/omegaBody'
import { cockpitDistance, cockpitVolumeOf } from '../../src/world/water/vehicleCutout'
import { BELT_LINKS, beltAt } from '../../src/vehicles/omega/omegaWheels'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { LAMP_POSES, lampPoseFor } from '../../src/vehicles/effects/lamps'
import { OMEGA_BUILDS, OMEGA_KIND, omegaSteering, type OmegaSteer } from '../../src/vehicles/omega/omegaChassis'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const BUILDS = OMEGA_BUILDS.map(b => [b.name, b.id] as const)

/** Draws: one a mesh that is shown (a hidden group hides what is under it). */
function shownDraws(root: THREE.Object3D): number {
  let n = 0
  const walk = (o: THREE.Object3D) => { if (!o.visible) return; if (o instanceof THREE.Mesh) n++; for (const child of o.children) walk(child) }
  walk(root)
  return n
}
/** A surface of the truck by its material's name, wherever it was merged to. */
function surface(root: THREE.Object3D, name: string): THREE.MeshStandardMaterial[] {
  const found = new Set<THREE.MeshStandardMaterial>()
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    const material = o.material as THREE.Material
    for (const m of mergedSurfaces.get(material) ?? [material as THREE.MeshStandardMaterial]) if (m.name === name) found.add(m)
  })
  return [...found]
}

function truck(config: number, y = 2, setup?: (h: ReturnType<typeof harness>) => void) {
  const h = harness()
  setup?.(h)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const v = new Omega(h.game, h.terrain, new THREE.Vector3(0, y, 0), 0, config)
  v.isLocal = true
  const up = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
  const heading = () => { const q = v.body.rotation(); return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)) }
  const finite = () => {
    const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel(), w = v.body.angvel()
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, l.x, l.y, l.z, w.x, w.y, w.z, ...v.steer, ...v.drop, ...v.spin, ...v.load].every(Number.isFinite)
  }
  return { h, v, input, up, heading, finite }
}

/** Every non-physics write of the vehicle's position (as tests/vehicles2/no-reset.test.ts watches them). */
function watchWrites(v: Vehicle): string[] {
  const writes: string[] = []
  const set = v.body.setTranslation.bind(v.body)
  v.body.setTranslation = (p, wake) => { writes.push('setTranslation'); set(p, wake) }
  const teleport = v.teleport.bind(v)
  v.teleport = (p, h) => { writes.push('teleport'); teleport(p, h) }
  return writes
}

describe('the Omega\'s builds', () => {
  it('offers four, the standard truck first', () => {
    expect(vehicleConfigs(OMEGA_KIND).map(c => [c.id, c.name])).toEqual([[0, 'Standard'], [1, 'Behemoth'], [3, 'Leviathan']])
    expect(vehicleConfigs(OMEGA_KIND, { includeLabOnly: true }).map(c => [c.id, c.name])).toEqual([[0, 'Standard'], [1, 'Behemoth'], [2, 'Tracks'], [3, 'Leviathan']])
    expect(OMEGA_BUILDS.map(b => b.wheels.length)).toEqual([4, 4, 4, 6])
  })

  it.each(BUILDS)('%s rests upright on every wheel with nothing non-finite, at the height it reports', (_name, config) => {
    const { h, v, up, finite } = truck(config)
    h.step(v, 300)
    expect(finite()).toBe(true)
    expect(up()).toBeGreaterThan(0.97)
    expect(v.wheelsGrounded).toBe(v.wheelCount)
    expect(v.getWheelEffects()).toHaveLength(v.wheelCount)
    for (const contact of v.getWheelEffects()) expect(contact.grounded).toBe(true)
    // Parked, the height readout says it is on the ground.
    expect(Math.abs(v.body.translation().y - v.restHeight())).toBeLessThan(0.08)
    const before = v.body.translation(), y0 = before.y, x0 = before.x, z0 = before.z
    h.step(v, 150)
    const after = v.body.translation()
    expect(Math.abs(after.y - y0)).toBeLessThan(0.03)
    expect(Math.hypot(after.x - x0, after.z - z0)).toBeLessThan(0.2)
  })

  it.each(BUILDS)('%s moves forward under throttle, turns under steering and stops under the brake', (_name, config) => {
    const { h, v, input, up, heading, finite } = truck(config)
    h.step(v, 150)
    const z0 = v.body.translation().z
    Object.assign(input.state, { y: 1 })
    h.step(v, 150)
    expect(v.body.translation().z).toBeLessThan(z0 - 3) // -Z is forward
    const h0 = heading()
    Object.assign(input.state, { y: 0.5, x: 1 })
    h.step(v, 100)
    expect(Math.abs(heading() - h0)).toBeGreaterThan(0.1)
    expect(up()).toBeGreaterThan(0.6)
    Object.assign(input.state, { y: 0, x: 0, brakes: true })
    h.step(v, 300)
    const l = v.body.linvel()
    expect(Math.hypot(l.x, l.z)).toBeLessThan(0.3)
    expect(finite()).toBe(true)
  })

  it.each(BUILDS)('%s crab steers: every wheel turns the same way and it moves sideways without turning', (_name, config) => {
    const { h, v, input, heading } = truck(config)
    h.step(v, 150)
    const h0 = heading(), x0 = v.body.translation().x, z0 = v.body.translation().z
    // E, with gentle throttle: diagonally forward and to the right.
    Object.assign(input.state, { w: 1, y: 0.3 })
    h.step(v, 150)
    for (const angle of v.steer) expect(angle).toBeCloseTo(v.steer[0], 10)
    expect(v.steer[0]).toBeLessThan(-0.1)
    expect(v.body.translation().x).toBeGreaterThan(x0 + 1)
    expect(v.body.translation().z).toBeLessThan(z0 - 1)
    expect(Math.abs(heading() - h0)).toBeLessThan(0.08)
  })

  it.each(BUILDS)('%s takes its tyre size live and still stands on every wheel', (_name, config) => {
    const { h, v, up } = truck(config)
    h.step(v, 200)
    const y0 = v.body.translation().y
    params.set(omegaTireScale.def.id, 1.4)
    h.step(v, 300)
    expect(v.body.translation().y).toBeGreaterThan(y0 + 0.05)
    expect(v.wheelsGrounded).toBe(v.wheelCount)
    expect(up()).toBeGreaterThan(0.97)
  })

  it.each(BUILDS)('%s is drawn in few draws, within the triangle budget, wheels and all', (_name, config) => {
    const { v } = truck(config)
    // The body, two wheel draws (rubber and metal), and one linkage draw across every build (including Tracks, #1269).
    expect(shownDraws(v.object)).toBeLessThanOrEqual(16)
    expect(v.linkage).not.toBeNull()
    {
      const { object, mesh } = v.linkage!
      expect(shownDraws(object)).toBe(1)
      let packedDrawVisible = false
      v.object.traverseVisible(part => { if (part === mesh) packedDrawVisible = true })
      expect(packedDrawVisible).toBe(true)

      const slots = mergedSurfaces.get(mesh.material)
      const { index, drawRange } = mesh.geometry
      const surfaceId = mesh.geometry.getAttribute('surfaceId')
      if (!index || !slots || !surfaceId) throw new Error('Expected indexed linkage with packed surface materials')
      const surfacesDrawn = new Set<string>()
      const end = Math.min(index.count, drawRange.start + drawRange.count)
      for (let i = drawRange.start; i < end; i++) {
        surfacesDrawn.add(slots[surfaceId.getX(index.getX(i))].name)
      }
      expect(surfacesDrawn).toEqual(new Set(['linkage-steel', 'linkage-coil']))
    }
    expect(v.gear.meshes).toHaveLength(2)
    expect(v.craft.triangles + v.gear.triangles).toBeLessThanOrEqual(12000)
    for (const mesh of v.gear.meshes) {
      expect(Array.from(mesh.geometry.attributes.position.array).every(Number.isFinite)).toBe(true)
      if (mesh instanceof THREE.InstancedMesh) {
        expect(Array.from(mesh.instanceMatrix.array).every(Number.isFinite)).toBe(true)
      }
    }
    v.dispose()
  })
})

describe('the Omega\'s steering', () => {
  const limits = { steerAngle: 32, rearSteer: 9, crabAngle: 22, grip: 1.25 }
  const at = (steer: number, crab: number, speed: number): OmegaSteer => omegaSteering(steer, crab, speed, 3.2, 9.81, limits, { front: 0, rear: 0, same: 0 })

  it('slow, the rears turn against the fronts; fast, they stay straight and the fronts turn less', () => {
    const slow = at(1, 0, 2), fast = at(1, 0, 40)
    expect(slow.front).toBeLessThan(0)
    expect(slow.rear).toBeGreaterThan(0)
    expect(fast.rear).toBe(0)
    expect(Math.abs(fast.front)).toBeLessThan(Math.abs(slow.front))
    expect(Math.abs(slow.front)).toBeLessThanOrEqual(32 * Math.PI / 180 + 1e-9)
  })

  it('crab steer is one angle for every wheel, to the side asked for, and nothing when not asked', () => {
    const right = at(0, 1, 3), left = at(0, -1, 3)
    expect(right.front).toBe(0); expect(right.rear).toBe(0)
    expect(right.same).toBeLessThan(0)
    expect(left.same).toBeCloseTo(-right.same, 12)
    expect(at(1, 0, 3).same).toBe(0)
  })

  it('is finite at every speed and input', () => {
    for (const speed of [-60, -1, 0, 0.5, 1, 9, 25, 80]) for (const steer of [-1, 0, 1]) for (const crab of [-1, 0, 1]) {
      const s = at(steer, crab, speed)
      expect([s.front, s.rear, s.same].every(Number.isFinite)).toBe(true)
    }
  })
})

describe('Rey at the wheel (#1832)', () => {
  function seated() {
    const camera = new THREE.PerspectiveCamera()
    const { h, v, input } = truck(0, 2, h => Object.assign(h.game, { camera }))
    v.craft.mountDriver()
    const driver = v.craft.driver
    // Read the visible head through the actual shoulders in the drawn truck's frame.
    function look(yaw: number, pitch = 0, frames = 60) {
      const aim = new THREE.Euler(THREE.MathUtils.degToRad(pitch), THREE.MathUtils.degToRad(yaw), 0, 'YXZ')
      camera.quaternion.setFromEuler(aim).premultiply(v.object.quaternion)
      for (let i = 0; i < frames; i++) v.update(1 / 60, 1)
      const head = driver.head.getWorldQuaternion(new THREE.Quaternion())
      return new THREE.Vector3(0, 0, -1).applyQuaternion(head).applyQuaternion(v.object.quaternion.clone().invert())
    }
    return { h, v, input, driver, look, dispose() { v.dispose(); h.world.free() } }
  }

  it('holds his sight line as the wheel turns either way on a banked truck', () => {
    const { h, v, input, driver, look, dispose } = seated()
    try {
      for (const side of [-1, 1]) {
        input.state.x = side
        h.step(v, 20)
        v.snapPose(new THREE.Vector3(0, 2, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(.25, 1, -.4)))
        v.update(0, 1)
        const forward = look(0)
        expect(driver.pose.wheel * side).toBeLessThan(0)
        expect(forward.z).toBeCloseTo(-1, 6)
      }
    } finally { dispose() }
  })

  it('follows both camera axes gradually and stops short of looking sideways or vertically', () => {
    const { look, dispose } = seated()
    try {
      for (const side of [-1, 1]) {
        look(0)
        const first = look(90 * side, 0, 1)
        const turned = look(90 * side)
        expect(-side * first.x).toBeGreaterThan(0)
        expect(-side * first.x).toBeLessThan(-side * turned.x)
        expect(-side * turned.x).toBeGreaterThan(Math.sin(Math.PI / 4))
        expect(-turned.z).toBeGreaterThan(Math.cos(THREE.MathUtils.degToRad(70)))
        look(0)
        const start = look(0, 90 * side, 1)
        const tilted = look(0, 90 * side)
        expect(side * start.y).toBeGreaterThan(0)
        expect(side * tilted.y).toBeGreaterThan(side * start.y)
        expect(-tilted.z).toBeGreaterThan(Math.cos(Math.PI / 4))
      }
    } finally { dispose() }
  })

  it('settles through a rear orbit without a jump or a poisoned pose', () => {
    const { look, dispose } = seated()
    try {
      let last = look(90)
      for (let yaw = 91; yaw <= 270; yaw++) {
        const next = look(yaw, 0, 1)
        expect(next.dot(last)).toBeGreaterThan(Math.cos(THREE.MathUtils.degToRad(5)))
        if (yaw === 180) expect(-next.z).toBeGreaterThan(.98)
        last = next
      }
      expect(last.x).toBeGreaterThan(0)
      expect(look(NaN).z).toBeCloseTo(-1, 4)
      expect(look(45).x).toBeLessThan(0)
    } finally { dispose() }
  })

  it('keeps a remote driver independent of the viewing camera', () => {
    const { h, v, driver, look, dispose } = seated()
    try {
      v.isLocal = false
      v.input.x = 1
      h.step(v, 20)
      v.update(0, 1)
      const left = look(75, 30)
      const right = look(-75, -30)
      expect(driver.pose.wheel).toBeLessThan(0)
      expect(left.x).toBeGreaterThan(0)
      expect(right.dot(left)).toBeGreaterThan(.999)
    } finally { dispose() }
  })
})

describe('the Omega\'s sky roof', () => {
  it('Space takes all four panels off and puts them back, the driver stays at the wheel, and it never reads as flight', () => {
    const { h, v, input } = truck(0)
    h.step(v, 100)
    v.update(0.02, 1)
    expect(v.roofOpen).toBe(0)
    expect(v.craft.roof.panels.every(panel => panel.visible)).toBe(true)
    Object.assign(input.state, { special: true, x: 1 })
    h.step(v, 150)
    v.update(0.02, 1)
    expect(v.roofOpen).toBe(1)
    expect(v.craft.roof.open).toBe(1)
    expect(v.craft.roof.panels.every(panel => !panel.visible)).toBe(true)
    expect(v.wingsOpen).toBe(false)
    // The gecko is there to be seen, and it works the wheel.
    expect(v.craft.driver.object.visible).toBe(true)
    expect(v.craft.driver.pose.wheel).not.toBe(0)
    Object.assign(input.state, { special: false, x: 0 })
    h.step(v, 150)
    v.update(0.02, 1)
    expect(v.roofOpen).toBe(0)
    expect(v.craft.roof.panels.every(panel => panel.visible)).toBe(true)
  })

  it('a covered warm-up draws every panel and the driver, and puts the roof back as it was', () => {
    const { h, v, input } = truck(0)
    Object.assign(input.state, { special: true })
    h.step(v, 150)
    v.update(0.02, 1)
    let seen = 0
    v.drawCoveredRunningGear(() => { seen = v.craft.roof.panels.filter(panel => panel.visible).length })
    expect(seen).toBe(4)
    expect(v.craft.roof.panels.every(panel => !panel.visible)).toBe(true)
  })

  it('has a winch point at the front of its nose', () => {
    const { h, v } = truck(0)
    h.step(v, 50)
    v.update(0.02, 1)
    const nose = v.noseLocal(new THREE.Vector3())
    const box = new THREE.Box3().setFromObject(v.craft.object.clone())
    expect(nose.z).toBeLessThan(box.min.z + 0.2)
    expect(Math.abs(nose.x)).toBeLessThan(0.01)
    const drawn = v.drawnNose(1, new THREE.Vector3())
    expect(drawn.z).toBeLessThan(v.body.translation().z - 2)
  })
})

describe('the Omega in a Zorb', () => {
  it('hangs its wheels, drives nothing and stays finite', () => {
    const { h, v, input, finite } = truck(0)
    h.step(v, 100)
    Object.assign(input.state, { zorb: true, y: 1 })
    h.step(v, 200)
    expect(v.zorbed).toBe(true)
    expect(v.wheelsGrounded).toBe(0)
    expect(finite()).toBe(true)
  })
})

const SURFACE = 20

describe('the Omega in water and lava', () => {
  const pool = (liquid: 'lava' | 'water') => (h: ReturnType<typeof harness>) => {
    h.terrain.liquidHeightAt = () => SURFACE
    h.terrain.liquidKindAt = () => liquid
  }

  it.each(BUILDS)('%s sinks in deep water, stands on the bed and drives there', (_name, config) => {
    const { h, v, input, up, finite } = truck(config, SURFACE + 1, pool('water'))
    h.step(v, 1000)
    // On the bed, not at the surface.
    expect(v.body.translation().y).toBeLessThan(2)
    expect(v.wheelsGrounded).toBe(v.wheelCount)
    expect(up()).toBeGreaterThan(0.95)
    const z0 = v.body.translation().z
    Object.assign(input.state, { y: 1 })
    h.step(v, 250)
    expect(v.body.translation().z).toBeLessThan(z0 - 5)
    expect(v.body.translation().y).toBeLessThan(2)
    expect(finite()).toBe(true)
  })

  it.each(BUILDS)('%s climbs a 25 degree bed out of six metres of water', (_name, config) => {
    // A ramp rising ahead (-Z) from z = -5, under water 6 m deep that ends where the ramp breaks the surface.
    const angle = 25 * Math.PI / 180, depth = 6, shore = -5 - depth / Math.tan(angle)
    const { h, v, input, up } = truck(config, 2, (h) => {
      const along = new THREE.Vector3(0, Math.sin(angle), -Math.cos(angle)), normal = new THREE.Vector3(0, Math.cos(angle), Math.sin(angle))
      const centre = new THREE.Vector3(0, 0, -5).addScaledVector(along, 40).addScaledVector(normal, -0.5)
      h.world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.5, 40).setTranslation(centre.x, centre.y, centre.z)
        .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle)).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
      h.terrain.liquidHeightAt = (_x, z) => z > shore ? depth : -Infinity
      h.terrain.liquidKindAt = (_x, z) => z > shore ? 'water' : null
    })
    h.step(v, 150)
    const writes = watchWrites(v)
    Object.assign(input.state, { y: 1 })
    let out = Infinity
    for (let i = 0; i < 30 / 0.02 && out === Infinity; i++) {
      h.step(v)
      if (v.body.translation().y > depth + 2) out = i * 0.02
    }
    expect(out).toBeLessThan(30)
    expect(up()).toBeGreaterThan(0.7)
    expect(writes).toEqual([])
  })

  for (const liquid of ['lava', 'water'] as const) for (const start of ['floating', 'sunk'] as const) {
    it.each(BUILDS)(`%s held ${start} in deep ${liquid} for a minute is moved by nothing but physics`, (_name, config) => {
      const { h, v } = truck(config, start === 'floating' ? SURFACE + 1 : 1.5, pool(liquid))
      const rescue = new LocalRescue(h.game as unknown as Game, h.terrain, v)
      const bounds = new BoundsGuard(v, h.terrain)
      const writes = watchWrites(v)
      const game = h.game as unknown as { time: number }
      for (let i = 0; i < 3000; i++) {
        h.step(v)
        game.time += 0.02
        rescue.check()
        bounds.postPhysics()
      }
      expect(writes).toEqual([])
      const p = v.body.translation()
      expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    }, 60_000)
  }

  // As tests/vehicles2/no-reset.test.ts holds every listed kind to: out of a round pool at walking pace or better.
  const RADIUS = 25, BOUND_S = RADIUS / 1
  for (const liquid of ['lava', 'water'] as const) for (const depth of [1.5, 4, 12]) for (const start of ['surface', 'bed'] as const) {
    it.each(BUILDS)(`%s leaves ${depth} m of ${liquid} from the ${start} under its own power`, (_name, config) => {
      const { h, v, input } = truck(config, start === 'surface' ? depth + 1 : 1.5, (h) => {
        h.terrain.liquidHeightAt = (x, z) => Math.hypot(x, z) < RADIUS ? depth : -Infinity
        h.terrain.liquidKindAt = (x, z) => Math.hypot(x, z) < RADIUS ? liquid : null
      })
      h.step(v, 150)
      const writes = watchWrites(v)
      let out = Infinity
      for (let i = 0; i < BOUND_S / 0.02 && out === Infinity; i++) {
        Object.assign(input.state, { y: 1 })
        h.step(v)
        const p = v.body.translation()
        if (Math.hypot(p.x, p.z) > RADIUS + 2) out = i * 0.02
      }
      expect(out).toBeLessThan(BOUND_S)
      expect(writes).toEqual([])
    })
  }
})

describe('the Omega\'s looks', () => {
  it('wears Neptune Blue until it is given a player\'s paint, on the close build and the distant ones alike', () => {
    const { v } = truck(0)
    const paint = surface(v.object, 'paint')
    // One paint surface, shared by every detail level.
    expect(paint).toHaveLength(1)
    expect(paint[0].color.getHex()).toBe(OMEGA_COLOURS.paint)
    v.setColors('#c81e1e', '#22cc44')
    expect(paint[0].color.getHexString()).toBe('c81e1e')
    expect(surface(v.object, 'hook')[0].color.getHexString()).toBe('22cc44')
  })

  it('another player\'s truck steps down with distance, in few draws, and comes back', () => {
    const { h, v } = truck(1)
    v.isLocal = false
    const camera = { position: new THREE.Vector3(0, 2, 0) }
    ;(h.game as unknown as { camera: typeof camera }).camera = camera
    v.update(0.02, 1)
    expect(v.craft.level).toBe(0)
    camera.position.set(0, 2, 80)
    v.update(0.02, 1)
    expect(v.craft.level).toBe(1)
    expect(v.gear.object.visible).toBe(false)
    expect(shownDraws(v.object)).toBeLessThanOrEqual(3)
    camera.position.set(0, 2, 900)
    v.update(0.02, 1)
    expect(v.craft.level).toBe(2)
    expect(shownDraws(v.object)).toBe(1)
    camera.position.set(0, 2, 5)
    v.update(0.02, 1)
    expect(v.craft.level).toBe(0)
    expect(v.gear.object.visible).toBe(true)
    // The player's own truck never steps down.
    v.isLocal = true
    camera.position.set(0, 2, 900)
    v.update(0.02, 1)
    expect(v.craft.level).toBe(0)
  })

  it('its lamps glow as always-on HDR DRLs by day, brighten at night and under braking, and are dark in a Zorb', () => {
    const { h, v, input } = truck(0)
    h.step(v, 50)
    const head = surface(v.object, 'head')[0], tail = surface(v.object, 'tail')[0]
    v.update(0.02, 1)
    // By day the headlamps stay lit above HDR bloom threshold as always-on DRLs.
    const dayGlow = head.emissive.r
    expect(dayGlow).toBeGreaterThan(1)
    h.game.scene.userData.headlightLevel = 1
    v.update(0.02, 1)
    expect(head.emissive.r).toBeGreaterThan(dayGlow)
    const idle = tail.emissive.r
    Object.assign(input.state, { brakes: true })
    h.step(v, 2)
    v.update(0.02, 1)
    expect(tail.emissive.r).toBeGreaterThan(idle)
    Object.assign(input.state, { brakes: false, zorb: true })
    h.step(v, 50)
    v.update(0.02, 1)
    expect(head.emissive.r).toBe(0)
  })

  it('its beam leaves the lamps on its nose', () => {
    expect(lampPoseFor('omega')).toBe(LAMP_POSES.omega)
    const { v } = truck(0)
    v.craft.object.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(v.craft.object)
    expect(Math.abs(LAMP_POSES.omega.z - box.min.z)).toBeLessThan(0.15)
    expect(LAMP_POSES.omega.x).toBeLessThan(box.max.x)
    // Its height over the ground is the lamp's on the standard stance.
    expect(LAMP_POSES.omega.restHeight).toBeCloseTo(v.restHeight() + LAMP_POSES.omega.y, 1)
  })

  it.each(BUILDS)('%s shows every build\'s running gear in a covered warm-up, and hides the others again', (_name, config) => {
    const { v } = truck(config)
    const gears = () => { const out = new Set<string>(); v.object.traverse(o => { if (o.name.startsWith('omega-') && ['omega-road', 'omega-offroad', 'omega-tracks'].includes(o.name) && o.visible) out.add(o.name) }); return [...out].sort() }
    expect(gears()).toEqual([`omega-${v.build.gear}`])
    let during: string[] = []
    v.drawCoveredRunningGear(() => { during = gears() })
    // Every build a player can pick; the lab-only Tracks (#482) only where it is the build.
    expect(during).toEqual(v.build.labOnly ? ['omega-offroad', 'omega-road', 'omega-tracks'] : ['omega-offroad', 'omega-road'])
    expect(gears()).toEqual([`omega-${v.build.gear}`])
  })

  it('warms the lab-only tracks too on a Solar Laboratory visit', () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'location')
    Object.defineProperty(globalThis, 'location', { value: { search: '?forge=omega' }, configurable: true })
    try {
      const { v } = truck(0)
      let during: string[] = []
      v.drawCoveredRunningGear(() => { const out = new Set<string>(); v.object.traverse(o => { if (['omega-road', 'omega-offroad', 'omega-tracks'].includes(o.name) && o.visible) out.add(o.name) }); during = [...out].sort() })
      expect(during).toEqual(['omega-offroad', 'omega-road', 'omega-tracks'])
    } finally {
      if (had) Object.defineProperty(globalThis, 'location', had)
      else delete (globalThis as { location?: unknown }).location
    }
  })
})

describe('the Omega\'s tracks', () => {
  it('the belt is a closed run of links, and the links on the ground run back as the pod travels forward', () => {
    const place = { y: 0, z: 0, turn: 0 }
    let low = Infinity, lowAt = 0, length = 0
    for (let s = 0; s < 6; s += 0.01) { const at = beltAt(s, place); expect([at.y, at.z, at.turn].every(Number.isFinite)).toBe(true); if (at.y < low - 1e-9 && Math.abs(at.z) < 0.2) { low = at.y; lowAt = s } }
    // Closed: some distance on, it is back where it started.
    const start = { ...beltAt(0, place) }
    for (let s = 2; s < 5 && !length; s += 0.001) { const at = beltAt(s, place); if (Math.hypot(at.y - start.y, at.z - start.z) < 0.002) length = s }
    expect(length).toBeGreaterThan(2)
    // A link under the hub: travel forward (run grows, so its place on the belt falls) and it moves toward the back (+Z).
    const before = beltAt(lowAt, place).z, after = beltAt(lowAt - 0.05, place).z
    expect(after).toBeGreaterThan(before)
  })

  it('driving runs every pod\'s belt, with nothing non-finite', () => {
    const { h, v, input } = truck(2)
    h.step(v, 150)
    v.update(0.02, 1)
    const belt = v.gear.meshes[0] as THREE.InstancedMesh
    expect(belt.count).toBe(v.wheelCount * BELT_LINKS)
    const parked = Array.from(belt.instanceMatrix.array)
    Object.assign(input.state, { y: 1 })
    h.step(v, 150)
    v.update(0.02, 1)
    for (const run of v.run) expect(run).toBeGreaterThan(1)
    const moving = Array.from(belt.instanceMatrix.array)
    expect(moving.every(Number.isFinite)).toBe(true)
    expect(moving.some((value, i) => Math.abs(value - parked[i]) > 1e-3)).toBe(true)
  })
})

describe('the Omega from its driver\'s seat', () => {
  /** Every vertex of what is shown under the truck, in the truck's frame. */
  function shownPoints(v: Omega): THREE.Vector3[] {
    v.object.updateMatrixWorld(true)
    const inverse = v.object.matrixWorld.clone().invert(), out: THREE.Vector3[] = []
    const walk = (o: THREE.Object3D) => {
      if (!o.visible) return
      if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh)) {
        const p = o.geometry.attributes.position, m = new THREE.Matrix4().multiplyMatrices(inverse, o.matrixWorld)
        for (let i = 0; i < p.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(m))
      }
      for (const child of o.children) walk(child)
    }
    walk(v.object)
    return out
  }

  it('the ride view hides the driver and nothing else, so the eye is never inside the gecko', () => {
    const { v } = truck(0)
    // Not flagged as keeping every part: the ride camera then hides exactly what is tagged (ChaseCamera hideForRide).
    expect(v.object.userData.cockpit).not.toBe(true)
    const tagged: THREE.Object3D[] = []
    v.object.traverse(o => { if (o.userData.hideInRide === true) tagged.push(o) })
    expect(tagged).toEqual([v.craft.driver.object])
    // With the driver away, nothing is within a quarter of a metre of the eye (PATTERN.md rule 3).
    v.craft.driver.object.visible = false
    const eye = new THREE.Vector3(...OMEGA_EYE)
    expect(v.ridePosition.position.toArray()).toEqual([...OMEGA_EYE])
    let nearest = Infinity
    for (const p of shownPoints(v)) nearest = Math.min(nearest, p.distanceTo(eye))
    expect(nearest).toBeGreaterThanOrEqual(0.25)
  })

  it('sees over the bonnet to the horizon, and straight up into the sky with the roof off', () => {
    const { h, v, input } = truck(0)
    v.craft.driver.object.visible = false
    const eye = new THREE.Vector3(...OMEGA_EYE)
    // Ahead of the screen and within the bonnet's width, nothing rises to the eye's level: the horizon is clear
    // over the bonnet, with a margin. (The eye is at the driver's head, so the truck's long bonnet is in the view.)
    let highest = -Infinity
    for (const p of shownPoints(v)) if (p.z < v.craft.front + 1.4 && Math.abs(p.x) < 0.95) highest = Math.max(highest, Math.atan2(p.y - eye.y, eye.z - p.z))
    expect(highest * 180 / Math.PI).toBeLessThan(-3)
    // Roof on: a panel is overhead. Roof off: a line straight up from the eye meets nothing.
    const overhead = () => {
      v.object.updateMatrixWorld(true)
      const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent))
      const up = new THREE.Raycaster(eye.clone().applyMatrix4(v.object.matrixWorld), new THREE.Vector3(0, 1, 0).transformDirection(v.object.matrixWorld), 0, 3)
      return up.intersectObject(v.object, true).filter(hit => shown(hit.object) && !(hit.object instanceof THREE.InstancedMesh)).length
    }
    v.update(0.02, 1)
    expect(overhead()).toBeGreaterThan(0)
    Object.assign(input.state, { special: true })
    h.step(v, 150)
    v.update(0.02, 1)
    v.craft.driver.object.visible = false
    expect(overhead()).toBe(0)
  })

  it('its cabin is the volume the water is cut from: the eye and the seats are in it, the bonnet, the bay and the sea beside it are not', () => {
    const volume = cockpitVolumeOf('omega')!
    expect(volume.radius).toBeLessThanOrEqual(Math.min(...volume.half))
    const [x, y, z] = OMEGA_EYE
    expect(cockpitDistance(x, y, z, volume)).toBeLessThan(0)
    expect(cockpitDistance(x, y - 0.5, z, volume)).toBeLessThan(0)
    expect(cockpitDistance(0.45, 0.2, 1.2, volume)).toBeLessThan(0)
    for (const [px, py, pz] of [[0, 0.3, -1.6], [0, 0.3, 2.3], [1.3, 0.3, 0.5], [-1.3, 0.3, 0.5], [0, 1.2, 0.5], [0, -0.7, 0.5]]) expect(cockpitDistance(px, py, pz, volume), `${px}, ${py}, ${pz}`).toBeGreaterThan(0)
  })

  it('clears underwaterSeal, wheel load/effects, and roofOpen cleanly across teleport, park, and world reset', () => {
    const { h, v, input } = truck(0)
    h.terrain.liquidKindAt = () => 'water'
    h.terrain.liquidHeightAt = () => 6
    h.step(v, 90)
    expect(v.underwaterSeal).toBe(true)
    expect(Math.max(...v.load)).toBeGreaterThan(0)
    expect(v.getWheelEffects().some(e => e.grounded)).toBe(true)

    v.teleport(new THREE.Vector3(0, 10, 0), 0)
    expect(v.underwaterSeal).toBe(false)
    expect(Math.max(...v.load)).toBe(0)
    expect(v.wheelsGrounded).toBe(0)
    expect(v.getWheelEffects().every(e => !e.grounded && e.slip === 0)).toBe(true)

    h.terrain.liquidKindAt = () => null
    Object.assign(input.state, { special: true })
    h.step(v, 40)
    expect(v.roofOpen).toBeGreaterThan(0.2)

    v.setParked(true)
    expect(Math.max(...v.load)).toBe(0)
    v.setParked(false)

    v.resetForWorld()
    expect(v.roofOpen).toBe(0)
    expect(v.underwaterSeal).toBe(false)
  })
})
