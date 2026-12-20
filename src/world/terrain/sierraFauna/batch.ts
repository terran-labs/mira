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
  /** Near, middle and far versions; a part too fine to see at a level has none there. */
  levels: (THREE.BufferGeometry | undefined)[]
  root: THREE.Object3D
  /** The scale the animation gave it, kept while the part is hidden by shrinking to nothing. */
  scale: THREE.Vector3
  hidden: boolean
}

interface Animal {
  root: THREE.Object3D
  parts: Part[]
  /** One mesh per level, per material: fur then gloss for near, then middle, then far. */
  meshes: (THREE.SkinnedMesh | undefined)[]
}

const IDENTITY = new THREE.Matrix4()

function merge(parts: Part[], glossy: boolean, level: number): THREE.BufferGeometry | undefined {
  let totalVerts = 0, totalIndices = 0
  for (let bone = 0; bone < parts.length; bone++) {
    const part = parts[bone]
    // Beyond close range a wet eye is a dark dot: it rides in the coat's mesh and the animal
    // is one draw.
    const geometry = (level ? !glossy : part.glossy === glossy) ? part.levels[level] : undefined
    if (!geometry) continue
    totalVerts += geometry.attributes.position.count
    totalIndices += geometry.index!.count
  }
  if (!totalIndices) return
  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const colors = new Float32Array(totalVerts * 3)
  const uvs = new Float32Array(totalVerts * 2)
  const bones = new Uint16Array(totalVerts * 4)
  const weights = new Float32Array(totalVerts * 4)
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices)
  let vBase = 0, iOff = 0
  for (let bone = 0; bone < parts.length; bone++) {
    const part = parts[bone]
    const geometry = (level ? !glossy : part.glossy === glossy) ? part.levels[level] : undefined
    if (!geometry) continue
    const count = geometry.attributes.position.count
    const v3 = vBase * 3, v2 = vBase * 2, v4 = vBase * 4
    positions.set(geometry.attributes.position.array as Float32Array, v3)
    normals.set(geometry.attributes.normal.array as Float32Array, v3)
    colors.set(geometry.attributes.color.array as Float32Array, v3)
    uvs.set(geometry.attributes.uv.array as Float32Array, v2)
    for (let i = 0; i < count; i++) {
      const k = v4 + i * 4
      bones[k] = bone
      weights[k] = 1
    }
    const index = geometry.index!.array
    for (let i = 0; i < index.length; i++) indices[iOff++] = vBase + index[i]
    vBase += count
  }
  const merged = new THREE.BufferGeometry()
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  merged.setAttribute('skinIndex', new THREE.BufferAttribute(bones, 4))
  merged.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4))
  merged.setIndex(new THREE.BufferAttribute(indices, 1))
  return merged
}

export class FaunaBatch {
  private readonly parts: Part[] = []
  private readonly animals: Animal[] = []
  /** One tiny copy per material, drawn only under the loading cover. */
  private readonly warm: THREE.SkinnedMesh[] = []
  private readonly warmBone = new THREE.Object3D()
  private readonly ahead = new THREE.Vector3()
  /** Triangles in the near, middle and far levels, all animals, for the record. */
  readonly triangles = [0, 0, 0]

  add(anchor: THREE.Object3D, glossy: boolean, levels: (THREE.BufferGeometry | undefined)[]): void {
    this.parts.push({ anchor, glossy, levels, root: anchor, scale: new THREE.Vector3(1, 1, 1), hidden: false })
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
    // Pad every animal's skeleton (and the warm-up copy) to the same bone count so Three.js
    // WebGPU's SkinningNode (`array<mat4x4<f32>, skeleton.bones.length>`) compiles ONE shared
    // pipeline per material instead of one per species bone count (#762).
    let maxBones = 0
    for (const parts of byRoot.values()) if (parts.length > maxBones) maxBones = parts.length
    for (const [root, parts] of byRoot) {
      // The parts' own nodes are the bones. Vertices are sculpted in each part's frame, so a
      // bone's world matrix is all a vertex needs: no bind pose to undo.
      const bones = parts.map(part => part.anchor) as unknown as THREE.Bone[]
      while (bones.length < maxBones) bones.push(root as unknown as THREE.Bone)
      const skeleton = new THREE.Skeleton(bones, bones.map(() => IDENTITY.clone()))
      const animal: Animal = { root, parts, meshes: [] }
      for (const level of [0, 1, 2]) for (const glossy of [false, true]) {
        const geometry = merge(parts, glossy, level)
        if (!geometry) { animal.meshes.push(undefined); continue }
        this.triangles[level] += geometry.index!.count / 3
        const mesh = new THREE.SkinnedMesh(geometry, glossy ? gloss : fur)
        mesh.name = `${root.name}, ${['near', 'middle', 'far'][level]} ${glossy ? 'eyes and nose' : 'coat'}`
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
    // Warm-up copies: the smallest far mesh of each material, every vertex on one bone that
    // is put in front of the camera for the covered draw. An animal's own meshes are hidden
    // or far outside the shadow range at that moment, and a pipeline first built when an
    // animal walks into view is a freeze in play.
    top.add(this.warmBone)
    for (const glossy of [0, 1]) {
      let pick: THREE.SkinnedMesh | undefined
      for (const animal of this.animals) for (const level of [2, 1, 0]) {
        const mesh = animal.meshes[level * 2 + glossy]
        if (mesh && (!pick || mesh.geometry.index!.count < pick.geometry.index!.count)) pick = mesh
      }
      if (!pick) continue
      const bones = Array.from({ length: maxBones }, () => this.warmBone as unknown as THREE.Bone)
      const mesh = new THREE.SkinnedMesh(pick.geometry, pick.material)
      mesh.name = 'Wildlife warm-up'
      mesh.bindMode = THREE.DetachedBindMode
      mesh.bind(new THREE.Skeleton(bones, bones.map(() => IDENTITY.clone())), IDENTITY)
      mesh.castShadow = mesh.receiveShadow = shadows
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.visible = false
      top.add(mesh)
      this.warm.push(mesh)
    }
    for (const part of this.parts) for (const geometry of part.levels) geometry?.dispose()
  }

  /**
   * Show each animal at the level in its root's `userData.level` (0 near, 1 middle, 2 far), or not at
   * all when its root is hidden. A part hidden by its own node or a parent is shrunk to nothing.
   */
  sync(): void {
    for (const animal of this.animals) {
      const shown = animal.root.visible, level = animal.root.userData.level ?? 0
      for (let i = 0; i < animal.meshes.length; i++) {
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

  /** Hidden meshes for the covered pipeline draw, placed just in front of the camera. */
  *warmMeshes(camera: THREE.Camera): Iterable<THREE.Mesh> {
    camera.getWorldDirection(this.ahead).multiplyScalar(4).add(camera.position)
    this.warmBone.position.copy(this.ahead)
    this.warmBone.scale.setScalar(.001)
    this.warmBone.updateMatrixWorld(true)
    yield* this.warm
  }

  dispose(): void {
    for (const mesh of this.warm) { mesh.removeFromParent(); mesh.skeleton.dispose() }
    this.warm.length = 0
    this.warmBone.removeFromParent()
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
