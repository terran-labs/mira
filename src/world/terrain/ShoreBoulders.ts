/**
 * Draws biome shoreline granite boulders, wading stones in the shallows, and dark wet cobble
 * aprons planted by `shoreBoulderLayout.ts` (issue 762).
 *
 * Smooth welded shapes, instanced per 96 m block of ground: boulders (fine within near reach,
 * coarse to mid distance, far beyond) and cobbles (fine within 28 m, coarse to 90 m, nothing
 * beyond). Discrete levels of detail, switched per block; nothing is built in play.
 * Which stones draw is an instance count: each block's stones are sorted by rank and draw while
 * their rank is at or under the quality preset's shore-stone share, so a stone a level
 * leaves out costs nothing and a change of level builds nothing. Solid stones have rank 0 and
 * draw at every level, so what a vehicle hits is always seen.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cameraViewMatrix, color, float, max, mix, normalView, normalWorld, positionView, positionWorld, smoothstep as nodeSmoothstep, vec3, vec4 } from 'three/tsl'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { terrainSierraShoreNear, terrainSierraShoreStones } from '../../../shared/previewParams'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { perlin, smoothstep } from './noise'
import { ensureTerrainPbrPackLoaded, onPbrRocksReady, onTerrainPbrStateChange, pbrPackVersion, pbrRocksActive, pbrShoreBoulderSurface } from './pbrTerrainPacks'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import type { ShoreBoulder, ShoreForm } from './shoreBoulderLayout'

export const SHORE_BLOCK = 96
export const SHORE_BOULDER_NEAR = 60
export const SHORE_COBBLE_NEAR = 28
export const SHORE_COBBLE_FAR = 90
/** Icosphere subdivisions for each mesh: boulder fine and coarse, cobble fine and coarse. */
export const SHORE_DETAIL = { boulderFine: 3, boulderCoarse: 1, boulderFar: 0, cobbleFine: 1, cobbleCoarse: 0 } as const
/**
 * Beyond this a boulder draws its far form, where 20 triangles read the same as 80: further out
 * at levels that draw fine boulders further (`terrain.sierraShoreNear`), 50 m at phone Minimal.
 */
export const shoreBoulderMid = (near: number) => 50 + 1.5 * near

/** Triangles in an icosphere of this detail (three.js IcosahedronGeometry). */
export const icosphereTriangles = (detail: number) => 20 * (detail + 1) ** 2

export function shoreShareNow(): number {
  const value = Number(terrainSierraShoreStones.value)
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1))
}

/** Metres within which a boulder uses its fine form, for the current level. */
export function shoreNearNow(): number {
  const value = Number(terrainSierraShoreNear.value)
  return Math.max(0, Math.min(200, Number.isFinite(value) ? value : SHORE_BOULDER_NEAR))
}

/** How many of these ascending ranks are at or under the share. */
export function shoreDrawCount(ranks: Float32Array, share: number): number {
  let lo = 0, hi = ranks.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ranks[mid] <= share) lo = mid + 1; else hi = mid }
  return lo
}

/** Boulder forms: 0 monumental whaleback, 1 layered slab, 2 jointed block, 3 split boulder. */
export const SHORE_FORMS = 4

/** Smooth planar granite cleavage trim: eases vertices beyond `planeDist` without sharp low-poly creases. */
function easePlaneCut(px: number, py: number, pz: number, nx: number, ny: number, nz: number, planeDist: number, knee: number): [number, number, number, number] {
  const over = px * nx + py * ny + pz * nz - planeDist
  if (over <= 0) return [px, py, pz, 0]
  const cut = (over * over) / (over + knee)
  return [px - nx * cut, py - ny * cut, pz - nz * cut, cut]
}

/**
 * Sculptural glacially weathered granite stone: a welded icosphere shaped with broad eased
 * cleavage planes, asymmetric granite shoulders, multi-octave organic contours and a heavy
 * grounded base skirt with per-vertex contact AO (`aStoneAo`). Every form stays smoothly welded
 * (never flat-faceted, docs/ART-STYLE.md) with identical vertex/triangle counts per detail.
 */
