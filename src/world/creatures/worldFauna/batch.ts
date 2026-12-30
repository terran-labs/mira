/**
 * Every sculpted part of an animal in one draw.
 *
 * An articulated animal is a couple of dozen rigid parts, each with its own matrix. Drawn as
 * separate meshes, eight animals were 159 draws, a quarter of the frame. Here an animal's parts
 * are merged into one mesh per material (fur, and the glossy eyes and noses), and each vertex
 * of a rigid part follows exactly that part's matrix, which is skinning with a single full-weight
 * bone. A batched mesh was tried first and still issued one draw per part.
 *
 * A part keeps a plain scene node, its anchor, where its mesh used to be. Animation code moves
 * the anchor or its parents exactly as before; the anchors are the skeleton's bones. A part that
 * bends (#1065, skin.ts) has no anchor: it brings its own bones, with the pose they rest in, and a
 * vertex may follow up to four of them. Both kinds share one skeleton, one mesh and one shader,
 * which reads four weights a vertex whether they are used or not. Each part is also sculpted in a second, plain version for distance: an animal is switched whole
 * between its two levels, never thinned.
 */
import * as THREE from 'three/webgpu'
import { retire } from '../../../core/retire'
import { lodFadeValue } from '../../lod/lodFadeNode'
import type { LodField } from '../../lod/lodTransitions'
import { drain, type SliceStep } from '../../../core/sliced'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { overHorizon, setCurveOwner } from '../../curve'
import { footprintOf, GroundShade, type Footprint } from '../groundShade'
import { keepsake } from '../keepsakes'
import type { Ground } from './sculpt'
import { skinPlacer } from './skin'

interface Part {
  anchor: THREE.Object3D
  glossy: boolean
  /** Near, middle and far versions; a part too fine to see at a level has none there. */
  levels: (THREE.BufferGeometry | undefined)[]
  /** The bones it bends over, when it is not rigid. Its anchor is then the frame it was sculpted in. */
  bend?: Bend
  root: THREE.Object3D
  /** The scale the animation gave it, kept while the part is hidden by shrinking to nothing. */
  scale: THREE.Vector3
  hidden: boolean
  /** The shape it shares with other animals, when it was built with `alike`. */
  mould?: Mould
}

/** What a part that bends brings with it: `rests` is where each bone stood in the animal's frame when it was sculpted. */
export interface Bend {
  root: THREE.Object3D
  /** From the frame it was sculpted in to the animal's, at rest. */
  frame: THREE.Matrix4
  bones: readonly THREE.Object3D[]
  rests: readonly THREE.Matrix4[]
}

/** One shape several animals wear: its parts as first sculpted, and its meshes once merged. */
interface Mould {
  parts: Part['levels'][]
  meshes: (THREE.BufferGeometry | undefined)[]
  sculpted: boolean
  /** The plan on the ground of each animal in it, by name. */
  plans: Map<string, Footprint>
  dispose(): void
}
const newMould = (): Mould => {
  const meshes: Mould['meshes'] = []
  return { parts: [], meshes, sculpted: false, plans: new Map(), dispose() { for (const geometry of meshes) geometry?.dispose() } }
}

interface Animal {
  root: THREE.Object3D
  parts: Part[]
  /** One mesh per level, per material: fur then gloss for near, then middle, then far. */
  meshes: (THREE.SkinnedMesh | undefined)[]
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

/**
 * The shield of an animal with its wings `open` so far, 0 folded to 1 spread, from one fitted to each. A wing reaches out
 * faster than it opens, and so does its shield.
 */
export function shieldBetween(folded: ShieldEllipsoid, spread: ShieldEllipsoid, open: number, out: ShieldEllipsoid): void {
  const share = open * (2 - open)
  for (const key of ['offsetX', 'offsetY', 'rx', 'ry', 'rz', 'radius'] as const) out[key] = folded[key] + (spread[key] - folded[key]) * share
}

const OUTERMOST = new WeakMap<THREE.BufferGeometry, Uint32Array>()
/** Half of the directions a point can be furthest along: the sides, edges and corners of a cube. The other half are their opposites. */
const WAYS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, -1, 0], [1, 0, 1], [1, 0, -1], [0, 1, 1], [0, 1, -1],
  [1, 1, 1], [1, 1, -1], [1, -1, 1], [-1, 1, 1]]

