import { describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { ArrivalMaterials } from '../../src/vehicles/effects/arrivalLook'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { ZorbShield, acquireZorbShield, releaseZorbShield, warmZorbShields } from '../../src/vehicles/zorb'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

function makeStubGame(): Game {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  return { scene, camera } as unknown as Game
}

function makeStubTerrain(): Terrain {
  return { heightAt: () => 0 } as unknown as Terrain
}

describe('Zorb and Materialize shed-target prewarm & ghost disposal (#408)', () => {
  it('keeps distinct warm anchors for full, pooled, and shed/quality zorb-shield passes', () => {
    const game = makeStubGame()
    const warm = warmZorbShields(game)
    try {
      expect(game.scene.children).toEqual([])

      const first = [...warm.precompileFirstMeshes!()]
      const pooled = [...warm.precompileMeshes!()]
      const quality = [...warm.precompileQualityMeshes!()]

      expect(first).toHaveLength(1)
      expect(pooled).toHaveLength(1)
      expect(quality).toHaveLength(1)

      // Three distinct meshes share one unified material and geometry so RenderObjects for
      // full and shed post targets never evict each other from nodeBuilderCache.
      expect(first[0]).not.toBe(pooled[0])
      expect(quality[0]).not.toBe(pooled[0])
      expect(first[0]).not.toBe(quality[0])
      expect(first[0].material).toBe(pooled[0].material)
      expect(quality[0].material).toBe(pooled[0].material)
      expect(first[0].geometry).toBe(pooled[0].geometry)
      expect(quality[0].geometry).toBe(pooled[0].geometry)

      // Only the pooled shield uses the live 'zorb-shield' name and is handed out by acquireZorbShield.
      expect(pooled[0].name).toBe('zorb-shield')
      expect(first[0].name).toBe('zorb-shield-warm-full')
      expect(quality[0].name).toBe('zorb-shield-warm-quality')
      expect(first[0].frustumCulled).toBe(false)
      expect(quality[0].frustumCulled).toBe(false)

      const live = acquireZorbShield(game.scene)
      expect(live.mesh).toBe(pooled[0])
      expect(live.mesh).not.toBe(first[0])
      expect(live.mesh).not.toBe(quality[0])
      expect(first[0].userData.zorbShield).toBeInstanceOf(ZorbShield)
      expect(quality[0].userData.zorbShield).toBeInstanceOf(ZorbShield)

      releaseZorbShield(live)
    } finally {
      warm.dispose?.()
    }
    expect(game.scene.children).toEqual([])
  })

  it('pins distinct arrival-ghost meshes for full and quality/shed passes covering all vehicle vertex layouts', () => {
    const game = makeStubGame()
    const m = new Materialize(game, makeStubTerrain())
    try {
      const fullGhosts = [...m.precompileMeshes()].filter(mesh => (mesh.material as T.Material).name === 'arrival-ghost')
      const qualityGhosts = [...m.precompileQualityMeshes()].filter(mesh => (mesh.material as T.Material).name === 'arrival-ghost')

      expect(fullGhosts.length).toBeGreaterThanOrEqual(10)
      expect(qualityGhosts.length).toBe(fullGhosts.length)

      // Distinct Mesh instances share the same ghost material and stay unculled for quality draws.
      const fullSet = new Set(fullGhosts)
      for (const qMesh of qualityGhosts) {
        expect(fullSet.has(qMesh)).toBe(false)
        expect(qMesh.material).toBe(fullGhosts[0].material)
        expect(qMesh.frustumCulled).toBe(false)
      }

      const layoutKey = (mesh: T.Mesh): string => {
        const attrs = Object.keys(mesh.geometry.attributes).sort().join(',')
        return `${mesh instanceof T.InstancedMesh ? 'Inst' : 'Mesh'}|${attrs}`
      }
      const layouts = new Set(fullGhosts.map(layoutKey))
      const qualityLayouts = new Set(qualityGhosts.map(layoutKey))
      const expected = [
        'Mesh|normal,position',
        'Inst|normal,position',
        'Mesh|normal,position,uv',
        'Inst|normal,position,uv',
        'Mesh|normal,position,surfaceId',
        'Inst|normal,position,surfaceId',
        'Mesh|normal,position,surfaceId,uv',
        'Inst|normal,position,surfaceId,uv',
        'Inst|normal,position,trackScroll,uv',
        'Inst|normal,position,surfaceId,trackScroll,uv',
        'Mesh|color,normal,position',
        'Mesh|color,normal,position,surfaceId,uv',
        'Inst|color,normal,position,uv',
        'Inst|color,normal,position,surfaceId,uv',
      ]
      for (const req of expected) {
        expect(layouts).toContain(req)
        expect(qualityLayouts).toContain(req)
      }
    } finally {
      m.dispose()
    }
  })

  it('prevents external vehicle dispose traversals from disposing the shared arrival-ghost material', () => {
    const mats = new ArrivalMaterials()
    const onDispose = vi.fn()
    mats.ghost.addEventListener('dispose', onDispose)

    // Simulates HoverBody / MiraBuggySkin / TankKit disposing child materials mid-arrival.
    mats.ghost.dispose()
    expect(onDispose).not.toHaveBeenCalled()

    // Owning ArrivalMaterials.dispose() still releases the material cleanly on world teardown.
    mats.dispose()
    expect(onDispose).toHaveBeenCalledTimes(1)
  })
})
