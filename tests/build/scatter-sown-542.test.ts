/**
 * "Scatter flowers" has to grow flowers (#542). On 27 December 2026 the brush kept its strokes and an Alpine meadow
 * looked just as it had: layers that follow the forest floor were never given their extra tries, and elsewhere the noise
 * that gathers flowers into pockets said no to nearly all of them. On every world whose card offers the brush, strokes
 * over ordinary ground beside the landing pad bring up more of that world's own plants and take none away, and a clear
 * stroke leaves none.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { hasGroundFlora, type LayerSpec } from '../../src/world/terrain/flora'
import type { TerrainData } from '../../src/world/terrain/generate'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCATTER, type ScatterStamp } from '../../src/world/terrain/scatter'
import { scatterDensity } from '../../src/build/scatterBrush'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from '../world/sharedTerrain'

interface PlantedLayer { spec: LayerSpec; activeCount: number; activeSlots: Int32Array; slotOrigin: Float32Array }

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); snapSeaLevel() })

const REACH = 25

/** The plants with stems and flowers within REACH of a place, by where they stand: the turf itself, stones and the lake world's undergrowth are not the brush's. */
function standing(data: TerrainData, x: number, z: number, scatter: ScatterStamp[]): Set<string> {
  const sampler = new HeightSampler({ ...data, scatter }), camera = new THREE.PerspectiveCamera(), found = new Set<string>()
  camera.position.set(x, sampler.heightAt(x, z) + 2, z)
  const cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, false)
  try {
    cover.setLevel(3)
    cover.sliceMs = Infinity
    cover.update()
    const { layers } = cover as unknown as { layers: PlantedLayer[] }
    layers.forEach(({ spec, activeSlots, activeCount, slotOrigin }, layer) => {
      if (spec.motes || spec.shade || spec.growsOnRock || spec.forestFloor) return
      for (let i = 0; i < activeCount; i++) {
        const j = activeSlots[i] * 3, px = slotOrigin[j], pz = slotOrigin[j + 2]
        if (Math.hypot(wrapCoord(px - x, data.size), wrapCoord(pz - z, data.size)) < REACH) found.add(`${layer} ${px} ${pz}`)
      }
    })
  } finally { cover.dispose() }
  return found
}

const worlds = PLANETS.filter(({ values }) => hasGroundFlora(values['terrain.look'] as number)).map(({ id }) => ({ name: id, id, fresh: true }))

it.each([...worlds, { name: 'alpine as older worlds keep it', id: 'alpine', fresh: false }])(
  'a stroke of flowers grows flowers, and a clear stroke takes them: $name', ({ id, fresh }) => {
    applyPlanet(id, 373048, { fresh })
    snapSeaLevel()
    const data = sharedTerrain(373048, currentTerrainSettings(), id === 'alpine' && fresh ? undefined : { resolution: 257 })
    const pad = data.layout.spawns[0]
    let before = 0, after = 0, lost = 0, left = 0
    // Before the pad, behind it and to both sides: no one of them has to stay open ground.
    for (const [ahead, aside] of [[45, 0], [-45, 0], [0, 45], [0, -45]]) {
      const x = pad.x + pad.dirX * ahead - pad.dirZ * aside, z = pad.z + pad.dirZ * ahead + pad.dirX * aside
      const stroke = (k: ScatterStamp['k'], d: number): ScatterStamp => ({ k, x, z, r: REACH + 5, d, s: 1 })
      const wild = standing(data, x, z, []), sown = standing(data, x, z, [stroke(SCATTER.flora, scatterDensity.value)])
      before += wild.size; after += sown.size
      for (const plant of wild) if (!sown.has(plant)) lost++
      left += standing(data, x, z, [stroke(SCATTER.clear, 1)]).size
    }
    expect(lost, 'plants the stroke took away').toBe(0)
    expect(left, 'plants left by a clear stroke').toBe(0)
    // How thick a stroke sows is tuned (scatterDensity). That anybody sees it is not.
    expect(after, `plants after the strokes, ${before} before`).toBeGreaterThan(before * 1.2)
  })