/**
 * The few points of a shape that can touch a shield: of the skin that goes with each bone, those furthest along each of
 * 26 directions. However the bones turn, the rest lies between them. Read once from a shape and remembered with it.
 */
function outermost(geometry: THREE.BufferGeometry): Uint32Array {
  const known = OUTERMOST.get(geometry)
  if (known) return known
  const at = geometry.attributes.position.array, slots = geometry.attributes.skinIndex.array, weights = geometry.attributes.skinWeight.array
  const most: number[] = [], who: number[] = [], sides = 2 * WAYS.length
  for (let i = 0, n = geometry.attributes.position.count; i < n; i++) {
    let own = 4 * i
    for (let k = own + 1; k < 4 * i + 4; k++) if (weights[k] > weights[own]) own = k
    const x = at[3 * i], y = at[3 * i + 1], z = at[3 * i + 2], from = sides * slots[own]
    while (most.length < from + sides) { most.push(-Infinity); who.push(-1) }
    for (let w = 0, s = from; w < WAYS.length; w++, s += 2) {
      const way = WAYS[w], far = way[0] * x + way[1] * y + way[2] * z
      if (far > most[s]) { most[s] = far; who[s] = i }
      if (-far > most[s + 1]) { most[s + 1] = -far; who[s + 1] = i }
    }
  }
  const chosen = Uint32Array.from(new Set(who.filter(i => i >= 0)))
  OUTERMOST.set(geometry, chosen)
  return chosen
}

/** The bones an animal's parts follow, each once, what undoes the pose it rests in, and every part's place among them. */
function skeletonOf(parts: Part[]) {
  const bones: THREE.Object3D[] = [], inverses: THREE.Matrix4[] = []
  const slots = parts.map(({ anchor, bend }) => {
    // A rigid part is sculpted in its bone's own frame, so there is no rest pose to undo.
    if (!bend) { inverses.push(IDENTITY.clone()); return [bones.push(anchor) - 1] }
    return bend.bones.map((bone, i) => {
      const at = bones.indexOf(bone)
      if (at >= 0) return at
      inverses.push(bend.rests[i].clone().invert())
      return bones.push(bone) - 1
    })
  })
  return { bones, inverses, slots }
}

/** The arrays of a coat, as every mesh of a batch has them: the pipeline is made for just these. */
function coat(positions: Float32Array, normals: Float32Array, colors: Float32Array, uvs: Float32Array, bones: Uint16Array,
  weights: Float32Array, indices: Uint16Array | Uint32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(bones, 4))
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  return geometry
}

/** One speck of skin on the first bone, for the covered draw of a batch that is sculpted later. */
export function skinSpeck(): THREE.BufferGeometry {
  const weights = new Float32Array(12)
  weights[0] = weights[4] = weights[8] = 1
  return coat(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), new Float32Array(9).fill(.5),
    new Float32Array(6), new Uint16Array(12), weights, Uint16Array.of(0, 1, 2))
}

const square = new THREE.Matrix3()

