import { Color, type Material, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { qualityLevel } from '../../src/core/quality'
import { ImpactFx } from '../../src/gear/impact/ImpactFx'
import type { ScorchMarks } from '../../src/gear/impact/ScorchMarks'
import { resetWaterSplitSurface, setWaterSplitSurface } from '../../src/world/water/sideOfSurface'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { SpaceCrabs, worldSpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'

describe('Native wildlife GPU disposal and world-switch lifecycle', () => {
  it('warms burrows on travel from lake to beach and marks the first live dive without replacing a scorch', async () => {
    const saved = params.snapshot('all')
    const scene = new Scene(), camera = new PerspectiveCamera(), systems: System[] = []
    const game = { scene, camera, add(s: System) { systems.push(s) }, remove(s: System) { s.dispose?.() } } as unknown as Game
    // Both worlds use the water split, but only the ocean has crab colonies.
    applyPlanet('alpine', 373048, { fresh: true })
    params.set(worldSpaceCrabs.def.id, 0)
    params.set(qualityLevel.def.id, 3)
    setWaterSplitSurface(true, 0, true)
    let holes = 0
    const terrain = {
      data: generateTerrain(373048, currentTerrainSettings()), heightAt: () => 1,
      setBurrows(sites: readonly unknown[]) { holes = sites.length },
    }
    const fx = new ImpactFx(game, () => undefined)
    const gear = (fx as unknown as { scorch: ScorchMarks }).scorch
    const crabs = new SpaceCrabs(game, terrain, { fillVehicles() {} })
    const marks = (crabs as unknown as { marks: ScorchMarks }).marks
    const seen = new Set<string>(), submitted: number[] = []
    const warm = () => systems.find(s => s.drawCoveredGear)!.warmCovered!({
      prepared: key => seen.has(key), yieldFrame: async () => {},
      draw: (_kind, _root, key, parts) => {
        if (key) seen.add(key)
        if (parts?.includes(gear.mesh)) submitted.push(gear.materialId)
      },
    })
    try {
      crabs.prepareEntryMaterials()
      expect(marks.burrowsPrepared).toBe(false)
      const plain = gear.materialId
      await warm()
      applyPlanet('archipelago', 4)
      terrain.data = generateTerrain(4, currentTerrainSettings())
      params.set(worldSpaceCrabs.def.id, 0)
      crabs.rebuild()
      expect(crabs.crabs).toHaveLength(0)
      expect(gear.materialId).toBe(plain)
      crabs.prepareEntryMaterials()
      expect(marks.burrowsPrepared).toBe(true)
      expect(gear.materialId).not.toBe(plain)
      const beach = gear.mesh.material
      await warm()
      gear.emit(new Vector3(), new Vector3(0, 1, 0), 1, 9, new Color(), .8, .25)
      const disposed = vi.fn(), material = marks.mesh.material
      for (const pool of [gear, marks]) (pool.mesh.material as Material).addEventListener('dispose', disposed)
      params.set(worldSpaceCrabs.def.id, 1)
      expect(crabs.crabs.length).toBeGreaterThan(0)
      const crab = crabs.crabs[0]
      camera.position.set(crab.x, 3, crab.z)
      crab.burrowProgress = .8
      crabs.update(.016)
      expect(holes).toBe(1)
      expect(marks.mesh.count).toBeGreaterThan(0)
      expect(gear.mesh.material).toBe(beach)
      expect(gear.mesh.visible).toBe(true)
      expect(gear.mesh.count).toBe(1)
      for (const id of [worldSpaceCrabs.def.id, 'world.seaFrozen', 'world.seaKind']) {
        const initial = params.get(id)!.value
        params.set(id, typeof initial === 'boolean' ? !initial : 0)
        crabs.update(0)
        params.set(id, initial)
        crabs.update(0)
      }
      await warm()
      expect(disposed).not.toHaveBeenCalled()
      expect(marks.mesh.material).toBe(material)
      expect(gear.mesh.material).toBe(beach)
      expect(gear.mesh.visible).toBe(true)
      expect(gear.mesh.count).toBe(1)
      expect(submitted).toEqual([plain, gear.materialId])
    } finally {
      crabs.dispose(); fx.dispose(); resetWaterSplitSurface(); params.applySnapshot(saved)
    }
  })

  it('keeps SpaceCrabs burrow marks parented under marks.mesh, clears them on rebuild, and unregisters cleanly on dispose', () => {
    const saved = params.snapshot('all')
    const scene = new Scene()
    const camera = new PerspectiveCamera()
    const game = { scene, camera, isPaused: false } as unknown as Game
    applyPlanet('archipelago', 1)
    params.set(worldSpaceCrabs.def.id, 1)
    let data = generateTerrain(1, currentTerrainSettings())
    let sampler = new HeightSampler(data)
    const regenSubs = new Set<() => void>()
    let holes = 0
    const terrain = {
      setBurrows(sites: readonly unknown[]) { holes = sites.length },
      get data() { return data },
      get size() { return data.size },
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      normalAt: (x: number, z: number, out = new Vector3()) => sampler.normalAt(x, z, out),
      onRegenerate(cb: () => void) { regenSubs.add(cb); return () => { regenSubs.delete(cb) } },
    }
    const baseSources = wildlifeSourceCount()
    const crabs = new SpaceCrabs(game, terrain, { fillVehicles() {} })
    try {
      crabs.prepareEntryMaterials()
      expect(wildlifeSourceCount()).toBe(baseSources + 1)
      expect(regenSubs.size).toBe(1)

      // marks.beyond must remain parented under marks.mesh (never orphaned directly onto scene).
      const marks = (crabs as unknown as { marks: { mesh: { parent: unknown; visible: boolean; count: number }; beyond: { parent: unknown } } }).marks
      expect(marks.mesh.parent).toBe(scene)
      expect(marks.beyond.parent).toBe(marks.mesh)
      expect(scene.children.includes(marks.beyond as never)).toBe(false)

      // Simulate a crab burrowing to emit a burrow mark, then switch to an airless/dry planet.
      if (crabs.crabs.length > 0) {
        const c = crabs.crabs[0]
        camera.position.set(c.x, c.y + 4, c.z)
        ;(c as { burrowProgress: number; marked: boolean }).burrowProgress = 0.8
        ;(c as { marked: boolean }).marked = false
        crabs.update(0.016)
        expect(marks.mesh.visible).toBe(true)
        expect(marks.mesh.count).toBeGreaterThan(0)
        expect(holes).toBeGreaterThan(0)

        // Minimal stops the crab simulation. Release the hidden grass too,
        // then restore the opening if the crab is still underground.
        const previous = qualityLevel.value
        params.set(qualityLevel.def.id, 0)
        crabs.update(0.016)
        expect(holes).toBe(0)
        expect(marks.mesh.visible).toBe(false)
        params.set(qualityLevel.def.id, previous)
        crabs.update(0.016)
        expect(holes).toBeGreaterThan(0)
        expect(marks.mesh.visible).toBe(true)

        // Switching world triggers terrain regeneration -> rebuild() must immediately clear old burrow marks.
        applyPlanet('moon', 1)
        data = generateTerrain(1, currentTerrainSettings())
        sampler = new HeightSampler(data)
        for (const cb of regenSubs) cb()
        expect(marks.mesh.visible).toBe(false)
        expect(marks.mesh.count).toBe(0)
        expect(crabs.crabs).toHaveLength(0)
      }

      crabs.dispose()
      expect(wildlifeSourceCount()).toBe(baseSources)
      expect(regenSubs.size).toBe(0)
      expect(scene.children).toHaveLength(0)
    } finally {
      crabs.dispose()
      params.applySnapshot(saved)
    }
  })

  it('re-parks warmed CreatureShieldVisual off-scene after precompile and makes createAlpineFauna.dispose idempotent', () => {
    const saved = params.snapshot('all')
    const scene = new Scene()
    const camera = new PerspectiveCamera()
    const added: System[] = []
    const game = {
      scene,
      camera,
      isPaused: false,
      add(sys: System) { added.push(sys); return sys },
      remove(sys: System) { const i = added.indexOf(sys); if (i >= 0) added.splice(i, 1) },
    } as unknown as Game
    const baseSources = wildlifeSourceCount()
    const baseMarks = wildlifeMarkSourceCount()
    const fauna = createAlpineFauna(game, () => 0, () => -5)
    try {
      expect(wildlifeSourceCount()).toBe(baseSources + 1)
      expect(wildlifeMarkSourceCount()).toBe(baseMarks + 1)
      // Precompile warms the pooled creature shield by staging it on `scene`.
      const warmSys = added.find(s => typeof s.precompileMeshes === 'function')
      expect(warmSys).toBeDefined()
      const warmed = [...warmSys!.precompileMeshes!()]
      expect(warmed.some(m => m.name === 'creature-zorb-shield')).toBe(true)
      expect(scene.children.some(c => c.name === 'creature-zorb-shield')).toBe(true)

      // First live update after precompile re-parks the idle pooled shield off-scene.
      fauna.update(1 / 60)
      expect(scene.children.some(c => c.name === 'creature-zorb-shield')).toBe(false)

      // Calling dispose() twice and update() post-dispose must stay clean and idempotent.
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      fauna.dispose()
      expect(() => fauna.dispose()).not.toThrow()
      expect(() => fauna.update(1)).not.toThrow()
      expect(wildlifeSourceCount()).toBe(baseSources)
      expect(wildlifeMarkSourceCount()).toBe(baseMarks)
      expect(scene.children).toHaveLength(0)
      expect(added).toHaveLength(0)
      warnSpy.mockRestore()
    } finally {
      fauna.dispose()
      params.applySnapshot(saved)
    }
  })
})
