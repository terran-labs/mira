/**
 * The headlights' patch on the ground is two meshes, one for each side of the water from the camera (#736). Where all of it
 * lies on one side the other mesh would add black, and is left out (#1549). Leaving out one that is needed takes the light
 * off the ground for a player, so every case here asks the same: does what is left out add nothing at all?
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'
import type { Game, System } from '../../src/core/Game'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { GroundPools, type PoolSource } from '../../src/vehicles/effects/pools'
import type { Terrain } from '../../src/world/Terrain'
import { cameraInWater } from '../../src/world/water/daylight'

const lights = headlightsEnabled.value
afterEach(() => { cameraInWater.value = 0; headlightsEnabled.value = lights })

type Level = (x: number, z: number) => number
const grey = (_x: number, _z: number, out: { r: number; g: number; b: number }) => { out.r = out.g = out.b = .2 }
const eye = new T.Vector3(0, 4, 8)
const lamp = (x: number, y: number, z: number, local = true): PoolSource => {
  const object = new T.Object3D(); object.position.set(x, y, z); object.updateMatrixWorld(true)
  return { object, pose: LAMP_POSES.buggy, size: 1, strength: .5, local }
}

/** How much of a pixel the half beyond the water draws: the shader's own rule (poolMaterial). */
const beyondShare = (depth: number, inWater: number) => { const under = Math.min(1, Math.max(0, depth * 50)); return under + (1 - 2 * under) * inWater }
/** Points on a triangle as shares of its corners: the corners, its sides and its inside. */
const spots = Array.from({ length: 9 }, (_, i) => Array.from({ length: 9 - i }, (_, j) => [i / 8, j / 8, (8 - i - j) / 8])).flat()
/**
 * What the meshes left out would have drawn, with the water at rest and as much lower as a wave can take it: at points all over
 * every triangle that the light reaches, by the shader's own limits, the lamp's spread and its reach.
 */
const missed = (near: T.Mesh, beyond: T.Mesh, inWater: number) => {
  const g = near.geometry, index = g.getIndex()!
  const [at, depth, lamp, axis] = ['position', 'poolWaterDelta', 'poolLamp', 'poolAxis'].map(name => g.getAttribute(name))
  const miss = (deep: number) => Math.max(...[0, WAVE_MAX_AMPLITUDE - .05].map(lower => {
    const share = beyondShare(deep - lower, inWater)
    return Math.max(near.visible ? 0 : 1 - share, beyond.visible ? 0 : share)
  }))
  let most = 0
  for (let k = g.drawRange.start; k < g.drawRange.start + g.drawRange.count; k += 3) {
    const corner = [0, 1, 2].map(n => index.getX(k + n)), [a] = corner, reach = axis.getW(a), cos = lamp.getW(a)
    // A depth inside lies between those of the corners: where these miss nothing, nothing does.
    if (corner.every(v => miss(depth.getX(v)) === 0)) continue
    for (const share of spots) {
      const mix = (of: (v: number) => number) => of(corner[0]) * share[0] + of(corner[1]) * share[1] + of(corner[2]) * share[2]
      const x = mix(v => at.getX(v)) - lamp.getX(a), y = mix(v => at.getY(v)) - lamp.getY(a), z = mix(v => at.getZ(v)) - lamp.getZ(a), far = Math.hypot(x, y, z)
      if (far < reach && x * axis.getX(a) + y * axis.getY(a) + z * axis.getZ(a) > cos * far) most = Math.max(most, miss(mix(v => depth.getX(v))))
    }
  }
  return most
}

const flat = (y: number): Level => () => y
/** Level with the lamps and far to their side: under the patch, and out of their light. */
const beside = (x: number, z: number) => z > -1 && Math.abs(x) > 18
const places: Record<string, { ground: Level; water: Level; lamps: PoolSource[]; halves: number }> = {
  'dry land': { ground: flat(0), water: flat(0), lamps: [lamp(0, 1, 0)], halves: 1 },
  'a lake bed': { ground: flat(-6), water: flat(0), lamps: [lamp(0, -5, 0)], halves: 1 },
  'water no deeper than a wave': { ground: flat(-1), water: flat(0), lamps: [lamp(0, 0, 0)], halves: 2 },
  'a shore': { ground: (_x, z) => 2 + z * .25, water: (_x, z) => Math.max(0, 2 + z * .25), lamps: [lamp(0, 3, 0)], halves: 2 },
  // A tarn 20 m above the sea: each corner is measured from the water over it.
  'two waters, both deep': { ground: x => x < 0 ? 14 : 12, water: x => x < 0 ? 20 : 18, lamps: [lamp(0, 15, 0)], halves: 1 },
  'two waters, one of them shallow': { ground: x => x < 0 ? 14 : 12, water: x => x < 0 ? 20 : 13, lamps: [lamp(0, 15, 0)], halves: 2 },
  // A patch is a whole rectangle round its light, and a shore under one of its dark corners is no reason to draw it twice.
  'a lake bed with the shore beside the car': { ground: (x, z) => beside(x, z) ? 2 : -6, water: (x, z) => beside(x, z) ? 2 : 0, lamps: [lamp(0, -5, 0)], halves: 1 },
  'dry land with a lake beside the car': { ground: (x, z) => beside(x, z) ? -6 : 0, water: flat(0), lamps: [lamp(0, 1, 0)], halves: 1 },
  'a car on the bed and another on land': { ground: x => x < 50 ? -6 : 1, water: x => x < 50 ? 0 : 1, lamps: [lamp(0, -5, 0), lamp(100, 2, 0, false)], halves: 2 },
}

