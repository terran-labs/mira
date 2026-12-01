/**
 * Draws deep-ocean benthic rock spires and coral formations (`buildBenthicLayout`) as
 * an 8x8 instanced patch grid with 2 opaque materials and smooth flared spire colliders.
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { qualityLevel } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, overHorizon } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import {
  BENTHIC_KIND, BENTHIC_KIND_COUNT, BENTHIC_STRIDE, buildBenthicLayout, type BenthicSpireCollider,
} from './benthic'

const PATCHES = 8
const QUALITY_DENSITY = [0, 0.35, 0.65, 0.85, 1.0, 1.0] as const

class ReefBuilder {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly col: number[] = []

  tube(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r0: number, r1: number, seg: number,
    c0: THREE.Color, c1: THREE.Color,
  ): this {
    const a = new THREE.Vector3(ax, ay, az)
    const b = new THREE.Vector3(bx, by, bz)
    const axis = b.clone().sub(a)
    const len = axis.length() || 1
    axis.normalize()
    const ref = Math.abs(axis.y) < 0.94 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
    const u = ref.clone().cross(axis).normalize()
    const v = axis.clone().cross(u).normalize()
    const slope = (r0 - r1) / len
    const dir = (i: number) => {
      const ang = (i / seg) * Math.PI * 2
      return u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(v, Math.sin(ang))
    }
    for (let i = 0; i < seg; i++) {
      const da = dir(i), db = dir(i + 1)
      const quad: [THREE.Vector3, number, THREE.Vector3, THREE.Color][] = [
        [a, r0, da, c0], [a, r0, db, c0], [b, r1, db, c1],
        [a, r0, da, c0], [b, r1, db, c1], [b, r1, da, c1],
      ]
      const tris = r1 <= 1e-4 ? quad.slice(0, 3) : quad
      for (const [o, r, d, cc] of tris) {
        this.pos.push(o.x + d.x * r, o.y + d.y * r, o.z + d.z * r)
        const nn = d.clone().addScaledVector(axis, slope).normalize()
        this.nor.push(nn.x, nn.y, nn.z)
        this.col.push(cc.r, cc.g, cc.b)
      }
    }
    return this
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    return g
  }
}

const C = (hex: number) => new THREE.Color(hex)

/** Tapered deep seafloor pinnacle rising ~10 m from a broad sloped base. */
function buildRockSpire(): THREE.BufferGeometry {
  const base = C(0x2a333c), mid = C(0x414c56), tip = C(0x5b6a72)
  return new ReefBuilder()
    .tube(0, -2.5, 0, 0.2, 4.5, 0.1, 3.0, 1.5, 6, base, mid)
    .tube(0.2, 4.5, 0.1, 0.4, 10.0, 0.2, 1.5, 0.12, 6, mid, tip)
    .tube(-1.2, -2.5, 0.8, -1.6, 3.8, 1.1, 1.4, 0.25, 5, base, mid)
    .build()
}

/** Cluster of rounded basalt outcrops embedded into the deep bed. */
function buildBoulderCluster(): THREE.BufferGeometry {
  const dark = C(0x262d34), light = C(0x49535d)
  return new ReefBuilder()
    .tube(0, -2.0, 0, 0.1, 2.6, 0, 2.4, 1.1, 6, dark, light)
    .tube(1.4, -2.0, 0.9, 1.5, 1.5, 1.0, 1.5, 0.5, 5, dark, light)
    .tube(-1.3, -2.0, -0.7, -1.5, 1.7, -0.8, 1.4, 0.6, 5, dark, dark)
    .build()
}

/** Tiered flat reef plate coral shelves. */
function buildTableCoral(): THREE.BufferGeometry {
  const stem = C(0x9a6d56), shelf = C(0xe87b64), rim = C(0xffb584)
  return new ReefBuilder()
    .tube(0, -1.2, 0, 0, 1.4, 0, 0.55, 0.45, 5, stem, shelf)
    .tube(0, 1.25, 0, 0, 1.65, 0, 1.85, 2.05, 7, shelf, rim)
    .tube(0.6, 1.6, 0.4, 0.65, 2.35, 0.45, 1.15, 1.35, 6, shelf, rim)
    .build()
}

/** Branching staghorn coral cluster. */
function buildStaghornCoral(): THREE.BufferGeometry {
  const root = C(0x885278), tip = C(0xf088aa)
  return new ReefBuilder()
    .tube(0, -1.0, 0, 0.05, 1.6, 0, 0.42, 0.22, 5, root, tip)
    .tube(0.05, 0.8, 0, 1.05, 2.4, 0.35, 0.26, 0.1, 4, root, tip)
    .tube(0.05, 0.9, 0, -0.95, 2.3, -0.4, 0.26, 0.1, 4, root, tip)
    .tube(0, 1.1, 0, -0.2, 2.7, 0.9, 0.24, 0.08, 4, root, tip)
    .build()
}

/** Tall clustered benthic tube sponge / sea whip tubes. */
function buildTubeCoral(): THREE.BufferGeometry {
  const base = C(0x2d6870), crest = C(0x52e0c8)
  return new ReefBuilder()
    .tube(0, -1.2, 0, 0.1, 2.8, 0.05, 0.36, 0.44, 5, base, crest)
    .tube(0.55, -1.2, 0.25, 0.85, 2.2, 0.35, 0.28, 0.34, 5, base, crest)
    .tube(-0.48, -1.2, 0.32, -0.75, 1.9, 0.5, 0.26, 0.32, 5, base, crest)
    .tube(0.1, -1.2, -0.55, 0.15, 2.0, -0.8, 0.26, 0.32, 5, base, crest)
    .build()
}

