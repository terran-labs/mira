import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { FLORA } from '../../src/world/terrain/flora'
import { generateTerrain } from '../../src/world/terrain/generate'
import { COVER_LEVELS, GroundCover, grassDetailEnd, layerShapes } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('keeps the same visible blades when a meadow or short turf batch switches detail', () => {
  const layers = FLORA[2].layers(510, true)
  for (const layer of [layers.find(l => l.shade)!, layers.find(l => l.forestFloor === 'sward')!]) {
    const { geometry, far } = layerShapes(layer).find(shape => shape.far)!
    const shape = geometry.getAttribute('aShape')
    // Extra blades collapse together. A mixed triangle would stretch from the tuft to a blade.
    const visible: number[] = []
    for (let i = 0; i < shape.count; i += 3) {
      const detail = shape.getZ(i) < 0
      expect(shape.getZ(i + 1) < 0).toBe(detail)
      expect(shape.getZ(i + 2) < 0).toBe(detail)
      if (!detail) visible.push(i, i + 1, i + 2)
    }
    expect(visible.length).toBeGreaterThan(0)
    expect(visible.length).toBeLessThan(shape.count)
    // Wind, root blend and colour must survive the swap along with the silhouette.
    for (const key of ['position', 'color', 'aShape']) {
      const { array, itemSize } = geometry.getAttribute(key)
      const near = visible.flatMap(i => Array.from(array.slice(i * itemSize, (i + 1) * itemSize)))
      expect(near).toEqual(Array.from(far!.getAttribute(key).array))
    }
  }
})

interface DrawLayer {
  kind: string
  allBatches: { drawn: number; originArr: Float32Array }[]
}

it('finishes the blade fade before a distant grass batch reaches the moving camera', () => {
  applyPlanet('alpine', 894493, { fresh: true, nameSeed: 1 })
  const data = generateTerrain(894493, { ...currentTerrainSettings(), alpineRevision: 2, alpineGeomorph: 1, alpineRelief: 4 })
  const camera = new THREE.PerspectiveCamera()
  const cover = new GroundCover(new THREE.Scene(), new HeightSampler(data), camera)
  cover.sliceMs = Infinity
  const start = data.layout.spawns[0]
  try {
    for (const detailNear of [12, 24]) {
      cover.setBudget({ ...COVER_LEVELS[3], detailNear })
      const end = grassDetailEnd(detailNear)
      let closest = Infinity
      for (let d = 24; d <= 60; d += 0.5) {
        camera.position.set(start.x + d * Math.sin(Math.PI / 12), 0, start.z + d * Math.cos(Math.PI / 12))
        cover.update(1 / 30)
        // Read the actual draw list. Calling stats() would force a fresh sort on every frame.
        const layers = (cover as unknown as { layers: DrawLayer[] }).layers
        const [near, far] = layers.find(l => l.kind === 'grass')!.allBatches
        if (!end) expect(near.drawn).toBe(0)
        for (let i = 0; i < far.drawn * 3; i += 3) {
          const dx = far.originArr[i] - camera.position.x, dz = far.originArr[i + 2] - camera.position.z
          closest = Math.min(closest, dx * dx + dz * dz)
        }
      }
      expect(Number.isFinite(closest)).toBe(true)
      expect(Math.sqrt(closest)).toBeGreaterThanOrEqual(end)
    }
  } finally {
    cover.dispose()
    applyPlanet('volcanic', 1, { nameSeed: 0 })
  }
})
