/**
 * World arch crossing (#993): what must stay true of driving through it.
 *
 * A player would hit each of these as a bug: a vehicle that drives at the opening from either side
 * and is not taken, one taken for hitting the ring, one that comes out going back the way it came, an
 * arrival with a non-finite pose, a changed speed or a place under the far ground or in the ring, a vehicle
 * left held when the far world cannot be reached, a vehicle moved when it did not cross, one let go or put
 * on a pad because its driver paused or looked at another tab in the middle of a crossing, one let go
 * into a page still frozen on the new world's shaders or on ground a friend's room is about to change,
 * a picture left over the screen of a world that is gone, a rock that stops a driver before it is seen
 * or turns solid round them, one nobody can see where a room switched its arches off, a footing seen
 * through the ground it is sunk in, daylight in the opening and night behind it, a vehicle left inside the
 * stone when the ground under it is rebuilt, one drawn in the wrong order ever after, and a group of
 * friends sent to different rooms. Nothing here pins a tuned number.
 */
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  applyCarry, archDestinationRoom, archGroupRecipe, archHomeWorld, archRoomName, archReach, archSideOf, captureCarry, checkArchCrossing, inArchDoorway, secondsToArch,
} from '../../src/world/arch/archCrossing'
import { createWorldEntry, seatAfterRebuild } from '../../src/core/worldEntry'
import { RoomBuild } from '../../src/build/roomBuild'
import { archHour, archSun } from '../../src/world/arch/archClock'
import { archWorldSettings } from '../../src/world/arch/archGround'
import { buildArchShape } from '../../src/world/arch/archShapes'
import { seatOnStone } from '../../src/world/arch/archStanding'
import { ARCH_COOLDOWN_MS, ARCH_GAP_MS, ARCH_HOLD_LIMIT_MS, ARCH_ROOM_WAIT_MS, ArchTransit, type ArchTransitHooks, type TransitVehicle, withoutVeil } from '../../src/world/arch/archTransit'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, archFacePose, type ArchLook, ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, ARCH_RING_CENTRE, ARCH_RING_RADIUS, ARCH_SILL_HALF_WIDTH, type ArchDestination, archRingGap, type PortalPose } from '../../src/world/arch/contract'
import { DrawnOver } from '../../src/world/arch/drawnOver'
import { ARCH_SHEET_ORDER, ARCH_SHEET_WIPE_ORDER } from '../../src/world/arch/FarView'
import { HeldScene } from '../../src/world/arch/heldScene'
import { overDeck } from '../../src/world/arch/ringOver'
import { type HoldBackend, HoldPipelines } from '../../src/world/arch/holdPipelines'
import { archDestinations } from '../../src/world/arch/params'
import { type PassingVehicle, UnseenCars } from '../../src/world/arch/unseenCars'
import { UnseenSolids } from '../../src/world/arch/unseenSolids'
import { WorldArch } from '../../src/world/arch/WorldArch'
import { type ParkableVehicle, RemoteArrivals } from '../../src/net/arrivals'
import { createWorld, GROUP_ALL, GROUP_TERRAIN, GROUP_VEHICLE, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { worldSpaceBases } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { applyPlanet } from '../../src/world/planets'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import { worldArches } from '../../src/world/terrain/archLayout'
import { adoptRealHoleState } from '../../src/world/terrain/caves/realHoles'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { NaturalArches } from '../../src/world/terrain/NaturalArches'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { AcrossSurface } from '../../src/world/water/acrossSurface'
import { attachWaterHalf } from '../../src/world/water/sideOfSurface'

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
  it('takes one at the edge of the deck, riding up the foot of the ring', () => {
    // The ring rises to the side like the foot of a half pipe: wheels on it, the vehicle is through.
    for (const side of [1, -1]) {
      const out = Math.asin(ARCH_SILL_HALF_WIDTH / ARCH_RING_RADIUS), rides = ARCH_RING_RADIUS - 0.65
      const x = side * Math.sin(out) * rides, y = ARCH_RING_CENTRE - Math.cos(out) * rides
      expect(checkArchCrossing(NEAR, { x, y, z: 0.2 }, { x, y, z: -0.2 }, inward)).toBe(true)
    }
  })
  it('does not take one where the ring stands, all the way round, nor one outside it', () => {
    for (let i = 0; i < 24; i++) for (const r of [ARCH_RING_RADIUS, ARCH_RING_RADIUS + 1.5, ARCH_RING_RADIUS + 5]) {
      const a = (i / 24) * Math.PI * 2, x = Math.sin(a) * r, y = ARCH_RING_CENTRE + Math.cos(a) * r
      expect(checkArchCrossing(NEAR, { x, y, z: 0.2 }, { x, y, z: -0.2 }, inward), `${x}, ${y}`).toBe(false)
      expect(inArchDoorway(NEAR, { x: x * 1.01, y: ARCH_RING_CENTRE + (y - ARCH_RING_CENTRE) * 1.01, z: 1 })).toBe(false)
    }
    // Beside the ring at the height of the deck: within its widest width, and not through it.
    const x = ARCH_SILL_HALF_WIDTH + 1.5
    expect(x).toBeLessThan(ARCH_OPENING_WIDTH / 2)
    expect(checkArchCrossing(NEAR, { x, y: 0.7, z: 0.2 }, { x, y: 0.7, z: -0.2 }, inward)).toBe(false)
    expect(inArchDoorway(NEAR, { x, y: 0.7, z: 1 })).toBe(false)
  })
  it('does not take one under the deck', () => {
    expect(checkArchCrossing(NEAR, { x: 0, y: -2, z: 0.2 }, { x: 0, y: -2, z: -0.2 }, inward)).toBe(false)
  })
  it('takes a vehicle in its ball down the middle and not one whose ball is in the ring', () => {
    // The ball round a jet: its centre rides at its radius.
    const radius = 6, reach = archReach(radius)
    expect(reach).toBeGreaterThan(0)
    expect(archReach(0.9)).toBe(0)
    expect(checkArchCrossing(NEAR, { x: 0, y: radius, z: 0.2 }, { x: 0, y: radius, z: -0.2 }, inward, reach)).toBe(true)
    // A bare body centre passes this far off the line. The ball does not: its side is in the stone.
    const x = ARCH_RING_RADIUS - 2.5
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
  it('is seen coming from either side, and not by one that drives past, stands or leaves', () => {
    for (const from of [1, -1]) {
      const at = { x: 1, y: 3, z: 40 * from }, soon = secondsToArch(NEAR, at, { x: 0, y: -1, z: -20 * from })
      expect(soon).toBeCloseTo(2, 6)
      expect(secondsToArch(NEAR, at, { x: 0, y: 0, z: 20 * from })).toBeNull()
      expect(secondsToArch(NEAR, at, { x: 0, y: 0, z: 0 })).toBeNull()
      expect(secondsToArch(NEAR, at, { x: 30, y: 0, z: -20 * from })).toBeNull()
    }
  })
  it('never answers from a non-finite position', () => {
    expect(secondsToArch(NEAR, { x: NaN, y: 1, z: 0.2 }, inward)).toBeNull()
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
    it(`arrives above the far ground and inside the ring (${i})`, () => {
      const out = applyCarry(FAR, captureCarry(NEAR, body)!, 0.9, flat(40))!
      expect(out.pos.y).toBeGreaterThanOrEqual(40 + 0.9 - 1e-9)
      const dx = out.pos.x - FAR.p[0], dz = out.pos.z - FAR.p[2]
      const along = dx * FAR.n[0] + dz * FAR.n[2]
      const across = Math.hypot(dx - along * FAR.n[0], dz - along * FAR.n[2])
      expect(archRingGap(across, out.pos.y - FAR.p[1])).toBeGreaterThan(0)
      expect(along).toBeGreaterThanOrEqual(-1e-9)
    })
  }
  it('moves one that is too near the ring in along the deck, and leaves its wheels on it', () => {
    // Put in the stone it would be thrown out of it, and lifted toward the middle it would drop.
    const rest = 0.9
    for (const side of [1, -1]) {
      const body = { ...bodies[0], pos: { x: side * (ARCH_SILL_HALF_WIDTH + 3), y: rest, z: -0.1 } }
      const out = applyCarry(FAR, captureCarry(NEAR, body)!, rest, flat(20))!
      expect(out.pos.y).toBeCloseTo(40 + rest, 6)
      const dx = out.pos.x - FAR.p[0], dz = out.pos.z - FAR.p[2], along = dx * FAR.n[0] + dz * FAR.n[2]
      const across = Math.hypot(dx - along * FAR.n[0], dz - along * FAR.n[2])
      expect(archRingGap(across, out.pos.y - FAR.p[1])).toBeGreaterThan(0)
    }
  })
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
    const tropic = archDestinationRoom('friday-night', 'alpine', 'archipelago')!.room
    const onTropic = archHomeWorld(tropic, { recipe: 'archipelago', seed: 7 }, leaving)
    expect(archDestinations('archipelago', onTropic).find(d => d.recipe === 'alpine')!.seed).toBe(424242)
    // Kept across a further crossing.
    const desert = archDestinationRoom(tropic, 'archipelago', 'desert')!.room
    expect(archHomeWorld(desert, { recipe: 'desert', seed: 9 }, onTropic)).toEqual(home)
    // A home remembered from another group's kind is not this room's.
    expect(archHomeWorld(tropic, { recipe: 'archipelago', seed: 7 }, { recipe: 'desert', seed: 5 })).toBeNull()
    for (const room of ['lobby', 'public-alpine', 'public-alpine#3']) {
      expect(archHomeWorld(room, home, leaving)).toBeNull()
    }
  })
  it('shows a guest the same private exits as the host before the first welcome', () => {
    const home = { recipe: 'obsidian', seed: 42 }
    const link = archDestinationRoom('friends', home.recipe, 'desert')!.room
    const guest = archRoomName(undefined, undefined, link)
    expect(archDestinations('desert', null, archGroupRecipe(guest)).map(d => d.recipe))
      .toEqual(archDestinations('desert', home).map(d => d.recipe))
  })

  it('keeps a private Obsidian home in its own place for the whole group, without lending its seed to Fire', () => {
    const home = { recipe: 'obsidian', seed: 42, nameSeed: 99 }
    for (const side of [0, 1]) {
      let here = home.recipe, room = 'friends'
      const lap = ['desert', 'ares', 'swamp', 'archipelago', 'alpine', 'moon', 'ice', 'volcanic']
      for (const recipe of [...(side ? lap.reverse() : lap), home.recipe]) {
        const next = archDestinations(here, home)[side]
        expect(next.recipe).toBe(recipe)
        if (room !== 'friends') expect(archDestinations(here, null, archGroupRecipe(room))[side].recipe).toBe(recipe)
        if (recipe === 'volcanic') expect(next).toEqual(archDestinations('ice')[0])
        if (recipe === home.recipe) expect(next).toEqual(home)
        room = archDestinationRoom(room, here, next.recipe)!.room
        here = next.recipe
      }
      expect(room).toBe('friends')
    }
  })

  it('prepares and pictures the very ground the switch then builds', () => {
    // Otherwise the far arch is not where the opening showed it, and the heights paid for on the
    // way in are thrown away for a second build while the driver waits.
    const before = params.snapshot('world')
    try {
      for (const destination of archDestinations(null)) {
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
    const home = { recipe: 'desert', seed: 424242, nameSeed: 909, spaceBases: 0 }
    const kept = archHomeWorld<ArchDestination>(archDestinationRoom('friday-night', 'desert', 'ares')!.room, { recipe: 'ares', seed: 7, spaceBases: 2 }, home)
    const back = archDestinations('ares', kept).find(d => d.recipe === home.recipe)!
    expect(back).toEqual(home)
    expect(archWorldSettings(back).spaceBases).toBe(0)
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
      type: DYNAMIC, now: 0, teleports: 0, begun: 0, swapped: false, groundReady: false, roomReady: false, shut: [] as string[], padSeats: 0, carried: 0,
      // A camera ten metres behind the vehicle and three over it, and whether it stands with it.
      camera: new THREE.Matrix4().makeTranslation(start.pos[0], start.pos[1] + 3, start.pos[2] + 10), cameraHeld: false, exit: null as PortalPose | null,
      farArch: FAR as PortalPose | null, veiled: false,
    }
    const vehicle: TransitVehicle = {
      body: {
        translation: () => state.pos, rotation: () => state.rot, linvel: () => state.lin, angvel: () => state.ang,
        setLinvel: (v) => { state.lin.set(v.x, v.y, v.z) }, setAngvel: (v) => { state.ang.set(v.x, v.y, v.z) },
        bodyType: () => state.type, setBodyType: (t) => { state.type = t },
      },
      bottomOffset: 0.9,
      carryThrough(turn) {
        const rot = new THREE.Quaternion().setFromRotationMatrix(turn)
        state.pos.applyMatrix4(turn); state.rot.premultiply(rot); state.lin.applyQuaternion(rot); state.ang.applyQuaternion(rot); state.teleports++
      },
    }
    const transit = new ArchTransit({
      now: () => state.now,
      vehicle: () => (state.veiled ? undefined : vehicle),
      nearArch: () => (state.swapped ? null : NEAR),
      destination: () => DEST,
      open: () => true,
      begin: () => { state.begun++; return true },
      groundReady: () => state.groundReady,
      roomReady: () => state.roomReady,
      arrivalSite: () => ({ pose: state.farArch, heightAt: flat(40) }),
      seatAtPad: () => { state.padSeats++ },
      holdCamera: on => { state.cameraHeld = on },
      onCarry: (turn, exit) => { state.camera.premultiply(turn); state.exit = exit; state.carried++ },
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

  it('reserves no seats on ten circles, and drops a real approach without reserving again within its lease', () => {
    let opened = 0, active = 0
    const { state, transit } = rig({
      warmRoom: () => { opened++; active++; return true },
      dropRoom: () => { active-- },
    }, { pos: [0, 1, 25], lin: [40, 0, 0] })
    for (let i = 1; i <= 1000; i++) {
      const a = i * Math.PI / 50
      state.pos.set(25 * Math.sin(a), 1, 25 * Math.cos(a))
      state.lin.set(40 * Math.cos(a), 0, -40 * Math.sin(a))
      state.now += 40
      transit.postPhysics()
    }
    expect(opened).toBe(0)
    state.lin.set(0, 0, -12)
    transit.postPhysics()
    expect(active).toBe(1)
    state.lin.negate()
    state.now += 1500
    transit.postPhysics()
    expect(active).toBe(0)
    state.lin.negate()
    transit.postPhysics()
    expect(opened).toBe(1)
    state.now += 10_000
    transit.postPhysics()
    expect(active).toBe(1)
    state.pos.z = 200
    transit.postPhysics()
    expect(active).toBe(0)
  })

  it('fills the camera with the world the vehicle enters, even from the opposite side', () => {
    const sides = archDestinations('alpine')
    for (const sign of [1, -1]) {
      const seen: string[] = []
      const r = rig({
        destination: front => sides[front ? 0 : 1],
        begin: d => { seen.push(d.recipe); return true },
        fillView: (on, d, front) => { if (on) seen.push(d.recipe, sides[front ? 0 : 1].recipe) },
      }, { pos: [1, 1, sign * 0.2], lin: [0, 0, -24 * sign] })
      r.state.camera.makeTranslation(1, 4, -10 * sign)
      r.step()
      expect(seen).toEqual(Array(3).fill(sign > 0 ? 'moon' : 'archipelago'))
    }
  })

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
    expect(state.lin.length()).toBeCloseTo(24, 6)
    // Straight on through: in at the front of this arch, out at the back of that one.
    expect(state.lin.x * FAR.n[0] + state.lin.z * FAR.n[2]).toBeCloseTo(-24, 6)
    expect(state.pos.y).toBeGreaterThanOrEqual(40.9 - 1e-9)
    expect(transit.claimArrival()).toBe(true)
    expect(transit.claimArrival()).toBe(false)
    expect(transit.lastHold?.how).toBe('arch')
  })

  it('moves the camera with the vehicle, so nothing changes place on screen', () => {
    const { state, transit, step } = rig()
    /** The camera as the vehicle sees it. */
    const seen = () => new THREE.Matrix4().compose(state.pos, state.rot, new THREE.Vector3(1, 1, 1)).invert().multiply(state.camera)
    step(); step()
    expect(transit.arriving && state.cameraHeld).toBe(true)
    const before = seen()
    state.swapped = true
    transit.onGround()
    // An occupied room may answer with a world of its own, whose arch stands elsewhere.
    state.farArch = NEAR
    transit.onGround()
    state.farArch = FAR
    transit.onGround()
    state.groundReady = state.roomReady = true
    step()
    expect(transit.arriving || state.cameraHeld).toBe(false)
    seen().elements.forEach((v, i) => expect(v).toBeCloseTo(before.elements[i], 6))
    // The vehicle is past the plane it is said to have come out of, and going away from it.
    const { p, n } = state.exit!
    expect((state.pos.x - p[0]) * n[0] + (state.pos.z - p[2]) * n[2]).toBeGreaterThanOrEqual(0)
    expect(state.lin.x * n[0] + state.lin.z * n[2]).toBeCloseTo(24, 6)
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
    // Past the ring, driving away from either side, and parked in front.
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

  function welcomed(world: string | null) {
    const room = new RoomBuild()
    room.onWelcome(true, world, { send() {}, builder: () => 1, me: () => 2 })
    const part = (h: string) => room.onPart({ h, w: world, rev: 1, i: 0, n: 1, d: [], ns: [], as: [] })
    if (world) { part('s'); part('r'); part('c') }
    return { room, last: () => part('p') }
  }

  function arrive(roomBuild: RoomBuild, drawn: boolean) {
    const r = rig({
      roomBuild, roomReady: () => true, drawn: () => drawn,
      canDriveOn: () => true, asPictured: () => true, asksRoom: () => false,
    })
    r.step(); r.step()
    r.state.swapped = true
    r.transit.onGround()
    r.state.groundReady = true
    r.step()
    return r
  }

  it.each([true, false])('waits for the last part of a welcomed build before release, drawn %s', drawn => {
    const { room, last } = welcomed('ice:7:3')
    const { transit, state, step } = arrive(room, drawn)
    expect(transit.arriving).toBe(true)
    expect(state.type).toBe(HELD)
    last()
    step()
    expect(state.type).toBe(DYNAMIC)
    expect(transit.drivingOn).toBe(!drawn)
    expect(arrive(welcomed(null).room, drawn).state.type).toBe(DYNAMIC)
  })

  function runFrames(step: (seconds: number) => void, ms: number) {
    for (; ms > 0; ms -= 100) step(Math.min(100, ms) / 1000)
  }

  it('counts nothing for a pause while awaiting the build and at most one second for a stall', () => {
    for (const paused of [true, false]) {
      const { transit, step } = arrive(welcomed('ice:7:3').room, true)
      if (paused) transit.pauseClock()
      step(30)
      expect(transit.arriving).toBe(true)
      const charged = paused ? 0 : ARCH_GAP_MS
      runFrames(step, ARCH_ROOM_WAIT_MS - charged - 1)
      expect(transit.arriving).toBe(true)
      step(0.002)
      expect(transit.lastHold?.how).toBe('arch')
    }
  })

  it('bounds a missing build by the room wait and the total hold', () => {
    const complete = arrive(welcomed('ice:7:3').room, true)
    runFrames(complete.step, ARCH_ROOM_WAIT_MS - 1)
    expect(complete.transit.arriving).toBe(true)
    complete.step(0.002)
    expect(complete.state.type).toBe(DYNAMIC)
    const covered = arrive(welcomed('ice:7:3').room, false)
    runFrames(covered.step, ARCH_HOLD_LIMIT_MS)
    expect(covered.transit.lastHold?.how).toBe('limit')
    expect(covered.state.type).toBe(DYNAMIC)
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

  it('takes a setting of the far room that needs other shaders inside the hold, with no veil over the picture, and waits for them', () => {
    const veiled: string[] = [], taken: string[] = []
    const quality = { preparePostChange: (label: string, _apply: () => void): void => { veiled.push(label) } }
    const set = (label: string) => quality.preparePostChange(label, () => { taken.push(label) })
    const hold = new HoldPipelines({ device: {}, createRenderPipeline() {} }, {}, () => false)
    const { state, transit, step } = rig({ begin: () => { set('the near room\'s, back at rest'); return true }, drawn: () => hold.built })
    withoutVeil(quality, () => transit.changingWorlds, () => hold.again())
    const frame = () => { hold.beforeDraw(state.groundReady); step() }
    set('in play')
    step()
    state.swapped = true; transit.onGround(); state.groundReady = true
    for (let i = 0; i < 5; i++) frame()
    expect([hold.built, transit.arriving]).toEqual([true, true])
    // The room answers as the last of its world is drawn. What it changes has not been drawn yet.
    set('the far room\'s'); state.roomReady = true
    step()
    expect(transit.arriving).toBe(true)
    for (let i = 0; i < 5; i++) frame()
    expect(transit.arriving).toBe(false)
    expect(taken).toEqual(['the near room\'s, back at rest', 'the far room\'s'])
    set('in play again')
    expect(veiled).toEqual(['in play', 'in play again'])
  })

  it('goes on when such a setting fails half way, and still waits for what was made of it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let again = 0
    const quality = { preparePostChange: (_label: string, _apply: () => void): void => {} }
    withoutVeil(quality, () => true, () => { again++ })
    expect(() => quality.preparePostChange('the far room\'s', () => { throw new Error('half made') })).not.toThrow()
    expect([again, warn.mock.calls.length]).toEqual([1, 1])
    warn.mockRestore()
  })

  it('takes nobody who rolls through under a settings veil, nor late as it lifts, and takes the next drive', () => {
    const { state, transit, step } = rig()
    state.veiled = true
    for (let i = 0; i < 4; i++) step()
    expect(state.pos.z).toBeLessThan(-1)
    state.veiled = false
    for (let i = 0; i < 4; i++) step()
    expect([state.begun, transit.changingWorlds, state.type, state.lin.z]).toEqual([0, false, DYNAMIC, -24])
    // Back the way it came.
    state.lin.z = 24
    for (let i = 0; i < 12 && !state.begun; i++) step()
    expect([state.begun, transit.arriving]).toEqual([1, true])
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
    expect(state.cameraHeld).toBe(false)
    expect(transit.lastHold?.how).toBe('pad')
  })

  it('does not start a second arrival when the ground comes after the hold limit', () => {
    let world = 'near', room = 'away'
    const entered = createWorldEntry(() => world)
    const { state, transit, step } = rig({
      begin: () => { room = 'home'; world = 'far'; return true },
      room: () => room, identity: () => world,
    })
    step(); step()
    runFrames(step, ARCH_HOLD_LIMIT_MS + 100)
    expect(state.type).toBe(DYNAMIC)
    expect(state.padSeats).toBe(1)
    step(0.1)
    // A fresh entry here would reset the moving vehicle and place it on the new pad.
    expect(entered(transit.roomGround())).toBe(false)
    world = 'the name in the late welcome'
    transit.welcome()
    expect(entered(transit.releasedHere)).toBe(false)
    expect(transit.roomGround()).toBe(true)
    expect(transit.claimArrival()).toBe(true)
    world = 'the host takes everyone to another planet'
    expect(entered(transit.releasedHere)).toBe(true)
    room = 'elsewhere'
    expect(transit.releasedHere).toBe(false)
    room = 'home'
    transit.cancel()
    world = 'a deliberate pick'
    expect(entered(transit.releasedHere)).toBe(true)
  })

  it('keeps driving when a late public welcome replaces the pictured planet after the room wait', () => {
    let planet = 'ice|preview'
    const entered = createWorldEntry(() => planet)
    const { state, transit, step } = rig({ room: () => 'public-ice', identity: () => planet })
    step(); step()
    state.swapped = state.groundReady = true
    transit.onGround()
    runFrames(step, ARCH_ROOM_WAIT_MS + 200)
    expect(transit.arriving).toBe(false)
    step(0.2)
    const at = state.pos.clone(), speed = state.lin.clone()
    state.roomReady = true
    expect(transit.claimArrival()).toBe(true)
    planet = 'ice|another name and seed'
    state.groundReady = false
    transit.welcome()
    const vehicle = {
      zorb: { active: false }, restHeight: () => 1,
      body: { translation: () => state.pos, rotation: () => state.rot },
      liftBy: (rise: number) => { state.pos.y += rise },
    } as unknown as Parameters<typeof seatAfterRebuild>[0]
    const terrain = { heightAt: flat(at.y + 2), spawnPoint: () => { throw Error('second arrival') } }
    seatAfterRebuild(vehicle, terrain, entered(transit.releasedHere), 0)
    expect(state.pos.y).toBeGreaterThan(at.y + 2)
    expect([state.pos.x, state.pos.z, state.lin]).toEqual([at.x, at.z, speed])
  })

  it('keeps driving through a dig after the late welcome only renamed the planet', () => {
    let planet = 'ice|old name'
    const local = createWorldEntry(() => planet), network = createWorldEntry(() => planet)
    const { state, transit, step } = rig({ room: () => 'home', identity: () => planet })
    step(); step()
    state.swapped = state.groundReady = true
    transit.onGround()
    runFrames(step, ARCH_ROOM_WAIT_MS + 200)
    expect(transit.arriving).toBe(false)
    planet = 'ice|new name'
    transit.welcome(local, network)
    expect(transit.releasedHere).toBe(false)
    // The next shovel stroke is the first time either listener sees the ground again.
    expect(local(transit.releasedHere)).toBe(false)
    expect(network(transit.roomGround())).toBe(false)
    planet = 'fire'
    expect(local()).toBe(true)
    expect(network()).toBe(true)
  })

  it('goes to the pad when the host changes planets after the first welcome', () => {
    for (const matched of [false, true]) {
      let planet = 'ice'
      const local = createWorldEntry(() => planet), network = createWorldEntry(() => planet)
      const { state, transit, step } = rig({ room: () => 'home', identity: () => planet })
      step(); step()
      state.swapped = state.groundReady = true
      transit.onGround()
      runFrames(step, ARCH_ROOM_WAIT_MS + 200)
      expect(transit.arriving).toBe(false)
      state.groundReady = matched
      if (!matched) planet = 'home'
      transit.welcome(local, network)
      expect(transit.releasedHere).toBe(!matched)
      // A host choice can also supersede a welcome whose ground is still being made.
      planet = 'fire'
      const pad = new THREE.Vector3(120, 41, 230)
      const vehicle = { restHeight: () => 1, teleport: (p: THREE.Vector3) => state.pos.copy(p) } as unknown as Parameters<typeof seatAfterRebuild>[0]
      seatAfterRebuild(vehicle, { heightAt: flat(40), spawnPoint: () => ({ position: pad, heading: 0 }) }, local(transit.releasedHere), 0)
      expect(state.pos).toEqual(pad)
      expect(network(transit.roomGround())).toBe(true)
    }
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
      expect(state.cameraHeld).toBe(false)
      expect(state.padSeats).toBe(swapped ? 0 : 1)
      if (swapped) expect(state.lin.length()).toBeCloseTo(24, 6)
    }
  })

  it('goes on holding after a pause or a hidden page, for as long as was left, and neither lets go nor seats at the pad', () => {
    const { state, transit, step } = rig()
    step(); step()
    // Away before the far ground is there and again while its room has yet to answer.
    transit.pauseClock()
    state.now += ARCH_HOLD_LIMIT_MS * 2.5
    step()
    expect([transit.arriving, state.type, state.padSeats]).toEqual([true, HELD, 0])
    state.swapped = true
    transit.onGround()
    state.groundReady = true
    step()
    transit.pauseClock()
    state.now += ARCH_HOLD_LIMIT_MS * 2.5
    step()
    expect([transit.arriving, state.type, state.padSeats]).toEqual([true, HELD, 0])
    // Back for good, a room that stays silent is waited for no longer than ever.
    for (let t = 0; t < ARCH_ROOM_WAIT_MS + 200 && transit.arriving; t += 1000 / 60) step()
    expect([transit.arriving, transit.lastHold?.how]).toEqual([false, 'arch'])
    // And a hold in which nothing comes ends at its limit, counted in time with frames.
    const other = rig()
    other.step(); other.step()
    other.transit.pauseClock()
    other.state.now += ARCH_HOLD_LIMIT_MS * 2.5
    for (let t = 0; t < ARCH_HOLD_LIMIT_MS + 500 && other.transit.arriving; t += 100) other.step(0.1)
    expect([other.transit.arriving, other.transit.lastHold?.how, other.state.padSeats]).toEqual([false, 'limit', 1])
  })

  describe('with a picture that can follow the driver', () => {
    /**
     * A crossing with the far ground just swapped in and nothing else done. `asked`: wait for welcome.
     * Omit it for the game's default. `pictured`: the ground that stands is the one in the picture.
     */
    function crossed(asked?: boolean) {
      const seen = { pictured: true, drawn: false, picture: [] as string[], arch: NEAR }
      const r = rig({
        nearArch: () => seen.arch,
        canDriveOn: () => true, asPictured: () => seen.pictured, ...(asked === undefined ? {} : { asksRoom: () => asked }), drawn: () => seen.drawn,
        driveOn: () => { seen.picture.push('follows') },
        fillView: (on, _d, _front, atOnce) => { seen.picture.push(on ? 'over the screen' : atOnce ? 'dropped' : 'dissolves') },
      })
      r.step(); r.step()
      seen.arch = FAR
      r.transit.onGround()
      const run = (ms: number, until = () => false) => { for (let t = 0; t < ms && !until(); t += 1000 / 60) r.step() }
      const free = () => r.state.type === DYNAMIC && !r.state.cameraHeld && Math.abs(r.state.lin.length() - 24) < 1e-6
      return { ...r, seen, run, free }
    }

    it('lets the driver go on the far ground, and shows the world once it can be drawn', () => {
      const { state, transit, step, seen, run, free } = crossed(false)
      step()
      expect(free() && !transit.arriving && transit.drivingOn).toBe(true)
      expect(transit.claimArrival()).toBe(true)
      const from = state.pos.clone(), moves = state.teleports
      run(3000)
      // It drives on, and nothing but its own speed moves it.
      expect(state.pos.distanceTo(from)).toBeGreaterThan(60)
      expect(state.teleports).toBe(moves)
      expect(seen.picture).toEqual(['over the screen', 'follows'])
      state.groundReady = seen.drawn = true
      step()
      expect(transit.drivingOn).toBe(false)
      expect(seen.picture).toEqual(['over the screen', 'follows', 'dissolves'])
      expect(transit.lastHold!.released).toBeLessThan(100)
      expect(transit.lastHold!.drove!.shown).toBeGreaterThan(3000)
    })

    it('does not carry a driver again who turns back into the ring before its world is shown', () => {
      const { state, transit, step, run } = crossed(false)
      step()
      run(200)
      state.lin.negate()
      run(1500)
      expect(transit.drivingOn).toBe(true)
      expect(state.begun).toBe(1)
      expect(state.lin.length()).toBeCloseTo(24, 6)
    })

    it('shows whatever there is of a world that is never finished, at the limit', () => {
      const { transit, step, seen, run } = crossed(false)
      step()
      run(ARCH_HOLD_LIMIT_MS + 500, () => !transit.drivingOn)
      expect(transit.drivingOn).toBe(false)
      expect(seen.picture.at(-1)).toBe('dissolves')
    })

    it('waits for a private room to say its world is the one in the picture', () => {
      const { state, transit, seen, step, run, free } = crossed(true)
      run(500)
      expect(transit.arriving).toBe(true)
      state.roomReady = true
      step()
      expect(free() && transit.drivingOn).toBe(true)
      expect(seen.picture.at(-1)).toBe('follows')
    })

    /**
     * A friend there has moved the sea or changed the ground, and the ring with it. Let go on the ground
     * in the picture, the driver would have it change under them a moment later.
     */
    it('holds the driver while welcome replaces a stale picture and lets them out of the room\'s own ring', () => {
      const { state, transit, seen, step, run, free } = crossed()
      const theirs: PortalPose = { p: [-300, 40 + ARCH_OPENING_HEIGHT / 2, 120], n: [0, 0, -1], up: [0, 1, 0] }
      run(300)
      // The room answers, and its world is not the one in the picture: that ground is asked for.
      state.roomReady = true
      seen.pictured = false
      run(600)
      expect(transit.arriving && state.type === HELD).toBe(true)
      state.farArch = theirs
      transit.onGround()
      run(600)
      expect(transit.arriving && state.type === HELD).toBe(true)
      state.groundReady = seen.drawn = true
      step()
      expect(free() && !transit.arriving && !transit.drivingOn).toBe(true)
      expect(transit.lastHold!.swaps).toBe(2)
      // Out of the back of that ring, never shown the picture of another ground while driving.
      expect(Math.hypot(state.pos.x - theirs.p[0], state.pos.z - theirs.p[2])).toBeLessThan(ARCH_RING_RADIUS)
      expect(state.lin.z).toBeCloseTo(24, 6)
      expect(seen.picture).toEqual(['over the screen', 'dissolves'])
    })

    /**
     * The room is silent for 2.5 s, so the driver goes on alone, and then it answers with another ground.
     * The picture is of a world that is gone, and the driver sits where the shell seats them.
     */
    it('drops the picture at once when the answer comes late and changes the ground under a driver', () => {
      const { state, transit, seen, step, run, free } = crossed(true)
      run(ARCH_ROOM_WAIT_MS - 200)
      expect(transit.arriving).toBe(true)
      run(400)
      expect(free() && transit.drivingOn).toBe(true)
      run(500)
      const at = state.pos.clone(), moves = state.teleports
      state.roomReady = true
      seen.pictured = false
      transit.onReplaced()
      expect(seen.picture.at(-1)).toBe('dropped')
      expect(transit.drivingOn || transit.arriving).toBe(false)
      // The crossing moves nobody then, neither now nor when the net client asks where they came in.
      step()
      expect(state.teleports).toBe(moves)
      expect(state.pos.distanceTo(at)).toBeLessThan(1)
      expect(transit.claimArrival()).toBe(true)
      expect(transit.lastHold!.drove!.replaced).toBe(true)
      // Said once: later changes of that ground are no longer the crossing's.
      transit.onReplaced()
      expect(seen.picture.filter(p => p === 'dropped')).toHaveLength(1)
    })
  })

  it('is over once its driver leaves, so the next world places them like any arrival, though the far room never answered', () => {
    for (const leaves of ['while it is held', 'long after']) {
      const { state, transit, step } = rig()
      step(); step()
      expect(transit.arriving).toBe(true)
      if (leaves === 'long after') {
        state.swapped = true
        transit.onGround()
        state.groundReady = true
        for (let t = 0; t < ARCH_ROOM_WAIT_MS + 100; t += 1000 / 60) step()
        expect(transit.arriving).toBe(false)
      }
      transit.cancel()
      expect(transit.arriving || state.cameraHeld).toBe(false)
      expect(state.type).toBe(DYNAMIC)
      expect(transit.claimArrival()).toBe(false)
    }
  })

  it('gives the camera and the view back when the held vehicle is swapped for another', () => {
    const { state, transit, step } = rig()
    let valid = true, filled = false
    const hooks = (transit as unknown as { hooks: ArchTransitHooks }).hooks
    hooks.vehicle()!.body.isValid = () => valid
    hooks.fillView = on => { filled = on }
    step(); step()
    expect(state.cameraHeld && filled).toBe(true)
    valid = false
    transit.update()
    expect(transit.arriving || state.cameraHeld || filled).toBe(false)
  })
})

describe('what the picture over the screen does not show', () => {
  /** Solid stone, and a rock made of its surface alone, in which a ball at the middle touches nothing. */
  it.each(['solid', 'hollow'])('stops nobody until it is shown, and never turns solid round a driver (%s)', async kind => {
    await initPhysics()
    const world = createWorld(0), unseen = new UnseenSolids(world)
    const box = () => RAPIER.ColliderDesc.cuboid(2, 2, 2)
    const corners = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [i & 1, i >> 1 & 1, i >> 2].map(v => v * 4 - 2)))
    const faces = Uint32Array.from([0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 3, 7, 1, 7, 5])
    const rock = (x: number, shape = box()) => world.createCollider(shape.setTranslation(x, 0, 0.3))
    const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setLinvel(20, 0, 0).setCanSleep(false))
    world.createCollider(RAPIER.ColliderDesc.ball(0.8).setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)), car)
    const drive = (to: number) => { for (let i = 0; i < 1000 && car.translation().x < to; i++) world.step() }

    // The old world: a rock, and a plant on its hinge. Then the ground changes.
    const old = rock(8), hinge = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(13, 0, 0))
    world.createCollider(RAPIER.ColliderDesc.capsule(1, 0.5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), hinge)
    unseen.sleepAll()
    const tree = world.createCollider(RAPIER.ColliderDesc.ball(1).setTranslation(10, 0, 9))
    let round: RAPIER.Collider | undefined
    unseen.during(() => { round = rock(20, kind === 'solid' ? box() : RAPIER.ColliderDesc.trimesh(corners, faces)); rock(40) })
    expect(tree.isEnabled()).toBe(true)
    drive(20)
    expect(car.linvel().x).toBeCloseTo(20, 3)

    // The world is shown with the driver in the middle of a rock.
    world.removeCollider(old, true)
    unseen.hiding = false
    expect(unseen.wake(car.translation(), 0.8)).toBe(false)
    drive(26)
    expect(car.linvel().x).toBeCloseTo(20, 3)
    // Out of it, that rock is as solid as any other, and the next one ahead has been since it was shown.
    expect(unseen.wake(car.translation(), 0.8)).toBe(true)
    expect(round!.isEnabled()).toBe(true)
    drive(45)
    expect(car.translation().x).toBeLessThan(38)
  })

  /** A cave's floor is its own and the ground is cut open over it. With the floor asleep a car at the mouth fell out of the world. */
  it('never drops a driver through a cave mouth, nor opens one under them', async () => {
    await initPhysics()
    const world = createWorld(9.81), unseen = new UnseenSolids(world), RADIUS = 0.8, FLOOR = -6
    // Level ground of 32 cells a side, 4 m each, with four cells in the middle cut out of it.
    const cells = 32, data = { resolution: cells + 1, cell: 4, size: cells * 4, heights: new Float32Array((cells + 1) ** 2) } as TerrainData
    const owned = new Uint8Array(cells * cells)
    for (const iz of [15, 16]) for (const ix of [15, 16]) owned[iz * cells + ix] = 1
    adoptRealHoleState(data, { owned, caverns: [0], skins: [[0, {
      positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), boundaryVertices: new Uint8Array(0),
      changedCells: 4, ringCells: 0, loopEdges: new Uint32Array(0), rimEdges: new Uint32Array(0),
      insetCells: { ix0: 15, iz0: 15, cellsX: 2, cellsZ: 2, cells: new Uint8Array(4).fill(1) },
    }]] })
    unseen.sleepAll()
    createTerrainColliders(world, data)
    unseen.stopMouths(data)
    let floor: RAPIER.Collider | undefined
    unseen.during(() => { floor = world.createCollider(RAPIER.ColliderDesc.cuboid(12, 1, 12).setTranslation(0, FLOOR - 1, 0)) })
    const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(1, 2, 1).setCanSleep(false))
    world.createCollider(RAPIER.ColliderDesc.ball(RADIUS).setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)), car)
    /** Two seconds with the car left where it is put, and how high it then stands. */
    const settle = (x?: number, y = 2) => {
      if (x !== undefined) car.setTranslation({ x, y, z: 1 }, true)
      car.setLinvel({ x: 0, y: 0, z: 0 }, true); car.setAngvel({ x: 0, y: 0, z: 0 }, true)
      for (let i = 0; i < 120; i++) world.step()
      return car.translation().y
    }
    /** The lowest the car gets on a drive from one side of the mouth to the other. */
    const across = () => {
      settle(-10)
      car.setLinvel({ x: 12, y: 0, z: 0 }, true)
      let low = Infinity
      for (let i = 0; i < 600 && car.translation().x < 10; i++) { world.step(); low = Math.min(low, car.translation().y) }
      expect(car.translation().x).toBeGreaterThan(10)
      return low
    }
    unseen.follow(1, 1)
    expect(across()).toBeGreaterThan(RADIUS - 0.1)
    expect(settle(1)).toBeCloseTo(RADIUS, 1)
    // Shown with the driver on the mouth: the cave wakes, and its mouth stays shut under them.
    unseen.hiding = false
    expect(floor!.isEnabled()).toBe(false)
    expect(unseen.wake(car.translation(), RADIUS)).toBe(false)
    expect(floor!.isEnabled()).toBe(true)
    expect(settle()).toBeCloseTo(RADIUS, 1)
    // Nor does it open while the world is not all built.
    expect(settle(20)).toBeCloseTo(RADIUS, 1)
    expect(unseen.wake(car.translation(), RADIUS, false)).toBe(false)
    expect(settle(1)).toBeCloseTo(RADIUS, 1)
    // Clear of it, the cave is a cave, with its floor under it.
    settle(20)
    expect(unseen.wake(car.translation(), RADIUS)).toBe(true)
    expect(settle(1)).toBeCloseTo(FLOOR + RADIUS, 1)
  })

  it('stops a driver at a tree that is in the picture and at no other', async () => {
    await initPhysics()
    const world = createWorld(0), unseen = new UnseenSolids(world), trees = Float32Array.from([10.1, 20.2, 30.3, 40.4])
    const trunk = () => world.createCollider(RAPIER.ColliderDesc.ball(1)), drawn = trunk(), left = trunk()
    expect(unseen.known).toBe(false)
    unseen.pictured = trees.slice(0, 2)
    unseen.trunk(drawn, trees[0], trees[1])
    unseen.trunk(left, trees[2], trees[3])
    expect(unseen.known && drawn.isEnabled()).toBe(true)
    expect(left.isEnabled()).toBe(false)
    unseen.hiding = false
    expect(unseen.wake(null, 0) && left.isEnabled()).toBe(true)
  })

  /** A private room's answer may come late, and a friend in it may change a setting at any time: neither rebuilds the ground. */
  it('leaves no solid arch where the room has switched the arches off, nor one before it is seen where it switched them on', async () => {
    await initPhysics()
    const world = createWorld(0), unseen = new UnseenSolids(world), before = worldArches.value
    const data = {
      resolution: 9, cell: 32, size: 256, heights: new Float32Array(81), volcanic: new Float32Array(81),
      arches: [{ x: 0, y: 0, z: 0, yaw: 0, halfSpan: 10, archHeight: 14, pierRadius: 3, crownThick: 3, footLeftY: 0, footRightY: 0, roadSpanning: false, ice: false, seed: 42 }],
    } as TerrainData
    const solid = () => { let n = 0; world.colliders.forEach(c => { if (c.isEnabled()) n++ }); return n }
    params.set(worldArches.def.id, true)
    const arches = new NaturalArches(new THREE.Scene(), world, new HeightSampler(data)), all = solid()
    const change = (on: boolean) => { params.set(worldArches.def.id, on); arches.update() }
    try {
      expect(all).toBeGreaterThan(0)
      unseen.sleepAll()
      unseen.during(() => arches.rebuild())
      change(false)
      unseen.hiding = false
      expect(unseen.wake(null, 0)).toBe(true)
      expect(solid()).toBe(0)
      // Awake, they follow the setting as ever.
      change(true)
      expect(solid()).toBe(all)
      change(false)

      unseen.hiding = true
      unseen.sleepAll()
      change(true)
      expect(solid()).toBe(0)
      unseen.hiding = false
      expect(unseen.wake(null, 0)).toBe(true)
      expect(solid()).toBe(all)
    } finally {
      params.set(worldArches.def.id, before)
      arches.dispose()
    }
  })

  it('lets nobody go before the far deck can carry them', async () => {
    await initPhysics()
    const world = createWorld(0), stone = [0, 1].map(() => world.createCollider(RAPIER.ColliderDesc.ball(1))), colliders: RAPIER.Collider[] = []
    const arch = Object.assign(Object.create(WorldArch.prototype), {
      letDriveOn: true, filling: true, awaitingGround: false, face: {}, colliders,
      terrain: { unseen: { known: true } }, view: { canDriveOn: true, apertureMesh: { visible: true } },
    }) as WorldArch
    expect(arch.canDriveOn).toBe(false)
    colliders.push(...stone)
    expect(arch.canDriveOn).toBe(true)
    stone[1].setEnabled(false)
    expect(arch.canDriveOn).toBe(false)
  })
})

