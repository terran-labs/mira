import { SpringFlora, instanceTilt, shrubShapes } from './springFlora'
import { alpineConiferForm, alpineTreeStudyDensity, type AlpineConiferForm } from './alpineConifers'
import { scenerySpringPhysics } from '../../../shared/previewParams'
/**
 * Draws the flora the generator planted (`data.trees`) as instanced low polygon plants.
 *
 * Each species (see SPECIES in forest.ts) has one procedural mesh with
 * vertex colours, instanced thousands of times. Plants are split into a grid of patches,
 * one InstancedMesh per species present in each patch, so the renderer frustum culls most
 * of them and patches beyond the draw distance are hidden. Colour varies a little per
 * plant. Crystal shards glow so they read at night. Nearby large stems have rounded collision primitives.
 *
 * The world wraps: each patch is drawn at whichever image of it is nearest the camera,
 * like the terrain chunks, so forest continues across the seam.
 */
import * as THREE from 'three/webgpu'
import { vertexColor } from 'three/tsl'
import { CANOPY_GREEN, CANOPY_SHARE, LEAF_TINT, useSubsurfaceLighting } from './surfaceLook'
import { useRoughEnvironment } from './vegBlend'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import type { System } from '../../core/Game'
import { SPECIES, SPECIES_COUNT, TREE_STRIDE } from './forest'
import { SceneryCatalog } from './sceneryCatalog'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'

/** Patches per side of the world. */
const PATCHES = 8

/** Accumulates indexed triangles with smooth/analytic normals and vertex colours. */
class Builder {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly col: number[] = []
  readonly idx: number[] = []

  /**
   * A frustum (or cone when r1 is 0) along the segment a to b, with `seg` sides, coloured
   * c at a and cTop at b. Normals point out from the axis.
   */
  tube(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, seg: number, c: THREE.Color, cTop: THREE.Color, phase = 0): this {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const invLen = 1 / len
    const ax = dx * invLen, ay = dy * invLen, az = dz * invLen
    let ux: number, uy: number, uz: number
    if (Math.abs(ay) < 0.95) {
      ux = az; uy = 0; uz = -ax
    } else {
      ux = 0; uy = -az; uz = ay
    }
    const invU = 1 / Math.sqrt(ux * ux + uy * uy + uz * uz)
    ux *= invU; uy *= invU; uz *= invU
    const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux
    const slope = (r0 - r1) * invLen
    const invNormLen = 1 / Math.sqrt(1 + slope * slope)
    const sax = ax * slope, say = ay * slope, saz = az * slope
    const step = (Math.PI * 2) / seg
    const ar = c.r, ag = c.g, ab = c.b, br = cTop.r, bg = cTop.g, bb = cTop.b
    const pos = this.pos, nor = this.nor, col = this.col, idx = this.idx
    const base = pos.length / 3
    for (let i = 0; i < seg; i++) {
      const t = (i + phase) * step
      const cA = Math.cos(t), sA = Math.sin(t)
      const dX = ux * cA + vx * sA, dY = uy * cA + vy * sA, dZ = uz * cA + vz * sA
      const nX = (dX + sax) * invNormLen, nY = (dY + say) * invNormLen, nZ = (dZ + saz) * invNormLen
      // Bottom ring vertex (base + 2*i) and top ring vertex (base + 2*i + 1)
      pos.push(
        a.x + dX * r0, a.y + dY * r0, a.z + dZ * r0,
        b.x + dX * r1, b.y + dY * r1, b.z + dZ * r1,
      )
      nor.push(nX, nY, nZ, nX, nY, nZ)
      col.push(ar, ag, ab, br, bg, bb)
    }
    for (let i = 0; i < seg; i++) {
      const i1 = i + 1 === seg ? 0 : i + 1
      const botA = base + i * 2, topA = botA + 1
      const botB = base + i1 * 2, topB = botB + 1
      idx.push(botA, botB, topB)
      // A cone's tip quad collapses to one triangle; skip the degenerate half.
      if (r1 !== 0) idx.push(botA, topB, topA)
    }
    return this
  }

  /** One triangle with a single colour and its face normal. */
  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, col: THREE.Color, colTip = col): this {
    const nn = b.clone().sub(a).cross(c.clone().sub(a)).normalize()
    if (nn.y < 0) nn.negate()
    const base = this.pos.length / 3
    for (const [p, cc] of [[a, col], [b, colTip], [c, col]] as const) {
      this.pos.push(p.x, p.y, p.z)
      this.nor.push(nn.x, nn.y, nn.z)
      this.col.push(cc.r, cc.g, cc.b)
    }
    this.idx.push(base, base + 1, base + 2)
    return this
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setIndex(this.idx)
    return g
  }
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const C = (hex: number) => new THREE.Color(hex)
const UP = (y0: number, y1: number) => [V(0, y0, 0), V(0, y1, 0)] as const

/** Stem dimensions in unscaled mesh space. Lean is the tip offset along local X. */
const stems: Record<number, { height: number; radius: number; tip: number; lean: number }> = {
  [SPECIES.conifer]: SceneryCatalog.conifer.stem,
  [SPECIES.broadleaf]: SceneryCatalog.broadleaf.stem,
  [SPECIES.cactus]: SceneryCatalog.cactus.stem,
  [SPECIES.palm]: SceneryCatalog.palm.stem,
  [SPECIES.snag]: SceneryCatalog.snag.stem,
}

