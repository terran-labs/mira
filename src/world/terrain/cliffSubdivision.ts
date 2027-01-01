import * as THREE from 'three/webgpu'
import { meanFireRock } from './fireSoil'
import { bicubicElevation } from './bicubic'
import type { TerrainData } from './generate'
import { nearWeldedRock } from './caves/cavernLayout'

/** Offsets point to four anti-diagonally split half-cells, in row-major order. */
export interface CliffDetail {
  geometry: THREE.BufferGeometry
  offsets: Int32Array
}

function appendAttr(base: THREE.BufferGeometry, target: THREE.BufferGeometry, name: string, extra: number[]): void {
  const attr = base.getAttribute(name)
  const src = attr.array
  const array = new Float32Array(src.length + extra.length)
  array.set(src)
  array.set(extra, src.length)
  target.setAttribute(name, new THREE.BufferAttribute(array, attr.itemSize))
}

export function refineCliffs(base: THREE.BufferGeometry, data: TerrainData, x0: number, z0: number,
  cells: number, roadClear: number, minSlopeY: number): CliffDetail | undefined {
  const positions = base.getAttribute('position')
  const normals = base.getAttribute('normal')
  const volcanic = base.getAttribute('volcanic')
  const road = base.getAttribute('road')
  const posArr = positions.array
  const normArr = normals.array
  const volcArr = volcanic.array
  const roadArr = road.array
  const v = cells + 1
  const cellCount = cells * cells
  const cellSize = data.cell
  const halfSize = data.size * 0.5
  const minGradientSq = cellSize * cellSize * (1 / (minSlopeY * minSlopeY) - 1)
  const eligible = new Uint8Array(cellCount)
  let anyEligible = false
  for (let z = 0; z < cells; z++) {
    const zv = z * v
    const zc = z * cells
    const wz = (z0 + z + 0.5) * cellSize - halfSize
    for (let x = 0; x < cells; x++) {
      const a = zv + x, b = a + 1, c = a + v, d = c + 1
      const ha = posArr[a * 3 + 1], hb = posArr[b * 3 + 1], hc = posArr[c * 3 + 1], hd = posArr[d * 3 + 1]
      // Protect both collision faces, including a shallow shelf beside a steep wall.
      const ab = hb - ha, dc = hd - hc, ac = hc - ha, db = hd - hb
      const meanX = (ab + dc) * 0.5
      const meanZ = (ac + db) * 0.5
      const s0 = meanX * meanX + meanZ * meanZ
      const s1 = ab * ab + ac * ac
      const s2 = dc * dc + db * db
      const slope = s0 < s1 ? (s0 < s2 ? s0 : s2) : (s1 < s2 ? s1 : s2)
      if (slope <= minGradientSq) continue
      const ra = roadArr[a], rb = roadArr[b], rc = roadArr[c], rd = roadArr[d]
      const minRoad = ra < rb ? (ra < rc ? (ra < rd ? ra : rd) : (rc < rd ? rc : rd)) : (rb < rc ? (rb < rd ? rb : rd) : (rc < rd ? rc : rd))
      // By a cavern or a welded spring cave the rock is joined to the ground as the collider has
      // it: a curved midpoint there would bulge through the join.
      if (minRoad > roadClear && !nearWeldedRock(data, (x0 + x + 0.5) * cellSize - halfSize, wz)) {
        eligible[zc + x] = 1
        anyEligible = true
      }
    }
  }
  const original = base.index!
  if (!anyEligible) {
    const origArr = original.array
    let same = true
    let oi = 0
    for (let z = 0; z < cells && same; z++) {
      const zv = z * v
      for (let x = 0; x < cells; x++) {
        const a = zv + x, b = a + 1, c = a + v, d = c + 1
        if (origArr[oi] !== a || origArr[oi + 1] !== c || origArr[oi + 2] !== b ||
            origArr[oi + 3] !== b || origArr[oi + 4] !== c || origArr[oi + 5] !== d) {
          same = false
          break
        }
        oi += 6
      }
    }
    if (same) return undefined
  }
  const offsets = new Int32Array(cellCount).fill(-1)
  const indices: number[] = []
  const extraPositions: number[] = [], extraNormals: number[] = [], extraVolcanic: number[] = [], extraRoad: number[] = []
  const gridW = 2 * cells + 1
  const midpoints = new Int32Array(gridW * gridW).fill(-1)
  const baseCount = positions.count
  const add2 = (x2: number, z2: number, i0: number, i1: number, cubic: boolean): number => {
    const key = z2 * gridW + x2
    const cached = midpoints[key]
    if (cached >= 0) return cached
    const index = baseCount + extraRoad.length
    midpoints[key] = index
    const p0 = i0 * 3, p1 = i1 * 3
    const nx = normArr[p0] + normArr[p1]
    const ny = normArr[p0 + 1] + normArr[p1 + 1]
    const nz = normArr[p0 + 2] + normArr[p1 + 2]
    const lenSq = nx * nx + ny * ny + nz * nz
    const gx = x0 + x2 * 0.5, gz = z0 + z2 * 0.5
    extraPositions.push(gx * cellSize - halfSize,
      cubic ? bicubicElevation(data, gx, gz) : (posArr[p0 + 1] + posArr[p1 + 1]) * 0.5, gz * cellSize - halfSize)
    if (lenSq > 1e-12) {
      const invLen = 1 / Math.sqrt(lenSq)
      extraNormals.push(nx * invLen, ny * invLen, nz * invLen)
    } else {
      extraNormals.push(0, 1, 0)
    }
    extraVolcanic.push(meanFireRock(volcArr[i0], volcArr[i1]))
    extraRoad.push((roadArr[i0] + roadArr[i1]) * 0.5)
    return index
  }
  const add4 = (x2: number, z2: number, i0: number, i1: number, i2: number, i3: number): number => {
    const key = z2 * gridW + x2
    const cached = midpoints[key]
    if (cached >= 0) return cached
    const index = baseCount + extraRoad.length
    midpoints[key] = index
    const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3, p3 = i3 * 3
    const nx = normArr[p0] + normArr[p1] + normArr[p2] + normArr[p3]
    const ny = normArr[p0 + 1] + normArr[p1 + 1] + normArr[p2 + 1] + normArr[p3 + 1]
    const nz = normArr[p0 + 2] + normArr[p1 + 2] + normArr[p2 + 2] + normArr[p3 + 2]
    const lenSq = nx * nx + ny * ny + nz * nz
    const gx = x0 + x2 * 0.5, gz = z0 + z2 * 0.5
    extraPositions.push(gx * cellSize - halfSize, bicubicElevation(data, gx, gz), gz * cellSize - halfSize)
    if (lenSq > 1e-12) {
      const invLen = 1 / Math.sqrt(lenSq)
      extraNormals.push(nx * invLen, ny * invLen, nz * invLen)
    } else {
      extraNormals.push(0, 1, 0)
    }
    extraVolcanic.push(volcArr[i0] < 0
      ? meanFireRock(meanFireRock(volcArr[i0], volcArr[i1]), meanFireRock(volcArr[i2], volcArr[i3]))
      : (volcArr[i0] + volcArr[i1] + volcArr[i2] + volcArr[i3]) * 0.25)
    extraRoad.push((roadArr[i0] + roadArr[i1] + roadArr[i2] + roadArr[i3]) * 0.25)
    return index
  }
  for (let z = 0; z < cells; z++) {
    const zv = z * v
    const zc = z * cells
    const z2 = z * 2
    for (let x = 0; x < cells; x++) {
      const a = zv + x, b = a + 1, c = a + v, d = c + 1
      const cell = zc + x
      if (!eligible[cell]) {
        indices.push(a, c, b, b, c, d)
        continue
      }
      offsets[cell] = indices.length
      const x2 = x * 2
      // Chunk boundaries can meet a different LOD. Keep those and all transition edges linear.
      const top = add2(x2 + 1, z2, a, b, z > 0 && eligible[cell - cells] !== 0)
      const bottom = add2(x2 + 1, z2 + 2, c, d, z + 1 < cells && eligible[cell + cells] !== 0)
      const left = add2(x2, z2 + 1, a, c, x > 0 && eligible[cell - 1] !== 0)
      const right = add2(x2 + 2, z2 + 1, b, d, x + 1 < cells && eligible[cell + 1] !== 0)
      const center = add4(x2 + 1, z2 + 1, a, b, c, d)
      indices.push(a, left, top, top, left, center, top, center, b, b, center, right,
        left, c, center, center, c, bottom, center, bottom, right, right, bottom, d)
    }
  }
  for (let i = cellCount * 6; i < original.count; i++) indices.push(original.getX(i))
  const geometry = new THREE.BufferGeometry()
  appendAttr(base, geometry, 'position', extraPositions)
  appendAttr(base, geometry, 'normal', extraNormals)
  appendAttr(base, geometry, 'volcanic', extraVolcanic)
  appendAttr(base, geometry, 'road', extraRoad)
  geometry.setIndex(indices)
  geometry.boundingBox = base.boundingBox
  geometry.boundingSphere = base.boundingSphere
  return { geometry, offsets }
}
