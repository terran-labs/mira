/**
 * Rey (#459): playable Space Gecko on foot & on his glowing energy hoverboard.
 *
 * Covers:
 *  - public selection in the switcher, saved choices, links and multiplayer rooms
 *  - on-foot walk/run/strafe/jump & shared Body/Accent colour mapping + non-black energy tint;
 *  - energy hoverboard glide, carving bank, ollie pop, and generic water contract;
 *  - flagship Hovercraft wakeboarding (carving stability + physical V-shaped stern wake crest);
 *  - velocity-scaled Dune personal energy shield (invisible when slow, scales with closing speed,
 *    deflects speeding vehicles, incoming plasma/laser bolts, and cushions high-speed cliff walls);
 *  - precipice squirrel-suit gliding + automatic hoverboard maglev landing cushion from a 45 m drop;
 *  - WGSL and GLSL scope checks, water split order and hoverboard detail changes.
 */
import { createHash } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Input } from '../../src/core/Input'
import { Input as RealInput, WAVE_REQUEST_MS } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { newTrucks } from '../../shared/previewParams'
import { encodeState, decodeState, cleanKind } from '../../shared/protocol'
import { Room, type Peer } from '../../server/room'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { accessoriesOf, newAccessoryState } from '../../src/vehicles/accessories'
import { isVehicleSelectable, resolveInitialVehicleKind, setCreatorSession } from '../../src/vehicles/available'
import { PLAY_VEHICLES, playVehicles } from '../../src/ui/VehicleChoice'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { ReyMotion } from '../../src/vehicles/rey/motion'
import { REY_DEFAULT_ENERGY, REY_REST_HEIGHT, pickReyEnergyHex, reyGlideSink, reyHoverHeight } from '../../src/vehicles/rey/params'
import { evaluateShieldIntercept, shieldReachForSpeed } from '../../src/vehicles/rey/shield'
import { computeMaglevLandingCushion, sampleCraftWake, WakeEdge } from '../../src/vehicles/rey/wakeboarding'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { isWaterHalfMaterial } from '../../src/world/water/sideOfSurface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { harness } from './harness'

beforeAll(initPhysics)

