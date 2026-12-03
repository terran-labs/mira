/**
 * Draws the deep seabed's rock and coral formations (`buildBenthicLayout`) as an 8x8
 * instanced patch grid with 4 opaque materials (rock, and one for each kind of living light:
 * polyp corals, mushrooms, minerals; see bioGlow.ts), and gives the solid ones (spires, arches,
 * the larger boulders, tables, tube stands and domes) convex colliders wrapped round the
 * same rings their skin is drawn on. The shapes are built at run time by reefShapes.ts from
 * the world's seed: no models, no bitmaps.
 */
import * as THREE from 'three/webgpu'
import {
  attribute, cameraPosition, float, instanceIndex, mx_noise_float, normalView, normalWorld, positionGeometry, positionLocal, positionViewDirection,
  positionWorld, smoothstep, vec2, vec3,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { qualityLevel } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree, overHorizon } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { fungalGlow, mineralGlow, polypGlow, wakeFlare } from './bioGlow'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import { BENTHIC_KIND_COUNT, BENTHIC_STRIDE, benthicSolid, buildBenthicLayout, type BenthicLayout } from './benthic'
import { buildReefShape, reefKindFamily, type ReefFamily, type SolidMesh } from './reefShapes'

const PATCHES = 8
/** Share of the non-solid growth drawn at each graphics level. Solid formations always draw. */
const QUALITY_DENSITY = [0, 0.35, 0.65, 0.85, 1.0, 1.0] as const

/** Polyps to a metre of coral. */
const POLYP_DENSITY = 7.5
/** Gills round a reef mushroom's cap. */
const REEF_LAMELLAE = 34

/** Wrap a generated shape's arrays as a geometry. `living` adds what the living glow reads (bioGlow.ts). */
export function solidGeometry(shape: SolidMesh, living = false): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(shape.position, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(shape.normal, 3))
  g.setAttribute('color', new THREE.BufferAttribute(shape.color, 3))
  g.setAttribute('surf', new THREE.BufferAttribute(shape.surf, 2))
  if (living) g.setAttribute('bio', new THREE.BufferAttribute(shape.bio, 4))
  return g
}

