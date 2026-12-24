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
import { retire } from '../../../core/retire'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { overHorizon } from '../../curve'
import { footprintOf, GroundShade, type Footprint } from '../groundShade'
import { LIFE_HIDDEN, worldLifeBudget } from '../lifeBudget'
import type { Ground } from './sculpt'

interface Part {
  anchor: THREE.Object3D
  glossy: boolean
  /** Near, middle and far versions; a part too fine to see at a level has none there. */
  levels: (THREE.BufferGeometry | undefined)[]
  root: THREE.Object3D
  /** The scale the animation gave it, kept while the part is hidden by shrinking to nothing. */
  scale: THREE.Vector3
  hidden: boolean
  /** The shape it shares with other animals, when it was built with `alike`. */
  mould?: Mould
}

/** One shape several animals wear: its parts as first sculpted, and its meshes once merged. */
interface Mould {
  parts: Part['levels'][]
  meshes: (THREE.BufferGeometry | undefined)[]
  sculpted: boolean
}

interface Animal {
  root: THREE.Object3D
  parts: Part[]
  /** One mesh per level, per material: fur then gloss for near, then middle, then far. */
  meshes: (THREE.SkinnedMesh | undefined)[]
  /** Its id in the world's shared life budget (issue #886), or -1 when the world has none. */
  life: number
  /** True when it filed an ask this frame, so the budget's grant is applied to it. */
  asked: boolean
  /** The level the budget last drew it at (0, 1, 2, or hidden), or -1 when the budget did not decide. */
  given: number
}

const IDENTITY = new THREE.Matrix4()

/**
 * Room round an animal's root, sideways and up, before the planet's curve is taken to hide it, metres: more
 * than any animal reaches from its root, the narwhal's tusk and the widest wing included.
 */
export const HORIZON_ROOM = 6

/** Full-pose bounding ellipsoid in an animal's heading frame (+X forward, +Y up, +Z right), world metres. */
export interface ShieldEllipsoid {
  offsetX: number
  offsetY: number
  rx: number
  ry: number
  rz: number
  radius: number
}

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

/** An animal's plan on the ground, from its middle level's coat in the pose it was built in. */
function plan(animal: Animal): Footprint {
  const mesh = (animal.meshes[2] ?? animal.meshes[0] ?? animal.meshes[4])!
  THREE.Object3D.prototype.updateMatrixWorld.call(animal.root, true) // shown or not
  const inverse = animal.root.matrixWorld.clone().invert()
  const bones = animal.parts.map(part => new THREE.Matrix4().multiplyMatrices(inverse, part.anchor.matrixWorld))
  const { position, skinIndex } = mesh.geometry.attributes
  return footprintOf(mesh.geometry.index!.array, (i, out) => {
    out.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(bones[skinIndex.getX(i)])
  })
}

/**
 * A hidden animal's skeleton stays as it is: three works out every bone's place in the world on every frame,
 * hidden or not, and a world holds far more animals than are in view (#1019). Its root moves when it is shown
 * again, which brings every bone with it before that frame is drawn.
 */
function shownMatrixWorld(this: THREE.Object3D, force?: boolean): void {
  if (this.visible) THREE.Object3D.prototype.updateMatrixWorld.call(this, force)
}

export class FaunaBatch {
  private readonly parts: Part[] = []
  private readonly animals: Animal[] = []
  private readonly moulds = new Map<object, Mould>()
  private mould: Mould | undefined
  private next = 0
  /** The group given to `build`, unturned and unscaled: an animal's place in the world is its own place plus this one's. */
  private top: THREE.Object3D | undefined
  /** One tiny copy per material, drawn only under the loading cover. */
  private readonly warm: THREE.SkinnedMesh[] = []
  private readonly warmBone = new THREE.Object3D()
  private readonly ahead = new THREE.Vector3()
  /** The soft shade under those of its animals that stand on the ground. */
  private shade: GroundShade | undefined
  /** Triangles in the near, middle and far levels, all animals, for the record. */
  readonly triangles = [0, 0, 0]
  /**
   * The shared life budget of the world this batch was made for (issue #886), taken when the family
   * constructs the batch. While its setting is off the batch never consults it.
   */
  private readonly budget = worldLifeBudget()
  private offResolve?: () => void
  private shadows = false
  /** True once the budget has narrowed shadow casting to near coats, so it is put back when the setting goes off. */
  private narrowed = false
  private readonly at = new THREE.Vector3()
  private readonly byRoot = new Map<THREE.Object3D, Animal>()