afterEach(() => {
  setCreatorSession(null)
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function spawnRey(y = 2) {
  const h = harness()
  const rey = createVehicle(h.game, h.terrain, 'rey', new THREE.Vector3(0, y, 0), 0) as Rey
  rey.isLocal = false
  return { h, rey, done() { rey.dispose(); h.world.free() } }
}

function fakePeer() {
  const sent: Array<Record<string, unknown>> = []
  const peer: Peer = {
    send(data) {
      if (typeof data === 'string') sent.push(JSON.parse(data) as Record<string, unknown>)
    },
    close() {},
  }
  return { peer, sent }
}

describe('Rey (#459) selection and registration', () => {
  it('offers Rey to players in the picker, links and rooms while keeping bots in their fleet', () => {
    expect(VEHICLE_KINDS.some(v => v.kind === 'rey')).toBe(true)
    expect(cleanKind('rey')).toBe('rey')
    // Never leaks into public PLAY_VEHICLES (used by bots and non-preview pools).
    expect(PLAY_VEHICLES.some(v => v.id === 'rey')).toBe(false)

    params.set(newTrucks.def.id, 1)
    setCreatorSession(false)
    expect(isVehicleSelectable('rey')).toBe(true)
    expect(playVehicles().some(v => v.id === 'rey' && v.glyph.length > 0)).toBe(true)
    expect(resolveInitialVehicleKind('rey', 'rey')).toBe('rey')

    setCreatorSession(true)
    expect(isVehicleSelectable('rey')).toBe(true)
    expect(playVehicles().some(v => v.id === 'rey' && v.label === 'Rey')).toBe(true)
    expect(resolveInitialVehicleKind('rey', null)).toBe('rey')

    // Guests and creators can share a room as Rey.
    const secret = 'test_creator_key_for_rey_459_valid_32chars'
    const hash = createHash('sha256').update(secret).digest('hex')
    const room = new Room('test-rey', { creatorKeySha256: hash, now: () => 1000 })

    const guest = fakePeer()
    room.connect(guest.peer)
    room.receive(guest.peer, JSON.stringify({ type: 'hello', v: 2, name: 'Guest', kind: 'rey', colors: ['#ffffff', '#ff9900'] }))
    const guestWelcome = guest.sent.find(m => m.type === 'welcome') as { players: Array<{ name: string; kind: string }> }
    expect(guestWelcome.players[0].kind).toBe('rey')

    const admin = fakePeer()
    room.connect(admin.peer)
    room.receive(admin.peer, JSON.stringify({ type: 'hello', v: 2, name: 'Admin', kind: 'rey', creator: secret, colors: ['#e9dcc4', '#f2982c'] }))
    const adminWelcome = admin.sent.find(m => m.type === 'welcome') as { players: Array<{ name: string; kind: string }> }
    const adminEntry = adminWelcome.players.find(p => p.name === 'Admin')
    expect(adminEntry?.kind).toBe('rey')
  })

  it('survives a network state round-trip cleanly with hoverboard toggle intact', () => {
    const { h, rey, done } = spawnRey(2)
    try {
      h.step(rey, 60)
      rey.input.special = true
      rey.input.y = 0.8
      h.step(rey, 15)
      const st = rey.getState()
      const wire = encodeState({ id: 7, t: 12.5, ...st, paused: false })
      const decoded = decodeState(wire)
      expect(decoded).not.toBeNull()
      expect(decoded!.input.special).toBe(true)
      expect(decoded!.p.every(Number.isFinite)).toBe(true)
    } finally {
      done()
    }
  })
})

describe('Rey (#459) on-foot, hoverboard, colours & Hovercraft wakeboarding', () => {
  it('stands upright at REY_REST_HEIGHT, walks, strafes, jumps, and resolves non-black energy tint', () => {
    const { h, rey, done } = spawnRey(2)
    try {
      h.step(rey, 180)
      const restY = rey.body.translation().y
      expect(Math.abs(restY - REY_REST_HEIGHT)).toBeLessThan(0.05)

      // Walk/run forward
      const z0 = rey.body.translation().z
      rey.input.y = 1
      h.step(rey, 60)
      expect(rey.body.translation().z).toBeLessThan(z0 - 4)

      // Strafe right (input.w = 1)
      rey.input.y = 0
      rey.input.w = 1
      const x0 = rey.body.translation().x
      h.step(rey, 45)
      expect(rey.body.translation().x).toBeGreaterThan(x0 + 2)

      // Jump on rising edge of brakes
      rey.input.w = 0
      const yBeforeJump = rey.body.translation().y
      rey.input.brakes = true
      h.step(rey, 12)
      expect(rey.body.translation().y).toBeGreaterThan(yBeforeJump + 0.6)

      // Colour sharing + non-black energy tint fallback
      expect(pickReyEnergyHex('#060708', ['#1f4b8e'])).toBe('#1f4b8e')
      expect(pickReyEnergyHex('#050505', ['#08090a'])).toBe(REY_DEFAULT_ENERGY)
      rey.setColors('#040506', '#050607')
      expect(rey.hoverboard.bundle.tint.value.getHexString()).toBe(new THREE.Color(REY_DEFAULT_ENERGY).getHexString())
    } finally {
      done()
    }
  })

  it('moves along screen right and turns into travel after a camera orbit and reversal', () => {
    const { h, rey, done } = spawnRey(1)
    const camera = new THREE.PerspectiveCamera()
    Object.assign(h.game, { camera })
    rey.isLocal = true
    try {
      h.step(rey, 60)
      for (const yaw of [Math.PI / 2, -Math.PI / 2, 0]) {
        camera.rotation.set(-.6, yaw, 0, 'YXZ')
        h.game.input.state.x = 1
        h.step(rey, 35)
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
        const travel = new THREE.Vector3().copy(rey.body.linvel()).setY(0).normalize()
        const facing = new THREE.Vector3(0, 0, -1).applyQuaternion(rey.body.rotation())
        expect(travel.dot(right)).toBeGreaterThan(.98)
        expect(facing.dot(right)).toBeGreaterThan(.96)
      }
      h.game.input.state.x = 0
      h.step(rey, 45)
      const still = new THREE.Quaternion().copy(rey.body.rotation())
      camera.rotation.y += 1
      h.step(rey, 30)
      expect(still.angleTo(new THREE.Quaternion().copy(rey.body.rotation()))).toBeLessThan(.01)
    } finally { done() }
  })

  it('resists both cuts and pops only on the crossing, never on touchdown or a parallel glide', () => {
    const edge = new WakeEdge()
    for (const side of [-1, 1]) {
      const pass = (x: number, speed: number, supported = true) => {
        edge.step(sampleCraftWake(side * x, 12, side * speed, -20, 0, 0, 0, -20), supported, 1, 10)
      }
      pass(5, 8, false)
      pass(5, 8)
      expect(edge.dragX * side).toBeLessThan(0)
      expect(edge.pop).toBe(0)
      pass(6, 8)
      expect(edge.pop).toBeGreaterThan(0)
      pass(6, 8)
      expect(edge.pop).toBe(0)
      pass(5, 0)
      expect(edge.pop).toBe(0)
      pass(6, 8, false)
      pass(5, -8)
      expect(edge.pop).toBe(0)
    }
  })

  it('launches without a jump press, accepts spin and pitch in tow and settles back onto water', () => {
    const { h, rey, done } = spawnRey(2.5)
    try {
      h.terrain.liquidKindAt = () => 'water'
      h.terrain.liquidHeightAt = () => 1
      rey.input.special = true
      h.step(rey, 90)
      const start = rey.body.translation().y
      rey.body.setLinvel({ x: 10, y: 0, z: -20 }, true)
      let peak = start, pitch = 0, spin = 0
      for (let i = 0; i < 330; ++i) {
        const p = rey.body.translation()
        rey.onWakeboardTow(-4.9, 2, p.z - 12, 0, 0, -20, 200, true)
        rey.input.y = rey.input.x = i >= 13 && i < 17 ? .6 : 0
        h.step(rey, 1)
        peak = Math.max(peak, p.y)
        if (i >= 13 && i < 20) {
          pitch = Math.max(pitch, Math.abs(rey.body.angvel().x))
          spin = Math.max(spin, Math.abs(rey.body.angvel().y))
        }
      }
      expect(peak - start).toBeGreaterThan(2)
      expect(pitch).toBeGreaterThan(.1)
      expect(spin).toBeGreaterThan(.1)
      expect(rey.wheelsGrounded).toBeGreaterThan(0)
      expect(Math.abs(rey.body.linvel().y)).toBeLessThan(1)
    } finally { done() }
  })

  it('glides on energy hoverboard without flat-ground engine, exposes water wheels/cushion, and wakeboards behind a Hovercraft', () => {
    const { h, rey, done } = spawnRey(2.2)
    try {
      h.terrain.liquidKindAt = () => 'water'
      h.terrain.liquidHeightAt = () => 1.0
      rey.input.special = true
      h.step(rey, 40)
      expect(rey.isHoverboarding).toBe(true)
      expect(rey.liquidAir()).toBe('cushion')
      expect(rey.getWaterWheels().length).toBe(2)

      // Hovercraft wake crest math produces real elevation + ramp boost on the V-crest behind a moving craft
      const wake = sampleCraftWake(5.5, 12, 6, -16, 0, 0, 0, -18)
      expect(wake.inWake).toBe(true)
      expect(wake.height).toBeGreaterThan(0.15)
      expect(wake.rampBoost).toBeGreaterThan(0.1)

      // Simulate active Hovercraft tow + carving across the wake
      rey.body.setTranslation({ x: 3.5, y: 2.0, z: 12 }, true)
      rey.body.setLinvel({ x: 0, y: 0, z: -16 }, true)
      rey.input.x = 1 // carve right across the wake
      for (let i = 0; i < 45; i++) {
        rey.onWakeboardTow(0, 1.8, 0 - i * 0.36, 0, 0, -18, 220, true)
        h.step(rey, 1)
      }
      expect(rey.isWakeboarding).toBe(true)
      const v = rey.body.linvel()
      expect(v.x).toBeGreaterThan(1.5) // cleanly carved right across wake
      const r = rey.body.rotation()
      const upY = 1 - 2 * (r.x * r.x + r.z * r.z)
      expect(upY).toBeGreaterThan(0.75) // stays poised & upright while carving
      expect([v.x, v.y, v.z].every(Number.isFinite)).toBe(true)
    } finally {
      done()
    }
  })
})

describe('Rey (#459) velocity-scaled Dune personal shield & precipice glide + maglev landing', () => {
  it('stays invisible at slow speeds and scales interception distance with closing velocity', () => {
    const base = 0.95, gain = 0.26, thresh = 4.5
    expect(shieldReachForSpeed(2.0, base, gain, thresh)).toBe(0)
    expect(shieldReachForSpeed(4.5, base, gain, thresh)).toBe(0)
    const reachSlow = shieldReachForSpeed(10, base, gain, thresh)
    const reachFast = shieldReachForSpeed(35, base, gain, thresh)
    expect(reachFast).toBeGreaterThan(reachSlow * 2)

    const slowResp = evaluateShieldIntercept(0, 0, -1.5, 0, 0, 2.0, 0.5, { threshold: thresh, baseRange: base, velGain: gain, deflect: 1.2 })
    expect(slowResp.active).toBe(false)
    const fastResp = evaluateShieldIntercept(0, 0, -5.0, 0, 0, 30.0, 1.5, { threshold: thresh, baseRange: base, velGain: gain, deflect: 1.2 })
    expect(fastResp.active).toBe(true)
    expect(fastResp.deflectSpeed).toBeGreaterThan(10)
  })

  it('clears old flares and deflects hits without a shimmer through a Yeti hug and hearth visit', () => {
    const { h, rey, done } = spawnRey(2)
    try {
      h.step(rey, 60)
      const hit = () => rey.interceptProjectile(new THREE.Vector3(0, 1.1, -1.2), new THREE.Vector3(0, 0, 90), false)
      expect(hit().deflected).toBe(true)
      rey.update(.02, 1)
      expect(rey.shieldVisual.mesh.visible).toBe(true)
      for (const cue of [() => rey.greetYeti(), () => rey.greetYeti({ skipHighFive: true }), () => rey.joinHearth()]) {
        cue()
        expect(rey.inYetiReunion).toBe(true)
        rey.update(.02, 1)
        expect(rey.shieldVisual.mesh.visible).toBe(false)
        expect(hit().deflected).toBe(true)
        expect(rey.shieldIntensity).toBe(0)
      }
      rey.leaveSocial()
      expect(hit().deflected).toBe(true)
      expect(rey.shieldIntensity).toBeGreaterThan(.5)
    } finally {
      done()
    }
  })

  it('deflects speeding vehicles, reflects fast plasma/laser bolts, and cushions high-speed cliff wall impacts', () => {
    const { h, rey, done } = spawnRey(2)
    try {
      h.step(rey, 60)
      // At rest, shield is invisible
      rey.update(0.02, 1)
      expect(rey.shieldIntensity).toBe(0)
      expect(rey.shieldVisual.mesh.visible).toBe(false)

      // 1) Fast incoming laser/plasma bolt is reflected safely away with shield flare
      const boltPos = new THREE.Vector3(0, 1.1, -1.2)
      const boltVel = new THREE.Vector3(0, 0, 90)
      const intercept = rey.interceptProjectile(boltPos, boltVel, false)
      expect(intercept.deflected).toBe(true)
      expect(intercept.newVel[2]).toBeLessThan(0) // reflected back away from Rey!
      expect(rey.shieldIntensity).toBeGreaterThan(0.5)

      // 2) Speeding vehicle hurtling toward Rey gets deflected away smoothly
      const buggy = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1.1, -5.5), 0)
      buggy.isLocal = false
      buggy.body.setLinvel({ x: 0, y: 0, z: 32 }, true)
      const zVelBefore = buggy.body.linvel().z
      h.step(rey, 6)
      expect(buggy.body.linvel().z).toBeLessThan(zVelBefore - 5)
      buggy.dispose()

      // 3) High-speed hoverboard approach into a solid cliff wall cushions with glowing wall-edge flare
      const wall = h.world.createCollider(
        RAPIER.ColliderDesc.cuboid(12, 8, 1)
          .setTranslation(0, 6, -10)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      )
      rey.body.setTranslation({ x: 0, y: 1.6, z: -5.5 }, true)
      rey.body.setLinvel({ x: 0, y: 0, z: -26 }, true)
      rey.input.special = true
      h.step(rey, 8)
      const vAfterWall = rey.body.linvel()
      expect(Math.abs(vAfterWall.z)).toBeLessThan(20)
      expect(rey.shieldIntensity).toBeGreaterThan(0.3)
      h.world.removeCollider(wall, false)
    } finally {
      done()
    }
  })

  it('glides down from 45 m under the overhead board and lands upright on foot without a hard hit', () => {
    // A fast fall without the glider still gets the maglev cushion.
    const cushion = computeMaglevLandingCushion(3.5, -18, 9.81, 1.45)
    expect(cushion.active).toBe(true)
    expect(cushion.upwardAccel).toBeGreaterThan(20)

    const dropHeight = 45
    const { h, rey, done } = spawnRey(dropHeight)
    try {
      rey.input.special = false
      rey.input.y = 1
      const hull = rey.body.collider(0)
      const gravity = -h.world.gravity.y
      const restTolerance = 0.05
      const settleTime = 0.12
      const settleSteps = Math.ceil(settleTime / FIXED_DT)
      const maxSettledSpeed = restTolerance / settleTime
      // Allow for the slow descent under the wing and for settling after foot contact.
      const maxSteps = Math.ceil((2 * dropHeight / reyGlideSink.value + 3) / FIXED_DT)
      // A strike at the speed of free fall through the old hover gap is a failed landing.
      const hardImpactSpeed = Math.sqrt(2 * gravity * reyHoverHeight.value)
      const writes = [vi.spyOn(rey.body, 'setTranslation'), vi.spyOn(rey.body, 'setRotation'), vi.spyOn(rey, 'teleport')]
      let sawGlide = false
      let sawFreeFall = false
      let touchedFloor = false
      let peakFloorImpact = 0
      let settledSteps = 0
      for (let i = 0; i < maxSteps; i++) {
        const incomingVy = rey.body.linvel().y
        h.step(rey, 1)
        const vy = rey.body.linvel().y

        // The harness floor is the only other collider. Sample incoming speed before the solver cancels it.
        let floorContact = false
        h.world.contactPairsWith(hull, floor => h.world.contactPair(hull, floor, manifold => {
          if (manifold.numSolverContacts() > 0) floorContact = true
        }))
        if (floorContact) peakFloorImpact = Math.max(peakFloorImpact, -incomingVy)
        if (!touchedFloor && !floorContact) {
          if (rey.isGliding && rey.gliderDeployed) sawGlide = true
          // Once the wing has him, he never again falls as fast as an unbraked drop.
          if (sawGlide && -vy > 2.5 * reyGlideSink.value) sawFreeFall = true
        }
        touchedFloor ||= floorContact

        const p = rey.body.translation()
        const r = rey.body.rotation()
        const upY = 1 - 2 * (r.x * r.x + r.z * r.z)
        const bodyHeight = p.y - h.terrain.heightAt(p.x, p.z)
        const settled = touchedFloor && !rey.isHoverboarding && floorContact && rey.wheelsGrounded > 0
          && upY > 0.9 && Math.abs(bodyHeight - REY_REST_HEIGHT) <= restTolerance && Math.abs(vy) <= maxSettledSpeed
        settledSteps = settled ? settledSteps + 1 : 0
        if (settledSteps === settleSteps) break
      }
      expect(sawGlide, 'the board goes overhead before any floor contact').toBe(true)
      expect(sawFreeFall, 'the wing holds the sink speed all the way down').toBe(false)
      expect(peakFloorImpact, 'the capsule never hits the floor hard').toBeLessThan(hardImpactSpeed)
      expect(settledSteps, 'Rey stays upright with sustained floor contact on foot').toBe(settleSteps)
      expect(rey.gliderDeployed).toBe(false)
      for (const write of writes) expect(write).not.toHaveBeenCalled()
      const p = rey.body.translation()
      expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    } finally {
      done()
    }
  })
})