export function buildShoreStoneGeometry(detail: number, kind: 0 | 1, form: ShoreForm = 0): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  raw.deleteAttribute('normal')
  const geometry = mergeVertices(raw, 1e-4)
  raw.dispose()
  const p = geometry.getAttribute('position')
  const ao = new Float32Array(p.count)
  const seed = kind === 0 ? 7623 + 17 * form : 7629
  // Gentle glacial dome rounding per form: weathered rounded granite shoulders, never boxy blocks.
  const ease = [0.13, 0.17, 0.20, 0.15][form]
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i)
    let y = p.getY(i)
    // Broad glacial dome easing: rounded granite crown without flat table clipping.
    if (kind === 0 && form === 1 && y > 0) y = Math.pow(y, 0.86) * 0.96
    const loaf = 1 + ease * (1 / Math.max(Math.abs(x), Math.abs(y), Math.abs(z), 0.62) - 1)
    const lump = 1 + 0.13 * perlin(x * 1.15 + y * 0.65 + 3.1, z * 1.15 - y * 0.55, seed)
      + (kind === 0 ? 0.055 * perlin(x * 2.55 - z * 0.9, z * 2.45 + y * 1.6, seed + 1) : 0)
    // A split boulder carries a softly weathered glacial fissure across its upper shoulder.
    const cleftDepth = kind === 0 && form === 3
      ? Math.exp(-(((x + 0.16 * z) / 0.26) ** 2)) * smoothstep(-0.04, 0.72, y)
      : 0
    const cleft = 1 - 0.19 * cleftDepth
    const r = loaf * lump * cleft
    // Grounded heavy base: keep lower flanks full down into the waterline, tucking only the buried bottom.
    const buried = 1 - smoothstep(-0.55, -0.08, y)
    const tuck = 1 - 0.08 * buried
    let px = x * r * tuck
    let py = (y < 0 ? y * 0.68 : y * 0.94) * r
    let pz = z * r * tuck
    let seamDark = cleftDepth * 0.36
    if (kind === 0) {
      // Softly eased glacial weathering shoulders (large knees prevent flat concrete faces or sharp edges).
      if (form === 0) {
        // Monumental weathered granite dome: sweeping rounded crown and broad lakeward flank.
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.48, 0.76, 0.44, 0.88, 0.44)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.62, 0.56, -0.55, 0.90, 0.46)
      } else if (form === 1) {
        // Low whaleback granite shoulder: softly tilted rounded crest.
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.18, 0.95, -0.24, 0.84, 0.42)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.72, 0.42, 0.55, 0.90, 0.44)
      } else if (form === 2) {
        // Rounded glacial boulder with subtle weathered shoulders (zero boxy corners).
        let c1 = 0, c2 = 0
        ;[px, py, pz, c1] = easePlaneCut(px, py, pz, 0.64, 0.62, 0.45, 0.86, 0.40)
        ;[px, py, pz, c2] = easePlaneCut(px, py, pz, -0.60, 0.52, 0.61, 0.88, 0.42)
        seamDark += Math.min(0.18, (c1 + c2) * 0.25)
      } else {
        // Split weathered dome: twin rounded shoulders flanking the central groove.
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.58, 0.68, -0.45, 0.88, 0.42)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.56, 0.66, 0.50, 0.88, 0.42)
      }
      // Keep horizontal footprint strictly within SHORE_STONE_REACH so layout spacing and colliders match.
      const reach = Math.hypot(px, pz)
      if (reach > 1.10) {
        const inv = 1.10 / reach
        px *= inv
        pz *= inv
      }
    }
    p.setXYZ(i, px, py, pz)
    // Per-vertex grounding AO: 0 at the buried/bottom skirt, rising smoothly to 1 on upper sunlit granite.
    const baseAo = smoothstep(kind === 0 ? -0.24 : -0.20, kind === 0 ? 0.36 : 0.28, py)
    ao[i] = Math.max(0, Math.min(1, baseAo * (1 - seamDark)))
  }
  geometry.setAttribute('aStoneAo', new THREE.Float32BufferAttribute(ao, 1))
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * Dedicated weathered Sierra shore granite material (#762): cool silver-grey sunlit granite with
 * broad warm/cool variation, weathered cleavage fissures, strong boulder-to-ground contact AO
 * darkening and a dark glossy wet waterline rim. Shares the 1-binding 8-layer Alpine KTX2 PBR
 * array (Layers 0/1/4/5) with zero extra downloads or VRAM, and falls back live to procedural
 * shading when `?pbrRocks=0` or if pack loading fails.
 */
export function createShoreBoulderMaterial(): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.89 })
  material.name = 'Shore granite boulders'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.89)

  const p = positionWorld
  const ny = normalWorld.y
  const stoneAo = attribute('aStoneAo', 'float')
  // Per-instance settled lake elevation (0 on sea-level rev-1 basins; true `body.elevation` on elevated multi-lake rev >= 2).
  const stoneWaterY = attribute('aStoneWaterY', 'float')
  const pRel = vec3(p.x, p.y.sub(stoneWaterY), p.z)
  const distance = cameraPosition.distance(p).toVarying('vShoreBoulderDistance')
  const near = float(1).sub(nodeSmoothstep(12, 58, distance))

  // Macro warm-vs-cool granite variation across neighbouring boulders (silver-grey to weathered taupe-grey).
  const macroShift = fastNoise3(p.mul(0.19)).mul(0.5).add(0.5)
  const patches = fastNoise3(p.mul(1.22)).mul(0.5).add(0.5)
  // Anisotropic vertical rain-wash striations + oblique granite fracture crevices.
  const striation = nodeSmoothstep(0.54, 0.88, fastNoise3(p.mul(vec3(1.65, 0.44, 1.7))).mul(0.5).add(0.5))
  const cleavage = nodeSmoothstep(0.67, 0.90, fastNoise3(p.mul(vec3(2.15, 5.5, 2.05))).mul(0.5).add(0.5))
  const grain = Fn(() => {
    const detail = float(0.5).toVar()
    If(distance.lessThan(58), () => {
      detail.assign(fastNoise3(p.mul(23)).mul(0.5).add(0.5))
    })
    return detail
  })().toVar()
  const quartz = nodeSmoothstep(0.60, 0.82, grain).mul(near)

  const coolGranite = color(0x888d93)
  const warmGranite = color(0x938c80)
  const baseTone = mix(coolGranite, warmGranite, macroShift)
  const crownLift = nodeSmoothstep(0.28, 0.82, ny).mul(0.16)
  const weathered = mix(color(0x45484d), baseTone, patches).mul(float(1).add(crownLift))
  const fractured = weathered
    .mul(float(1).sub(cleavage.mul(0.46)))
    .mul(float(1).sub(striation.mul(0.22).mul(float(1).sub(nodeSmoothstep(0.6, 0.95, ny)))))
  const feldspar = mix(fractured, color(0xd8d3c8), quartz.mul(0.065))

  // Restrained olive-grey mountain lichen on sheltered upper shoulders only.
  const lichen = nodeSmoothstep(0.60, 0.80, patches.add(grain.sub(0.5).mul(0.14)))
    .mul(nodeSmoothstep(0.05, 0.70, ny))
    .mul(0.11)
  const dryStone = mix(feldspar, color(0x666c55), lichen)

  // Strong contact AO darkening at the boulder-to-ground seam so stones sit heavily grounded on dry or wet banks.
  const seamHeight = nodeSmoothstep(0.0, 1.0, stoneAo.add(patches.sub(0.5).mul(0.14)))
  const underShade = float(0.62).add(float(0.38).mul(nodeSmoothstep(-0.35, 0.45, ny)))
  const groundAo = seamHeight.mul(underShade)
  const grounded = mix(color(0x1f231b), dryStone, float(0.30).add(groundAo.mul(0.70)))

  // Dark glossy wet waterline rim (relative to each stone's lake `waterY`) with organic capillary-damp transition above it.
  const waterBias = patches.sub(0.5).mul(0.22)
  const wetRim = float(1).sub(nodeSmoothstep(0.05, 0.50, pRel.y.add(waterBias)))
  const dampZone = float(1).sub(nodeSmoothstep(0.36, 0.92, pRel.y.add(waterBias)))
  const surface = grounded.mul(float(1).sub(wetRim.mul(0.52)).sub(dampZone.mul(0.14)))

  const procColor = skipInNormalsPrePass(surface, vec3(0.5))
  // Wet stone keeps a smooth dark satin sheen without glittering micro-specular dots (#431).
  const procRoughness = skipInNormalsPrePass(
    max(0.42, float(0.90).sub(wetRim.mul(0.44)).sub(dampZone.mul(0.08)).sub(quartz.mul(0.04))),
    float(1),
  )

  const grainBump = grain.sub(0.5).mul(0.015).mul(float(1).sub(wetRim.mul(0.78)))
  const relief = grainBump.sub(cleavage.mul(0.044)).sub(striation.mul(0.015)).mul(near).toVar()
  const hx = relief.dFdx().toVar(), hy = relief.dFdy().toVar()
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const n = normalView.toVar()
  const procNormal = Fn(() => {
    const normal = vec3(n).toVar()
    const t = sy.cross(n).toVar(), b = n.cross(sx)
    const det = sx.dot(t).toVar()
    If(hx.abs().add(hy.abs()).greaterThan(1e-6).and(det.abs().greaterThan(1e-8)), () => {
      const slope = t.mul(hx).add(b.mul(hy)).mul(det.sign())
      normal.assign(n.mul(det.abs()).sub(slope).normalize())
    })
    return normal
  })()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pbrNodes: { colorNode: any; roughnessNode: any; normalNode: any } | null = null
  const applyMode = () => {
    if (pbrRocksActive('alpine')) {
      void ensureTerrainPbrPackLoaded('alpine')
      if (!pbrNodes) {
        const pbr = pbrShoreBoulderSurface(pRel, normalWorld, stoneAo)
        const nW = normalWorld.normalize()
        const delta = pbr.normalDelta
        const tangent = delta.sub(nW.mul(nW.dot(delta)))
        const viewDelta = cameraViewMatrix.mul(vec4(tangent, 0)).xyz
        pbrNodes = {
          colorNode: skipInNormalsPrePass(pbr.colour, vec3(0.5)),
          roughnessNode: skipInNormalsPrePass(pbr.roughness, float(1)),
          normalNode: normalView.add(viewDelta.mul(0.55)).normalize(),
        }
      }
      material.colorNode = pbrNodes.colorNode
      material.roughnessNode = pbrNodes.roughnessNode
      material.normalNode = pbrNodes.normalNode
    } else {
      material.colorNode = procColor
      material.roughnessNode = procRoughness
      material.normalNode = procNormal
    }
    material.needsUpdate = true
  }
  material.customProgramCacheKey = () => pbrRocksActive('alpine') ? `shore-boulders:pbr${pbrPackVersion('alpine')}` : 'shore-boulders'
  applyMode()
  const stopPbrReady = onPbrRocksReady((packId) => {
    if (packId === 'alpine' && pbrRocksActive('alpine')) material.needsUpdate = true
  })
  const stopPbrState = onTerrainPbrStateChange(() => { applyMode() })
  material.addEventListener('dispose', () => { stopPbrState(); stopPbrReady() })
  applyCurve(material)
  return material
}

