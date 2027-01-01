import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { GearRack } from '../../src/gear/Gear'
import { Bungee } from '../../src/gear/bungee/Bungee'
import { helpEntries } from '../../src/ui/ContextHelp'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { aroundOmega, ReySocial } from '../../src/vehicles/rey/social'
import { registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { greetingClearance, riderContact } from '../../src/world/npcContact'
import { greetingHands } from '../../src/world/creatures/glacialFauna/highFive'
import { yetiSkeleton } from '../../src/world/creatures/glacialFauna/yetiSkeleton'
import { palmPad } from '../../src/world/creatures/glacialFauna/yetiHands'
import { harness } from './harness'

beforeAll(initPhysics)
const pose = { dt: .01, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0 }
const target = { addEventListener() {}, removeEventListener() {} } as unknown as Window

it('equips Grapple on entry and reentry and respects a manual change in between', () => {
  const { game, world } = harness()
  let kind = 'omega'
  game.vehicleKind = () => kind
  const rack = new GearRack(game, target)
  onTestFinished(() => { rack.dispose(); world.free() })
  kind = 'rey'
  rack.fixedUpdate()
  expect(rack.current).toBe('bungee')
  rack.select('beam')
  rack.update()
  expect(rack.current).toBe('beam')
  kind = 'omega'
  rack.update()
  kind = 'rey'
  rack.update()
  expect(rack.current).toBe('bungee')
  for (const touch of [false, true]) {
    const rows = helpEntries({ kind, touch, locked: false, zorbed: false, flight: false, canFlip: false,
      sunk: null, liftOff: false, jetIntro: false })
    expect(rows[0].text).toMatch(/Grapple.*default/)
    expect(rows.flatMap(row => row.caps)).toContain(touch ? 'WAVE' : 'N')
  }
})

it('fires from the lit muzzle, reels at least twice as fast and carries lateral speed through release', () => {
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  onTestFinished(() => { vi.unstubAllGlobals() })
  function launch(kind: string) {
    const { game, world } = harness(0, false)
    Object.assign(game, { time: 0, camera: new T.PerspectiveCamera(), canvas: {} })
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    world.createCollider(RAPIER.ColliderDesc.ball(.3), body)
    world.createCollider(RAPIER.ColliderDesc.cuboid(5, 5, 1).setTranslation(0, 0, -32))
    world.step()
    const rig = new ReyRig()
    rig.update(pose)
    const owner = { body, kind, rig, object: rig.object, isHoverboarding: true, wheelsGrounded: 2 }
    const gun = new Bungee(game, {
      self: () => 1, vehicleOf: () => owner, idOfBody: () => null, owns: () => true,
      lagOf: () => 0, wrapSize: () => 0, now: () => 0, inHand: () => true,
    }, target)
    onTestFinished(() => { gun.dispose(); rig.dispose(); world.free() })
    expect(gun.launch([0, 0, -1])).toBe(true)
    if (kind === 'rey') expect(gun.mine!.hook!.pos.distanceTo(rig.getGrappleMuzzleWorld(new T.Vector3()))).toBeLessThan(.001)
    for (let i = 0; i < 50 && !gun.attached; i++) gun.fixedUpdate(.01)
    expect(gun.attached).toBe(true)
    const rest = gun.mine!.rest
    body.setLinvel({ x: 6, y: 0, z: 0 }, true)
    gun.setReel(-1)
    gun.fixedUpdate(.01)
    gun.update(.01)
    const cord = gun.mine!
    if (kind === 'rey') {
      const muzzle = rig.getGrappleMuzzleWorld(new T.Vector3())
      expect(cord.drawn![0].distanceTo(muzzle)).toBeLessThan(.001)
      const axis = new T.Vector3(0, -1, 0).applyQuaternion(rig.rightArm.wrist.getWorldQuaternion(new T.Quaternion()))
      expect(axis.dot(cord.drawn!.at(-1)!.clone().sub(muzzle).normalize())).toBeGreaterThan(.999)
      const v = body.linvel()
      gun.letGo()
      expect(body.linvel().x).toBe(v.x)
      expect(body.linvel().z).toBe(v.z)
    }
    return rest - cord.rest
  }
  const standard = launch('buggy')
  expect(standard).toBeGreaterThan(0)
  expect(launch('rey')).toBeGreaterThanOrEqual(standard * 2)
})

it('clears both rows of parked tires even when starting beside a rotated driver door', () => {
  const truck = new T.Group()
  truck.rotation.y = .9
  truck.position.set(25, 0, 17)
  const wheels = [-1, 1].flatMap(x => [-2, 2].map(z => ({ x, y: 0, z, width: .48, radius: .6, rimSpeed: 0 })))
  const p = truck.localToWorld(new T.Vector3(-1.71, 0, .36))
  const to = truck.localToWorld(new T.Vector3(5, 0, -.1))
  const dir = new T.Vector2(), velocity = new T.Vector2()
  let closest = Infinity
  for (let i = 0; i < 900 && p.distanceTo(to) > 1.4; i++) {
    if (!aroundOmega(truck, wheels, p.x, p.z, to.x, to.z, 0, dir)) dir.set(to.x - p.x, to.z - p.z).normalize()
    velocity.lerp(dir, .16)
    p.x += velocity.x * .027
    p.z += velocity.y * .027
    const local = truck.worldToLocal(p.clone())
    closest = Math.min(closest, Math.max(Math.abs(local.x) - 1.24, Math.abs(local.z) - 2.6))
  }
  expect(closest).toBeGreaterThan(.36)
  expect(p.distanceTo(to)).toBeLessThan(1.5)
})

it('routes around the Omega Rey exited even when another driver arrived first', () => {
  const scene = new T.Scene(), other = new T.Group(), parked = new T.Group()
  scene.add(other, parked)
  other.position.x = 15
  for (const truck of [other, parked]) truck.userData.vehicleTouch = () => ({ kind: 'omega', wheels: [] })
  scene.userData.playerVehicleCache = { active: { parkedSupport: [{ translation: () => parked.position }] } }
  const social = new ReySocial()
  const off = registerWildlifeSource(visit => visit(0, 0, -5, 1, 2, 'glacial-yeti', 'a Yeti family', true, 14))
  onTestFinished(off)
  social.startGreeting()
  const control = social.step(.01, true, false, 0, .92, 5, 0, -1, parked.quaternion, scene, 0)
  expect(Math.abs(control.velX)).toBeGreaterThan(0)
  expect(control.velZ).toBeLessThan(0)
})

it('meets on the same pad with opposed palms, bursts once and clears contact on input', () => {
  const scene = new T.Scene(), group = new T.Group(), root = new T.Group()
  const rig = new ReyRig(), social = new ReySocial()
  scene.add(group, rig.object)
  group.add(root)
  rig.object.position.y = .92
  scene.userData.playerVehicleCache = { active: { rig, waving: true } }
  const b = yetiSkeleton(root, [], 1.05, { tall: 1, girth: 1, head: 1, eye: 1, arm: 1, shag: .05, stoop: .25, grey: 0 }, 1)
  root.position.z = -1.24
  root.rotation.y = -Math.PI / 2
  const hands = greetingHands(scene, group, [b])
  const start = vi.fn()
  const context = {
    state: 'running', sampleRate: 44100,
    createBuffer: (_channels: number, size: number) => ({ getChannelData: () => new Float32Array(size) }),
    createBufferSource: () => ({ connect() {}, start }),
  }
  vi.stubGlobal('mira', { audio: { cueOutput: { context } } })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const off = registerWildlifeSource(visit => visit(0, 0, -1.24, 1, 2, 'glacial-yeti', 'a Yeti family', true, 14))
  onTestFinished(() => { off(); hands.dispose(); rig.dispose() })
  const tick = (busy = false) => {
    const sc = social.step(.01, true, busy, 0, .92, 0, 0, -1, rig.object.quaternion, scene, 0)
    rig.update({ ...pose, greet: sc.greetWeight, socialClock: sc.socialClock })
    b.chest.rotation.set(0, 0, 0)
    hands.update()
  }
  for (let i = 0; i < 48; i++) tick()
  expect(greetingClearance(root, rig.object, 1, 1.24 ** 2, .6)).toBe(true)
  expect(greetingClearance(root, rig.object, 16, 1.24 ** 2, .6)).toBe(false)
  expect(greetingClearance(root, rig.object, 1, .6 ** 2, .6)).toBe(false)
  const contact = riderContact(rig.object)!
  expect(contact.hop).toBeCloseTo(.14)
  const pad = rig.rightArm.wrist.localToWorld(new T.Vector3(0, -.027, -.029))
  const other = b.arms[1].foot.localToWorld(palmPad(b, new T.Vector3()))
  expect(other.distanceTo(pad)).toBeLessThan(.012)
  const faceClearance = pad.clone().sub(rig.head.getWorldPosition(new T.Vector3())).dot(contact.meetNormal)
  expect(faceClearance).toBeGreaterThan(.2)
  const face = new T.Vector3(0, 0, -1).transformDirection(rig.rightArm.wrist.matrixWorld)
  expect(face.dot(new T.Vector3(1, 0, 0).transformDirection(b.arms[1].foot.matrixWorld))).toBeLessThan(-.99)
  expect(hands.sparks.visible).toBe(true)
  expect(start).toHaveBeenCalledOnce()
  tick(true)
  expect(riderContact(rig.object)).toBeUndefined()
  expect(greetingClearance(root, rig.object, 1, 1.24 ** 2, .6)).toBe(false)
  expect(hands.sparks.visible).toBe(false)
})
