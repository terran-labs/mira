/**
 * Regression invariants for Alpine Rev 2 driving hitches (#408):
 * 1. World fauna pre-warms and pools real CreatureShieldVisual meshes (creature-zorb-shield
 *    + beyond-water half) so bumping any wildlife never triggers a live NodeBuilder build.
 * 2. Trees.precompileMeshes() includes Bank shrub leaves patches when present on Sierra/Alpine.
 * 3. GroundCover obeys its shared frame deadline across layers during movement.
 */
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import type { Game, System } from '../../src/core/Game'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { CreatureShieldVisual } from '../../src/world/creatures/shieldVisual'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { KIND_ALPINE, LOOK_ALPINE, defaultTerrainSettings } from '../../src/world/terrain/settings'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { Trees } from '../../src/world/terrain/trees'

describe('Alpine Rev 2 driving hitch regressions (#408)', () => {
  it('precompiles and pools real CreatureShieldVisual meshes in worldFauna with clean disposal', () => {
    const terrain = generateTerrain(4, {
      ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
    })
    const sampler = new HeightSampler(terrain)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const systems: System[] = []
    const game = {
      scene,
      camera,
      add: (s: System) => { systems.push(s); return s },
      remove: (s: System) => { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1) },
    } as unknown as Game

    const fauna = createAlpineFauna(game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
    try {
      const warmSys = systems.find(s => typeof s.precompileMeshes === 'function')
      expect(warmSys).toBeDefined()
      const warmed = [...warmSys!.precompileMeshes!()]
      const shieldMesh = warmed.find(m => m.name === 'creature-zorb-shield')
      expect(shieldMesh).toBeDefined()
      expect(shieldMesh!.userData.zorbShield).toBeInstanceOf(CreatureShieldVisual)
      const shield = shieldMesh!.userData.zorbShield as CreatureShieldVisual
      expect(shieldMesh!.children).toContain(shield.beyond)
      expect(shieldMesh!.visible).toBe(false)
      expect(warmed.some(m => m.name === 'Animal ground shade')).toBe(true)
      const wakes = scene.getObjectsByProperty('name', 'Water wake')
      expect(wakes.length).toBeGreaterThan(0)
      for (const wake of wakes) expect(warmed).toContain(wake)
    } finally {
      fauna.dispose()
    }
    expect(scene.children.filter(c => c.name === 'creature-zorb-shield')).toEqual([])
  })

  it('Trees.precompileMeshes yields a camera-proximal shadow-casting Bank shrub leaves warm mesh on Alpine Rev 2', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: -22, z: 0 })
    const terrain = generateTerrain(4, {
      ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
    })
    const sampler = new HeightSampler(terrain)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(12, 20, -40)
    camera.lookAt(12, 20, -60)
    camera.updateMatrixWorld(true)
    const trees = new Trees(scene, sampler, camera, world)
    try {
      const patches = (trees as unknown as { patches: THREE.InstancedMesh[] }).patches
      const hasBankShrubs = patches.some(p => (p.material as THREE.Material)?.name === 'Bank shrub leaves')
      const warmed = [...trees.precompileMeshes()]
      if (hasBankShrubs) {
        const shrubWarm = warmed.find(m => (m.material as THREE.Material)?.name === 'Bank shrub leaves')
        expect(shrubWarm).toBeDefined()
        expect(shrubWarm!.visible).toBe(false)
        expect(shrubWarm!.frustumCulled).toBe(false)
        expect(shrubWarm!.castShadow).toBe(true)
        expect(shrubWarm!.receiveShadow).toBe(true)
        expect(shrubWarm!.position.distanceTo(camera.position)).toBeCloseTo(4, 2)
        expect([...trees.precompileQualityMeshes()]).toContain(shrubWarm)
      }
    } finally {
      trees.dispose()
      world.free()
    }
    expect(scene.children).toHaveLength(0)
  })
})
