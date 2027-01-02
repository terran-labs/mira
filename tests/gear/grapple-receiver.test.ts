import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { flashSwitches } from '../../src/core/flashSwitches'
import { buildTree } from '../../src/ui/inspector/model'
import { canShowProjectSetting } from '../../src/vehicles/available'
import type { Game } from '../../src/core/Game'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { Bungee, type BungeeVehicle, type CordWire } from '../../src/gear/bungee/Bungee'
import { noseWorld, towHitchWorld } from '../../src/gear/nose'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

function setup(ownerKind: string, targetKind: string, targetYaw = 0, ownerYaw = 0) {
  const world = createWorld(0)
  const make = (kind: string, position: THREE.Vector3, hitch: number): BungeeVehicle => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(position.x, position.y, position.z))
    // An off-center collider makes the real center of mass differ from the object origin.
    world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1).setTranslation(0.4, 0.3, 0.2), body)
    const object = new THREE.Group()
    object.position.copy(position)
    return { body, kind, object, towHitchLocal: out => out.set(0, 0.25, hitch), noseLocal: out => out.set(0, 0.3, -2.4) }
  }
  const owner = make(ownerKind, new THREE.Vector3(0, 5, 0), 2)
  const target = make(targetKind, new THREE.Vector3(0, 5, -14), 3.5)
  if (ownerYaw) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ownerYaw)
    owner.body.setRotation(q, true); owner.object.quaternion.copy(q)
  }
  if (targetYaw) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), targetYaw)
    target.body.setRotation(q, true); target.object.quaternion.copy(q)
  }
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(0, 8, 5)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const game = { world, camera, scene: new THREE.Scene(), canvas: {}, time: 0, input: { state: { fire: false } } } as unknown as Game
  const sent: CordWire[] = []
  const grapple = new Bungee(game, {
    vehicleIds: () => [1, 2],
    self: () => 1, vehicleOf: id => id === 1 ? owner : id === 2 ? target : undefined,
    idOfBody: handle => handle === target.body.handle ? 2 : handle === owner.body.handle ? 1 : null,
    owns: () => true, lagOf: () => 0, wrapSize: () => 0, now: () => game.time,
    inHand: () => true,
    send: wire => { sent.push(wire) },
  }, { addEventListener() {} } as unknown as Window)
  const step = () => { grapple.fixedUpdate(0.02); game.time += 0.02 }
  function latch() {
    world.step()
    expect(grapple.launch([0, 0, -1])).toBe(true)
    for (let i = 0; i < 100 && !grapple.attached; i++) step()
    expect(grapple.mine?.to).toBe(2)
    return grapple.mine!
  }
  return { game, world, grapple, owner, target, sent, latch, step, close: () => { grapple.dispose(); world.free() } }
}

it('hides the grapple landing ring during filming and keeps live cords in the shot', ({ onTestFinished }) => {
  const { game, world, grapple, latch, close } = setup('buggy', 'jet')
  onTestFinished(close)
  world.createCollider(RAPIER.ColliderDesc.cuboid(12, 15, 1).setTranslation(0, 5, -32))
  world.step()
  const look = grapple['look']
  for (const capturing of [false, true, true, false]) {
    Object.assign(game, { capturing })
    grapple.update(.02)
    expect(look.sparks.visible).toBe(!capturing)
  }
  latch()
  Object.assign(game, { capturing: true })
  grapple.update(.02)
  expect(look.cord.visible).toBe(true)
})

