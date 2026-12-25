import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'

// These meshes remain transform handles for life. A clone or a mesh sharing
// their geometry can still be a drawable in its own right.
const handles = new WeakSet<THREE.Mesh>()
export function isMovingBatchHandle(mesh: THREE.Mesh): boolean { return handles.has(mesh) }

/**
 * Several small moving parts drawn as one mesh. The source meshes stay in the scene graph as
 * invisible transform handles, so the mechanism that moves them is unchanged; `update()` copies
 * their vertices into one dynamic buffer in the frame of `root`. A few hundred vertices cost
 * microseconds on the CPU, where a draw for every fitting, petal and flap costs the GPU more.
 * The sources hang below `root`. Use movingSurfaces for mixed surface materials.
 *
 * Only the parts whose handles moved since the last update are copied and sent to the GPU, so
 * a batch can hold parts that rarely move (the jet's folding tail ring) beside ones that move
 * every frame (its control surfaces) at the cost of the latter. A handle that sets its own
 * matrix (matrixAutoUpdate off) is taken as it is. A part below a hidden handle is drawn
 * collapsed to a point: it is stowed out of sight.
 */
export class MovingBatch {
  readonly mesh: THREE.Mesh
  private readonly parts: {
    source: THREE.Mesh
    offset: number
    count: number
    srcCount: number
    pSrc: Float32Array
    nSrc: Float32Array
    idxArr: THREE.TypedArray | null
    last: Float32Array
    hidden: boolean | null
  }[] = []
  private readonly posAttr: THREE.BufferAttribute
  private readonly norAttr: THREE.BufferAttribute
  private readonly posDst: Float32Array
  private readonly norDst: Float32Array
  private readonly matrix = new THREE.Matrix4()
  private readonly normalMatrix = new THREE.Matrix3()

