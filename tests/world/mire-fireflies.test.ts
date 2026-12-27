import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { FLORA } from '../../src/world/terrain/flora'
import { fireflies } from '../../src/world/terrain/fireflies'
import { generateTerrain } from '../../src/world/terrain/generate'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { flyReeds, mireBlink, mireFlyWidth } from '../../src/world/terrain/mireFireflies'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('leaves the dry plateau and gaps between reed pockets dark', () => {
  const layer = FLORA[8].layers(100).find(l => l.motes)!
  const count = (flow: number, pocket: number) => {
    const ground = { x: 137.7, y: 17.7, z: 76.8, treeLine: 50, flow, pocket, patch: 0.5, region: 0.6,
      rock: 0, clump: 0, clumpD: 0, outX: 0, outZ: 0 }
    let n = 0
    for (let h = 0; h < 256; h++) {
      const p = { scale: 0, lx: 0, lz: 0, shape: 0, r: 0, g: 0, b: 0 }
      layer.grow(ground, Math.imul(h, 2654435761) >>> 0, p)
      if (p.scale > 0) n++
    }
    return n
  }
  expect(count(0, 1)).toBe(0)
  expect(count(1, 0)).toBe(0)
  expect(count(1, 0.85)).toBeGreaterThan(1)
})

it('blinks independently, coasts dark and never lights inside a wave or at the lens', () => {
  const eye = new T.Vector3(0, 1, 5)
  const batch = { drawn: 1, originArr: new Float32Array([0, 0, 0]), paramArr: new Float32Array([0, 1, 0, 1]), groundArr: new Float32Array(4) }
  let lit = 0, separate = 0
  for (let i = 0; i < 600; i++) {
    const t = i / 30
    if ((mireBlink(t, 0) > 0) !== (mireBlink(t, 2) > 0)) separate++
    flyReeds(batch, eye, t, 40, () => 0, () => -1)
    if (batch.groundArr[3] > 0) {
      lit++
      expect(batch.groundArr[1]).toBeGreaterThan(0.3)
      expect(batch.groundArr[1]).toBeLessThan(3)
      flyReeds(batch, eye, t, 40, () => 0, () => 1)
      expect(batch.groundArr[3]).toBe(0)
    }
  }
  expect(separate).toBeGreaterThan(0)
  expect(lit).toBeGreaterThan(0)
  expect(lit).toBeLessThan(300)
  expect(mireFlyWidth(0, 2)).toBe(0)
  for (const d of [0.5, 1, 4, 20]) expect(mireFlyWidth(d, 2) / d).toBeLessThan(0.02)
})

it('draws zero fireflies with the Mire camera submerged at the reported depth, even at night', () => {
  const saved = params.snapshot('all')
  applyPlanet('swamp', 886002, { source: 'preset' })
  const sampler = new HeightSampler(generateTerrain(886002, currentTerrainSettings()))
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const cover = new GroundCover(scene, sampler, camera, () => 7, null, undefined, false, () => 0)
  try {
    camera.position.set(909.9, -56.2, 94.7)
    cover.update()
    expect(fireflies.night.value).toBeGreaterThan(0)
    const flies = scene.getObjectByName('fireflies') as T.Mesh<T.InstancedBufferGeometry>
    expect(flies.visible).toBe(false)
    const roots = flies.geometry.getAttribute('aOrigin')
    for (let i = 0; i < flies.geometry.instanceCount; i++) expect(roots.getY(i)).toBeGreaterThan(0)
  } finally {
    cover.dispose()
    params.applySnapshot(saved)
  }
})