describe('vehicle tow receivers', () => {
  it('measures the configured receiver after a hit and follows its banked pose', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    // Puller facing away (ownerYaw = PI) so target is behind it: rear tow hitch to target rear tow hitch.
    const fixture = setup('buggy', 'jet', 0, Math.PI)
    const { owner, target, grapple, latch, world } = fixture
    try {
      const cord = latch()
      const a = towHitchWorld(owner, new THREE.Vector3())
      const b = towHitchWorld(target, new THREE.Vector3())
      expect(cord.fromEnd).toBe('hitch')
      expect(cord.toEnd).toBe('hitch')
      expect(cord.rest).toBeCloseTo(a.distanceTo(b), 5)

      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.7, 0.4))
      target.body.setTranslation({ x: 2, y: 7, z: -12 }, true)
      target.body.setRotation(q, true)
      towHitchWorld(target, b)
      target.object.position.copy(target.body.translation())
      target.object.quaternion.copy(q)
      world.propagateModifiedBodyPositionsToColliders()
      expect(grapple.activeLength).toBeCloseTo(a.distanceTo(b), 5)
      grapple.update(0)
      expect(cord.drawn?.[0]?.distanceTo(a)).toBeLessThan(1e-5)
      expect(cord.drawn?.at(-1)?.distanceTo(b)).toBeLessThan(1e-5)
    } finally { fixture.close() }
  })

  it('applies lateral and vertical tension through the towing Jet center of mass', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    const fixture = setup('jet', 'buggy')
    const { owner, target, grapple, latch, step } = fixture
    try {
      const cord = latch()
      owner.body.setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.7, 0.4)), true)
      target.body.setTranslation({ x: 5, y: 9, z: -14 }, true)
      for (const { body } of [owner, target]) {
        body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      }
      const com = new THREE.Vector3().copy(owner.body.worldCom())
      const receiver = towHitchWorld(target, new THREE.Vector3())
      expect(grapple.activeLength).toBeCloseTo(com.distanceTo(receiver), 5)
      cord.rest = grapple.activeLength - 2
      step()
      const v = owner.body.linvel(), w = owner.body.angvel()
      expect(v.x).toBeGreaterThan(0)
      expect(v.y).toBeGreaterThan(0)
      expect(Math.hypot(w.x, w.y, w.z)).toBeLessThan(1e-7)
      const targetSpin = target.body.angvel()
      expect(Math.hypot(targetSpin.x, targetSpin.y, targetSpin.z)).toBeGreaterThan(0)
    } finally { fixture.close() }
  })

  // Bugs caught (#579, #657): hooked from in front, the cord ran through the target's body to its
  // rear receiver (#579), and hooking a vehicle ahead ran from the puller's rear receiver through
  // its own body (#657). Both ends now face each other at the catch, clear of both colliders.
  for (const [pullLabel, ownerYaw, pullEnd] of [['ahead of', 0, 'nose'], ['behind', Math.PI, 'hitch']] as const) {
    for (const [label, yaw, end] of [['in front of', Math.PI, 'nose'], ['behind', 0, 'hitch']] as const) {
      it(`target ${pullLabel} puller and hooked from ${label} target: puller ${pullEnd} to target ${end}, clear of both bodies`, ({ onTestFinished }) => {
        for (const key of ['bungee.allowed', 'bungee.vehicles']) {
          const before = params.get(key)!.value
          onTestFinished(() => { params.set(key, before) })
          params.set(key, true)
        }
        const fixture = setup('buggy', 'buggy', yaw, ownerYaw)
        const { owner, target, grapple, sent, latch, world } = fixture
        try {
          const cord = latch()
          world.propagateModifiedBodyPositionsToColliders()
          expect(cord.fromEnd).toBe(pullEnd)
          expect(cord.toEnd).toBe(end)
          const onWire = sent.find(w => w.s === 'on') as Extract<CordWire, { s: 'on' }> | undefined
          expect(onWire?.to).toBe(2)
          expect(onWire?.oe).toBe(pullEnd === 'nose' ? 'nose' : undefined)
          expect(onWire?.e).toBe(end === 'nose' ? 'nose' : undefined)
          const from = pullEnd === 'nose' ? noseWorld(owner, new THREE.Vector3()) : towHitchWorld(owner, new THREE.Vector3())
          const anchor = end === 'nose' ? noseWorld(target, new THREE.Vector3()) : towHitchWorld(target, new THREE.Vector3())
          expect(grapple.activeLength).toBeCloseTo(from.distanceTo(anchor), 5)
          const span = anchor.clone().sub(from), length = span.length(), fwd = span.clone().normalize()
          const targetHit = world.castRay(new RAPIER.Ray(from, fwd), length, true, undefined, undefined, undefined, undefined, c => c.parent()?.handle === target.body.handle)
          expect(targetHit === null || targetHit.timeOfImpact > length - 0.05, `cord passes through the target ${label} it`).toBe(true)
          const ownerHit = world.castRay(new RAPIER.Ray(anchor, fwd.clone().negate()), length, true, undefined, undefined, undefined, undefined, c => c.parent()?.handle === owner.body.handle)
          expect(ownerHit === null || ownerHit.timeOfImpact > length - 0.05, `cord passes through the puller with target ${pullLabel} it`).toBe(true)
        } finally { fixture.close() }
      })
    }
  }

  it('keeps both ends it caught when the puller turns around and circles: neither anchor hops (#579, #657)', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    const fixture = setup('buggy', 'buggy', Math.PI, 0)
    const { owner, target, grapple, latch, world } = fixture
    try {
      const cord = latch()
      expect(cord.fromEnd).toBe('nose')
      expect(cord.toEnd).toBe('nose')
      const turned = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
      owner.body.setTranslation({ x: 0, y: 5, z: -28 }, true)
      owner.body.setRotation(turned, true)
      owner.object.position.set(0, 5, -28)
      owner.object.quaternion.copy(turned)
      world.propagateModifiedBodyPositionsToColliders()
      const from = noseWorld(owner, new THREE.Vector3())
      const to = noseWorld(target, new THREE.Vector3())
      expect(grapple.activeLength).toBeCloseTo(from.distanceTo(to), 5)
      grapple.update(0)
      expect(cord.drawn?.[0]?.distanceTo(from)).toBeLessThan(1e-5)
      expect(cord.drawn?.at(-1)?.distanceTo(to)).toBeLessThan(1e-5)
    } finally { fixture.close() }
  })

  // Bug caught: another player's cord tied to a vehicle's front or leaving the puller's front
  // drawn and pulled at the rear receiver on a receiving client (#579, #657).
  it('a relayed cord honors e and oe for target and puller ends, defaulting omitted fields to rear hitch', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    const fixture = setup('buggy', 'buggy', Math.PI, 0)
    const { owner, target, world } = fixture
    // A third player's client: vehicle 1's cord reaches it only through the room.
    const game = { world, camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), canvas: {}, time: 0, input: { state: { fire: false } } } as unknown as Game
    const viewer = new Bungee(game, {
      self: () => 3, vehicleOf: id => id === 1 ? owner : id === 2 ? target : undefined,
      idOfBody: () => null, owns: () => false, lagOf: () => 0, wrapSize: () => 0, now: () => game.time,
      inHand: () => false,
    }, { addEventListener() {} } as unknown as Window)
    try {
      const v = viewer as unknown as {
        cords: Map<number, { fromEnd: 'hitch' | 'nose'; toEnd: 'hitch' | 'nose'; drawn: THREE.Vector3[] | null }>
        ownerEnd(veh: BungeeVehicle, out: THREE.Vector3, toVehicle: boolean, toward?: THREE.Vector3, end?: 'hitch' | 'nose'): THREE.Vector3
        cordTargetPhysics(c: unknown, ref: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 | null
      }
      const checkEnds = (wantOwner: THREE.Vector3, wantTarget: THREE.Vector3) => {
        const c = v.cords.get(1)!
        const physA = v.ownerEnd(owner, new THREE.Vector3(), true, undefined, c.fromEnd)
        const physB = v.cordTargetPhysics(c, physA, new THREE.Vector3())!
        expect(physA.distanceTo(wantOwner)).toBeLessThan(1e-6)
        expect(physB.distanceTo(wantTarget)).toBeLessThan(1e-6)
        viewer.update(0)
        expect(c.drawn?.[0]?.distanceTo(wantOwner)).toBeLessThan(1e-5)
        expect(c.drawn?.at(-1)?.distanceTo(wantTarget)).toBeLessThan(1e-5)
      }
      const ownerNose = noseWorld(owner, new THREE.Vector3())
      const ownerHitch = towHitchWorld(owner, new THREE.Vector3())
      const targetNose = noseWorld(target, new THREE.Vector3())
      const targetHitch = towHitchWorld(target, new THREE.Vector3())

      viewer.applyRemote(1, { s: 'on', to: 2, e: 'nose', oe: 'nose', r: 14 })
      checkEnds(ownerNose, targetNose)

      viewer.applyRemote(1, { s: 'on', to: 2, oe: 'nose', r: 14 })
      checkEnds(ownerNose, targetHitch)

      // Backward compatibility: older client omitting oe defaults puller to rear hitch.
      viewer.applyRemote(1, { s: 'on', to: 2, e: 'nose', r: 14 })
      checkEnds(ownerHitch, targetNose)

      viewer.applyRemote(1, { s: 'on', to: 2, r: 14 })
      checkEnds(ownerHitch, targetHitch)
    } finally { viewer.dispose(); fixture.close() }
  })

  it('keeps a released cord whipping back to the puller end it left: nose ahead, hitch behind (#657)', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    for (const [ownerYaw, expectedEnd] of [[0, 'nose'], [Math.PI, 'hitch']] as const) {
      const fixture = setup('buggy', 'buggy', Math.PI, ownerYaw)
      const { owner, grapple, latch } = fixture
      try {
        const cord = latch()
        expect(cord.fromEnd).toBe(expectedEnd)
        grapple.update(0.02)
        grapple.letGo('released')
        grapple.update(0.02)
        const loose = (grapple as unknown as { loose: Array<{ cord: { pos: THREE.Vector3[] } }> }).loose
        expect(loose).toHaveLength(1)
        const want = expectedEnd === 'nose' ? noseWorld(owner, new THREE.Vector3()) : towHitchWorld(owner, new THREE.Vector3())
        expect(loose[0].cord.pos[0].distanceTo(want)).toBeLessThan(1e-5)
      } finally { fixture.close() }
    }
  })
})

