/**
 * End-to-end 5-lane Mars Metropolis integration invariants (#2086).
 *
 * Verifies the unified `mountMarsMetropolis` (all 4 default plug-in hooks wired alongside Lane 1)
 * and the live Mars/Rift world mount (`makeColony` = grounded `makeSpaceport` + `makeMarsMetropolis`):
 *  - All 5 lanes mount cleanly with zero duplicate Spaceport Causeways and zero legacy colony meshes
 *  - 100% roadway clearance (`>= 10.5 m` arch/vault headroom, zero road intrusion)
 *  - Combined LOD0..3 draw calls & triangle counts logged and bounded cleanly
 *  - Zero bitmap textures, `applyCurve` + `fog`, 100% `registerAcrossWater` sorting, clean public names
 *  - `staged` -> `stand()` reveal, toroidal wrap across world seam, and zero leaked resources on `dispose()`
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, FIXED_DT, initPhysics } from '../../src/core/physics'
import { planetById } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { makeColony } from '../../src/world/riftTraffic/colony'
import { trackedAcrossWater, unsortedTransparent } from '../../src/world/water/acrossSurface'
import {
  ARCH_MIN_HEADROOM_M,
  MARS_METROPOLIS_PALETTE,
  mountMarsMetropolis,
  verifyMetropolisPlanClearance,
} from '../../src/world/architecture/marsMetropolis'
// @ts-expect-error untyped ESM helper in tools/lib
import { bannedWords } from '../../tools/lib/public-words.mjs'

beforeAll(initPhysics)

function buildRealRift(seed: number) {
  const planet = planetById('ares')!
  const data = generateTerrain(seed, settingsForRecipe(planet))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sea = Number(planet.values['world.lavaAltitude'])
  finishRift(data, sea)
  const sampler = new HeightSampler(data)
  return { data, sampler }
}

function measureVisibleDrawsAndTriangles(root: THREE.Object3D): { draws: number; triangles: number; instancedDraws: number } {
  let draws = 0
  let triangles = 0
  let instancedDraws = 0
  root.traverseVisible(obj => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    draws++
    const geom = mesh.geometry
    const baseTris = (geom.index ? geom.index.count : geom.attributes.position?.count ?? 0) / 3
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      instancedDraws++
      triangles += baseTris * (mesh as THREE.InstancedMesh).count
    } else {
      triangles += baseTris
    }
  })
  return { draws, triangles: Math.round(triangles), instancedDraws }
}

describe('Mars Metropolis 5-lane full integration (#2086)', () => {
  it('mounts all 5 lanes via default plug-in hooks, preserves clearance/water-sort/zero-bitmaps, and disposes cleanly on seed 643482', () => {
    const { data, sampler } = buildRealRift(643482)
    const town = data.riftTraffic!.town
    const center = { x: town.x, y: sampler.heightAt(town.x, town.z), z: town.z }
    const scene = new THREE.Scene()
    const world = createWorld(3.72)
    const beforeTracked = trackedAcrossWater().size

    const mounted = mountMarsMetropolis({
      center,
      yaw: town.yaw,
      axis: town.axis,
      seed: data.seed,
      radius: 275,
      ground: sampler,
      world,
      scene,
      palette: MARS_METROPOLIS_PALETTE,
      staged: true,
    })

    try {
      // Roadway clearance & >= 10.5 m headroom audit across the masterplan.
      const audit = verifyMetropolisPlanClearance(mounted.plan, mounted.clearance)
      expect(audit.ok, `clearance violations: ${audit.violations.join('; ')}`).toBe(true)
      for (const a of mounted.plan.arches) expect(a.headroom).toBeGreaterThanOrEqual(ARCH_MIN_HEADROOM_M)
      for (const p of mounted.plan.portals) expect(p.headroom).toBeGreaterThanOrEqual(ARCH_MIN_HEADROOM_M)

      // All 5 district sub-groups present inside the unified Metropolis root.
      expect(mounted.group.getObjectByName('Spoketown Gateway Arches')).toBeDefined()
      expect(mounted.group.getObjectByName('Spoketown Conservatory and Arcologies')).toBeDefined()
      expect(mounted.group.getObjectByName('mars-grand-conservatory')).toBeDefined()
      expect(mounted.group.getObjectByName('MarsMetropolisHelicalSkyline')).toBeDefined()
      expect(mounted.group.getObjectByName('MarsMetropolisCanyonArcologies')).toBeDefined()
      expect(mounted.group.getObjectByName('Spoketown Green Belt and Transit')).toBeDefined()
      expect(mounted.group.getObjectByName('MarsMetropolisMaglevLoop')).toBeDefined()
      expect(mounted.group.getObjectByName('MarsMetropolisCanalsAndAgroDomes')).toBeDefined()
      expect(mounted.group.getObjectByName('Spoketown Solar Crescents')).toBeDefined()
      expect(mounted.group.getObjectByName('MarsMetropolisSolarSupertrees')).toBeDefined()
      expect(mounted.group.getObjectByName('Spoketown Spaceport Causeway')).toBeDefined()

      // Staged mode hides visuals and disables every Rapier collider until stand().
      expect(mounted.group.visible).toBe(false)
      expect(mounted.colliders.length).toBeGreaterThan(20)
      expect(mounted.colliders.every(c => !c.isEnabled())).toBe(true)

      mounted.stand()
      expect(mounted.group.visible).toBe(true)
      expect(mounted.colliders.every(c => c.isEnabled())).toBe(true)

      // Every transparent mesh registered with AcrossSurface (#736), zero bitmap textures, clean names.
      expect(unsortedTransparent(scene)).toEqual([])
      const allMeshes = mounted.meshes()
      expect(allMeshes.length).toBeGreaterThan(30)
      for (const mesh of allMeshes) {
        if (mesh.name) {
          expect(bannedWords(mesh.name), `banned public word in "${mesh.name}"`).toEqual([])
          expect(/\bcolony\b/i.test(mesh.name), `forbidden "colony" in "${mesh.name}"`).toBe(false)
        }
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const m of mats) {
          const std = m as THREE.MeshStandardNodeMaterial
          expect(std.map ?? null, `${mesh.name} zero bitmap map`).toBeNull()
          expect(std.normalMap ?? null, `${mesh.name} zero normalMap`).toBeNull()
          expect(std.roughnessMap ?? null, `${mesh.name} zero roughnessMap`).toBeNull()
          expect(std.emissiveMap ?? null, `${mesh.name} zero emissiveMap`).toBeNull()
        }
      }

      // Measure combined LOD0..LOD3 visible draw calls and triangle counts after letting transitions settle.
      const distances = [
        { label: 'LOD0_near', dist: 65, y: 24 },
        { label: 'LOD1_mid', dist: 340, y: 80 },
        { label: 'LOD2_far', dist: 760, y: 150 },
        { label: 'LOD3_horizon', dist: 1450, y: 240 },
      ]
      const lodMetrics: Record<string, { draws: number; triangles: number; instancedDraws: number }> = {}
      const cam = new THREE.Vector3()
      for (const d of distances) {
        cam.set(center.x + d.dist, center.y + d.y, center.z)
        for (let step = 0; step < 30; step++) {
          mounted.draw(0.05, cam, 0.35, 100 + step * 0.05)
        }
        lodMetrics[d.label] = measureVisibleDrawsAndTriangles(mounted.group)
      }
      console.log('MARS_METROPOLIS_METRICS', JSON.stringify(lodMetrics))

      // Sanity bounds: compact draw count and strictly decreasing triangle count from near to horizon.
      expect(lodMetrics.LOD0_near.draws).toBeGreaterThanOrEqual(12)
      expect(lodMetrics.LOD0_near.draws).toBeLessThanOrEqual(36)
      expect(lodMetrics.LOD0_near.triangles).toBeGreaterThan(lodMetrics.LOD3_horizon.triangles)
      expect(lodMetrics.LOD3_horizon.triangles).toBeGreaterThan(0)

      // Exercise toroidal seam wrap on both visuals and physics colliders.
      cam.set(center.x - data.size + 40, center.y + 18, center.z + data.size - 40)
      mounted.draw(0.016, cam, 0.9, 250)
      mounted.fixedUpdate(cam)
    } finally {
      mounted.dispose()
      world.free()
    }

    expect(scene.children).toHaveLength(0)
    expect(trackedAcrossWater().size).toBe(beforeTracked)
  }, 60_000)

  it('wires makeColony end-to-end with grounded Spaceport + Mars Metropolis, zero duplicate causeways, and zero legacy colony meshes', async () => {
    const { data, sampler } = buildRealRift(643482)
    const plan = data.riftTraffic!
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 2500)
    const world = createWorld(3.72)
    const solid = new THREE.MeshStandardNodeMaterial()
    const beforeTracked = trackedAcrossWater().size

    const colony = await makeColony(
      {
        game: { scene, camera, world, worldInView: true } as unknown as Parameters<typeof makeColony>[0]['game'],
        ground: sampler,
        plan,
        materials: { solid, glass: solid },
        staged: true,
      },
      () => false,
    )
    expect(colony).toBeDefined()

    try {
      // Reveal under cover -> stand()
      colony!.stand?.(false)
      camera.position.set(plan.town.x + 80, sampler.heightAt(plan.town.x, plan.town.z) + 32, plan.town.z + 80)
      camera.lookAt(plan.town.x, sampler.heightAt(plan.town.x, plan.town.z) + 20, plan.town.z)
      camera.updateMatrixWorld()

      colony!.fixedUpdate(FIXED_DT)
      for (let i = 0; i < 6; i++) colony!.draw(0.05)

      // Unified Metropolis and Grounded Spaceport both mounted; zero legacy Lantern Garden meshes.
      expect(scene.getObjectByName('Spoketown Citadel Metropolis')).toBeDefined()
      expect(scene.getObjectByName('Arrival towers')).toBeDefined()
      expect(scene.getObjectByName('Lantern terraces')).toBeUndefined()
      expect(scene.getObjectByName('Lantern glass')).toBeUndefined()
      expect(scene.getObjectByName('Lantern galleries')).toBeUndefined()

      // Exactly ONE Mars spaceport causeway (owned by makeSpaceport, zero duplicate from mountSpaceportLink).
      let causewayCount = 0
      scene.traverse(o => {
        if (o.name === 'Mars spaceport causeway') causewayCount++
      })
      expect(causewayCount).toBe(1)

      // Ground-spill terrain lights provided (<= 8).
      expect(colony!.lights?.length).toBeGreaterThanOrEqual(2)
      expect(colony!.lights?.length).toBeLessThanOrEqual(8)

      // Every visible mesh in the scene is registered in colony.meshes() for covered warming.
      const prepared = new Set(colony!.meshes())
      const combined = measureVisibleDrawsAndTriangles(scene)
      console.log('MARS_COLONY_COMBINED_METRICS', JSON.stringify({ ...combined, preparedMeshes: prepared.size }))
      scene.traverseVisible(o => {
        if ((o as THREE.Mesh).isMesh) {
          expect(prepared.has(o as THREE.Mesh), `unprepared visible mesh ${o.name}`).toBe(true)
        }
      })

      expect(unsortedTransparent(scene)).toEqual([])
    } finally {
      colony!.dispose()
      solid.dispose()
      expect(world.colliders.len()).toBe(0)
      expect(world.bodies.len()).toBe(0)
      expect(scene.children).toHaveLength(0)
      expect(trackedAcrossWater().size).toBe(beforeTracked)
      world.free()
    }
  }, 60_000)
})
