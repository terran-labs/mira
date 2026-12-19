/**
 * Sharp fractured dark basaltic float rocks and crater boulder fields on Mars (issue 486).
 *
 * 100% procedural instanced geometry and TSL material:
 *  - Two angular rock archetypes (fractured blocky basalt slab + wind-faceted ventifact ridge),
 *    sculpted with deterministic planar fracture cuts so edges catch low Martian sunlight cleanly.
 *  - Discrete fine/coarse spatial LOD blocks (`64 m` cells, `60 m` fine / `260 m` far cutoff),
 *    `freezeMatrix`, `markStaticCurveTree`, `applyCurve`, `skipInNormalsPrePass`, zero bitmaps,
 *    zero `DynamicDrawUsage`, and covered `precompileMeshes()` for zero late shader builds.
 *  - Dust-mantled warm iron-oxide ochre upper faces contrasting with fractured charcoal basalt
 *    lower/steep wind-scoured facets (`~0.92` matte dust vs `~0.58` basalt glint).
 *  - Solid Rapier static colliders and bot obstacle entries for large boulders (`solid === true`),
 *    strictly cleared when `terrain.marsRealism === 0` or on non-Mars worlds.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, cameraPosition, color, float, mix, normalView, normalWorld, positionView, positionWorld, smoothstep, vec2, vec3, wgslFn,
} from 'three/tsl'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import RAPIER from '@dimforge/rapier3d-compat'
import { effectiveSubsystemCeiling } from '../../core/captureLimits'
import type { System } from '../../core/Game'
import { nearestImage } from '../../../shared/wrap'
import { enableF16, fastNoise3, useShaderF16 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { params } from '../../../shared/params'
import { terrainMarsRealism } from '../../../shared/previewParams'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import {
  LOOK_MARS, MARS_BASALT_ROUGHNESS, MARS_COLORS, MARS_DUST_ROUGHNESS, marsRealismActive,
} from './marsRegolith'
import { MARS_ROCK_SKIRT_DEPTH, type MarsRock, plantMarsRocks } from './marsRockLayout'
import type { HeightSampler } from './sampler'
import type { TerrainStaticObstacle } from '../Terrain'
import { isGlacialBasin } from './sierraBasin'
import { buildSierraErraticGeometry, createSierraErraticMaterial, plantSierraErratics } from './sierraErratics'
import { SierraShoreStones } from './SierraShoreStones'
import { plantSierraShoreStones } from './sierraShoreStoneLayout'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const ROCK_BLOCK = 64
const INV_ROCK_BLOCK = 1 / ROCK_BLOCK
const ROCK_NEAR = 60
const ROCK_FAR = 260
const ROCK_NEAR_SQ = ROCK_NEAR * ROCK_NEAR
const ROCK_FAR_SQ = ROCK_FAR * ROCK_FAR

const marsLinH = (hex: number): string => {
  const c = new THREE.Color(hex)
  return `vec3<f16>(${c.r.toFixed(5)}h, ${c.g.toFixed(5)}h, ${c.b.toFixed(5)}h)`
}

const marsRockSurfaceF16 = wgslFn(`
fn marsRockSurfaceF16(broad : f32, micro : f32, ny : f32) -> vec4<f32> {
  let b = f16(broad);
  let m = f16(micro);
  let darkBasalt = mix(${marsLinH(0x2e2523)}, ${marsLinH(0x57463e)}, b * 0.65h + m * 0.35h);
  let dustMask = smoothstep(0.24h, 0.72h, f16(ny) + (b - 0.5h) * 0.30h + (m - 0.5h) * 0.16h);
  let ochreDust = mix(${marsLinH(0x9a5430)}, ${marsLinH(MARS_COLORS.ochreCrest)}, b * 0.55h + 0.25h);
  let col = mix(darkBasalt, ochreDust, dustMask * 0.84h);
  let rough = clamp(mix(${MARS_BASALT_ROUGHNESS.toFixed(4)}h + (m - 0.5h) * 0.14h, ${MARS_DUST_ROUGHNESS.toFixed(4)}h, dustMask * 0.85h), 0.52h, 0.96h);
  return vec4<f32>(vec3<f32>(col), f32(rough));
}
`)

interface FracturePlane {
  nx: number
  ny: number
  nz: number
  d: number
}

function makePlanes(raw: readonly [number, number, number, number][]): FracturePlane[] {
  return raw.map(([x, y, z, d]) => {
    const inv = 1 / Math.hypot(x, y, z)
    return { nx: x * inv, ny: y * inv, nz: z * inv, d }
  })
}

/**
 * Deterministic planar fracture cuts for the two Martian basalt archetypes:
 *  - 0: blocky angular fractured basalt slab (flat top cleavage + steep angular sides)
 *  - 1: wind-faceted ventifact ridge (sharp keel crest + bevelled wind-scoured facets)
 */