it('tracks a moving hitch with the wrist, hides the ring for filming and catches the tracked receiver', ({ onTestFinished }) => {
  const f = setup('rey', 'hovercraft')
  const capture = flashSwitches.capture
  onTestFinished(() => { flashSwitches.capture = capture; f.close() })
  const { target, owner, grapple, world } = f
  const pointed = new THREE.Vector3()
  Object.assign(owner, { rig: {
    setGrappleEquipped() {},
    getGrappleMuzzleWorld(out: THREE.Vector3, at?: THREE.Vector3) {
      if (at) pointed.copy(at)
      return noseWorld(owner, out)
    },
  } })
  target.body.setTranslation({ x: 3, y: 5, z: -30 }, true)
  target.body.setLinvel({ x: 25, y: 0, z: 0 }, true)
  const shown = () => (grapple as unknown as { look: { markerShown: boolean[] } }).look.markerShown.some(Boolean)
  for (const filming of [false, true]) {
    flashSwitches.capture = filming
    world.step()
    grapple.update(.02)
    expect(pointed.distanceTo(towHitchWorld(target, new THREE.Vector3()))).toBeLessThan(.001)
    expect(shown()).toBe(!filming)
  }
  expect(grapple.launch()).toBe(true)
  for (let i = 0; i < 30 && !grapple.attached; i++) { world.step(); f.step() }
  expect(grapple.mine?.to).toBe(2)
  expect(grapple.mine?.toEnd).toBe('hitch')
})

