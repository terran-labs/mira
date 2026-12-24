import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { BotRaces, type BotRaceCandidate } from '../../src/bots/races'
import { TowRescue } from '../../src/bots/rescue/TowRescue'
import { HostRescue } from '../../src/bots/rescue/HostRescue'
import { createJetPilot } from '../../src/bots/pilot/jet'
import { createSharkSwimPilot } from '../../src/bots/pilot/sharkSwim'
import { SkyTowDirector } from '../../src/bots/play/SkyTow'
import { HoverPodBreach } from '../../src/bots/play/HoverPodBreach'
import { ExplorationMap } from '../../src/bots/nav/explore'
import type { InputState } from '../../src/core/Input'
import * as sub from '../../shared/hoverSubParams'
import { jetFlightThrust, jetHoverYaw, jetLift, jetStall } from '../../src/vehicles/Jet'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { NavProfile, Navigator } from '../../src/bots/pilot/types'
import { BOT_ID_BASE } from '../../shared/protocol'

const GROUND_PROFILE: NavProfile = { maxGrade: 0.7, liquid: 'blocked', flies: false, roadCost: 0.4, cruiseAltitude: 0 }

function makeInput(): InputState {
  return { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false }
}

function fakeVehicle(pos: { x: number; y: number; z: number }, vel = { x: 0, y: 0, z: 0 }, wingsOpen = false): Vehicle {
  return {
    name: 'Bot',
    kind: 'jet',
    botDriven: true,
    isLocal: false,
    zorbed: false,
    wingsOpen,
    canEnterSub: true,
    object: new THREE.Object3D(),
    body: {
      isValid: () => true,
      translation: () => pos,
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
      linvel: () => vel,
      angvel: () => ({ x: 0, y: 0, z: 0 }),
      mass: () => 800,
      principalInertia: () => ({ x: 500, y: 500, z: 500 }),
      principalInertiaLocalFrame: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    },
  } as unknown as Vehicle
}

