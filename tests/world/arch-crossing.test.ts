/**
 * World arch crossing (#993): what must stay true of driving through it.
 *
 * A player would hit each of these as a bug: a vehicle that drives at the opening from either side
 * and is not taken, one taken for hitting a leg, one that comes out going back the way it came, an
 * arrival with a non-finite pose, a changed speed or a place under the far ground or inside a leg, a vehicle
 * left held when the far world cannot be reached, a vehicle moved when it did not cross, one let go
 * into a page still frozen on the new world's shaders, daylight in the opening and night behind it,
 * and a group of friends sent to different rooms. Nothing here pins a tuned number.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  ARCH_SIDE_MARGIN, applyCarry, archCrossingTop, archDestinationRoom, archHomeWorld, archReach, archSideOf, captureCarry, checkArchCrossing, createPlateStepper, inArchDoorway,
} from '../../src/world/arch/archCrossing'
import { archHour, archSun } from '../../src/world/arch/archClock'
import { archWorldSettings } from '../../src/world/arch/archGround'
import { ARCH_COOLDOWN_MS, ARCH_HOLD_LIMIT_MS, ARCH_ROOM_WAIT_MS, ArchTransit, type ArchTransitHooks, type TransitVehicle } from '../../src/world/arch/archTransit'
import { archFacePose, ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, type ArchDestination, type PortalPose } from '../../src/world/arch/contract'
import { type HoldBackend, HoldPipelines } from '../../src/world/arch/holdPipelines'
import { archDestinations } from '../../src/world/arch/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { applyPlanet } from '../../src/world/planets'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** An arch at the origin facing +Z: a driver approaches from +Z heading -Z. */
const NEAR: PortalPose = { p: [0, ARCH_OPENING_HEIGHT / 2, 0], n: [0, 0, 1], up: [0, 1, 0] }
/** A far arch somewhere else, turned an awkward angle, on higher ground. */
const yaw = 2.1
const FAR: PortalPose = { p: [310, 40 + ARCH_OPENING_HEIGHT / 2, -125], n: [Math.sin(yaw), 0, Math.cos(yaw)], up: [0, 1, 0] }
const flat = (h: number) => () => h
const speed = (v: { x: number; y: number; z: number }) => Math.hypot(v.x, v.y, v.z)
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 }