/** One shape's stones in a block: its fine and coarse meshes, sharing matrices. */
interface Lods { fine: THREE.InstancedMesh; coarse: THREE.InstancedMesh; ranks: Float32Array }

interface Block {
  solid: boolean
  group: THREE.Group
  /** One entry per boulder form present in the block (used for fine and coarse LODs). */
  boulders: Lods[]
  /** Single merged far-LOD mesh for all boulders in the block (20-tri far shape, 1 draw per block). */
  boulderFar?: { mesh: THREE.InstancedMesh; ranks: Float32Array }
  cobbles?: Lods
  x: number
  z: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/** Counts for the current world, for tests and the report. */
export interface ShoreBoulderStats {
  boulders: number
  cobbles: number
  solid: number
  blocks: number
}

export class ShoreBoulders {
  readonly group = new THREE.Group()
  private readonly boulderGeometries = Array.from({ length: SHORE_FORMS }, (_, form) => ({
    fine: buildShoreStoneGeometry(SHORE_DETAIL.boulderFine, 0, form as ShoreForm),
    coarse: buildShoreStoneGeometry(SHORE_DETAIL.boulderCoarse, 0, form as ShoreForm),
    far: buildShoreStoneGeometry(SHORE_DETAIL.boulderFar, 0, form as ShoreForm),
  }))
  private readonly cobbleGeometries = {
    fine: buildShoreStoneGeometry(SHORE_DETAIL.cobbleFine, 1),
    coarse: buildShoreStoneGeometry(SHORE_DETAIL.cobbleCoarse, 1),
  }
  private readonly material: THREE.MeshStandardNodeMaterial
  private blocks: Block[] = []
  private size = 0
  private lastCamX = NaN
  private lastCamZ = NaN
  private farSq = 260 * 260
  private lastShare = NaN
  private lastNear = NaN
  stats: ShoreBoulderStats = { boulders: 0, cobbles: 0, solid: 0, blocks: 0 }