export class BenthicReef implements System {
  private readonly group = new THREE.Group()
  private readonly rockMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.05 })
  // Every formation is a closed solid wound outward, so one side is all that is ever seen.
  private readonly polypMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.04 })
  private readonly fungalMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.04 })
  private readonly mineralMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.1 })
  private readonly materials: Record<ReefFamily, THREE.MeshStandardNodeMaterial> = {
    rock: this.rockMaterial, polyp: this.polypMaterial, fungal: this.fungalMaterial, mineral: this.mineralMaterial,
  }
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private readonly shapes = new Map<number, SolidMesh>()
  private shapeSeed = -1
  private shapeLook = -1
  /** What is built now, kept for capture tools and diagnostics. */
  private layout: BenthicLayout | null = null
  private patches: { mesh: THREE.InstancedMesh; fullCount: number; solidCount: number; family: ReefFamily }[] = []
  private colliders: { collider: RAPIER.Collider; x: number; y: number; z: number; wx: number; wz: number }[] = []
  private syncX = NaN
  private syncZ = NaN
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private activeQuality = -1
  private drawDistance = 260
  private requestedDrawDistance = 260
  count = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'benthic-reef'
    // Every material: a mottle drawn from position, so a 10 m spire is not flat paint. The
    // colour node multiplies the vertex and instance colours; it does not replace them.
    const mottle = mx_noise_float(positionLocal.mul(1.7)).mul(0.16).add(mx_noise_float(positionLocal.mul(6.5)).mul(0.07)).add(1)
    for (const m of Object.values(this.materials)) m.colorNode = vec3(mottle)

    // The living light (bioGlow.ts). What a vertex's `bio` means is its family's business: see
    // `BioCoords` in reefShapes.ts.
    const tint = attribute('color', 'vec3')
    const glow = attribute('surf', 'vec2').x
    const bio = attribute('bio', 'vec4')
    // Every colony its own clock, from its place in the patch; and how stirred its water is.
    // Both in one varying.
    const carried = vec2(float(instanceIndex).mul(0.6180339887).fract(), wakeFlare(positionWorld)).toVarying('vReefBio')
    const colony = carried.x, flare = carried.y
    this.polypMaterial.emissiveNode = polypGlow({
      color: tint.mul(1.0), mask: glow, cells: positionGeometry.mul(POLYP_DENSITY),
      along: bio.x, organ: bio.z, colony, dots: bio.w, world: positionWorld, flare,
    })
    this.fungalMaterial.emissiveNode = fungalGlow({
      color: tint.mul(1.0), zone: bio.x, capX: bio.y, capZ: bio.w, phase: colony.add(bio.z).mul(Math.PI * 2),
      spots: glow, under: float(1).sub(smoothstep(-0.3, 0.25, normalWorld.y)), lamellae: REEF_LAMELLAE, flare,
    })
    this.mineralMaterial.emissiveNode = mineralGlow({
      color: tint.mul(1.1), mask: glow, world: positionWorld, sight: positionWorld.sub(cameraPosition).normalize(),
      along: bio.x, organ: bio.z.add(colony), vent: bio.w, facing: normalView.dot(positionViewDirection),
    })
    for (const m of Object.values(this.materials)) applyCurve(m)
    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.requestedDrawDistance = metres
    const level = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const caps = [0, 120, 180, 220, 260, 260] as const
    this.drawDistance = Math.min(caps[level], Math.max(0, Math.min(260, metres)))
  }

  private shapeFor(kind: number): SolidMesh {
    let shape = this.shapes.get(kind)
    if (!shape) this.shapes.set(kind, (shape = buildReefShape(kind, this.shapeSeed, this.shapeLook)))
    return shape
  }

  private geometryFor(kind: number): THREE.BufferGeometry {
    let g = this.geometries.get(kind)
    if (!g) this.geometries.set(kind, (g = solidGeometry(this.shapeFor(kind), reefKindFamily(kind) !== 'rock')))
    return g
  }

  /** Another world grows other corals: drop the shapes built for the last seed or biome look. */
  private useShapeSeed(seed: number, look: number): void {
    if (seed === this.shapeSeed && look === this.shapeLook) return
    this.shapeSeed = seed
    this.shapeLook = look
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    this.shapes.clear()
  }

  private clear(): void {
    for (const p of this.patches) {
      this.group.remove(p.mesh)
      p.mesh.dispose()
      retire(p.mesh)
    }
    this.patches = []
    for (const c of this.colliders) {
      if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.colliders = []
    this.layout = null
    this.syncX = NaN
    this.syncZ = NaN
    this.count = 0
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    const qLevel = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    this.built = true
    this.builtSea = sea
    this.builtSeaKind = kind
    this.activeQuality = qLevel

    if (data.settings.dry > 0 || kind !== 1) {
      this.group.visible = false
      return
    }

    const layout = buildBenthicLayout(data, sea, 1)
    this.layout = layout
    this.useShapeSeed(layout.shapeSeed, layout.look)
    const inst = layout.instances
    const fullTotal = inst.length / BENTHIC_STRIDE
    if (!fullTotal) {
      this.group.visible = false
      return
    }

    const half = data.size / 2
    const cell = data.size / PATCHES
    const buckets: number[][] = Array.from({ length: PATCHES * PATCHES * BENTHIC_KIND_COUNT }, () => [])
    for (let i = 0; i < fullTotal; i++) {
      const x = inst[i * BENTHIC_STRIDE]
      const z = inst[i * BENTHIC_STRIDE + 2]
      const k = Math.min(BENTHIC_KIND_COUNT - 1, Math.max(0, inst[i * BENTHIC_STRIDE + 5] | 0))
      const px = Math.min(PATCHES - 1, Math.max(0, Math.floor((x + half) / cell)))
      const pz = Math.min(PATCHES - 1, Math.max(0, Math.floor((z + half) / cell)))
      buckets[(pz * PATCHES + px) * BENTHIC_KIND_COUNT + k].push(i)
    }

    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0)
    const p = new THREE.Vector3()
    const sc = new THREE.Vector3()
    const tint = new THREE.Color()

    buckets.forEach((list, b) => {
      if (!list.length) return
      const kindIdx = b % BENTHIC_KIND_COUNT
      const family = reefKindFamily(kindIdx)
      const isRock = family === 'rock'
      // Solid formations first: thinning the growth for a weaker device never hides something
      // a vehicle can hit.
      const solid = (i: number): boolean => benthicSolid(kindIdx, inst[i * BENTHIC_STRIDE + 3])
      list.sort((a, c) => Number(solid(c)) - Number(solid(a)) || a - c)
      const solidCount = list.filter(solid).length
      const mesh = new THREE.InstancedMesh(this.geometryFor(kindIdx), this.materials[family], list.length)
      const box = new THREE.Box3()
      list.forEach((i, slot) => {
        const x = inst[i * BENTHIC_STRIDE]
        const y = inst[i * BENTHIC_STRIDE + 1]
        const z = inst[i * BENTHIC_STRIDE + 2]
        const s = inst[i * BENTHIC_STRIDE + 3]
        const yaw = inst[i * BENTHIC_STRIDE + 4]
        const h = hash2(i, kindIdx, data.seed)
        q.setFromAxisAngle(up, yaw)
        const girth = inst[i * BENTHIC_STRIDE + 6]
        m.compose(p.set(x, y, z), q, sc.set(girth, s, girth))
        mesh.setMatrixAt(slot, m)
        const shade = 0.78 + 0.38 * (((h >>> 8) & 255) / 255)
        if (isRock) tint.setRGB(shade, shade, shade)
        else tint.setRGB(shade * (0.9 + 0.2 * (((h >>> 16) & 255) / 255)), shade, shade * (0.92 + 0.18 * (((h >>> 24) & 255) / 255)))
        mesh.setColorAt(slot, tint)
        box.expandByPoint(p.set(x, y, z))
      })
      box.expandByScalar(22)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingBox = box
      mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.name = isRock ? 'benthic-rock' : 'benthic-coral'
      this.patches.push({ mesh, fullCount: list.length, solidCount, family })
      this.group.add(mesh)
    })

    // Solid formations: each of the shape's convex wraps, scaled and turned as the instance is
    // drawn. An arch gets one wrap per stretch of its curve, so the way through stays open.
    const scaled: number[] = []
    for (const c of layout.colliders) {
      const half = c.yaw / 2
      const rotation = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
      for (const hull of this.shapeFor(c.kind).hulls) {
        scaled.length = 0
        for (let k = 0; k < hull.length; k += 3) scaled.push(hull[k] * c.girth, hull[k + 1] * c.scale, hull[k + 2] * c.girth)
        const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(scaled))
        if (!desc) continue
        desc.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setFriction(0.6)
          .setRotation(rotation)
          .setTranslation(c.x, c.y, c.z)
        this.colliders.push({ collider: this.world.createCollider(desc), x: c.x, y: c.y, z: c.z, wx: c.x, wz: c.z })
      }
    }
    this.applyQuality(qLevel)
    markStaticCurveTree(this.group)
    this.update()
  }

  private applyQuality(qLevel: number): void {
    const data = this.sampler.data
    const kind = worldSeaKind.value as number
    this.activeQuality = qLevel
    this.setDrawDistance(this.requestedDrawDistance)
    if (data.settings.dry > 0 || kind !== 1 || !this.patches.length) {
      this.group.visible = false
      this.count = 0
      return
    }
    const density = QUALITY_DENSITY[qLevel]
    this.group.visible = true
    let total = 0
    for (const p of this.patches) {
      // At least one instance a patch, so every material is warm before a level change needs it.
      p.mesh.count = Math.max(1, Math.min(p.fullCount, p.solidCount + Math.round((p.fullCount - p.solidCount) * density)))
      total += p.mesh.count
    }
    this.count = total
  }

  /** One mesh of each material this world drew. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const warmed = new Set<ReefFamily>()
    for (const p of this.patches) {
      if (warmed.has(p.family)) continue
      warmed.add(p.family)
      yield p.mesh
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  /** Keep each collider on the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    // An image changes only for a formation half a world away, so a few metres of travel
    // between checks leaves nothing near the player stale.
    if (Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6) return
    this.syncX = px
    this.syncZ = pz
    const size = this.sampler.data.size
    for (const c of this.colliders) {
      const wx = nearestImage(c.x, px, size)
      const wz = nearestImage(c.z, pz, size)
      if (wx === c.wx && wz === c.wz) continue
      c.wx = wx
      c.wz = wz
      if (c.collider.isValid()) c.collider.setTranslation({ x: wx, y: c.y, z: wz })
    }
  }

  update(): void {
    const qLevel = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    if (
      !this.built ||
      kind !== this.builtSeaKind ||
      (sea !== this.builtSea && seaSettled())
    ) {
      this.rebuild()
      return
    }
    if (qLevel !== this.activeQuality) this.applyQuality(qLevel)
    if (!this.group.visible || !this.camera) return
    const c = this.camera.position
    const size = this.sampler.data.size
    for (const { mesh: p } of this.patches) {
      const s = p.boundingSphere!
      const ox = size * Math.round((c.x - s.center.x) / size)
      const oz = size * Math.round((c.z - s.center.z) / size)
      if (ox !== p.position.x || oz !== p.position.z) {
        p.position.set(ox, 0, oz)
        p.updateMatrix()
      }
      const dx = s.center.x + ox - c.x, dy = s.center.y - c.y, dz = s.center.z + oz - c.z
      p.visible = p.count > 0 && Math.sqrt(dx * dx + dy * dy + dz * dz) - s.radius < this.drawDistance &&
        !overHorizon(s.center.x + ox, s.center.z + oz, s.radius, s.center.y + s.radius)
    }
  }

  dispose(): void {
    this.clear()
    this.scene.remove(this.group)
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    for (const m of Object.values(this.materials)) m.dispose()
  }
}