  add(anchor: THREE.Object3D, glossy: boolean, levels: (THREE.BufferGeometry | undefined)[]): void {
    const mould = this.mould
    if (mould?.sculpted) levels = mould.parts[this.next++]
    else mould?.parts.push(levels)
    this.parts.push({ anchor, glossy, levels, root: anchor, scale: new THREE.Vector3(1, 1, 1), hidden: false, mould })
  }

  /**
   * Build one of several animals of a single shape. The first is sculpted; the others get their own joints
   * and wear its meshes, so a colony costs one animal's sculpting and one animal's memory. `shape` names it:
   * the builder itself will do.
   *
   * Only for a builder that makes the same animal every time: nothing taken from the random stream (tufts of
   * fur are), and any difference in size on the root's scale. Its paint is asked for the first animal alone, so
   * it must not keep anything there that a pose reads (the seal does, and is built one by one).
   */
  alike<T>(shape: object, build: () => T): T {
    let mould = this.moulds.get(shape)
    if (!mould) this.moulds.set(shape, mould = { parts: [], meshes: [], sculpted: false })
    this.mould = mould
    this.next = 0
    const animal = build()
    mould.sculpted = true
    this.mould = undefined
    return animal
  }

  /** The animal being built wears a shape already sculpted: a `Sculpt` need only make its joints. */
  get worn(): boolean { return this.mould?.sculpted ?? false }

