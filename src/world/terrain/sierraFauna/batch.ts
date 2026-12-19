/**
 * Every sculpted part of an animal in one draw.
 *
 * An articulated animal is a couple of dozen rigid parts, each with its own matrix. Drawn as
 * separate meshes, eight animals were 159 draws, a quarter of the frame. Here an animal's parts
 * are merged into one mesh per material (fur, and the glossy eyes and noses), and each vertex
 * follows exactly one part's matrix, which is skinning with a single full-weight bone.
 * A batched mesh was tried first and still issued one draw per part.
 *
 * A part keeps a plain scene node, its anchor, where its mesh used to be. Animation code moves
 * the anchor or its parents exactly as before; the anchors are the skeleton's bones. Each part
 * is also sculpted in a second, plain version for distance: an animal is switched whole
 * between its two levels, never thinned.
 */
import * as THREE from 'three/webgpu'

interface Part {
  anchor: THREE.Object3D
  glossy: boolean
  near: THREE.BufferGeometry
  far?: THREE.BufferGeometry
  root: THREE.Object3D
  /** The scale the animation gave it, kept while the part is hidden by shrinking to nothing. */
  scale: THREE.Vector3
  hidden: boolean
}

interface Animal {
  root: THREE.Object3D
  parts: Part[]
  /** One mesh per level, per material: [near fur, near gloss, far fur, far gloss]. */
  meshes: (THREE.SkinnedMesh | undefined)[]
}

const IDENTITY = new THREE.Matrix4()

function merge(parts: Part[], glossy: boolean, far: boolean): THREE.BufferGeometry | undefined {
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], uvs: number[] = []
  const bones: number[] = [], weights: number[] = [], indices: number[] = []
  parts.forEach((part, bone) => {
    const geometry = part.glossy === glossy ? far ? part.far : part.near : undefined
    if (!geometry) return
    const base = positions.length / 3, count = geometry.attributes.position.count
    positions.push(...geometry.attributes.position.array as Float32Array)
    normals.push(...geometry.attributes.normal.array as Float32Array)
    colors.push(...geometry.attributes.color.array as Float32Array)
    uvs.push(...geometry.attributes.uv.array as Float32Array)
    for (let i = 0; i < count; i++) { bones.push(bone, 0, 0, 0); weights.push(1, 0, 0, 0) }
    const index = geometry.index!.array
    for (let i = 0; i < index.length; i++) indices.push(base + index[i])
  })
  if (!indices.length) return
  const merged = new THREE.BufferGeometry()
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(bones, 4))
  merged.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
  merged.setIndex(indices)
  return merged
}

export class FaunaBatch {
  private readonly parts: Part[] = []
  private readonly animals: Animal[] = []
  /** Triangles in the near and the far level, all animals, for the record. */
  readonly triangles = [0, 0]

  add(anchor: THREE.Object3D, glossy: boolean, near: THREE.BufferGeometry, far?: THREE.BufferGeometry): void {
    this.parts.push({ anchor, glossy, near, far, root: anchor, scale: new THREE.Vector3(1, 1, 1), hidden: false })
  }

  /** Call once every animal is built. `top` holds the animals and sits unmoved at the world origin. */
  build(top: THREE.Object3D, fur: THREE.Material, gloss: THREE.Material, shadows: boolean): void {
    const byRoot = new Map<THREE.Object3D, Part[]>()
    for (const part of this.parts) {
      let root = part.anchor
      while (root.parent && root.parent !== top) root = root.parent
      part.root = root
      let list = byRoot.get(root)
      if (!list) byRoot.set(root, list = [])
      list.push(part)
    }
    for (const [root, parts] of byRoot) {
      // The parts' own nodes are the bones. Vertices are sculpted in each part's frame, so a
      // bone's world matrix is all a vertex needs: no bind pose to undo.
      const skeleton = new THREE.Skeleton(parts.map(part => part.anchor) as unknown as THREE.Bone[], parts.map(() => IDENTITY.clone()))
      const animal: Animal = { root, parts, meshes: [] }
      for (const far of [false, true]) for (const glossy of [false, true]) {
        const geometry = merge(parts, glossy, far)
        if (!geometry) { animal.meshes.push(undefined); continue }
        this.triangles[far ? 1 : 0] += geometry.index!.count / 3
        const mesh = new THREE.SkinnedMesh(geometry, glossy ? gloss : fur)
        mesh.name = `${root.name}, ${far ? 'far' : 'near'} ${glossy ? 'eyes and nose' : 'coat'}`
        mesh.bindMode = THREE.DetachedBindMode
        mesh.bind(skeleton, IDENTITY)
        mesh.castShadow = mesh.receiveShadow = shadows
        // Bounds would have to follow the bones and the planet curve; the animal's own
        // distance cull already decides whether it is drawn.
        mesh.frustumCulled = false
        mesh.matrixAutoUpdate = false
        top.add(mesh)
        animal.meshes.push(mesh)
      }
      this.animals.push(animal)
    }
    for (const part of this.parts) { part.near.dispose(); part.far?.dispose() }
  }

  /**
   * Show each animal at the level in its root's `userData.level` (0 near, 1 far), or not at
   * all when its root is hidden. A part hidden by its own node or a parent is shrunk to nothing.
   */
  sync(): void {
    for (const animal of this.animals) {
      const shown = animal.root.visible, level = animal.root.userData.level === 1 ? 1 : 0
      for (let i = 0; i < 4; i++) {
        const mesh = animal.meshes[i]
        if (mesh) mesh.visible = shown && (i >> 1) === level
      }
      if (!shown) continue
      for (const part of animal.parts) {
        let hidden = false
        for (let node: THREE.Object3D | null = part.anchor; !hidden && node && node !== animal.root; node = node.parent) hidden = !node.visible
        if (hidden === part.hidden) continue
        if (hidden) { part.scale.copy(part.anchor.scale); part.anchor.scale.setScalar(0) }
        else part.anchor.scale.copy(part.scale)
        part.hidden = hidden
      }
    }
  }

  dispose(): void {
    for (const animal of this.animals) for (const mesh of animal.meshes) {
      if (!mesh) continue
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.skeleton.dispose()
    }
    this.parts.length = 0
    this.animals.length = 0
  }
}
