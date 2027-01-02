/**
 * The dry cockpit (issue 424), what must stay true:
 *
 *  - Water inside the cockpit of the vehicle being driven is not drawn, however the vehicle is
 *    turned or pitched. The bug: a sheet of sea across the driver's lap as the buggy sank.
 *  - Water outside the hull is never cut, so the sea still meets the bodywork.
 *  - A sunk vehicle does not open a hole in the surface over it.
 *  - Off, nothing is cut.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  COCKPIT_VOLUMES, activeCockpitTopY, cockpitDistance, cockpitVolumeOf, insideCockpit, isInsideActiveCockpit, refreshCutout, setCutoutSubject, syncCutout,
} from '../../src/world/water/vehicleCutout'
import { waterVehicleCutout } from '../../src/world/water/params'
import { lensCockpitDryNow, lensCoverNow, lensNearSeaNow, setLensCamera, setLensCockpitDry, updateDrawnSea } from '../../src/world/water/drawnSurface'
import { Underwater, cameraMedium } from '../../src/world/water/underwater'
import { CYBER_COCKPIT, LEVIATHAN_COCKPIT, OFFROAD_COCKPIT, Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { LEVIATHAN_CARRY } from '../../src/vehicles/cyber/leviathanCarry'
import { CYBER_DRAWING_GROUND, LEVIATHAN_DRAWING_GROUND, doorSkinX, sideGlassX } from '../../src/vehicles/cyber/shape'
import { belt as variantBelt, roof as variantRoof } from '../../src/vehicles/cyber/variantPanels'
import { OMEGA_COCKPIT_4X4, OMEGA_COCKPIT_6X6, Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_EYE, OMEGA_SEAT } from '../../src/vehicles/omega/omegaBody'
import { makeBed } from '../vehicles/harness'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const buggy = COCKPIT_VOLUMES.buggy
/** The driver's eye in each vehicle's frame (MiraBuggy RIDE_HEIGHT, GameJet eye, lowwing eye). */
const EYES: Record<string, [number, number, number]> = { buggy: [0, 0.94, 0], jet: [0, 0.362, -1.379], hovercraft: [0, 0.82, -0.63] }