describe('the opening', () => {
  const inward = { x: 0, y: 0, z: -20 }
  it('takes a vehicle driven at it from either side', () => {
    for (const from of [1, -1]) {
      const before = { x: 1, y: 1, z: 0.2 * from }, after = { x: 1, y: 1, z: -0.2 * from }, vel = { x: 0, y: 0, z: -20 * from }
      const front = archSideOf(NEAR, before, vel)
      expect(front).toBe(from > 0)
      expect(checkArchCrossing(archFacePose(NEAR, front), before, after, vel)).toBe(true)
      // Standing exactly on the plane before the step, it counts as on the side it is leaving.
      expect(archSideOf(NEAR, { x: 1, y: 1, z: 0 }, vel)).toBe(from > 0)
    }
  })
  it('does not take one driven at a leg', () => {
    const x = ARCH_OPENING_WIDTH / 2 + 0.5
    expect(checkArchCrossing(NEAR, { x, y: 1, z: 0.2 }, { x, y: 1, z: -0.2 }, inward)).toBe(false)
    expect(checkArchCrossing(NEAR, { x: -x, y: 1, z: 0.2 }, { x: -x, y: 1, z: -0.2 }, inward)).toBe(false)
  })
  it('does not take one over the lintel', () => {
    const y = ARCH_OPENING_HEIGHT + 2
    expect(checkArchCrossing(NEAR, { x: 0, y, z: 0.2 }, { x: 0, y, z: -0.2 }, inward)).toBe(false)
  })
  it('does not take one that meets the stone of the arch beside the crown', () => {
    // Above where the jambs end and the arch begins, near a jamb: under the crown's height, in stone.
    const x = ARCH_OPENING_WIDTH / 2 - ARCH_SIDE_MARGIN - 0.1
    const y = ARCH_OPENING_HEIGHT / 2 + (archCrossingTop(x) + ARCH_OPENING_HEIGHT / 2) / 2
    expect(y).toBeLessThan(ARCH_OPENING_HEIGHT)
    expect(checkArchCrossing(NEAR, { x, y, z: 0.2 }, { x, y, z: -0.2 }, inward)).toBe(false)
    // The same height on the centre line is open air.
    expect(checkArchCrossing(NEAR, { x: 0, y, z: 0.2 }, { x: 0, y, z: -0.2 }, inward)).toBe(true)
  })
  it('takes a vehicle in its ball down the middle and not one whose ball is in a jamb', () => {
    // The largest ball the opening passes, less a little: its centre rides at its radius.
    const radius = ARCH_OPENING_WIDTH / 2 - 1.6
    const reach = archReach(radius)
    expect(reach).toBeGreaterThan(0)
    expect(archReach(0.9)).toBe(0)
    expect(checkArchCrossing(NEAR, { x: 0, y: radius, z: 0.2 }, { x: 0, y: radius, z: -0.2 }, inward, reach)).toBe(true)
    // A bare body centre passes this far off the line. The ball does not: its side is in the jamb.
    const x = ARCH_OPENING_WIDTH / 2 - ARCH_SIDE_MARGIN - 0.5
    expect(checkArchCrossing(NEAR, { x, y: radius, z: 0.2 }, { x, y: radius, z: -0.2 }, inward)).toBe(true)
    expect(checkArchCrossing(NEAR, { x, y: radius, z: 0.2 }, { x, y: radius, z: -0.2 }, inward, reach)).toBe(false)
  })
  it('does not take one coming the other way through the face it is asked about', () => {
    expect(checkArchCrossing(NEAR, { x: 1, y: 1, z: -0.2 }, { x: 1, y: 1, z: 0.2 }, { x: 0, y: 0, z: 20 })).toBe(false)
  })
  it('does not take one that is near, parked on the plane or sliding along it', () => {
    expect(checkArchCrossing(NEAR, { x: 1, y: 1, z: 3 }, { x: 1, y: 1, z: 2.6 }, inward)).toBe(false)
    expect(checkArchCrossing(NEAR, { x: 1, y: 1, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 0, y: 0, z: 0 })).toBe(false)
    expect(checkArchCrossing(NEAR, { x: 1, y: 1, z: 0.1 }, { x: 1.4, y: 1, z: 0.1 }, { x: 20, y: 0, z: 0 })).toBe(false)
  })
  it('never answers from a non-finite position', () => {
    expect(checkArchCrossing(NEAR, { x: NaN, y: 1, z: 0.2 }, { x: 1, y: 1, z: -0.2 }, inward)).toBe(false)
  })
})

