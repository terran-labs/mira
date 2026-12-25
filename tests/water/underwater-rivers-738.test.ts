/**
 * #738: from under water, river and waterfall sheets are seen through the surface, not drawn on it.
 *
 * The water is a transparent sheet at WATER_RENDER_ORDER that writes no depth. A river lies at or just
 * over it (order 0 or RIVER_OVER_STILL) and a fall over the river (FALL_OVER_RIVER), which is right from
 * above. A river never runs below the sea or a lake, so from under one it is on the far side of the
 * surface; drawn after the sea (or sorted against it by distance at the same order) it was painted over
 * the sea's underside without its refraction. The sheets were exempted from #736's sort test for it.
 *
 * Bug this catches: a river or fall sheet that is not lowered below the water while the camera is under
 * it, or one whose order above water changes (the look from above must stay as it was), or a lake
 * swept in with them (it shares the river's material; lowering it would put it behind what is in it).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { FALL_OVER_RIVER, RIVER_OVER_STILL, Volcanics, WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { AcrossSurface, cameraSubmergedInRiver, riverMeshCoversCamera, trackedAcrossWater, waterSortOf } from '../../src/world/water/acrossSurface'
import { drapedRivers } from '../../src/world/water/falls'

type Entry = { mesh: THREE.Mesh; worldUv: boolean }

afterEach(() => {
  params.set('terrain.alpineRelief', params.get('terrain.alpineRelief')!.def.default)
  params.set('terrain.alpineRevision', params.get('terrain.alpineRevision')!.def.default)
  applyPlanet('volcanic', 1)
})

describe('river and waterfall sheets against the sea from below (#738)', () => {
  it('draw before the water while the camera is under it, and exactly as before above it', () => {
    let rivers = 0, falls = 0
    // Which world has a waterfall moves with the roads its rivers meet, so Alpine is searched for one.
    const worlds = [['archipelago', 1], ...Array.from({ length: 8 }, (_, i) => ['alpine', i + 1] as const)] as const
    for (const [planet, seed] of worlds) {
      if (seed > 1 && falls > 0) break
      applyPlanet(planet, seed)
      const sampler = new HeightSampler(generateTerrain(seed, currentTerrainSettings()))
      const camera = new THREE.PerspectiveCamera()
      camera.position.set(0, 50, 0)
      const volcanics = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, camera)
      const inner = volcanics as unknown as {
        meshes: Entry[]
        fallMaterial: THREE.Material
        newRiver: { material: THREE.Material }
        calmLake: { material: THREE.Material } | null
      }
      const built = inner.meshes.map(e => e.mesh)
      try {
        const sheets: THREE.Mesh[] = []
        for (const { mesh, worldUv } of inner.meshes) {
          const isFall = mesh.material === inner.fallMaterial
          const isWaterMat = mesh.material === inner.newRiver.material || (inner.calmLake != null && mesh.material === inner.calmLake.material)
          const isRiver = isWaterMat && !worldUv
          if (!isFall && !isRiver) {
            // A lake or the sea's own sheet keeps the water's order and is not moved.
            if (isWaterMat) {
              expect(trackedAcrossWater().has(mesh), `${planet} lake`).toBe(false)
              expect(mesh.renderOrder).toBe(WATER_RENDER_ORDER)
            }
            continue
          }
          if (isFall) falls++; else rivers++
          expect(trackedAcrossWater().get(mesh), `${planet} ${isFall ? 'fall' : 'river'}`).toBe('above')
          expect(waterSortOf(mesh)).not.toBe('exempt')
          sheets.push(mesh)
        }
        const before = sheets.map(m => m.renderOrder)
        const across = new AcrossSurface()
        // Camera under water: every sheet is above the surface, on its far side, and draws first.
        across.begin(true, () => 0, 0)
        for (const m of sheets) across.place(m, 1, 0)
        sheets.forEach((m, i) => {
          expect(m.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
          expect(m.renderOrder - before[i]).toBe(sheets[0].renderOrder - before[0])
        })
        // Back above: the orders the sheets were built with, so the look from above is unchanged.
        across.begin(false, () => 0, 0)
        for (const m of sheets) across.place(m, 1, 0)
        expect(sheets.map(m => m.renderOrder)).toEqual(before)
        for (const o of before) expect([WATER_RENDER_ORDER, WATER_RENDER_ORDER + RIVER_OVER_STILL, WATER_RENDER_ORDER + FALL_OVER_RIVER]).toContain(o)
      } finally {
        volcanics.dispose()
      }
      // Disposed sheets are no longer sorted.
      for (const mesh of built) expect(trackedAcrossWater().has(mesh)).toBe(false)
    }
    expect(rivers, 'rivers built').toBeGreaterThan(0)
    expect(falls, 'falls built').toBeGreaterThan(0)
  })

  it('keeps the overhead river above waterfalls when the camera is submerged inside that river (#738)', () => {
    params.set('terrain.alpineRelief', 4)
    params.set('terrain.alpineRevision', 2)
    applyPlanet('alpine', 1)
    const data = generateTerrain(1, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const camera = new THREE.PerspectiveCamera()
    // Submerged inside river 3 directly at the plunge foot of its waterfall on Alpine Rev 2.
    const camX = 257.89, camZ = -561.89
    const lines = drapedRivers(data.lava, sampler, -Infinity, !!data.settings.riverSeating)
    const nearPt = lines[3].reduce((best, pt) =>
      Math.hypot(pt.x - camX, pt.z - camZ) < Math.hypot(best.x - camX, best.z - camZ) ? pt : best,
    )
    const camSurface = nearPt.y
    camera.position.set(camX, camSurface - 1.0, camZ)
    const volcanics = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, camera)
    const inner = volcanics as unknown as {
      meshes: Entry[]
      fallMaterial: THREE.Material
      newRiver: { material: THREE.Material }
      calmLake: { material: THREE.Material } | null
    }
    try {
      const mockTerrain = {
        data,
        liquidBodyAt: (x: number, z: number) => ({
          kind: 'inland' as const,
          liquid: 'water' as const,
          frozen: false,
        }),
      }
      // Inside river 3 (outside every lake/pool disc): camera is submerged in a river.
      expect(cameraSubmergedInRiver(mockTerrain, camX, camZ, camSurface)).toBe(true)
      // Inside a still lake disc at the lake's elevation: camera is in a still lake, not a river.
      const lake = data.lava.lake!
      expect(cameraSubmergedInRiver(mockTerrain, lake.x, lake.z, lake.surface)).toBe(false)
      // Under the ocean: never a river.
      expect(cameraSubmergedInRiver({
        data,
        liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen: false }),
      }, camX, camZ, 0)).toBe(false)

      const riverMeshes = inner.meshes
        .filter(e => !e.worldUv && (e.mesh.material === inner.newRiver.material || e.mesh.material === inner.calmLake?.material))
        .map(e => e.mesh)
      const fallMeshes = inner.meshes
        .filter(e => e.mesh.material === inner.fallMaterial)
        .map(e => e.mesh)
      expect(riverMeshes.length).toBeGreaterThan(0)
      expect(fallMeshes.length).toBeGreaterThan(0)
      for (const m of riverMeshes) expect(m.userData.waterRiverSheet).toBe(true)
      for (const m of fallMeshes) expect(m.userData.waterRiverSheet).toBeUndefined()

      const covering = riverMeshes.filter(m => riverMeshCoversCamera(m, camX, camZ, camSurface))
      expect(covering.length).toBeGreaterThan(0)

      // Simulate WaterEffects.sortTracked while submerged inside river 3:
      const across = new AcrossSurface()
      across.begin(true, () => camSurface, camSurface)
      for (const m of fallMeshes) across.place(m, 1, 0)
      for (const m of riverMeshes) {
        across.place(m, riverMeshCoversCamera(m, camX, camZ, camSurface) ? -1 : 1, 0)
      }
      // Every waterfall sheet draws BEFORE the river surface overhead so TIR occludes it and
      // Snell's window refracts it, instead of the waterfall painting on top of the river underside.
      for (const river of covering) {
        expect(river.renderOrder).toBeGreaterThanOrEqual(WATER_RENDER_ORDER)
        for (const fall of fallMeshes) {
          expect(fall.renderOrder).toBeLessThan(river.renderOrder)
        }
      }
      // Non-covering distant rivers still lower before the overhead water surface.
      for (const river of riverMeshes) {
        if (!covering.includes(river)) expect(river.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
      }
    } finally {
      volcanics.dispose()
    }
  })
})