/** A vehicle at `position`, turned `heading` and pitched `pitch` (radians, nose down positive). */
function vehicleAt(position: THREE.Vector3, heading = 0, pitch = 0): THREE.Object3D {
  const o = new THREE.Object3D()
  o.position.copy(position)
  o.rotation.set(-pitch, heading, 0, 'YXZ')
  o.updateMatrixWorld(true)
  return o
}
const inverseOf = (o: THREE.Object3D) => o.matrixWorld.clone().invert().elements
const world = (o: THREE.Object3D, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(o.matrixWorld)

let frame = 1000
afterEach(() => {
  setCutoutSubject(null)
  setLensCockpitDry(false)
  waterVehicleCutout.value = waterVehicleCutout.def.default
  refreshCutout(++frame)
})

describe('the cockpit volume', () => {
  it('holds the driver\'s eye and the lap below it, in every vehicle with a cockpit', () => {
    for (const kind of ['buggy', 'jet', 'hovercraft']) {
      const v = cockpitVolumeOf(kind)!
      const [x, y, z] = EYES[kind]
      expect(cockpitDistance(x, y, z, v), `${kind}, eye`).toBeLessThan(0)
      expect(cockpitDistance(x, y - 0.3, z, v), `${kind}, lap`).toBeLessThan(0)
      // The rounding never exceeds the box, or the distance would not be a box's.
      expect(v.radius).toBeLessThanOrEqual(Math.min(...v.half))
    }
    expect(cockpitVolumeOf('buggy-syn3h')).toBe(buggy)
    expect(cockpitVolumeOf('tank')).toBeNull()
  })

  it('stays inside the bodywork: the fenders, nose, tail and the sea beside the hull are outside it', () => {
    // Buggy body: fenders out past x 0.55, nose at z -1.96, tail at z 2.05, floor at y -0.08.
    for (const [x, y, z] of [[0.6, 0.6, 0], [-0.6, 0.6, 0], [0, 0.6, -1.2], [0, 0.6, 1.4], [0, 0.1, 0], [0, 1.2, 0], [1.5, 0.7, 0.1]]) {
      expect(cockpitDistance(x, y, z, buggy), `${x}, ${y}, ${z}`).toBeGreaterThan(0)
    }
  })
})

describe('water in and around a sinking buggy', () => {
  const sea = 10

  it('is cut inside the cockpit as the waterline passes through it', () => {
    // The origin from 0.5 to 0.9 m under the surface: the waterline crosses the tub and canopy.
    for (const sunk of [0.5, 0.7, 0.9]) {
      const o = vehicleAt(new THREE.Vector3(40, sea - sunk, -25), 1.1)
      const inv = inverseOf(o)
      const lap = world(o, 0, sunk, 0)
      expect(lap.y).toBeCloseTo(sea, 6)
      expect(insideCockpit(lap.x, lap.y, lap.z, inv, buggy), `sunk ${sunk}`).toBe(true)
      // The same waterline at the fenders and a metre off the side is left alone.
      for (const x of [0.7, -0.7, 1.6]) {
        const p = world(o, x, sunk, 0)
        expect(insideCockpit(p.x, p.y, p.z, inv, buggy), `sunk ${sunk}, x ${x}`).toBe(false)
      }
    }
  })

  it('follows the vehicle through a 35 degree nose dive and any heading', () => {
    for (const heading of [0, 0.9, 2.4, -1.7]) {
      const o = vehicleAt(new THREE.Vector3(-12, sea - 0.7, 31), heading, 35 * Math.PI / 180)
      const inv = inverseOf(o)
      // Points of the vehicle's own frame, carried into the world and back.
      const inside = world(o, 0.1, 0.75, 0.2), fender = world(o, 0.7, 0.6, 0.2), ahead = world(o, 0, 0.7, -1.3)
      expect(insideCockpit(inside.x, inside.y, inside.z, inv, buggy)).toBe(true)
      expect(insideCockpit(fender.x, fender.y, fender.z, inv, buggy)).toBe(false)
      expect(insideCockpit(ahead.x, ahead.y, ahead.z, inv, buggy)).toBe(false)
      // A point in the back of the level cockpit is outside the pitched one:
      // the test must use the vehicle's frame, not the world's axes.
      const unpitched = vehicleAt(o.position, heading)
      const lapLevel = world(unpitched, 0, 0.71, 0.7)
      expect(insideCockpit(lapLevel.x, lapLevel.y, lapLevel.z, inverseOf(unpitched), buggy)).toBe(true)
      expect(insideCockpit(lapLevel.x, lapLevel.y, lapLevel.z, inv, buggy)).toBe(false)
    }
  })

  it('leaves the surface whole over a vehicle 2 m under', () => {
    const o = vehicleAt(new THREE.Vector3(5, sea - 2 - 1.05, 5), 0.4, 0.2)
    const inv = inverseOf(o)
    for (let x = -3; x <= 3; x += 0.25) for (let z = -3; z <= 3; z += 0.25) {
      expect(insideCockpit(5 + x, sea, 5 + z, inv, buggy)).toBe(false)
    }
  })

  it('cuts nothing when off, with no volume, or for a point that is not finite', () => {
    const o = vehicleAt(new THREE.Vector3(0, sea - 0.7, 0))
    const inv = inverseOf(o), lap = world(o, 0, 0.7, 0)
    expect(insideCockpit(lap.x, lap.y, lap.z, inv, buggy)).toBe(true)
    expect(insideCockpit(lap.x, lap.y, lap.z, inv, buggy, false)).toBe(false)
    expect(insideCockpit(lap.x, lap.y, lap.z, inv, null)).toBe(false)
    expect(insideCockpit(Number.NaN, lap.y, lap.z, inv, buggy)).toBe(false)
  })
})

describe('what the water\'s shader is given each frame', () => {
  it('is inactive at 0 and for a vehicle without a cockpit, active for the driven buggy', () => {
    const o = vehicleAt(new THREE.Vector3(3, 9.3, -4), 0.7, 0.3)
    setCutoutSubject(() => ({ kind: 'buggy', object: o }))
    waterVehicleCutout.value = 0
    expect(refreshCutout(++frame).box.w).toBe(0)
    waterVehicleCutout.value = 1
    const live = refreshCutout(++frame)
    expect(live.box.w).toBe(1)
    expect([live.box.x, live.box.y, live.box.z]).toEqual([...buggy.half])
    expect(live.offset.w).toBe(buggy.radius)
    // The matrix it carries takes the world back to the vehicle's frame.
    const back = world(o, 0.2, 0.7, -0.1).applyMatrix4(live.inverse)
    expect(back.x).toBeCloseTo(0.2, 6); expect(back.y).toBeCloseTo(0.7, 6); expect(back.z).toBeCloseTo(-0.1, 6)
    setCutoutSubject(() => ({ kind: 'tank', object: o }))
    expect(refreshCutout(++frame).box.w).toBe(0)
    setCutoutSubject(null)
    expect(refreshCutout(++frame).box.w).toBe(0)
  })

  it('is inactive for a vehicle whose position is not finite', () => {
    const o = vehicleAt(new THREE.Vector3(0, 9, 0))
    o.matrixWorld.elements[13] = Number.NaN
    setCutoutSubject(() => ({ kind: 'buggy', object: o }))
    waterVehicleCutout.value = 1
    expect(refreshCutout(++frame).box.w).toBe(0)
  })

  it('honours dynamic cockpitCutout() transitions ON -> null (flooded) -> ON before static kind fallback', () => {
    const o = vehicleAt(new THREE.Vector3(12, 9.2, -6), 0.5, 0.1)
    const closedCabin = { centre: [0, 1.05, -0.15] as const, half: [0.85, 0.55, 1.35] as const, radius: 0.3 }
    const extendedCabin = { centre: [0, 1.1, 0.25] as const, half: [0.95, 0.6, 1.9] as const, radius: 0.35 }
    let roofOn = true
    let stretched = false
    // Even for a kind with a static entry ('buggy') or a custom kind ('omega'/'cyber'),
    // cockpitCutout() takes precedence and returning null explicitly floods the open cabin.
    setCutoutSubject(() => ({
      kind: 'buggy',
      object: o,
      cockpitCutout: () => (roofOn ? (stretched ? extendedCabin : closedCabin) : null),
    }))
    waterVehicleCutout.value = 1

    // ON (roof panels installed -> custom closedCabin volume active)
    const first = refreshCutout(++frame)
    expect(first.box.w).toBe(1)
    expect([first.box.x, first.box.y, first.box.z]).toEqual([...closedCabin.half])
    expect([first.offset.x, first.offset.y, first.offset.z, first.offset.w]).toEqual([...closedCabin.centre, closedCabin.radius])

    // NULL (convertible roof panels removed -> open interior floods; must NOT fall back to static buggy box)
    roofOn = false
    const flooded = refreshCutout(++frame)
    expect(flooded.box.w).toBe(0)

    // ON again with updated volume (e.g. roof reinstalled or switched to stretched 6x6 chassis)
    roofOn = true
    stretched = true
    const restored = refreshCutout(++frame)
    expect(restored.box.w).toBe(1)
    expect([restored.box.x, restored.box.y, restored.box.z]).toEqual([...extendedCabin.half])
    expect([restored.offset.x, restored.offset.y, restored.offset.z, restored.offset.w]).toEqual([...extendedCabin.centre, extendedCabin.radius])

    // Dynamic hook returning a volume for a kind not listed in COCKPIT_VOLUMES (e.g. Cyber / Omega)
    setCutoutSubject(() => ({
      kind: 'cyber',
      object: o,
      cockpitCutout: () => closedCabin,
    }))
    const customKind = refreshCutout(++frame)
    expect(customKind.box.w).toBe(1)
    expect([customKind.box.x, customKind.box.y, customKind.box.z]).toEqual([...closedCabin.half])
  })

  it('keeps Cyber dry in Standard and Leviathan 6x6 Boat Mode and auto-seals Omega dry underwater (#451)', async () => {
    const bed = await makeBed()
    waterVehicleCutout.value = 1

    // Cyber Standard 4x4 vs Leviathan 6x6 sealed cabin cutout
    const cyberStd = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0, undefined, CYBER_CONFIG.standard))
    cyberStd.object.updateMatrixWorld(true)
    setCutoutSubject(() => cyberStd)
    const stdState = refreshCutout(++frame)
    expect(stdState.box.w).toBe(1)
    expect([stdState.box.x, stdState.box.y, stdState.box.z]).toEqual([...CYBER_COCKPIT.half])
    expect(cockpitDistance(0, 0.54, 0, CYBER_COCKPIT)).toBeLessThan(0) // driver eye inside
    expect(cockpitDistance(1.2, 0.3, 0, CYBER_COCKPIT)).toBeGreaterThan(0) // outside fenders

    const cyberLev = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(8, 1.8, 0), 0, undefined, CYBER_CONFIG.leviathan))
    cyberLev.object.updateMatrixWorld(true)
    setCutoutSubject(() => cyberLev)
    const levState = refreshCutout(++frame)
    expect(levState.box.w).toBe(1)
    expect([levState.box.x, levState.box.y, levState.box.z]).toEqual([...LEVIATHAN_COCKPIT.half])
    expect(cockpitDistance(0, 0.68, 0, LEVIATHAN_COCKPIT)).toBeLessThan(0)
    expect(cockpitDistance(1.35, 0.4, 0, LEVIATHAN_COCKPIT)).toBeGreaterThan(0)

    // Omega 4x4: always keeps cockpit cutout active so water never floods the interior;
    // entering water with the convertible top/windows open automatically seals roof & rolls windows up.
    let waterLevel = -100
    const waterTerrain = {
      ...bed.terrain,
      liquidKindAt: () => (waterLevel > -50 ? 'water' as const : null),
      liquidHeightAt: () => waterLevel,
    }
    const omega = bed.add(new Omega(bed.game, waterTerrain, new THREE.Vector3(-8, 1.8, 0), 0, 0))
    omega.isLocal = false
    omega.object.updateMatrixWorld(true)
    setCutoutSubject(() => omega)
    expect(omega.roofOpen).toBe(0)
    const closedState = refreshCutout(++frame)
    expect(closedState.box.w).toBe(1)
    expect([closedState.box.x, closedState.box.y, closedState.box.z]).toEqual([...OMEGA_COCKPIT_4X4.half])
    expect(cockpitDistance(OMEGA_EYE[0], OMEGA_EYE[1], OMEGA_EYE[2], OMEGA_COCKPIT_4X4)).toBeLessThan(0)
    expect(cockpitDistance(OMEGA_SEAT[0], OMEGA_SEAT[1], OMEGA_SEAT[2], OMEGA_COCKPIT_4X4)).toBeLessThan(0)
    expect(cockpitDistance(1.2, 0.3, 0, OMEGA_COCKPIT_4X4)).toBeGreaterThan(0)

    // Open convertible roof panels & drop windows on dry land via Space
    omega.input.special = true
    bed.run(1.5)
    expect(omega.roofOpen).toBeGreaterThan(0.9)
    expect(omega.underwaterSeal).toBe(false)
    // Cutout stays active so water can never flood the cabin if the player plunges straight in
    expect(omega.cockpitCutout()).toBe(OMEGA_COCKPIT_4X4)
    expect(refreshCutout(++frame).box.w).toBe(1)

    // Submerge in water while Space is still held open -> underwater auto-seal rolls windows up and closes roof!
    waterLevel = omega.body.translation().y + 3
    bed.run(1.6)
    expect(omega.underwaterSeal).toBe(true)
    expect(omega.roofOpen).toBe(0)
    expect(omega.cockpitCutout()).toBe(OMEGA_COCKPIT_4X4)
    expect(refreshCutout(++frame).box.w).toBe(1)

    // Back onto dry land with Space still open -> convertible top opens back up cleanly
    waterLevel = -100
    bed.run(1.6)
    expect(omega.underwaterSeal).toBe(false)
    expect(omega.roofOpen).toBeGreaterThan(0.9)

    // Omega 6x6 uses stretched closed cabin volume
    const omega6 = bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(-16, 1.8, 0), 0, 3))
    omega6.object.updateMatrixWorld(true)
    setCutoutSubject(() => omega6)
    const sixState = refreshCutout(++frame)
    expect(sixState.box.w).toBe(1)
    expect([sixState.box.x, sixState.box.y, sixState.box.z]).toEqual([...OMEGA_COCKPIT_6X6.half])

    // Every registered vehicle's Ride eye sits strictly inside its active cockpit cutout with >= 6 cm headroom (#424).
    const eyeMargin = (pos: THREE.Vector3, vol: typeof OMEGA_COCKPIT_4X4) => cockpitDistance(pos.x, pos.y, pos.z, vol)
    expect(eyeMargin(cyberStd.ridePosition.position, CYBER_COCKPIT), 'Cyber 4x4 ride eye').toBeLessThanOrEqual(-0.06)
    expect(eyeMargin(cyberLev.ridePosition.position, LEVIATHAN_COCKPIT), 'Cyber 6x6 ride eye').toBeLessThanOrEqual(-0.06)
    expect(eyeMargin(omega.ridePosition.position, OMEGA_COCKPIT_4X4), 'Omega 4x4 ride eye').toBeLessThanOrEqual(-0.06)
    expect(eyeMargin(omega6.ridePosition.position, OMEGA_COCKPIT_6X6), 'Omega 6x6 ride eye').toBeLessThanOrEqual(-0.06)
    expect(cockpitVolumeOf('omega')).toEqual(OMEGA_COCKPIT_4X4)

    // Pass 4 Omega anchors.json cockpit water bounds stay bit-synced with OMEGA_COCKPIT_4X4 / 6X6.
    const anchors = JSON.parse(readFileSync(resolve('src/vehicles/omega/meshes/anchors.json'), 'utf8')) as {
      builds: Record<string, { cockpitWaterCentre: number[]; cockpitWaterMin: number[]; cockpitWaterMax: number[]; cockpitWaterRadius: number[] }>
    }
    for (const [buildName, vol] of [['standard', OMEGA_COCKPIT_4X4], ['behemoth', OMEGA_COCKPIT_4X4], ['tracks', OMEGA_COCKPIT_4X4], ['leviathan', OMEGA_COCKPIT_6X6]] as const) {
      const b = anchors.builds[buildName]
      for (let i = 0; i < 3; i++) {
        expect(b.cockpitWaterCentre[i]).toBeCloseTo(vol.centre[i], 3)
        expect((b.cockpitWaterMax[i] - b.cockpitWaterMin[i]) * 0.5).toBeCloseTo(vol.half[i], 3)
      }
      expect(b.cockpitWaterRadius[0]).toBeCloseTo(vol.radius, 3)
    }
  })
})