/**
 * How a vehicle meets a planted species at a scale (issue 533): a solid capsule up its stem, a
 * spring that bends it and pushes back (SpringFlora, with world.scenerySpringPhysics on), or
 * nothing. The one rule `rebuild` plants colliders and springs by.
 */
export function treeContact(species: number, scale: number, springs: boolean): 'solid' | 'spring' | 'none' {
  if (springs && (species === SPECIES.bush || (species === SPECIES.cactus && scale < 1))) return 'spring'
  return stems[species] ? 'solid' : 'none'
}

/** A species' drawn shape at unit scale, for tests that measure it. */
export const treeShape = (species: number): THREE.BufferGeometry => GEOMETRY[species]()

/** Species that are stone, not plants: the owner's rule on vegetation (issue 533) is not theirs. */
export const TREE_MINERALS: readonly number[] = [SPECIES.crystal]

/** Continuous fluted root flare. Analytic slope keeps lighting continuous across rings. */
function rooted(species: number, bark: THREE.Color, crown = bark): Builder {
  const b = new Builder()
  const { height, radius, tip, lean } = stems[species]
  const invHeight = 1 / height
  const drBase = (tip - radius) * invHeight
  const leanSlope = lean * invHeight
  const rings = [-0.5, 0, 0.28, 0.65, 1.2, height]
  const soil = C(0x493b2b)
  const sr = soil.r, sg = soil.g, sb = soil.b
  const br = bark.r, bg = bark.g, bb = bark.b
  const cr = crown.r, cg = crown.g, cb = crown.b
  const pos = b.pos, nor = b.nor, col = b.col, idx = b.idx
  function vertex(y: number, side: number, expY: number, soilW: number) {
    const a = side * (Math.PI / 6)
    const ca = Math.cos(a), sa = Math.sin(a)
    const root = radius * 0.65 * (1 + 0.45 * Math.cos(3 * a)) * expY
    const r = radius + (tip - radius) * y * invHeight + root
    const dr = drBase - 2 * root
    const da = -radius * 0.65 * 1.35 * Math.sin(3 * a) * expY
    const invR = 1 / r
    const nx = ca + sa * da * invR
    const ny = -dr - leanSlope * nx
    const nz = sa - ca * da * invR
    const invN = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    pos.push(leanSlope * y + r * ca, y, r * sa)
    nor.push(nx * invN, ny * invN, nz * invN)
    const tCrown = y > 0 ? y * invHeight : 0
    const mr = br + (cr - br) * tCrown
    const mg = bg + (cg - bg) * tCrown
    const mb = bb + (cb - bb) * tCrown
    col.push(mr + (sr - mr) * soilW, mg + (sg - mg) * soilW, mb + (sb - mb) * soilW)
  }
  const base = pos.length / 3
  for (let row = 0; row < rings.length; row++) {
    const y = rings[row]
    const expY = Math.exp(-y * 2)
    const soilW = expY < 1 ? expY : 1
    for (let i = 0; i < 12; i++) vertex(y, i, expY, soilW)
  }
  for (let row = 1; row < rings.length; row++) {
    const rLo = base + (row - 1) * 12
    const rHi = base + row * 12
    for (let i = 0; i < 12; i++) {
      const i1 = i === 11 ? 0 : i + 1
      idx.push(rLo + i, rHi + i, rHi + i1, rLo + i, rHi + i1, rLo + i1)
    }
  }
  return b
}

/** A conifer about 11 m tall: a trunk and three stacked cones. */
function conifer(): THREE.BufferGeometry {
  const bark = C(0x4a3524), low = C(0x1f4a2a), high = C(0x3f7a3c)
  return rooted(SPECIES.conifer, bark)
    .tube(...UP(1.8, 6.0), 2.9, 0.5, 6, low, high)
    .tube(...UP(4.6, 8.6), 2.2, 0.35, 6, low, high)
    .tube(...UP(7.4, 11.2), 1.5, 0, 6, low, high)
    .build()
}