describe('the carry', () => {
  const bodies = [
    { pos: { x: 2, y: 1.1, z: -0.3 }, rot: IDENTITY, linvel: { x: 1.5, y: -0.4, z: -31 }, angvel: { x: 0.2, y: 0.9, z: -0.1 } },
    // Rolled and yawed, flying high through the opening.
    { pos: { x: -4, y: 8, z: -0.1 }, rot: { x: 0.18, y: 0.37, z: -0.27, w: 0.87 }, linvel: { x: -6, y: 3, z: -80 }, angvel: { x: 1, y: -2, z: 0.5 } },
    // Barely moving.
    { pos: { x: 0, y: 0.9, z: 0 }, rot: IDENTITY, linvel: { x: 0, y: 0, z: -0.8 }, angvel: { x: 0, y: 0, z: 0 } },
  ]
  for (const [i, body] of bodies.entries()) {
    it(`arrives finite, at the same speed, moving out of the far arch (${i})`, () => {
      const carry = captureCarry(NEAR, body)!
      expect(carry).not.toBeNull()
      const out = applyCarry(FAR, carry, 0.9, flat(40))!
      expect(out).not.toBeNull()
      for (const v of [out.pos.x, out.pos.y, out.pos.z, out.rot.x, out.rot.y, out.rot.z, out.rot.w, out.linvel.x, out.linvel.y, out.linvel.z, out.angvel.x, out.angvel.y, out.angvel.z]) {
        expect(Number.isFinite(v)).toBe(true)
      }
      expect(speed(out.linvel)).toBeCloseTo(speed(body.linvel), 6)
      expect(speed(out.angvel)).toBeCloseTo(speed(body.angvel), 6)
      expect(Math.hypot(out.rot.x, out.rot.y, out.rot.z, out.rot.w)).toBeCloseTo(1, 6)
      // Outward: along the normal of the face it comes out of.
      expect(out.linvel.x * FAR.n[0] + out.linvel.y * FAR.n[1] + out.linvel.z * FAR.n[2]).toBeGreaterThan(0)
      // Climb and sink are kept as they were.
      expect(out.linvel.y).toBeCloseTo(body.linvel.y, 6)
    })
    it(`arrives above the far ground and between the legs (${i})`, () => {
      const out = applyCarry(FAR, captureCarry(NEAR, body)!, 0.9, flat(40))!
      expect(out.pos.y).toBeGreaterThanOrEqual(40 + 0.9 - 1e-9)
      const dx = out.pos.x - FAR.p[0], dz = out.pos.z - FAR.p[2]
      const along = dx * FAR.n[0] + dz * FAR.n[2]
      const across = Math.hypot(dx - along * FAR.n[0], dz - along * FAR.n[2])
      expect(across).toBeLessThanOrEqual(ARCH_OPENING_WIDTH / 2 - ARCH_SIDE_MARGIN + 1e-9)
      expect(along).toBeGreaterThanOrEqual(-1e-9)
      expect(out.pos.y).toBeLessThan(FAR.p[1] + ARCH_OPENING_HEIGHT / 2)
    })
  }
  it('lifts an arrival clear of far ground that stands above the sill', () => {
    const out = applyCarry(FAR, captureCarry(NEAR, bodies[0])!, 5.4, flat(43))!
    expect(out.pos.y).toBeGreaterThanOrEqual(43 + 5.4 - 1e-9)
  })
  it('keeps a vehicle upright and facing the way it moves', () => {
    // Facing -Z (the default heading), driving -Z through the near arch.
    const out = applyCarry(FAR, captureCarry(NEAR, bodies[0])!, 0.9, flat(40))!
    const q = new THREE.Quaternion(out.rot.x, out.rot.y, out.rot.z, out.rot.w)
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(q)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    expect(up.y).toBeCloseTo(1, 6)
    expect(forward.x * FAR.n[0] + forward.z * FAR.n[2]).toBeCloseTo(1, 6)
  })
  it('refuses a non-finite body', () => {
    expect(captureCarry(NEAR, { ...bodies[0], linvel: { x: NaN, y: 0, z: 0 } })).toBeNull()
    expect(applyCarry(FAR, captureCarry(NEAR, bodies[0])!, 0.9, () => NaN)).not.toBeNull()
  })
})

describe('the floor plates', () => {
  const plates = [
    { dir: -1 as const, centre: [-5, -ARCH_OPENING_HEIGHT / 2, 12] as [number, number, number], radius: 2 },
    { dir: 1 as const, centre: [5, -ARCH_OPENING_HEIGHT / 2, 12] as [number, number, number], radius: 2 },
  ]
  it('step once per pass, and again on the next pass', () => {
    const stepper = createPlateStepper(plates)
    const steps: number[] = []
    const drive = () => {
      for (let z = 20; z >= 4; z -= 0.25) steps.push(stepper.update(NEAR, { x: 5, y: 0.9, z }))
    }
    drive()
    expect(steps.filter(s => s !== 0)).toEqual([1])
    drive()
    expect(steps.filter(s => s !== 0)).toEqual([1, 1])
  })
  it('do not step for a vehicle between them or parked on one', () => {
    const stepper = createPlateStepper(plates)
    let count = 0
    for (let z = 20; z >= 4; z -= 0.25) if (stepper.update(NEAR, { x: 0, y: 0.9, z }) !== 0) count++
    expect(count).toBe(0)
    for (let i = 0; i < 200; i++) if (stepper.update(NEAR, { x: -5, y: 0.9, z: 12 }) !== 0) count++
    expect(count).toBe(1)
  })
})

