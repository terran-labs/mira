/**
 * The ground under the headlights is asked once a place and kept (#1549, effects/poolGround.ts).
 *
 * Bugs these catch:
 *   - light lying on ground that is no longer there: after another world, a rebuilt or edited tile, the world's seam, a new sea
 *     level or a sea that froze;
 *   - the waterline standing still, or the light at the wrong height, because a kept answer was used where the waves or the
 *     camera had changed it;
 *   - the store growing, or making garbage, while a player drives round the world;
 *   - a car parked under water costing as much as a driving one.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { qualityLevel } from '../../src/core/quality'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { DEEP_WATER, PoolGround } from '../../src/vehicles/effects/poolGround'
import { clearActivePoolLight } from '../../src/vehicles/effects/poolLight'
import { GroundPools, type PoolSource } from '../../src/vehicles/effects/pools'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import { waterSeaFrozen } from '../../src/world/water/params'

const savedLamps = headlightsEnabled.value, savedFrozen = waterSeaFrozen.value, savedLevel = qualityLevel.value

afterEach(() => {
  headlightsEnabled.value = savedLamps
  params.set(waterSeaFrozen.def.id, savedFrozen)
  params.set(qualityLevel.def.id, savedLevel)
  clearActivePoolLight()
})

/** A bay: a bank that drops steeply into deep water on one side and runs out flat on the other, with waves, drawn coarser away from the camera. */
function bay() {
  const state = { time: 0, eyeX: 0, eyeZ: 0, raised: 0, asked: 0 }
  const bed = (x: number, z: number) => state.raised + Math.max(-14, Math.min(9, z * (x < 0 ? 1.6 : 0.12) + 1.5 * Math.sin(x * 0.11)))
  const drawn = (x: number, z: number) => bed(x, z) + 0.3 * Math.max(0, Math.min(1, (Math.hypot(x - state.eyeX, z - state.eyeZ) - 20) / 20)) * Math.sin(x + z)
  const wave = (x: number, z: number) => 1.4 * Math.sin(x * 0.2 + z * 0.13 + state.time)
  const terrain = {
    size: 1024, renderCellSize: 4, iceSurfaceLevel: -Infinity,
    lookIndex: () => 1,
    heightAt: bed,
    renderHeightAt: drawn,
    surfaceAt: (x: number, z: number) => { state.asked++; return Math.sin(x * 0.3) + Math.cos(z * 0.2) > 0 ? 'sand' : 'rock' },
    liquidKindAt: (x: number, z: number) => bed(x, z) < 0 ? 'water' : null,
    liquidHeightAt: (x: number, z: number) => bed(x, z) < 0 ? wave(x, z) : -Infinity,
    liquidLevelAt: (x: number, z: number) => bed(x, z) < 0 ? 0 : -Infinity,
    normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
  }
  return { state, terrain: terrain as unknown as Terrain & { surfaceAt(x: number, z: number): string }, drawn, wave }
}

/** How many of the grid's places near the car are asked of the terrain again. */
function askedFor(store: PoolGround): number {
  const before = store.asked
  for (let z = -40; z <= 40; z += 4) for (let x = -40; x <= 40; x += 4) store.sample(x, z)
  return store.asked - before
}
const PLACES = 21 * 21