function studyConifer(form: AlpineConiferForm, far: boolean): THREE.BufferGeometry {
  const bark = C(0x4a3e33), deep = C(0x1a3b30), green = C(0x40634a), tips = C(0x68846a)
  const tree = rooted(SPECIES.conifer, bark)
  const tiers = form === 'treeline' ? 5 : 7
  const crownHeight = form === 'treeline' ? 6.8 : 11.3
  const reach = form === 'treeline' ? 3.7 : 2.9
  const sweep = form === 'sheltered' ? 0.12 : form === 'treeline' ? 1.7 : 2.4
  for (let i = 0; i < tiers; i++) {
    const fraction = i / tiers
    const y = 2.8 + (crownHeight - 2.8) * fraction
    const center = sweep * fraction * fraction
    const width = reach * Math.pow(1 - fraction, 0.83)
    const height = (crownHeight - 2.8) / tiers
    tree.tube(V(center * 0.65, y + 0.16, 0), V(center + sweep * 0.1, y + height * 2.05, 0),
      width * 0.63, width * 0.05, far ? 7 : 10, deep, green, i * 0.24)
    const branches = far ? 3 : 6
    for (let j = 0; j < branches; j++) {
      const angle = j * (2 * Math.PI / branches) + i * 2.39
      const dx = Math.cos(angle), dz = Math.sin(angle)
      const length = width * (0.82 + dx * 0.21 * sweep)
      const start = V(center, y + 0.28, 0)
      const end = V(center + dx * length, y - width * 0.11, dz * length)
      tree.tube(start, end, width * 0.22, 0, far ? 4 : 7, deep, tips, i * 0.3)
      if (far) continue
      for (let k = 1; k <= 3; k++) {
        const t = k * 0.23
        const bud = start.clone().lerp(end, t)
        const span = width * (1 - t) * 0.4
        for (const side of [-1, 1]) {
          const tip = V(bud.x + (dx * 0.75 - dz * side) * span, bud.y + 0.2 + 0.12 * t,
            bud.z + (dz * 0.75 + dx * side) * span)
          tree.tube(bud, tip, width * 0.07 * (1 - t), 0, 4, green, tips)
        }
      }
    }
  }
  return tree.build()
}

const STUDY_LIMB_Y = 1.85
const STUDY_LIMB_LENGTH = 2.15
const STUDY_LIMB_LIFT = 0.26
const STUDY_LIMB_RADIUS = 0.105

function studyLimb(): THREE.BufferGeometry {
  const bark = C(0x493b31), leaf = C(0x315846), tip = C(0x63866b)
  const limb = new Builder()
    .tube(V(0, 0, 0), V(STUDY_LIMB_LENGTH, STUDY_LIMB_LIFT, 0), STUDY_LIMB_RADIUS, 0.06, 8, bark, bark)
    .tube(V(STUDY_LIMB_LENGTH, STUDY_LIMB_LIFT, 0), V(3.12, 0.43, 0.20), 0.06, 0, 6, bark, tip)
  // Fine tips extend beyond the wood's contact capsule and pass freely around the vehicle.
  for (let j = 0; j < 8; j++) {
    const x = 0.64 + j * 0.26, y = x * 0.12, side = j % 2 ? -1 : 1
    limb.tube(V(x, y, 0), V(x + 0.6, y + 0.21, side * (0.48 + 0.15 * Math.sin(j))), 0.08, 0, 6, leaf, tip)
  }
  return limb.build()
}

function studyLimbContact(girth: number, heightScale: number): RAPIER.ColliderDesc[] {
  const axis = V(STUDY_LIMB_LENGTH * girth, STUDY_LIMB_LIFT * heightScale, 0)
  const length = axis.length()
  const radius = STUDY_LIMB_RADIUS * girth * 0.87
  const rotation = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), axis.clone().normalize())
  return [RAPIER.ColliderDesc.capsule(Math.max(0, length * 0.5 - radius), radius)
    .setTranslation(axis.x * 0.5, axis.y * 0.5, 0).setRotation(rotation)]
}

/** A rounder broadleaf tree about 8 m tall: a trunk and a lumpy crown. */
function broadleaf(): THREE.BufferGeometry {
  const bark = C(0x5a4030), low = C(0x3d6b28), mid = C(0x5e8f34), high = C(0x7aa844)
  return rooted(SPECIES.broadleaf, bark)
    .tube(...UP(2.6, 4.6), 1.4, 3.3, 6, low, mid)
    .tube(...UP(4.6, 6.6), 3.3, 2.6, 6, mid, mid, 0.5)
    .tube(...UP(6.6, 8.2), 2.6, 0, 6, mid, high, 0.5)
    .build()
}

/** A low bush about 1.5 m tall. 15 triangles. */
function bush(): THREE.BufferGeometry {
  const low = C(0x35552a), high = C(0x5f7f3a)
  return new Builder()
    .tube(...UP(-0.2, 0.7), 1.0, 1.25, 5, low, low)
    .tube(...UP(0.7, 1.5), 1.25, 0, 5, low, high)
    .build()
}

/** A saguaro-like cactus about 5.5 m tall with two arms. */
function cactus(): THREE.BufferGeometry {
  const base = C(0x3f6a33), top = C(0x6a9a48)
  return rooted(SPECIES.cactus, base, top)
    .tube(V(0, 4.8, 0), V(0, 5.4, 0), 0.36, 0, 12, top, top)
    // Right arm: an elbow out, then up.
    .tube(V(0, 1.9, 0), V(1.05, 2.15, 0), 0.26, 0.24, 4, base, base)
    .tube(V(1.05, 2.0, 0), V(1.05, 3.7, 0), 0.24, 0.2, 4, base, top)
    // Left arm, higher and shorter.
    .tube(V(0, 2.8, 0), V(-0.85, 3.0, 0.2), 0.22, 0.2, 4, base, base)
    .tube(V(-0.85, 2.85, 0.2), V(-0.85, 4.1, 0.2), 0.2, 0.16, 4, base, top)
    .build()
}

