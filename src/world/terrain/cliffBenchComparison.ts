/**
 * Dev-only side-by-side Alpine cliff comparison stage (#762):
 *   LEFT  = Path A (High-Detail Procedural Fractured Granite Cliff-Wall Assembly)
 *   RIGHT = Path B (Hybrid Decimated Photogrammetry Cliff-Face + Shared KTX2 Micro-PBR)
 *
 * Mounted ONLY in dev/preview (`import.meta.env.DEV`, dynamically imported from
 * `ProceduralTerrain.ts`) when inside an Alpine rev-1 world so production builds (`dist/`)
 * ship strictly 0 bytes and make 0 requests. All Path B benchmark meshes and baked maps live
 * exclusively outside the repository in `/tmp/mira762-cliff-bench/bench/` served by Vite's
 * dev-only `/__mira_cliff_bench/` middleware.
 */
import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import RAPIER from '@dimforge/rapier3d-compat'
import {
  cameraViewMatrix, color, float, max, mix, normalMap, normalView, normalWorld,
  positionWorld, smoothstep as nodeSmoothstep, texture, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { ZONE_BANDS, zoneTop } from './elevationZones'
import { sierraBasinFrame } from './glacialBasinFrame'
import {
  buildOutcropGeometry, createOutcropMaterial, type OutcropMaterialBundle,
} from './outcropRecipes'
import {
  ensureTerrainPbrPackLoaded, onPbrRocksReady, onTerrainPbrStateChange,
  pbrOutcropSurface, pbrPackVersion, pbrRocksActive,
} from './pbrTerrainPacks'
import type { HeightSampler } from './sampler'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { hasGlacialLandform } from './worldTraits'

/** Client toggle for the dev-only Path A vs Path B side-by-side cliff stage (`?cliffCompare=0|1`). */
export const terrainCliffCompare = defineParam({
  id: 'terrain.cliffCompare',
  label: 'Side-by-side cliff comparison (Path A vs Path B)',
  group: 'Terrain',
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

const BENCH_BASE = '/__mira_cliff_bench/'

export interface CliffCompareInfo {
  seed: number
  active: boolean
  pathBLoaded: boolean
  facingYaw: number
  eye: { x: number; y: number; z: number }
  center: { x: number; y: number; z: number }
  pathA: { x: number; y: number; z: number; topY: number; distFromEye: number; tris: number }
  pathB: { x: number; y: number; z: number; topY: number; distFromEye: number; tris: number }
}

interface BenchPiece {
  geometry: THREE.BufferGeometry
  normTex: THREE.Texture
  aoTex: THREE.Texture
  tris: number
}

let cachedPieces: Promise<{ core: BenchPiece; wing: BenchPiece } | null> | null = null

function loadTexture(url: string, colorSpace: THREE.ColorSpace): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    const loader = new THREE.TextureLoader()
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = colorSpace
        tex.wrapS = THREE.ClampToEdgeWrapping
        tex.wrapT = THREE.ClampToEdgeWrapping
        tex.flipY = false
        tex.anisotropy = 4
        tex.needsUpdate = true
        resolve(tex)
      },
      undefined,
      reject,
    )
  })
}

async function loadPiece(slug: string): Promise<BenchPiece> {
  const loader = new GLTFLoader()
  const [gltf, normTex, aoTex] = await Promise.all([
    loader.loadAsync(`${BENCH_BASE}${slug}.glb`),
    loadTexture(`${BENCH_BASE}${slug}-norm.jpg`, THREE.NoColorSpace),
    loadTexture(`${BENCH_BASE}${slug}-ao.jpg`, THREE.NoColorSpace),
  ])
  let geo: THREE.BufferGeometry | null = null
  gltf.scene.traverse((obj) => {
    if (!geo && obj instanceof THREE.Mesh && obj.geometry) {
      geo = obj.geometry.clone()
    }
  })
  if (!geo) throw new Error(`No mesh geometry found in ${slug}.glb`)
  const g = geo as THREE.BufferGeometry
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  if (g.index && g.getAttribute('uv') && !g.getAttribute('tangent')) g.computeTangents()
  g.computeBoundingSphere()
  const tris = Math.round((g.index ? g.index.count : g.getAttribute('position').count) / 3)
  return { geometry: g, normTex, aoTex, tris }
}