const GEOMETRY_BUILDERS: Record<number, () => THREE.BufferGeometry> = {
  [BENTHIC_KIND.rockSpire]: buildRockSpire,
  [BENTHIC_KIND.boulderCluster]: buildBoulderCluster,
  [BENTHIC_KIND.tableCoral]: buildTableCoral,
  [BENTHIC_KIND.staghornCoral]: buildStaghornCoral,
  [BENTHIC_KIND.tubeCoral]: buildTubeCoral,
}

export class BenthicReef implements System {
  private readonly group = new THREE.Group()
  private readonly rockMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.05 })
  private readonly coralMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide })
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private patches: { mesh: THREE.InstancedMesh; fullCount: number; isRock: boolean }[] = []
  private colliders: { collider: RAPIER.Collider; spire: BenthicSpireCollider; wx: number; wz: number }[] = []
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private activeQuality = -1
  private drawDistance = 260
  count = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'benthic-reef'
    applyCurve(this.rockMaterial)
    applyCurve(this.coralMaterial)
    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(80, Math.min(260, metres))
  }

  private geometryFor(kind: number): THREE.BufferGeometry {
    let g = this.geometries.get(kind)
    if (!g) {
      g = (GEOMETRY_BUILDERS[kind] ?? buildRockSpire)()
      this.geometries.set(kind, g)
    }
    return g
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
      const isRock = kindIdx === BENTHIC_KIND.rockSpire || kindIdx === BENTHIC_KIND.boulderCluster
      const mesh = new THREE.InstancedMesh(this.geometryFor(kindIdx), isRock ? this.rockMaterial : this.coralMaterial, list.length)
      const box = new THREE.Box3()
      list.forEach((i, slot) => {
        const x = inst[i * BENTHIC_STRIDE]
        const y = inst[i * BENTHIC_STRIDE + 1]
        const z = inst[i * BENTHIC_STRIDE + 2]
        const s = inst[i * BENTHIC_STRIDE + 3]
        const yaw = inst[i * BENTHIC_STRIDE + 4]
        const h = hash2(i, kindIdx, data.seed)
        q.setFromAxisAngle(up, yaw)
        const girth = s * (0.85 + 0.3 * ((h & 255) / 255))
        m.compose(p.set(x, y, z), q, sc.set(girth, s, girth))
        mesh.setMatrixAt(slot, m)
        const shade = 0.78 + 0.38 * (((h >>> 8) & 255) / 255)
        if (isRock) tint.setRGB(shade, shade, shade)
        else tint.setRGB(shade * (0.9 + 0.2 * (((h >>> 16) & 255) / 255)), shade, shade * (0.92 + 0.18 * (((h >>> 24) & 255) / 255)))
        mesh.setColorAt(slot, tint)
        box.expandByPoint(p.set(x, y, z))
      })
      box.expandByScalar(18)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingBox = box
      mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.name = isRock ? 'benthic-rock' : 'benthic-coral'
      this.patches.push({ mesh, fullCount: list.length, isRock })
      this.group.add(mesh)
    })

    // Smooth flared cones on hero rock spires so driving over them glances smoothly without snagging.
    for (const spire of layout.colliders) {
      const halfH = Math.max(1.5, spire.height * 0.45)
      const desc = RAPIER.ColliderDesc.cone(halfH, spire.radius * 0.92)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.6)
        .setTranslation(spire.x, spire.y + halfH - 1.0, spire.z)
      this.colliders.push({
        collider: this.world.createCollider(desc),
        spire,
        wx: spire.x,
        wz: spire.z,
      })
    }
    this.applyQuality(qLevel)
    this.update()
  }

  private applyQuality(qLevel: number): void {
    const data = this.sampler.data
    const kind = worldSeaKind.value as number
    this.activeQuality = qLevel
    if (data.settings.dry > 0 || kind !== 1 || !this.patches.length) {
      this.group.visible = false
      this.count = 0
      return
    }
    const density = QUALITY_DENSITY[qLevel]
    if (density <= 0) {
      this.group.visible = false
      // Keep full instance count while hidden so covered precompile still warms both materials.
      for (const p of this.patches) p.mesh.count = p.fullCount
      this.count = 0
      return
    }
    this.group.visible = true
    let total = 0
    for (const p of this.patches) {
      const active = Math.max(1, Math.round(p.fullCount * density))
      p.mesh.count = active
      total += active
    }
    this.count = total
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    let warmedRock = false
    let warmedCoral = false
    for (const p of this.patches) {
      if (p.isRock && !warmedRock) {
        warmedRock = true
        yield p.mesh
      } else if (!p.isRock && !warmedCoral) {
        warmedCoral = true
        yield p.mesh
      }
      if (warmedRock && warmedCoral) break
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  /** Sync hero rock spire colliders to tile images nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    const size = this.sampler.data.size
    for (const c of this.colliders) {
      if (!c.collider.isValid()) continue
      const wx = nearestImage(c.spire.x, px, size)
      const wz = nearestImage(c.spire.z, pz, size)
      if (wx === c.wx && wz === c.wz) continue
      c.wx = wx
      c.wz = wz
      const halfH = Math.max(1.5, c.spire.height * 0.45)
      c.collider.setTranslation({ x: wx, y: c.spire.y + halfH - 1.0, z: wz })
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
      p.visible = Math.sqrt(dx * dx + dy * dy + dz * dz) - s.radius < this.drawDistance &&
        !overHorizon(s.center.x + ox, s.center.z + oz, s.radius, s.center.y + s.radius)
    }
  }

  dispose(): void {
    this.clear()
    this.scene.remove(this.group)
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    this.rockMaterial.dispose()
    this.coralMaterial.dispose()
  }
}