describe('dry cockpit keeps interior dry while preserving outside-world per-pixel waterline split (#424, #1328)', () => {
  it('keeps cockpit interior dry and whole-lens tint off until roof submerges while per-pixel waterline split stays active', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500)
    const sea = 0
    const terrain = {
      liquidKindAt: () => 'water' as const,
      liquidHeightAt: () => sea,
      liquidLevelAt: () => sea,
    } as unknown as Terrain
    const game = { scene, camera } as unknown as Game

    // Place Omega 4x4 so the waterline sits ABOVE the driver's eye (y = 0.755) but BELOW the roof cutout (y = 0.88).
    const omegaObj = vehicleAt(new THREE.Vector3(0, -0.82, 0))
    setCutoutSubject(() => ({ kind: 'omega', object: omegaObj, cockpitCutout: () => OMEGA_COCKPIT_4X4 }))
    waterVehicleCutout.value = 1

    const underwater = new Underwater(game, terrain)
    try {
      setLensCamera(camera)
      updateDrawnSea({ level: sea, components: [], shoal: 0, cell: 1, near: true })

      // 1. Ride camera inside dry cockpit, 6.5 cm BELOW sea level while canopy roof is 6 cm ABOVE sea level.
      // Cockpit interior stays dry (lensCockpitDryNow === true, whole-lens amount === 0 until roof submerges),
      // while per-pixel waterline splitting stays live (lensNearSeaNow === true) for every outside pixel.
      const eyeWorld = world(omegaObj, OMEGA_EYE[0], OMEGA_EYE[1], OMEGA_EYE[2])
      expect(eyeWorld.y).toBeLessThan(sea)
      camera.position.copy(eyeWorld)
      camera.updateMatrixWorld(true)
      expect(syncCutout()).toBe(true)
      expect(activeCockpitTopY()).toBeGreaterThan(sea)

      for (let i = 0; i < 20; i++) underwater.update(1 / 60, 1, 'water', sea)
      expect(underwater.amount).toBe(0)
      expect(cameraMedium().kind).toBeNull()
      expect(lensCockpitDryNow()).toBe(true)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(camera)).not.toBeNull()

      // 2. Sink Omega so the entire cockpit roof drops 0.6 m below sea level -> underwater view ramps in smoothly.
      omegaObj.position.set(0, -1.48, 0)
      omegaObj.updateMatrixWorld(true)
      camera.position.copy(world(omegaObj, OMEGA_EYE[0], OMEGA_EYE[1], OMEGA_EYE[2]))
      camera.updateMatrixWorld(true)
      expect(syncCutout()).toBe(true)
      expect(activeCockpitTopY()).toBeLessThan(sea)

      for (let i = 0; i < 30; i++) underwater.update(1 / 60, 0, 'water', sea)
      expect(underwater.amount).toBeGreaterThan(0.95)
      expect(cameraMedium().kind).toBe('water')
      expect(lensCockpitDryNow()).toBe(true)

      // 3. Exterior camera at the waterline outside the cockpit still gets normal per-pixel split and underwater tint.
      camera.position.set(5, -0.1, 5)
      camera.updateMatrixWorld(true)
      underwater.update(1 / 60, 0, 'water', sea)
      expect(lensCockpitDryNow()).toBe(false)
      expect(lensNearSeaNow()).toBe(true)
      expect(cameraMedium().kind).toBe('water')
    } finally {
      underwater.dispose()
    }
  })
})

