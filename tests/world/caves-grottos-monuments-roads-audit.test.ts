import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { clearRetired, retiredCounts } from '../../src/core/retire'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { LavaBankRocks, type BankGround } from '../../src/world/terrain/LavaBankRocks'
import { LavaBankEmbers, emberAt, emberSites } from '../../src/world/terrain/LavaBankEmbers'
import { type BankSources } from '../../src/world/terrain/lavaBanks'
import { MaterializationPad } from '../../src/world/terrain/MaterializationPad'
import { SunkenStructures } from '../../src/world/terrain/SunkenStructureSystem'
import { sunkenGateForceAt } from '../../src/world/terrain/sunkenStructures'
import { SpringCaves } from '../../src/world/terrain/SpringCaves'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { monumentForceAt } from '../../src/world/terrain/monumentLayout'
import { Grottos } from '../../src/world/terrain/Grottos'
import { SpringFlora } from '../../src/world/terrain/springFlora'
import { rasterCauseway } from '../../src/world/terrain/routeSurface'
import { recolourAmbient } from '../../src/world/terrain/caves/mouthSky'
import { cavernSunShare } from '../../src/world/terrain/caves/sunReach'
import { fbm3, smoothMax, smoothMin } from '../../src/world/terrain/caves/field'
import { fieldGradient } from '../../src/world/terrain/caves/surfaceNets'
import { samplePatch, type CavernPlacement, type GroundPatch } from '../../src/world/terrain/caves/cavernShape'
import { caveRockGeometry } from '../../src/world/terrain/caves/rockMaterial'

let world: RAPIER.World | undefined
beforeAll(initPhysics)
afterEach(() => {
  world?.free()
  world = undefined
  clearRetired()
})