function loadBenchPieces(): Promise<{ core: BenchPiece; wing: BenchPiece } | null> {
  if (!cachedPieces) {
    cachedPieces = Promise.all([loadPiece('cliff-face-b'), loadPiece('cliff-wing-b')])
      .then(([core, wing]) => ({ core, wing }))
      .catch((err) => {
        console.warn('[cliffCompare] Path B bench assets unavailable:', err)
        return null
      })
  }
  return cachedPieces
}

/**
 * Hybrid Path B material: combines the mesh's baked photogrammetry macro normal map + cavity AO
 * map with Mira's shared tiling 1-binding Alpine KTX2 PBR micro-detail, vertical mineral runoff
 * streaks, warm sunlit cream vs cool blue-slate shadow contrast, snow shelves, and curved planet.
 */
function createHybridPathBMaterial(
  normTex: THREE.Texture,
  aoTex: THREE.Texture,
  snowLineVal: number,
  zoneTopVal: number,
): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.89, side: THREE.DoubleSide })
  material.name = 'Cliff comparison Path B hybrid'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.89)

  const p = positionWorld
  const nW = normalWorld
  const ny = nW.y
  const uv0 = uv()
  const bakedAo = texture(aoTex, uv0).r.clamp(0.18, 1.0).toVar()
  const macroNormalView = normalMap(texture(normTex, uv0), vec2(1.15, 1.15))

  const rotX = p.x.mul(0.7986).sub(p.z.mul(0.6018))
  const rotZ = p.x.mul(0.6018).add(p.z.mul(0.7986))
  const macro = fastNoise3(vec3(rotX, p.y, rotZ).mul(0.026)).mul(0.5).add(0.5).toVar()
  const mid = fastNoise3(p.mul(0.135)).mul(0.5).add(0.5).toVar()
  const streakField = fastNoise3(vec3(rotX.mul(0.068), p.y.mul(0.0085), rotZ.mul(0.068)).add(macro.mul(1.3))).mul(0.5).add(0.5)
  const steep = float(1).sub(nodeSmoothstep(0.45, 0.78, ny))
  const drainage = nodeSmoothstep(0.52, 0.84, streakField).mul(steep)

  const belowSnow = float(1).sub(nodeSmoothstep(float(snowLineVal - 50), float(snowLineVal + 25), p.y))
  const shelfUp = nodeSmoothstep(0.60, 0.84, ny)
  const lichen = nodeSmoothstep(0.42, 0.78, mid).mul(shelfUp).mul(belowSnow).mul(0.20)
  const warmCoolMix = nodeSmoothstep(0.32, 0.84, bakedAo)

  const applyMode = () => {
    if (pbrRocksActive('alpine')) {
      void ensureTerrainPbrPackLoaded('alpine')
      const pbr = pbrOutcropSurface(p, normalWorld, bakedAo, float(snowLineVal), float(zoneTopVal))
      const macroMod = float(0.88).add(macro.mul(0.24))
      const lit = pbr.colour
        .mul(macroMod)
        .mul(mix(vec3(0.72, 0.79, 0.92), vec3(1.13, 1.09, 1.02), warmCoolMix))
        .mul(float(1).sub(drainage.mul(0.36)))
      const surface = mix(lit, color(0x586644), lichen.mul(0.75))

      const nNorm = normalWorld.normalize()
      const delta = pbr.normalDelta
      const tangent = delta.sub(nNorm.mul(nNorm.dot(delta)))
      const viewMicro = cameraViewMatrix.mul(vec4(tangent, 0)).xyz

      material.colorNode = skipInNormalsPrePass(surface, vec3(0.5))
      material.roughnessNode = skipInNormalsPrePass(max(float(0.54), pbr.roughness.sub(drainage.mul(0.06))), float(1))
      material.normalNode = macroNormalView.add(viewMicro.mul(0.52)).normalize()
    } else {
      const base = mix(color(0x5b6472), color(0xbcb2a4), macro.mul(0.5).add(mid.mul(0.5)))
        .mul(mix(vec3(0.70, 0.77, 0.90), vec3(1.12, 1.08, 1.01), warmCoolMix))
        .mul(float(0.26).add(bakedAo.mul(0.74)))
        .mul(float(1).sub(drainage.mul(0.38)))
      material.colorNode = skipInNormalsPrePass(mix(base, color(0x586644), lichen), vec3(0.5))
      material.roughnessNode = skipInNormalsPrePass(float(0.88), float(1))
      material.normalNode = macroNormalView.add(normalView.mul(0.0001)).normalize()
    }
    material.needsUpdate = true
  }

  material.customProgramCacheKey = () =>
    pbrRocksActive('alpine') ? `cliff-bench-pathB:pbr${pbrPackVersion('alpine')}` : 'cliff-bench-pathB'
  applyMode()
  const stopReady = onPbrRocksReady((packId) => {
    if (packId === 'alpine' && pbrRocksActive('alpine')) material.needsUpdate = true
  })
  const stopState = onTerrainPbrStateChange(() => applyMode())
  material.addEventListener('dispose', () => { stopReady(); stopState() })
  applyCurve(material)
  return material
}