/** A palm about 9 m tall: a leaning trunk and seven drooping fronds. */
function palm(): THREE.BufferGeometry {
  const bark = C(0x7a5a3a), barkTop = C(0x9a7a52), leaf = C(0x3f7a2a), leafTip = C(0x8fae3e)
  const b = rooted(SPECIES.palm, bark, barkTop)
  const crown = V(2.1, 8.6, 0)
  const FRONDS = 7
  for (let i = 0; i < FRONDS; i++) {
    const a = (i / FRONDS) * Math.PI * 2 + 0.3
    const dx = Math.cos(a), dz = Math.sin(a)
    // Each frond rises a little, then droops: two triangles, a broad base and a tip.
    const mid = crown.clone().add(V(dx * 2.4, 0.5, dz * 2.4))
    const tip = crown.clone().add(V(dx * 4.4, -1.4, dz * 4.4))
    const w = V(-dz * 0.7, 0, dx * 0.7)
    b.tri(crown, mid.clone().add(w), mid.clone().sub(w), leaf, leaf)
    b.tri(mid.clone().add(w), tip, mid.clone().sub(w), leaf, leafTip)
  }
  return b.build()
}

/** A charred dead trunk about 6 m tall with two broken branches. */
function snag(): THREE.BufferGeometry {
  const char = C(0x1c1714), ash = C(0x4a423c)
  return rooted(SPECIES.snag, char, ash)
    .tube(V(0, 3.0, 0), V(1.5, 4.4, 0.3), 0.18, 0.05, 4, char, ash)
    .tube(V(0, 4.2, 0), V(-1.1, 5.3, -0.6), 0.14, 0.04, 4, char, ash)
    .build()
}

/** A cluster of three crystal shards about 2.6 m tall. 45 triangles. */
function crystal(): THREE.BufferGeometry {
  const deep = C(0x0f5a5c), bright = C(0x7ff8ee)
  const b = new Builder()
  const shard = (base: THREE.Vector3, top: THREE.Vector3, r: number) => {
    const neck = base.clone().lerp(top, 0.72)
    b.tube(base, neck, r, r * 0.9, 4, deep, bright)
    b.tube(neck, top, r * 0.9, 0, 4, bright, bright)
  }
  shard(V(0, -0.3, 0), V(0.15, 2.6, 0.1), 0.42)
  shard(V(0.5, -0.3, 0.2), V(1.3, 1.6, 0.6), 0.3)
  shard(V(-0.4, -0.3, -0.1), V(-1.0, 1.3, -0.7), 0.26)
  return b.build()
}

const GEOMETRY: Record<number, () => THREE.BufferGeometry> = {
  [SPECIES.conifer]: conifer,
  [SPECIES.broadleaf]: broadleaf,
  [SPECIES.bush]: bush,
  [SPECIES.cactus]: cactus,
  [SPECIES.palm]: palm,
  [SPECIES.snag]: snag,
  [SPECIES.crystal]: crystal,
}

/** Metres each species' foot sinks below the ground, so plants on slopes do not hover. */
const FOOT_SINK: Record<number, number> = {
  [SPECIES.conifer]: 0.4, [SPECIES.broadleaf]: 0.4, [SPECIES.bush]: 0.1, [SPECIES.cactus]: 0.3,
  [SPECIES.palm]: 0.3, [SPECIES.snag]: 0.2, [SPECIES.crystal]: 0.1,
}