describe('the half of the headlights\' patch that is left out', () => {
  it.each(Object.entries(places))('adds nothing on %s, from either side of the water', (_name, { ground, water, lamps, halves }) => {
    const pools = new GroundPools(4)
    for (const inWater of [0, 1]) {
      cameraInWater.value = inWater
      pools.update(lamps, eye, water, grey, 4, 0, ground)
      pools.leaveIdleHalf(true)
      expect(pools.drawn).toBe(lamps.length)
      expect(missed(pools.mesh, pools.beyond, inWater)).toBe(0)
      expect([pools.mesh, pools.beyond].filter(mesh => mesh.visible)).toHaveLength(halves)
    }
    pools.dispose()
  })

  it.each([['an island in deep water', -6, 1], ['a pond in dry land', 1, -6]])('adds nothing with %s anywhere under the patch', (_name, rest, spot) => {
    const pools = new GroundPools(1), car = lamp(0, rest + 1, 0), reach = LAMP_POSES.buggy.reach
    let once = 0, twice = 0
    // One corner of the patch stands out at a time, so that now and then only the rim of the light touches it.
    for (let x = -reach; x <= reach; x += 4) for (let z = -reach; z <= 4; z += 4) {
      const cx = Math.round(x / 4) * 4, cz = Math.round(z / 4) * 4
      const ground: Level = (px, pz) => Math.abs(px - cx) < 1 && Math.abs(pz - cz) < 1 ? spot : rest
      pools.update([car], eye, (px, pz) => Math.max(0, ground(px, pz)), grey, 4, 0, ground)
      pools.leaveIdleHalf(true)
      expect(missed(pools.mesh, pools.beyond, 0), `at ${cx}, ${cz}`).toBe(0)
      if (pools.mesh.visible && pools.beyond.visible) twice++; else once++
    }
    expect(once).toBeGreaterThan(0)
    expect(twice).toBeGreaterThan(0)
    pools.dispose()
  })

  it('is judged by the light that is drawn: after a parked frame, after a drive into the water and out', () => {
    const pools = new GroundPools(2), car = lamp(0, 1, 0)
    let bed = 0
    const ground = () => bed, water = () => Math.max(0, bed)
    for (const y of [0, 0, 0, -6, -6, 0, 0]) {
      // Light seen through water is laid again every frame, so each frame starts with the camera above it.
      bed = y; car.object.position.y = y + 1; cameraInWater.value = 0
      pools.update([car], eye, water, grey, 4, 0, ground, undefined, undefined, { cacheEpoch: y })
      for (const inWater of [0, 1]) {
        cameraInWater.value = inWater
        pools.leaveIdleHalf(true)
        expect(missed(pools.mesh, pools.beyond, inWater)).toBe(0)
      }
    }
    expect(pools.cacheHits).toBeGreaterThan(0)
    pools.dispose()
  })

  it('is not taken from a covered preparation that shows both before any light is laid', () => {
    const pools = new GroundPools(1)
    pools.mesh.visible = pools.beyond.visible = true
    pools.leaveIdleHalf(true)
    expect(pools.mesh.visible && pools.beyond.visible).toBe(true)
    // Both are one material on one geometry, so whichever comes into view later has its shader.
    expect(pools.beyond.material).toBe(pools.mesh.material)
    expect(pools.beyond.geometry).toBe(pools.mesh.geometry)
    pools.dispose()
  })
})

it.each([['a lake bed', -6], ['dry land', 0]])('misses no light in the frame the camera dips under and the one it comes up, over %s', (_name, bed) => {
  headlightsEnabled.value = true
  const systems: System[] = [], scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const game = {
    scene, camera, renderer: { toneMappingExposure: 1 }, isApplyingQuality: false,
    add(s: System) { systems.push(s); return s }, remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
  } as unknown as Game
  const terrain = {
    size: 400, heightAt: () => bed, normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
    liquidKindAt: () => bed < 0 ? 'water' : null, liquidHeightAt: () => bed < 0 ? 0 : -Infinity,
  } as unknown as Terrain
  const object = new T.Group(); object.position.set(0, bed + .5, 0)
  const other = {
    kind: 'buggy', object, body: { translation: () => object.position, linvel: () => ({ x: 0, y: 0, z: 0 }) }, prevPos: new T.Vector3(), currPos: new T.Vector3(),
    input: { x: 0, y: 0, z: 0, brakes: false, special: false }, colors: { accent: '#40c0ff' }, wheelsGrounded: 4, wingsOpen: false, landedThisStep: false, landingImpact: 0,
    getWheelEffects: () => [-1, 1].flatMap(x => [-1, 1].map(z => ({ grounded: true, point: new T.Vector3(x, bed, z), normal: new T.Vector3(0, 1, 0), slip: 0 }))),
  }
  scene.userData.headlightLevel = 1
  scene.add(object)
  const detach = attachVehicleEffects(game, terrain, other as unknown as Vehicle, { local: false })
  const near = scene.getObjectByName("Other vehicles' headlight pools") as T.Mesh
  const beyond = scene.getObjectByName("Other vehicles' headlight pools beyond the water") as T.Mesh
  for (const inWater of [0, 0, 1, 1, 0, 1, 0]) {
    // As in a frame of the game: the vehicles' effects first, then the water finds the camera's side, then the last word before the draw.
    systems[0]!.update!(.1, 1)
    cameraInWater.value = inWater
    systems[0]!.prepareWorldDraw!()
    expect(near.visible || beyond.visible).toBe(true)
    expect(missed(near, beyond, inWater)).toBe(0)
    expect(near.visible && beyond.visible).toBe(false)
  }
  detach()
})