const SLAB_PLANES = makePlanes([
  [0.14, 0.96, -0.18, 0.78],
  [-0.22, 0.85, 0.32, 0.82],
  [0.88, 0.28, 0.26, 0.82],
  [-0.84, 0.34, -0.30, 0.80],
  [0.24, 0.30, 0.90, 0.78],
  [-0.28, 0.25, -0.88, 0.82],
  [0.62, 0.56, -0.52, 0.86],
  [-0.58, 0.52, 0.56, 0.84],
])

const VENTIFACT_PLANES = makePlanes([
  [0.48, 0.82, 0.12, 0.74],
  [-0.52, 0.78, -0.18, 0.72],
  [0.18, 0.72, 0.66, 0.78],
  [-0.14, 0.68, -0.70, 0.76],
  [0.92, 0.16, -0.28, 0.84],
  [-0.90, 0.18, 0.32, 0.80],
  [0.32, 0.22, 0.88, 0.82],
  [-0.36, 0.24, -0.86, 0.80],
])

/**
 * Build an angular wind-faceted Martian basalt polyhedron with welded smooth vertex normals
 * (`mergeVertices`, obeying `docs/ART-STYLE.md` zero-flat-facet rule). Deterministic planar
 * fracture cuts with tight bevel transitions carve flat cleavage faces and sharp wind-scoured
 * ventifact ridges without low-poly triangle facets, and a buried base skirt (`-0.55`) prevents
 * any underside gap on talus slopes.
 */
export function buildMarsRockGeometry(variant: 0 | 1, detail: 1 | 3): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  const g = mergeVertices(raw, 1e-4)
  raw.dispose()

  const planes = variant === 0 ? SLAB_PLANES : VENTIFACT_PLANES
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i)
    let y = pos.getY(i)
    let z = pos.getZ(i)
    // Multi-frequency weathered rock asymmetry before fracture plane cuts.
    const asym = 1
      + 0.13 * Math.sin(x * 2.7 + z * 1.9 + variant * 1.3)
      + 0.09 * Math.cos(y * 3.2 - x * 2.1 + variant * 2.4)
      + 0.04 * Math.sin(x * 5.3 - y * 4.7 + z * 3.9)
    x *= asym
    y *= asym
    z *= asym

    // Smooth-bevelled planar fracture half-space cuts: flat faces with crisp weathered edges.
    for (let k = 0; k < planes.length; k++) {
      const pl = planes[k]
      const over = x * pl.nx + y * pl.ny + z * pl.nz - pl.d
      if (over > -0.06) {
        // Soft-plus bevel across [-0.06, +inf): smooth derivative across the edge, crisp planar face beyond.
        const u = over + 0.06
        const push = over > 0.06 ? over : (u * u) / 0.24
        x -= pl.nx * push
        y -= pl.ny * push
        z -= pl.nz * push
      }
    }

    // Extend a broad seated base skirt below y = 0 so slopes never reveal an underside gap.
    if (y < 0) {
      y = Math.max(-MARS_ROCK_SKIRT_DEPTH, y * 0.62)
      x *= 1.08
      z *= 1.08
    } else {
      y = y * 1.05
    }
    pos.setXYZ(i, x, y, z)
  }

  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

const STREAM_ACTIVATE_R = 160
const STREAM_PRUNE_R = 200
const STREAM_STEP = 6
const MOVER_ACTIVATE_R = 90
const MOVER_PRUNE_R = 120
const MOVER_POLL_TICKS = 15

interface RockBlock {
  group: THREE.Group
  fine: THREE.InstancedMesh[]
  coarse: THREE.InstancedMesh[]
  x: number
  z: number
  footprint?: { minX: number; maxX: number; minZ: number; maxZ: number }
}

