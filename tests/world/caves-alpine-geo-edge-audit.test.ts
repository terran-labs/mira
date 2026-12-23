import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RETIRE_FRAMES, freeRetired } from '../../src/core/retire'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { grottoEasterEggPlacement } from '../../src/world/terrain/caves/grottoEasterEggs'
import { buildFindGeometry, type CaveFind } from '../../src/world/terrain/caves/caveFinds'
import { glowWormLampsOffUniform, resetGlowWormLampsOff, stepGlowWormLampsOff } from '../../src/world/terrain/caves/cavernCrystals'
import { hasSkylightAt } from '../../src/world/terrain/caves/skyAccess'
import { beginSkyAccess, fillSkyAccess, followSkyAccess, skyAccessHere } from '../../src/world/terrain/caves/skyAccessNodes'
import { acesDisplay, openGroundTarget, sampleGrid, skyAccess, type AccessGrid } from '../../src/world/terrain/caves/skyAccessParams'
import { terrainNormalAt, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { alpineGeomorph } from '../../src/world/terrain/alpineGeo/geomorph'
import { CavernHangout, cavernFormationPoint } from '../../src/bots/play/CavernHangout'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import type { TerrainData } from '../../src/world/terrain/generate'

function minimalCavern(overrides: Partial<CavernPlacement> = {}): CavernPlacement {
  return {
    x: 0, z: 0, y: 0, dirX: 1, dirZ: 0,
    length: 58, bend: 8, tunnelHalf: 6.5, tunnelHeight: 6.2,
    chamberLong: 19, chamberWide: 16, chamberHeight: 12,
    apron: 12, portal: 8, centreX: 30, centreZ: 4, clearRadius: 50, seed: 42,
    ground: { ix0: 0, iz0: 0, nx: 2, nz: 2, heights: new Float32Array(4), volcanic: new Float32Array(4) },
    ...overrides,
  }
}

describe('caves, alpineGeo, and CavernHangout reliability audit regressions', () => {
  afterEach(() => {
    resetGlowWormLampsOff()
  })

  it('Caverns.dispose retires precompile warm meshes and place() ignores non-finite camera positions', () => {
    const fake = Object.create(Caverns.prototype) as Record<string, unknown>
    const warmA = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
    const warmB = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 1)
    let disposedA = false
    let disposedB = false
    warmA.addEventListener('dispose' as never, () => { disposedA = true })
    warmB.addEventListener('dispose' as never, () => { disposedB = true })

    fake.clear = () => {}
    fake.findWarm = warmA
    fake.crystalWarm = warmB
    fake.crystalMat = null
    fake.findMat = null
    fake.group = new THREE.Group()
    fake.scene = new THREE.Scene()
    ;(fake as unknown as Caverns).dispose()
    for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired({})
    expect(disposedA).toBe(true)
    expect(disposedB).toBe(true)

    const ground = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
    ground.position.set(10, 0, 20)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(Number.NaN, 5, 10)
    fake.entries = [{
      placement: minimalCavern(),
      near: null,
      far: { ground, rock: ground },
      top: 10,
      lodDSq: 1000,
      topAngleInvR: -1,
      horizBase: 0,
    }]
    fake.camera = cam
    fake.sampler = { data: { size: 2048 } }
    ;(fake as unknown as { place(): void }).place()
    expect(ground.position.x).toBe(10)
    expect(ground.position.z).toBe(20)
  })

  it('grottoEasterEggPlacement returns null instead of NaN when deepPocket.pocketRadius is too narrow', () => {
    const c = minimalCavern({
      descent: { startS: 45, levelS: 90, drop: 12, bend: 6, cathedral: true },
      branches: [{
        startS: 80, startT: 6, dirS: 1, dirT: 0,
        length: 25, halfWidth: 6, height: 8,
        pocketRadius: 11,
        pocketHeight: 14,
      }],
    })
    const egg = grottoEasterEggPlacement(c)
    expect(egg).toBeNull()
  })

  it('caveFinds slab geometry guards invalid surface extent without producing NaN vertices', () => {
    const find: CaveFind = {
      family: 'slab', x: 0, y: 2, z: 0, nx: 0, ny: 0, nz: 1,
      size: 1.2, twist: 0, colour: { r: 0.8, g: 0.8, b: 0.9 }, accent: { r: 0.6, g: 0.7, b: 0.9 },
      seed: 123, variant: 0,
      surface: { ext: 0, h: new Float32Array(13 * 13) },
    }
    const g = buildFindGeometry([find], 0)
    expect(g.positions.length).toBeGreaterThan(0)
    for (let i = 0; i < g.positions.length; i++) {
      expect(Number.isFinite(g.positions[i])).toBe(true)
    }
  })

  it('stepGlowWormLampsOff and resetGlowWormLampsOff ignore NaN inputs without poisoning uniform state', () => {
    resetGlowWormLampsOff(0.5)
    expect(Number.isFinite(stepGlowWormLampsOff(Number.NaN))).toBe(true)
    expect(Number.isFinite(glowWormLampsOffUniform.value)).toBe(true)
    resetGlowWormLampsOff(Number.NaN)
    expect(Number.isFinite(glowWormLampsOffUniform.value)).toBe(true)
  })

  it('hasSkylightAt wraps world-space skylights across the toroidal wrap seam', () => {
    const c = minimalCavern({
      skylights: [{ x: -1022, z: 0, radius: 6 } as never],
    })
    expect(hasSkylightAt(c, 0, 0, 1022, 0, 2048)).toBe(true)
    expect(hasSkylightAt(c, 0, 0, 0, 0, 2048)).toBe(false)
  })

  it('skyAccessParams and skyAccessNodes guard non-finite floor, open, exposure, and clock inputs', () => {
    expect(Number.isFinite(openGroundTarget(Number.NaN, 0.02))).toBe(true)
    expect(Number.isFinite(openGroundTarget(0.03, Number.NaN))).toBe(true)
    expect(acesDisplay(Number.NaN)).toBe(0)
    expect(skyAccess(10, 12, Number.NaN)).toBeGreaterThan(0)
    expect(Number.isFinite(skyAccess(10, Number.NaN, 0.05))).toBe(true)

    const grid: AccessGrid = {
      x: 0, z: 0, dirX: 1, dirZ: 0, s0: 0, t0: 0, ns: 2, nt: 2, baseY: 0,
      centreX: 0, centreZ: 0, radius: 20,
      d: new Float32Array([5, 5, 5, 5]),
      roof: new Float32Array([10, 10, 10, 10]),
    }
    expect(sampleGrid(grid, grid.d, Number.NaN, 0)).toBe(0)
    beginSkyAccess([grid], 2048)
    fillSkyAccess(0, grid, Number.NaN)
    followSkyAccess(0, 0, Number.NaN)
    expect(Number.isFinite(skyAccessHere(0, 1, 0, Number.NaN))).toBe(true)
  })

  it('realHoles terrainSurfaceAt and terrainNormalAt return finite values on non-finite coordinates', () => {
    const data = {
      resolution: 5,
      cell: 4,
      size: 16,
      heights: new Float32Array(25),
    } as unknown as TerrainData
    expect(Number.isFinite(terrainSurfaceAt(data, Number.NaN, 0))).toBe(true)
    const normal = terrainNormalAt(data, Number.NaN, Number.POSITIVE_INFINITY)
    expect(normal.every(Number.isFinite)).toBe(true)
    expect(Math.hypot(normal[0], normal[1], normal[2])).toBeCloseTo(1, 5)
  })

  it('alpineGeomorph safely returns null on degenerate zero-span or non-positive spacing grids', () => {
    expect(alpineGeomorph({ resolution: 1, cell: 4, size: 0, heights: new Float32Array(1) }, { seed: 1, pads: [], padClear: 60 })).toBeNull()
    expect(alpineGeomorph({ resolution: 9, cell: 0, size: 32, heights: new Float32Array(81) }, { seed: 1, pads: [], padClear: 60 })).toBeNull()
  })

  it('CavernHangout guards non-finite clock/angle inputs and clears retained people references on clear()', () => {
    const c = minimalCavern()
    const pt = cavernFormationPoint(c, Number.NaN, Number.NaN)
    expect(Number.isFinite(pt.x)).toBe(true)
    expect(Number.isFinite(pt.z)).toBe(true)

    const hangout = new CavernHangout('audit')
    const terrain = { size: 2048, wrapSize: 2048, data: { caverns: [c] } } as never
    const fakePerson = { body: { isValid: () => true } } as never
    hangout.update(Number.NaN, terrain, [], [fakePerson], true, () => {})
    expect(Number.isFinite((hangout as unknown as { nextAt: number }).nextAt)).toBe(true)
    hangout.clear()
    expect((hangout as unknown as { people: unknown[] }).people).toHaveLength(0)
  })
})