describe('Cyber cabin cutout covers glass roof, windshield, side windows and doors while hugging exterior hull (#2114)', () => {
  // Production Standard envelope (standard.py / cyber-base.glb) in body space (ground = 0.645, z = -y_blender)
  const STD_GROUND = 0.645
  const STD_TAIL = -2.84145
  const STD_PEAK = 0.50
  const STD_HEIGHT = 1.7938
  const stdRoof = (yb: number) =>
    yb < STD_PEAK
      ? STD_HEIGHT - ((STD_PEAK - yb) * (STD_HEIGHT - 1.363)) / (STD_PEAK - STD_TAIL)
      : yb < 2.18
        ? STD_HEIGHT - ((yb - STD_PEAK) * (STD_HEIGHT - 1.243)) / (2.18 - STD_PEAK)
        : 1.243 - (yb - 2.18) * 0.35
  const stdBelt = (yb: number) => 1.363 + ((yb - STD_TAIL) * (stdRoof(2.57) - 1.363)) / (2.57 - STD_TAIL)
  const stdGlassX = (yb: number, zb: number) => 1.0 - 0.395 * (zb - stdBelt(yb))
  const stdSideX = (yb: number, zb: number) =>
    zb < 0.622 ? 0.987 + ((zb - 0.622) * 0.039) / 0.162 : 1 - (0.013 * (stdBelt(yb) - zb)) / (stdBelt(yb) - 0.622)

  // Class A Offroad / Leviathan hull (#1993 variantPanels.ts + shape.ts)
  const OFF_GROUND = CYBER_DRAWING_GROUND
  const offRoof = variantRoof
  const offBelt = variantBelt
  const offSideX = (yb: number, zb: number) => Math.min(sideGlassX(yb, zb), doorSkinX(zb))

  it('keeps every Standard interior glass, door, dash, and floor point strictly inside CYBER_COCKPIT and exterior hull/wheel-arch points outside', () => {
    for (let yb = -0.85; yb <= 2.13; yb += 0.12) {
      const z = -yb
      const rY = stdRoof(yb) - STD_GROUND
      const gx = stdGlassX(yb, stdRoof(yb)) - 0.036
      for (const fx of [0, 0.5, 0.95]) {
        expect(cockpitDistance(gx * fx, rY - 0.02, z, CYBER_COCKPIT), `std roof z=${z.toFixed(2)} fx=${fx}`).toBeLessThan(0)
        expect(cockpitDistance(-gx * fx, rY - 0.02, z, CYBER_COCKPIT), `std roof -x z=${z.toFixed(2)} fx=${fx}`).toBeLessThan(0)
      }
      if (yb >= -0.80 && yb <= 1.75) {
        const lowZ = stdBelt(yb) + 0.084
        const highZ = stdRoof(yb) - 0.062
        if (highZ > lowZ + 0.02) {
          for (const fy of [0.1, 0.5, 0.9]) {
            const zb = lowZ + (highZ - lowZ) * fy
            expect(cockpitDistance(stdGlassX(yb, zb) - 0.02, zb - STD_GROUND, z, CYBER_COCKPIT), `std sideglass z=${z.toFixed(2)}`).toBeLessThan(0)
          }
        }
      }
      if (yb >= -0.85 && yb <= 1.38) {
        for (const y of [-0.15, 0.0, 0.25, 0.45]) {
          expect(cockpitDistance(stdSideX(yb, y + STD_GROUND) - 0.025, y, z, CYBER_COCKPIT), `std door z=${z.toFixed(2)} y=${y}`).toBeLessThan(0)
        }
      } else if (yb >= 1.40 && yb <= 2.12) {
        for (const y of [0.36, 0.48]) {
          if (y < rY - 0.03) {
            const sx = Math.min(stdGlassX(yb, y + STD_GROUND), stdSideX(yb, y + STD_GROUND)) - 0.025
            expect(cockpitDistance(sx, y, z, CYBER_COCKPIT), `std dash z=${z.toFixed(2)} y=${y}`).toBeLessThan(0)
          }
        }
      }
    }

    // Exterior envelope and front wheel arches must remain outside CYBER_COCKPIT (no outer gap or dry wheel well).
    for (let yb = -2.80; yb <= 2.80; yb += 0.14) {
      const z = -yb
      const rY = stdRoof(yb) - STD_GROUND
      const bY = stdBelt(yb) - STD_GROUND
      expect(cockpitDistance(0, rY + 0.015, z, CYBER_COCKPIT), `std above roof z=${z.toFixed(2)}`).toBeGreaterThan(0)
      for (const y of [-0.25, -0.15, 0.1, 0.4, bY]) {
        expect(cockpitDistance(stdSideX(yb, y + STD_GROUND) + 0.015, y, z, CYBER_COCKPIT), `std outside door z=${z.toFixed(2)} y=${y}`).toBeGreaterThan(0)
      }
      if (rY > bY + 0.05) {
        for (const fy of [0.25, 0.6, 1.0]) {
          const y = bY + (rY - bY) * fy
          expect(cockpitDistance(stdGlassX(yb, y + STD_GROUND) + 0.015, y, z, CYBER_COCKPIT), `std outside glass z=${z.toFixed(2)}`).toBeGreaterThan(0)
        }
      }
      if (yb >= 1.42 && yb <= 2.52) {
        for (const y of [-0.2, 0.05, 0.32]) {
          expect(cockpitDistance(0.85, y, z, CYBER_COCKPIT), `std front arch z=${z.toFixed(2)} y=${y}`).toBeGreaterThan(0)
        }
      }
    }
  })

  it('keeps Behemoth, Tracks (OFFROAD_COCKPIT) and Leviathan 6x6 (LEVIATHAN_COCKPIT) interior cabins dry and exterior flanks uncut', async () => {
    const bed = await makeBed()
    const behemoth = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, 1.5, 0), 0, undefined, CYBER_CONFIG.knobby))
    const tracks = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(6, 1.5, 0), 0, undefined, CYBER_CONFIG.tracks))
    const leviathan = bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(12, 1.8, 0), 0, undefined, CYBER_CONFIG.leviathan))
    expect(behemoth.cockpitCutout()).toBe(OFFROAD_COCKPIT)
    expect(tracks.cockpitCutout()).toBe(OFFROAD_COCKPIT)
    expect(leviathan.cockpitCutout()).toBe(LEVIATHAN_COCKPIT)

    // Offroad (Behemoth & Tracks) interior vs exterior against live #1993 Class A panels
    for (let yb = -0.85; yb <= 2.13; yb += 0.12) {
      const z = -yb
      const rY = offRoof(yb) - OFF_GROUND
      const rx = sideGlassX(yb, offRoof(yb)) - 0.036
      expect(cockpitDistance(0, rY - 0.02, z, OFFROAD_COCKPIT), `offroad roof z=${z.toFixed(2)}`).toBeLessThan(0)
      expect(cockpitDistance(rx * 0.95, rY - 0.02, z, OFFROAD_COCKPIT), `offroad roof edge z=${z.toFixed(2)}`).toBeLessThan(0)
      if (yb >= -0.80 && yb <= 1.75) {
        const lowZ = offBelt(yb) + 0.084
        const highZ = offRoof(yb) - 0.062
        if (highZ > lowZ + 0.02) {
          for (const fy of [0.1, 0.5, 0.9]) {
            const zb = lowZ + (highZ - lowZ) * fy
            expect(cockpitDistance(sideGlassX(yb, zb) - 0.02, zb - OFF_GROUND, z, OFFROAD_COCKPIT), `offroad sideglass z=${z.toFixed(2)}`).toBeLessThan(0)
          }
        }
      }
      const ys = yb <= 1.29 ? [-0.15, 0.1, 0.45] : [0.40, 0.50]
      for (const y of ys) {
        if (y < rY - 0.03) {
          expect(cockpitDistance(offSideX(yb, y + OFF_GROUND) - 0.025, y, z, OFFROAD_COCKPIT), `offroad interior z=${z.toFixed(2)} y=${y}`).toBeLessThan(0)
        }
      }
      expect(cockpitDistance(0, rY + 0.015, z, OFFROAD_COCKPIT), `offroad above roof z=${z.toFixed(2)}`).toBeGreaterThan(0)
      expect(cockpitDistance(doorSkinX(0.2 + OFF_GROUND) + 0.015, 0.2, z, OFFROAD_COCKPIT), `offroad outside flank z=${z.toFixed(2)}`).toBeGreaterThan(0)
    }
    expect(cockpitDistance(0.85, 0.2, -1.6, OFFROAD_COCKPIT), 'offroad front arch').toBeGreaterThan(0)
    expect(cockpitDistance(behemoth.ridePosition.position.x, behemoth.ridePosition.position.y, behemoth.ridePosition.position.z, OFFROAD_COCKPIT), 'behemoth ride eye').toBeLessThanOrEqual(-0.06)
    expect(cockpitDistance(tracks.ridePosition.position.x, tracks.ridePosition.position.y, tracks.ridePosition.position.z, OFFROAD_COCKPIT), 'tracks ride eye').toBeLessThanOrEqual(-0.06)

    // Leviathan 6x6 interior vs exterior (LEVIATHAN_CARRY-transformed #1993 Class A panels)
    const carry = LEVIATHAN_CARRY.elements
    const W6 = carry[0], H6 = carry[5], KA = carry[10], TZ = carry[14], G6 = LEVIATHAN_DRAWING_GROUND
    for (let yb = -0.85; yb <= 2.13; yb += 0.12) {
      const z = KA * -yb + TZ
      const rY = offRoof(yb) * H6 - G6
      const rx = (sideGlassX(yb, offRoof(yb)) - 0.036) * W6
      expect(cockpitDistance(0, rY - 0.025, z, LEVIATHAN_COCKPIT), `lev roof z=${z.toFixed(2)}`).toBeLessThan(0)
      expect(cockpitDistance(rx * 0.95, rY - 0.025, z, LEVIATHAN_COCKPIT), `lev roof edge z=${z.toFixed(2)}`).toBeLessThan(0)
      if (yb >= -0.80 && yb <= 1.75) {
        const lowZ = offBelt(yb) + 0.084
        const highZ = offRoof(yb) - 0.062
        if (highZ > lowZ + 0.02) {
          for (const fy of [0.1, 0.5, 0.9]) {
            const zb = lowZ + (highZ - lowZ) * fy
            expect(cockpitDistance(sideGlassX(yb, zb) * W6 - 0.025, zb * H6 - G6, z, LEVIATHAN_COCKPIT), `lev sideglass z=${z.toFixed(2)}`).toBeLessThan(0)
          }
        }
      }
      const ys = z >= -1.38 ? [-0.18, 0.15, 0.65] : [0.50, 0.60]
      for (const y of ys) {
        if (y < rY - 0.04) {
          expect(cockpitDistance(offSideX(yb, (y + G6) / H6) * W6 - 0.03, y, z, LEVIATHAN_COCKPIT), `lev interior z=${z.toFixed(2)} y=${y}`).toBeLessThan(0)
        }
      }
      expect(cockpitDistance(0, rY + 0.02, z, LEVIATHAN_COCKPIT), `lev above roof z=${z.toFixed(2)}`).toBeGreaterThan(0)
      expect(cockpitDistance(doorSkinX((0.25 + G6) / H6) * W6 + 0.02, 0.25, z, LEVIATHAN_COCKPIT), `lev outside flank z=${z.toFixed(2)}`).toBeGreaterThan(0)
    }
    expect(cockpitDistance(1.05, 0.25, -1.7, LEVIATHAN_COCKPIT), 'lev front arch').toBeGreaterThan(0)
    expect(cockpitDistance(leviathan.ridePosition.position.x, leviathan.ridePosition.position.y, leviathan.ridePosition.position.z, LEVIATHAN_COCKPIT), 'leviathan ride eye').toBeLessThanOrEqual(-0.06)
  })

  it('activates syncCutout() on floating/wave poses and matches isInsideActiveCockpit() across clipped planes and wheel notch', () => {
    waterVehicleCutout.value = 1
    // Floating Cyber at owner-reported pose (y = 0.2, water/wave crest rising from y = 0.0 to y = 1.2)
    const obj = vehicleAt(new THREE.Vector3(497.6, 0.2, 125.3), -0.37, 0.12)
    let waveY = 0.35
    setCutoutSubject(
      () => ({ kind: 'cyber', object: obj, cockpitCutout: () => CYBER_COCKPIT }),
      (_x, y, _z) => Math.abs(y - waveY) < 5,
    )
    expect(syncCutout()).toBe(true)
    expect(activeCockpitTopY()).toBeGreaterThan(1.3)

    // Windshield interior, roof interior, and left door interior are all cut; above-windshield and front wheel arch are not.
    const checkPoints: readonly [number, number, number, boolean, string][] = [
      [0, 0.55, -2.0, true, 'under front windshield'],
      [-0.72, 1.02, -0.5, true, 'under glass roof peak'],
      [-0.90, 0.15, -0.4, true, 'inside port door at waterline'],
      [0.90, 0.15, 0.4, true, 'inside starboard door at waterline'],
      [0, 0.85, -2.0, false, 'in open air above windshield'],
      [0.85, 0.15, -1.75, false, 'inside front wheel arch'],
      [1.04, 0.15, -0.4, false, 'outside exterior steel flank'],
    ]
    const inv = inverseOf(obj)
    for (const [lx, ly, lz, expected, label] of checkPoints) {
      const wp = world(obj, lx, ly, lz)
      expect(insideCockpit(wp.x, wp.y, wp.z, inv, CYBER_COCKPIT), `insideCockpit ${label}`).toBe(expected)
      expect(isInsideActiveCockpit(wp.x, wp.y, wp.z), `isInsideActiveCockpit ${label}`).toBe(expected)
    }

    // High wave crest (+1.4 m) still activates cutout; dry mountain (+20 m away from sea) disables it cleanly.
    waveY = 1.4
    expect(syncCutout()).toBe(true)
    waveY = -20
    expect(syncCutout()).toBe(false)
    const dryPt = world(obj, 0, 0.4, -0.5)
    expect(isInsideActiveCockpit(dryPt.x, dryPt.y, dryPt.z)).toBe(false)
  })
})