describe('the store of the ground under the headlights (#1549)', () => {
  it('is empty again in another world', () => {
    const a = bay(), b = bay(), store = new PoolGround()
    b.state.raised = 3
    store.frame(a.terrain, 1, 4, 0, 0)
    expect(askedFor(store)).toBe(PLACES)
    store.frame(a.terrain, 1, 4, 0, 0)
    expect(askedFor(store)).toBeLessThan(PLACES / 16)
    store.frame(b.terrain, 1, 4, 0, 0)
    expect(askedFor(store)).toBe(PLACES)
    store.sample(8, 12)
    expect(store.ground).toBeCloseTo(b.drawn(8, 12), 4)
  })

  it('is empty again when the ground changed', () => {
    const { state, terrain, drawn } = bay(), store = new PoolGround()
    store.frame(terrain, 1, 4, 0, 0)
    askedFor(store)
    state.raised = 2
    store.frame(terrain, 2, 4, 0, 0)
    expect(askedFor(store)).toBe(PLACES)
    store.sample(8, 12)
    expect(store.ground).toBeCloseTo(drawn(8, 12), 4)
  })

  it('takes no more room, makes nothing new and mixes up no places on a drive round the world', () => {
    const { state, terrain, drawn } = bay(), store = new PoolGround()
    const kept = () => Object.values(store).filter((value) => ArrayBuffer.isView(value) || Array.isArray(value)) as { length: number }[]
    store.frame(terrain, 1, 4, 0, 0)
    askedFor(store)
    for (const x of [0, 4]) store.surface(x, 0)
    const before = kept(), sizes = before.map((list) => list.length)
    for (let x = 0; x < 9000; x += 4) {
      state.eyeX = x
      store.frame(terrain, 1, 4, x, 0)
      for (let z = -40; z <= 40; z += 4) { store.sample(x, z); store.surface(x, z) }
      // 512 m on, the same slot belongs to another place.
      if (Math.abs(store.ground - drawn(x, 40)) > 1e-4) expect(store.ground, `x ${x}`).toBeCloseTo(drawn(x, 40), 4)
    }
    expect(kept().every((list, i) => list === before[i])).toBe(true)
    expect(Math.max(...kept().map((list, i) => list.length - sizes[i]))).toBeLessThanOrEqual(2) // the names of the surfaces met
  })

  it('lays the same light as asking every time, on a drive along a shore with waves', () => {
    for (const under of [false, true]) {
      const { state, terrain, drawn, wave } = bay(), store = new PoolGround(), plain = new GroundPools(2), stored = new GroundPools(2)
      const car = new T.Object3D(), pose = LAMP_POSES.buggy, eye = new T.Vector3()
      const source: PoolSource = { object: car, pose, size: 1, strength: 0.45, local: true, near0: 3, near1: 9, farRatio: 1.6 }
      const colour = (kind: string, out: { r: number; g: number; b: number }) => { out.r = kind === 'sand' ? 0.4 : 0.1; out.g = 0.2; out.b = 0.15 }
      const surface = (x: number, z: number) => Math.max(drawn(x, z), terrain.liquidHeightAt!(x, z))
      const sample = { top: (x: number, z: number) => { store.sample(x, z); return Math.max(store.ground, store.liquid) }, bed: (x: number, z: number) => { store.sample(x, z); return store.ground } }
      try {
        let laid = 0
        for (let frame = 0; frame < 120; frame++) {
          const x = -30 + frame * 0.55, z = under ? -12 : 7
          state.time = frame * 0.31
          car.position.set(x, drawn(x, z) + 1, z)
          car.rotation.set(0, Math.PI * (under ? 1.1 : 0.2), 0)
          car.updateMatrixWorld(true)
          eye.set(x + 5, car.position.y + 3, z + 4); state.eyeX = eye.x; state.eyeZ = eye.z
          expect(store.frame(terrain, 1, 4, eye.x, eye.z)).toBe(true)
          plain.update([source], eye, surface, (px, pz, out) => colour(terrain.surfaceAt(px, pz), out), 4, -512, drawn, undefined, undefined, { cacheEpoch: 1 })
          stored.update([source], eye, sample.top, (px, pz, out) => colour(store.surface(px, pz), out), 4, -512, sample.bed, undefined, undefined, { cacheEpoch: 1, waveAt: wave })
          expect(stored.drawn).toBe(1)
          expect(stored.lastVertexCount).toBe(plain.lastVertexCount)
          laid += stored.lastVertexCount
          const geometry = (pools: GroundPools) => pools.mesh.geometry
          for (const name of ['position', 'poolSlope', 'poolStrength', 'poolBeneath', 'poolTint', 'poolWaterDelta']) {
            const a = geometry(plain).getAttribute(name), b = geometry(stored).getAttribute(name)
            let worst = 0
            for (let i = 0; i < plain.lastVertexCount; i++) for (let k = 0; k < a.itemSize; k++) {
              let p = a.getComponent(i, k), q = b.getComponent(i, k)
              // The shader asks no more than whether a place is 40 cm under.
              if (name === 'poolWaterDelta' && p > 0.4 && q > 0.4) p = q = 0.4
              worst = Math.max(worst, Math.abs(p - q))
            }
            expect(worst, `${name}, frame ${frame}, ${under ? 'under water' : 'on the bank'}`).toBeLessThan(2e-4)
          }
        }
        expect(store.asked, 'kept answers are used').toBeLessThan(laid * 0.2)
      } finally { plain.dispose(); stored.dispose() }
    }
  })

  it('leaves the light of a car parked in deep water as it lies, and follows the waves over shallow ground', () => {
    const lay = (bedAt: (x: number, z: number) => number, waveAt: (x: number) => number) => {
      const pools = new GroundPools(2), car = new T.Object3D(), pose = LAMP_POSES.buggy
      try {
        car.position.set(0, bedAt(0, 0) + pose.restHeight - pose.y, 0)
        car.updateMatrixWorld(true)
        const source: PoolSource = { object: car, pose, size: 1, strength: 0.45, local: true }, eye = new T.Vector3(3, car.position.y + 2, 6)
        const tint = (_x: number, _z: number, out: { r: number; g: number; b: number }) => { out.r = out.g = out.b = 0.2 }
        let frame = 0
        const surface = () => waveAt(frame)
        for (; frame < 6; frame++) pools.update([source], eye, surface, tint, 4, -512, bedAt, undefined, undefined, { cacheEpoch: 1 })
        expect(pools.drawn).toBe(1)
        return pools.cacheHits
      } finally { pools.dispose() }
    }
    expect(lay(() => -DEEP_WATER - 8, (frame) => Math.sin(frame))).toBe(5)
    expect(lay((_x, z) => -DEEP_WATER - 8 - z * 0.9, (frame) => Math.sin(frame))).toBe(0)
  })

  it('is emptied by everything that changes the ground or the water in a running game', () => {
    headlightsEnabled.value = false
    params.set(qualityLevel.def.id, 2)
    const { state, terrain } = bay(), systems: System[] = [], scene = new T.Scene(), camera = new T.PerspectiveCamera(), car = new T.Group()
    scene.userData.headlightLevel = 1
    car.position.set(0, terrain.heightAt(0, 30) + LAMP_POSES.buggy.restHeight, 30)
    camera.position.set(4, car.position.y + 3, 36)
    scene.add(car); scene.updateMatrixWorld(true); camera.updateMatrixWorld(true)
    const game = {
      scene, camera, frames: 1, renderer: { toneMappingExposure: 1 },
      add(s: System) { systems.push(s); return s },
      remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
    } as unknown as Game
    let rebuilt: (() => void) | null = null
    Object.assign(terrain, { onRegenerate: (run: () => void) => { rebuilt = run; return () => { rebuilt = null } } })
    const vehicle = {
      kind: 'buggy', object: car, body: { translation: () => car.position, linvel: () => ({ x: 0, y: 0, z: 0 }) },
      prevPos: new T.Vector3(), currPos: new T.Vector3(), input: { x: 0, y: 0, z: 0, brakes: false, special: false }, colors: { accent: '#40c0ff' },
      wheelsGrounded: 4, wingsOpen: false, landedThisStep: false, landingImpact: 0, zorbed: false,
    } as unknown as Vehicle
    const detach = attachVehicleEffects(game, terrain, vehicle, { local: true })
    try {
      const world = systems[0] as unknown as { update(dt: number): void; shift(dx: number, dz: number): void; pools: GroundPools }
      // Each step turns the car a little, so that the patches are laid anew.
      const asks = () => { car.rotation.y += 0.01; car.updateMatrixWorld(true); state.asked = 0; world.update(0.016); return state.asked }
      world.update(1)
      expect(world.pools.drawn).toBe(1)
      const all = world.pools.lastVertexCount / 8
      asks()
      for (const [what, change] of [
        ['a rebuilt or edited tile', () => rebuilt!()],
        ["the world's seam", () => world.shift(4, 0)],
        ['a frozen sea', () => params.set(waterSeaFrozen.def.id, !waterSeaFrozen.value)],
      ] as const) {
        expect(asks(), `before ${what}`).toBeLessThan(all)
        change()
        expect(asks(), what).toBeGreaterThan(all)
      }
    } finally { detach() }
  })
})
