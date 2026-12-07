import * as THREE from 'three/webgpu'

/** Tip anchors follow the vertices actually drawn, including deformation and geometry edits. */
export class WingTipAnchors {
  private version = -1
  private position?: THREE.BufferAttribute
  private readonly tips = [-1, -1]
  private readonly transform = new THREE.Matrix4()
  private readonly previousTransform = new THREE.Matrix4()

  constructor(readonly mesh: THREE.Mesh, private readonly vertices?: readonly number[]) {}

  /** Fill a point in root-local coordinates. Hidden surfaces never emit trails. */
  get(side: -1 | 1, root: THREE.Object3D, out: THREE.Vector3): boolean {
    if (!root.visible || !this.mesh.visible) return false
    if (this.mesh.parent === root) {
      if (this.mesh.matrixAutoUpdate) this.mesh.updateMatrix()
      this.transform.copy(this.mesh.matrix)
    } else {
      this.transform.identity()
      let node: THREE.Object3D | null = this.mesh
      while (node !== root) {
        if (!node || !node.visible) return false
        if (node.matrixAutoUpdate) node.updateMatrix()
        this.transform.premultiply(node.matrix)
        node = node.parent
      }
    }
    const position = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute
    if (position !== this.position || position.version !== this.version || !this.transform.equals(this.previousTransform)) {
      this.tips[0] = this.tips[1] = -1
      let left = Infinity, right = -Infinity
      const e = this.transform.elements
      const m0 = e[0], m4 = e[4], m8 = e[8], m12 = e[12]
      const arr = position.array
      const stride = position.itemSize
      const count = this.vertices?.length ?? position.count
      for (let n = 0; n < count; n++) {
        const i = this.vertices ? this.vertices[n] : n
        const o = i * stride
        const tx = m0 * arr[o] + m4 * arr[o + 1] + m8 * arr[o + 2] + m12
        if (tx < left) { left = tx; this.tips[0] = i }
        if (tx > right) { right = tx; this.tips[1] = i }
      }
      this.position = position
      this.version = position.version
      this.previousTransform.copy(this.transform)
    }
    const index = this.tips[side < 0 ? 0 : 1]
    if (index < 0) return false
    const e = this.transform.elements
    const arr = position.array
    const o = index * position.itemSize
    const x = arr[o], y = arr[o + 1], z = arr[o + 2]
    out.set(
      e[0] * x + e[4] * y + e[8] * z + e[12],
      e[1] * x + e[5] * y + e[9] * z + e[13],
      e[2] * x + e[6] * y + e[10] * z + e[14],
    )
    return true
  }
}