describe('bots reliability audit regressions', () => {
  it('TowRescue.chooseWay advances and returns wrapped route waypoints across the wrap seam', () => {
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      heightAt: () => 0,
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => null,
    } as unknown as Terrain
    const rescuer = fakeVehicle({ x: 1020, y: 1, z: 0 })
    const stuck = fakeVehicle({ x: -950, y: 1, z: 0 })
    const nav: Navigator = {
      passable: () => true,
      invalidate() {},
      // First waypoint is 8 m away across the seam (-1020 == +1028), second is 38 m away (-990 == +1058).
      route: () => ({
        points: [{ x: -1020, z: 0 }, { x: -990, z: 0 }, { x: -950, z: 0 }],
        cost: 70,
        reached: true,
      }),
    }
    const rescue = new TowRescue(
      rescuer,
      stuck,
      terrain,
      { fire: () => true, reel() {}, hold() {}, release() {}, attachedTo: () => false, flying: () => false },
      { profile: GROUND_PROFILE, drive: () => ({ stuckFor: 0, airborne: false, flippedFor: 0 }), reset() {} } as never,
      { kind: 'wedged', pull: { x: -1, z: 0 }, navigator: nav },
    )
    const way = (rescue as unknown as { chooseWay(h: { x: number; z: number }, a: { x: number; z: number }): { x: number; z: number } })
      .chooseWay({ x: 1020, z: 0 }, { x: 1098, z: 0 })
    // First waypoint popped across seam; returned waypoint is wrapped near +1058 rather than raw -990.
    expect(way.x).toBeCloseTo(1058, 3)
    expect(way.z).toBeCloseTo(0, 3)
  })

  it('HostRescue.track prunes stale bot track entries and uses wrapped distances across the seam', () => {
    const terrain = { size: 2048, wrapSize: 2048, heightAt: () => 0 } as unknown as Terrain
    const botPos = { x: 1023.5, y: 1, z: 0 }
    const v0 = fakeVehicle(botPos)
    const v1 = fakeVehicle({ x: 0, y: 1, z: 0 })
    const vehicles = [v0, v1]
    const host = new HostRescue(
      terrain,
      { connected: true, isHost: true } as never,
      { vehicles, brainList: [] },
      null,
      () => {},
      () => null,
    )
    const tracks = (host as unknown as { tracks: Map<number, { t: number; x: number; z: number }[]> }).tracks
    ;(host as unknown as { track(): void }).track()
    expect(tracks.has(BOT_ID_BASE)).toBe(true)
    expect(tracks.has(BOT_ID_BASE + 1)).toBe(true)

    // Move 1 m across the wrap seam (1023.5 -> -1023.5): true delta is 1 m (< 1.5 m threshold), so no duplicate sample.
    botPos.x = -1023.5
    vehicles.pop()
    ;(host as unknown as { track(): void }).track()
    expect(tracks.get(BOT_ID_BASE)).toHaveLength(1)
    expect(tracks.has(BOT_ID_BASE + 1)).toBe(false)
  })

  it('BotRaces.apply guards non-finite updatedAt and remainingMs so race timers never wedge on NaN', () => {
    let now = 100
    const terrain = { size: 1000, heightAt: () => 0, liquidHeightAt: () => -Infinity } as unknown as Terrain
    const nav: Navigator = { passable: () => true, invalidate() {}, route: (from, to) => ({ points: [from, to], cost: 150, reached: true }) }
    const candidates: BotRaceCandidate[] = [
      { id: 1, vehicle: fakeVehicle({ x: 0, y: 1, z: 0 }), active: true, human: true },
      { id: BOT_ID_BASE, vehicle: fakeVehicle({ x: 4, y: 1, z: 0 }), active: true, human: false },
    ]
    const published: { id: number; revision: number; phase: string; remainingMs: number; destination: { x: number; y: number; z: number; name: string }; participants: { id: number; name: string; status: 'racing' | 'withdrawn' | 'finished' }[]; winnerId: number | null; reason: string | null }[] = []
    const races = new BotRaces(terrain, nav, () => [{ x: 150, y: 0, z: 0, kind: 'road-end', name: 'East' }])
    races.setHooks({ now: () => now, candidates: () => candidates, publish: s => published.push(s as never) })
    now += 30
    races.update()
    const first = published[0]
    races.apply({ ...first, updatedAt: Number.NaN, remainingMs: Number.NaN, winnerName: null } as never)
    expect(Number.isFinite((races as unknown as { endsAt: number }).endsAt)).toBe(true)
  })

  it('jet pilot handles wrap-seam goal progress and zero tuning denominators without NaN inputs', () => {
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      heightAt: () => 0,
      liquidHeightAt: () => -Infinity,
    } as unknown as Terrain
    const jet = fakeVehicle({ x: 1020, y: 30, z: 0 }, { x: 0, y: 0, z: -30 }, true)
    const pilot = createJetPilot(jet, terrain)
    const input = makeInput()

    const prevLift = jetLift.value
    const prevYaw = jetHoverYaw.value
    const prevThrust = jetFlightThrust.value
    const prevStall = jetStall.value
    try {
      jetLift.value = 0
      jetHoverYaw.value = 0
      jetFlightThrust.value = 0
      jetStall.value = 0
      const s1 = pilot.drive({ x: 1022, z: -200, speed: 35, altitude: 30 }, input, 1 / 60)
      expect(Number.isFinite(input.x)).toBe(true)
      expect(Number.isFinite(input.y)).toBe(true)
      expect(Number.isFinite(input.z)).toBe(true)
      expect(Number.isFinite(input.w)).toBe(true)
      expect(Number.isFinite(s1.stuckFor)).toBe(true)

      // Equivalent goal 4 m across the wrap seam (-1022 == +1026) should not spuriously reset progress tracking.
      const s2 = pilot.drive({ x: -1022, z: -200, speed: 35, altitude: 30 }, input, 1 / 60)
      expect(Number.isFinite(s2.stuckFor)).toBe(true)
      expect(s2.stuckFor).toBeGreaterThanOrEqual(s1.stuckFor)
    } finally {
      jetLift.value = prevLift
      jetHoverYaw.value = prevYaw
      jetFlightThrust.value = prevThrust
      jetStall.value = prevStall
    }
  })

  it('sharkSwim pilot guards zero thrust/topSpeed and wraps coordinates across the seam', () => {
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      heightAt: () => -20,
      liquidHeightAt: () => 0,
      liquidKindAt: () => 'water',
    } as unknown as Terrain
    const hover = fakeVehicle({ x: 1020, y: -4, z: 0 }, { x: 0, y: 0, z: 0 }, true)
    const pilot = createSharkSwimPilot(hover, terrain)
    const input = makeInput()
    const status = { stuckFor: 0, airborne: false, flipped: false, flippedFor: 0 }

    const prevThrust = sub.thrust.value
    const prevTop = sub.topSpeed.value
    try {
      sub.thrust.value = 0
      sub.topSpeed.value = 0
      const handled = pilot.drive(
        { x: -1018, z: 0, speed: 5, subDepth: 4, swim: { animalX: -1000, animalZ: 0, clearance: 6 } },
        input,
        true,
        { x: 1020, y: -4, z: 0 },
        { x: 0, y: 0, z: 0 },
        1,
        0,
        status,
        1 / 60,
      )
      expect(handled).toBe(true)
      expect(Number.isFinite(input.x)).toBe(true)
      expect(Number.isFinite(input.y)).toBe(true)
      expect(Number.isFinite(input.z)).toBe(true)
    } finally {
      sub.thrust.value = prevThrust
      sub.topSpeed.value = prevTop
    }
  })

  it('SkyTowDirector and HoverPodBreach ignore non-finite clock values so cooldowns never poison to NaN', () => {
    let now = 100
    const terrain = { size: 1024, wrapSize: 1024, heightAt: () => 0 } as unknown as Terrain
    const breach = new HoverPodBreach({
      now: () => now,
      enabled: () => true,
      explore: () => true,
      terrain,
      bots: () => [],
      rescuing: () => false,
      pilot: () => ({ profile: GROUND_PROFILE, drive: () => ({ stuckFor: 0, airborne: false, flippedFor: 0 }), reset() {} } as never),
    })
    now = Number.NaN
    breach.update()
    expect(Number.isNaN((breach as unknown as { lastCheck: number }).lastCheck)).toBe(false)

    const skyTow = new SkyTowDirector({
      now: () => now,
      explore: () => true,
      terrain,
      bots: () => [],
      gear: () => null,
      rescuing: () => false,
      distance: () => 0,
    })
    ;(skyTow as unknown as { activeTow: { phase: string; gear: { release(): void }; target: Vehicle; hoisterId: number; directive: unknown } }).activeTow = {
      phase: 'hoist',
      gear: { release() {} },
      target: fakeVehicle({ x: 0, y: 0, z: 0 }),
      hoisterId: 1000,
      directive: {},
    }
    ;(skyTow as unknown as { endActive(t: number): void }).endActive(Number.NaN)
    expect(Number.isNaN((skyTow as unknown as { cooldownUntil: number }).cooldownUntil)).toBe(false)
  })

  it('ExplorationMap.cellAt and pickFrontier guard non-finite coordinates and use wrapDelta across the seam', () => {
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      heightAt: () => 5,
      liquidHeightAt: () => -Infinity,
      spawnPoint: () => ({ position: new THREE.Vector3(0, 5, 0), heading: 0 }),
    } as unknown as Terrain
    const map = new ExplorationMap(terrain, { points: [] })
    expect(map.cellAt(Number.NaN, 0)).toBe(-1)
    expect(map.cellAt(0, Number.POSITIVE_INFINITY)).toBe(-1)
    const nav: Navigator = { passable: () => true, invalidate() {}, route: (from, to) => ({ points: [from, to], cost: 50, reached: true }) }
    expect(map.pickFrontier({ x: Number.NaN, z: 0 }, GROUND_PROFILE, nav, () => 0)).toBeNull()
    const picked = map.pickFrontier({ x: 1010, z: 0 }, GROUND_PROFILE, nav, () => 0)
    expect(picked).not.toBeNull()
  })
})
