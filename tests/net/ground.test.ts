/**
 * Remote vehicles stay out of the hills. A remote is placed from its snapshots; between two
 * of them, or past the newest, the placed point can be under the ground the real vehicle
 * drove over. RemotePlayer lifts it to the ground plus the vehicle's own learned ride height.
 */
import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import type { WireState } from '../../shared/protocol'
import { FIXED_DT } from '../../src/core/physics'
import { RemotePlayer } from '../../src/net/RemotePlayer'
import { createVehicle } from '../../src/vehicles'
import { harness } from '../vehicles2/harness'
import { emptyInputLike } from './helpers'

beforeAll(async () => {
  await RAPIER.init()
})

const info = { id: 2, name: 'Remote', slot: 1, score: 0, kind: 'buggy' as const, colors: ['#ffffff', '#000000'] as [string, string] }
/** A ridge along z: 20 m high at x = 0, falling 1 m per metre either side, flat beyond. */
const ridge = (x: number) => Math.max(0, 20 - Math.abs(x))
/** A slope that starts at x = 0 and rises 1 m per metre. */
const slope = (x: number) => Math.max(0, x)

function remote(ground: ((x: number, z: number) => number) | null, dynamic = false) {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const body = world.createRigidBody(dynamic ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.kinematicPositionBased())
  const vehicle = { body, input: emptyInputLike(), isLocal: true, id: '', name: '',
    zorb: { followsRemotePose: false }, shiftBy() {} }
  const r = new RemotePlayer(info, vehicle as never)
  r.groundAt = ground
  return { r, body, world }
}
const at = (t: number, x: number, y: number, v: [number, number, number] = [0, 0, 0]): WireState => ({ id: 2, t, p: [x, y, 0], q: [0, 0, 0, 1], v, w: [0, 0, 0], input: emptyInputLike() })
const far = { x: 1000, y: 0, z: 0 }
const step = (o: ReturnType<typeof remote>, t: number, local = far) => {
  o.r.steer(t, 1, local, 40, 0.1)
  o.world.step()
  return o.body.translation()
}

// The bugs: a paused player parked on a drifting ice slab (#1019) speaks once a second and is placed at that spot until the next word, so it hops along behind
// the ice; and its word is for the slab with nobody on it, so on one that is tipped it dips to that height as it stops and again as it goes on.
it('a paused player goes where the ice takes them, from the moment they stop to the moment they go on', () => {
  const o = remote(null)
  // The slab drifts at 0.3 m/s, and here somebody has tipped it a metre up under them.
  o.r.iceSince = (p, _q, t) => ({ p: [p[0] + 0.3 * (now - t), p[1] + 1, p[2]], q: [0, 1, 0, 0] })
  let now = 5.5
  o.r.push(at(5, 10, 3), 5, 20)
  expect(step(o, now).x).toBeCloseTo(10, 3)
  now = 6
  o.r.push({ ...at(6, 10, 2), paused: true, onIce: true }, 6, 20)
  expect(step(o, 5.9).y).toBeCloseTo(3, 3)
  for (now = 6.5; now < 9; now += 0.5) {
    const p = step(o, now)
    expect(p.x).toBeCloseTo(10 + 0.3 * (now - 6), 3)
    expect(p.y).toBeCloseTo(3, 3)
  }
  expect(o.body.rotation().y).toBeCloseTo(1, 3)
  now = 9
  o.r.push(at(9, 10.9, 3), 9, 20)
  for (const t of [8.9, 9]) { const p = step(o, t); expect(p.x).toBeCloseTo(10.9, 3); expect(p.y).toBeCloseTo(3, 3) }
  // Their slab is gone from this world: they stay where it last had them.
  now = 10
  o.r.push({ ...at(10, 11, 2), paused: true, onIce: true }, 10, 20)
  o.r.iceSince = () => null
  expect(step(o, 10.5).x).toBeCloseTo(11, 3)
})

it('a player paused anywhere else is left where they said', () => {
  const o = remote(null)
  o.r.iceSince = () => { throw new Error('not on the ice') }
  o.r.push(at(5, 10, 2), 5, 20)
  o.r.push({ ...at(6, 11, 2), paused: true }, 6, 20)
  expect(step(o, 7).x).toBeCloseTo(11, 3)
})

