import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import {
  BENTHIC_HEADROOM, BENTHIC_KIND, BENTHIC_STRIDE, MIN_BENTHIC_DEPTH, benthicSolid, buildBenthicLayout,
} from '../../src/world/terrain/benthic'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { REEF_KIND_HEIGHT } from '../../src/world/terrain/reefShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterClarity } from '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'
import { waterPlantWake } from '../../shared/previewParams'
// Issue 465's preview on, as the beta has it: what these hold is its behaviour.
waterPlantWake.value = 1

beforeAll(initPhysics)
afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
  params.set(qualityLevel.def.id, qualityLevel.def.default)
  params.set(waterClarity.def.id, waterClarity.def.default)
})

describe('deep-seafloor benthic rock spires and coral formations', () => {
  it('places deterministic rock spires and coral groves only in deep ocean water', () => {
    applyPlanet('archipelago', 17)
    const arch = sharedTerrain(17, currentTerrainSettings())
    const a = buildBenthicLayout(arch, 0, 1)
    const b = buildBenthicLayout(arch, 0, 1)
    expect(a.instances).toEqual(b.instances)
    expect(a.colliders).toEqual(b.colliders)

    const count = a.instances.length / BENTHIC_STRIDE
    expect(count).toBeGreaterThan(80)

    // Bugs this catches: a spire, arch or tall coral with no collider (driven straight
    // through, #145), a collider where nothing is drawn, and a formation breaching the sea.
    let solid = 0
    let sawCoral = false
    let sawSpire = false
    let sawArch = false
    for (let i = 0; i < count; i++) {
      const y = a.instances[i * BENTHIC_STRIDE + 1]
      const scale = a.instances[i * BENTHIC_STRIDE + 3]
      const kind = a.instances[i * BENTHIC_STRIDE + 5]
      expect(Number.isFinite(y) && Number.isFinite(scale)).toBe(true)
      expect(-y).toBeGreaterThanOrEqual(MIN_BENTHIC_DEPTH - 1e-4)
      expect(REEF_KIND_HEIGHT[kind] * scale).toBeLessThanOrEqual(-y - BENTHIC_HEADROOM + 1e-4)
      if (benthicSolid(kind, scale)) {
        const c = a.colliders[solid++]
        expect(c).toMatchObject({ index: i, kind })
        expect([Math.fround(c.x), Math.fround(c.z)]).toEqual([a.instances[i * BENTHIC_STRIDE], a.instances[i * BENTHIC_STRIDE + 2]])
        expect(Math.fround(c.scale)).toBe(scale)
        expect(Math.fround(c.girth)).toBe(a.instances[i * BENTHIC_STRIDE + 6])
      }
      if (kind >= BENTHIC_KIND.tableCoral) sawCoral = true
      if (kind === BENTHIC_KIND.rockSpire) sawSpire = true
      if (kind === BENTHIC_KIND.coralArch) sawArch = true
    }
    expect(a.colliders.length).toBe(solid)
    expect(sawCoral).toBe(true)
    expect(sawSpire).toBe(true)
    expect(sawArch).toBe(true)
    expect(benthicSolid(BENTHIC_KIND.rockSpire, 0.5) && benthicSolid(BENTHIC_KIND.coralArch, 0.9) && benthicSolid(BENTHIC_KIND.tubeCoral, 1.6)).toBe(true)

    const half = buildBenthicLayout(arch, 0, 0.35)
    expect(half.instances.length).toBeLessThan(a.instances.length)

    // Biome differentiation: Swamp/Mire highlights anemones & hydro chimneys; Tropical Archipelago has diverse coral flora.
    applyPlanet('swamp', 9)
    const swamp = sharedTerrain(9, currentTerrainSettings())
    const swampOut = buildBenthicLayout(swamp, 0, 1)
    expect(swampOut.look).toBe(8)
    const swampKinds = new Set<number>()
    for (let i = 0; i < swampOut.instances.length; i += BENTHIC_STRIDE) swampKinds.add(swampOut.instances[i + 5])
    expect(swampKinds.has(BENTHIC_KIND.anemoneCrown)).toBe(true)
    expect(swampKinds.has(BENTHIC_KIND.hydroChimney)).toBe(true)

    applyPlanet('volcanic', 1)
  })

  it('grows no mushrooms under water (#186)', () => {
    for (const [planet, seed] of [['archipelago', 17], ['swamp', 9]] as const) {
      applyPlanet(planet, seed)
      const out = buildBenthicLayout(sharedTerrain(seed, currentTerrainSettings()), 0, 1)
      for (let i = 0; i < out.instances.length; i += BENTHIC_STRIDE) {
        expect(out.instances[i + 5], `${planet} formation ${i / BENTHIC_STRIDE}`).not.toBe(BENTHIC_KIND.seaMushroom)
      }
    }
    applyPlanet('volcanic', 1)
  })

  it('produces zero formations on dry Moon and omits tropical corals on frozen Ice Moon', () => {
    applyPlanet('moon', 3)
    const moon = sharedTerrain(3, currentTerrainSettings())
    const dryOut = buildBenthicLayout(moon, 0, 1)
    expect(dryOut.instances.length).toBe(0)
    expect(dryOut.colliders.length).toBe(0)

    applyPlanet('ice', 5)
    const ice = sharedTerrain(5, currentTerrainSettings())
    const iceOut = buildBenthicLayout(ice, 0, 1)
    const count = iceOut.instances.length / BENTHIC_STRIDE
    expect(count).toBeGreaterThan(20)
    for (let i = 0; i < count; i++) {
      const kind = iceOut.instances[i * BENTHIC_STRIDE + 5]
      expect(kind).toBeLessThan(BENTHIC_KIND.tableCoral)
    }
    applyPlanet('volcanic', 1)
  })

  it('frustum-culls behind the camera underwater, caps underwater maxDist, and trims mobile density & receiveShadow (#445)', () => {
    applyPlanet('archipelago', 17)
    snapSeaLevel()
    const data = sharedTerrain(17, currentTerrainSettings())
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 1000)
    camera.updateProjectionMatrix()

    params.set(qualityLevel.def.id, 3)
    params.set(qualityProfile.def.id, 2)
    const desktopReef = new BenthicReef(scene, world, new HeightSampler(data), camera)
    const desktopMeshes: THREE.InstancedMesh[] = []
    scene.getObjectByName('benthic-reef')!.traverse(o => { if (o instanceof THREE.InstancedMesh) desktopMeshes.push(o) })
    const desktopCount = desktopMeshes.reduce((sum, m) => sum + m.count, 0)
    expect(desktopMeshes.length).toBeGreaterThan(0)
    for (const m of desktopMeshes) expect(m.receiveShadow, m.name).toBe(true)
    desktopReef.dispose()

    params.set(qualityProfile.def.id, 1)
    const mobileReef = new BenthicReef(scene, world, new HeightSampler(data), camera)
    mobileReef.setDrawDistance(240)
    const mobileMeshes: THREE.InstancedMesh[] = []
    scene.getObjectByName('benthic-reef')!.traverse(o => { if (o instanceof THREE.InstancedMesh) mobileMeshes.push(o) })
    const mobileCount = mobileMeshes.reduce((sum, m) => sum + m.count, 0)
    expect(mobileCount).toBeLessThan(desktopCount)
    expect(mobileMeshes.length).toBeGreaterThan(0)
    for (const m of mobileMeshes) expect(m.receiveShadow, m.name).toBe(false)

    // Pick a benthic patch with a bounding sphere and place the submerged camera outside its +16 m margin.
    const patch = mobileMeshes.find(m => m.count > 0 && m.boundingSphere)!
    const sp = patch.boundingSphere!
    const distFromCenter = sp.radius + 32
    camera.position.set(sp.center.x, -4, sp.center.z + distFromCenter)
    camera.lookAt(sp.center.x, -4, sp.center.z)
    params.set(waterClarity.def.id, 20)
    mobileReef.update(.025)
    expect(patch.visible).toBe(true)

    // Rotating 180 degrees away underwater culls the patch behind the camera.
    camera.lookAt(sp.center.x, -4, sp.center.z + distFromCenter + 100)
    mobileReef.update()
    expect(mobileReef['rockMode'].w, 'Chimney heat advanced during a paused redraw').toBe(.025)
    expect(patch.visible).toBe(false)

    // Beer-Lambert underwater cap: beyond mobile cap (max(70, clarity*3.4)) culls even in front.
    params.set(waterClarity.def.id, 10)
    camera.position.set(sp.center.x, -4, sp.center.z + sp.radius + 90)
    camera.lookAt(sp.center.x, -4, sp.center.z)
    mobileReef.update()
    expect(patch.visible).toBe(false)

    // Raising clarity expands underwater reach and restores visibility.
    params.set(waterClarity.def.id, 35)
    mobileReef.update()
    expect(patch.visible).toBe(true)

    mobileReef.dispose()
    world.free()
    applyPlanet('volcanic', 1)
  })
})