  constructor(private readonly root: THREE.Object3D, sources: THREE.Mesh[], name: string) {
    const geometries: THREE.BufferGeometry[] = []
    let offset = 0
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i]
      const g = source.geometry.index ? source.geometry.toNonIndexed() : source.geometry.clone()
      // Showroom drops unused UVs from cached parts on the first vehicle. A later
      // batch can also include fresh gear, so keep only what these untextured parts use.
      for (const attribute of Object.keys(g.attributes)) if (attribute !== 'position' && attribute !== 'normal') g.deleteAttribute(attribute)
      const count = g.attributes.position.count
      const sg = source.geometry
      const idx = sg.index
      this.parts.push({
        source,
        offset,
        count,
        srcCount: idx ? idx.count : sg.attributes.position.count,
        pSrc: sg.attributes.position.array as Float32Array,
        nSrc: sg.attributes.normal.array as Float32Array,
        idxArr: idx ? idx.array : null,
        last: new Float32Array(16),
        hidden: null,
      })
      offset += count
      geometries.push(g); source.visible = false
      handles.add(source)
    }
    const geometry = mergeGeometries(geometries)
    for (let i = 0; i < geometries.length; i++) geometries[i].dispose()
    this.posAttr = (geometry.attributes.position as THREE.BufferAttribute).setUsage(THREE.StreamDrawUsage)
    this.norAttr = (geometry.attributes.normal as THREE.BufferAttribute).setUsage(THREE.StreamDrawUsage)
    this.posDst = this.posAttr.array as Float32Array
    this.norDst = this.norAttr.array as Float32Array
    this.mesh = new THREE.Mesh(geometry, sources[0].material); this.mesh.name = name
    this.mesh.castShadow = sources.some(o => o.castShadow)
    // As the parts did before they were batched (NextJet: everything but glow and glass).
    this.mesh.receiveShadow = sources.some(o => o.receiveShadow)
    // The parts move inside one buffer, so a bounding sphere taken now would go stale.
    this.mesh.frustumCulled = false
    root.add(this.mesh)
    this.update()
  }

  /** Call after the handles have moved. Does not allocate. */
  update(): void {
    const posDst = this.posDst, norDst = this.norDst
    const parts = this.parts
    const root = this.root
    let posFrom = Infinity, posTo = -Infinity
    let norFrom = Infinity, norTo = -Infinity
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi]
      const { source, offset } = part
      // Check ancestor visibility first so already-hidden stowed parts skip matrix premultiplies.
      let hidden = false
      for (let o: THREE.Object3D | null = source.parent; o && o !== root; o = o.parent) {
        if (!o.visible) { hidden = true; break }
      }
      if (hidden && part.hidden === true) continue
      const count = part.srcCount
      if (hidden) {
        part.hidden = true
        if (offset < posFrom) posFrom = offset
        const end = offset + part.count
        if (end > posTo) posTo = end
        // Zero-area triangles at the root's origin: nothing is drawn. The normals keep their last values.
        posDst.fill(0, offset * 3, (offset + count) * 3)
        continue
      }
      // The handle's transform relative to the root, from local matrices only.
      this.matrix.identity()
      for (let o: THREE.Object3D | null = source; o && o !== root; o = o.parent) {
        if (o.matrixAutoUpdate) o.updateMatrix()
        this.matrix.premultiply(o.matrix)
      }
      const e = this.matrix.elements, last = part.last
      if (part.hidden === false) {
        let same = true
        for (let i = 0; i < 16; i++) if (e[i] !== last[i]) { same = false; break }
        if (same) continue
      }
      part.hidden = false
      last.set(e)
      if (offset < posFrom) posFrom = offset
      if (offset < norFrom) norFrom = offset
      const end = offset + part.count
      if (end > posTo) posTo = end
      if (end > norTo) norTo = end
      const m00 = e[0], m01 = e[4], m02 = e[8], m03 = e[12]
      const m10 = e[1], m11 = e[5], m12 = e[9], m13 = e[13]
      const m20 = e[2], m21 = e[6], m22 = e[10], m23 = e[14]
      const pSrc = part.pSrc, nSrc = part.nSrc, idxArr = part.idxArr
      // Pure rigid rotations (all control surfaces, petals, collars) preserve unit normals directly,
      // skipping 3x3 normalMatrix inversion and per-vertex Math.sqrt normalizations.
      const c0Sq = m00 * m00 + m10 * m10 + m20 * m20
      const c1Sq = m01 * m01 + m11 * m11 + m21 * m21
      const c2Sq = m02 * m02 + m12 * m12 + m22 * m22
      const rigid = Math.abs(c0Sq - 1) < 1e-4 && Math.abs(c1Sq - 1) < 1e-4 && Math.abs(c2Sq - 1) < 1e-4
        && Math.abs(m00 * m01 + m10 * m11 + m20 * m21) < 1e-4
        && Math.abs(m00 * m02 + m10 * m12 + m20 * m22) < 1e-4
        && Math.abs(m01 * m02 + m11 * m12 + m21 * m22) < 1e-4
      let dst = offset * 3
      if (rigid) {
        if (idxArr) {
          for (let i = 0; i < count; i++, dst += 3) {
            const src = idxArr[i] * 3
            const px = pSrc[src], py = pSrc[src + 1], pz = pSrc[src + 2]
            posDst[dst] = m00 * px + m01 * py + m02 * pz + m03
            posDst[dst + 1] = m10 * px + m11 * py + m12 * pz + m13
            posDst[dst + 2] = m20 * px + m21 * py + m22 * pz + m23
            const nx = nSrc[src], ny = nSrc[src + 1], nz = nSrc[src + 2]
            norDst[dst] = m00 * nx + m01 * ny + m02 * nz
            norDst[dst + 1] = m10 * nx + m11 * ny + m12 * nz
            norDst[dst + 2] = m20 * nx + m21 * ny + m22 * nz
          }
        } else {
          const srcEnd = count * 3
          for (let src = 0; src < srcEnd; src += 3, dst += 3) {
            const px = pSrc[src], py = pSrc[src + 1], pz = pSrc[src + 2]
            posDst[dst] = m00 * px + m01 * py + m02 * pz + m03
            posDst[dst + 1] = m10 * px + m11 * py + m12 * pz + m13
            posDst[dst + 2] = m20 * px + m21 * py + m22 * pz + m23
            const nx = nSrc[src], ny = nSrc[src + 1], nz = nSrc[src + 2]
            norDst[dst] = m00 * nx + m01 * ny + m02 * nz
            norDst[dst + 1] = m10 * nx + m11 * ny + m12 * nz
            norDst[dst + 2] = m20 * nx + m21 * ny + m22 * nz
          }
        }
      } else {
        this.normalMatrix.getNormalMatrix(this.matrix)
        const nm = this.normalMatrix.elements
        const n00 = nm[0], n01 = nm[3], n02 = nm[6]
        const n10 = nm[1], n11 = nm[4], n12 = nm[7]
        const n20 = nm[2], n21 = nm[5], n22 = nm[8]
        if (idxArr) {
          for (let i = 0; i < count; i++, dst += 3) {
            const src = idxArr[i] * 3
            const px = pSrc[src], py = pSrc[src + 1], pz = pSrc[src + 2]
            posDst[dst] = m00 * px + m01 * py + m02 * pz + m03
            posDst[dst + 1] = m10 * px + m11 * py + m12 * pz + m13
            posDst[dst + 2] = m20 * px + m21 * py + m22 * pz + m23
            const nx = nSrc[src], ny = nSrc[src + 1], nz = nSrc[src + 2]
            let rx = n00 * nx + n01 * ny + n02 * nz
            let ry = n10 * nx + n11 * ny + n12 * nz
            let rz = n20 * nx + n21 * ny + n22 * nz
            const lenSq = rx * rx + ry * ry + rz * rz
            if (lenSq > 0) {
              const invLen = 1 / Math.sqrt(lenSq)
              rx *= invLen; ry *= invLen; rz *= invLen
            }
            norDst[dst] = rx
            norDst[dst + 1] = ry
            norDst[dst + 2] = rz
          }
        } else {
          const srcEnd = count * 3
          for (let src = 0; src < srcEnd; src += 3, dst += 3) {
            const px = pSrc[src], py = pSrc[src + 1], pz = pSrc[src + 2]
            posDst[dst] = m00 * px + m01 * py + m02 * pz + m03
            posDst[dst + 1] = m10 * px + m11 * py + m12 * pz + m13
            posDst[dst + 2] = m20 * px + m21 * py + m22 * pz + m23
            const nx = nSrc[src], ny = nSrc[src + 1], nz = nSrc[src + 2]
            let rx = n00 * nx + n01 * ny + n02 * nz
            let ry = n10 * nx + n11 * ny + n12 * nz
            let rz = n20 * nx + n21 * ny + n22 * nz
            const lenSq = rx * rx + ry * ry + rz * rz
            if (lenSq > 0) {
              const invLen = 1 / Math.sqrt(lenSq)
              rx *= invLen; ry *= invLen; rz *= invLen
            }
            norDst[dst] = rx
            norDst[dst + 1] = ry
            norDst[dst + 2] = rz
          }
        }
      }
    }
    if (posTo >= 0) { this.send(this.posAttr, posFrom, posTo, this.posSent); this.posSent = true }
    if (norTo >= 0) { this.send(this.norAttr, norFrom, norTo, this.norSent); this.norSent = true }
  }

  /**
   * Mark vertices `from` to `to` for upload. One range per attribute at most: a range the
   * renderer has not taken yet (the mesh was not drawn) is widened, never queued behind.
   */
  private send(attribute: THREE.BufferAttribute, from: number, to: number, alreadySent: boolean): void {
    const size = attribute.itemSize, pending = attribute.updateRanges[0]
    if (pending) {
      const start = Math.min(pending.start, from * size), end = Math.max(pending.start + pending.count, to * size)
      pending.start = start; pending.count = end - start
    } else if (alreadySent) attribute.addUpdateRange(from * size, (to - from) * size)
    // The first upload creates the buffer and sends it whole.
    attribute.needsUpdate = true
  }
  private posSent = false
  private norSent = false

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    retire(this.mesh)
  }
}