describe('another player where the driver is as the world is shown', () => {
  it('keeps the next arrival solid and gives it its cloud when a hidden driver leaves', async () => {
    await initPhysics()
    const world = createWorld(0), cars = new UnseenCars(() => undefined, () => 0)
    const normal = groups(GROUP_VEHICLE, GROUP_ALL)
    const make = () => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
      world.createCollider(RAPIER.ColliderDesc.ball(1).setCollisionGroups(normal), body)
      return { body, object: new THREE.Object3D(), setParked: (parked: boolean) => body.setEnabled(!parked) }
    }
    const clouds: ParkableVehicle[] = []
    const arrivals = new RemoteArrivals(v => clouds.push(v), undefined, () => cars.wait(),
      (v, turn) => cars.shown(v as unknown as PassingVehicle, turn))
    cars.cover(true)
    const gone = make()
    arrivals.admit(7, gone, true)
    arrivals.drop(7)
    world.removeRigidBody(gone.body)
    cars.cover(false)
    // An ordinary arrival also goes through the queue when its body is late.
    const next = { ...make(), game: { precompile() {} }, mountsUnseen: true, bodyReady: false, waitForCoveredBody: async () => true }
    arrivals.admit(7, next, true)
    await new Promise(done => setTimeout(done))
    arrivals.update(0)
    expect(next.body.isEnabled()).toBe(true)
    expect(next.body.collider(0).collisionGroups()).toBe(normal)
    expect(clouds).toEqual([next])
    world.free()
  })

  it('is not solid until the driver is clear of them, and as solid as any other from then on', async () => {
    await initPhysics()
    const world = createWorld(0), RADIUS = 1
    let now = 0
    const make = (x: number) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 0, 0.3).setCanSleep(false))
      world.createCollider(RAPIER.ColliderDesc.ball(RADIUS).setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)), body)
      return { body, zorb: { active: false, radius: 0 }, hullPlanRadius: () => RADIUS, setParked: (parked: boolean) => body.setEnabled(!parked) }
    }
    const driver = make(0), cars = new UnseenCars(() => driver, () => now), clouds: unknown[] = []
    const arrivals = new RemoteArrivals(v => clouds.push(v), () => 1, () => cars.wait(),
      (v, turn) => cars.shown(v as unknown as PassingVehicle, turn))
    const park = (v: ReturnType<typeof make>) => v as unknown as ParkableVehicle
    const drive = (seconds: number, speed: number) => {
      driver.body.setLinvel({ x: speed, y: 0, z: 0 }, true)
      for (let i = 0; i < seconds * 60; i++) { cars.fixedUpdate(); world.step() }
    }

    cars.cover(true)
    const first = make(20), there = make(20)
    arrivals.admit(7, park(first), true)
    // They change their vehicle while they wait.
    first.setParked(true)
    expect(arrivals.replace(7, park(there))).toBe(true)
    drive(1, 20)
    arrivals.update(0)
    expect(there.body.isEnabled()).toBe(false)

    // Shown with the driver inside them, and a ball that opens round them after.
    cars.cover(false)
    await Promise.resolve(); await Promise.resolve()
    arrivals.update(0)
    expect(there.body.isEnabled()).toBe(true)
    expect(clouds).toEqual([])
    world.createCollider(RAPIER.ColliderDesc.ball(RADIUS).setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)), there.body)
    drive(1, 20)
    expect(driver.body.linvel().x).toBeCloseTo(20, 3)
    expect(there.body.translation().x).toBeCloseTo(20, 3)
    // Clear of them, and back again: this time they meet.
    drive(2, -20)
    expect(there.body.translation().x).toBeLessThan(19)

    // One who comes later comes as anybody does.
    now = 60
    const late = make(-60)
    arrivals.admit(8, park(late), true)
    expect(late.body.isEnabled()).toBe(true)
    expect(cars.shown(late, null)).toBe(false)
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

  it('let what was never drawn come in late after the arrival, and never drop what the player has seen', () => {
    // Made in the frame, a mushroom's stops the picture for a second. Made beside it, the ground's leaves a hole in the world.
    const { hold, ask, calls } = rig()
    const ground = {}, mushroom = {}
    ask(ground)
    hold.arrive()
    ask(ground); ask(mushroom)
    expect(calls.map(c => c.waits)).toEqual([true, false, true])
  })
})