function segmentDist2D(
  px: number, pz: number, ax: number, az: number, bx: number, bz: number, size: number,
): number {
  const abx = wrapDelta(ax, bx, size), abz = wrapDelta(az, bz, size)
  const apx = wrapDelta(ax, px, size), apz = wrapDelta(az, pz, size)
  const len2 = abx * abx + abz * abz
  const t = len2 > 1e-6 ? Math.max(0, Math.min(1, (apx * abx + apz * abz) / len2)) : 0
  return Math.hypot(apx - abx * t, apz - abz * t)
}

/**
 * Dev-only side-by-side Path A vs Path B cliff comparison mount attached to `ProceduralTerrain`.
 */
export class CliffBenchComparison {
  readonly group = new THREE.Group()
  private pathAGeos: THREE.BufferGeometry[] = []
  private pathAMat: OutcropMaterialBundle | null = null
  private pathBMats: THREE.Material[] = []
  private colliders: { x: number; y: number; z: number; halfH: number; r: number; col: RAPIER.Collider }[] = []
  private buildToken = 0
  private stopParam: (() => void) | null = null
  private info: CliffCompareInfo | null = null
  private size = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
  ) {
    this.group.name = 'cliff-bench-comparison'
    freezeMatrix(this.group)
    this.scene.add(this.group)
    this.stopParam = params.onChange((id) => {
      if (id === terrainCliffCompare.def.id) this.rebuild()
    })
    this.rebuild()
  }

  private enabled(): boolean {
    if (typeof window !== 'undefined') {
      const q = new URLSearchParams(window.location.search).get('cliffCompare')
      if (q === '0') return false
      if (q === '1') return true
    }
    return terrainCliffCompare.value >= 0.5
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    this.size = data.size
    if (!hasGlacialLandform(data) || !this.enabled()) {
      this.publishInfo(null)
      return
    }

    const token = ++this.buildToken
    const frame = sierraBasinFrame(data)
    const top = zoneTop(data)
    const snowLine = top * ZONE_BANDS.snow
    const eye = frame.view.eye
    const eyeY = Math.max(2, this.sampler.heightAt(eye.x, eye.z) + 2)
    const dirX = frame.view.dirX
    const dirZ = frame.view.dirZ
    const rightX = -dirZ
    const rightZ = dirX
    const facingYaw = Math.atan2(-dirX, -dirZ)

    // Pick a prime far-shore lakeside vantage right across the opening lake (~260-380 m away),
    // cleanly clear of the carved shelter mouth & sightline, so Path A (LEFT) and Path B (RIGHT)
    // stand side-by-side at matched distance, elevation, sun angle, mist, and water reflection.
    const caverns = data.caverns ?? []
    const lateral = 62
    let bestCenter: { x: number; z: number; dist: number; score: number } | null = null
    for (let dist = 250; dist <= 440; dist += 16) {
      for (const shift of [0, -32, 32, -64, 64]) {
        const cx = wrapCoord(eye.x + dirX * dist + rightX * shift, this.size)
        const cz = wrapCoord(eye.z + dirZ * dist + rightZ * shift, this.size)
        const ax = wrapCoord(cx - rightX * lateral, this.size)
        const az = wrapCoord(cz - rightZ * lateral, this.size)
        const bx = wrapCoord(cx + rightX * lateral, this.size)
        const bz = wrapCoord(cz + rightZ * lateral, this.size)

        const ha = this.sampler.heightAt(ax, az)
        const hb = this.sampler.heightAt(bx, bz)
        if (!Number.isFinite(ha) || !Number.isFinite(hb)) continue
        // Both cliff bases must sit cleanly on dry land near the far shore (not floating in open lake).
        if (ha < 1.5 || hb < 1.5 || ha > 95 || hb > 95) continue
        if (Math.abs(ha - hb) > 36) continue

        // Stay well clear of any carved lakeside shelter and its opening sightline.
        let blocked = false
        for (const c of caverns) {
          if (Math.hypot(wrapDelta(ax, c.x, this.size), wrapDelta(az, c.z, this.size)) < 70) blocked = true
          if (Math.hypot(wrapDelta(bx, c.x, this.size), wrapDelta(bz, c.z, this.size)) < 70) blocked = true
          if (segmentDist2D(ax, az, eye.x, eye.z, c.x, c.z, this.size) < 42) blocked = true
          if (segmentDist2D(bx, bz, eye.x, eye.z, c.x, c.z, this.size) < 42) blocked = true
        }
        if (blocked) continue

        // Prefer centered across the opening lake (~310 m away) with well-matched base elevations.
        const score = -Math.abs(dist - 315) * 0.6 - Math.abs(shift) * 0.9 - Math.abs(ha - hb) * 2.2 - Math.abs((ha + hb) * 0.5 - 16) * 0.8
        if (!bestCenter || score > bestCenter.score) {
          bestCenter = { x: cx, z: cz, dist, score }
        }
      }
    }

    if (!bestCenter) {
      // Fallback: place cleanly 310 m straight across the lake on the far shore.
      bestCenter = {
        x: wrapCoord(eye.x + dirX * 310, this.size),
        z: wrapCoord(eye.z + dirZ * 310, this.size),
        dist: 310,
        score: 0,
      }
    }

    const ax = wrapCoord(bestCenter.x - rightX * lateral, this.size)
    const az = wrapCoord(bestCenter.z - rightZ * lateral, this.size)
    const bx = wrapCoord(bestCenter.x + rightX * lateral, this.size)
    const bz = wrapCoord(bestCenter.z + rightZ * lateral, this.size)
    const baseY = Math.min(Math.max(2, this.sampler.heightAt(ax, az)), Math.max(2, this.sampler.heightAt(bx, bz)))

    // Target monumental sheer granite massif height (~112 m above the base) matching the reference cliffs.
    const wallH = 112
    const mobile = resolvedQualityProfile() === 'mobile'

    // --- LEFT: Path A Procedural Cliff-Wall Assembly (3 interlocking high-detail slabs) ---
    this.pathAMat = createOutcropMaterial()
    this.pathAMat.syncTerrain?.(data)
    const geo0 = buildOutcropGeometry(0, mobile)
    const geo1 = buildOutcropGeometry(1, mobile)
    const geo3 = buildOutcropGeometry(3, mobile)
    this.pathAGeos = [geo0, geo1, geo3]

    const pathAGroup = new THREE.Group()
    pathAGroup.name = 'cliff-compare-pathA-procedural'
    const pathASpecs: { geo: THREE.BufferGeometry; ox: number; oz: number; sy: number; sx: number; sz: number; dyaw: number }[] = [
      { geo: geo0, ox: 0, oz: 0, sx: 36, sy: wallH, sz: 28, dyaw: 0.04 },
      { geo: geo1, ox: -28, oz: 4, sx: 28, sy: wallH * 0.84, sz: 24, dyaw: -0.18 },
      { geo: geo3, ox: 27, oz: 3, sx: 26, sy: wallH * 0.80, sz: 24, dyaw: 0.16 },
    ]
    let pathATris = 0
    for (let i = 0; i < pathASpecs.length; i++) {
      const sp = pathASpecs[i]
      const mesh = new THREE.Mesh(sp.geo, this.pathAMat.material)
      const wx = wrapCoord(ax + rightX * sp.ox + dirX * sp.oz, this.size)
      const wz = wrapCoord(az + rightZ * sp.ox + dirZ * sp.oz, this.size)
      const localGround = Math.min(baseY, this.sampler.heightAt(wx, wz))
      const seatY = Math.max(-2, localGround + 4)
      mesh.position.set(wx, seatY, wz)
      mesh.rotation.set(0, facingYaw + sp.dyaw, 0, 'YXZ')
      mesh.scale.set(sp.sx, sp.sy, sp.sz)
      mesh.receiveShadow = true
      mesh.castShadow = !mobile
      freezeMatrix(mesh)
      pathAGroup.add(mesh)
      pathATris += Math.round((sp.geo.index ? sp.geo.index.count : sp.geo.getAttribute('position').count) / 3)
    }
    this.group.add(pathAGroup)
    this.addCollider(ax, baseY + wallH * 0.45, az, wallH * 0.5, 34)

    const info: CliffCompareInfo = {
      seed: data.seed,
      active: true,
      pathBLoaded: false,
      facingYaw,
      eye: { x: eye.x, y: eyeY, z: eye.z },
      center: { x: bestCenter.x, y: baseY, z: bestCenter.z },
      pathA: {
        x: ax, y: baseY, z: az, topY: baseY + wallH,
        distFromEye: Math.hypot(wrapDelta(ax, eye.x, this.size), wrapDelta(az, eye.z, this.size)),
        tris: pathATris,
      },
      pathB: {
        x: bx, y: baseY, z: bz, topY: baseY + wallH,
        distFromEye: Math.hypot(wrapDelta(bx, eye.x, this.size), wrapDelta(bz, eye.z, this.size)),
        tris: 0,
      },
    }
    this.info = info
    this.publishInfo(info)
    markStaticCurveTree(this.group)

    // --- RIGHT: Path B Hybrid Photogrammetry Cliff-Face Massif (loaded lazily from dev middleware) ---
    void loadBenchPieces().then((pieces) => {
      if (!pieces || token !== this.buildToken) return
      const coreMat = createHybridPathBMaterial(pieces.core.normTex, pieces.core.aoTex, snowLine, top)
      const wingMat = createHybridPathBMaterial(pieces.wing.normTex, pieces.wing.aoTex, snowLine, top)
      this.pathBMats.push(coreMat, wingMat)

      const pathBGroup = new THREE.Group()
      pathBGroup.name = 'cliff-compare-pathB-hybrid'

      // Primary photogrammetry granite cliff face (facing directly across the lake toward the opening eye).
      const coreSeatY = Math.max(-2, Math.min(baseY, this.sampler.heightAt(bx, bz)) + 16)
      const coreMesh = new THREE.Mesh(pieces.core.geometry, coreMat)
      coreMesh.position.set(bx, coreSeatY, bz)
      coreMesh.rotation.set(0, facingYaw - 0.05, 0, 'YXZ')
      coreMesh.scale.set(48, wallH * 0.88, 38)
      coreMesh.receiveShadow = true
      coreMesh.castShadow = !mobile
      freezeMatrix(coreMesh)
      pathBGroup.add(coreMesh)

      // Interlocking photogrammetry flank wing stepping into the hillside beside the main face.
      const wx = wrapCoord(bx + rightX * 34 + dirX * 10, this.size)
      const wz = wrapCoord(bz + rightZ * 34 + dirZ * 10, this.size)
      const wingSeatY = Math.max(-2, Math.min(baseY, this.sampler.heightAt(wx, wz)) + 12)
      const wingMesh = new THREE.Mesh(pieces.wing.geometry, wingMat)
      wingMesh.position.set(wx, wingSeatY, wz)
      wingMesh.rotation.set(0, facingYaw + 0.22, 0, 'YXZ')
      wingMesh.scale.set(34, wallH * 0.72, 26)
      wingMesh.receiveShadow = true
      wingMesh.castShadow = !mobile
      freezeMatrix(wingMesh)
      pathBGroup.add(wingMesh)

      // Solid procedural rear granite backing tucked behind the photogrammetry shell so driving
      // 360 degrees around the back of Path B shows solid rock with zero hollow seams.
      if (this.pathAMat && this.pathAGeos[1]) {
        const backX = wrapCoord(bx + dirX * 16, this.size)
        const backZ = wrapCoord(bz + dirZ * 16, this.size)
        const backMesh = new THREE.Mesh(this.pathAGeos[1], this.pathAMat.material)
        backMesh.position.set(backX, Math.max(-2, baseY + 2), backZ)
        backMesh.rotation.set(0, facingYaw + Math.PI, 0, 'YXZ')
        backMesh.scale.set(36, wallH * 0.82, 22)
        backMesh.receiveShadow = true
        backMesh.castShadow = false
        freezeMatrix(backMesh)
        pathBGroup.add(backMesh)
      }

      this.group.add(pathBGroup)
      this.addCollider(bx, baseY + wallH * 0.45, bz, wallH * 0.5, 36)
      markStaticCurveTree(pathBGroup)

      info.pathBLoaded = true
      info.pathB.tris = pieces.core.tris + pieces.wing.tris
      this.publishInfo(info)
      console.info(
        `[cliffCompare] seed=${info.seed} PathA(left)=(${info.pathA.x.toFixed(1)}, ${info.pathA.y.toFixed(1)}, ${info.pathA.z.toFixed(1)} | ${info.pathA.tris} tris) vs PathB(right)=(${info.pathB.x.toFixed(1)}, ${info.pathB.y.toFixed(1)}, ${info.pathB.z.toFixed(1)} | ${info.pathB.tris} tris) dist=${info.pathA.distFromEye.toFixed(0)} m`,
      )
    })
  }

  private addCollider(x: number, y: number, z: number, halfH: number, r: number): void {
    const col = this.world.createCollider(
      RAPIER.ColliderDesc.cylinder(halfH, r).setTranslation(x, y, z).setFriction(0.85).setRestitution(0.12),
    )
    this.colliders.push({ x, y, z, halfH, r, col })
  }

  syncColliders(px: number, pz: number): void {
    if (!this.colliders.length || this.size <= 0) return
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i]
      if (!c.col.isValid()) continue
      const wx = nearestImage(c.x, px, this.size)
      const wz = nearestImage(c.z, pz, this.size)
      c.col.setTranslation({ x: wx, y: c.y, z: wz })
    }
  }

  /** Keep comparison group wrapped cleanly on the camera's nearest planet tile image. */
  update(): void {
    if (!this.info || this.size <= 0) return
    const camX = this.camera.position.x
    const camZ = this.camera.position.z
    const dx = nearestImage(this.info.center.x, camX, this.size) - this.info.center.x
    const dz = nearestImage(this.info.center.z, camZ, this.size) - this.info.center.z
    if (this.group.position.x !== dx || this.group.position.z !== dz) {
      this.group.position.set(dx, 0, dz)
      this.group.updateMatrix()
      this.group.updateMatrixWorld(true)
    }
  }

  private publishInfo(info: CliffCompareInfo | null): void {
    ;(globalThis as Record<string, unknown>).__miraCliffCompare = info
  }

  private clear(): void {
    this.buildToken++
    for (let i = 0; i < this.colliders.length; i++) {
      if (this.colliders[i].col.isValid()) this.world.removeCollider(this.colliders[i].col, true)
    }
    this.colliders = []
    while (this.group.children.length) this.group.remove(this.group.children[0])
    for (let i = 0; i < this.pathAGeos.length; i++) this.pathAGeos[i].dispose()
    this.pathAGeos = []
    this.pathAMat?.material.dispose()
    this.pathAMat = null
    for (let i = 0; i < this.pathBMats.length; i++) this.pathBMats[i].dispose()
    this.pathBMats = []
    this.info = null
  }

  dispose(): void {
    this.stopParam?.()
    this.stopParam = null
    this.clear()
    this.publishInfo(null)
    this.group.parent?.remove(this.group)
  }
}