describe('Rey board materialization (#1848)', () => {
  it('engages in the air immediately and completes both sweeps within 350 ms, even across a missed frame', () => {
    const { h, rey, done } = spawnRey(12)
    const board = rey.hoverboard
    const { baton, arc } = board.emitter
    try {
      rey.isLocal = true
      const charged = baton.ring.emissive.clone()
      expect(baton.dock.parent).toBe(rey.rig.pelvis)
      expect(baton.dock.position.x).toBeGreaterThan(0)
      expect(board.object.visible).toBe(false)
      rey.drawCoveredParts(() => {
        expect(board.object.visible && arc.mesh.visible && baton.dock.visible).toBe(true)
      })
      expect(arc.mesh.visible || board.object.visible).toBe(false)
      for (const active of [true, false]) {
        h.game.input.state.special = active
        h.step(rey)
        expect(rey.isHoverboarding).toBe(active)
        rey.update(.04, 1)
        expect(board.deployed).toBeGreaterThan(0)
        expect(board.deployed).toBeLessThan(1)
        expect(board.object.visible).toBe(true)
        rey.update(.31, 1)
        expect(board.deployed).toBe(Number(active))
        expect(board.object.visible).toBe(active)
        expect(arc.mesh.visible).toBe(false)
        if (active) expect(baton.ring.emissive.b).toBeLessThan(charged.b)
        else expect(baton.ring.emissive).toEqual(charged)
      }
    } finally { done() }
  })

  it('retraces a partial sweep on rapid toggles and follows the posed belt in board space', () => {
    const { rey, done } = spawnRey()
    const board = rey.hoverboard
    const { arc, baton } = board.emitter
    try {
      rey.input.special = true
      rey.update(.09, 1)
      const start = board.deployed
      expect(arc.mesh.visible).toBe(true)
      for (let i = 0; i < 12; i++) {
        rey.input.special = !rey.input.special
        rey.update(.016, 1)
        expect(board.bundle.deploy.value).toBeCloseTo(board.deployed)
        expect(arc.phase.value).toBeCloseTo(board.deployed)
        if (rey.input.special) expect(board.deployed).toBeCloseTo(start)
        else expect(board.deployed).toBeLessThan(start)
        const origin = board.object.localToWorld(arc.port.value.clone())
        expect(baton.dock.worldToLocal(origin).length()).toBeLessThan(.11)
        expect(arc.mesh.matrixWorld.elements.every(Number.isFinite)).toBe(true)
      }
      for (const dt of [NaN, Infinity, -1, 0]) board.update(dt, false, Infinity, NaN, NaN)
      expect(board.deployed).toBeCloseTo(start)
      board.setDetail(1)
      expect(arc.mesh.visible || baton.dock.visible).toBe(false)
      board.setDetail(0)
      expect(arc.mesh.visible && baton.dock.visible).toBe(true)
      expect(board.deployed).toBeCloseTo(start)
    } finally { done() }
    expect(baton.dock.parent).toBeNull()
    expect(arc.mesh.parent).toBeNull()
  })
})