  /**
   * Call once every animal is built. `top` holds the animals and sits unmoved at the world origin.
   * Given the `ground` they walk on, every animal standing on it gets a soft shade there (groundShade.ts).
   */
  build(top: THREE.Object3D, fur: THREE.Material, gloss: THREE.Material, shadows: boolean, ground?: Ground): void {
    this.top = top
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
      root.updateMatrixWorld = shownMatrixWorld
      // The parts' own nodes are the bones. Vertices are sculpted in each part's frame, so a
      // bone's world matrix is all a vertex needs: no bind pose to undo.
      const bones = parts.map(part => part.anchor) as unknown as THREE.Bone[]
      while (bones.length < maxBones) bones.push(root as unknown as THREE.Bone)
      const skeleton = new THREE.Skeleton(bones, bones.map(() => IDENTITY.clone()))
      const animal: Animal = { root, parts, meshes: [], life: -1, asked: false, given: -1 }
      const mould = parts[0].mould
      for (const level of [0, 1, 2]) for (const glossy of [false, true]) {
        const slot = animal.meshes.length
        const geometry = mould?.meshes[slot] ?? merge(parts, glossy, level)
        if (mould) mould.meshes[slot] = geometry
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
        // The bones already put every vertex in the world, `top`'s move across the map edge
        // included. The mesh's own world matrix is applied after them, so it stays the identity or
        // that move counts twice and the coat is drawn a whole world away (#833).
        mesh.matrixWorldAutoUpdate = false
        top.add(mesh)
        animal.meshes.push(mesh)
      }
      this.animals.push(animal)
      this.byRoot.set(root, animal)
    }
    this.shadows = shadows
    if (this.budget) {
      for (const animal of this.animals) this.enrol(animal)
      this.offResolve = this.budget.onResolve(() => this.applyGrants())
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
      mesh.matrixWorldAutoUpdate = false
      mesh.visible = false
      top.add(mesh)
      this.warm.push(mesh)
    }
    for (const part of this.parts) for (const geometry of part.levels) geometry?.dispose()
    if (ground && this.animals.length) {
      this.shade = new GroundShade(this.animals.map(a => a.root.userData.scenery ? undefined : plan(a)), ground, !shadows)
      top.add(this.shade.mesh)
    }
  }

  /**
   * Tell the shared life budget what one animal costs at each level, and how big it is. Under the
   * budget only a near coat casts a shadow, so only the near level carries a shadow cost.
   */
  private enrol(animal: Animal): void {
    const triangles = [0, 0, 0], draws = [0, 0, 0]
    for (let i = 0; i < animal.meshes.length; i++) {
      const mesh = animal.meshes[i]
      if (!mesh) continue
      triangles[i >> 1] += mesh.geometry.index!.count / 3
      draws[i >> 1]++
    }
    // Body radius: the farthest any part's sculpted bounds reach from the root, as it stands now.
    animal.root.updateWorldMatrix(true, false)
    THREE.Object3D.prototype.updateMatrixWorld.call(animal.root, true) // shown or not
    const origin = new THREE.Vector3().setFromMatrixPosition(animal.root.matrixWorld)
    const centre = new THREE.Vector3(), scale = new THREE.Vector3()
    let radius = 0
    for (const part of animal.parts) {
      const geometry = part.levels[0] ?? part.levels[1] ?? part.levels[2]
      if (!geometry) continue
      if (!geometry.boundingSphere) geometry.computeBoundingSphere()
      const sphere = geometry.boundingSphere!
      scale.setFromMatrixScale(part.anchor.matrixWorld)
      const reach = centre.copy(sphere.center).applyMatrix4(part.anchor.matrixWorld).distanceTo(origin)
        + sphere.radius * Math.max(scale.x, scale.y, scale.z)
      if (reach > radius && Number.isFinite(reach)) radius = reach
    }
    const coat = animal.meshes[0]
    const cast = this.shadows && coat ? 1 : 0
    animal.life = this.budget!.enrol(triangles, draws, radius, [cast * (coat?.geometry.index!.count ?? 0) / 3, 0, 0], [cast, 0, 0])
  }

  /**
   * With the shared life budget on: file each shown animal's ask (the level its family chose and
   * how far it is from the camera). The budget answers once every family has asked, in `applyGrants`.
   */
  private ask(camera: THREE.Vector3): void {
    const budget = this.budget!, at = this.at
    for (const animal of this.animals) {
      const root = animal.root
      // An animal whose family, or whose whole group, is hidden asks for nothing.
      animal.asked = false
      if (!root.visible) { animal.given = -1; for (const mesh of animal.meshes) if (mesh) mesh.visible = false; continue }
      let seen = true
      for (let node = root.parent; seen && node; node = node.parent) seen = node.visible
      if (!seen) { animal.given = -1; continue }
      root.updateWorldMatrix(true, false)
      at.setFromMatrixPosition(root.matrixWorld)
      budget.ask(animal.life, at.x, at.y, at.z, at.distanceToSquared(camera), root.userData.level ?? 0)
      animal.asked = true
      this.syncParts(animal)
    }
  }

  /** The budget's answer: each animal that asked is shown at the level it was given, or hidden. */
  private applyGrants(): void {
    const budget = this.budget!
    if (!this.narrowed) {
      // Nothing here is culled by the view, so every caster is drawn again in every shadow
      // cascade. Under the budget only a near coat casts: eyes, and the middle and far levels,
      // are too small or too far to shade anything a player would miss. The warm-up copies keep
      // theirs, so the shadow pipeline is still built under the cover.
      this.narrowed = true
      for (const animal of this.animals) for (let i = 0; i < animal.meshes.length; i++) {
        const mesh = animal.meshes[i]
        if (mesh) mesh.castShadow = this.shadows && i === 0
      }
    }
    for (const animal of this.animals) {
      if (!animal.asked) continue
      animal.asked = false
      const given = budget.granted(animal.life)
      const level = given < 0 ? animal.root.userData.level ?? 0 : given
      animal.given = given
      for (let i = 0; i < animal.meshes.length; i++) {
        const mesh = animal.meshes[i]
        if (!mesh) continue
        mesh.visible = level !== LIFE_HIDDEN && (i >> 1) === level
      }
    }
    this.layShades()
  }

  /**
   * The level an animal is drawn at: the family's own `userData.level` (0, 1, 2), or, with the
   * shared life budget on, what the budget gave it on the frame before, which may be plainer or
   * `LIFE_HIDDEN` (3). A family reads this for anything that should follow what is actually drawn,
   * such as the shade under an animal: `batch.drawn(root) < 2`.
   */
  drawn(root: THREE.Object3D): number {
    const level = root.userData.level ?? 0
    if (!this.budget?.active) return level
    const given = this.byRoot.get(root)?.given ?? -1
    return given < 0 ? level : given
  }

  private syncParts(animal: Animal): void {
    for (const part of animal.parts) {
      let hidden = false
      for (let node: THREE.Object3D | null = part.anchor; !hidden && node && node !== animal.root; node = node.parent) hidden = !node.visible
      if (hidden === part.hidden) continue
      if (hidden) { part.scale.copy(part.anchor.scale); part.anchor.scale.setScalar(0) }
      else part.anchor.scale.copy(part.scale)
      part.hidden = hidden
    }
  }

  /**
   * Show each animal at the level in its root's `userData.level` (0 near, 1 middle, 2 far), or not at
   * all when its root is hidden. A part hidden by its own node or a parent is shrunk to nothing.
   *
   * An animal down behind the planet's curve is hidden here, root and all, for every family (#1019): from a
   * driver's seat that is most of them past about 100 m, and nothing on a round world is culled by the view.
   * A family says each frame which of its animals are near enough, then calls this.
   *
   * With the shared life budget on (`life.budget`, issue #886) the level is the family's ask and the
   * budget's grant is what is shown; the budget's own eye is where distance is measured from.
   */
  sync(): void {
    const at = this.top?.position
    if (at) for (const { root } of this.animals) {
      const p = root.position
      if (root.visible && overHorizon(at.x + p.x, at.z + p.z, HORIZON_ROOM, at.y + p.y + HORIZON_ROOM)) root.visible = false
    }
    if (this.budget?.active) {
      const eye = this.budget.eye
      if (eye) { this.ask(eye); return }
    }
    if (this.narrowed) {
      // The setting went off: every level casts again, as it did before the budget.
      this.narrowed = false
      for (const animal of this.animals) for (const mesh of animal.meshes) if (mesh) mesh.castShadow = this.shadows
    }
    for (const animal of this.animals) {
      const shown = animal.root.visible, level = animal.root.userData.level ?? 0
      for (let i = 0; i < animal.meshes.length; i++) {
        const mesh = animal.meshes[i]
        if (mesh) mesh.visible = shown && (i >> 1) === level
      }
      if (shown) this.syncParts(animal)
    }
    this.layShades()
  }

  /** The soft shade under every animal that is drawn: hidden by its family, the curve or the budget, it has none. */
  private layShades(): void {
    if (!this.shade) return
    const at = this.top?.position, budget = this.budget?.active
    this.shade.begin()
    for (let n = 0; n < this.animals.length; n++) {
      const { root, given } = this.animals[n]
      this.shade.lay(n, root, at?.x ?? 0, at?.z ?? 0, root.visible && !(budget && given === LIFE_HIDDEN))
    }
    this.shade.end()
  }

  /**
   * Compute a tight, full-enclosure protective ellipsoid in `root`'s heading frame (+X forward,
   * +Y up, +Z right, in world metres) across all posed near-detail vertices (including raised
   * heads, antlers, ears, tails, fins, and hooves) plus a comfortable visible margin (#797).
   */
  fitEllipsoid(root: THREE.Object3D, poses?: readonly (() => void)[], margin?: number): ShieldEllipsoid | undefined {
    const animal = this.animals.find(a => a.root === root)
    if (!animal) return undefined
    const nearMeshes = [animal.meshes[0], animal.meshes[1]].filter((m): m is THREE.SkinnedMesh => Boolean(m))
    if (!nearMeshes.length) return undefined

    const invRoot = new THREE.Matrix4()
    const pt = new THREE.Vector3()
    const poseList = poses && poses.length ? poses : [() => {}]
    const samples: number[] = []
    let minX = Infinity, maxX = -Infinity
    let minY = Infinity, maxY = -Infinity
    let minZ = Infinity, maxZ = -Infinity

    for (let pIdx = 0; pIdx < poseList.length; pIdx++) {
      poseList[pIdx]()
      THREE.Object3D.prototype.updateMatrixWorld.call(root, true) // shown or not
      invRoot.copy(root.matrixWorld).invert()
      const sx = Math.abs(root.scale.x) || 1
      const sy = Math.abs(root.scale.y) || 1
      const sz = Math.abs(root.scale.z) || 1
      const boneCount = animal.parts.length
      const boneMats: THREE.Matrix4[] = new Array(boneCount)
      for (let b = 0; b < boneCount; b++) {
        boneMats[b] = new THREE.Matrix4().multiplyMatrices(invRoot, animal.parts[b].anchor.matrixWorld)
      }
      for (const mesh of nearMeshes) {
        const pos = mesh.geometry.attributes.position as THREE.BufferAttribute
        const skin = mesh.geometry.attributes.skinIndex as THREE.BufferAttribute
        for (let i = 0; i < pos.count; i++) {
          pt.fromBufferAttribute(pos, i).applyMatrix4(boneMats[skin.getX(i)] ?? IDENTITY)
          const wx = pt.x * sx, wy = pt.y * sy, wz = pt.z * sz
          samples.push(wx, wy, wz)
          if (wx < minX) minX = wx; if (wx > maxX) maxX = wx
          if (wy < minY) minY = wy; if (wy > maxY) maxY = wy
          if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz
        }
      }
    }
    if (!samples.length || !Number.isFinite(minX + maxX + minY + maxY + minZ + maxZ)) return undefined

    const offsetX = (minX + maxX) * 0.5
    const offsetY = (minY + maxY) * 0.5
    const hx = Math.max(0.08, (maxX - minX) * 0.5)
    const hy = Math.max(0.08, (maxY - minY) * 0.5)
    const hz = Math.max(0.08, Math.abs(minZ), Math.abs(maxZ))
    // Iterative per-axis expansion toward the tightest enclosing ellipsoid so diagonal corners
    // (such as buck antlers) expand the tightest axis instead of over-inflating height.
    // The axes only ever grow, so a vertex inside the first ellipsoid is inside every later one: only the
    // few outside it are asked again.
    const all = samples.length
    let outside = 0
    for (let i = 0; i < all; i += 3) {
      const dx = samples[i] - offsetX, dy = samples[i + 1] - offsetY, dz = samples[i + 2]
      if ((dx / hx) ** 2 + (dy / hy) ** 2 + (dz / hz) ** 2 <= .999) continue
      samples[outside++] = samples[i]; samples[outside++] = samples[i + 1]; samples[outside++] = samples[i + 2]
    }
    samples.length = outside
    let rx = hx, ry = hy, rz = hz
    for (let iter = 0; iter < 32; iter++) {
      const invRx = 1 / rx, invRy = 1 / ry, invRz = 1 / rz
      let maxQ = 1, bx = 0, by = 0, bz = 0
      for (let i = 0; i < samples.length; i += 3) {
        const dx = samples[i] - offsetX, dy = samples[i + 1] - offsetY, dz = samples[i + 2]
        const q = (dx * invRx) ** 2 + (dy * invRy) ** 2 + (dz * invRz) ** 2
        if (q > maxQ) { maxQ = q; bx = dx; by = dy; bz = dz }
      }
      if (maxQ <= 1.001) break
      const ux = ((bx * invRx) ** 2) / maxQ
      const uy = ((by * invRy) ** 2) / maxQ
      const uz = ((bz * invRz) ** 2) / maxQ
      const step = 0.55
      rx *= maxQ ** (step * ux)
      ry *= maxQ ** (step * uy)
      rz *= maxQ ** (step * uz)
    }
    // Exact final safety pass so zero vertices can ever exceed 1.0 before adding the visible margin.
    const invRx = 1 / rx, invRy = 1 / ry, invRz = 1 / rz
    let finalQ = 1
    for (let i = 0; i < samples.length; i += 3) {
      const dx = (samples[i] - offsetX) * invRx
      const dy = (samples[i + 1] - offsetY) * invRy
      const dz = samples[i + 2] * invRz
      const q = dx * dx + dy * dy + dz * dz
      if (q > finalQ) finalQ = q
    }
    const k = Math.sqrt(finalQ)
    const pad = margin ?? Math.max(0.14, Math.min(0.16, Math.max(hx, hy) * 0.12))
    rx = rx * k + pad
    ry = ry * k + pad
    rz = rz * k + pad
    // Keep horizontal quadrupeds sleeker than a vertical egg when body length rivals height.
    if (hx >= hy * 0.8) rx = Math.max(rx, ry * 1.04)
    const radius = Math.max(rx * 0.85, rz + 0.12)
    return { offsetX, offsetY, rx, ry, rz, radius }
  }

  /** Hidden meshes for the covered pipeline draw, placed just in front of the camera. */
  *warmMeshes(camera: THREE.Camera): Iterable<THREE.Mesh> {
    camera.getWorldDirection(this.ahead).multiplyScalar(4).add(camera.position)
    if (this.warmBone.parent) this.warmBone.parent.worldToLocal(this.ahead)
    this.warmBone.position.copy(this.ahead)
    this.warmBone.scale.setScalar(.001)
    this.warmBone.updateMatrixWorld(true)
    yield* this.warm
    if (this.shade) yield this.shade.mesh
  }

  dispose(): void {
    this.offResolve?.()
    this.offResolve = undefined
    const skeletons = new Set<THREE.Skeleton>()
    for (const mesh of this.warm) {
      mesh.removeFromParent()
      skeletons.add(mesh.skeleton)
      retire(mesh)
    }
    this.warm.length = 0
    this.warmBone.removeFromParent()
    for (const animal of this.animals) for (const mesh of animal.meshes) {
      if (!mesh) continue
      mesh.removeFromParent()
      mesh.geometry.dispose()
      skeletons.add(mesh.skeleton)
      retire(mesh)
    }
    for (const skeleton of skeletons) {
      const sk = skeleton as THREE.Skeleton & { previousBoneTexture?: THREE.DataTexture | null }
      if (sk.boneTexture) {
        deferTextureDispose(sk.boneTexture)
        sk.boneTexture = null
      }
      if (sk.previousBoneTexture) {
        deferTextureDispose(sk.previousBoneTexture)
        sk.previousBoneTexture = null
      }
      skeleton.dispose()
    }
    this.shade?.dispose()
    this.shade = undefined
    this.parts.length = 0
    this.animals.length = 0
    this.byRoot.clear()
  }
}