interface PlacedRockCollider {
  collider: RAPIER.Collider
  x: number
  y: number
  z: number
  wx: number
  wz: number
}

interface SolidRockSpec {
  x: number
  y: number
  z: number
  hx: number
  hy: number
  hz: number
  qx: number
  qy: number
  qz: number
  qw: number
  hull?: Float32Array
  collider: RAPIER.Collider | null
  wx: number
  wz: number
}

export class MarsRocks implements System {
  readonly group = new THREE.Group()
  private readonly fineGeos: [THREE.BufferGeometry, THREE.BufferGeometry]
  private readonly coarseGeos: [THREE.BufferGeometry, THREE.BufferGeometry]
  private readonly material: THREE.MeshStandardNodeMaterial
  private erratics?: {
    fine: [THREE.BufferGeometry, THREE.BufferGeometry]
    coarse: [THREE.BufferGeometry, THREE.BufferGeometry]
    material: THREE.MeshStandardNodeMaterial
  }
  private blocks: RockBlock[] = []
  /** The Alpine lake's shore granite (issue 762), built on the first glacial basin. */
  shoreStones?: SierraShoreStones
  private colliders: PlacedRockCollider[] = []
  private solidSpecs: SolidRockSpec[] = []
  private solidObstaclesList: TerrainStaticObstacle[] = []
  private size = 0
  private drawDistSq = ROCK_FAR_SQ
  private lastCamX = NaN
  private lastCamZ = NaN
  private syncX = NaN
  private syncZ = NaN
  private moverSyncTick = 0
  private lastMoverCount = 0
  private moverCoords = new Float64Array(0)
  private readonly syncPos = { x: 0, y: 0, z: 0 }
  private readonly rotEuler = new THREE.Euler()
  private readonly rotQuat = new THREE.Quaternion()
  private readonly unsubscribe: () => void
  private lastActive = false
  /** Total Mars rocks planted for the current world (0 on non-Mars or when preview is off). */
  planted = 0
  /** Total solid physics boulders active for the current world. */
  solidPlanted = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly streamColliders = false,
  ) {
    this.group.name = 'mars-basalt-rocks'
    freezeMatrix(this.group)
    this.scene.add(this.group)

    this.fineGeos = [buildMarsRockGeometry(0, 3), buildMarsRockGeometry(1, 3)]
    this.coarseGeos = [buildMarsRockGeometry(0, 1), buildMarsRockGeometry(1, 1)]
    this.material = this.createMaterial()

    this.rebuild()
    this.unsubscribe = params.onChange((id) => {
      if (id === terrainMarsRealism.def.id && !isGlacialBasin(this.sampler.data)) this.rebuild()
    })
  }

  private createMaterial(): THREE.MeshStandardNodeMaterial {
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0.04 })
    mat.name = 'Mars basalt float rocks'
    if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
    useAdaptiveRoughEnvironment(mat, 0.84)
    const p = positionWorld as N
    const nW = normalWorld as N
    const camDist = p.sub(cameraPosition).length().toVarying('vMarsRockDist')

    // Broad dark-basalt mineral variation + close vesicular pitting (skipped past 75 m).
    const broad = (fastNoise3(p.mul(0.85)) as N).mul(0.5).add(0.5).toVar()
    const micro = Fn(() => {
      const m = float(0.5).toVar()
      If(camDist.lessThan(75), () => {
        const raw = (fastNoise3(p.mul(5.2).add(7.3)) as N).mul(0.5).add(0.5)
        const fade = float(1).sub(smoothstep(float(35), float(75), camDist))
        m.assign(mix(float(0.5), raw, fade))
      })
      return m
    })().toVar()

    // Fractured dark charcoal-brown basalt on wind-scoured steep & lower facets (warm iron patina, never pure black).
    // Iron-oxide ochre dust mantle accumulated on upward-facing facets (`normalWorld.y > 0.26`).
    // Dust-mantled tops stay matte (~0.92); fractured wind-scoured basalt sides glint crisply (~0.58).
    const surf = Fn((_: unknown[], builder: N) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return marsRockSurfaceF16({ broad, micro, ny: nW.y })
      }
      const darkBasalt = mix(
        color(0x2e2523),
        color(0x57463e),
        broad.mul(0.65).add(micro.mul(0.35)),
      )
      const dustMask = smoothstep(float(0.24), float(0.72), nW.y.add(broad.sub(0.5).mul(0.30)).add(micro.sub(0.5).mul(0.16))).toVar()
      const ochreDust = mix(color(0x9a5430), color(MARS_COLORS.ochreCrest), broad.mul(0.55).add(0.25))
      const c = mix(darkBasalt, ochreDust, dustMask.mul(0.84))
      const r = mix(
        float(MARS_BASALT_ROUGHNESS).add(micro.sub(0.5).mul(0.14)),
        float(MARS_DUST_ROUGHNESS),
        dustMask.mul(0.85),
      ).clamp(0.52, 0.96)
      return (c as N).xyz.toVec4(r)
    })().toVar()
    const col = surf.xyz
    const rough = surf.w

    // Close-up basalt fracture & vesicular pitting bump normal (fades cleanly by 55 m).
    const bumpH = Fn(() => {
      const h = float(0).toVar()
      If(camDist.lessThan(55), () => {
        const fade = float(1).sub(smoothstep(float(18), float(55), camDist))
        h.assign(micro.sub(0.5).mul(0.065).add(broad.sub(0.5).mul(0.045)).mul(fade))
      })
      return h
    })().toVar()
    const dH = vec2(bumpH.dFdx(), bumpH.dFdy()).toVar()
    const sx = (positionView as N).dFdx().toVar()
    const sy = (positionView as N).dFdy().toVar()
    const nView = (normalView as N).toVar()
    const perturbedNormal = Fn(() => {
      const out = vec3(nView).toVar()
      If(dH.x.abs().add(dH.y.abs()).greaterThan(1e-6), () => {
        const r1 = sy.cross(nView).toVar()
        const r2 = nView.cross(sx)
        const det = sx.dot(r1).toVar()
        const grad = det.sign().mul(r1.mul(dH.x).add(r2.mul(dH.y)))
        out.assign(det.abs().mul(nView).sub(grad).normalize())
      })
      return out
    })()

    mat.colorNode = skipInNormalsPrePass(col, vec3(0.5))
    mat.roughnessNode = skipInNormalsPrePass(rough, float(1))
    mat.normalNode = perturbedNormal
    applyCurve(mat)
    return mat
  }

  /** Large solid rocks for bot navigation and obstacle avoidance. */
  obstacles(): readonly TerrainStaticObstacle[] {
    return this.solidObstaclesList
  }

  /** Whether the current world uses the rock scatter. */
  get active(): boolean {
    return this.lastActive
  }

  setDrawDistance(distance: number): void {
    const far = Math.min(effectiveSubsystemCeiling(ROCK_FAR), Math.max(ROCK_NEAR + 20, distance))
    this.drawDistSq = far * far
    this.lastCamX = NaN
    this.shoreStones?.setDrawDistance(far)
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    this.size = data.size
    this.lastCamX = NaN
    this.lastCamZ = NaN

    const sierra = isGlacialBasin(data)
    const active = sierra || marsRealismActive(data.settings.look, terrainMarsRealism.value)
    this.lastActive = active
    this.group.name = sierra ? 'sierra-glacial-erratics' : 'mars-basalt-rocks'
    if (!active || (!sierra && Math.round(data.settings.look) !== LOOK_MARS)) return

    const rocks = sierra ? plantSierraErratics(data, this.sampler) : plantMarsRocks(data, this.sampler)
    this.planted = rocks.length
    if (sierra) {
      const stones = plantSierraShoreStones(data, this.sampler, rocks)
      if (stones.length) {
        if (!this.shoreStones) {
          this.shoreStones = new SierraShoreStones(this.group)
          this.shoreStones.setDrawDistance(Math.sqrt(this.drawDistSq))
        }
        this.shoreStones.rebuild(stones, data.size)
        for (const stone of stones) {
          if (!stone.solid) continue
          this.addSolidCollider({ ...stone, variant: 0, footMinY: stone.y }, this.shoreStones.colliderShape(stone.form))
          this.solidObstaclesList.push({ x: stone.x, z: stone.z, radius: stone.radius + 0.3, topY: stone.y + stone.sy * 0.9 })
          this.solidPlanted++
        }
      }
    }
    if (!rocks.length) return
    if (sierra) {
      this.erratics = {
        fine: [buildSierraErraticGeometry(0, 3), buildSierraErraticGeometry(1, 3)],
        coarse: [buildSierraErraticGeometry(0, 1), buildSierraErraticGeometry(1, 1)],
        material: createSierraErraticMaterial(),
      }
    }
    const fineGeos = this.erratics?.fine ?? this.fineGeos
    const coarseGeos = this.erratics?.coarse ?? this.coarseGeos
    const material = this.erratics?.material ?? this.material

    const byBlock = new Map<number, { bx: number; bz: number; v0: MarsRock[]; v1: MarsRock[] }>()
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i]
      const bx = Math.floor(r.x * INV_ROCK_BLOCK)
      const bz = Math.floor(r.z * INV_ROCK_BLOCK)
      const key = (bx + 32768) * 65536 + (bz + 32768)
      let bucket = byBlock.get(key)
      if (!bucket) { bucket = { bx, bz, v0: [], v1: [] }; byBlock.set(key, bucket) }
      if (r.variant === 0) bucket.v0.push(r)
      else bucket.v1.push(r)

      if (r.solid) {
        this.addSolidCollider(r, sierra ? coarseGeos[r.variant] : undefined)
        this.solidObstaclesList.push({ x: r.x, z: r.z, radius: r.radius + 0.45, topY: r.y + r.sy * 1.1 })
        this.solidPlanted++
      }
    }

    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const v = new THREE.Vector3()
    const sc = new THREE.Vector3()

    for (const { bx, bz, v0, v1 } of byBlock.values()) {
      const cx = (bx + 0.5) * ROCK_BLOCK
      const cz = (bz + 0.5) * ROCK_BLOCK
      const group = new THREE.Group()
      group.position.set(cx, 0, cz)
      const fineList: THREE.InstancedMesh[] = []
      const coarseList: THREE.InstancedMesh[] = []
      const footprint = sierra ? { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity } : undefined

      const variants: readonly [0 | 1, MarsRock[]][] = [[0, v0], [1, v1]]
      for (const [vi, list] of variants) {
        if (!list.length) continue
        const fine = new THREE.InstancedMesh(fineGeos[vi], material, list.length)
        let low = Infinity
        let high = -Infinity
        for (let i = 0; i < list.length; i++) {
          const r = list[i]
          e.set(r.pitch, r.yaw, r.roll, 'YXZ')
          q.setFromEuler(e)
          m.compose(v.set(r.x - cx, r.y, r.z - cz), q, sc.set(r.sx, r.sy, r.sz))
          fine.setMatrixAt(i, m)
          if (footprint) {
            footprint.minX = Math.min(footprint.minX, r.x - cx - r.radius)
            footprint.maxX = Math.max(footprint.maxX, r.x - cx + r.radius)
            footprint.minZ = Math.min(footprint.minZ, r.z - cz - r.radius)
            footprint.maxZ = Math.max(footprint.maxZ, r.z - cz + r.radius)
          }
          if (r.y < low) low = r.y
          if (r.y + r.sy > high) high = r.y + r.sy
        }
        fine.instanceMatrix.needsUpdate = true
        const coarse = new THREE.InstancedMesh(coarseGeos[vi], material, list.length)
        coarse.instanceMatrix = fine.instanceMatrix

        const halfR = ROCK_BLOCK * 0.78
        const halfH = (high - low) * 0.5 + 3
        const sphere = new THREE.Sphere(new THREE.Vector3(0, (low + high) * 0.5, 0), Math.hypot(halfR, halfH))
        for (const mesh of [fine, coarse]) {
          if (sierra) mesh.computeBoundingSphere()
          else mesh.boundingSphere = sphere
          mesh.castShadow = mesh === fine
          mesh.receiveShadow = true
          mesh.visible = false
          freezeMatrix(mesh)
          group.add(mesh)
        }
        fineList.push(fine)
        coarseList.push(coarse)
      }

      freezeMatrix(group)
      this.group.add(group)
      this.blocks.push({ group, fine: fineList, coarse: coarseList, x: cx, z: cz, footprint })
    }
    markStaticCurveTree(this.group)
  }

  private addSolidCollider(r: MarsRock, shape?: THREE.BufferGeometry): void {
    const hx = Math.max(0.35, r.sx * 0.68)
    const hy = Math.max(0.32, r.sy * 0.62)
    const hz = Math.max(0.35, r.sz * 0.68)
    const cy = shape ? r.y : r.y + hy * 0.72
    let hull: Float32Array | undefined
    if (shape) {
      const points = shape.getAttribute('position')
      hull = new Float32Array(points.count * 3)
      for (let i = 0; i < points.count; i++) {
        hull[i * 3] = points.getX(i) * r.sx
        hull[i * 3 + 1] = points.getY(i) * r.sy
        hull[i * 3 + 2] = points.getZ(i) * r.sz
      }
    }
    this.rotEuler.set(r.pitch, r.yaw, r.roll, 'YXZ')
    const q = this.rotQuat.setFromEuler(this.rotEuler)
    if (this.streamColliders) {
      this.solidSpecs.push({
        x: r.x, y: cy, z: r.z,
        hx, hy, hz,
        qx: q.x, qy: q.y, qz: q.z, qw: q.w,
        hull,
        collider: null, wx: NaN, wz: NaN,
      })
      return
    }
    const desc = ((hull && RAPIER.ColliderDesc.convexHull(hull)) ?? RAPIER.ColliderDesc.cuboid(hx, hy, hz))
      .setTranslation(r.x, cy, r.z)
      .setFriction(0.85)
      .setRestitution(0.15)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
    const collider = this.world.createCollider(desc)
    this.colliders.push({ collider, x: r.x, y: cy, z: r.z, wx: r.x, wz: r.z })
  }

  private createSpecCollider(s: SolidRockSpec, wx: number, wz: number): RAPIER.Collider {
    const desc = ((s.hull && RAPIER.ColliderDesc.convexHull(s.hull)) ?? RAPIER.ColliderDesc.cuboid(s.hx, s.hy, s.hz))
      .setTranslation(wx, s.y, wz)
      .setFriction(0.85)
      .setRestitution(0.15)
      .setRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw })
    return this.world.createCollider(desc)
  }

  /** Shift and stream solid boulder colliders around the player and movers (`keepSeam()`). */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!this.streamColliders) {
      if (!this.colliders.length || (Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)) return
      this.syncX = px
      this.syncZ = pz
      const size = this.size
      const pos = this.syncPos
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i]
        const wx = nearestImage(c.x, px, size)
        const wz = nearestImage(c.z, pz, size)
        if (wx === c.wx && wz === c.wz) continue
        c.wx = wx
        c.wz = wz
        if (c.collider.isValid()) {
          pos.x = wx
          pos.y = c.y
          pos.z = wz
          c.collider.setTranslation(pos)
        }
      }
      return
    }

    if (!this.solidSpecs.length) return
    const moved = !(Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)
    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }

    let activeMovers = 0
    if (movers && moverCount > 0) {
      if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
      for (let i = 0; i < moverCount; i++) {
        const m = movers[i]
        if (!m.isValid()) continue
        const t = m.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }

    const size = this.size
    const pos = this.syncPos
    const actSq = STREAM_ACTIVATE_R * STREAM_ACTIVATE_R
    const pruneSq = STREAM_PRUNE_R * STREAM_PRUNE_R
    const moverActSq = MOVER_ACTIVATE_R * MOVER_ACTIVATE_R
    const moverPruneSq = MOVER_PRUNE_R * MOVER_PRUNE_R
    const coords = this.moverCoords
    let dirty = false

    for (let i = 0; i < this.solidSpecs.length; i++) {
      const s = this.solidSpecs[i]
      const wx = nearestImage(s.x, px, size)
      const wz = nearestImage(s.z, pz, size)
      const pdx = wx - px
      const pdz = wz - pz
      const pd2 = pdx * pdx + pdz * pdz
      let tx = wx
      let tz = wz
      let keep = false

      if (s.collider !== null) {
        if (pd2 <= pruneSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2]
            const mz = coords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size)
            const mwz = nearestImage(s.z, mz, size)
            const mdx = mwx - mx
            const mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= moverPruneSq) {
              tx = mwx
              tz = mwz
              keep = true
              break
            }
          }
        }
        if (!keep) {
          if (s.collider.isValid()) this.world.removeCollider(s.collider, true)
          s.collider = null
          s.wx = NaN
          s.wz = NaN
          dirty = true
        } else if (tx !== s.wx || tz !== s.wz) {
          s.wx = tx
          s.wz = tz
          if (s.collider.isValid()) {
            pos.x = tx
            pos.y = s.y
            pos.z = tz
            s.collider.setTranslation(pos)
          }
        }
      } else {
        if (pd2 <= actSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2]
            const mz = coords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size)
            const mwz = nearestImage(s.z, mz, size)
            const mdx = mwx - mx
            const mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= moverActSq) {
              tx = mwx
              tz = mwz
              keep = true
              break
            }
          }
        }
        if (keep) {
          s.collider = this.createSpecCollider(s, tx, tz)
          s.wx = tx
          s.wz = tz
          dirty = true
        }
      }
    }

    if (dirty) {
      this.colliders.length = 0
      for (let i = 0; i < this.solidSpecs.length; i++) {
        const s = this.solidSpecs[i]
        if (s.collider !== null) {
          this.colliders.push({ collider: s.collider, x: s.x, y: s.y, z: s.z, wx: s.wx, wz: s.wz })
        }
      }
    }
  }

  /** One mesh of each archetype/detail for covered warmup so zero late GPU builds occur in play. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.shoreStones) yield* this.shoreStones.precompileMeshes()
    const first = this.blocks[0]
    if (!first) return
    for (const m of first.fine) yield m
    for (const m of first.coarse) yield m
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(): void {
    const camX = this.camera.position.x
    const camZ = this.camera.position.z
    this.shoreStones?.update(camX, camZ)
    if (!this.blocks.length) return
    if (camX === this.lastCamX && camZ === this.lastCamZ) return
    this.lastCamX = camX
    this.lastCamZ = camZ

    const size = this.size
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0
    const farSq = this.drawDistSq

    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      let dx = b.x - camX
      let x = b.x
      if (size > 0 && (dx > half || dx < -half)) {
        dx -= Math.round(dx * invSize) * size
        x = camX + dx
      }
      let dz = b.z - camZ
      let z = b.z
      if (size > 0 && (dz > half || dz < -half)) {
        dz -= Math.round(dz * invSize) * size
        z = camZ + dz
      }
      if (b.footprint) {
        // A shoreline rock at the near edge of its block should still cast a close shadow.
        const bounds = b.footprint
        dx = Math.max(dx + bounds.minX, -dx - bounds.maxX, 0)
        dz = Math.max(dz + bounds.minZ, -dz - bounds.maxZ, 0)
      }
      const d2 = dx * dx + dz * dz
      const showFine = d2 < ROCK_NEAR_SQ
      const showCoarse = !showFine && d2 < farSq
      for (let k = 0; k < b.fine.length; k++) {
        if (b.fine[k].visible !== showFine) b.fine[k].visible = showFine
      }
      for (let k = 0; k < b.coarse.length; k++) {
        if (b.coarse[k].visible !== showCoarse) b.coarse[k].visible = showCoarse
      }
      if (showFine || showCoarse) {
        if (b.group.position.x !== x || b.group.position.z !== z) {
          b.group.position.set(x, 0, z)
          b.group.updateMatrix()
          b.group.updateMatrixWorld()
        }
      }
    }
  }

  private clear(): void {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i].collider
      if (c.isValid()) this.world.removeCollider(c, true)
    }
    this.colliders = []
    this.solidSpecs = []
    this.syncX = NaN
    this.syncZ = NaN
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    this.solidObstaclesList = []
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      this.group.remove(b.group)
      for (const m of b.fine) m.dispose()
      for (const m of b.coarse) m.dispose()
    }
    this.blocks = []
    this.shoreStones?.clear()
    if (this.erratics) {
      for (const geometry of this.erratics.fine) geometry.dispose()
      for (const geometry of this.erratics.coarse) geometry.dispose()
      this.erratics.material.dispose()
      this.erratics = undefined
    }
    this.planted = 0
    this.solidPlanted = 0
  }

  dispose(): void {
    this.unsubscribe()
    this.clear()
    this.shoreStones?.dispose()
    for (const g of this.fineGeos) g.dispose()
    for (const g of this.coarseGeos) g.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
