import * as THREE from 'three/webgpu'
import { bicubicElevation } from './bicubic'
import type { TerrainData } from './generate'
import { nearWeldedRock } from './caves/cavernLayout'

/** Offsets point to four anti-diagonally split half-cells, in row-major order. */
export interface CliffDetail {
  geometry: THREE.BufferGeometry
  offsets: Int32Array
}

export function refineCliffs(base: THREE.BufferGeometry, data: TerrainData, x0: number, z0: number,
  cells: number, roadClear: number, minSlopeY: number): CliffDetail | undefined {
  const positions = base.getAttribute('position')
  const normals = base.getAttribute('normal')
  const volcanic = base.getAttribute('volcanic')
  const road = base.getAttribute('road')
  const v = cells + 1
  const offsets = new Int32Array(cells * cells).fill(-1)
  const indices: number[] = []
  const extraPositions: number[] = [], extraNormals: number[] = [], extraVolcanic: number[] = [], extraRoad: number[] = []
  const midpoints = new Map<number, number>()
  const minGradientSq = data.cell ** 2 * (1 / minSlopeY ** 2 - 1)
  const add = (x: number, z: number, corners: number[], cubic: boolean) => {
    const key = 2 * z * (2 * cells + 1) + 2 * x
    const cached = midpoints.get(key)
    if (cached !== undefined) return cached
    const index = positions.count + extraRoad.length
    midpoints.set(key, index)
    let y = 0, nx = 0, ny = 0, nz = 0, mask = 0, distance = 0
    for (const i of corners) {
      y += positions.getY(i)
      nx += normals.getX(i)
      ny += normals.getY(i)
      nz += normals.getZ(i)
      mask += volcanic.getX(i)
      distance += road.getX(i)
    }
    const length = Math.hypot(nx, ny, nz)
    const gx = x0 + x, gz = z0 + z
    extraPositions.push(gx * data.cell - data.size / 2,
      cubic ? bicubicElevation(data, gx, gz) : y / corners.length, gz * data.cell - data.size / 2)
    extraNormals.push(nx / length, ny / length, nz / length)
    extraVolcanic.push(mask / corners.length)
    extraRoad.push(distance / corners.length)
    return index
  }
  const eligible = new Uint8Array(cells * cells)
  for (let z = 0; z < cells; z++) {
    for (let x = 0; x < cells; x++) {
      const a = z * v + x, b = a + 1, c = a + v, d = c + 1
      const ha = positions.getY(a), hb = positions.getY(b), hc = positions.getY(c), hd = positions.getY(d)
      // Protect both collision faces, including a shallow shelf beside a steep wall.
      const meanX = (hb - ha + hd - hc) / 2
      const meanZ = (hc - ha + hd - hb) / 2
      const slope = Math.min(meanX ** 2 + meanZ ** 2,
        (hb - ha) ** 2 + (hc - ha) ** 2, (hd - hc) ** 2 + (hd - hb) ** 2)
      // By a cavern or a welded spring cave the rock is joined to the ground as the collider has
      // it: a curved midpoint there would bulge through the join.
      if (slope > minGradientSq && Math.min(road.getX(a), road.getX(b), road.getX(c), road.getX(d)) > roadClear
        && !nearWeldedRock(data, (x0 + x + 0.5) * data.cell - data.size / 2, (z0 + z + 0.5) * data.cell - data.size / 2)) {
        eligible[z * cells + x] = 1
      }
    }
  }
  for (let z = 0; z < cells; z++) {
    for (let x = 0; x < cells; x++) {
      const a = z * v + x, b = a + 1, c = a + v, d = c + 1
      const cell = z * cells + x
      if (!eligible[cell]) {
        indices.push(a,c,b,b,c,d)
        continue
      }
      offsets[z * cells + x] = indices.length
      // Chunk boundaries can meet a different LOD. Keep those and all transition edges linear.
      const top = add(x+0.5,z,[a,b],z > 0 && !!eligible[cell-cells])
      const bottom = add(x+0.5,z+1,[c,d],z+1 < cells && !!eligible[cell+cells])
      const left = add(x,z+0.5,[a,c],x > 0 && !!eligible[cell-1])
      const right = add(x+1,z+0.5,[b,d],x+1 < cells && !!eligible[cell+1])
      const center = add(x+0.5,z+0.5,[a,b,c,d],true)
      indices.push(a,left,top, top,left,center, top,center,b, b,center,right,
        left,c,center, center,c,bottom, center,bottom,right, right,bottom,d)
    }
  }
  const original = base.index!
  if (!extraRoad.length && indices.every((value, i) => value === original.getX(i))) return undefined
  for (let i = cells*cells*6; i < original.count; i++) indices.push(original.getX(i))
  const geometry = new THREE.BufferGeometry()
  for (const [name, extra] of Object.entries({ position: extraPositions, normal: extraNormals, volcanic: extraVolcanic, road: extraRoad })) {
    const attr = base.getAttribute(name)
    const array = new Float32Array(attr.array.length + extra.length)
    array.set(attr.array)
    array.set(extra, attr.array.length)
    geometry.setAttribute(name, new THREE.BufferAttribute(array, attr.itemSize))
  }
  geometry.setIndex(indices)
  geometry.boundingBox = base.boundingBox
  geometry.boundingSphere = base.boundingSphere
  return { geometry, offsets }
}
