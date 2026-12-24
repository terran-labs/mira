/**
 * Issue #1086: nothing rooted grows out of a mountain's open rock.
 *
 * The owner, 24 December 2026, on a Tropic hillside drawn as flat gray rock with grass and flowers
 * standing in it (and of Alpine before: "Please stop growing grass and flowers out of rock as
 * well."). On a look whose mountain is not wholly bare, the ground draws rock as outcrops
 * (mountainRock.ts openRock) and the ground cover works the same sum, so no blade, flower or reed
 * is planted where the ground is open rock. The bug this catches: a cover layer planted on rock.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GroundCover, OPEN_ROCK_CLEAR } from '../../src/world/terrain/groundcover'
import { BARE_WHOLE, openRock } from '../../src/world/terrain/mountainRock'
import { PALETTES, mountainOf, paletteFor } from '../../src/world/terrain/palettes'
import { shaderNoise3 } from '../../src/world/terrain/snowCover'
import { sharedTerrain } from './sharedTerrain'

interface BatchView { shown: boolean; drawn: number; originArr: Float32Array; paramArr: Float32Array }
interface LayerView { spec: { motes?: unknown }; allBatches: BatchView[] }

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  applyPlanet('volcanic', 1)
})

describe('#1086 a mountain declares how bare it is, and nothing grows from its open rock', () => {
  it('keeps every look that declares no mountain as it was', () => {
    for (const pal of PALETTES) {
      if (pal.mountain) continue
      expect(mountainOf(pal)).toEqual({ bare: 1, roughness: 0.52, rockA: pal.darkRockA, rockB: pal.darkRockB })
    }
  })

  it('finds no rock off the mask, and more rock the stronger the mask and the steeper the ground', () => {
    expect(openRock(0, 0.3, 0.35, 1, 1)).toBe(0)
    for (const bare of [0.2, 0.35, 0.6]) {
      let last = 0
      for (let mask = 0.1; mask <= 1; mask += 0.1) {
        const level = openRock(mask, 0, bare, 0, 0), steep = openRock(mask, 0.3, bare, 0, 0)
        expect(level).toBeGreaterThanOrEqual(last)
        expect(steep).toBeGreaterThanOrEqual(level)
        last = level
      }
    }
  })

  for (const id of RECIPE_IDS) {
    it(`${id}: no rooted plant stands on open rock`, () => {
      applyPlanet(id, 354356)
      const settings = currentTerrainSettings()
      const bare = mountainOf(paletteFor(settings.look)).bare
      // A wholly bare mountain has no outcrops to keep off: its layers have their own rules for rock.
      if (bare >= BARE_WHOLE) return
      const data = sharedTerrain(354356, settings)
      const sampler = new HeightSampler(data)
      const n = new THREE.Vector3()
      const openAt = (x: number, z: number): number => {
        const y = sampler.heightAndNormalAt(x, z, n)
        const half = data.size / 2, row = data.resolution
        const mask = data.volcanic[Math.min(row - 2, ((z + half) / data.cell + 0.5) | 0) * row + Math.min(row - 2, ((x + half) / data.cell + 0.5) | 0)]
        return openRock(mask, 1 - n.y, bare, shaderNoise3(x * 0.012, y * 0.012, z * 0.012, false), shaderNoise3(x * 0.09, y * 0.09, z * 0.09, false))
      }
      // Stand where gentle dry ground is partly open rock: the place the cover would otherwise fill.
      const v = data.layout.volcano
      let spot: { x: number; z: number } | null = null
      search: for (let r = 10; r < v.radius; r += 6) {
        for (let a = 0; a < 24; a++) {
          const x = v.x + Math.cos(a * Math.PI / 12) * r, z = v.z + Math.sin(a * Math.PI / 12) * r
          const y = sampler.heightAndNormalAt(x, z, n)
          if (y > 6 && n.y > 0.9 && openAt(x, z) > 0.8 && openAt(x + 9, z) < 0.05) { spot = { x, z }; break search }
        }
      }
      expect(spot, 'this world has an outcrop with soil beside it on gentle ground').not.toBeNull()

      const camera = new THREE.PerspectiveCamera()
      camera.position.set(spot!.x + 4, sampler.heightAt(spot!.x + 4, spot!.z) + 1.5, spot!.z)
      const scene = new THREE.Scene()
      const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, false)
      try {
        cover.setLevel(4)
        cover.sliceMs = Infinity
        cover.update(0.016)
        const layers = (cover as unknown as { layers: LayerView[] }).layers
        let planted = 0, onRock = 0
        for (const layer of layers) {
          if (layer.spec.motes) continue
          for (const b of layer.allBatches) {
            if (!b.shown) continue
            for (let i = 0; i < b.drawn; i++) {
              if (!(b.paramArr[i * 4 + 1] > 0.001)) continue
              planted++
              if (openAt(b.originArr[i * 3], b.originArr[i * 3 + 2]) > OPEN_ROCK_CLEAR) onRock++
            }
          }
        }
        // The soil beside the outcrop is planted, so the check above was not passed by an empty hillside.
        expect(planted).toBeGreaterThan(50)
        expect(onRock).toBe(0)
      } finally {
        cover.dispose()
        scene.clear()
      }
    })
  }
})