describe('the doorway, for those left behind', () => {
  it('holds a vehicle about to cross from either side and not one elsewhere', () => {
    expect(inArchDoorway(NEAR, { x: 1, y: 1, z: 2 })).toBe(true)
    expect(inArchDoorway(NEAR, { x: 1, y: 1, z: -5 })).toBe(true)
    expect(inArchDoorway(NEAR, { x: 1, y: 1, z: -60 })).toBe(false)
    expect(inArchDoorway(NEAR, { x: 1, y: 1, z: 60 })).toBe(false)
    expect(inArchDoorway(NEAR, { x: 30, y: 1, z: 2 })).toBe(false)
  })
})

describe('the room an arch leads to', () => {
  const worlds = RECIPE_IDS.filter(id => id !== 'obsidian' && id !== 'badlands')
  it('is the destination world\'s public room from any public room', () => {
    for (const room of ['lobby', 'public-alpine', 'public-alpine#3']) {
      expect(archDestinationRoom(room, 'alpine', 'ice')).toEqual({ room: 'public-ice', shared: 'public' })
    }
  })
  it('is the same private room for everyone in a private room, and crossing back returns', () => {
    for (const home of ['p-0123456789abcdefghijkl', 'friday-night']) {
      for (const from of worlds) for (const to of worlds) {
        if (from === to) continue
        const out = archDestinationRoom(home, from, to)!
        expect(out.shared).toBe('private')
        expect(out.room).not.toBe(home)
        expect(out.room.length).toBeLessThanOrEqual(32)
        expect(out.room).toMatch(/^[a-z0-9_-]+$/)
        // Straight back.
        expect(archDestinationRoom(out.room, to, from)!.room).toBe(home)
        // Round by a third world: the same room a friend reaches by crossing directly.
        for (const via of worlds) {
          if (via === from || via === to) continue
          const there = archDestinationRoom(home, from, via)!.room
          expect(archDestinationRoom(there, via, to)!.room).toBe(out.room)
        }
      }
    }
  })
  it('names the private home world\'s own seed on the way back, and no home from a public room', () => {
    const home = { recipe: 'alpine', seed: 424242 }
    const leaving = archHomeWorld('friday-night', home, null)
    expect(leaving).toEqual(home)
    const ice = archDestinationRoom('friday-night', 'alpine', 'ice')!.room
    const onIce = archHomeWorld(ice, { recipe: 'ice', seed: 7 }, leaving)
    expect(archDestinations('ice', onIce).find(d => d.recipe === 'alpine')!.seed).toBe(424242)
    // Kept across a further crossing.
    const desert = archDestinationRoom(ice, 'ice', 'desert')!.room
    expect(archHomeWorld(desert, { recipe: 'desert', seed: 9 }, onIce)).toEqual(home)
    // A home remembered from another group's kind is not this room's.
    expect(archHomeWorld(ice, { recipe: 'ice', seed: 7 }, { recipe: 'desert', seed: 5 })).toBeNull()
    for (const room of ['lobby', 'public-alpine', 'public-alpine#3']) {
      expect(archHomeWorld(room, home, leaving)).toBeNull()
    }
  })
  it('prepares and pictures the very ground the switch then builds', () => {
    // Otherwise the far arch is not where the opening showed it, and the heights paid for on the
    // way in are thrown away for a second build while the driver waits.
    const before = params.snapshot('world')
    try {
      const here = RECIPE_IDS.find(id => id !== 'alpine')!
      for (const destination of [...archDestinations(here), ...archDestinations('alpine')]) {
        const { spaceBases } = archWorldSettings(destination)
        // As `begin` in main.ts does it.
        applyPlanet(destination.recipe, destination.seed, { nameSeed: 0, source: 'preset', resetWorld: true, fresh: destination.recipe === 'alpine' })
        params.set(worldSpaceBases.def.id, spaceBases, 'preset')
        // The terrain finds prepared heights by this text, so the order of the keys counts too.
        expect(JSON.stringify(archWorldSettings(destination)), destination.recipe).toBe(JSON.stringify(currentTerrainSettings()))
      }
    } finally {
      params.applySnapshot(before, 'preset')
    }
  })
  it('takes a private home back to its own ground, not a public world\'s', () => {
    const home = { recipe: 'desert', seed: 424242, spaceBases: 0 }
    const kept = archHomeWorld(archDestinationRoom('friday-night', 'desert', 'ice')!.room, { recipe: 'ice', seed: 7, spaceBases: 2 }, home)
    expect(archWorldSettings(kept!).spaceBases).toBe(0)
  })
  it('leads nowhere for a world it does not know', () => {
    expect(archDestinationRoom('friday-night', 'alpine', 'nowhere')).toBeNull()
  })
})

