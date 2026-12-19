/**
 * Every sculpted part of every animal in two draws.
 *
 * An articulated animal is a couple of dozen rigid parts, each with its own matrix. Drawn as
 * separate meshes, eight animals were 159 draws, a quarter of the frame. Here each part is one
 * entry in a batched mesh per material (fur, and the glossy eyes and noses), so the whole
 * population costs two draws and two shadow draws however many animals there are.
 *
 * A part keeps a plain scene node, its anchor, where its mesh used to be. Animation code moves
 * the anchor or its parents exactly as before; once a frame the anchor's world matrix is copied
 * into the batch. Each part also carries a second, plain geometry for distance: an animal is
 * switched whole between its two levels, never thinned.
 */
import * as THREE from 'three/webgpu'

interface Part {
  anchor: THREE.Object3D
  glossy: boolean
  near: THREE.BufferGeometry
  far?: THREE.BufferGeometry
  root: THREE.Object3D
  id: number
  nearId: number
  farId: number
  shown: boolean
  level: number
}

export class FaunaBatch {
  private readonly parts: Part[] = []
  private readonly roots = new Set<THREE.Object3D>()
  private fur?: THREE.BatchedMesh
  private gloss?: THREE.BatchedMesh
  /** Triangles in each level, for the record. */
  readonly triangles = [0, 0]

  add(anchor: THREE.Object3D, glossy: boolean, near: THREE.BufferGeometry, far?: THREE.BufferGeometry): void {
    this.parts.push({ anchor, glossy, near, far, root: anchor, id: -1, nearId: -1, farId: -1, shown: true, level: 0 })
  }

  /** Call once every animal is built. `top` is the node whose children are the animals. */
  build(top: THREE.Object3D, fur: THREE.Material, gloss: THREE.Material, shadows: boolean): void {
    for (const glossy of [false, true]) {
      const mine = this.parts.filter(part => part.glossy === glossy)
      if (!mine.length) continue
      let vertices = 0, indices = 0
      for (const part of mine) for (const geometry of [part.near, part.far]) {
        if (!geometry) continue
        vertices += geometry.attributes.position.count
        indices += geometry.index!.count
      }
      const mesh = new THREE.BatchedMesh(mine.length, vertices, indices, glossy ? gloss : fur)
      mesh.name = glossy ? 'Wildlife eyes and noses' : 'Wildlife coats'
      mesh.castShadow = mesh.receiveShadow = shadows
      // The planet curve moves vertices after culling would have tested them.
      mesh.frustumCulled = false
      mesh.perObjectFrustumCulled = false
      mesh.sortObjects = false
      for (const part of mine) {
        part.nearId = mesh.addGeometry(part.near)
        this.triangles[0] += part.near.index!.count / 3
        if (part.far) {
          part.farId = mesh.addGeometry(part.far)
          this.triangles[1] += part.far.index!.count / 3
        }
        part.id = mesh.addInstance(part.nearId)
        // The batch has its own copy now.
        part.near.dispose(); part.far?.dispose()
        let root = part.anchor
        while (root.parent && root.parent !== top) root = root.parent
        part.root = root
        this.roots.add(root)
      }
      top.add(mesh)
      if (glossy) this.gloss = mesh
      else this.fur = mesh
    }
  }

  /**
   * Copy this frame's poses into the batch. An animal is drawn when its root and every node
   * down to the part are visible, at the level in its root's `userData.level` (0 near, 1 far).
   */
  sync(): void {
    for (const root of this.roots) if (root.visible) root.updateMatrixWorld(true)
    for (const part of this.parts) {
      const mesh = part.glossy ? this.gloss! : this.fur!
      let shown = part.root.visible
      for (let node: THREE.Object3D | null = part.anchor; shown && node && node !== part.root; node = node.parent) shown = node.visible
      const level = part.root.userData.level === 1 ? 1 : 0
      // A part too fine to have a far version is simply left out at that level.
      if (level === 1 && part.farId < 0) shown = false
      if (shown !== part.shown) { mesh.setVisibleAt(part.id, shown); part.shown = shown }
      if (!shown) continue
      if (level !== part.level) { mesh.setGeometryIdAt(part.id, level ? part.farId : part.nearId); part.level = level }
      mesh.setMatrixAt(part.id, part.anchor.matrixWorld)
    }
  }

  get meshes(): THREE.BatchedMesh[] { return [this.fur, this.gloss].filter((m): m is THREE.BatchedMesh => Boolean(m)) }

  dispose(): void {
    for (const mesh of this.meshes) { mesh.removeFromParent(); mesh.dispose() }
    this.parts.length = 0
    this.roots.clear()
    this.fur = this.gloss = undefined
  }
}
