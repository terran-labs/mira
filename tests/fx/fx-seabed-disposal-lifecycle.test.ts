import { DataTexture, PerspectiveCamera, RedFormat, Scene } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { createLavaMaterial, lavaSinkerCount } from '../../src/fx/material'
import { Emitters } from '../../src/fx/Emitters'
import { LavaAmbient } from '../../src/fx/LavaAmbient'
import { NO_BED } from '../../src/world/water/bed'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { seaWake } from '../../src/world/terrain/seaWake'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'

describe('SeabedLife and non-post FX GPU disposal lifecycle', () => {
  it('unregisters createLavaMaterial from module-level sinkers and clears bed texture on dispose', () => {
    const base = lavaSinkerCount()
    const lava = createLavaMaterial(false, true)
    expect(lavaSinkerCount()).toBe(base + 1)

    const fakeBedTex = new DataTexture(new Uint8Array(4), 2, 2, RedFormat)
    lava.setBed({ texture: fakeBedTex, size: 2048, reference: 0 })

    lava.material.dispose()
    expect(lavaSinkerCount()).toBe(base)

    // Idempotent double dispose must stay clean.
    expect(() => lava.material.dispose()).not.toThrow()
    expect(lavaSinkerCount()).toBe(base)
    fakeBedTex.dispose()
  })

  it('keeps Emitters and LavaAmbient idempotent on dispose and clears LavaAmbient bedTexture', () => {
    const scene = new Scene()
    const emitters = new Emitters(scene)
    emitters.addVent({ x: 0, y: 0, z: 0 }, { kind: 'flame', radius: 2, height: 6, intensity: 1 })
    emitters.update(1 / 60)
    expect(emitters.particleCount).toBeGreaterThan(0)
    expect(scene.children.length).toBeGreaterThan(0)

    emitters.dispose()
    expect(scene.children).toHaveLength(0)
    // Post-dispose addVent/update must not re-attach meshes or re-acquire pooled materials.
    emitters.addVent({ x: 1, y: 0, z: 1 }, { kind: 'embers', radius: 2, height: 5, intensity: 1 })
    emitters.update(1 / 60)
    expect(scene.children).toHaveLength(0)
    expect(() => emitters.dispose()).not.toThrow()

    const ambient = new LavaAmbient(scene)
    const fakeBedTex = new DataTexture(new Uint8Array(4), 2, 2, RedFormat)
    ambient.setBed({ texture: fakeBedTex, size: 2048, reference: 0 } as never)
    ambient.on = true
    ambient.update(1 / 60)
    expect(scene.children).toHaveLength(3)

    ambient.dispose()
    expect(scene.children).toHaveLength(0)
    expect((ambient as unknown as { state: { bedTexture: unknown } }).state.bedTexture).toBe(NO_BED)
    ambient.on = true
    ambient.update(1 / 60)
    expect(ambient.count).toBe(0)
    expect(() => ambient.dispose()).not.toThrow()
    fakeBedTex.dispose()
  })

  it('clears module-level seaWake, movers, told, and sites on SeabedLife.dispose and stays idempotent', () => {
    const saved = params.snapshot('all')
    const scene = new Scene()
    const camera = new PerspectiveCamera()
    applyPlanet('archipelago', 1)
    const data = generateTerrain(1, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const seabed = new SeabedLife(scene, sampler, camera)
    try {
      seabed.setVehicle(10, -2, 10, 8, 4, 0)
      seabed.update(1 / 60)
      const clearSpy = vi.spyOn(seaWake, 'clear')
      seabed.dispose()
      expect(clearSpy).toHaveBeenCalledTimes(1)
      expect(scene.children.includes((seabed as unknown as { group: unknown }).group as never)).toBe(false)
      expect((seabed as unknown as { movers: Map<unknown, unknown> }).movers.size).toBe(0)
      expect((seabed as unknown as { told: Set<unknown> }).told.size).toBe(0)
      expect((seabed as unknown as { sites: unknown[] }).sites).toHaveLength(0)

      // Post-dispose rebuild/update/dispose must stay no-ops.
      expect(() => seabed.rebuild()).not.toThrow()
      expect(() => seabed.update(1 / 60)).not.toThrow()
      expect(() => seabed.dispose()).not.toThrow()
      expect(clearSpy).toHaveBeenCalledTimes(1)
      clearSpy.mockRestore()
    } finally {
      seabed.dispose()
      params.applySnapshot(saved)
    }
  })
})
