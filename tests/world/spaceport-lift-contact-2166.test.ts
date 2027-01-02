import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { WorldPerson } from '../../src/world/people'
import { portCollision } from '../../src/world/spaceport/collision'
import {
  ELEVATOR_BOTTOM_Y,
  ELEVATOR_MAX_SPEED,
  HLS_ELEVATOR_TOP_Y,
  type ElevatorController,
} from '../../src/world/spaceport/elevator'
import { canonical, groundedPortSite } from '../../src/world/spaceport/site'
import {
  CAA_DECK_Y,
  ELEVATOR_Z,
  VESTIBULE_MAX_Z,
  VESTIBULE_MIN_Z,
} from '../../src/world/spaceport/tower'
import { harness } from '../vehicles2/harness'

const MARS_GRAVITY = 3.72
const APRON_Y = 14

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function riderOf(v: Vehicle): WorldPerson {
  const t = v.body.translation()
  const lv = v.body.linvel()
  return { id: 1, x: t.x, y: t.y, z: t.z, vx: lv.x, vy: lv.y, vz: lv.z, radius: 2.5 }
}

function makeSpaceportHarness(yaw = 0) {
  const h = harness(MARS_GRAVITY, false)
  h.terrain.heightAt = () => APRON_Y
  h.terrain.normalAt = (_x, _z, out) => out.set(0, 1, 0)
  const site = groundedPortSite(
    { x: 0, z: 0 },
    yaw,
    2048,
    { x: 0, y: APRON_Y, z: 540 },
    140,
    { heightAt: () => APRON_Y },
  )
  const port = portCollision(h.world, site, false)
  h.world.step()
  return { h, site, port }
}

interface RideMetrics {
  restHeight: number
  ascentMinDelta: number
  ascentMaxDelta: number
  ascentCruiseMaxAbsDelta: number
  ascentUngrounded: number
  ascentSteps: number
  descentMinDelta: number
  descentMaxDelta: number
  descentCruiseMaxAbsDelta: number
  descentUngrounded: number
  descentSteps: number
}