export class Trees implements System {
  private readonly group = new THREE.Group()
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private readonly coniferStudyGeometries = new Map<AlpineConiferForm, { near: THREE.BufferGeometry; far: THREE.BufferGeometry }>()
  private readonly coniferStudyLods = new Map<THREE.InstancedMesh, { near: THREE.BufferGeometry; far: THREE.BufferGeometry }>()
  private readonly coniferStudyLimbs = new Set<THREE.InstancedMesh>()
  private coniferLimbGeometry?: THREE.BufferGeometry
  private readonly material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide })
  /** Crystals glow teal so they read against the lava at night. */
  private readonly glow = new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: 0.35, metalness: 0, emissive: new THREE.Color(0x19d6c6), emissiveIntensity: 1.6,
  })
  private springs?: SpringFlora
  private readonly capsules = new Map<number, { collider: RAPIER.Collider; wx: number; wz: number }>()
  private readonly capsuleUp = new THREE.Vector3(0, 1, 0)
  private readonly capsuleAxis = new THREE.Vector3()
  private readonly capsuleQuat = new THREE.Quaternion()
  private readonly capsulePos = { x: 0, y: 0, z: 0 }
  private lastX = Infinity
  private lastZ = Infinity
  private patches: THREE.InstancedMesh[] = []
  private patchCX = new Float64Array(0)
  private patchCY = new Float64Array(0)
  private patchCZ = new Float64Array(0)
  private patchR = new Float64Array(0)
  private patchOx = new Float64Array(0)
  private patchOz = new Float64Array(0)
  private patchHorizBase: number[] = []
  private patchTopAngleR = 0
  private patchMaxD2: number[] = []
  private patchMaxD2DrawDist = -1
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly cullSphere = new THREE.Sphere()
  private readonly lastCamMat = new Float64Array(16)
  private lastProj0 = NaN
  private lastCamQx = NaN
  private lastCamQy = NaN
  private lastCamQz = NaN
  private lastCamQw = NaN
  private cullDirty = true
  private lastUpdCamX = NaN
  private lastUpdCamY = NaN
  private lastUpdCamZ = NaN
  private lastUpdHx = NaN
  private lastUpdHz = NaN
  private lastUpdHR = NaN
  private lastUpdEyeDist = NaN
  private lastUpdDrawDist = NaN
  /** Spatial 8x8 index of tree slots that carry a solid stem collider, for O(local) syncColliders. */
  private stemBuckets: Int32Array[] = []
  private drawDistance = 1600
  /** Plants currently planted. */
  count = 0

  get hasStudyLimbContact(): boolean { return this.coniferStudyLimbs.size > 0 }

  constructor(private readonly scene: THREE.Scene, private readonly sampler: HeightSampler, private readonly camera: THREE.Camera, private readonly world: RAPIER.World) {
    // Canopies glow with the sun behind them (issue 430, surfaceLook.ts). A vertex is foliage by how
    // much greener than red it is, so bark and charred wood stay opaque. Nothing with terrain.subsurfaceLook off.
    // (No shipped world grows trees on 8 December 2026: terrain.treeCover is 0 in every recipe. This is for when one does.)
    const leaf = vertexColor()
    useSubsurfaceLighting(this.material, leaf.g.sub(leaf.r).mul(CANOPY_GREEN).clamp().mul(CANOPY_SHARE), LEAF_TINT, false)
    useRoughEnvironment(this.material)
    this.group.name = 'trees'
    this.material.name = 'trees'
    this.glow.name = 'tree-crystals'
    this.group.matrixAutoUpdate = false
    this.group.matrixWorldAutoUpdate = false
    applyCurve(this.material, 'instance')
    applyCurve(this.glow, 'instance')
    scene.add(this.group)
    this.rebuild()
  }

  /** Hide patches further than this from the camera. */
  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private geometryFor(species: number): THREE.BufferGeometry {
    let g = this.geometries.get(species)
    if (!g) {
      g = (GEOMETRY[species] ?? conifer)()
      this.geometries.set(species, g)
    }
    return g
  }

  private coniferStudyGeometry(form: AlpineConiferForm) {
    let pair = this.coniferStudyGeometries.get(form)
    if (!pair) {
      pair = { near: studyConifer(form, false), far: studyConifer(form, true) }
      this.coniferStudyGeometries.set(form, pair)
    }
    return pair
  }

  private addPatch(mesh: THREE.InstancedMesh, box: THREE.Box3): void {
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.boundingBox = box
    mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
    mesh.castShadow = false
    mesh.receiveShadow = true
    mesh.matrixAutoUpdate = false
    mesh.matrixWorldAutoUpdate = false
    mesh.updateMatrix()
    mesh.matrixWorld.copy(mesh.matrix)
    this.patches.push(mesh)
    this.group.add(mesh)
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    const study = alpineTreeStudyDensity(data) > 0
    if (scenerySpringPhysics.value || study) this.springs = new SpringFlora(this.world, data.size)
    const trees = data.trees
    this.count = trees.length / TREE_STRIDE
    if (!this.count) return
    const half = data.size * 0.5
    const invCell = PATCHES / data.size
    // One bucket per patch per species, plus a spatial stem-only index for fast collider syncing.
    const forms: readonly AlpineConiferForm[] = ['sheltered', 'wind-shaped', 'treeline']
    const slots = study ? forms.length : SPECIES_COUNT
    const treeLine = data.layout.summitHeight * 0.3
    const buckets: number[][] = Array.from({ length: PATCHES * PATCHES * slots }, () => [])
    const stemLists: number[][] = Array.from({ length: PATCHES * PATCHES }, () => [])
    for (let i = 0; i < this.count; i++) {
      const base = i * TREE_STRIDE
      const x = trees[base]
      const z = trees[base + 2]
      const sp = Math.min(SPECIES_COUNT - 1, Math.max(0, trees[base + 4] | 0))
      const px = Math.min(PATCHES - 1, Math.max(0, Math.floor((x + half) * invCell)))
      const pz = Math.min(PATCHES - 1, Math.max(0, Math.floor((z + half) * invCell)))
      const pIdx = pz * PATCHES + px
      const form = study ? forms.indexOf(alpineConiferForm(x, trees[base + 1], z, treeLine)) : sp
      buckets[pIdx * slots + form].push(i)
      if (treeContact(sp, trees[base + 3], !!this.springs) === 'solid') stemLists[pIdx].push(i)
    }
    this.stemBuckets = stemLists.map(list => Int32Array.from(list))
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const p = new THREE.Vector3()
    const sc = new THREE.Vector3()
    const tint = new THREE.Color()
    const inv255 = 1 / 255
    const piOver255 = Math.PI / 255
    for (let b = 0; b < buckets.length; b++) {
      const list = buckets[b]
      if (!list.length) continue
      const species = study ? SPECIES.conifer : b % slots
      const lods = study ? this.coniferStudyGeometry(forms[b % slots]) : undefined
      const material = species === SPECIES.crystal ? this.glow : this.material
      const mesh = new THREE.InstancedMesh(lods?.near ?? this.geometryFor(species), material, list.length)
      if (lods) this.coniferStudyLods.set(mesh, lods)
      const limbs = study ? new THREE.InstancedMesh(this.coniferLimbGeometry ??= studyLimb(), material, list.length) : undefined
      if (limbs) this.coniferStudyLimbs.add(limbs)
      const box = new THREE.Box3()
      const sink = FOOT_SINK[species] ?? 0.4
      for (let k = 0; k < list.length; k++) {
        const i = list[k]
        const base = i * TREE_STRIDE
        const x = trees[base], y = trees[base + 1], z = trees[base + 2]
        const s = trees[base + 3]
        const h = hash2(i, 7, data.seed)
        const halfYaw = lods && forms[b % slots] !== 'sheltered'
          ? 0.36 + 0.32 * ((h & 255) * inv255 - 0.5)
          : (h & 255) * piOver255
        q.set(0, Math.sin(halfYaw), 0, Math.cos(halfYaw))
        const girth = s * (0.85 + 0.3 * (((h >>> 8) & 255) * inv255))
        m.compose(p.set(x, y - sink * s, z), q, sc.set(girth, s, girth))
        mesh.setMatrixAt(k, m)
        if (limbs && this.springs) {
          const limbY = p.y + STUDY_LIMB_Y * s
          const rest = new THREE.Matrix4().compose(p.set(x, limbY, z), q, sc)
          limbs.setMatrixAt(k, rest)
          this.springs.register({ x, y: limbY, z, yaw: halfYaw * 2, radius: STUDY_LIMB_LENGTH * girth,
            visible: () => true, draw: instanceTilt(limbs, k, rest), shapes: () => studyLimbContact(girth, s) })
        }
        if (this.springs && treeContact(species, s, true) === 'spring') {
          const isBush = species === SPECIES.bush
          const height = (isBush ? 1.5 : 5.4) * s
          const radius = (isBush ? 1.1 : 0.42) * girth
          this.springs.register({ x, y: p.y, z, yaw: halfYaw * 2, radius: height + radius,
            visible: () => true, draw: instanceTilt(mesh, k, m),
            shapes: () => shrubShapes(height, radius) })
        }
        const v = 0.78 + 0.4 * (((h >>> 16) & 255) * inv255)
        mesh.setColorAt(k, tint.setRGB(v, v * (0.95 + 0.1 * (((h >>> 24) & 255) * inv255)), v * 0.92))
        limbs?.setColorAt(k, tint)
        box.expandByPoint(p.set(x, y, z))
      }
      box.expandByScalar(20)
      this.addPatch(mesh, box)
      if (limbs) this.addPatch(limbs, box)
    }
    const nPatches = this.patches.length
    this.patchCX = new Float64Array(nPatches)
    this.patchCY = new Float64Array(nPatches)
    this.patchCZ = new Float64Array(nPatches)
    this.patchR = new Float64Array(nPatches)
    this.patchOx = new Float64Array(nPatches)
    this.patchOz = new Float64Array(nPatches)
    for (let i = 0; i < nPatches; i++) {
      const bs = this.patches[i].boundingSphere!
      this.patchCX[i] = bs.center.x
      this.patchCY[i] = bs.center.y
      this.patchCZ[i] = bs.center.z
      this.patchR[i] = bs.radius
    }
    this.lastUpdCamX = NaN
    this.cullDirty = true
    markStaticCurveTree(this.group)
  }

  /** Ensure all tree patches are visible during covered discovery so every species material compiles up front. */
  prepareCoveredDraw(): void {
    for (let i = 0; i < this.patches.length; i++) this.patches[i].visible = true
    this.cullDirty = true
  }

  interact(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.springs?.step(body, dt, extraBodies)
  }

  hasFloraBody(bodyHandle: number): boolean {
    return this.springs?.hasBody(bodyHandle) ?? false
  }

  impulseFloraByBody(bodyHandle: number, ix: number, iy: number, iz: number, hitY?: number): boolean {
    return this.springs?.impulseByBody(bodyHandle, ix, iy, iz, hitY) ?? false
  }

  floraLocalOffset(bodyHandle: number, worldPoint: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): boolean {
    return this.springs?.attachOffset(bodyHandle, worldPoint, out) ?? false
  }

  floraAnchorWorld(bodyHandle: number, localOffset: { x: number; y: number; z: number }, out: THREE.Vector3): boolean {
    return this.springs?.anchorWorld(bodyHandle, localOffset, out) ?? false
  }

  blastFlora(at: { x: number; y: number; z: number }, radius: number, strength: number): number {
    return this.springs?.blast(at, radius, strength) ?? 0
  }

  gustFlora(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number, strength: number): number {
    return this.springs?.gust(origin, dir, range, coneCos, strength) ?? 0
  }

  pickFloraInCone(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number) {
    return this.springs?.pickInCone(origin, dir, range, coneCos) ?? null
  }

  syncColliders(px: number, pz: number): void {
    if (!!this.springs !== !!scenerySpringPhysics.value) this.rebuild()
    const dpx = px - this.lastX, dpz = pz - this.lastZ
    if (dpx * dpx + dpz * dpz < 144) return
    this.lastX = px
    this.lastZ = pz
    const { trees, size, seed } = this.sampler.data
    const half = size * 0.5
    const invSize = 1 / size
    // 1. Prune active capsules that have moved beyond the 65 m radius (~15-30 entries vs ~4,000 trees).
    if (this.capsules.size > 0) {
      for (const [i, existing] of this.capsules) {
        const k = i * TREE_STRIDE
        let dx = trees[k] - px, dz = trees[k + 2] - pz
        if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
        if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
        if (dx * dx + dz * dz > 4225) {
          this.world.removeCollider(existing.collider, true)
          this.capsules.delete(i)
        }
      }
    }
    if (!this.stemBuckets.length) return
    const axis = this.capsuleAxis, quat = this.capsuleQuat, up = this.capsuleUp, pos = this.capsulePos
    const invCell = PATCHES / size
    let minIx = Math.floor((px - 65 + half) * invCell)
    let maxIx = Math.floor((px + 65 + half) * invCell)
    let minIz = Math.floor((pz - 65 + half) * invCell)
    let maxIz = Math.floor((pz + 65 + half) * invCell)
    if (maxIx - minIx >= PATCHES) { minIx = 0; maxIx = PATCHES - 1 }
    if (maxIz - minIz >= PATCHES) { minIz = 0; maxIz = PATCHES - 1 }
    // 2. Visit only the 1-4 spatial patch buckets overlapping the 65 m collider radius.
    const patchMask = PATCHES - 1
    const inv255 = 1 / 255
    const twoPiOver255 = (Math.PI * 2) / 255
    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = iz & patchMask
      const row = wz * PATCHES
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = ix & patchMask
        const bucket = this.stemBuckets[row + wx]
        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b]
          const k = i * TREE_STRIDE
          const species = trees[k + 4]
          const stem = stems[species]
          if (!stem) continue
          let dx = trees[k] - px, dz = trees[k + 2] - pz
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
          if (dx * dx + dz * dz > 4225) continue
          const x = px + dx, z = pz + dz
          const existing = this.capsules.get(i)
          if (existing && existing.wx === x && existing.wz === z) continue
          const scale = trees[k + 3], hash = hash2(i, 7, seed)
          const girth = scale * (0.85 + 0.3 * (((hash >>> 8) & 255) * inv255))
          const angle = (hash & 255) * twoPiOver255
          axis.set(stem.lean * girth * Math.cos(angle), stem.height * scale, -stem.lean * girth * Math.sin(angle))
          pos.x = x + axis.x * 0.5
          pos.y = trees[k + 1] - FOOT_SINK[species] * scale + axis.y * 0.5
          pos.z = z + axis.z * 0.5
          if (existing) {
            existing.wx = x; existing.wz = z
            existing.collider.setTranslation(pos)
          } else {
            const radius = (stem.radius + stem.tip) * 0.5 * girth
            const axisLen = axis.length()
            axis.divideScalar(axisLen || 1)
            const shape = RAPIER.ColliderDesc.capsule(axisLen / 2 - radius, radius)
              .setRotation(quat.setFromUnitVectors(up, axis))
              .setTranslation(pos.x, pos.y, pos.z).setFriction(0.25).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            this.capsules.set(i, { collider: this.world.createCollider(shape), wx: x, wz: z })
          }
        }
      }
    }
  }

  update(): void {
    const patches = this.patches
    const nPatches = patches.length
    if (nPatches === 0) return
    const c = this.camera.position
    const q = this.camera.quaternion
    const camX = c.x, camY = c.y, camZ = c.z
    const drawDist = this.drawDistance
    const hs = horizonState()
    const curved = hs.invR > 0
    const hx = hs.x, hz = hs.z, hR = hs.R, eyeDist = curved ? hs.eyeAngleMargin * hR : 0
    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum = (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true && Math.abs(proj0) > 1e-6
    const poseMoved = camX !== this.lastUpdCamX || camY !== this.lastUpdCamY || camZ !== this.lastUpdCamZ
      || q.x !== this.lastCamQx || q.y !== this.lastCamQy || q.z !== this.lastCamQz || q.w !== this.lastCamQw
    if (hasFrustum && (poseMoved || this.cullDirty)) {
      this.camera.updateMatrixWorld()
      this.lastCamQx = q.x; this.lastCamQy = q.y; this.lastCamQz = q.z; this.lastCamQw = q.w
    }
    const camInv = this.camera.matrixWorldInverse.elements
    let changed = this.cullDirty || poseMoved
      || proj0 !== this.lastProj0
      || hx !== this.lastUpdHx || hz !== this.lastUpdHz || hR !== this.lastUpdHR
      || eyeDist !== this.lastUpdEyeDist || drawDist !== this.lastUpdDrawDist
    if (!changed && hasFrustum) {
      for (let i = 0; i < 16; i++) {
        if (camInv[i] !== this.lastCamMat[i]) { changed = true; break }
      }
    }
    if (!changed) return
    this.cullDirty = false
    this.lastProj0 = proj0
    this.lastUpdCamX = camX; this.lastUpdCamY = camY; this.lastUpdCamZ = camZ
    this.lastUpdHx = hx; this.lastUpdHz = hz; this.lastUpdHR = hR
    this.lastUpdEyeDist = eyeDist; this.lastUpdDrawDist = drawDist
    if (hasFrustum) {
      for (let i = 0; i < 16; i++) this.lastCamMat[i] = camInv[i]
      this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
    }
    const size = this.sampler.data.size
    const half = size * 0.5
    const invSize = 1 / size
    const horizBase = this.patchHorizBase
    if (curved && (this.patchTopAngleR !== hR || horizBase.length !== nPatches)) {
      this.patchTopAngleR = hR
      horizBase.length = nPatches
      for (let i = 0; i < nPatches; i++) {
        const s = patches[i].boundingSphere!
        const top = s.center.y + s.radius
        horizBase[i] = Math.acos(hR / (hR + (top > 0 ? top : 0) + 2)) * hR + s.radius
      }
    }
    const maxD2s = this.patchMaxD2
    if (this.patchMaxD2DrawDist !== drawDist || maxD2s.length !== nPatches) {
      this.patchMaxD2DrawDist = drawDist
      maxD2s.length = nPatches
      for (let i = 0; i < nPatches; i++) {
        const maxD = drawDist + this.patchR[i]
        maxD2s[i] = maxD * maxD
      }
    }
    const patchCX = this.patchCX, patchCY = this.patchCY, patchCZ = this.patchCZ, patchR = this.patchR
    const patchOx = this.patchOx, patchOz = this.patchOz
    const inv2R = curved ? 0.5 / hR : 0
    for (let i = 0; i < nPatches; i++) {
      const p = patches[i]
      const scx = patchCX[i], scy = patchCY[i], scz = patchCZ[i]
      const relX = camX - scx, relZ = camZ - scz
      const ox = relX > -half && relX < half ? 0 : size * Math.round(relX * invSize)
      const oz = relZ > -half && relZ < half ? 0 : size * Math.round(relZ * invSize)
      if (ox !== patchOx[i] || oz !== patchOz[i]) {
        patchOx[i] = ox
        patchOz[i] = oz
        p.position.set(ox, 0, oz)
        p.updateMatrix()
        p.matrixWorld.copy(p.matrix)
      }
      const cx = scx + ox, cz = scz + oz
      const dx = cx - camX, dy = scy - camY, dz = cz - camZ
      if (this.coniferStudyLods.size) {
        const distance = Math.hypot(dx, dy, dz) - patchR[i]
        if (this.coniferStudyLimbs.has(p) && distance > 105) {
          p.visible = false
          continue
        }
        const lods = this.coniferStudyLods.get(p)
        if (lods) p.geometry = distance < (p.geometry === lods.near ? 135 : 115) ? lods.near : lods.far
      }
      if (dx * dx + dy * dy + dz * dz >= maxD2s[i]) {
        p.visible = false
        continue
      }
      if (curved) {
        const hdx = cx - hx, hdz = cz - hz
        const hDist = eyeDist + horizBase[i]
        if (hdx * hdx + hdz * hdz > hDist * hDist) {
          p.visible = false
          continue
        }
      }
      if (hasFrustum) {
        const r = patchR[i]
        // Round-world curvature drops distant patches straight down in Y; expand the bounding
        // sphere downward by the conservative curve drop so visible horizon trees never clip.
        let drop = 0
        if (curved) {
          const dFar = Math.sqrt(dx * dx + dz * dz) + r
          drop = Math.min(hR, dFar * dFar * inv2R)
        }
        this.cullSphere.center.set(cx, scy - drop * 0.5, cz)
        this.cullSphere.radius = r + drop * 0.5 + 12
        p.visible = this.frustum.intersectsSphere(this.cullSphere)
      } else {
        p.visible = true
      }
    }
  }

  private clear(): void {
    this.springs?.dispose()
    this.springs = undefined
    this.coniferStudyLods.clear()
    this.coniferStudyLimbs.clear()
    for (const p of this.patches) {
      this.group.remove(p)
      p.dispose()
    }
    for (const entry of this.capsules.values()) this.world.removeCollider(entry.collider, true)
    this.capsules.clear()
    this.lastX = this.lastZ = Infinity
    this.patches = []
    this.patchCX = new Float64Array(0)
    this.patchCY = new Float64Array(0)
    this.patchCZ = new Float64Array(0)
    this.patchOx = new Float64Array(0)
    this.patchOz = new Float64Array(0)
    this.patchHorizBase = []
    this.patchTopAngleR = 0
    this.patchMaxD2 = []
    this.patchMaxD2DrawDist = -1
    this.lastUpdCamX = NaN
    this.stemBuckets = []
    this.count = 0
  }

  dispose(): void {
    this.clear()
    this.scene.remove(this.group)
    for (const g of this.geometries.values()) g.dispose()
    for (const { near, far } of this.coniferStudyGeometries.values()) { near.dispose(); far.dispose() }
    this.coniferLimbGeometry?.dispose()
    this.geometries.clear()
    this.material.dispose()
    this.glow.dispose()
  }
}
