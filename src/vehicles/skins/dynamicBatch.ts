/**
 * Single-draw plain `THREE.Mesh` batch for small articulated vehicle parts (Buggy suspension arms,
 * shocks, mid-detail arms; Omega steel linkages and coilovers).
 *
 * Unlike `THREE.InstancedMesh`, a plain `THREE.Mesh` compiles against the exact same non-instanced
 * showroom PBR pipeline (`merged16|p` / `merged16|m`) as the vehicle body, eliminating duplicate
 * ~50-61 KB instanced PBR shaders at cold entry (#151) while keeping 1 draw call per batch.
 */
import * as THREE from 'three/webgpu'

export class DynamicMeshBatch extends THREE.Mesh {
  readonly slotCount: number
  private readonly vertCount: number
  private readonly srcPos: Float32Array
  private readonly srcNor: Float32Array | null
  private readonly posAttr: THREE.BufferAttribute
  private readonly norAttr: THREE.BufferAttribute | null
  private readonly matrices: Float64Array
  private readonly written: Uint8Array
  private dirty = false

  constructor(template: THREE.BufferGeometry, material: THREE.Material, count: number) {
    const posIn = template.getAttribute('position') as THREE.BufferAttribute
    const vertCount = posIn.count
    const totalVerts = vertCount * count

    const srcPos = new Float32Array(vertCount * 3)
    for (let i = 0; i < vertCount; i++) {
      const o = i * 3
      srcPos[o] = posIn.getX(i)
      srcPos[o + 1] = posIn.getY(i)
      srcPos[o + 2] = posIn.getZ(i)
    }

    const norIn = template.getAttribute('normal') as THREE.BufferAttribute | undefined
    let srcNor: Float32Array | null = null
    if (norIn) {
      srcNor = new Float32Array(vertCount * 3)
      for (let i = 0; i < vertCount; i++) {
        const o = i * 3
        srcNor[o] = norIn.getX(i)
        srcNor[o + 1] = norIn.getY(i)
        srcNor[o + 2] = norIn.getZ(i)
      }
    }

    const dstPos = new Float32Array(totalVerts * 3)
    const dstNor = srcNor ? new Float32Array(totalVerts * 3) : null
    for (let slot = 0; slot < count; slot++) {
      dstPos.set(srcPos, slot * vertCount * 3)
      if (dstNor && srcNor) dstNor.set(srcNor, slot * vertCount * 3)
    }

    const geometry = new THREE.BufferGeometry()
    const posAttr = new THREE.BufferAttribute(dstPos, 3).setUsage(THREE.StreamDrawUsage)
    geometry.setAttribute('position', posAttr)
    const norAttr = dstNor ? new THREE.BufferAttribute(dstNor, 3).setUsage(THREE.StreamDrawUsage) : null
    if (norAttr) geometry.setAttribute('normal', norAttr)

    // Tile every static per-vertex attribute (uv, surfaceId, etc.) identically across all slots.
    for (const [name, attr] of Object.entries(template.attributes)) {
      if (name === 'position' || name === 'normal') continue
      if (!(attr instanceof THREE.BufferAttribute)) continue
      const itemSize = attr.itemSize
      const arr = new Float32Array(totalVerts * itemSize)
      for (let slot = 0; slot < count; slot++) {
        const base = slot * vertCount * itemSize
        for (let v = 0; v < vertCount; v++) {
          const dst = base + v * itemSize
          for (let c = 0; c < itemSize; c++) {
            arr[dst + c] = attr.getComponent(v, c)
          }
        }
      }
      geometry.setAttribute(name, new THREE.BufferAttribute(arr, itemSize, attr.normalized))
    }

    if (template.index) {
      const idxIn = template.index
      const idxCount = idxIn.count
      const IndexCtor = totalVerts <= 65535 ? Uint16Array : Uint32Array
      const indices = new IndexCtor(idxCount * count)
      for (let slot = 0; slot < count; slot++) {
        const vOff = slot * vertCount
        const iOff = slot * idxCount
        for (let k = 0; k < idxCount; k++) indices[iOff + k] = idxIn.getX(k) + vOff
      }
      geometry.setIndex(new THREE.BufferAttribute(indices, 1))
    }

    super(geometry, material)
    this.slotCount = count
    this.vertCount = vertCount
    this.srcPos = srcPos
    this.srcNor = srcNor
    this.posAttr = posAttr
    this.norAttr = norAttr
    this.matrices = new Float64Array(count * 16)
    this.written = new Uint8Array(count)
    for (let slot = 0; slot < count; slot++) {
      const o = slot * 16
      this.matrices[o] = 1
      this.matrices[o + 5] = 1
      this.matrices[o + 10] = 1
      this.matrices[o + 15] = 1
    }
  }