function merge(parts: Part[], slots: number[][], glossy: boolean, level: number): THREE.BufferGeometry | undefined {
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
  const merged = coat(positions, normals, colors, uvs, bones, weights, indices)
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
    if (part.bend) {
      const { skinIndex, skinWeight } = geometry.attributes, { frame } = part.bend
      square.getNormalMatrix(frame)
      // Vector3's applyMatrix4 and applyNormalMatrix, written out: this runs for every point of every coat (#1113).
      const e = frame.elements, s = square.elements
      for (let i = v3, end = v3 + count * 3; i < end; i += 3) {
        const x = positions[i], y = positions[i + 1], z = positions[i + 2]
        const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15])
        positions[i] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w
        positions[i + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w
        positions[i + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w
        const a = normals[i], b = normals[i + 1], c = normals[i + 2]
        const nx = s[0] * a + s[3] * b + s[6] * c, ny = s[1] * a + s[4] * b + s[7] * c, nz = s[2] * a + s[5] * b + s[8] * c
        const long = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
        normals[i] = nx * long; normals[i + 1] = ny * long; normals[i + 2] = nz * long
      }
      for (let i = 0; i < count * 4; i++) bones[v4 + i] = slots[bone][skinIndex.array[i]]
      weights.set(skinWeight.array as Float32Array, v4)
    } else for (let i = 0; i < count; i++) {
      const k = v4 + i * 4
      bones[k] = slots[bone][0]
      weights[k] = 1
    }
    const index = geometry.index!.array
    // A sweater can hide body hair independently of the face and the underlying skin.
    const first = geometry.userData.bodyLocks
    if (first !== undefined) merged.userData.bodyLocks = { start: iOff + first, end: iOff + index.length }
    for (let i = 0; i < index.length; i++) indices[iOff++] = vBase + index[i]
    vBase += count
  }
  return merged
}

/**
 * An animal's plan on the ground, from its middle level's coat in the pose it was built in. One that walks says so
 * in its root's `userData`: its `stance`, or `onLegs` where its family keeps none. One without a stance must be
 * built standing: sculpted with its legs gathered under its root, it would seem to be sunk in the ground.
 */