function runElevatorRoundTrip(
  kind: VehicleKind,
  config: number,
  expectedWheels: number,
  pickLift: (elevs: NonNullable<ReturnType<typeof portCollision>['elevators']>) => ElevatorController,
  expectedTopY: number,
): RideMetrics {
  const { h, site, port } = makeSpaceportHarness(0.2)
  const elevs = port.elevators!
  const ctrl = pickLift(elevs)
  const startSnap = ctrl.snapshot()
  const deckWorld = canonical(site, { x: startSnap.localX, y: startSnap.deckY, z: startSnap.localZ })

  const vehicle = createVehicle(
    h.game,
    h.terrain,
    kind,
    new THREE.Vector3(deckWorld.x, deckWorld.y + 1.05, deckWorld.z),
    site.yaw + startSnap.localYaw,
    config,
    false,
  )
  vehicle.teleport(new THREE.Vector3(deckWorld.x, deckWorld.y + vehicle.restHeight() + 0.04, deckWorld.z), site.yaw + startSnap.localYaw)
  vehicle.isLocal = true
  // Hold brakes while parked on the lift deck so the vehicle stays centered cleanly.
  h.game.input.state.brakes = true

  const stepOnce = (withRider = true) => {
    port.update(80, FIXED_DT, withRider ? [riderOf(vehicle)] : [])
    vehicle.fixedUpdate(FIXED_DT)
    h.world.step()
    vehicle.postPhysics(FIXED_DT)
  }

  try {
    // Settle on stationary bottom deck for 2.0 s (passing no rider so auto-lift does not start during settle).
    for (let i = 0; i < 120; i++) stepOnce(false)
    expect(ctrl.snapshot().state).toBe('at_bottom')
    expect(vehicle.wheelsGrounded).toBe(expectedWheels)
    const restHeight = vehicle.body.translation().y - (site.origin.y + ctrl.snapshot().deckY)
    expect(restHeight).toBeGreaterThan(0.35)

    // Trigger full ascent to the top stop.
    ctrl.trigger('top')
    let ascentMinDelta = Infinity
    let ascentMaxDelta = -Infinity
    let ascentCruiseMaxAbsDelta = 0
    let ascentCruiseSamples = 0
    let ascentSteadyTicks = 0
    let ascentUngrounded = 0
    let ascentSteps = 0

    for (let i = 0; i < 900; i++) {
      stepOnce(true)
      const snap = ctrl.snapshot()
      const heightOverDeck = vehicle.body.translation().y - (site.origin.y + snap.deckY)
      const delta = heightOverDeck - restHeight
      if (snap.state === 'rising') {
        ascentSteps++
        if (delta < ascentMinDelta) ascentMinDelta = delta
        if (delta > ascentMaxDelta) ascentMaxDelta = delta
        if (Math.abs(snap.velocityY - ELEVATOR_MAX_SPEED) < 0.01) {
          ascentSteadyTicks++
          // Allow 1.0 s after reaching constant cruise velocity for the 1.5 m/s^2 ramp transient to damp out.
          if (ascentSteadyTicks > 60) {
            ascentCruiseSamples++
            ascentCruiseMaxAbsDelta = Math.max(ascentCruiseMaxAbsDelta, Math.abs(delta))
          }
        } else {
          ascentSteadyTicks = 0
        }
        if (vehicle.wheelsGrounded < expectedWheels) ascentUngrounded++
      }
      if (snap.state === 'at_top') break
    }
    expect(ctrl.snapshot().state).toBe('at_top')
    expect(ctrl.snapshot().deckY).toBeCloseTo(expectedTopY, 2)
    expect(ascentSteps).toBeGreaterThan(300)
    expect(ascentCruiseSamples).toBeGreaterThan(100)

    // Brief dwell at top, then trigger full descent back to bottom.
    for (let i = 0; i < 30; i++) stepOnce(false)
    ctrl.trigger('bottom')
    let descentMinDelta = Infinity
    let descentMaxDelta = -Infinity
    let descentCruiseMaxAbsDelta = 0
    let descentCruiseSamples = 0
    let descentSteadyTicks = 0
    let descentUngrounded = 0
    let descentSteps = 0

    for (let i = 0; i < 900; i++) {
      stepOnce(true)
      const snap = ctrl.snapshot()
      const heightOverDeck = vehicle.body.translation().y - (site.origin.y + snap.deckY)
      const delta = heightOverDeck - restHeight
      if (snap.state === 'lowering') {
        descentSteps++
        if (delta < descentMinDelta) descentMinDelta = delta
        if (delta > descentMaxDelta) descentMaxDelta = delta
        if (Math.abs(snap.velocityY + ELEVATOR_MAX_SPEED) < 0.01) {
          descentSteadyTicks++
          if (descentSteadyTicks > 60) {
            descentCruiseSamples++
            descentCruiseMaxAbsDelta = Math.max(descentCruiseMaxAbsDelta, Math.abs(delta))
          }
        } else {
          descentSteadyTicks = 0
        }
        if (vehicle.wheelsGrounded < expectedWheels) descentUngrounded++
      }
      if (snap.state === 'at_bottom') break
    }
    expect(ctrl.snapshot().state).toBe('at_bottom')
    expect(ctrl.snapshot().deckY).toBeCloseTo(ELEVATOR_BOTTOM_Y, 2)
    expect(descentSteps).toBeGreaterThan(300)
    expect(descentCruiseSamples).toBeGreaterThan(100)

    return {
      restHeight,
      ascentMinDelta,
      ascentMaxDelta,
      ascentCruiseMaxAbsDelta,
      ascentUngrounded,
      ascentSteps,
      descentMinDelta,
      descentMaxDelta,
      descentCruiseMaxAbsDelta,
      descentUngrounded,
      descentSteps,
    }
  } finally {
    vehicle.dispose()
    port.dispose()
    h.world.free()
  }
}