describe('Rey (#459) TSL shaders & WATER_RENDER_ORDER compliance', () => {
  it('splits shield and hoverboard glow on both shader backends and follows board detail', () => {
    const { rey, done } = spawnRey(2)
    const board = rey.hoverboard
    const parts = [rey.shieldVisual.mesh, board.deckMesh, board.waveMesh, board.emitter.arc.mesh]
    const waterHalves = parts.map(mesh => mesh.children.find(child => child.userData.waterFarHalf) as THREE.Mesh)
    try {
      expect(rey.object.userData.ownLamps).toBe(true)

      for (const [i, mesh] of parts.entries()) {
        const far = waterHalves[i]
        expect(waterSortOf(mesh)).toBe('split')
        expect(isWaterHalfMaterial(mesh.material)).toBe(true)
        expect(far.material).toBe(mesh.material)
        expect(far.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
        expect(mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${mesh.name} WGSL`).toEqual([])
        const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${mesh.name} GLSL`).toEqual([])
      }
      // An additive rim disappears against bright reflections. Only the wave adds light.
      expect(board.bundle.deckMaterial.blending).toBe(THREE.NormalBlending)
      expect(board.bundle.waveMaterial.blending).toBe(THREE.AdditiveBlending)
      for (const material of [board.bundle.deckMaterial, board.bundle.waveMaterial]) {
        expect(material.userData.cloudedTransparency).toBe(true)
        expect(material.transparent).toBe(true)
        expect(material.depthWrite).toBe(false)
      }

      const [, farDeck, farWave] = waterHalves
      const fullGeometry = board.deckMesh.geometry
      board.setDetail(1)
      expect(board.deckMesh.geometry).not.toBe(fullGeometry)
      expect(farDeck.geometry).toBe(board.deckMesh.geometry)
      expect(board.deckMesh.visible).toBe(true)
      expect(board.waveMesh.visible).toBe(false)
      board.setDetail(2)
      expect(board.deckMesh.visible).toBe(false)
      expect(board.waveMesh.visible).toBe(false)
      board.setDetail(0)
      expect(board.deckMesh.visible).toBe(true)
      expect(board.waveMesh.visible).toBe(true)
      expect(farDeck.geometry).toBe(fullGeometry)
      expect(farWave.geometry).toBe(board.waveMesh.geometry)
    } finally {
      done()
    }
    for (const [i, mesh] of parts.entries()) {
      expect(waterHalves[i].parent).toBeNull()
      expect(mesh.userData.splitAcrossWater).toBeUndefined()
    }
  })
})

const baseWavePose: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function waveFixture() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  const motion = new ReyMotion()
  const run = (seconds: number, pose: Partial<ReyPoseInput>) => {
    for (let t = 0; t < seconds; t += 1 / 60) motion.update({ ...baseWavePose, ...pose }, rig)
    rig.object.updateMatrixWorld(true)
  }
  /** How far the right elbow sits above the right shoulder, metres. */
  const lift = () => rig.rightArm.elbow.getWorldPosition(new THREE.Vector3()).y
    - rig.rightArm.shoulder.getWorldPosition(new THREE.Vector3()).y
  return { rig, run, lift }
}

