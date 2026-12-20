/**
 * #784: crossing the seam of a wrapping world changes nothing on screen.
 *
 * ProceduralTerrain.keepSeam moves the player and the camera back a whole tile a few metres past
 * an edge. Two things used to show it:
 *  - the ground cover replanted its whole treadmill over about four frames, so the grass and the
 *    ground's shading under it vanished at every crossing;
 *  - the ground's shading noise read the unwrapped world position, so the rock, soil and snow
 *    breakup under the whole view changed at the moment of the shift and stayed changed.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { generateTerrain } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { tileCells, tileFrequencyShift } from '../../src/world/terrain/tileNoise'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

/** Every plant drawn: (x + dx, z, scale). */
function plants(scene: THREE.Scene, dx = 0): number[][] {
  const out: number[][] = []
  for (const mesh of scene.getObjectByName('groundcover')!.children as THREE.Mesh[]) {
    const g = mesh.geometry as THREE.InstancedBufferGeometry
    const o = g.getAttribute('aOrigin'), p = g.getAttribute('aParam')
    for (let k = 0; k < g.instanceCount; k++) out.push([o.getX(k) + dx, o.getZ(k), p.getY(k)])
  }
  return out
}

/**
 * The same plants, each with a partner within 2 mm and the same size. Origins are 32-bit floats: a
 * plant 336 m along carried a tile to -1712 m keeps its place to about 0.1 mm, not exactly.
 */
function expectSamePlants(a: number[][], b: number[][]): void {
  expect(a.length).toBe(b.length)
  const key = (x: number, z: number) => `${Math.round(x * 10)},${Math.round(z * 10)}`
  const grid = new Map<string, number[][]>()
  for (const p of b) { const k = key(p[0], p[1]); const l = grid.get(k); if (l) l.push(p); else grid.set(k, [p]) }
  let unmatched = 0
  for (const p of a) {
    let found = false
    const ix = Math.round(p[0] * 10), iz = Math.round(p[1] * 10)
    for (let dx = -1; dx <= 1 && !found; dx++) for (let dz = -1; dz <= 1 && !found; dz++) {
      for (const q of grid.get(`${ix + dx},${iz + dz}`) ?? []) {
        if (Math.abs(q[0] - p[0]) < 0.002 && Math.abs(q[1] - p[1]) < 0.002 && Math.abs(q[2] - p[2]) < 1e-4) { found = true; break }
      }
    }
    if (!found) unmatched++
  }
  expect(unmatched).toBe(0)
}

describe('the world seam (#784)', () => {
  it('carries the ground cover across a tile without replanting, the same plants and the same coverage under them', () => {
    const settings = defaultTerrainSettings()
    settings.look = 1
    const data = generateTerrain(7, settings)
    const sampler = new HeightSampler(data)
    const size = data.size
    const pad = data.layout.spawns[0]
    const start = { x: pad.x - pad.dirZ * 45, z: pad.z + pad.dirX * 45 }
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(start.x, 0, start.z)
    const scene = new THREE.Scene()
    const cover = new GroundCover(scene, sampler, camera)
    cover.setLevel(2)
    cover.update()
    for (let i = 0; i < 2000 && !cover.stats().settled; i++) cover.update()
    expect(cover.stats().settled).toBe(true)
    const before = plants(scene)
    expect(before.length).toBeGreaterThan(500)
    // What the terrain reads from the coverage map under each plant, before the crossing.
    type Inner = { cover: Uint8Array; coverOff: { x: number; z: number } }
    const inner = cover as unknown as Inner
    const texel = (x: number, z: number) => {
      const w = (g: number) => ((g % 176) + 176) % 176
      return inner.cover[w(Math.floor(z / 0.8) + inner.coverOff.z) * 176 + w(Math.floor(x / 0.8) + inner.coverOff.x)]
    }
    const probes = before.slice(0, 400)
    const shadeBefore = probes.map(([x, z]) => texel(x, z))

    // The seam: the camera is moved back a whole tile, and the cover with it (keepSeam).
    camera.position.x -= size
    cover.shiftTile(-size, 0)
    cover.sliceMs = 0 // the smallest replanting budget: any replant would show as unsettled
    cover.update()
    expect(cover.stats().settled).toBe(true)
    // The same plants, a tile along; and the same coverage under each of them.
    expectSamePlants(plants(scene, size), before)
    expect(probes.map(([x, z]) => texel(x - size, z))).toEqual(shadeBefore)

    // And exactly what a cover started there would plant.
    const fresh = new THREE.Scene()
    const freshCamera = new THREE.PerspectiveCamera()
    freshCamera.position.copy(camera.position)
    const other = new GroundCover(fresh, sampler, freshCamera)
    other.setLevel(2)
    other.update()
    expectSamePlants(plants(fresh), plants(scene))
  })

  it('shades the ground with noise that repeats with the tile, in WGSL and GLSL', () => {
    // A frequency becomes a whole number of cells per tile; the slowest fields move most.
    expect(tileCells(2048, 0.09)).toBe(184)
    expect(tileFrequencyShift(2048, 0.7)).toBeLessThan(0.001)
    for (const look of [0, 2]) {
      const field = new ClipmapField()
      const ground = createTerrainMaterial(field.nodes())
      ground.setLook(look, look === 0, look === 0, look === 2 ? 50 : 1e6)
      ground.setLavaBanks()
      ground.setRoads([], 2048, [{ x: 0, z: 0 }])
      const geo = new THREE.PlaneGeometry(4, 4, 2, 2)
      const n = geo.getAttribute('position').count
      geo.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(n), 1))
      geo.setAttribute('road', new THREE.BufferAttribute(new Float32Array(n), 1))
      try {
        for (const [Builder, lang] of [[THREE.WGSLNodeBuilder, 'wgsl'], [THREE.GLSLNodeBuilder, 'glsl']] as const) {
          const { vertex, fragment } = buildStages(new THREE.Mesh(geo, ground.material), Builder)
          expect(shaderScopeErrors(vertex, fragment, lang), `look ${look} ${lang}`).toEqual([])
          for (const stage of [vertex, fragment]) {
            // No noise of the unwrapped world position is left in the ground's shading.
            expect(stage, `look ${look} ${lang}`).not.toMatch(/mx_perlin|mx_hash_int|simplex3F16/)
          }
          expect(fragment, `look ${look} ${lang}`).toMatch(/tileNoise/)
        }
      } finally {
        ground.dispose()
        geo.dispose()
      }
    }
  })
})
