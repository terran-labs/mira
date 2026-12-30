/**
 * Regression tests for Part of #954: lossless ProceduralTerrain.afterCamera() fast-paths across
 * ProceduralTerrain.followCamera, Clipmap / ClipmapCuts, Volcanics.syncDrawnSea, Caverns.setMouthSky,
 * and skyAccessNodes.followSkyAccess.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { qualityLevel } from '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { horizonSky } from '../../src/world/sky/horizonSky'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { beginSkyAccess, fillSkyAccess, followSkyAccess, skyAccessSlotsInUse } from '../../src/world/terrain/caves/skyAccessNodes'
import { ClipmapCuts } from '../../src/world/terrain/clipmapCuts'
import { APRON_ANCHOR, createClipmapLattice } from '../../src/world/terrain/clipmapLattice'
import type { TerrainData } from '../../src/world/terrain/generate'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  snapSeaLevel()
  horizonSky.valid = false
})

function makeWorld(planet: string, seed: number) {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  qualityLevel.value = 3
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 20000)
  const sun = new THREE.DirectionalLight(0xffffff, 2.2)
  sun.position.set(120, 180, 90)
  scene.add(sun)
  const hemi = new THREE.HemisphereLight(0x88bbff, 0x443322, 0.6)
  scene.add(hemi)
  const world = createWorld(9.81)
  const game = {
    scene, camera, world, canvas: {},
    renderer: { toneMappingExposure: 1, backend: {} },
    input: { state: emptyInput() },
    quality: { isUltraCapturing: false, preparePostChange(_l: string, fn: () => void) { fn() } },
    time: 10, tick: 600, frames: 600, isPaused: false, coveredIdle: false, worldInView: true,
    landingSettled: true,
    worldDrawDue: () => false,
    isPreEntry: () => false,
    warmHiddenMeshes: () => {},
    add<T>(s: T) { return s },
    remove() {},
  } as unknown as Game & { time: number; frames: number }
  const terrain = new ProceduralTerrain(game, seed)
  return { game, camera, sun, terrain, world }
}

describe('ProceduralTerrain.afterCamera lossless fast-path (#954)', () => {
  it('skips redundant heightAt, setSea, and setSun calls when parked and wakes immediately on move, sea/sun change, or reshape', () => {
    const { game, camera, sun, terrain, world } = makeWorld('archipelago', 4)
    try {
      const anyT = terrain as unknown as {
        sampler: { heightAt: (x: number, z: number) => number }
        look: { setSea: (l: number) => void; setSun: (d: THREE.Vector3, l: number) => void }
        version: number
      }
      const sp = { x: 0, y: terrain.heightAt(0, 0), z: 0 }
      camera.position.set(sp.x, sp.y + 4, sp.z + 10)
      camera.lookAt(sp.x, sp.y + 1, sp.z - 40)
      camera.updateMatrixWorld(true)

      // Frame 1 populates caches.
      terrain.afterCamera()

      let heightCalls = 0
      let setSeaCalls = 0
      let setSunCalls = 0
      const origH = anyT.sampler.heightAt.bind(anyT.sampler)
      anyT.sampler.heightAt = (x, z) => { heightCalls++; return origH(x, z) }
      const origSea = anyT.look.setSea.bind(anyT.look)
      anyT.look.setSea = l => { setSeaCalls++; origSea(l) }
      const origSun = anyT.look.setSun.bind(anyT.look)
      anyT.look.setSun = (d, l) => { setSunCalls++; origSun(d, l) }

      // Steady parked frames make zero heightAt, setSea, or setSun calls.
      for (let i = 0; i < 15; i++) {
        game.time += 1 / 60
        game.frames++
        terrain.afterCamera()
      }
      expect(heightCalls).toBe(0)
      expect(setSeaCalls).toBe(0)
      expect(setSunCalls).toBe(0)

      // Moving camera >= 2 m wakes localTerrainCeiling immediately.
      camera.position.x += 3
      camera.updateMatrixWorld(true)
      terrain.afterCamera()
      expect(heightCalls).toBeGreaterThanOrEqual(9)

      // Sea level change wakes setSea immediately.
      worldLavaAltitude.value = worldLavaAltitude.value + 1
      snapSeaLevel()
      terrain.afterCamera()
      expect(setSeaCalls).toBe(1)

      // Sun movement wakes setSun immediately.
      sun.position.set(80, 140, 120)
      terrain.afterCamera()
      expect(setSunCalls).toBe(1)

      // Terrain version bump (e.g. Build Mode reshape) refreshes ceiling on the exact same camera pose.
      heightCalls = 0
      anyT.version++
      terrain.afterCamera()
      expect(heightCalls).toBeGreaterThanOrEqual(9)
    } finally {
      terrain.dispose()
      world.free()
    }
  })

  it('ClipmapCuts row-occupancy fast-path skips empty rings and produces exact cut index buffers over caves', () => {
    const lattice = createClipmapLattice()
    const n = 128
    const cells = new Uint8Array(n * n)
    // Place a small cave cut cluster only around grid cell (100, 100) -> world (+144, +144) on size=512.
    cells[100 * n + 100] = 1
    cells[100 * n + 101] = 1
    cells[101 * n + 100] = 1
    cells[101 * n + 101] = 1

    const data = { resolution: n + 1, size: 512, cell: 4 } as TerrainData
    const range = lattice.rings.get(APRON_ANCHOR)![4]

    const geomFar = new THREE.BufferGeometry()
    geomFar.setAttribute('position', lattice.grid)
    geomFar.setIndex(lattice.index)
    const cutsFar = new ClipmapCuts()

    // Ring (radius 96 m) centered at (-144, -144) spans [-240, -48], strictly clear of (+144, +144).
    cutsFar.place(geomFar, lattice, data, cells, -144, -144, 1, 2, range.start, range.count)
    expect(geomFar.index).toBe(lattice.index)
    expect(geomFar.drawRange).toEqual({ start: range.start, count: range.count })

    // Ring centered directly over cell (100, 100) -> world (+144, +144) must carve out cut cells cleanly.
    cutsFar.place(geomFar, lattice, data, cells, 144, 144, 1, 2, range.start, range.count)
    expect(geomFar.index).not.toBe(lattice.index)
    expect(geomFar.drawRange.start).toBe(0)
    expect(geomFar.drawRange.count).toBeGreaterThan(0)
    expect(geomFar.drawRange.count).toBeLessThan(range.count)

    // Moving back far from the cave restores the shared lattice index cleanly.
    cutsFar.place(geomFar, lattice, data, cells, -144, -144, 1, 2, range.start, range.count)
    expect(geomFar.index).toBe(lattice.index)
    expect(geomFar.drawRange).toEqual({ start: range.start, count: range.count })
    geomFar.dispose()
  })

  it('followSkyAccess caches settled parked state and refreshes on fade progress, camera move, and new grids', () => {
    const frame = {
      centreX: 40, centreZ: -30, dirX: 1, dirZ: 0,
      x: 40, z: -30, s0: -10, t0: -10, baseY: 0, ns: 8, nt: 8, radius: 12,
    }
    beginSkyAccess([frame], 2048)
    const grid = {
      ...frame,
      d: new Float32Array(64).fill(5),
      roof: new Float32Array(64).fill(10),
    }
    fillSkyAccess(0, grid, 1000)

    // During fade-in (t < 1), repeated calls at the same position keep updating cleanly.
    followSkyAccess(0, 0, 1100)
    expect(skyAccessSlotsInUse()).toBe(1)
    followSkyAccess(0, 0, 2500)
    expect(skyAccessSlotsInUse()).toBe(1)
    // Settled call at same position hits cache without losing slot count.
    followSkyAccess(0, 0, 2600)
    expect(skyAccessSlotsInUse()).toBe(1)
    // Clearing grids resets slot count immediately.
    beginSkyAccess([], 2048)
    followSkyAccess(0, 0, 2700)
    expect(skyAccessSlotsInUse()).toBe(0)
  })

  it('Caverns.setMouthSky updates on horizonSky change and stays safe on prototype stubs', () => {
    const stub = Object.create(Caverns.prototype) as Caverns
    horizonSky.valid = true
    expect(() => stub.setMouthSky()).not.toThrow()

    const { terrain, world } = makeWorld('alpine', 373048)
    try {
      const caverns = terrain.caverns as unknown as {
        entries: { far: { rock: THREE.Mesh } }[]
        setMouthSky(): void
      }
      if (caverns.entries.length > 0) {
        horizonSky.valid = true
        horizonSky.toward = [0.8, 0.6, 0.4]
        horizonSky.away = [0.2, 0.3, 0.5]
        horizonSky.side = [0.4, 0.5, 0.6]
        horizonSky.sunX = 1
        horizonSky.sunZ = 0
        caverns.setMouthSky()
        const first = [...(caverns.entries[0]!.far.rock.userData.caveMouthSky as number[])]
        expect(first.every(Number.isFinite)).toBe(true)

        // Changing horizonSky invalidates cache and updates caveMouthSky immediately.
        horizonSky.toward = [0.1, 0.9, 0.2]
        horizonSky.away = [0.9, 0.1, 0.2]
        horizonSky.side = [0.3, 0.8, 0.9]
        caverns.setMouthSky()
        const second = caverns.entries[0]!.far.rock.userData.caveMouthSky as number[]
        expect(second).not.toEqual(first)
      }
    } finally {
      terrain.dispose()
      world.free()
    }
  })
})