  /** Transform slot `index` vertices and normals in place using `matrix` (zero allocations). */
  setMatrixAt(index: number, matrix: THREE.Matrix4, immediate = true): void {
    if (index < 0 || index >= this.slotCount) return
    const e = matrix.elements
    for (let k = 0; k < 16; k++) {
      if (!Number.isFinite(e[k])) return
    }
    const mOff = index * 16
    const mats = this.matrices
    if (this.written[index]) {
      let same = true
      for (let k = 0; k < 16; k++) {
        if (mats[mOff + k] !== e[k]) { same = false; break }
      }
      if (same) return
    }
    this.written[index] = 1
    for (let k = 0; k < 16; k++) mats[mOff + k] = e[k]

    const m00 = e[0], m10 = e[1], m20 = e[2]
    const m01 = e[4], m11 = e[5], m21 = e[6]
    const m02 = e[8], m12 = e[9], m22 = e[10]
    const tx = e[12], ty = e[13], tz = e[14]

    const srcPos = this.srcPos
    const dstPos = this.posAttr.array as Float32Array
    const n = this.vertCount
    const base = index * n * 3

    for (let i = 0, s = 0, d = base; i < n; i++, s += 3, d += 3) {
      const px = srcPos[s], py = srcPos[s + 1], pz = srcPos[s + 2]
      dstPos[d] = m00 * px + m01 * py + m02 * pz + tx
      dstPos[d + 1] = m10 * px + m11 * py + m12 * pz + ty
      dstPos[d + 2] = m20 * px + m21 * py + m22 * pz + tz
    }

    const srcNor = this.srcNor
    const norAttr = this.norAttr
    if (srcNor && norAttr) {
      const dstNor = norAttr.array as Float32Array
      // Cofactor of M_3x3 = det(M) * M^{-T}: exact inverse-transpose normal transform for non-uniform scale.
      let c00 = m11 * m22 - m21 * m12
      let c10 = m21 * m02 - m01 * m22
      let c20 = m01 * m12 - m11 * m02
      let c01 = m12 * m20 - m22 * m10
      let c11 = m22 * m00 - m02 * m20
      let c21 = m02 * m10 - m12 * m00
      let c02 = m10 * m21 - m20 * m11
      let c12 = m20 * m01 - m00 * m21
      let c22 = m00 * m11 - m10 * m01
      const det = m00 * c00 + m10 * c10 + m20 * c20
      if (Math.abs(det) < 1e-18) {
        for (let i = 0, d = base; i < n; i++, d += 3) {
          dstNor[d] = 0; dstNor[d + 1] = 1; dstNor[d + 2] = 0
        }
      } else {
        if (det < 0) {
          c00 = -c00; c10 = -c10; c20 = -c20
          c01 = -c01; c11 = -c11; c21 = -c21
          c02 = -c02; c12 = -c12; c22 = -c22
        }
        for (let i = 0, s = 0, d = base; i < n; i++, s += 3, d += 3) {
          const nx = srcNor[s], ny = srcNor[s + 1], nz = srcNor[s + 2]
          const ox = c00 * nx + c01 * ny + c02 * nz
          const oy = c10 * nx + c11 * ny + c12 * nz
          const oz = c20 * nx + c21 * ny + c22 * nz
          const lenSq = ox * ox + oy * oy + oz * oz
          const invLen = lenSq > 0 ? 1 / Math.sqrt(lenSq) : 1
          dstNor[d] = ox * invLen
          dstNor[d + 1] = oy * invLen
          dstNor[d + 2] = oz * invLen
        }
      }
    }

    if (immediate) {
      this.posAttr.needsUpdate = true
      if (this.norAttr) this.norAttr.needsUpdate = true
      this.dirty = false
    } else {
      this.dirty = true
    }
  }

  /** Read back slot `index`'s last written matrix (matches `InstancedMesh.getMatrixAt`). */
  getMatrixAt(index: number, out: THREE.Matrix4): void {
    const mOff = index * 16
    const e = out.elements
    const mats = this.matrices
    for (let k = 0; k < 16; k++) e[k] = mats[mOff + k]
  }

  /** Flush deferred vertex/normal uploads once after updating all slots in a frame. */
  commit(): void {
    if (!this.dirty) return
    this.dirty = false
    this.posAttr.needsUpdate = true
    if (this.norAttr) this.norAttr.needsUpdate = true
  }
}