it('preserves the sender’s descent velocity while a nearby replica closes its Zorb', () => {
  const style = params.get('zorb.morph')!.value
  const { game, terrain, world, step } = harness()
  const vehicle = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 2, 0))
  vehicle.isLocal = false
  try {
    params.set('zorb.morph', 1)
    step(vehicle, 100)
    vehicle.input.zorb = true
    step(vehicle, Math.ceil(Number(params.get('zorb.morphTime')!.value) / FIXED_DT) + 20)
    const full = vehicle.zorb.radius
    const copy = new RemotePlayer(info, vehicle)
    const position = vehicle.body.translation()
    const sample = at(1, position.x, position.y, [0, -6, 0])
    sample.input.zorb = false
    copy.push(sample, sample.t, 20)
    copy.steer(1, 1, position, 40, 0.1)
    expect(copy.physical).toBe(true)
    expect(vehicle.input.zorb).toBe(false)
    vehicle.zorb.sync(vehicle.input.zorb, FIXED_DT, terrain)
    expect(vehicle.zorb.radius).toBeLessThan(full)
    expect(vehicle.body.linvel().y).toBe(-6)
  } finally {
    vehicle.dispose()
    world.free()
    params.set('zorb.morph', style)
  }
})

describe('RemotePlayer and the ground', () => {
  it('learns the ride height from the sender, lowest seen, within bounds', () => {
    const o = remote(ridge)
    expect(o.r.clearance).toBe(1.5)
    o.r.push(at(1.0, -30, 0.69), 1.0, 20)
    expect(o.r.clearance).toBeCloseTo(0.69)
    // Airborne teaches nothing lower; a hard landing does.
    o.r.push(at(1.1, -29, 6), 1.1, 20)
    expect(o.r.clearance).toBeCloseTo(0.69)
    o.r.push(at(1.2, -28, 0.4), 1.2, 20)
    expect(o.r.clearance).toBeCloseTo(0.4)
    // A state under the ground is not believed, and the floor is 0.1 m.
    o.r.push(at(1.3, -27, -3), 1.3, 20)
    o.r.push(at(1.4, -26, 0.01), 1.4, 20)
    expect(o.r.clearance).toBeCloseTo(0.1)
  })

  it('lifts a copy that the straight line between two states would put inside a ridge', () => {
    const o = remote(ridge)
    // A fast buggy: one state on the near foot of the ridge, the next over the crest and
    // down the far side. Half way between them is the crest: 20 m up, not 0.7.
    o.r.push(at(1.0, -20, 0.7), 1.0, 20)
    o.r.push(at(1.1, 20, 0.7), 1.1, 20)
    const mid = step(o, 1.05)
    expect(mid.x).toBeCloseTo(0)
    expect(mid.y).toBeCloseTo(20.7)
    // A quarter of the way: on the slope, at the ride height above it.
    expect(step(o, 1.025).y).toBeCloseTo(ridge(-10) + 0.7)
    // At the states themselves it is exactly where the sender said.
    expect(step(o, 1.1).y).toBeCloseTo(0.7)
  })

  it('follows the ground when carrying on past the newest state runs into a slope', () => {
    const o = remote(slope)
    o.r.push(at(1.0, -4, 0.7, [40, 0, 0]), 1.0, 20)
    o.r.push(at(1.1, 0, 0.7, [40, 0, 0]), 1.1, 20)
    // 0.25 s past the newest state at 40 m/s: 10 m up the slope, where the line says y = 0.7.
    const p = step(o, 1.35)
    expect(p.x).toBeCloseTo(10)
    expect(p.y).toBeCloseTo(10.7)
  })

  it('leaves anything above the ground alone: a jet, a jump', () => {
    const o = remote(ridge)
    o.r.push(at(1.0, -20, 60), 1.0, 20)
    o.r.push(at(1.1, 20, 64), 1.1, 20)
    expect(step(o, 1.05).y).toBeCloseTo(62)
    // It has never been near the ground, so its clearance is still the cap, not a guess.
    expect(o.r.clearance).toBe(1.5)
  })

  it('aims a physical copy at the lifted point, so it is not blended into the hill', () => {
    const o = remote(ridge, true)
    o.body.setTranslation({ x: 0, y: 20.7, z: 0 }, true)
    o.r.push(at(1.0, -20, 0.7), 1.0, 20)
    o.r.push(at(1.1, 20, 0.7), 1.1, 20)
    // We are beside it on the crest: it is physical. Its target is the crest, where it is.
    const local = { x: 3, y: 20.7, z: 0 }
    o.r.steer(1.05, 1, local, 40, 0.1)
    expect(o.r.physical).toBe(true)
    expect(o.body.translation().y).toBeCloseTo(20.7)
  })

  // Both ends clear the ridge. A nearby copy advances only a tenth of the way,
  // putting its centre 0.7 m underground if only the destination is checked.
  it.each(['hillside', 'tunnel', 'flight'])('keeps a physical blend clear of the %s floor', mode => {
    const floor = (x: number, _z: number, y?: number) =>
      mode === 'tunnel' && (y === undefined || y > 30) ? 66 : Math.max(18.6, ridge(x))
    const o = remote(floor, true)
    try {
      const start = mode === 'flight' ? 40 : 19.3
      const end = mode === 'flight' ? 45 : 19.3
      const local = { x: -1.4, y: start, z: 0 }
      o.body.setTranslation(local, true)
      o.r.push(at(1, 12.6, end), 1, 20)
      o.r.steer(1, 1, local, 40, 0.1)
      const p = o.body.translation()
      expect(o.r.physical).toBe(true)
      expect(p.x).toBeCloseTo(0)
      expect(p.y).toBeCloseTo(mode === 'flight' ? 40.5 : ridge(0) + 0.7)
    } finally { o.world.free() }
  })

  it('changes nothing when it has no terrain to ask', () => {
    const o = remote(null)
    o.r.push(at(1.0, -20, -5), 1.0, 20)
    o.r.push(at(1.1, 20, -5), 1.1, 20)
    expect(step(o, 1.05).y).toBeCloseTo(-5)
  })

  it('honours #705 cavern floors via groundAt(x, z, y) instead of catapulting remotes to the mountain roof', () => {
    // Exterior roof sits at y = 66 m while cavern floor sits at y = 22 m.
    const cavernSupport = (_x: number, _z: number, y?: number) => (y !== undefined && y < 60 ? 22 : 66)
    const o = remote(cavernSupport as never, true)
    o.body.setTranslation({ x: 0, y: 23, z: 0 }, true)
    o.r.push(at(1.0, 0, 23), 1.0, 20)
    o.r.push(at(1.05, 1, 23), 1.05, 20)
    const p = step(o, 1.025, { x: 4, y: 23, z: 0 })
    expect(p.y).toBeCloseTo(23, 1)
    expect(p.y).toBeLessThan(30)
  })

  it('snaps pose and breaks trails on a short teleported portal jump (< SNAP_DISTANCE)', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    body.setTranslation({ x: 100, y: 5, z: 0 }, true)
    const snapped: [number, number, number][] = []
    let tileShifts = 0
    const object = new THREE.Object3D()
    object.addEventListener('tileshift' as never, () => { tileShifts++ })
    const vehicle = {
      body, object, input: emptyInputLike(), isLocal: true, id: '', name: '',
      zorb: { followsRemotePose: false },
      shiftBy() {},
      snapPose(pos: THREE.Vector3, rot: THREE.Quaternion) {
        body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true)
        body.setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w }, true)
        snapped.push([pos.x, pos.y, pos.z])
      },
    }
    const r = new RemotePlayer(info, vehicle as never)
    const local = { x: 105, y: 5, z: 0 }
    r.push(at(1.0, 100, 5, [10, 0, 0]), 1.0, 20)
    r.push({ ...at(1.05, 110, 5, [10, 0, 0]), teleported: true }, 1.05, 20)
    r.push(at(1.10, 110.5, 5, [10, 0, 0]), 1.10, 20)

    // Mid-interval across the 10 m portal jump: stays at Portal A (zero midpoint smear).
    r.steer(1.025, 1, local, 40, 0.1)
    expect(body.translation().x).toBeCloseTo(100, 2)
    expect(snapped.length).toBe(0)

    // Crossing into post-portal epoch: snaps immediately to Portal B even though 10 m < 15 m SNAP_DISTANCE.
    r.steer(1.05, 1, local, 40, 0.1)
    expect(body.translation().x).toBeCloseTo(110, 2)
    expect(snapped.length).toBe(1)
    expect(tileShifts).toBe(1)
  })
})
