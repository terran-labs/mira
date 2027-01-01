import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import * as T from 'three/webgpu'
import { BOT_ID_BASE, decodeState, encodeState } from '../../shared/protocol'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { GearRack } from '../../src/gear/Gear'
import { Bungee } from '../../src/gear/bungee/Bungee'
import { helpEntries } from '../../src/ui/ContextHelp'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { Rey } from '../../src/vehicles/rey/Rey'
import { gliderGrip } from '../../src/vehicles/rey/boardGlider'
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

// Shoot through the real hook collision and tow paths. The same body can stand
// for a local bot, a remote player or an unregistered piece of scenery.
function towScene(kind: 'buggy' | 'jet' | 'hovercraft' | 'wall', height = 1, remote = false) {
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const h = harness()
  const { game, world } = h
  const input = new Input(target)
  Object.assign(game, { time: 0, input, camera: new T.PerspectiveCamera(), canvas: {} })
  const rey = new Rey(game, h.terrain, new T.Vector3(0, height, 0))
  rey.isLocal = !remote
  const id = kind === 'buggy' ? BOT_ID_BASE : 2
  const body = world.createRigidBody(kind === 'wall' ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
  body.setTranslation({ x: 0, y: height, z: -16 }, true)
  world.createCollider(RAPIER.ColliderDesc.cuboid(2, 2, 1), body)
  const craft = { kind, body, object: new T.Group() }
  const gun = new Bungee(game, {
    self: () => remote ? id : 1, vehicleOf: key => key === 1 ? rey : craft,
    idOfBody: handle => handle === body.handle && kind !== 'wall' ? id : null,
    owns: key => remote ? key === id : key === 1 || key === BOT_ID_BASE, lagOf: () => 0,
    wrapSize: () => 0, now: () => game.time, inHand: () => true,
  }, target)
  onTestFinished(() => { gun.dispose(); rey.dispose(); input.dispose(); world.free(); vi.unstubAllGlobals() })
  const tick = (steps = 1) => {
    for (let i = 0; i < steps; i++) {
      gun.fixedUpdate(FIXED_DT)
      h.step(rey)
      rey.update(FIXED_DT, 1)
      game.time += FIXED_DT
    }
  }
  const catchHook = (near = false) => {
    const p = rey.body.translation()
    body.setTranslation({ x: p.x, y: p.y, z: p.z - (near ? 4 : 16) }, true)
    body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    world.step()
    const before = rey.getState()
    const attitude = [rey.currentBankRad, rey.currentPitchRad]
    expect(gun.launch([0, 0, -1])).toBe(true)
    expect(input.state.special).toBe(before.input.special)
    if (near) gun.fixedUpdate(.12)
    else for (let i = 0; i < 60 && !gun.attached; i++) gun.fixedUpdate(FIXED_DT)
    expect(gun.attached).toBe(true)
    expect(gun.mine?.to).toBe(kind === 'wall' ? null : id)
    expect(rey.getState()).toMatchObject({ p: before.p, q: before.q, v: before.v, w: before.w })
    expect([rey.currentBankRad, rey.currentPitchRad]).toEqual(attitude)
    // No pull has run yet. The first rider step must already see the catch.
    h.step(rey)
  }
  return { rey, input, gun, tick, catchHook }
}

it('mounts on a bot hitch, replicates the board and respects a manual dismount while attached', () => {
  const { rey, input, gun, tick, catchHook } = towScene('buggy')
  tick(30)
  expect(rey.isHoverboarding).toBe(false)
  catchHook(true)
  expect(gun.mine?.toEnd).toBe('hitch')
  expect(rey.isWakeboarding).toBe(true)
  expect(decodeState(encodeState({ id: 1, t: 0, ...rey.getState() }))?.input.special).toBe(true)
  input.pressSpecial()
  tick(12)
  expect(gun.attached).toBe(true)
  expect(rey.isHoverboarding).toBe(false)
  gun.letGo()
  tick()
  expect(gun.mine).toBeUndefined()
  expect(input.state.special).toBe(false)
})

it('keeps the wing open on a scenery hook, boosts along it and lets go before it pulls backwards', () => {
  const { rey, input, gun, tick, catchHook } = towScene('wall', 80)
  input.state.brakes = true
  tick(90)
  const before = rey.body.linvel()
  catchHook()
  tick(6)
  expect(rey.traversal.attached).toBe(true)
  expect(rey.body.linvel().z).toBeLessThan(before.z)
  gun.update(FIXED_DT)
  const { boardAnchor, rightArm } = rey.rig
  const wrist = boardAnchor.worldToLocal(rightArm.wrist.getWorldPosition(new T.Vector3()))
  expect(wrist.distanceTo(gliderGrip(1, new T.Vector3()))).toBeLessThan(1e-5)
  for (let i = 0; i < 3 / FIXED_DT && gun.attached; i++) tick()
  expect(gun.attached).toBe(false)
  expect(rey.gliderDeployed).toBe(true)
  expect(rey.body.linvel().z).toBeLessThan(0)
})

it('opens on a rising release with the entire pendulum exit velocity', () => {
  const { rey, input, gun, tick, catchHook } = towScene('wall', 30)
  catchHook()
  tick(2)
  rey.body.setLinvel({ x: 8, y: 8, z: -10 }, true)
  input.state.brakes = true
  gun.letGo()
  const exit = rey.body.linvel()
  const impulse = vi.spyOn(rey.body, 'applyImpulse')
  tick()
  expect(rey.gliderDeployed).toBe(true)
  expect(rey.body.linvel().x).toBeCloseTo(exit.x, 1)
  expect(rey.body.linvel().z).toBeCloseTo(exit.z, 1)
  expect(impulse).not.toHaveBeenCalled()
})

it('brings the glider down onto a jet tow even while jump stays held', () => {
  const { rey, input, tick, catchHook } = towScene('jet', 60)
  input.state.brakes = true
  tick(60)
  expect(rey.gliderDeployed).toBe(true)
  catchHook()
  expect(rey.gliderDeployed).toBe(false)
  expect(rey.isWakeboarding).toBe(true)
  tick(40)
  expect(rey.gliderSwing).toBe(0)
  expect(rey.hoverboard.object.visible).toBe(true)
})

it('keeps a moving board mounted through a hovercraft catch and release', () => {
  const { rey, input, gun, tick, catchHook } = towScene('hovercraft')
  input.pressSpecial()
  rey.body.setLinvel({ x: 2, y: 0, z: -9 }, true)
  input.state.x = .4
  tick(10)
  expect(rey.isHoverboarding).toBe(true)
  const press = vi.spyOn(input, 'pressSpecial')
  catchHook()
  expect(press).not.toHaveBeenCalled()
  expect(rey.isWakeboarding).toBe(true)
  gun.letGo()
  tick(40)
  expect(rey.isWakeboarding).toBe(false)
  expect(rey.isHoverboarding).toBe(true)
})

it('leaves Rey on foot when his hook hits a fixed surface', () => {
  const { rey, input, tick, catchHook } = towScene('wall')
  tick(20)
  catchHook()
  tick(3)
  expect(input.state.special).toBe(false)
  expect(rey.isHoverboarding).toBe(false)
})

it('leaves Rey on foot when another driver hooks him', () => {
  const { rey, input, gun, tick } = towScene('hovercraft')
  gun.applyRemote(2, { s: 'on', to: 1, r: 16 })
  tick(3)
  expect(gun.cordOf(2)?.to).toBe(1)
  expect(input.state.special).toBe(false)
  expect(rey.isHoverboarding).toBe(false)
})

it('shows a falling remote rider on his board while hooked, without switching the local driver', () => {
  const { rey, input, gun, tick } = towScene('jet', 60, true)
  rey.input.special = rey.input.brakes = true
  rey.body.setLinvel({ x: 0, y: -4, z: 0 }, true)
  tick(6)
  expect(rey.gliderSwing).toBeGreaterThan(0)
  gun.applyRemote(1, { s: 'on', to: 2, r: 16 })
  tick(40)
  expect(rey.gliderSwing).toBe(0)
  expect(rey.hoverboard.object.visible).toBe(true)
  expect(input.state.special).toBe(false)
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