describe('Rey wave pose, controls, and network bit (#889)', () => {
  it.each([{ boardBlend: 0 }, { boardBlend: 1, boardActive: true, speed: 8, forwardSpeed: 8 }])('raises the hand and brings it back down (%o)', (pose) => {
    const { rig, run, lift } = waveFixture()
    run(0.5, pose)
    const resting = lift()
    expect(resting).toBeLessThan(0)
    run(0.6, { ...pose, waving: true })
    expect(lift()).toBeGreaterThan(0.05)
    rig.object.traverse(node => {
      expect(Number.isFinite(node.quaternion.x + node.quaternion.y + node.quaternion.z + node.quaternion.w)).toBe(true)
    })
    run(1.5, pose)
    expect(lift()).toBeCloseTo(resting, 2)
  })

  it('leaves the left arm and the legs as they were', () => {
    const plain = waveFixture(), waving = waveFixture()
    plain.run(1, {})
    waving.run(1, { waving: true })
    for (const part of ['leftArm', 'leftLeg', 'rightLeg'] as const) {
      for (const joint of Object.keys(plain.rig[part]) as (keyof typeof plain.rig[typeof part])[]) {
        const a = (plain.rig[part][joint] as THREE.Object3D).quaternion, b = (waving.rig[part][joint] as THREE.Object3D).quaternion
        expect(a.angleTo(b)).toBeLessThan(1e-6)
      }
    }
  })

  it('keeps both hands on the line while towed', () => {
    const { run, lift } = waveFixture()
    run(0.8, { towed: true, waving: true })
    const towedLift = lift()
    const other = waveFixture()
    other.run(0.8, { towed: true })
    expect(towedLift).toBeCloseTo(other.lift(), 4)
  })

  it('Rey has a Wave row that asks the input, and the input hands it over once', () => {
    const wave = accessoriesOf('rey').find(a => a.id === 'wave')!
    expect(wave).toBeDefined()
    let asked = 0
    wave.toggle({ requestWave: () => { asked++ } } as unknown as Input)
    expect(asked).toBe(1)
    const out = newAccessoryState()
    const state = { zorb: false } as Parameters<typeof wave.read>[1]
    expect(wave.read({ kind: 'rey', waving: true }, state, out).on).toBe(true)
    expect(wave.read({ kind: 'rey' }, state, out).on).toBe(false)
    // No other vehicle is offered a wave.
    for (const kind of ['buggy', 'jet', 'omega', 'cyber', 'hovercraft', 'tank']) {
      expect(accessoriesOf(kind).some(a => a.id === 'wave')).toBe(false)
    }
  })

  it('a wave asked for where it could not act does not fire later', () => {
    const input = new RealInput(new EventTarget() as unknown as Window)
    // Taken at once: a wave.
    input.requestWave(1000)
    expect(input.takeWave(1016)).toBe(true)
    expect(input.takeWave(1032)).toBe(false)
    // Pressed in another vehicle or inside the Zorb, then taken seconds later by Rey: nothing.
    input.requestWave(2000)
    expect(input.takeWave(2000 + WAVE_REQUEST_MS + 1)).toBe(false)
    // And the stale press is gone, not waiting for a luckier moment.
    expect(input.takeWave(2000 + WAVE_REQUEST_MS + 2)).toBe(false)
  })

  it('no two of Rey\'s rows share a key', () => {
    // Except Flip upright and Lift me out, which share U on purpose: one press does whichever the
    // vehicle can do, flipping first (Vehicle.takeFlip, held by lift-me-out-542.test.ts).
    const codes = accessoriesOf('rey').filter(a => a.id !== 'lift').map(a => a.code)
    expect(new Set(codes).size).toBe(codes.length)
  })

  it('rides the state packet\'s kind bit there and back', () => {
    const state = {
      id: 3, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false },
    } as Parameters<typeof encodeState>[0]
    expect(decodeState(encodeState({ ...state, hoverSub: true }))?.hoverSub).toBe(true)
    expect(decodeState(encodeState(state))?.hoverSub).toBeUndefined()
  })
})