function plan(animal: Animal): Footprint {
  const { stance, onLegs } = animal.root.userData, mesh = (animal.meshes[2] ?? animal.meshes[0] ?? animal.meshes[4])!
  THREE.Object3D.prototype.updateMatrixWorld.call(animal.root, true) // shown or not
  const inverse = animal.root.matrixWorld.clone().invert()
  return footprintOf(mesh.geometry.index!.array, skinPlacer(mesh, inverse), !!(stance || onLegs))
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
  private readonly moulds = new Map<object | string, Mould>()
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
  /** The existing ground pass, for animals that also cast light onto the bank. */
  get groundMesh() { return this.shade?.mesh }
  /** Triangles in the near, middle and far levels, all animals, for the record. */
  readonly triangles = [0, 0, 0]

  /** Optionally give each covered draw its own geometry with the same vertex layout. */
  constructor(private readonly warmGeometry?: () => THREE.BufferGeometry) {}

  add(anchor: THREE.Object3D, glossy: boolean, levels: (THREE.BufferGeometry | undefined)[], bend?: Bend): void {
    const mould = this.mould
    if (mould?.sculpted) levels = mould.parts[this.next++]
    else mould?.parts.push(levels)
    this.parts.push({ anchor, glossy, levels, bend, root: anchor, scale: new THREE.Vector3(1, 1, 1), hidden: false, mould })
  }

  /** After build, carry an animal on a rigid surface. Its detached coat
   * and eyes are siblings of the skeleton, so each needs the same pivot. */
  setCurveOwner(root: THREE.Object3D, pivot: THREE.Object3D): void {
    const animal = this.animals.find(a => a.root === root)
    if (animal) for (const mesh of animal.meshes) if (mesh) setCurveOwner(mesh, pivot)
  }

  /** Bones in every skeleton of this batch, once built. */
  bones = 0

  /**
   * Build one of several animals of a single shape. The first is sculpted; the others get their own joints
   * and wear its meshes, so a colony costs one animal's sculpting and one animal's memory. `shape` names it:
   * the builder itself will do. Named in words, a shape is also kept for the family's next making (keepsakes.ts). Such a
   * name stands for all its builder is given that shows in the shape, and holds for every batch of the family.
   *
   * Only for a builder that makes the same animal every time: what it takes from the random stream (tufts of
   * fur) is the first animal's for all of them, and any difference in size is on the root's scale. Its paint
   * is asked for the first animal alone, so it must not keep anything there that a pose reads (the seal does,
   * and is built one by one). A number for a pose is drawn before the first loft: the ones that wear a finished
   * shape draw none for their fur, and any number after that would be another one for them.
   */
  alike<T>(shape: object | string, build: () => T): T {
    return drain(this.alikeSteps(shape, function* () { return build() }))
  }

  /** `alike`, for an animal built in pieces (#866). */
  *alikeSteps<T>(shape: object | string, build: () => Generator<SliceStep, T>): Generator<SliceStep, T> {
    const mould = this.mould = this.mouldOf(shape)
    this.next = 0
    // One that was never finished is begun again.
    if (!mould.sculpted) mould.parts.length = 0
    const animal = yield* build()
    mould.sculpted = true
    this.mould = undefined
    return animal
  }

  /**
   * Name now the shapes that will be sculpted later (core/sliced.ts, `LateJob`). What a family left itself can only be
   * taken up while it is being made (keepsakes.ts). True when every one of them is there already: only joints are left
   * to make, and the family can be whole at once.
   */
  expect(shapes: readonly string[]): boolean {
    return shapes.map(shape => this.mouldOf(shape)).every(mould => mould.sculpted)
  }

  private mouldOf(shape: object | string): Mould {
    let mould = this.moulds.get(shape)
    if (!mould) this.moulds.set(shape, mould = typeof shape === 'string' ? keepsake(`shape: ${shape}`, newMould) : newMould())
    return mould
  }

  /** The animal being built wears a shape already sculpted: a `Sculpt` need only make its joints. */
  get worn(): boolean { return this.mould?.sculpted ?? false }

  /**
   * Before any animal is sculpted: what the covered draw needs of this batch, so its shaders compile while the
   * animals are made (#1113). Then `build` with the same materials. `bones` is how many the largest of them has;
   * three writes it into the shader, so an animal with more would be drawn by one that is first built in view.
   */
  standIn(top: THREE.Object3D, fur: THREE.Material, gloss: THREE.Material, shadows: boolean, bones: number, ground?: Ground): void {
    this.top = top
    this.bones = bones
    top.add(this.warmBone)
    const geometry = skinSpeck()
    for (const material of [fur, gloss]) this.addWarm(top, geometry, material, shadows)
    if (ground) top.add((this.shade = new GroundShade([], ground, !shadows)).mesh)
  }

  private addWarm(top: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], shadows: boolean): void {
    const bones = Array.from({ length: this.bones }, () => this.warmBone as unknown as THREE.Bone)
    const mesh = new THREE.SkinnedMesh(geometry, material)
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

  /**
   * Call once every animal is built. `top` holds the animals and sits unmoved at the world origin.
   * Given the `ground` they walk on, every animal standing on it gets a soft shade there (groundShade.ts).
   * `atLeast` pads the skeletons to another batch's bone count, so the two share its pipelines too.
   */
  build(top: THREE.Object3D, fur: THREE.Material, gloss: THREE.Material, shadows: boolean, ground?: Ground, atLeast = 0): void {
    drain(this.buildSteps(top, fur, gloss, shadows, ground, atLeast))
  }

  /** `build`, an animal at a time (#866). */
  *buildSteps(top: THREE.Object3D, fur: THREE.Material, gloss: THREE.Material, shadows: boolean, ground?: Ground, atLeast = 0): Generator<SliceStep, void> {
    this.top = top
    const byRoot = new Map<THREE.Object3D, Part[]>()
    for (const part of this.parts) {
      let root = part.bend?.root ?? part.anchor
      while (root.parent && root.parent !== top) root = root.parent
      part.root = root
      let list = byRoot.get(root)
      if (!list) byRoot.set(root, list = [])
      list.push(part)
    }
    // Pad every animal's skeleton (and the warm-up copy) to the same bone count so Three.js
    // WebGPU's SkinningNode (`array<mat4x4<f32>, skeleton.bones.length>`) compiles ONE shared
    // pipeline per material instead of one per species bone count (#762).
    const staged = this.warm.length > 0
    let maxBones = Math.max(atLeast, this.bones)
    const skeletons = new Map([...byRoot].map(([root, parts]) => [root, skeletonOf(parts)]))
    for (const { bones } of skeletons.values()) if (bones.length > maxBones) maxBones = bones.length
    if (staged && maxBones > this.bones) console.error(`[fauna] ${top.name}: ${maxBones} bones, and its shaders were built for ${this.bones}`)
    this.bones = maxBones
    for (const [root, parts] of byRoot) {
      root.updateMatrixWorld = shownMatrixWorld
      const { bones, inverses, slots } = skeletons.get(root)!
      // The seal trail, den stones and sand circles share animal materials.
      // Their single rigid bone is only distinguishable before padding.
      // Slow-moving heavy bodies (e.g. basalt tortoises, #1318) opt into ordinary
      // temporal accumulation via `steadyTemporal` so fine seams keep TAAU AA.
      const articulated = bones.length > 1 && !root.userData.steadyTemporal
      while (bones.length < maxBones) { bones.push(root); inverses.push(IDENTITY.clone()) }
      const skeleton = new THREE.Skeleton(bones as unknown as THREE.Bone[], inverses)
      const animal: Animal = { root, parts, meshes: [] }
      const mould = parts[0].mould
      for (const level of [0, 1, 2]) {
        for (const glossy of [false, true]) {
          const slot = animal.meshes.length
          const geometry = mould && slot in mould.meshes ? mould.meshes[slot] : merge(parts, slots, glossy, level)
          if (mould) mould.meshes[slot] = geometry
          if (!geometry) { animal.meshes.push(undefined); continue }
          this.triangles[level] += geometry.index!.count / 3
          const mesh = new THREE.SkinnedMesh(geometry, glossy ? gloss : fur)
          mesh.userData.articulatedFauna = articulated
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
          // Hidden until `sync()` places the animal (or matches its root visibility and active LOD).
          // Prevents un-culled 3-LOD SkinnedMesh draws during entry from allocating r188 bone textures (#1424).
          mesh.visible = !staged && root.visible && level === (root.userData.level ?? 0)
          top.add(mesh)
          animal.meshes.push(mesh)
        }
        if (level === 0) yield
      }
      this.animals.push(animal)
      yield
    }
    // Warm-up copies: the smallest far mesh of each material, every vertex on one bone that
    // is put in front of the camera for the covered draw. An animal's own meshes are hidden
    // or far outside the shadow range at that moment, and a pipeline first built when an
    // animal walks into view is a freeze in play.
    // A batch that stood in for itself has them already.
    if (!staged) top.add(this.warmBone)
    for (const glossy of staged ? [] : [0, 1]) {
      let pick: THREE.SkinnedMesh | undefined
      for (const animal of this.animals) for (const level of [2, 1, 0]) {
        const mesh = animal.meshes[level * 2 + glossy]
        if (mesh && (!pick || mesh.geometry.index!.count < pick.geometry.index!.count)) pick = mesh
      }
      if (pick) this.addWarm(top, this.warmGeometry?.() ?? pick.geometry, pick.material, shadows)
    }
    for (const part of this.parts) {
      for (const geometry of part.levels) geometry?.dispose()
      // The merged meshes hold it all. A shape may be kept for as long as its world is.
      part.levels.length = 0
    }
    if (ground && this.animals.length) {
      const planOf = (animal: Animal): Footprint => {
        const known = animal.parts[0].mould?.plans, { name } = animal.root
        let found = known?.get(name)
        if (!found) { found = plan(animal); known?.set(name, found) }
        return found
      }
      const plans: (Footprint | undefined)[] = []
      for (const a of this.animals) {
        plans.push(a.root.userData.afloat ? undefined : planOf(a))
        yield
      }
      if (this.shade) this.shade.plant(plans)
      else top.add((this.shade = new GroundShade(plans, ground, !shadows)).mesh)
    }
  }

  /**
   * Show each animal at the level in its root's `userData.level` (0 near, 1 middle, 2 far), or not at
   * all when its root is hidden. A part hidden by its own node or a parent is shrunk to nothing.
   *
   * An animal down behind the planet's curve is hidden here, root and all, for every family (#1019): from a
   * driver's seat that is most of them past about 100 m, and nothing on a round world is culled by the view.
   * A family says each frame which of its animals are near enough, then calls this.
   */
  sync(fades?: LodField): void {
    const at = this.top?.position
    this.shade?.begin()
    for (let n = 0; n < this.animals.length; n++) {
      const animal = this.animals[n], root = animal.root, p = root.position
      if (at && root.visible && overHorizon(at.x + p.x, at.z + p.z, HORIZON_ROOM, at.y + p.y + HORIZON_ROOM)) root.visible = false
      this.shade?.lay(n, root, at?.x ?? 0, at?.z ?? 0)
      const shown = animal.root.visible, level = animal.root.userData.level ?? 0
      for (let i = 0; i < animal.meshes.length; i++) {
        const mesh = animal.meshes[i]
        if (!mesh) continue
        const slot = i >> 1
        mesh.visible = shown && slot === level
        // Only families whose materials use the complementary LOD masks
        // pass a field. Both coats of a walker share the same skeleton.
        if (fades && shown) {
          const leaving = slot !== level && fades.mix[n] < 1 && slot === fades.from[n]
          if (leaving) mesh.visible = true
          if (mesh.visible) mesh.userData.lodFade = lodFadeValue(fades.mix[n],leaving)
        }
      }
      if (!shown) continue
      for (const part of animal.parts) {
        if (part.bend) continue // it shares its bones, so nothing of its own can be shrunk
        let hidden = false
        for (let node: THREE.Object3D | null = part.anchor; !hidden && node && node !== animal.root; node = node.parent) hidden = !node.visible
        if (hidden === part.hidden) continue
        if (hidden) { part.scale.copy(part.anchor.scale); part.anchor.scale.setScalar(0) }
        else part.anchor.scale.copy(part.scale)
        part.hidden = hidden
      }
    }
    this.shade?.end()
  }

  /**
   * Compute a tight, full-enclosure protective ellipsoid in `root`'s heading frame (+X forward,
   * +Y up, +Z right, in world metres) across all posed vertices (including raised
   * heads, antlers, ears, tails, fins, and hooves) plus a comfortable visible margin (#797).
   * It is fitted to the near version, whose hands, paws and fur reach further than the middle one's, but only to its
   * outermost points: a few hundred of its tens of thousands (#1113, #1065).
   */
  fitEllipsoid(root: THREE.Object3D, poses?: readonly (() => void)[], margin?: number): ShieldEllipsoid | undefined {
    return drain(this.fitEllipsoidSteps(root, poses, margin))
  }

  *fitEllipsoidSteps(root: THREE.Object3D, poses?: readonly (() => void)[], margin?: number): Generator<SliceStep, ShieldEllipsoid | undefined> {
    const animal = this.animals.find(a => a.root === root)
    if (!animal) return undefined
    const near = [animal.meshes[0], animal.meshes[1]].filter((m): m is THREE.SkinnedMesh => Boolean(m))
    const shape = near.length ? near : animal.meshes.slice(2, 3).filter((m): m is THREE.SkinnedMesh => Boolean(m))
    if (!shape.length) return undefined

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
      for (const mesh of shape) {
        const placed = skinPlacer(mesh, invRoot)
        for (const i of outermost(mesh.geometry)) {
          placed(i, pt)
          const wx = pt.x * sx, wy = pt.y * sy, wz = pt.z * sz
          samples.push(wx, wy, wz)
          if (wx < minX) minX = wx; if (wx > maxX) maxX = wx
          if (wy < minY) minY = wy; if (wy > maxY) maxY = wy
          if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz
        }
      }
      if (poseList.length > 1) yield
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
    const skeletons = new Set<THREE.Skeleton>()
    for (const mesh of this.warm) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      skeletons.add(mesh.skeleton)
      retire(mesh)
    }
    this.warm.length = 0
    this.warmBone.removeFromParent()
    for (const mould of this.moulds.values()) mould.dispose()
    this.moulds.clear()
    for (const animal of this.animals) for (const mesh of animal.meshes) {
      if (!mesh) continue
      mesh.removeFromParent()
      if (!animal.parts[0].mould) mesh.geometry.dispose()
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
  }
}