  constructor(parent: THREE.Object3D) {
    this.group.name = 'shore-boulders'
    freezeMatrix(this.group)
    parent.add(this.group)
    this.material = createShoreBoulderMaterial()
  }

  /** Use the same sculpted surface for wheel contact as the close view. */
  colliderShape(form: ShoreForm = 0): THREE.BufferGeometry {
    return this.boulderGeometries[form].fine
  }

  setDrawDistance(far: number): void {
    this.farSq = far * far
    this.lastCamX = NaN
  }

  rebuild(stones: readonly ShoreBoulder[], size: number): void {
    this.clear()
    this.size = size
    const byBlock = new Map<number, { bx: number; bz: number; boulders: ShoreBoulder[][]; cobbles: ShoreBoulder[] }>()
    for (const stone of stones) {
      const bx = Math.floor(stone.x / SHORE_BLOCK), bz = Math.floor(stone.z / SHORE_BLOCK)
      const key = (bx + 32768) * 65536 + (bz + 32768)
      let bucket = byBlock.get(key)
      if (!bucket) { bucket = { bx, bz, boulders: Array.from({ length: SHORE_FORMS }, () => []), cobbles: [] }; byBlock.set(key, bucket) }
      ;(stone.kind === 0 ? bucket.boulders[stone.form] : bucket.cobbles).push(stone)
      if (stone.kind === 0) this.stats.boulders++
      else this.stats.cobbles++
      if (stone.solid) this.stats.solid++
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3()
    for (const { bx, bz, boulders, cobbles } of byBlock.values()) {
      const cx = (bx + 0.5) * SHORE_BLOCK, cz = (bz + 0.5) * SHORE_BLOCK
      const group = new THREE.Group()
      group.position.set(cx, 0, cz)
      const block: Block = { group, solid: boulders.some(list => list.some(s => s.solid)), boulders: [], x: cx, z: cz, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }
      const build = (unsorted: ShoreBoulder[], fineGeometry: THREE.BufferGeometry, coarseGeometry: THREE.BufferGeometry, shadows: boolean): Lods => {
        // Ascending rank, so the stones a level draws are always the first `count` instances.
        const list = [...unsorted].sort((a, b) => a.rank - b.rank)
        const ranks = new Float32Array(list.length)
        const waterYs = new Float32Array(list.length)
        const fineGeo = fineGeometry.clone()
        const coarseGeo = coarseGeometry.clone()
        const fine = new THREE.InstancedMesh(fineGeo, this.material, list.length)
        for (let i = 0; i < list.length; i++) {
          const s = list[i]
          e.set(s.pitch, s.yaw, s.roll, 'YXZ')
          q.setFromEuler(e)
          m.compose(v.set(s.x - cx, s.y, s.z - cz), q, sc.set(s.sx, s.sy, s.sz))
          fine.setMatrixAt(i, m)
          ranks[i] = s.rank
          waterYs[i] = s.waterY ?? 0
          block.minX = Math.min(block.minX, s.x - cx - s.radius)
          block.maxX = Math.max(block.maxX, s.x - cx + s.radius)
          block.minZ = Math.min(block.minZ, s.z - cz - s.radius)
          block.maxZ = Math.max(block.maxZ, s.z - cz + s.radius)
        }
        fine.instanceMatrix.needsUpdate = true
        const waterAttr = new THREE.InstancedBufferAttribute(waterYs, 1)
        fineGeo.setAttribute('aStoneWaterY', waterAttr)
        coarseGeo.setAttribute('aStoneWaterY', waterAttr)
        const coarse = new THREE.InstancedMesh(coarseGeo, this.material, list.length)
        coarse.instanceMatrix = fine.instanceMatrix
        for (const mesh of [fine, coarse]) {
          mesh.computeBoundingSphere()
          mesh.castShadow = shadows && mesh === fine
          // Keep receiveShadow consistent across boulders, far boulders, and cobbles so mobile
          // compiles ONE shore granite pipeline instead of two.
          mesh.receiveShadow = true
          mesh.visible = false
          freezeMatrix(mesh)
          group.add(mesh)
        }
        return { fine, coarse, ranks }
      }
      const allBoulders: ShoreBoulder[] = []
      boulders.forEach((list, form) => {
        const g = this.boulderGeometries[form]
        if (list.length) {
          block.boulders.push(build(list, g.fine, g.coarse, true))
          allBoulders.push(...list)
        }
      })
      if (allBoulders.length) {
        allBoulders.sort((a, b) => a.rank - b.rank)
        const farRanks = new Float32Array(allBoulders.length)
        const farWaterYs = new Float32Array(allBoulders.length)
        const farGeo = this.boulderGeometries[0].far.clone()
        const farMesh = new THREE.InstancedMesh(farGeo, this.material, allBoulders.length)
        for (let i = 0; i < allBoulders.length; i++) {
          const s = allBoulders[i]
          e.set(s.pitch, s.yaw, s.roll, 'YXZ')
          q.setFromEuler(e)
          m.compose(v.set(s.x - cx, s.y, s.z - cz), q, sc.set(s.sx, s.sy, s.sz))
          farMesh.setMatrixAt(i, m)
          farRanks[i] = s.rank
          farWaterYs[i] = s.waterY ?? 0
        }
        farMesh.instanceMatrix.needsUpdate = true
        farGeo.setAttribute('aStoneWaterY', new THREE.InstancedBufferAttribute(farWaterYs, 1))
        farMesh.computeBoundingSphere()
        farMesh.castShadow = false
        farMesh.receiveShadow = true
        farMesh.visible = false
        freezeMatrix(farMesh)
        group.add(farMesh)
        block.boulderFar = { mesh: farMesh, ranks: farRanks }
      }
      if (cobbles.length) block.cobbles = build(cobbles, this.cobbleGeometries.fine, this.cobbleGeometries.coarse, false)
      freezeMatrix(group)
      this.group.add(group)
      this.blocks.push(block)
    }
    this.stats.blocks = this.blocks.length
    markStaticCurveTree(this.group)
  }

  /** One mesh of each shape and detail, for the covered preparation. All share one material. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const seen = new Set<string>()
    for (const b of this.blocks) {
      for (let fi = 0; fi < b.boulders.length; fi++) {
        const lods = b.boulders[fi]
        const kf = `bf-${fi}`, kc = `bc-${fi}`
        if (!seen.has(kf)) { seen.add(kf); yield lods.fine }
        if (!seen.has(kc)) { seen.add(kc); yield lods.coarse }
      }
      if (b.cobbles) {
        if (!seen.has('cf')) { seen.add('cf'); yield b.cobbles.fine }
        if (!seen.has('cc')) { seen.add('cc'); yield b.cobbles.coarse }
      }
      if (b.boulderFar && !seen.has('far')) {
        seen.add('far')
        yield b.boulderFar.mesh
      }
    }
  }

  /** Choose each block's level of detail for the camera. */
  update(camX: number, camZ: number): void {
    const share = shoreShareNow(), near = shoreNearNow()
    const levelChanged = share !== this.lastShare || near !== this.lastNear
    if (!this.blocks.length || (!levelChanged && camX === this.lastCamX && camZ === this.lastCamZ)) return
    this.lastCamX = camX
    this.lastCamZ = camZ
    if (levelChanged) {
      this.lastShare = share
      this.lastNear = near
      for (const b of this.blocks) {
        for (const l of b.boulders) l.fine.count = l.coarse.count = shoreDrawCount(l.ranks, share)
        if (b.boulderFar) b.boulderFar.mesh.count = shoreDrawCount(b.boulderFar.ranks, share)
        if (b.cobbles) b.cobbles.fine.count = b.cobbles.coarse.count = shoreDrawCount(b.cobbles.ranks, share)
      }
    }
    const size = this.size, half = size * 0.5, invSize = size > 0 ? 1 / size : 0
    for (const b of this.blocks) {
      let dx = b.x - camX, x = b.x
      if (size > 0 && (dx > half || dx < -half)) { dx -= Math.round(dx * invSize) * size; x = camX + dx }
      let dz = b.z - camZ, z = b.z
      if (size > 0 && (dz > half || dz < -half)) { dz -= Math.round(dz * invSize) * size; z = camZ + dz }
      // Distance from the camera to the block's stones, not its centre.
      const ex = Math.max(dx + b.minX, -dx - b.maxX, 0)
      const ez = Math.max(dz + b.minZ, -dz - b.maxZ, 0)
      const d2 = ex * ex + ez * ez
      // A few centimetres of camera bob must not change a whole block's
      // silhouette and shadow casters back and forth. Keep the existing far cap.
      const lod = b.boulders[0]
      // Keep solid stones on the collision surface even at the lowest preset.
      const fineReach = Math.max(b.solid ? 12 : 0, near) + (!levelChanged && lod?.fine.visible ? 3 : 0)
      const midReach = shoreBoulderMid(near) + (!levelChanged && lod?.coarse.visible ? 4 : 0)
      const boulderFine = d2 < fineReach ** 2
      const boulderCoarse = !boulderFine && d2 < Math.min(this.farSq, midReach ** 2)
      const boulderFar = !boulderFine && !boulderCoarse && d2 < this.farSq
      const cobbleFine = d2 < (SHORE_COBBLE_NEAR + (b.cobbles?.fine.visible ? 2 : 0)) ** 2
      const cobbleCoarse = !cobbleFine && d2 < (SHORE_COBBLE_FAR + (b.cobbles?.coarse.visible ? 3 : 0)) ** 2
      for (const l of b.boulders) {
        l.fine.visible = boulderFine
        l.coarse.visible = boulderCoarse
      }
      if (b.boulderFar) b.boulderFar.mesh.visible = boulderFar
      if (b.cobbles) {
        b.cobbles.fine.visible = cobbleFine
        b.cobbles.coarse.visible = cobbleCoarse
      }
      if ((boulderFine || boulderCoarse || boulderFar || cobbleFine || cobbleCoarse) && (b.group.position.x !== x || b.group.position.z !== z)) {
        b.group.position.set(x, 0, z)
        b.group.updateMatrix()
        b.group.updateMatrixWorld()
      }
    }
  }

  clear(): void {
    for (const b of this.blocks) {
      this.group.remove(b.group)
      for (const lods of b.cobbles ? [...b.boulders, b.cobbles] : b.boulders) {
        for (const mesh of [lods.fine, lods.coarse]) { mesh.geometry.dispose(); mesh.dispose() }
      }
      if (b.boulderFar) { b.boulderFar.mesh.geometry.dispose(); b.boulderFar.mesh.dispose() }
    }
    this.blocks = []
    this.stats = { boulders: 0, cobbles: 0, solid: 0, blocks: 0 }
    this.lastCamX = NaN
    this.lastShare = NaN
  }

  dispose(): void {
    this.clear()
    for (const g of this.boulderGeometries) { g.fine.dispose(); g.coarse.dispose(); g.far.dispose() }
    this.cobbleGeometries.fine.dispose()
    this.cobbleGeometries.coarse.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