describe('the sequence', () => {
  const DEST: ArchDestination = { recipe: 'ice', seed: 7 }
  const DYNAMIC = 0, HELD = 2

  /** A vehicle just in front of the opening, driving in, unless `start` says otherwise. */
  function rig(over: Partial<ArchTransitHooks> = {}, start: { pos: [number, number, number]; lin: [number, number, number] } = { pos: [1, 1, 0.2], lin: [0, 0, -24] }) {
    const state = {
      pos: new THREE.Vector3(...start.pos), rot: new THREE.Quaternion(), lin: new THREE.Vector3(...start.lin), ang: new THREE.Vector3(0, 0.3, 0),
      type: DYNAMIC, now: 0, teleports: 0, begun: 0, swapped: false, groundReady: false, roomReady: false, shut: [] as string[], padSeats: 0, arrived: 0,
      farArch: FAR as PortalPose | null,
    }
    const vehicle: TransitVehicle = {
      body: {
        translation: () => state.pos, rotation: () => state.rot, linvel: () => state.lin, angvel: () => state.ang,
        bodyType: () => state.type, setBodyType: (t) => { state.type = t },
      },
      bottomOffset: 0.9,
      teleportPose(p, r, l, a) { state.pos.copy(p); state.rot.copy(r); state.lin.copy(l); state.ang.copy(a); state.teleports++ },
    }
    const transit = new ArchTransit({
      now: () => state.now,
      vehicle: () => vehicle,
      nearArch: () => (state.swapped ? null : NEAR),
      destination: () => DEST,
      open: () => true,
      begin: () => { state.begun++; return true },
      groundReady: () => state.groundReady,
      roomReady: () => state.roomReady,
      arrivalSite: () => ({ pose: state.farArch, heightAt: flat(40) }),
      seatAtPad: () => { state.padSeats++ },
      onArrive: () => { state.arrived++ },
      onShut: (_d, reason) => { state.shut.push(reason) },
      heldBodyType: HELD,
      ...over,
    })
    /** One physics step: the body moves by its velocity unless it is held, then the arch looks. */
    const step = (dt = 1 / 60) => {
      if (state.type === DYNAMIC) state.pos.addScaledVector(state.lin, dt)
      state.now += dt * 1000
      transit.postPhysics()
      transit.update()
    }
    // The arch has seen the vehicle where it starts.
    transit.postPhysics()
    return { state, transit, step }
  }

  it('carries a vehicle that drives through to the far arch, moving, and lets go', () => {
    const { state, transit, step } = rig()
    step()
    step()
    expect(transit.arriving).toBe(true)
    expect(state.begun).toBe(1)
    expect(state.type).toBe(HELD)
    // The far ground is swapped in: the vehicle goes to the far arch, still held.
    state.swapped = true
    transit.onGround()
    expect(state.type).toBe(HELD)
    expect(state.lin.length()).toBe(0)
    state.groundReady = true
    state.roomReady = true
    step()
    expect(transit.arriving).toBe(false)
    expect(state.type).toBe(DYNAMIC)
    expect(state.arrived).toBe(1)
    expect(state.lin.length()).toBeCloseTo(24, 6)
    // Straight on through: in at the front of this arch, out at the back of that one.
    expect(state.lin.x * FAR.n[0] + state.lin.z * FAR.n[2]).toBeCloseTo(-24, 6)
    expect(state.pos.y).toBeGreaterThanOrEqual(40.9 - 1e-9)
    expect(transit.claimArrival()).toBe(true)
    expect(transit.claimArrival()).toBe(false)
    expect(transit.lastHold?.how).toBe('arch')
  })

  it('takes a driver who turns round and drives back in out of the first arch\'s front', () => {
    // Two worlds, one arch each: the one stood on is the near one, and a crossing changes places.
    let here: PortalPose = NEAR, there: PortalPose = FAR
    const { state, transit, step } = rig({
      nearArch: () => here,
      arrivalSite: () => ({ pose: here, heightAt: () => here.p[1] - ARCH_OPENING_HEIGHT / 2 }),
      begin: () => { [here, there] = [there, here]; return true },
      groundReady: () => true, roomReady: () => true,
    })
    const cross = () => {
      for (let i = 0; i < 30 && !transit.arriving; i++) step()
      expect(transit.arriving).toBe(true)
      transit.onGround()
      step()
      expect(transit.arriving).toBe(false)
    }
    const outOf = (arch: PortalPose) => state.lin.x * arch.n[0] + state.lin.z * arch.n[2]
    cross()
    expect(outOf(FAR)).toBeCloseTo(-24, 6)
    // It drives on past the cooldown, turns about on the spot and drives back at the opening.
    for (let t = 0; t < ARCH_COOLDOWN_MS + 200; t += 1000 / 60) step()
    expect(transit.arriving).toBe(false)
    state.lin.negate()
    for (let i = 0; i < 90 && !transit.arriving; i++) step()
    expect(transit.arriving).toBe(true)
    transit.onGround()
    step()
    expect(transit.arriving).toBe(false)
    // Out of the first arch's front, going back toward its landing, at the speed it brought.
    expect(outOf(NEAR)).toBeCloseTo(24, 6)
    expect(state.type).toBe(DYNAMIC)
  })

  it('leaves a vehicle alone when the far world cannot be reached', () => {
    for (const over of [{ open: () => false }, { begin: () => false }, { destination: () => null }] as Partial<ArchTransitHooks>[]) {
      const { state, transit, step } = rig(over)
      const before = state.lin.clone()
      for (let i = 0; i < 30; i++) step()
      expect(transit.arriving).toBe(false)
      expect(state.type).toBe(DYNAMIC)
      expect(state.teleports).toBe(0)
      expect(state.lin.equals(before)).toBe(true)
      // It drove on through the frame on its own world, and the arch said so once for the pass.
      expect(state.pos.z).toBeLessThan(-5)
      expect(state.shut.length).toBe(1)
      expect(transit.claimArrival()).toBe(false)
    }
  })

  it('never moves a vehicle that did not cross', () => {
    // Past a leg, driving away from either side, and parked in front.
    const starts: { pos: [number, number, number]; lin: [number, number, number] }[] = [
      { pos: [ARCH_OPENING_WIDTH / 2 + 1, 1, 0.2], lin: [0, 0, -24] },
      { pos: [1, 1, 0.2], lin: [0, 0, 24] },
      { pos: [1, 1, -0.2], lin: [0, 0, -24] },
      { pos: [1, 1, 3], lin: [0, 0, 0] },
    ]
    for (const start of starts) {
      const { state, transit, step } = rig({}, start)
      for (let i = 0; i < 20; i++) step()
      expect(transit.arriving).toBe(false)
      expect(state.teleports).toBe(0)
      expect(state.begun).toBe(0)
      expect(state.type).toBe(DYNAMIC)
      // A rebuild of the ground with nobody crossing places nothing.
      transit.onGround()
      expect(state.teleports).toBe(0)
    }
  })

  it('arrives without the far room when it does not answer', () => {
    const { state, transit, step } = rig()
    step(); step()
    state.swapped = true
    transit.onGround()
    state.groundReady = true
    for (let t = 0; t < ARCH_ROOM_WAIT_MS + 200 && transit.arriving; t += 1000 / 60) step()
    expect(transit.arriving).toBe(false)
    expect(state.type).toBe(DYNAMIC)
    expect(state.lin.length()).toBeCloseTo(24, 6)
  })

  it('holds the vehicle until the far world can be drawn, not only until its ground is built', () => {
    // Let go sooner, the driver sits in a frozen page while the new world's shaders are built.
    let drawn = false
    const { state, transit, step } = rig({ drawn: () => drawn })
    step(); step()
    state.swapped = true
    transit.onGround()
    state.groundReady = state.roomReady = true
    step()
    expect(transit.arriving).toBe(true)
    drawn = true
    step()
    expect(transit.arriving).toBe(false)
    expect(transit.lastHold?.how).toBe('arch')
  })

  it('seats at the pad, released, when the far world has no arch', () => {
    const { state, transit, step } = rig()
    state.farArch = null
    step(); step()
    state.swapped = true
    transit.onGround()
    state.groundReady = true
    state.roomReady = true
    step()
    expect(transit.arriving).toBe(false)
    expect(state.type).toBe(DYNAMIC)
    expect(state.padSeats).toBe(1)
    expect(transit.lastHold?.how).toBe('pad')
  })

  it('never holds a vehicle past the limit, whatever fails to happen', () => {
    for (const swapped of [false, true]) {
      const { state, transit, step } = rig()
      step(); step()
      expect(transit.arriving).toBe(true)
      if (swapped) { state.swapped = true; transit.onGround() }
      for (let t = 0; t < ARCH_HOLD_LIMIT_MS + 500 && transit.arriving; t += 100) step(0.1)
      expect(transit.arriving).toBe(false)
      expect(state.type).toBe(DYNAMIC)
      expect(transit.lastHold?.how).toBe('limit')
      expect(swapped ? state.arrived : state.padSeats).toBe(1)
    }
  })
})