describe('the world behind the far view', () => {
  it('is left out of one draw at a time, but for its lights and what is on screen', () => {
    // Left hidden, the driver would arrive in an empty world.
    const scene = new THREE.Scene()
    const add = (name: string) => { const group = new THREE.Group(); group.name = name; scene.add(group); return group }
    add('terrain'); add('forest')
    const vehicle = add('vehicle'), lamps = new THREE.Group()
    add('camp').add(lamps.add(new THREE.PointLight()))
    add('asleep').visible = false
    const held = new HeldScene(scene, object => object === vehicle)
    const drawn = () => scene.children.filter(o => o.visible).map(o => o.name)
    const all = drawn()
    for (const [stage, names] of [['none', ['vehicle', 'camp']], ['ground', ['terrain', 'vehicle', 'camp']], ['all', all]] as const) {
      held.hide(stage)
      expect(drawn(), stage).toEqual(names)
      held.restore()
      expect(drawn(), stage).toEqual(all)
    }
  })
})

describe('the hour on the far side', () => {
  it('is the hour the driver then finds there, in a room nobody is in', () => {
    // Otherwise the opening shows daylight and the vehicle comes out at night.
    const before = params.snapshot('world')
    const now = 1_700_000_123
    try {
      for (const destination of archDestinations(null)) {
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

describe('a vehicle on the arch when its ground is rebuilt', () => {
  const REST = 0.7, turn = 0.9, foot = { x: 40, y: 12, z: -25 }
  const through = { x: Math.sin(turn), z: Math.cos(turn) }
  /** A place in the arch's own frame, metres right of the middle and out of its front. */
  const place = (right: number, out: number, y: number) => ({
    x: foot.x + Math.cos(turn) * right + through.x * out, y, z: foot.z - Math.sin(turn) * right + through.z * out,
  })
  async function stone(look: ArchLook, wet: boolean) {
    await initPhysics()
    // Dry: the ground 3.5 m under the deck. Wet: a bed 4 m under it that rises to a shore on both sides.
    const ground = wet ? (_right: number, out: number) => Math.min(0.5, -4 + Math.max(0, Math.abs(out) - 20) * 0.12) : () => -3.5
    const shape = buildArchShape(look, { look: 2, designation: 'VELMORA-0417', wet, groundDrop: wet ? 4 : 3.5, ground })
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const origin = { x: foot.x, y: foot.y + ARCH_OPENING_HEIGHT / 2, z: foot.z, scale: 1 }
    const colliders = shape.colliders.map(c => world.createCollider(monumentColliderDesc(c, origin, turn).desc))
    return { shape, world, colliders }
  }

  it('sees the ring over the picture whole and its footing not at all, for the picture cannot hide that in the ground', () => {
    for (const look of [0, 1, 2] as const) {
      const shape = buildArchShape(look, { look: 2, designation: 'VELMORA-0417', wet: false, groundDrop: 3.5, ground: () => -3.5 })
      for (const [level, { position, index }] of shape.lods.entries()) {
        const stone = new THREE.BufferGeometry()
        stone.setAttribute('position', new THREE.BufferAttribute(position, 3)).setIndex(new THREE.BufferAttribute(index, 1))
        /** How low and high it goes over the deck, and how much of it lies between two heights there: its walls, and none of the deck's own face. */
        const measure = (geometry: THREE.BufferGeometry) => {
          const at = geometry.attributes.position.array, corners = geometry.index!.array
          const [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3())
          let low = Infinity, high = -Infinity, wall = 0
          for (let i = 0; i < corners.length; i += 3) {
            const triangle = [a, b, c].map((v, k) => v.fromArray(at, corners[i + k] * 3)), ys = triangle.map(v => v.y + ARCH_OPENING_HEIGHT / 2)
            low = Math.min(low, ...ys); high = Math.max(high, ...ys)
            if (Math.min(...ys) > 0.1) wall += b.sub(a).cross(c.sub(a)).length() / 2
          }
          return { low, high, wall }
        }
        const label = `look ${look}, level ${level}`, all = measure(stone), over = measure(overDeck(stone))
        expect(over.high, label).toBe(all.high)
        expect(over.wall, label).toBeCloseTo(all.wall, 3)
        expect(all.low, label).toBeLessThan(-1)
        expect(over.low, label).toBeGreaterThan(-0.001)
      }
    }
  })

  it('is put back on top of the stone, not left inside it', async () => {
    for (const look of [0, 1, 2] as const) for (const wet of [false, true]) {
      const { shape, world, colliders } = await stone(look, wet)
      const c = shape.aperture.centre
      // Where the rebuild leaves it: on the ground, or on the sea 1.2 m under the deck.
      const low = foot.y + (wet ? -1.2 : -3.5) + REST
      const spots = { deck: place(3, 9, low), 'front ramp or causeway': place(1, ARCH_DECK_FRONT + 4, low), 'back ramp or causeway': place(1, -ARCH_DECK_BACK - 4, low), 'the ring': place(ARCH_SILL_HALF_WIDTH + 3, c[2], low) }
      for (const [name, at] of Object.entries(spots)) {
        const label = `look ${look}, ${wet ? 'wet' : 'dry'}, ${name}`
        const seat = seatOnStone(colliders, at, REST, foot.y, through, wet)
        expect(seat, label).not.toBeNull()
        expect(seat!.y, label).toBeGreaterThan(at.y)
        expect(colliders.some(stone => stone.containsPoint(seat!)), label).toBe(false)
        // On the deck or a ramp, not up on the slope of the ring or on its foot.
        expect(seat!.y - REST, label).toBeLessThan(foot.y + 0.1)
        // It stands on something: stone right under its wheels, and settled there it is left alone.
        const down = new RAPIER.Ray(seat!, { x: 0, y: -1, z: 0 })
        const gaps = colliders.map(stone => stone.castRay(down, 5, true)).filter(gap => gap >= 0)
        expect(Math.min(...gaps), label).toBeCloseTo(REST, 2)
        expect(seatOnStone(colliders, seat!, REST, foot.y, through, wet), label).toBeNull()
      }
      world.free()
    }
  })

  it('is left where it is when it is not on the arch', async () => {
    const { world, colliders } = await stone(2, false)
    expect(seatOnStone(colliders, place(0, 120, foot.y - 3.5 + REST), REST, foot.y, through, false)).toBeNull()
    expect(seatOnStone(colliders, { x: NaN, y: 0, z: 0 }, REST, foot.y, through, false)).toBeNull()
    world.free()
  })
})

describe('the vehicle over the far view', () => {
  const mesh = (order: number, transparent = false) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent }))
    m.renderOrder = order
    return m
  }

  it('is drawn after the held view, and in its own order again afterwards', () => {
    const vehicle = new THREE.Group(), body = mesh(0), trim = mesh(2), under = mesh(-1), glass = mesh(3, true), tint = mesh(-1, true)
    vehicle.add(body, trim, under, glass, tint)
    const over = new DrawnOver(ARCH_SHEET_ORDER)
    over.raise([vehicle])
    over.raise([vehicle])
    expect(Math.min(...[body, trim, under].map(m => m.renderOrder))).toBeGreaterThan(ARCH_SHEET_ORDER)
    expect(Math.min(glass.renderOrder, tint.renderOrder)).toBeGreaterThan(ARCH_SHEET_WIPE_ORDER)
    expect(under.renderOrder).toBeLessThan(body.renderOrder)
    expect(body.renderOrder).toBeLessThan(trim.renderOrder)
    expect(tint.renderOrder).toBeLessThan(glass.renderOrder)
    // A group's order would sort all that hangs under it.
    expect(vehicle.renderOrder).toBe(0)
    // A part that leaves the vehicle, one that joins it, and one its owner gives a new order.
    vehicle.remove(trim)
    const late = mesh(1)
    vehicle.add(late)
    body.renderOrder = 4
    // Glass that turns solid must clear the sheet too.
    ;(tint.material as THREE.MeshBasicMaterial).transparent = false
    over.raise([vehicle])
    expect(Math.min(...[body, late, tint].map(m => m.renderOrder))).toBeGreaterThan(ARCH_SHEET_ORDER)
    over.restore()
    expect([body, trim, under, glass, tint, late].map(m => m.renderOrder)).toEqual([4, 2, -1, 3, -1, 1])
  })

  it('keeps its own order through the water\'s sorting, under water and out of it', () => {
    // The water lowers a part on its far side, and takes an order it did not set as the part's own.
    const water = new AcrossSurface(), vehicle = new THREE.Group(), glass = mesh(3, true), split = mesh(2, true), beyond = mesh(0, true)
    vehicle.add(glass, split)
    const detach = attachWaterHalf(split, beyond, 2)
    const splitOrders = [split.renderOrder, beyond.renderOrder]
    const sort = (surface: number) => { vehicle.updateMatrixWorld(true); water.begin(false, () => surface); water.tree(vehicle) }
    for (const during of [10, -10]) {
      // Lowered by the water before the crossing; it may surface, or not, while it is held.
      sort(10)
      expect(glass.renderOrder).toBeLessThan(0)
      const over = new DrawnOver(ARCH_SHEET_ORDER)
      for (let frame = 0; frame < 5; frame++) {
        over.raise([vehicle])
        expect(Math.min(...[glass, split, beyond].map(m => m.renderOrder))).toBeGreaterThan(ARCH_SHEET_WIPE_ORDER)
        sort(during)
        expect(glass.renderOrder).toBeGreaterThan(ARCH_SHEET_WIPE_ORDER)
      }
      over.restore()
      expect([split.renderOrder, beyond.renderOrder]).toEqual(splitOrders)
      sort(-10)
      expect(glass.renderOrder).toBe(3)
    }
    detach()
  })
})