describe('caves, grottos, monuments, lava banks, and roads audit', () => {
  it('retires LavaBankRocks InstancedMeshes on rebuild/dispose and guards non-finite camera coordinates', () => {
    clearRetired()
    const scene = new THREE.Scene()
    const rocks = new LavaBankRocks(scene)
    const sources: BankSources = {
      worldSize: 2048,
      strips: [{
        half: 6,
        points: [
          { x: 0, y: 10, z: 0 },
          { x: 40, y: 10, z: 0 },
          { x: 80, y: 10, z: 20 },
        ],
      }],
      discs: [{ x: 10, z: 10, radius: 14, surface: 10 }],
    }
    const ground: BankGround = {
      size: 2048,
      heightAt: (x: number, z: number) => 10 + Math.sin(x * 0.05) * 0.2 + Math.cos(z * 0.05) * 0.2,
      roadDistanceAt: () => 100,
    }
    rocks.rebuild(sources, ground, 42)
    expect(rocks.planted).toBeGreaterThan(0)
    const camera = new THREE.PerspectiveCamera(80, 1.6, 0.2, 2000)
    const at = (x: number, z: number) => {
      camera.position.set(x, 13, z)
      camera.updateMatrixWorld()
      return rocks.update(1 / 60, camera)
    }
    const drawn = at(10, 30)
    expect(drawn).toBeGreaterThan(0)
    // Non-finite camera coordinates must not overwrite cached draw state or drop all rocks.
    expect(at(NaN, 30)).toBe(drawn)
    expect(at(10, Infinity)).toBe(drawn)

    const before = retiredCounts().pending
    rocks.dispose()
    expect(retiredCounts().pending).toBeGreaterThan(before)
  })

  it('retires LavaBankEmbers meshes on dispose and guards non-finite inputs in emberSites, emberAt, and update', () => {
    clearRetired()
    const sources: BankSources = {
      worldSize: 2048,
      strips: [{ half: 6, points: [{ x: 0, y: 5, z: 0 }, { x: 20, y: 5, z: 0 }] }],
      discs: [{ x: 0, z: 0, radius: 12, surface: 5 }],
    }
    expect(emberSites(sources, NaN, 0, 50, 16)).toEqual([])
    expect(emberSites(sources, 0, Infinity, 50, 16)).toEqual([])
    expect(emberSites(sources, 0, 0, NaN, 16)).toEqual([])
    expect(emberSites(sources, 0, 0, 50, NaN)).toEqual([])

    const at = { x: 0, y: 0, z: 0, light: 0 }
    emberAt(NaN, NaN, at)
    expect(Number.isFinite(at.x + at.y + at.z + at.light)).toBe(true)

    const scene = new THREE.Scene()
    const embers = new LavaBankEmbers(scene)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(0, 10, 0)
    cam.updateMatrixWorld()
    embers.update(0.1, sources, cam, 1, { x: 1, y: 0.5, z: 0.2 }, { x: 1, z: 0 })
    embers.update(NaN, sources, cam, NaN, { x: NaN, y: 0, z: 0 }, { x: NaN, z: Infinity })
    embers.update(-5, sources, cam, 1, { x: 1, y: 0.5, z: 0.2 }, { x: 1, z: 0 })
    const rawTime = (embers as unknown as { time: number }).time
    expect(Number.isFinite(rawTime)).toBe(true)
    expect(rawTime).toBeCloseTo(0.1, 6)

    const before = retiredCounts().pending
    embers.dispose()
    expect(retiredCounts().pending).toBeGreaterThanOrEqual(before + 2)
  })

  it('retires MaterializationPad meshes on dispose and guards non-finite dt and glow strength', () => {
    clearRetired()
    const data = generateTerrain(1, defaultTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera()
    const pad = new MaterializationPad(scene, sampler, cam)
    pad.setArrivalGlow(1)
    pad.update(0.25)
    pad.update(NaN)
    pad.update(-1)
    pad.setArrivalGlow(NaN)
    expect(Number.isFinite((pad as unknown as { clockSec: number }).clockSec)).toBe(true)
    expect((pad as unknown as { clockSec: number }).clockSec).toBeCloseTo(0.25, 6)

    const before = retiredCounts().pending
    pad.dispose()
    expect(retiredCounts().pending).toBeGreaterThanOrEqual(before + 2)
  })

  it('guards non-finite coordinates and strength in monumentForceAt and sunkenGateForceAt', () => {
    const alpineData = generateTerrain(4, { ...defaultTerrainSettings(), look: 2 })
    const out = { x: 0, y: 0, z: 0 }
    expect(monumentForceAt(alpineData, 1.0, NaN, 10, 0, out, 1)).toBe(false)
    expect(monumentForceAt(alpineData, 1.0, 0, NaN, 0, out, 1)).toBe(false)
    expect(monumentForceAt(alpineData, 1.0, 0, 10, Infinity, out, 1)).toBe(false)
    expect(monumentForceAt(alpineData, 1.0, 0, 10, 0, out, Infinity)).toBe(false)
    expect(out).toEqual({ x: 0, y: 0, z: 0 })

    const archData = generateTerrain(1, { ...defaultTerrainSettings(), look: 3, dry: 0 })
    expect(sunkenGateForceAt(archData, 0, 1, 1.0, NaN, -5, 0, out, 0, 0, 1)).toBe(false)
    expect(sunkenGateForceAt(archData, 0, 1, 1.0, 0, NaN, 0, out, 0, 0, 1)).toBe(false)
    expect(sunkenGateForceAt(archData, 0, 1, 1.0, 0, -5, NaN, out, 0, 0, 1)).toBe(false)
    expect(sunkenGateForceAt(archData, 0, 1, 1.0, 0, -5, 0, out, 0, 0, Infinity)).toBe(false)
    expect(out).toEqual({ x: 0, y: 0, z: 0 })
  })

  it('guards non-finite dt and syncColliders inputs on Monument, SpringCaves, SunkenStructures, Grottos, and SpringFlora', () => {
    world = createWorld(9.81)
    const data = generateTerrain(1, { ...defaultTerrainSettings(), look: 2 })
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera()

    const monuments = new Monument(scene, world, sampler, cam)
    monuments.syncColliders(0, 0)
    monuments.syncColliders(NaN, Infinity)
    monuments.update(0.1)
    monuments.update(NaN)
    monuments.update(-2)
    expect(Number.isFinite((monuments as unknown as { clock: { value: number } }).clock.value)).toBe(true)
    monuments.dispose()

    const caves = new SpringCaves(scene, world, sampler, cam)
    caves.syncColliders(0, 0)
    caves.syncColliders(NaN, 0)
    caves.update(0.1)
    caves.update(NaN)
    caves.update(-1)
    expect(Number.isFinite((caves as unknown as { clock: { value: number } }).clock.value)).toBe(true)
    caves.dispose()

    const archData = generateTerrain(1, { ...defaultTerrainSettings(), look: 3, dry: 0 })
    const archSampler = new HeightSampler(archData)
    const sunken = new SunkenStructures(scene, world, archSampler, cam)
    sunken.syncColliders(0, 0)
    sunken.syncColliders(NaN, 0)
    sunken.update(0.1)
    sunken.update(NaN)
    sunken.update(-1)
    expect(Number.isFinite((sunken as unknown as { clock: { value: number } }).clock.value)).toBe(true)
    sunken.dispose()

    const grottos = new Grottos(scene, world, sampler, cam, () => -10, () => false)
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0))
    grottos.syncColliders(0, 0)
    grottos.syncColliders(NaN, Infinity)
    expect(() => grottos.interact(body, NaN)).not.toThrow()
    expect(() => grottos.interact(body, -0.5)).not.toThrow()
    grottos.dispose()

    const flora = new SpringFlora(world, 2048)
    flora.register({
      x: 0, y: 0, z: 0, yaw: 0, radius: 1,
      visible: () => true,
      shapes: () => [RAPIER.ColliderDesc.cylinder(1, 0.3)],
      draw: () => {},
    })
    flora.step(body, 0.016)
    expect(() => flora.step(body, NaN)).not.toThrow()
    expect(() => flora.step(body, -1)).not.toThrow()
    expect(flora.blast({ x: NaN, y: 0, z: 0 }, 10, 5)).toBe(0)
    expect(flora.blast({ x: 0, y: 0, z: 0 }, Infinity, 5)).toBe(0)
    expect(flora.blast({ x: 0, y: 0, z: 0 }, 10, Infinity)).toBe(0)
    expect(flora.gust({ x: NaN, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 10, 0.5, 5)).toBe(0)
    expect(flora.gust({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, Infinity, 0.5, 5)).toBe(0)
    expect(flora.pickInCone({ x: NaN, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 10, 0.5)).toBeNull()
    expect(flora.pickInCone({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, Infinity, 0.5)).toBeNull()
    flora.dispose()
  })

  it('guards non-finite inputs across cave helpers and rasterCauseway', () => {
    const outRgb = recolourAmbient([0.3, 0.4, 0.5], [0.8, 0.6, 0.4], NaN, NaN)
    expect(outRgb.every(Number.isFinite)).toBe(true)

    expect(smoothMax(1, 2, NaN)).toBe(2)
    expect(smoothMin(1, 2, NaN)).toBe(1)
    expect(fbm3(1, 2, 3, 7, 0)).toBe(0)
    expect(fbm3(1, 2, 3, 7, -3)).toBe(0)

    const field = new Float32Array(27).fill(NaN)
    const grad = fieldGradient(field, 3, 3, 3, 1, 1, 1, { x: 0, y: 0, z: 0 })
    expect(grad).toEqual({ x: 0, y: -1, z: 0 })
    const cleanField = new Float32Array(27)
    const nanPosGrad = fieldGradient(cleanField, 3, 3, 3, NaN, NaN, NaN, { x: 0, y: 0, z: 0 })
    expect(Number.isFinite(nanPosGrad.x + nanPosGrad.y + nanPosGrad.z)).toBe(true)

    const patch: GroundPatch = {
      ix0: 0, iz0: 0, nx: 3, nz: 3,
      heights: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      volcanic: new Float32Array(9),
    }
    expect(Number.isFinite(samplePatch(patch, patch.heights, 4, 16, NaN, 0, true))).toBe(true)
    expect(Number.isFinite(samplePatch(patch, patch.heights, 4, 16, 0, Infinity, false))).toBe(true)

    const geom = caveRockGeometry('test-rock', {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      volcanic: new Float32Array([0, 0, 0]),
      skin: new Float32Array([0, 0, 0]),
      light: new Float32Array([1, 1, 1]),
      glow: new Float32Array([0, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
      fill: new Float32Array([NaN, -1, 2]),
      mouth: new Float32Array([Infinity, NaN, 0.5]),
    })
    const fillAttr = geom.getAttribute('caveFill').array as Float32Array
    const mouthAttr = geom.getAttribute('caveMouth').array as Float32Array
    expect(Array.from(fillAttr)).toEqual([0, 0, 1])
    expect(Array.from(mouthAttr)).toEqual([0, 0, 0.5])
    geom.dispose()

    const data = generateTerrain(1, defaultTerrainSettings())
    const dummyCavern = { portal: 0, length: 20, x: 0, y: 0, z: 0, dirX: 1, dirZ: 0, bend: 0 } as unknown as CavernPlacement
    expect(cavernSunShare(data, dummyCavern, { x: Infinity, y: 1, z: 0 })).toBe(0)
    expect(cavernSunShare(data, dummyCavern, { x: 0, y: NaN, z: 0 })).toBe(0)

    const causewayOut = new Uint8Array(16).fill(9)
    rasterCauseway([], 0, 1, causewayOut)
    expect(causewayOut.every(v => v === 0)).toBe(true)
  })
})