describe('the far world\'s pipelines', () => {
  /** A renderer's backend that notes how each pipeline was asked for, and lets the test finish them. */
  function rig() {
    const scene = {}, opening = {}
    const calls: { waits: boolean }[] = []
    const finish: (() => void)[] = []
    const backend: HoldBackend = {
      device: {},
      createRenderPipeline(_drawn, promises) {
        calls.push({ waits: promises !== null })
        promises?.push(new Promise<void>(resolve => finish.push(resolve)))
      },
    }
    const before = backend.createRenderPipeline
    const hold = new HoldPipelines(backend, scene, object => object === opening)
    const ask = (object: object = {}, of: object = scene) => backend.createRenderPipeline({ object, scene: of }, null)
    return { scene, opening, calls, finish, backend, before, hold, ask }
  }

  it('are not reported built while one is still being made or asked for', async () => {
    const { hold, ask, finish } = rig()
    // Before the ground is finished quiet draws prove nothing.
    for (let i = 0; i < 5; i++) hold.beforeDraw(false)
    expect(hold.built).toBe(false)
    hold.beforeDraw(true)
    ask()
    for (let i = 0; i < 5; i++) hold.beforeDraw(true)
    expect(hold.built).toBe(false)
    finish.splice(0).forEach(done => done())
    await Promise.resolve(); await Promise.resolve()
    hold.beforeDraw(true)
    // The draw that shows it for the first time asks for one more.
    ask()
    finish.splice(0).forEach(done => done())
    await Promise.resolve(); await Promise.resolve()
    hold.beforeDraw(true)
    expect(hold.built).toBe(false)
    for (let i = 0; i < 3; i++) hold.beforeDraw(true)
    expect(hold.built).toBe(true)
  })

  it('wait for nothing the player must see at once, and leave the renderer as it was', () => {
    const { hold, ask, calls, opening, backend, before } = rig()
    ask()
    expect(calls.pop()!.waits).toBe(true)
    // The opening that covers the screen, a full-screen pass, and another scene's one-shot painting.
    ask(opening); ask({ isQuadMesh: true }); ask({}, {})
    expect(calls.map(c => c.waits)).toEqual([false, false, false])
    hold.stop()
    expect(backend.createRenderPipeline).toBe(before)
    ask()
    expect(calls.pop()!.waits).toBe(false)
  })
})

describe('the hour on the far side', () => {
  it('is the hour the driver then finds there, in a room nobody is in', () => {
    // Otherwise the opening shows daylight and the vehicle comes out at night.
    const before = params.snapshot('world')
    const now = 1_700_000_123
    try {
      for (const destination of [...archDestinations('ice'), ...archDestinations('alpine')]) {
        const hour = archHour(destination, now)
        applyPlanet(destination.recipe, destination.seed, { nameSeed: 0, source: 'preset', resetWorld: true, fresh: destination.recipe === 'alpine', timeOfDay: hour })
        expect(sunTimeOfDay.value, destination.recipe).toBeCloseTo(hour, 1)
        const sun = archSun(destination, hour, [300, 0, -200])
        expect(Math.hypot(...sun)).toBeCloseTo(1, 6)
      }
    } finally {
      params.applySnapshot(before, 'preset')
    }
  })
})
