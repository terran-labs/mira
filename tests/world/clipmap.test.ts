import { expect, it } from 'vitest'
import { MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { clipmapSpacing, terrainClipmap } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { RING_RADIUS as R, ringHole, ringIndices, ringVertex, snapRing } from '../../src/world/terrain/clipmapGrid'
import { HeightSampler } from '../../src/world/terrain/sampler'
import type { TerrainData } from '../../src/world/terrain/generate'

it('builds the terrain material nodes before a shader builder is active', () => {
  const { position, normal, viewNormal, volcanic, road } = new ClipmapField().nodes()
  for (const node of [position, normal, viewNormal, volcanic, road]) expect(node.isNode).toBe(true)
})

it('matches the child boundary to the parent hole across positive and negative camera snaps', () => {
  for (const x of [-124.01, -4.001, -2, -0.01, 0, 1.99, 4, 13.01, 1003]) {
    for (const s of [0.5, 1, 2, 4, 8, 16]) {
      const offset = ringHole(x, 2*s)
      expect([0, 1]).toContain(offset)
      for (const side of [-1, 1]) {
        expect(snapRing(x, 2*s)+(offset+side*R/2)*2*s).toBe(snapRing(x,s)+side*R*s)
      }
    }
  }
  for (const s of [0.5, 2, 8]) for (const camera of [-2.001, -1.999, 0.2, 1.99, 2.01]) {
    const camZ = -camera
    const point = (i: number, j: number, step: number) => ringVertex(i,j,step,
      snapRing(camera,step),snapRing(camZ,step),camera,camZ,4096)
    const hx = ringHole(camera,2*s), hz = ringHole(camZ,2*s)
    for (const side of [-1,1]) for (let i = -R; i <= R; i++) {
      const parent = Math.floor(i/2)
      expect(point(i,side*R,s)).toEqual(point(hx+parent,hz+side*R/2,2*s))
      expect(point(side*R,i,s)).toEqual(point(hx+side*R/2,hz+parent,2*s))
    }
  }
  for (const hx of [0,1]) for (const hz of [0,1]) {
    const indices = ringIndices({ x: hx, z: hz })
    const cells = new Set<number>()
    for (let i = 0; i < indices.length; i += 6) cells.add(indices[i])
    for (let z = -R; z < R; z++) for (let x = -R; x < R; x++) {
      const hole = x >= hx-R/2 && x < hx+R/2 && z >= hz-R/2 && z < hz+R/2
      expect(cells.has((z+R)*(2*R+1)+x+R)).toBe(!hole)
    }
  }
})

it('keeps the drivable surface within a centimetre through moving fine-ring transitions and tile wraps', () => {
  const n = 129, size = 512
  const heights = Float32Array.from({ length: n*n }, (_,i) =>
    16*Math.cos((i%n)*Math.PI/8)*Math.sin(Math.floor(i/n)*Math.PI/4))
  const data = { size, resolution: n, cell: 4, heights, roadDist: new Float32Array(n*n).fill(100),
    volcanic: new Float32Array(n*n) } as TerrainData
  const sampler = new HeightSampler(data)
  const field = new ClipmapField(), material = new MeshBasicMaterial()
  const meshes = createClipmap(data,material,field)
  const previous = clipmapSpacing.value
  try {
    for (const spacing of [0.5,1,2,4]) {
      params.set(clipmapSpacing.def.id, spacing)
      for (const cx of [-255.99, -33.1, 0.01, 255.99, 512.33]) {
        meshes.updateLod(new Vector3(cx,4,1.2))
        for (let offset = -22.3; offset < 23; offset += 0.47) {
          const x = cx+offset, z = offset*0.79
          const y = meshes.heightAt(x,z)
          expect(Math.abs(y - sampler.heightAt(x,z))).toBeLessThanOrEqual(0.010001)
          expect(meshes.heightAt(x+size,z-size)).toBeCloseTo(y, 6)
        }
      }
    }
    expect(field.atlas.image.width).toBe(n-1)
    expect(terrainClipmap.def.default).toBe(1)
    expect(terrainClipmap.def.scope).toBe('client')
  } finally {
    params.set(clipmapSpacing.def.id, previous)
    meshes.dispose()
    material.dispose()
  }
})