it('does not lock through a solid wall or pull the hook through one that enters the line', () => {
  const f = setup('rey', 'hovercraft')
  try {
    f.target.body.setTranslation({ x: 3, y: 5, z: -30 }, true)
    f.world.step()
    expect(f.grapple.launch()).toBe(true)
    expect(f.grapple.mine?.hook?.vel.x).toBeGreaterThan(0)
    f.world.createCollider(RAPIER.ColliderDesc.cuboid(8, 8, 1).setTranslation(0, 5, -14))
    f.world.step()
    for (let i = 0; i < 20 && !f.grapple.attached; i++) f.step()
    expect(f.grapple.attached).toBe(true)
    expect(f.grapple.mine?.to).toBeNull()
    f.grapple.reset()
    expect(f.grapple.launch()).toBe(true)
    expect(f.grapple.mine?.hook?.vel.x).toBeCloseTo(0)
  } finally { f.close() }
})

it('puts the default-on switch in personal Controls and keeps manual, out of cone and distant shots raw', ({ onTestFinished }) => {
  const id = 'input.reyVehicleAimAssist'
  expect(canShowProjectSetting(id)).toBe(true)
  const control = params.get(id)!
  const before = control.value
  onTestFinished(() => { params.set(id, before) })
  const settings = buildTree([control.def]).find(c => c.id === 'performance')
  expect(settings?.parts.find(p => p.title === 'Controls')?.groups.flatMap(g => g.properties)).toContain(control.def)
  expect(control.def.default).toBe(true)
  for (const [enabled, x, z] of [[false, 3, -30], [true, 30, -10], [true, 10, -400]] as const) {
    params.set(id, enabled)
    const f = setup('rey', 'buggy')
    try {
      f.target.body.setTranslation({ x, y: 5, z }, true)
      f.world.step()
      expect(f.grapple.launch()).toBe(true)
      expect(f.grapple.mine?.hook?.vel.x).toBeCloseTo(0)
    } finally { f.close() }
  }
})
