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
import { vehicleConfigs } from '../../src/vehicles/configs'
import { Cyber, CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_REST_HEIGHT } from '../../src/vehicles/cyber/params'
import { CYBER_SHAPE } from '../../src/vehicles/cyber/shape'
import { axlePair } from '../../src/vehicles/MiraBuggy'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { PLAY_VEHICLES, playVehicles, sanitizeVehicleChoice } from '../../src/ui/VehicleChoice'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

function truck() {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, 1.6, 0)) as Cyber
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

  it('is offered, kept as a saved choice and drawn for a remote player only while vehicles.newTrucks is on', () => {
    expect(params.get('vehicles.newTrucks')?.def.default).toBe(0)
    expect(params.get('vehicles.newTrucks')?.def.betaDefault).toBe(1)
    expect(isVehicleAvailable('cyber')).toBe(false)
    expect(playVehicles().some(v => v.id === 'cyber')).toBe(false)
    expect(sanitizeVehicleChoice({ vehicleKind: 'cyber' }).vehicleKind).toBe('buggy-syn3h')
    expect(canonicalVehicleKind('cyber')).toBe('buggy')
    params.set('vehicles.newTrucks', 1)
    expect(isVehicleAvailable('cyber')).toBe(true)
    expect(playVehicles().some(v => v.id === 'cyber')).toBe(true)
    expect(sanitizeVehicleChoice({ vehicleKind: 'cyber' }).vehicleKind).toBe('cyber')
    expect(canonicalVehicleKind('cyber')).toBe('cyber')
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
    for (const m of skin.sources) expect(['paint', 'accent', 'chrome', 'frame', 'canopy', 'tyre', 'lamp', 'trim'], m.name).toContain(m.userData.showroom)
    // A lamp built with no emissive intensity is never wired to glow by the shared material.
    for (const m of skin.sources) if (roleOf(m) === 'lamp') expect(m.emissiveIntensity, m.name).not.toBe(0)
    // One wheel group per layout entry, each placed by setWheel.
    const wheels = skin.object.children.filter(c => c.name.startsWith('cyber-wheel-'))
    expect(wheels).toHaveLength(layout.length)
    skin.setWheel(layout.length - 1, new THREE.Vector3(1, 0.2, 3), 0.3, 1)
    expect(wheels[layout.length - 1].position.z).toBe(3)
    // PATTERN.md: a near vehicle body stays inside the LOD1 budget.
    expect(skin.triangles()).toBeLessThan(2500)
    skin.dispose()
  })

  it('is drawn from the same sheet as its physics hull: the body stands on the ground under the resting origin', () => {
    const skin = new CyberSkin(CYBER_WHEELS)
    const box = new THREE.Box3()
    skin.object.updateMatrixWorld(true)
    skin.object.traverse(o => { if (o instanceof THREE.Mesh && !o.parent?.name.startsWith('cyber-wheel-') && !o.parent?.parent?.name.startsWith('cyber-wheel-')) box.expandByObject(o) })
    // Lowest drawn body part clears the ground; the roof's peak is where the drawing puts it.
    expect(box.min.y).toBeGreaterThan(-CYBER_REST_HEIGHT + 0.2)
    expect(box.max.y).toBeCloseTo(CYBER_SHAPE.stations[CYBER_SHAPE.cab[1]].top[1] - CYBER_REST_HEIGHT, 2)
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
})