describe('Spaceport lift suspension contact and stowed CAA upper exit (#2166)', () => {
  const wheeledCases: ReadonlyArray<{
    label: string
    kind: VehicleKind
    config: number
    wheels: number
  }> = [
    { label: 'Cyber Behemoth (config 1)', kind: 'cyber', config: CYBER_CONFIG.knobby, wheels: 4 },
    { label: 'Cyber Leviathan (config 3)', kind: 'cyber', config: CYBER_CONFIG.leviathan, wheels: 6 },
    { label: 'Buggy', kind: 'buggy', config: 0, wheels: 4 },
    { label: 'Omega', kind: 'omega', config: 0, wheels: 4 },
  ]

  it.each(wheeledCases)(
    'keeps $label cleanly seated with zero tire sink on ascent and zero detach on descent on the Mechazilla tower elevator',
    ({ label, kind, config, wheels }) => {
      const m = runElevatorRoundTrip(kind, config, wheels, e => e.towerElevators[0], CAA_DECK_Y)
      console.log(
        `LIFT_CONTACT tower ${label}: rest=${m.restHeight.toFixed(3)}m ` +
        `up(min=${(m.restHeight + m.ascentMinDelta).toFixed(3)}m max=${(m.restHeight + m.ascentMaxDelta).toFixed(3)}m cruiseErr=${m.ascentCruiseMaxAbsDelta.toFixed(4)}m ungrounded=${m.ascentUngrounded}/${m.ascentSteps}) ` +
        `down(min=${(m.restHeight + m.descentMinDelta).toFixed(3)}m max=${(m.restHeight + m.descentMaxDelta).toFixed(3)}m cruiseErr=${m.descentCruiseMaxAbsDelta.toFixed(4)}m ungrounded=${m.descentUngrounded}/${m.descentSteps})`,
      )
      // Constant-speed climb/descent (+/-4.4 m/s) stays within a few centimetres of parked rest height (no 43 cm sink/float).
      expect(m.ascentCruiseMaxAbsDelta).toBeLessThan(0.05)
      expect(m.descentCruiseMaxAbsDelta).toBeLessThan(0.05)
      // Even during the 1.5 m/s^2 acceleration/braking ramps on Mars, suspension stays well inside travel.
      expect(m.ascentMinDelta).toBeGreaterThan(-0.15)
      expect(m.ascentMaxDelta).toBeLessThan(0.15)
      expect(m.descentMinDelta).toBeGreaterThan(-0.15)
      expect(m.descentMaxDelta).toBeLessThan(0.15)
      // Every wheel stays continuously grounded throughout both ascent and descent.
      expect(m.ascentUngrounded).toBe(0)
      expect(m.descentUngrounded).toBe(0)
    },
    30_000,
  )

  it.each([
    { label: 'Cyber Behemoth (config 1)', kind: 'cyber' as VehicleKind, config: CYBER_CONFIG.knobby, wheels: 4 },
    { label: 'Buggy', kind: 'buggy' as VehicleKind, config: 0, wheels: 4 },
    { label: 'Omega', kind: 'omega' as VehicleKind, config: 0, wheels: 4 },
  ])(
    'keeps $label cleanly seated on the parked HLS cargo lander exterior flank lift',
    ({ label, kind, config, wheels }) => {
      const m = runElevatorRoundTrip(kind, config, wheels, e => e.hlsElevator!, HLS_ELEVATOR_TOP_Y)
      console.log(
        `LIFT_CONTACT hls ${label}: rest=${m.restHeight.toFixed(3)}m ` +
        `up(min=${(m.restHeight + m.ascentMinDelta).toFixed(3)}m max=${(m.restHeight + m.ascentMaxDelta).toFixed(3)}m cruiseErr=${m.ascentCruiseMaxAbsDelta.toFixed(4)}m ungrounded=${m.ascentUngrounded}/${m.ascentSteps}) ` +
        `down(min=${(m.restHeight + m.descentMinDelta).toFixed(3)}m max=${(m.restHeight + m.descentMaxDelta).toFixed(3)}m cruiseErr=${m.descentCruiseMaxAbsDelta.toFixed(4)}m ungrounded=${m.descentUngrounded}/${m.descentSteps})`,
      )
      expect(m.ascentCruiseMaxAbsDelta).toBeLessThan(0.05)
      expect(m.descentCruiseMaxAbsDelta).toBeLessThan(0.05)
      expect(m.ascentMinDelta).toBeGreaterThan(-0.15)
      expect(m.descentMaxDelta).toBeLessThan(0.15)
      expect(m.ascentUngrounded).toBe(0)
      expect(m.descentUngrounded).toBe(0)
    },
    30_000,
  )

  it('keeps Hovercraft smoothly cushioned over the ascending and descending tower elevator', () => {
    const m = runElevatorRoundTrip('hovercraft', 0, 4, e => e.towerElevators[0], CAA_DECK_Y)
    console.log(
      `LIFT_CONTACT tower Hovercraft: rest=${m.restHeight.toFixed(3)}m ` +
      `up(min=${(m.restHeight + m.ascentMinDelta).toFixed(3)}m max=${(m.restHeight + m.ascentMaxDelta).toFixed(3)}m cruiseErr=${m.ascentCruiseMaxAbsDelta.toFixed(4)}m ungrounded=${m.ascentUngrounded}/${m.ascentSteps}) ` +
      `down(min=${(m.restHeight + m.descentMinDelta).toFixed(3)}m max=${(m.restHeight + m.descentMaxDelta).toFixed(3)}m cruiseErr=${m.descentCruiseMaxAbsDelta.toFixed(4)}m ungrounded=${m.descentUngrounded}/${m.descentSteps})`,
    )
    expect(m.ascentCruiseMaxAbsDelta).toBeLessThan(0.10)
    expect(m.descentCruiseMaxAbsDelta).toBeLessThan(0.10)
    expect(m.ascentMinDelta).toBeGreaterThan(-0.25)
    expect(m.ascentUngrounded).toBe(0)
    expect(m.descentUngrounded).toBe(0)
  }, 30_000)

  it.each([
    { label: 'Tower 2 (index 1) + Cyber Behemoth', tower: 1 as const, config: CYBER_CONFIG.knobby, wheels: 4 },
    { label: 'Tower 1 (index 0) + Cyber Behemoth', tower: 0 as const, config: CYBER_CONFIG.knobby, wheels: 4 },
    { label: 'Tower 2 (index 1) + Cyber Leviathan', tower: 1 as const, config: CYBER_CONFIG.leviathan, wheels: 6 },
  ])(
    'lets $label reverse cleanly off the top elevator onto the upper landing and drive back aboard while CAA is STOWED',
    ({ label, tower, config, wheels }) => {
      const { h, site, port } = makeSpaceportHarness(0)
      const elevs = port.elevators!
      const ctrl = elevs.towerElevators[tower]
      const caa = elevs.accessArms[tower]
      const mount = site.mounts[tower]
      // Tower 0 catches at t = 0 and Tower 1 catches at t = 180, so age = 10 s keeps CAA strictly stowed (deploy === 0).
      const stowedClock = tower === 0 ? 10 : 190

      const bottomSnap = ctrl.snapshot()
      const startWorld = canonical(site, { x: bottomSnap.localX, y: bottomSnap.deckY + 1.15, z: bottomSnap.localZ })
      // Facing -Z (heading = 0), matching a truck driven straight onto the elevator from the +Z plaza.
      const vehicle = createVehicle(
        h.game,
        h.terrain,
        'cyber',
        new THREE.Vector3(startWorld.x, startWorld.y, startWorld.z),
        0,
        config,
        false,
      )
      vehicle.isLocal = true

      const stepDrive = (throttle: number, brakes: boolean, passRider = true) => {
        h.game.input.state.y = throttle
        h.game.input.state.x = 0
        h.game.input.state.brakes = brakes
        port.update(stowedClock, FIXED_DT, passRider ? [riderOf(vehicle)] : [])
        vehicle.fixedUpdate(FIXED_DT)
        h.world.step()
        vehicle.postPhysics(FIXED_DT)
      }

      try {
        // Settle on bottom deck, then ride the elevator all the way up to the upper landing with CAA stowed
        // so `arrivedWithRider` holds the lift parked at `at_top` while the driver exits onto the upper landing.
        for (let i = 0; i < 60; i++) stepDrive(0, true, false)
        expect(vehicle.wheelsGrounded).toBe(wheels)
        ctrl.trigger('top')
        for (let i = 0; i < 900; i++) {
          stepDrive(0, true, true)
          if (ctrl.snapshot().state === 'at_top') break
        }
        for (let i = 0; i < 30; i++) stepDrive(0, true, true)
        expect(ctrl.snapshot().state).toBe('at_top')
        expect(ctrl.snapshot().deckY).toBeCloseTo(CAA_DECK_Y, 2)
        expect(caa.snapshot().deploy).toBe(0)
        expect(vehicle.wheelsGrounded).toBe(wheels)
        const deckWorldY = site.origin.y + CAA_DECK_Y
        const restOverDeck = vehicle.body.translation().y - deckWorldY

        // Phase 1: Reverse (+Z in tower-local space) straight off the elevator onto the upper landing
        // at a controlled docking pace (~2.5 m/s) so the truck parks cleanly centered on the 8.2 m landing.
        const targetExitTowerZ = -11.0
        let reachedLanding = false
        for (let i = 0; i < 420; i++) {
          const t = vehicle.body.translation()
          const vz = vehicle.body.linvel().z
          const towerZ = t.z - mount.z
          if (towerZ >= targetExitTowerZ) {
            reachedLanding = true
            break
          }
          stepDrive(vz < 2.2 ? -0.35 : 0, vz > 2.6)
        }
        // Brake cleanly to a stop on the upper transfer landing.
        for (let i = 0; i < 90; i++) stepDrive(0, true)

        const onLanding = vehicle.body.translation()
        const landingTowerZ = onLanding.z - mount.z
        expect(reachedLanding).toBe(true)
        expect(ctrl.snapshot().state).toBe('at_top')
        expect(landingTowerZ).toBeGreaterThan(VESTIBULE_MIN_Z + 3.0)
        expect(landingTowerZ).toBeLessThan(VESTIBULE_MAX_Z - 0.5)
        expect(Math.abs(onLanding.y - deckWorldY - restOverDeck)).toBeLessThan(0.25)
        expect(vehicle.wheelsGrounded).toBe(wheels)
        expect(caa.snapshot().deploy).toBe(0)

        // Phase 1b: Hold gentle reverse for 1 s toward the outer +Z overlook guardrail to verify
        // the physical guardrail stops the truck cleanly on the upper landing without falling off.
        for (let i = 0; i < 60; i++) stepDrive(-0.3, false)
        for (let i = 0; i < 30; i++) stepDrive(0, true)
        const atGuard = vehicle.body.translation()
        const guardTowerZ = atGuard.z - mount.z
        expect(guardTowerZ).toBeLessThan(VESTIBULE_MAX_Z)
        expect(Math.abs(atGuard.y - deckWorldY - restOverDeck)).toBeLessThan(0.30)
        expect(vehicle.wheelsGrounded).toBe(wheels)

        // Phase 2: Drive forward (-Z in tower-local space) smoothly back onto the elevator deck
        // and ride all the way back down to the bottom landing with zero detachments.
        let returnedToElevator = false
        for (let i = 0; i < 420; i++) {
          const t = vehicle.body.translation()
          const vz = vehicle.body.linvel().z
          const towerZ = t.z - mount.z
          if (towerZ <= ELEVATOR_Z + 0.8) {
            returnedToElevator = true
            break
          }
          stepDrive(vz > -2.2 ? 0.35 : 0, vz < -2.6)
        }
        for (let i = 0; i < 30; i++) stepDrive(0, true)

        const backOnLift = vehicle.body.translation()
        const liftTowerZ = backOnLift.z - mount.z
        const liveDeckY = site.origin.y + ctrl.snapshot().deckY
        expect(returnedToElevator).toBe(true)
        expect(liftTowerZ).toBeLessThan(VESTIBULE_MIN_Z - 3.0)
        expect(Math.abs(backOnLift.y - liveDeckY - restOverDeck)).toBeLessThan(0.25)
        expect(vehicle.wheelsGrounded).toBe(wheels)

        // Ride back down to the ground landing (auto-triggered after leaving/reboarding or explicit trigger).
        ctrl.trigger('bottom')
        let descentUngrounded = 0
        for (let i = 0; i < 900; i++) {
          stepDrive(0, true)
          if (ctrl.snapshot().state === 'lowering' && vehicle.wheelsGrounded < wheels) descentUngrounded++
          if (ctrl.snapshot().state === 'at_bottom') break
        }
        expect(ctrl.snapshot().state).toBe('at_bottom')
        expect(ctrl.snapshot().deckY).toBeCloseTo(ELEVATOR_BOTTOM_Y, 2)
        expect(descentUngrounded).toBe(0)
        expect(vehicle.wheelsGrounded).toBe(wheels)
        console.log(
          `CAA_EXIT ${label}: landingZ=${landingTowerZ.toFixed(2)}m guardZ=${guardTowerZ.toFixed(2)}m (vest=[${VESTIBULE_MIN_Z}, ${VESTIBULE_MAX_Z}]) returnZ=${liftTowerZ.toFixed(2)}m descentUngrounded=${descentUngrounded} caaDeploy=${caa.snapshot().deploy}`,
        )
      } finally {
        vehicle.dispose()
        port.dispose()
        h.world.free()
      }
    },
    30_000,
  )
})
