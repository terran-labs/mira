import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

/**
 * Several small moving parts drawn as one mesh. The source meshes stay in the scene graph as
 * invisible transform handles, so the mechanism that moves them is unchanged; `update()` copies
 * their vertices into one dynamic buffer in the frame of `root`. A few hundred vertices cost
 * microseconds on the CPU, where a draw for every fitting, petal and flap costs the GPU more.
 * The sources must share one material and hang below `root`.
 *
 * Only the parts whose handles moved since the last update are copied and sent to the GPU, so
 * a batch can hold parts that rarely move (the jet's folding tail ring) beside ones that move
 * every frame (its control surfaces) at the cost of the latter. A handle that sets its own
 * matrix (matrixAutoUpdate off) is taken as it is. A part below a hidden handle is drawn
 * collapsed to a point: it is stowed out of sight.
 */
export class MovingBatch {
  readonly mesh: THREE.Mesh
  private readonly parts: { source: THREE.Mesh; offset: number; count: number; last: Float32Array; hidden: boolean | null }[] = []
  private readonly matrix = new THREE.Matrix4()
  private readonly normalMatrix = new THREE.Matrix3()
  private readonly vertex = new THREE.Vector3()

  constructor(private readonly root: THREE.Object3D, sources: THREE.Mesh[], name: string) {
    const geometries: THREE.BufferGeometry[] = []
    let offset = 0
    for (const source of sources) {
      const g = source.geometry.index ? source.geometry.toNonIndexed() : source.geometry.clone()
      for (const attribute of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(attribute)) g.deleteAttribute(attribute)
      const count = g.attributes.position.count
      this.parts.push({ source, offset, count, last: new Float32Array(16), hidden: null }); offset += count
      geometries.push(g); source.visible = false
    }
    const geometry = mergeGeometries(geometries)
    geometries.forEach(g => g.dispose())
    ;(geometry.attributes.position as THREE.BufferAttribute).setUsage(THREE.StreamDrawUsage)
    ;(geometry.attributes.normal as THREE.BufferAttribute).setUsage(THREE.StreamDrawUsage)
    this.mesh = new THREE.Mesh(geometry, sources[0].material); this.mesh.name = name
    this.mesh.castShadow = sources.some(o => o.castShadow)
    // The parts move inside one buffer, so a bounding sphere taken now would go stale.
    this.mesh.frustumCulled = false
    root.add(this.mesh)
    this.update()
  }

  /** Call after the handles have moved. Does not allocate. */
  update(): void {
    const positions = this.mesh.geometry.attributes.position as THREE.BufferAttribute, normals = this.mesh.geometry.attributes.normal as THREE.BufferAttribute
    let from = Infinity, to = -Infinity
    for (const part of this.parts) {
      const { source, offset } = part
      // The handle's transform relative to the root, from local matrices only.
      this.matrix.identity()
      let hidden = false
      for (let o: THREE.Object3D | null = source; o && o !== this.root; o = o.parent) {
        if (o.matrixAutoUpdate) o.updateMatrix()
        this.matrix.premultiply(o.matrix)
        if (o !== source && !o.visible) hidden = true
      }
      const e = this.matrix.elements, last = part.last
      if (part.hidden === hidden) {
        // A stowed part stays stowed wherever its handle is; a shown one is unchanged if its handle is.
        let same = true
        if (!hidden) for (let i = 0; i < 16; i++) if (e[i] !== last[i]) { same = false; break }
        if (same) continue
      }
      part.hidden = hidden
      last.set(e)
      from = Math.min(from, offset); to = Math.max(to, offset + part.count)
      const g = source.geometry, p = g.attributes.position, n = g.attributes.normal
      const count = g.index?.count ?? p.count
      if (hidden) {
        // Zero-area triangles at the root's origin: nothing is drawn. The normals keep their last values.
        for (let i = 0; i < count; i++) positions.setXYZ(offset + i, 0, 0, 0)
        continue
      }
      this.normalMatrix.getNormalMatrix(this.matrix)
      for (let i = 0; i < count; i++) {
        const index = g.index ? g.index.getX(i) : i
        this.vertex.fromBufferAttribute(p, index).applyMatrix4(this.matrix)
        positions.setXYZ(offset + i, this.vertex.x, this.vertex.y, this.vertex.z)
        this.vertex.fromBufferAttribute(n, index).applyNormalMatrix(this.normalMatrix)
        normals.setXYZ(offset + i, this.vertex.x, this.vertex.y, this.vertex.z)
      }
    }
    if (to < 0) return
    this.send(positions, from, to); this.send(normals, from, to)
  }

  /**
   * Mark vertices `from` to `to` for upload. One range per attribute at most: a range the
   * renderer has not taken yet (the mesh was not drawn) is widened, never queued behind.
   */
  private send(attribute: THREE.BufferAttribute, from: number, to: number): void {
    const size = attribute.itemSize, pending = attribute.updateRanges[0]
    if (pending) {
      const start = Math.min(pending.start, from * size), end = Math.max(pending.start + pending.count, to * size)
      pending.start = start; pending.count = end - start
    } else if (this.sent) attribute.addUpdateRange(from * size, (to - from) * size)
    // The first upload creates the buffer and sends it whole.
    attribute.needsUpdate = true
    if (attribute === this.mesh.geometry.attributes.normal) this.sent = true
  }
  private sent = false

  dispose(): void { this.mesh.geometry.dispose() }
}
