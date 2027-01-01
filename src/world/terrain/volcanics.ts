/**
 * Draws the liquids and fire the generator planned: the sea out to the horizon, the lake at
 * the centre, the rivers and their pools, and the flame, ember and smoke vents.
 *
 * Everything is read from `data.lava` and `data.vents`, so what is drawn is exactly what
 * `liquidHeightAt` reports and what vehicles float in. Rebuilt whenever the terrain
 * regenerates. The sea is lava or water by `world.seaKind`; the lake and rivers are lava on
 * volcanic worlds and water elsewhere. The lava look and the particles live in src/fx.
 *
 * The world wraps. Like the terrain chunks, each sea chunk, lake, pool and river is drawn at
 * the image of it nearest the camera, and the apron to the horizon follows the window those
 * chunks make, so the sea never ends. Vents are re-placed at their nearest images whenever
 * the camera has moved an eighth of a tile.
 */
import { cavernPoolBed } from './caves/cavernShape'
import { defaultLiquid, hasInland } from './inlandLiquid'
import * as THREE from 'three/webgpu'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { Fn, If, attribute, dot, float, fract, inverseSqrt, mix, positionGeometry, positionWorld, smoothstep, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { fastFractalNoise3, fastNoise3 } from '../../core/shaderF16'
import { createSoftDepthTexture, particleLightingNodes, softParticleDepthFactor } from '../../fx/softDepth'
import { surfaceSeaIceFriction, worldGravity } from '../../../shared/params'
import { setRiverBed } from '../water/riverBed'
import { seaLevel, seaSettled } from '../seaLevel'
import { GroundTiles, movedShore, movedWater, sameValue } from './groundTiles'
import { nearestImage, wrapCoord } from '../../../shared/wrap'
import type { System } from '../../core/Game'
import { Emitters } from '../../fx/Emitters'
import { LavaAmbient } from '../../fx/LavaAmbient'
import { windDrift } from '../weather'
import { weatherTime } from '../weather/wind'
import { createLavaMaterial, getLavaContacts } from '../../fx/material'
import { type BankDisc, type BankStrip, LavaBankField, bankLightNow, bankStyleNow, setBankLight } from './lavaBanks'
import { LavaBankRocks } from './LavaBankRocks'
import { LavaBankEmbers } from './LavaBankEmbers'
import { applyCurve, horizonState, markStaticCurveTree, overHorizon, surfaceReach } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { setWaterSplitBed } from '../water/sideOfSurface'
import type { TerrainData } from './generate'
import { sampleMagmaGeyser, type MagmaGeyserState } from './geysers'
import { LEAD_SHELF_MESH, createLeadEdgeMaterial, createSeaIceMaterial, currentSeaLeads, seaFrozen, seaLeadEdgeAt, seaLeadEdgeHere, seaLeadIceDepth, leadLipDepth, seaLeadRevision, seaLeadShelf, seaLeadWalls, seaLeadsPresent, INLAND_ICE_FRICTION } from './seaIce'
import { openWaterInSight, WALL_LIP_MAX, WALL_RANGE, wallTileImage, type ShelfTile, type WallTile } from './seaLeads'
import { bakeIceShore } from './iceShore'
import { glacialLeadMask } from '../sky/glacialOrbitNodes'
import { AlpineIceGround, alpineIceLine, liquidFallSheetAtIceLine, splitWaterAtIceLineSteps, thinPoolIce, tuckStreamIce } from './alpineIce'
import { alpineAscentActive } from './alpineValley'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, markTerrainFloor } from '../../core/physics'
import type { HeightSampler } from './sampler'
import { hasMarsOceans, isLandlocked, worldSeaKind } from './settings'
import { seabedDome } from '../water/dryPocket'
import { type RiverDrop, lavaFeeders, lavaSurfaceAt, riverSpeed } from './lava'
import { nearCavern } from './caves/cavernLayout'
import { cavesAlone } from './caves/cavernStands'
import { waterRiverMaxSpeed, waterSeaFrozen } from '../water/params'
import { hasMountainLakeWater } from './worldTraits'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { waterUnderwater } from '../water/underwater'
import { Clipmap, clipmapLayoutFor, clipmapReach } from '../water/clipmap'
import { qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { liquidWaves, type LiquidBody } from '../water/liquidWaves'
import { surfMaxAmplitude } from '../../../shared/water/surfBreaks'
import { VISUAL_DETAIL_MAX, buildBedTexture, buildRiverSurface, buildStillSurface, createWaterSurface, riverSurfaceSteps, shoal, type WaterBed } from '../water/surface'
import { LENS_BAND, updateDrawnSea } from '../water/drawnSurface'
import { setSeaShield } from '../water/seaShield'
import { WaterfallMist, cascadeSpraySources, fallsFromRivers } from '../water/mist'
import { type ConfluencePoint, type ContainedHalfWidth, waterRibbon, clipRiverAboveLevel, computeContainedHalfWidths, confluenceLine, createFallMaterial, IN_STILL, receivingWater, riverCrossing, riverPieces, seatLevel, waterRiverLines } from '../water/falls'
import { joinLava } from './lavaJunctions'
import { fallImpacts, lavaFallLine } from './obsidianBlades/falls'
import { paletteFor } from './palettes'
import { retire } from '../../core/retire'
import { drain, LateJob, type SliceStep } from '../../core/sliced'

/**
 * Draw order for water surfaces among transparent things. Water writes no depth, so whatever
 * transparent thing is drawn before it and lies in front of it (a buggy's wings, spray, smoke)
 * would be painted over. Distance sorting cannot settle it: the clipmap's rings all centre on
 * the camera. So water goes first, before the wings' tint layer (-1) and everything at 0 and
 * up; lava, which writes depth, goes before that (fx/material.ts).
 */
export const WATER_RENDER_ORDER = -2

/**
 * A one-triangle geometry with the exact attribute layout of buildStillSurface and
 * buildRiverSurface, for hidden placeholders that get a water material compiled under cover.
 */
function warmSurfaceGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2))
  geometry.setAttribute('groundHeight', new THREE.BufferAttribute(new Float32Array(3), 1))
  geometry.setAttribute('flowSpeed', new THREE.BufferAttribute(new Float32Array(3), 1))
  geometry.setAttribute('slope', new THREE.BufferAttribute(new Float32Array(3), 1))
  geometry.setAttribute('churn', new THREE.BufferAttribute(new Float32Array(3), 1))
  geometry.setAttribute('edge', new THREE.BufferAttribute(new Float32Array(3), 1))
  geometry.setAttribute('confluence', new THREE.BufferAttribute(new Float32Array(6), 2))
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1))
  geometry.computeBoundingSphere()
  geometry.computeBoundingBox()
  return geometry
}

/**
 * The open leads' water (#892): the sea's own surface on a separate material, masked to the leads
 * (seaIce.ts seaLeadEdgeHere), still (no swell or surf in its graph, so it binds five fewer uniform
 * buffers than the sea). Its own instance, so the ocean's material is never changed.
 */
export function createLeadWater(): ReturnType<typeof createWaterSurface> {
  const edge = seaLeadEdgeHere()
  const water = createWaterSurface('sea', false, false, true, (eye, grazing, bed) => seaLeadIceDepth(edge, eye, grazing, bed), leadLipDepth(edge))
  water.material.name = 'sea-lead-water'
  water.material.maskNode = edge.lessThan(0).and(glacialLeadMask())
  water.setWaveSource(() => liquidWaves(LEAD_BODY))
  return water
}

/** The lead water's clipmap: the sea's layout, in the sea's place in the draw order (the water rule, src/world/AGENTS.md). */
export function leadWaterClip(layout: ConstructorParameters<typeof Clipmap>[0], water: ReturnType<typeof createWaterSurface>): Clipmap {
  const clip = new Clipmap(layout, water.material)
  clip.renderOrder = WATER_RENDER_ORDER
  clip.group.name = 'sea-lead-water'
  return clip
}

/**
 * Added to a seated river ribbon's render order: after the lake or pool it runs onto, and still
 * before the first thing drawn over the water (a wing's tint, -1).
 */
export const RIVER_OVER_STILL = 0.5
/**
 * Added to a waterfall sheet's render order (#598): after still pools (0) and seated river
 * ribbons (0.5) so unified river water compositing `waterSceneCopy` at opacity 1 never overwrites
 * the falling sheet, while staying before vehicle wings (-1) and mist (0).
 */
export const FALL_OVER_RIVER = 0.75

/** The bodies each surface draws the waves of (liquidWaves.ts). */
const SEA_BODY: LiquidBody = { kind: 'sea', liquid: 'water', frozen: false }
/** An open lead in a frozen sea (#892): calm water, no waves. */
const LEAD_BODY: LiquidBody = { kind: 'sea', liquid: 'water', frozen: false, still: true }
const INLAND_BODY: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }
const LAVA_BODY: LiquidBody = { kind: 'sea', liquid: 'lava', frozen: false }

/** How far past the simulated square the sea is drawn. Beyond the fog in every direction. */
const SEA_REACH = 24000
const INV_PI = 1 / Math.PI
const EMPTY_COMPONENTS: readonly never[] = []

type Ground = { size: number; heightAt(x: number, z: number): number }

/**
 * Apron: a square ring from the edge of a hole (tile-sized, or the clipmap's reach) out to the
 * horizon. Deep everywhere.
 */
export function apronGeometry(ground: Ground, hole = ground.size / 2): THREE.BufferGeometry {
  const half = hole
  const far = half + SEA_REACH
  const positions = new Float32Array(16 * 3)
  const uvs = new Float32Array(16 * 2)
  const depth = new Float32Array(16).fill(-100)
  const index = new Uint16Array(24)
  const corners: readonly (readonly [number, number])[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  let pOff = 0, uOff = 0, iOff = 0
  for (let k = 0; k < 4; k++) {
    const [ax, az] = corners[k]
    const [bx, bz] = corners[(k + 1) & 3]
    const base = k * 4
    const x0 = ax * half, z0 = az * half, x1 = bx * half, z1 = bz * half
    const x2 = bx * far, z2 = bz * far, x3 = ax * far, z3 = az * far
    positions[pOff++] = x0; positions[pOff++] = 0; positions[pOff++] = z0
    positions[pOff++] = x1; positions[pOff++] = 0; positions[pOff++] = z1
    positions[pOff++] = x2; positions[pOff++] = 0; positions[pOff++] = z2
    positions[pOff++] = x3; positions[pOff++] = 0; positions[pOff++] = z3
    uvs[uOff++] = x0; uvs[uOff++] = z0
    uvs[uOff++] = x1; uvs[uOff++] = z1
    uvs[uOff++] = x2; uvs[uOff++] = z2
    uvs[uOff++] = x3; uvs[uOff++] = z3
    // Match the upward-facing sea tiles. Reversed winding gives the underwater apron
    // top-side sky reflection and culls the horizon on front-sided lava materials.
    index[iOff++] = base; index[iOff++] = base + 1; index[iOff++] = base + 3
    index[iOff++] = base + 1; index[iOff++] = base + 2; index[iOff++] = base + 3
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setAttribute('groundHeight', new THREE.BufferAttribute(depth, 1))
  // Match Clipmap + Inland water's 7-slot vertex layout (384 bytes) so the horizon apron reuses
  // the single 166 KB sea GPURenderPipeline instead of compiling a dedicated pipeline.
  geometry.setAttribute('flowSpeed', new THREE.BufferAttribute(new Float32Array(16), 1))
  geometry.setAttribute('slope', new THREE.BufferAttribute(new Float32Array(16), 1))
  geometry.setAttribute('churn', new THREE.BufferAttribute(new Float32Array(16), 1))
  geometry.setAttribute('edge', new THREE.BufferAttribute(new Float32Array(16).fill(1e4), 1))
  geometry.setAttribute('confluence', new THREE.BufferAttribute(new Float32Array(16 * 2).fill(1), 2))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeBoundingSphere()
  return geometry
}

/** Everything that says where a world's lakes, rivers and pools are. */
const waterPlan = (data: TerrainData) => ({ lava: data.lava, caves: data.caves, caverns: cavesAlone(data), ascent: data.alpineAscent })

/** Metres of bank a lake or a river is fitted to. */
const BANK_REACH = 16
/** The same of one lake or pool, */
const poolOn = (changed: GroundTiles, d: { x: number; z: number; radius: number } | null | undefined) =>
  !!d && changed.touches(d.x, d.z, d.radius + BANK_REACH)
/** and of one stream, with the spring it comes from. */
const streamOn = (changed: GroundTiles, r: TerrainData['lava']['rivers'][number]) =>
  poolOn(changed, r.source) || r.points.some((p, i) => {
    const q = r.points[i + 1] ?? p, reach = r.width / 2 + BANK_REACH
    return changed.touchesBox(Math.min(p.x, q.x) - reach, Math.min(p.z, q.z) - reach, Math.max(p.x, q.x) + reach, Math.max(p.z, q.z) + reach)
  })
/** True when any inland water, or the bank it is fitted to, may stand on changed ground. */
function waterOn(changed: GroundTiles, data: TerrainData): boolean {
  const { lake, pools, rivers } = data.lava
  const disc = (d: Parameters<typeof poolOn>[1]) => poolOn(changed, d)
  return disc(lake) || pools.some(disc) || rivers.some(r => streamOn(changed, r))
    || (data.caves ?? []).some(c => c.poolRadius > 0 && changed.touches(c.poolX, c.poolZ, c.poolRadius + BANK_REACH))
    || (data.caverns ?? []).some(c => disc(c.magmaPool) || c.pools?.some(disc))
}

/** Shift a mesh by whole tiles in x and z, keeping its world-metre uvs continuous. */
function shiftTo(mesh: THREE.Mesh, ox: number, oz: number, worldUv: boolean): void {
  const dx = ox - mesh.position.x
  const dz = oz - mesh.position.z
  if (dx === 0 && dz === 0) return
  mesh.position.x = ox
  mesh.position.z = oz
  mesh.updateMatrix()
  mesh.matrixWorld.copy(mesh.matrix)
  if (!worldUv) return
  const uv = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute
  const a = uv.array as Float32Array
  for (let i = 0; i < a.length; i += 2) {
    a[i] += dx
    a[i + 1] += dz
  }
  uv.needsUpdate = true
}

function geyserHash(i: number): number {
  let n = Math.imul(i + 1, 0x45d9f3b)
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

/** GPU-animated magma & ash geyser plume drawn with two reusable instanced sprite batches. */
export class GeyserPlume {
  private readonly group = new THREE.Group()
  private readonly origin = uniform(new THREE.Vector3())
  private readonly size = uniform(new THREE.Vector2(10, 55))
  private readonly intensity = uniform(0)
  private readonly telegraph = uniform(0)
  private readonly clock = uniform(0)
  private readonly dim = uniform(1)
  private readonly wind = uniform(new THREE.Vector2())
  private readonly meshes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>[] = []
  private built = false

  constructor(private readonly parent: THREE.Object3D) {
    this.group.name = 'magma-geyser'
    this.group.visible = false
    parent.add(this.group)
  }

  precompileMeshes(): Iterable<THREE.Mesh> {
    this.ensureBuilt()
    return this.meshes
  }

  private ensureBuilt(): void {
    if (this.built) return
    this.built = true
    const buildLayer = (count: number, smoke: boolean) => {
      const seeds = new Float32Array(count * 3)
      for (let i = 0; i < count; i++) {
        seeds[i * 3] = geyserHash(i * 3 + (smoke ? 7001 : 17))
        seeds[i * 3 + 1] = geyserHash(i * 3 + 1 + (smoke ? 7001 : 17))
        seeds[i * 3 + 2] = geyserHash(i * 3 + 2 + (smoke ? 7001 : 17))
      }
      const plane = new THREE.PlaneGeometry(1, 1)
      const geometry = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
      plane.dispose()
      geometry.instanceCount = count
      geometry.setAttribute('geyserSeed', new THREE.InstancedBufferAttribute(seeds, 3))

      const seed = attribute('geyserSeed', 'vec3')
      const age = fract(this.clock.mul(smoke ? 1 / 3.2 : 1 / 1.35).add(seed.x)).toVar()
      const reach = this.size.y.mul(this.intensity).max(this.telegraph.mul(5.5))
      const angle = seed.y.mul(Math.PI * 2).add(age.mul(seed.z.sub(0.5).mul(6.5))).toVar()
      const spread = smoke ? mix(float(0.32), float(1.75), age) : mix(float(0.18), float(1.05), age)
      const rad = this.size.x.mul(spread).mul(seed.z.mul(0.6).add(0.4)).toVar()
      const drift = this.wind.mul(age).mul(smoke ? 3.2 : 1.2).toVar()
      const rise = age.mul(reach).mul(smoke ? 1.25 : seed.z.mul(0.4).add(0.65))

      const material = new THREE.SpriteNodeMaterial({
        transparent: true,
        depthWrite: false,
        blending: smoke ? THREE.NormalBlending : THREE.AdditiveBlending,
      })
      material.positionNode = this.origin.add(vec3(angle.cos().mul(rad).add(drift.x), rise, angle.sin().mul(rad).add(drift.y)))

      // Hoist per-particle colour and life*active fade into one vertex varying, and skip outer corners.
      const hermite = (x: THREE.Node<'float'>, lo: number, invSpan: number): THREE.Node<'float'> => {
        const s = (lo === 0 ? x : x.sub(lo)).mul(invSpan).clamp(0, 1).toVar()
        return s.mul(s).mul(float(3).sub(s.mul(2)))
      }
      const invHermite = (x: THREE.Node<'float'>, hi: number, invSpan: number): THREE.Node<'float'> => {
        const s = float(hi).sub(x).mul(invSpan).clamp(0, 1).toVar()
        return s.mul(s).mul(float(3).sub(s.mul(2)))
      }
      // Rise [0, 0.12] and fall [0.45, 1.0] never overlap: skip both Hermites across middle 33% of life.
      const fade = Fn(() => {
        const f = float(1).toVar()
        If(age.lessThan(0.12), () => { f.assign(hermite(age, 0, 1 / 0.12)) })
          .ElseIf(age.greaterThan(0.45), () => { f.assign(invHermite(age, 1, 1 / 0.55)) })
        return f
      })()
      const active = this.intensity.max(this.telegraph.mul(0.42))
      const gAlpha = fade.mul(active).mul(smoke ? 0.24 : 0.56).toVar()
      // Collapse faded-out geyser sprites to zero size so invisible instances pay zero fill.
      const scale = this.size.x.mul(smoke ? mix(float(0.55), float(1.4), age) : mix(float(0.58), float(0.28), age)).mul(gAlpha.greaterThan(0.001).select(1, 0)).toVar()
      material.scaleNode = vec2(scale, smoke ? scale : scale.mul(2.15))
      const vGeyserInfo = vec4(seed.x, seed.y, age, scale).toVarying(smoke ? 'vGeyserSmokeInfo' : 'vGeyserFlameInfo')
      const vCA = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        If(gAlpha.greaterThan(0.001), () => {
          if (smoke) {
            const c = vec3(0.95, 0.34, 0.08).toVar()
            If(age.greaterThan(0.05), () => {
              If(age.lessThan(0.5), () => { c.assign(mix(vec3(0.95, 0.34, 0.08), vec3(0.22, 0.2, 0.24), hermite(age, 0.05, 1 / 0.45))) })
                .Else(() => { c.assign(vec3(0.22, 0.2, 0.24)) })
            })
            out.assign(vec4(c.mul(this.dim), gAlpha))
          } else {
            const c = vec3(1.1, 0.12, 0.01).toVar()
            If(age.lessThan(0.72), () => {
              c.assign(mix(vec3(2.8, 1.05, 0.16), vec3(1.1, 0.12, 0.01), hermite(age, 0, 1 / 0.72)))
            })
            out.assign(vec4(c.mul(this.dim), gAlpha))
          }
        })
        return out
      })().toVarying(smoke ? 'vGeyserSmokeCA' : 'vGeyserFlameCA')
      const geyserDepthTex = createSoftDepthTexture()
      const geyserLight = smoke ? particleLightingNodes() : null
      // Turbulent multi-octave billowing FBM + soft depth feathering (#684) replacing plain smooth discs.
      const geyserShaded = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        const q = uv().mul(2).sub(1).toVar()
        const r2 = q.dot(q).toVar()
        If(vCA.w.greaterThan(0.001).and(r2.lessThan(1.0)), () => {
          const gSeed = vGeyserInfo.xy
          const gAge = vGeyserInfo.z
          const gScale = vGeyserInfo.w
          const nCoord = vec3(
            q.x.mul(smoke ? 1.85 : 2.3).add(gSeed.x.mul(31.7)),
            q.y.mul(smoke ? 1.85 : 1.5).sub(gAge.mul(smoke ? 2.1 : 3.6)).add(gSeed.y.mul(19.3)),
            gAge.mul(smoke ? 1.1 : 1.8).add(gSeed.x.mul(11.1)),
          )
          const turb = fastFractalNoise3(nCoord, 2, 2, 0.5).mul(0.5).add(0.5).toVar()
          const rWarp = r2.sqrt().add(turb.sub(0.5).mul(smoke ? 0.42 : 0.36)).toVar()
          If(rWarp.lessThan(0.96), () => {
            const env = float(1).toVar()
            If(rWarp.greaterThan(0.08), () => { env.assign(invHermite(rWarp, 0.96, 1 / 0.88)) })
            const soft = softParticleDepthFactor(gScale.mul(0.5), {
              depthTex: geyserDepthTex,
              nearFade: true,
              nearStart: 1.0,
              nearEnd: 3.5,
              minRange: 0.5,
              maxRange: 4.5,
              scaleByFlameSoftness: true,
            }).toVar()
            if (smoke) {
              const zBulge = float(1.0).sub(r2).max(0.08).sqrt().toVar()
              const nView = vec3(q.x, q.y, zBulge).mul(inverseSqrt(r2.add(zBulge.mul(zBulge)))).toVar()
              const sunView = geyserLight!.sunViewDir
              const upView = geyserLight!.upViewDir
              const sunWrap = smoothstep(-0.35, 0.85, dot(nView, sunView).clamp(-1, 1))
              const crown = dot(nView, upView).mul(0.5).add(0.5).clamp(0, 1)
              const skyTint = mix(vec3(0.68, 0.65, 0.70), vec3(1.18, 1.15, 1.18), crown)
              const volLit = mix(vec3(0.88), skyTint.add(vec3(0.32, 0.26, 0.22).mul(sunWrap)), geyserLight!.sunDay)
              const magmaUnder = vec3(0.95, 0.30, 0.06).mul(this.dim).mul(smoothstep(0.4, -0.8, q.y)).mul(float(1).sub(gAge).max(0)).mul(0.45)
              const wispOp = env.mul(env).mul(turb.mul(0.65).add(0.45)).mul(vCA.w).mul(soft)
              out.assign(vec4(vCA.xyz.mul(volLit).add(magmaUnder).mul(turb.mul(0.35).add(0.82)), wispOp))
            } else {
              // AdditiveBlending flame plume: multiply soft factor directly into RGB colorNode (#684).
              const filament = env.mul(env).mul(turb.mul(0.85).add(0.35))
              out.assign(vec4(vCA.xyz.mul(turb.mul(0.45).add(0.75)).mul(soft), filament.mul(vCA.w)))
            }
          })
        })
        return out
      })().toVar()
      material.colorNode = geyserShaded.xyz
      material.opacityNode = geyserShaded.w
      applyCurve(material)

      const mesh = new THREE.Mesh(geometry, material)
      mesh.frustumCulled = false
      mesh.renderOrder = smoke ? 3 : 2
      mesh.name = smoke ? 'geyser-smoke' : 'geyser-flame'
      registerAcrossWater(mesh, 'above')
      this.group.add(mesh)
      this.meshes.push(mesh)
    }
    buildLayer(96, false)
    buildLayer(72, true)
  }

  update(state: MagmaGeyserState | null, wx: number, wz: number, dim: number, wind: { x: number; z: number }, clockSec: number): void {
    if (!state || (state.intensity <= 0.005 && state.telegraph <= 0.005)) {
      this.group.visible = false
      return
    }
    this.ensureBuilt()
    this.group.visible = true
    this.origin.value.set(wx, state.y + 0.35, wz)
    this.size.value.set(state.radius * 0.55, state.height)
    this.intensity.value = state.intensity
    this.telegraph.value = state.telegraph
    this.clock.value = clockSec
    this.dim.value = dim
    this.wind.value.set(wind.x, wind.z)
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      unregisterAcrossWater(mesh)
      this.group.remove(mesh)
      mesh.geometry.dispose()
      mesh.material.dispose()
      retire(mesh)
    }
    this.meshes.length = 0
    this.parent.remove(this.group)
  }
}

function clearCascadeBed(ribbon: THREE.BufferGeometry, bankTucked = false, innerHalf = 0): void {
  const positions = ribbon.getAttribute("position")
  const bed = ribbon.getAttribute("groundHeight")
  const slope = ribbon.getAttribute("slope")
  const edge = ribbon.getAttribute("edge")
  const uvAttr = bankTucked ? ribbon.getAttribute("uv") : null
  const safeHalf = innerHalf + 0.05
  for (let i = 0; i < positions.count; i++) {
    if (bankTucked) {
      // Bank-tucked rivers (#569): lift all interior wet cascade vertices (edge >= 1.25) above the
      // bed while leaving buried bank-tuck outer skirts (edge <= RIVER_SKIRT = 0.75) inside raised banks.
      if (slope.getX(i) > 0.3 && edge.getX(i) > 0.8) {
        positions.setY(i, Math.max(positions.getY(i), bed.getX(i) + 0.45))
      }
    } else if (slope.getX(i) > 0.3 && edge.getX(i) > 0) {
      positions.setY(i, Math.max(positions.getY(i), bed.getX(i) + 0.45))
    }
  }
}

/**
 * Move a static mesh whose `matrixAutoUpdate` / `matrixWorldAutoUpdate` are disabled and keep
 * both `matrix` and `matrixWorld` in sync with `position` (#655).
 */
export function syncStaticMeshPosition(mesh: THREE.Object3D, x: number, y: number, z: number): void {
  mesh.position.set(x, y, z)
  mesh.updateMatrix()
  mesh.matrixWorld.copy(mesh.matrix)
}

interface PendingStillBody {
  name: string
  x: number
  y: number
  z: number
  radius: number
  spacing: number
  useLip: boolean
  calm: boolean
  minY: number
}

interface PendingWaterRiver {
  strip: readonly { x: number; y: number; z: number }[]
  name: string
  river: TerrainData['lava']['rivers'][number]
  riverLine: readonly (ConfluencePoint | { x: number; y: number; z: number })[]
  riverBlendAt: (x: number, z: number) => number
  spacing: number
  carvedHead: boolean
  halfWidths?: ContainedHalfWidth[]
}

/** Keep frozen reaches on the same surveyed mesh and collider. Only
 * river ice needs the bank fade, never the ocean or still lake material. */
function frozenRiverMaterial(): THREE.MeshStandardNodeMaterial {
  // No lead opens in a river, so its ice carries none of the code that cuts them.
  const ice = createSeaIceMaterial({ leads: false })
  ice.customProgramCacheKey = () => 'frozen-river'
  ice.transparent = true
  ice.depthWrite = false
  const edge = attribute<'float'>('edge', 'float')
  const depth = positionGeometry.y.sub(attribute<'float'>('groundHeight', 'float'))
  const frost = fastNoise3(vec3(uv().mul(0.73), 9)).mul(0.22).add(1)
  const interior = edge.sub(1.25)
  const span = interior.div(interior.add(uv().x.abs()).max(0.4))
  ice.opacityNode = smoothstep(0.02, 0.48, depth).mul(smoothstep(0, 0.72, span.mul(frost)))
  return ice
}

function* waterRibbonSteps(ground: Ground, cell: number, seaLevel: number, seated: boolean, v2: boolean, item: PendingWaterRiver): Generator<SliceStep, THREE.BufferGeometry> {
  const { river: r, riverLine, riverBlendAt, spacing, carvedHead, halfWidths } = item
  return yield* riverSurfaceSteps(
    ground, riverLine, r.width + (v2 ? 2.5 : 1.5),
    slope => riverSpeed(slope, waterRiverMaxSpeed.value), spacing,
    {
      seat: seated || v2 ? seatLevel(r, riverBlendAt) : undefined,
      minY: seaLevel,
      alongSurface: true,
      bankTucked: v2,
      waterBanks: {
        cell, carvedHead, strip: item.strip, half: r.width / 2,
        flowingMouth: r.tributary && resolvedQualityProfile() !== 'mobile',
      },
      halfWidths,
    },
  )
}

interface PendingLavaRiver {
  name: string
  river: TerrainData['lava']['rivers'][number]
  riverLine: readonly (ConfluencePoint | { x: number; y: number; z: number })[]
  seated: boolean
}

/** One mesh of a lake, pool or stream. `ice`: the frozen surface to stand on, a `lake`'s or a stream's. */
interface BodyMesh {
  mesh: THREE.Mesh; body: string
  x: number; z: number; radius: number; top: number; bottom: number
  worldUv: boolean; collider?: RAPIER.Collider; ice?: AlpineIceGround; lake?: boolean
}

/**
 * Water that is laid while what it replaces still stands. `stay`: those of `meshes` that stand already and go on standing.
 * `stood`: after a stroke, every body there was, by name, for `lay` to take (another quality takes none of them).
 */
interface Replacement {
  steps: Generator<SliceStep, void>; meshes: BodyMesh[]; ice: AlpineIceGround; firstDraw: boolean
  stay: Set<BodyMesh>; stood?: Map<string, BodyMesh[]>
}

interface PendingInland {
  revision: number
  hot: boolean
  data: TerrainData
  ground: Ground
  seaLevel: number
  seated: boolean
  v2: boolean
  stillSpacing: number
  riverStep: number
  lip?: (x: number, z: number) => boolean
  stillAt?: (x: number, z: number) => number
  riverMaterial?: THREE.Material
  stills: PendingStillBody[]
  waterRivers: PendingWaterRiver[]
  lavaRivers: PendingLavaRiver[]
  needBankDress: boolean
}

/**
 * Is a circle on the ground wholly behind the camera? `dx`, `dz` run from the camera to its centre; `top` and
 * `bottom` are its heights above the camera; `f` is the way the camera looks. Looking up or down brings what is
 * above or below into view, so its height counts, and so does the planet's drop at that distance.
 */
function behindView(dx: number, dz: number, radius: number, top: number, bottom: number, fx: number, fy: number, fz: number, invR: number): boolean {
  const hd = dx * fx + dz * fz
  if (hd >= 0) return false
  const drop = invR > 0 ? (dx * dx + dz * dz) * 0.5 * invR : 0
  return hd * 0.75 + (fy >= 0 ? top : bottom - drop) * fy + radius * 1.35 < 0
}

export class Volcanics implements System {
  private readonly group = new THREE.Group()
  // Both looks of the sea are built once and swapped, so changing the sea is instant.
  private readonly lavaSea = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
  // Still lava lakes/pools carry settled confluence=(1,1) attributes and share the river material/pipeline.
  private readonly lavaRiver = createLavaMaterial({ river: true, shoreline: true, confluence: true })
  private readonly lavaStill = this.lavaRiver
  /** Where the lava rivers, pools and lake are, for everything that shades their banks (lavaBanks.ts, issue 401). */
  readonly banks = new LavaBankField()
  private banksEver = false
  /** Cooled lobes and clinker along the banks, and the embers and fumes off them: made the first time the banks are wanted. */
  private bankRocks: LavaBankRocks | null = null
  private bankEmbers: LavaBankEmbers | null = null
  /** The world the stones were planted for (its terrain data), so a rebuilt world replants. */
  private stonesFor: TerrainData | null = null
  /** Where the ground moved since the stones were planted. Null: another world, plant them all at once. */
  private stonesMoved: GroundTiles | null = null
  private stonesJob: LateJob | null = null
  /** The stones on the banks. `inPlay`: what a brush stroke moved is planted a slice a frame while the old ones stand (#542). */
  private makeBankDress(inPlay = false): void {
    if (!this.banksWanted) return
    this.bankRocks ??= new LavaBankRocks(this.group)
    this.bankEmbers ??= new LavaBankEmbers(this.group)
    const data = this.sampler.data
    if (this.stonesFor !== data) {
      this.stonesFor = data
      this.stonesJob?.drop()
      this.stonesJob = new LateJob(this.plantStones(this.bankRocks, data))
    }
    if (inPlay && this.stonesMoved) void this.stonesJob?.sliced()
    else this.stonesJob?.now()
  }

  private *plantStones(rocks: LavaBankRocks, data: TerrainData): Generator<SliceStep, void> {
    const res = data.resolution, half = data.size / 2, inv = 1 / data.cell
    yield* rocks.rebuildSteps(this.banks.current, {
      size: data.size,
      heightAt: (x, z) => this.sampler.heightAt(x, z),
      roadDistanceAt: (x, z) => {
        const ix = Math.min(res - 1, Math.max(0, Math.round((wrapCoord(x, data.size) + half) * inv)))
        const iz = Math.min(res - 1, Math.max(0, Math.round((wrapCoord(z, data.size) + half) * inv)))
        return data.roadDist[iz * res + ix]
      },
      // No clinker lobe in a lava cave's mouth or lane (#705).
      blocked: (x, z) => nearCavern(data, x, z, 4),
      world: data,
    }, data.seed, this.stonesMoved)
    // Ground that moved while these were planted is still to come.
    if (this.sampler.data === data) this.stonesMoved = new GroundTiles(data.size)
  }
  /** True once this world has lava banks and lava.bankStyle has been on: the ground's shader then carries them. */
  get banksWanted(): boolean {
    return this.banksEver ||= this.banks.active && bankStyleNow() > 0
  }
  // Sea water and unified inland water (still lakes/pools carry settled confluence=(1,1) attributes).
  private ocean?: ReturnType<typeof createWaterSurface>
  private singingOcean?: ReturnType<typeof createWaterSurface>
  private basinWater?: ReturnType<typeof createWaterSurface>
  private newSea!: ReturnType<typeof createWaterSurface>
  private river?: ReturnType<typeof createWaterSurface>
  private singingRiver?: ReturnType<typeof createWaterSurface>
  private newRiver!: ReturnType<typeof createWaterSurface>
  private get newStill() { return this.newRiver }
  private ascentLake: ReturnType<typeof createWaterSurface> | null = null
  private hasAscentLake = false
  /** A landlocked mountain-lake world's lakes and tarns (#762): the calm-lake look at their own height. */
  private calmLake: ReturnType<typeof createWaterSurface> | null = null
  private hasCalmLake = false
  /** The height field under every water surface, rebuilt with the terrain. */
  private bed: WaterBed | null = null
  private bedSource: { data: TerrainData; heights: Float32Array } | null = null
  private builtFrozen = seaFrozen()
  private builtGravity = worldGravity.value
  /** Quality level the clipmap and the lake, pool and river meshes were built for. */
  private bodyLevel = -1
  /** Strokes whose water is being laid. Each keeps the level it began with, and another level waits for it (`update`). */
  private strokes = 0
  private builtRiverSpeed = waterRiverMaxSpeed.value
  /** The sea level the bed texture and river mouths were built for. */
  private builtSea = 0
  private readonly mist = new WaterfallMist(this.group)
  private readonly fallMaterial = createFallMaterial()
  /** The sea near the camera: clipmap rings that follow the camera (clipmap.ts). */
  private clip: Clipmap | null = null
  private clipLevel = -1
  private apron: THREE.Mesh | null = null
  private readonly seaIce = createSeaIceMaterial()
  private readonly riverIce = frozenRiverMaterial()
  /** The same ice on the clipmap's rings. */
  private readonly seaIceClip = createSeaIceMaterial({ clipmap: true })
  /**
   * Open leads in a frozen sea (#892): the real sea surface, drawn only inside the leads (a second
   * clipmap on its own water material, masked by the same lead edges the ice is cut by), and the
   * submerged shelf and the walls as meshes of the lead edge's material. Neither exists on a world without leads.
   */
  private leadWater?: ReturnType<typeof createWaterSurface>
  private leadClip: Clipmap | null = null
  private leadShelf: { mesh: THREE.Mesh; tile: ShelfTile }[] = []
  /** The ice walls at the leads' edges, one mesh per tile, and their shared material (#892). */
  private leadWalls: { mesh: THREE.Mesh; tile: WallTile; radius: number }[] = []
  private leadEdgeMaterial: THREE.MeshStandardNodeMaterial | null = null
  private readonly wallImage = { ox: 0, oz: 0 }
  private leadRev = -1
  /** The plan the standing shelf and walls were made for, or -1. They outlive a change of quality, which changes neither. */
  private leadShapeRev = -1
  /**
   * Runs a first build of shaders where the player cannot see it: the settings veil in play, at once
   * under the loading cover (QualityController.preparePostChange, set by the terrain). With none set,
   * as in a test, the build is direct.
   */
  veil?: (label: string, apply: () => void) => void
  private leadBuildQueued = false
  /** Lake, pools and rivers, with their canonical centres, culling bounds, and whether their uvs are world metres. */
  private meshes: BodyMesh[] = []

  visitLensWater(visit: (mesh: THREE.Mesh, iceLine: number) => void): void {
    const line = this.laid?.iceLine ?? Infinity
    for (const { mesh, ice } of this.meshes) {
      if (!mesh.visible || ice) continue
      const m = mesh.material
      if (m === this.newRiver.material || m === this.ascentLake?.material || m === this.calmLake?.material) visit(mesh, line)
    }
  }
  private readonly named = new Map<string, number>()
  /** The body being laid. */
  private laying = ''
  private alpineIceGround = new AlpineIceGround()
  // Keep connected lakes, ribbons and ice on one tessellation until the whole replacement fits together.
  private replacement?: Replacement
  inlandIceHeightAt(x: number, z: number, normal?: THREE.Vector3): number {
    // The lake and the ice ribbons meeting it are one surface for wheels and the camera.
    if (!this.laid && !this.replacement) return -Infinity
    if (this.alpineIceGround.empty || !Number.isFinite(x) || !Number.isFinite(z)) return -Infinity
    const size = this.sampler.data.size
    return this.alpineIceGround.heightAt(wrapCoord(x, size), wrapCoord(z, size), normal)
  }
  private inlandWater = false
  private inlandLava = false
  private hasStillMesh = false
  /** The water in each seabed dome's moonpool (#542), apart from the world's own bodies. */
  private readonly moonpools: THREE.Mesh[] = []
  /** Hidden placeholder that has the moonpool's material compiled under cover at entry. */
  private moonpoolWarm: THREE.Mesh | null = null
  private hasRiverMesh = false
  private hasFalls = false
  private geyserActive = false
  private pendingInland: PendingInland | null = null
  private warmRevision = 0
  private warmInlandMesh: THREE.Mesh | null = null
  private readonly emitters: Emitters
  /** Flames, embers, shore sparks and wisps over a lava sea. */
  readonly ambient: LavaAmbient
  private readonly wind = { x: 0, y: 0, z: 0 }
  /** Where each vent is drawn now; empty forces a placement. */
  private placedVents: { x: number; z: number }[] = []
  private readonly geyser: GeyserPlume
  private cameraLed = false
  private sunLight: THREE.DirectionalLight | null = null
  private readonly sunDirScratch = new THREE.Vector3()
  private readonly sunColScratch = new THREE.Color()
  private lastSunPx = NaN
  private lastSunPy = NaN
  private lastSunPz = NaN
  private lastSunR = NaN
  private lastSunG = NaN
  private lastSunB = NaN
  private lastSunI = NaN
  private sunDirtyMask = 7
  private readonly drawnSeaOpts: Parameters<typeof updateDrawnSea>[0] = {
    level: 0, components: [], shoal: 0, cell: 1, near: false, liquid: 'water', camX: 0, camZ: 0, nearReach: 1.25,
  }
  /** Coarse 128x128 cell-minimum height table for skipping inner sea clipmap rings buried under land. */
  private minGroundGrid: Float32Array | null = null
  private readonly minGroundCells = 128
  private readonly minGroundInSquare = (cx: number, cz: number, halfExtent: number): number => {
    const grid = this.minGroundGrid
    if (!grid || !Number.isFinite(cx) || !Number.isFinite(cz) || !Number.isFinite(halfExtent)) return -Infinity
    const size = this.sampler.data.size
    if (halfExtent >= size * 0.45) return -Infinity
    const n = this.minGroundCells
    const half = size * 0.5
    const scale = n / size
    const x0 = Math.floor((cx - halfExtent + half) * scale)
    const x1 = Math.floor((cx + halfExtent + half) * scale)
    const z0 = Math.floor((cz - halfExtent + half) * scale)
    const z1 = Math.floor((cz + halfExtent + half) * scale)
    if (x1 - x0 >= n - 1 || z1 - z0 >= n - 1) return -Infinity
    const mask = n - 1
    let minH = Infinity
    for (let gz = z0; gz <= z1; gz++) {
      const row = (gz & mask) * n
      for (let gx = x0; gx <= x1; gx++) {
        const h = grid[row + (gx & mask)]
        if (h < minH) minH = h
      }
    }
    return minH
  }

  /**
   * `exposure` reports the camera exposure in use (it rises at night) and `dayExposure` the
   * daytime value, so the lava can hold its brightness on screen as the exposure climbs.
   */
  constructor(
    private readonly scene: THREE.Scene, private readonly sampler: HeightSampler,
    private readonly exposure: () => number = () => 1, private readonly dayExposure: () => number = () => 1,
    /** Wrapping follows this camera; without one everything stays in the canonical tile. */
    private readonly camera?: THREE.Camera,
    /** When true (opaque lobby cover with no world draw due), skip visual-only surface updates; buoyancy stays unaffected. */
    private readonly skipVisual?: () => boolean,
    private readonly world?: RAPIER.World,
    /** Defer heavy inland water/lava/bank visual mesh builds from synchronous boot into warmCpuDuringBatch() (#151). */
    private readonly deferInland = false,
    /** The caller runs `rebuildSteps()` itself, a piece at a time. */
    deferBuild = false,
    private readonly leavesInland: () => boolean = () => false,
  ) {
    this.group.name = 'volcanics'
    this.fallMaterial.name = 'Waterfall sheet'
    scene.add(this.group)
    this.emitters = new Emitters(scene)
    this.ambient = new LavaAmbient(scene)
    this.geyser = new GeyserPlume(this.group)
    if (!deferBuild) this.rebuild()
  }

  private clearWarmInlandMesh(): void {
    if (!this.warmInlandMesh) return
    this.group.remove(this.warmInlandMesh)
    this.warmInlandMesh.geometry.dispose()
    retire(this.warmInlandMesh)
    this.warmInlandMesh = null
  }

  /**
   * 1-triangle placeholder with the exact 8-attribute layout of buildStillSurface / buildRiverSurface
   * so covered precompile compiles Inland water or lava-surface during batch discovery while the real
   * inland meshes build inside warmCpuDuringBatch() (#151).
   */
  private ensureWarmInlandMesh(hot: boolean, spacing: number, material?: THREE.Material): void {
    this.clearWarmInlandMesh()
    const geometry = warmSurfaceGeometry()
    const mesh = new THREE.Mesh(geometry, material ?? (hot ? this.lavaRiver.material : this.newRiver.material))
    mesh.name = hot ? 'lava-inland-warm' : 'water-inland-warm'
    mesh.userData.spacing = spacing
    mesh.renderOrder = hot ? this.lavaStill.renderOrder : WATER_RENDER_ORDER
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.matrixAutoUpdate = false
    mesh.matrixWorldAutoUpdate = false
    mesh.updateMatrix()
    mesh.matrixWorld.copy(mesh.matrix)
    markStaticCurveTree(mesh)
    this.group.add(mesh)
    this.warmInlandMesh = mesh
  }

  /**
   * Seed LavaBankRocks with a single tiny warm disc (without marking stonesFor) so covered
   * precompile compiles the real Lava bank stones / embers / fumes shaders while the full world
   * stone placement builds in warmCpuDuringBatch() (#151).
   */
  private ensureBankDressWarm(): void {
    if (!this.banksWanted) return
    this.bankRocks ??= new LavaBankRocks(this.group)
    this.bankEmbers ??= new LavaBankEmbers(this.group)
    if (this.bankRocks.planted === 0) {
      this.bankRocks.rebuild(
        { strips: [], discs: [{ x: 0, z: 0, radius: 2, surface: 1 }], worldSize: 64 },
        { size: 64, heightAt: () => 0, roadDistanceAt: () => 1e6 },
        1,
      )
    }
  }

  drawEntryMist(draw: (root: THREE.Mesh) => void): void { this.mist.drawCovered(draw) }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    const mist = this.mist.coveredMesh
    if (mist) yield mist
    if (this.warmInlandMesh) yield this.warmInlandMesh
    // Cadence and strength can change in play. Prepare every caldera that can erupt.
    yield* this.geyserMeshes()
    yield* this.bankMeshes()
    // Open leads (#892): their water, one shelf tile and one wall tile, which share their materials with the rest.
    // They are hidden unless a lead is in sight. The covered draw shows them itself, and it comes after this list
    // is read, so nothing here may show them only for the moment they are handed over (#1019).
    for (const mesh of [this.leadClip?.group.children[0], this.leadShelf[0]?.mesh, this.leadWalls[0]?.mesh]) if (mesh) yield mesh as THREE.Mesh
  }

  private *geyserMeshes(): Iterable<THREE.Mesh> {
    const { settings, lava } = this.sampler.data
    if (this.flowsAreLava && !settings.dry && lava.lake && lava.lake.liquid !== 'water') yield* this.geyser.precompileMeshes()
  }

  private *bankMeshes(): Iterable<THREE.Mesh> {
    if (this.pendingInland && this.banksWanted && this.stonesFor !== this.sampler.data) {
      this.ensureBankDressWarm()
    } else {
      this.makeBankDress()
    }
    if (this.bankRocks) yield* this.bankRocks.precompileMeshes()
    if (this.bankEmbers) yield* this.bankEmbers.precompileMeshes()
  }

  /** Request the lead water on ice and the banks and geyser on Fire even out of sight. */
  *precompileLongestMeshes(): Iterable<THREE.Mesh> {
    if (this.sampler.data.settings.look === 0) {
      yield* this.bankMeshes()
      yield* this.geyserMeshes()
    }
    const water = this.leadClip?.group.children[0]
    if (water) yield water as THREE.Mesh
  }

  prepareClimb(behindVeil = false): void {
    // A paused world may still have the old level's water/clipmap geometry. Rebuild it before
    // covered quality discovery on every biome (not only volcanic worlds with vents), while
    // renderUpdate is skipped.
    if (Math.round(qualityLevel.value) !== this.bodyLevel) {
      // Out of sight nothing waits for a stroke: all of its water is laid here, and what was left of it gives up.
      if (this.strokes > 0) { this.rebuildSurfaces(false); this.flushPendingInland() }
      else this.update()
    }
    // A paused Ultra Shot has no play frames to finish the job.
    if (!behindVeil && this.replacement) this.advanceReplacement(true)
    // The new rings reuse the old materials. Select shore foam and the other shader
    // options before discovery, or the first renderUpdate builds them synchronously (#1130).
    this.newSea?.prepareQuality?.()
    this.newRiver?.prepareQuality?.()
    this.leadWater?.prepareQuality?.()
    this.ascentLake?.prepareQuality?.()
    this.calmLake?.prepareQuality?.()
    if (this.sampler.data.vents.length) this.emitters.prepareBatches()
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    this.prepareClimb(true)
    return this.precompileMeshes()
  }
  precompileFirstMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  prepareCoveredDraw(): void {
    // Entry skips renderUpdate. Plant pending vents, select the lava sea's real instance counts,
    // and ensure horizon-culled lake/pool/river/waterfall meshes are visible so covered discovery
    // compiles every liquid material up front.
    this.emitters.prepareBatches()
    this.ambient.prepareBatches(this.seaIsLava && !this.sampler.data.settings.dry)
    for (let i = 0; i < this.meshes.length; i++) this.meshes[i].mesh.visible = true
    if (this.warmInlandMesh) this.warmInlandMesh.visible = true
  }

  /** True when the sea is lava (world.seaKind 0). */
  get seaIsLava(): boolean {
    return worldSeaKind.value === 0
  }

  /** True when the lake, rivers and pools are lava: only on volcanic worlds. */
  get flowsAreLava(): boolean {
    return this.inlandLava
  }

  private groundFor(data: TerrainData, qualityOnly: boolean): WaterBed {
    // Heights are immutable between explicit rebuilds. Staged regeneration can replace
    // the sampler's data before it reaches the water rebuild.
    const source = this.bedSource
    if (qualityOnly && this.bed && this.minGroundGrid && source?.data === data && source.heights === data.heights &&
        this.bed.size === data.size && this.bed.texture.image.width === data.resolution - 1 &&
        seaSettled() && Object.is(this.bed.reference, seaLevel())) return this.bed

    const bed = buildBedTexture(data, seaLevel(), this.bed && source ? { bed: this.bed, heights: source.heights } : undefined)
    // Conservative cell minima let clipmap rings wholly buried under land skip draws.
    const nCells = this.minGroundCells
    const grid = this.minGroundGrid ?? (this.minGroundGrid = new Float32Array(nCells * nCells))
    grid.fill(Infinity)
    const res = data.resolution
    const spans = Math.max(1, res - 1)
    const spanScale = spans / nCells
    const heights = data.heights
    for (let gz = 0; gz < nCells; gz++) {
      const iz0 = Math.floor(gz * spanScale)
      const iz1 = Math.min(res - 1, Math.ceil((gz + 1) * spanScale))
      const row = gz * nCells
      for (let gx = 0; gx < nCells; gx++) {
        const ix0 = Math.floor(gx * spanScale)
        const ix1 = Math.min(res - 1, Math.ceil((gx + 1) * spanScale))
        let minH = Infinity
        for (let iz = iz0; iz <= iz1; iz++) {
          const base = iz * res
          for (let ix = ix0; ix <= ix1; ix++) {
            const h = heights[base + ix]
            if (h < minH) minH = h
          }
        }
        grid[row + gx] = minH
      }
    }
    setWaterSplitBed(null)
    deferTextureDispose(this.bed?.texture)
    this.bedSource = { data, heights }
    return bed
  }

  /**
   * The water standing in each seabed dome's moonpool (#542): a flat calm disc at the pocket's
   * inner level, in the inland still water's material, so a vehicle climbing out meets a surface
   * rather than a hole and one looking down sees water. Like a lake it keeps the water's own draw
   * order. Its material is compiled at entry while the seabed dome is on (moonpoolWarm), so building
   * one in play only lays geometry. Replaces whatever moonpools there were.
   */
  setMoonpools(pools: readonly { x: number; y: number; z: number; radius: number }[]): void {
    for (const mesh of this.moonpools) { this.group.remove(mesh); mesh.geometry.dispose(); retire(mesh) }
    this.moonpools.length = 0
    if (this.flowsAreLava && !this.inlandWater) return
    const ground = { heightAt: (x: number, z: number) => this.sampler.heightAt(x, z) }
    for (const p of pools) {
      const mesh = new THREE.Mesh(buildStillSurface(ground, p.x, p.y, p.z, p.radius, 2, undefined, true), this.newStill.material)
      mesh.name = 'water-moonpool'
      mesh.userData.spacing = 2
      mesh.renderOrder = WATER_RENDER_ORDER
      mesh.matrixAutoUpdate = false
      mesh.matrixWorldAutoUpdate = false
      mesh.updateMatrix()
      mesh.matrixWorld.copy(mesh.matrix)
      markStaticCurveTree(mesh)
      this.group.add(mesh)
      this.moonpools.push(mesh)
    }
  }

  /** Keeps (or drops) the moonpool's hidden placeholder, so its pipeline is built under cover. */
  private warmMoonpool(want: boolean): void {
    if (want === !!this.moonpoolWarm) return
    if (this.moonpoolWarm) {
      this.group.remove(this.moonpoolWarm)
      this.moonpoolWarm.geometry.dispose()
      retire(this.moonpoolWarm)
      this.moonpoolWarm = null
      return
    }
    const mesh = new THREE.Mesh(warmSurfaceGeometry(), this.newStill.material)
    mesh.name = 'water-moonpool-warm'
    mesh.userData.spacing = 2
    mesh.renderOrder = WATER_RENDER_ORDER
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.matrixAutoUpdate = false
    mesh.matrixWorldAutoUpdate = false
    mesh.updateMatrix()
    mesh.matrixWorld.copy(mesh.matrix)
    markStaticCurveTree(mesh)
    this.group.add(mesh)
    this.moonpoolWarm = mesh
  }

  /** What the lakes and rivers standing were made from, besides the ground itself. */
  private laid: { water: ReturnType<typeof waterPlan>; gravity: number; speed: number; level: number; sea: number; iceLine: number } | null = null

  /**
   * Explicit rebuilds always replace the ground, even if the sampler is unchanged. `changed`: where a
   * reshape moved it (null: another world). Water on ground that did not move stays as it is, over a new
   * bed (#542), and where only some did, the lakes and streams elsewhere stay. True when all of it stayed.
   */
  rebuild(changed: GroundTiles | null = null): boolean { return drain(this.reshapeSteps(changed)) }

  /**
   * `rebuild`, a piece at a time where a stroke moved some of the water: what stood stays until all of the new is laid. One
   * stroke across a stream on Alpine held a frame for 283 ms at a phone's speed (#542). Everything else is one piece.
   */
  *reshapeSteps(changed: GroundTiles | null): Generator<SliceStep, boolean> {
    const data = this.sampler.data, was = this.laid, water = waterPlan(data), iceLine = alpineIceLine(data, seaFrozen())
    this.stonesMoved = changed && this.stonesMoved?.size === data.size ? this.stonesMoved.add(changed) : null
    const standing = changed && was && this.bed && !this.pendingInland && !this.replacement && was.gravity === worldGravity.value && was.speed === waterRiverMaxSpeed.value
      && was.level === Math.round(qualityLevel.value) && Object.is(was.sea, seaLevel()) && seaSettled() && was.iceLine === iceLine
      ? was.water : null
    if (changed && standing && sameValue(standing, water, true) && !waterOn(changed, data)) {
      this.bed = this.groundFor(data, false)
      for (const w of [this.newSea, this.newRiver, this.lavaSea, this.lavaRiver, this.calmLake, this.ascentLake, this.leadWater]) w?.setBed(this.bed)
      this.newSea.setCanopy?.(data)
      if (this.hasCalmLake) this.calmLake?.setCanopy?.(data)
      setWaterSplitBed(this.bed)
      this.ambient.setBed(this.bed)
      this.reground(changed)
      return true
    }
    const moved = changed && standing && sameValue({ ...standing, lava: null }, { ...water, lava: null }, true) ? movedWater(standing.lava, data.lava, data.size)?.add(changed) : null
    if (moved) yield* this.surfaceSteps(false, moved)
    else drain(this.surfaceSteps(false))
    return false
  }

  /** All of it, a piece at a time: a new world. */
  rebuildSteps(): Generator<SliceStep, void> { this.stonesMoved = null; return this.surfaceSteps(false) }

  /** The sea and its leads stood while the ground under them was shaped. */
  private reground(changed: GroundTiles): void {
    this.clip?.reground(movedShore(changed, this.sampler.data, this.builtSea + 1))
    this.placedCamX = NaN
  }

  private addMesh(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    worldUv: boolean,
    spacing: number,
    order: number,
    hot: boolean,
    frozen?: Pick<BodyMesh, 'collider' | 'ice' | 'lake'>,
  ): void {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.userData.spacing = spacing
    // Ice takes the sun's shadows like the snow beside it; water and lava do not (#1026). The sea's rings and
    // apron follow the same rule, so all the ice keeps to one shader.
    mesh.receiveShadow = material === this.seaIce || material === this.riverIce
    mesh.renderOrder = (hot ? this.lavaStill.renderOrder : WATER_RENDER_ORDER) + order
    // A river or fall sheet lies at or over still water by its order (RIVER_OVER_STILL, FALL_OVER_RIVER),
    // from above. From under the sea or a still lake it is on the far side of the surface and must draw
    // before it, as every transparent thing there does (#738). Tag flowing river ribbons separately from
    // falling curtains so when the camera dives beneath a river itself, that overhead river keeps its
    // water order while waterfalls, mist, spray, and above-water vehicle parts draw before it.
    // Still bodies share the river's material but are laid in world UVs; a lake keeps the water's own order.
    const isWaterRiver = !hot && !worldUv && (material === this.newRiver.material || material === this.calmLake?.material)
    if (isWaterRiver) mesh.userData.waterRiverSheet = true
    mesh.matrixAutoUpdate = false
    mesh.matrixWorldAutoUpdate = false
    mesh.updateMatrix()
    mesh.matrixWorld.copy(mesh.matrix)
    markStaticCurveTree(mesh)
    geometry.computeBoundingSphere()
    geometry.computeBoundingBox()
    const bs = geometry.boundingSphere!
    const bb = geometry.boundingBox!
    const c = bs.center
    const item: BodyMesh = { mesh, x: c.x, z: c.z, radius: bs.radius, top: bb.max.y, bottom: bb.min.y, worldUv, body: this.laying, ...frozen }
    if (this.replacement) {
      frozen?.collider?.setEnabled(false)
      this.replacement.meshes.push(item)
    } else {
      this.meshes.push(item)
      this.mountInland(item)
    }
  }

  private mountInland({ mesh }: BodyMesh): void {
    // A spring pool's ice lies over its stream's by its order too (#1383).
    const over = mesh.material === this.riverIce && mesh.renderOrder > WATER_RENDER_ORDER
    if (over || mesh.userData.waterRiverSheet || mesh.material === this.fallMaterial) registerAcrossWater(mesh, 'above')
    this.group.add(mesh)
  }

  /** A name for a body that it has again after a reshape. Two in one place are told apart by their order. */
  private nameBody(kind: string, { x, z }: { x: number; z: number }, radius: number): string {
    const name = `${kind} ${x} ${z} ${radius}`, before = this.named.get(name) ?? 0
    this.named.set(name, before + 1)
    return before ? `${name} ${before}` : name
  }

  /**
   * Lay one body of inland water, or take it as it stands where a reshape moved neither its ground nor its water. One
   * stroke by a stream used to make every lake, stream and sheet of ice in the world again: 140 ms of a frame on Glacial
   * (#542). True when it was laid.
   */
  private *lay(name: string, touched: boolean, make: () => Generator<SliceStep, void> | void): Generator<SliceStep, boolean> {
    const next = this.replacement, stood = touched ? undefined : next?.stood?.get(name)
    if (next && stood) {
      next.stood!.delete(name)
      for (const m of stood) { next.meshes.push(m); next.stay.add(m); if (m.ice) next.ice.merge(m.ice) }
      return false
    }
    this.laying = name
    try { const steps = make(); if (steps) yield* steps } finally { this.laying = '' }
    return true
  }

  private buildPendingStill(p: PendingInland, body: PendingStillBody): void {
    drain(this.lay(body.name, true, () => this.layPendingStill(p, body)))
  }

  private layPendingStill(p: PendingInland, body: PendingStillBody): void {
    const geom = buildStillSurface(
      p.ground, body.x, body.y, body.z, body.radius, body.spacing,
      body.useLip ? p.lip : undefined, body.calm, body.minY,
    )
    this.addMesh(geom, p.hot ? this.lavaStill.material : this.newStill.material, true, body.spacing, 0, p.hot)
    this.hasStillMesh = true
  }

  private buildPendingWaterRiver(p: PendingInland, item: PendingWaterRiver): void {
    const { spacing } = item
    const ribbon = drain(waterRibbonSteps(p.ground, p.data.cell, p.seaLevel, p.seated, p.v2, item))
    drain(this.lay(item.name, true, () => this.addMesh(ribbon, p.riverMaterial ?? this.newRiver.material, false, spacing, p.seated ? RIVER_OVER_STILL : 0, false)))
    this.hasRiverMesh = true
  }

  private buildPendingLavaRiver(p: PendingInland, item: PendingLavaRiver): void {
    drain(this.lay(item.name, true, () => this.layPendingLavaRiver(p, item)))
  }

  private layPendingLavaRiver(p: PendingInland, item: PendingLavaRiver): void {
    const { river: r, riverLine, seated } = item
    if (seated) {
      const stillAt = p.stillAt!
      const ribbon = p.v2
        ? buildRiverSurface(p.ground, riverLine, r.width + 2.5, () => 0, p.riverStep, {
          seat: seatLevel(r, stillAt),
          minY: p.seaLevel,
          alongSurface: true,
          bankTucked: true,
          lavaBanks: { cell: p.data.cell },
          skirt: 1.25,
          halfWidths: computeContainedHalfWidths(p.ground, riverLine, r.width * 0.5, stillAt, true, true),
        })
        : buildRiverSurface(p.ground, riverLine, r.width + 1.5, () => 0, p.riverStep, {
          seat: seatLevel(r, stillAt),
          minY: p.seaLevel,
          alongSurface: true,
        })
      if (!p.v2) clearCascadeBed(ribbon, false, r.width * 0.5)
      this.addMesh(joinLava(ribbon, p.data, r, p.seaLevel), this.lavaRiver.material, false, p.riverStep, 0, true)
      this.hasRiverMesh = true
      return
    }
    const ribbon = buildRiverSurface(p.ground, riverLine, r.width + 1.5, () => 0, p.riverStep, { minY: p.seaLevel })
    this.addMesh(joinLava(ribbon, p.data, r, p.seaLevel), this.lavaRiver.material, false, p.riverStep, 0, true)
    this.hasRiverMesh = true
  }

  private finishPendingInland(): void {
    this.pendingInland = null
    this.clearWarmInlandMesh()
    this.placedCamX = NaN
    this.placedCamZ = NaN
    this.placedSeaLevel = NaN
    this.place()
  }

  private *pendingSteps(p: PendingInland): Generator<SliceStep, void> {
    while (p.stills.length > 0) { this.buildPendingStill(p, p.stills.shift()!); yield }
    while (p.waterRivers.length > 0) { this.buildPendingWaterRiver(p, p.waterRivers.shift()!); yield }
    while (p.lavaRivers.length > 0) { this.buildPendingLavaRiver(p, p.lavaRivers.shift()!); yield }
    if (p.needBankDress) {
      p.needBankDress = false
      this.makeBankDress()
    }
  }

  private flushPendingInland(): void {
    if (!this.pendingInland) return
    drain(this.pendingSteps(this.pendingInland))
    this.finishPendingInland()
  }

  /** Spend at most one body or a short slice of planning per drawn frame, independent of physics ticks. */
  private advanceReplacement(immediate = false): void {
    const next = this.replacement
    // A stroke's is laid with the rest of its ground (`reshapeSteps`).
    if (!next || next.stood) return
    // The sea clipmap and apron already cost a frame of work on a level change.
    if (!immediate && next.firstDraw) { next.firstDraw = false; return }
    const start = performance.now(), count = next.meshes.length
    while (!next.steps.next().done) {
      if (!immediate && (next.meshes.length !== count || performance.now() - start >= 2)) return
    }
    this.showReplacement(next)
  }

  /** The new water in place of the old, all of it in one frame, but for the bodies that stay. */
  private showReplacement(next: Replacement): void {
    this.releaseInland(this.meshes.filter(m => !next.stay.has(m)))
    this.replacement = undefined
    this.meshes = next.meshes
    this.alpineIceGround = next.ice
    for (const item of this.meshes) {
      if (next.stay.has(item)) continue
      item.collider?.setEnabled(true)
      this.mountInland(item)
    }
    if (next.stood) {
      const laid = (kind: string) => this.meshes.some(m => m.body.startsWith(kind)), wears = (water: { material: THREE.Material } | null) => this.meshes.some(m => m.mesh.material === water?.material)
      this.hasStillMesh = laid('still')
      this.hasRiverMesh = laid('stream')
      this.hasCalmLake = wears(this.calmLake)
      this.hasAscentLake = wears(this.ascentLake)
      this.emitters.clear()
      this.placedVents = []
    }
    this.noteLaid()
    this.placedCamX = NaN
    this.place()
  }

  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    for (const label of this.warmInlandSteps()) await yieldFrame(label)
    // Where the lava is, round the arrival: all of it in the first frame of play stood still for 0.4 s on a phone (#1343).
    const at = this.camera?.position
    if (at && this.banksWanted) await new LateJob(this.banks.fillSteps(at.x, at.z)).covered(yieldFrame, 'Mapping lava banks')
    // The lobby skips renderUpdate. Fit the banks and liquid effects to the dive camera
    // while shaders compile, without advancing simulation or the particle clocks.
    if (at && this.laid && this.sampler.data.settings.look === 0 && !this.pendingInland && !this.replacement) {
      this.syncLiquidDraw(0)
    }
  }

  /** Entry and crossing pause before each piece of the same job used for quality changes. */
  private *warmInlandSteps(): Generator<string, void> {
    const p = this.pendingInland
    if (!p) return
    const job = this.pendingSteps(p)
    do {
      if (p.stills.length) yield p.hot ? 'Building lava lakes' : 'Building inland water'
      else if (p.waterRivers.length) yield 'Building inland rivers'
      else if (p.lavaRivers.length) yield 'Building lava rivers'
      else if (p.needBankDress) yield 'Building lava banks'
      if (p.revision !== this.warmRevision || this.pendingInland !== p) return
    } while (!job.next().done)
    this.finishPendingInland()
  }

  /** Map the banks a tile at a time before letting the first draw take over. */
  *slowSteps(): Generator<SliceStep, void> {
    const at = this.camera?.position
    if (at && this.pendingInland && this.banksWanted) yield* this.banks.fillSteps(at.x, at.z)
    for (const _ of this.warmInlandSteps()) yield
  }

  private rebuildSurfaces(qualityOnly: boolean): void {
    drain(this.surfaceSteps(qualityOnly))
  }

  /** A live arrival can finish building a river before the veil switches the ocean.
   * Switch its pools, ribbons and warm-up triangle together, leaving Alpine lakes alone. */
  private selectRiver(singing: boolean): void {
    const river = singing ? this.singingRiver ??= createWaterSurface('singing-river')
      : this.river ??= createWaterSurface('river')
    if (river === this.newRiver) return
    const previous = this.newRiver?.material
    this.newRiver = river
    river.material.name = 'Inland water'
    this.sunDirtyMask |= 4
    if (!previous) return
    const swap = (mesh: THREE.Mesh) => {
      if (mesh.material !== previous) return
      mesh.material = river.material
      markStaticCurveTree(mesh)
    }
    if (this.warmInlandMesh) swap(this.warmInlandMesh)
    if (this.moonpoolWarm) swap(this.moonpoolWarm)
    for (const mesh of this.moonpools) swap(mesh)
    for (const { mesh } of this.meshes) swap(mesh)
    if (this.replacement) for (const { mesh } of this.replacement.meshes) swap(mesh)
  }

  /** `moved`: where the ground or the water of the same world is not as it was. Null: lay everything. */
  private *surfaceSteps(qualityOnly: boolean, moved: GroundTiles | null = null): Generator<SliceStep, void> {
    if (!moved) this.laid = null
    const data = this.sampler.data
    // Never defer the first visible set or carry surfaces into a different world.
    const replace = qualityOnly && this.deferInland && !this.skipVisual?.() && !this.pendingInland &&
      this.meshes.length > 0 && this.bedSource?.data === data && this.bedSource.heights === data.heights
    this.clear(!!moved, replace || !!moved)
    const steps = this.laySurfaces(qualityOnly, moved, replace), revision = this.warmRevision
    if (moved) this.strokes++
    try {
      for (let step = steps.next(); !step.done; step = steps.next()) {
        yield step.value
        // Another gravity or another world came between two pieces, and has laid this water too.
        if (moved && this.warmRevision !== revision) return
      }
    } finally {
      steps.return()
      if (moved) this.strokes--
    }
    // A replacement is laid once it stands (`showReplacement`). A stroke before that lays everything.
    if (!this.replacement && !moved) this.noteLaid()
  }

  /**
   * What stands now, on the ground it was laid on. The sampler may hold the next ground already: a stroke swaps it some
   * frames before its water is laid again, and a change of quality can finish in between.
   */
  private noteLaid(): void {
    const { data } = this.bedSource!
    this.laid = { water: waterPlan(data), gravity: this.builtGravity, speed: this.builtRiverSpeed, level: this.bodyLevel, sea: this.builtSea, iceLine: alpineIceLine(data, this.builtFrozen) }
  }

  private *laySurfaces(qualityOnly: boolean, moved: GroundTiles | null, replace: boolean): Generator<SliceStep, void> {
    if (!replace && !moved) setRiverBed(this.scene, [], 0, 0)
    const data: TerrainData = this.sampler.data
    const ground: Ground = { size: data.size, heightAt: (x, z) => this.sampler.heightAt(x, z) }

    this.builtFrozen = seaFrozen()
    this.builtGravity = worldGravity.value
    this.builtRiverSpeed = waterRiverMaxSpeed.value
    const palette = paletteFor(data.settings.look)
    this.fallMaterial.color.set(palette.seaShallow)
    yield
    this.bed = this.groundFor(data, qualityOnly)
    yield
    this.builtSea = this.bed.reference
    const bed = this.bed, lake = hasMountainLakeWater(data)
    const selectSea = (water: ReturnType<typeof createWaterSurface>) => {
      if (this.newSea !== water) this.sunDirtyMask |= 1
      this.newSea = water
      if (lake) water.setColours(0x2e5f52, 0x0a2c35) // Clear mountain lake (#762).
      else water.setColours(palette.seaShallow, palette.seaDeep)
      water.setBed(bed)
      water.setCanopy?.(data)
      water.setWaveSource(() => { SEA_BODY.frozen = waterSeaFrozen.value; return liquidWaves(SEA_BODY) })
      this.selectRiver(water === this.singingOcean)
      this.newRiver.setColours(palette.seaShallow, palette.seaDeep)
      this.newRiver.setBed(bed)
      this.newRiver.setWaveSource(() => liquidWaves(INLAND_BODY))
      this.newRiver.setIceLine(Math.fround(alpineIceLine(data, this.builtFrozen)))
    }
    // Match the whale family's habitat even if the host later thaws the sea.
    const sings = isFeaturePermitted(resolveBiomeContext({ settings: data.settings, seaKind: 1, seaFrozen: false }), 'fauna:tropic-sea')
    if (lake) selectSea(this.basinWater ??= createWaterSurface('sea', true))
    else if (!sings) selectSea(this.ocean ??= createWaterSurface('sea'))
    else if (this.singingOcean || !this.veil) selectSea(this.singingOcean ??= createWaterSurface('singing-sea'))
    else {
      // During entry the veil applies immediately. A live rebuild keeps the plain
      // ocean until the covered draw can prepare both the clipmap and the horizon.
      const revision = this.warmRevision
      this.veil('Preparing the Tropic sea', () => {
        if (revision !== this.warmRevision || this.sampler.data !== data) return
        selectSea(this.singingOcean ??= createWaterSurface('singing-sea'))
        if (this.clip && this.apron && !this.seaIsLava && !seaFrozen()) {
          this.clip.material = this.apron.material = this.newSea.material
          markStaticCurveTree(this.clip.group)
          markStaticCurveTree(this.apron)
        }
      })
      if (!this.singingOcean) selectSea(this.ocean ??= createWaterSurface('sea'))
    }
    // A water world with the seabed dome on compiles the moonpool's water at entry (#542).
    this.warmMoonpool(seabedDome.value && !data.settings.dry && (worldSeaKind.value as number) !== 0)
    setWaterSplitBed(this.bed)
    this.ambient.setBed(this.bed)
    // Every surface shows the shared field for its body (liquidWaves.ts): what floats and what is
    // drawn are the same surface. Lava has one field everywhere.
    for (const l of [this.lavaSea, this.lavaRiver]) { l.setBed(this.bed); l.setWaveSource(() => liquidWaves(LAVA_BODY)) }
    const seaMaterial = this.seaMaterial()
    if (moved) {
      this.leadWater?.setBed(this.bed)
      if (this.hasCalmLake) { this.calmLake?.setBed(this.bed); this.calmLake?.setCanopy?.(data) }
      if (this.hasAscentLake) this.ascentLake?.setBed(this.bed)
      this.reground(moved)
    }
    // A dry world (the Moon) has no sea, however deep its craters: draw none of it. Nor a landlocked
    // one (#762), whose sea lies below all its ground: nothing would rasterise under the planet.
    else if (!data.settings.dry && !isLandlocked(data.settings)) {
      this.clipLevel = Math.round(qualityLevel.value)
      const layout = clipmapLayoutFor(this.clipLevel)
      const seaOrder = this.seaIsLava ? this.lavaSea.renderOrder : WATER_RENDER_ORDER
      // The camera follows this sea between steps. Give it the clip and its apron together.
      const clip = new Clipmap(layout, seaMaterial === this.seaIce ? this.seaIceClip : seaMaterial)
      try {
        if (seaMaterial === this.seaIce) clip.setIceGround(this.sampler)
        clip.receiveShadow = seaMaterial === this.seaIce
        clip.renderOrder = seaOrder
        markStaticCurveTree(clip.group)
        yield
        const apron = new THREE.Mesh(apronGeometry(ground, clipmapReach(layout)), seaMaterial)
        bakeIceShore(apron.geometry)
        apron.receiveShadow = seaMaterial === this.seaIce
        apron.renderOrder = seaOrder
        apron.frustumCulled = false
        apron.matrixAutoUpdate = false
        apron.matrixWorldAutoUpdate = false
        apron.updateMatrix()
        apron.matrixWorld.copy(apron.matrix)
        markStaticCurveTree(apron)
        this.apron = apron
        this.clip = clip
        this.placedCamX = NaN
        this.group.add(clip.group, apron)
      } finally {
        if (this.clip !== clip) clip.dispose()
      }
    }
    yield
    if (this.veilsLeadWater()) this.syncLeadWater()
    else if (!this.leadWaterStands()) yield* this.leadWaterSteps()
    yield

    if (!moved) this.bodyLevel = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const steps = this.inlandSteps(data, ground, this.bodyLevel, qualityOnly, moved)
    if (replace) {
      this.replacement = { steps, meshes: [], ice: new AlpineIceGround(), firstDraw: true, stay: new Set() }
      this.place()
    } else if (moved) {
      const stood = new Map<string, BodyMesh[]>()
      for (const m of this.meshes) if (m.body) stood.set(m.body, [...stood.get(m.body) ?? [], m])
      const next = this.replacement = { steps, meshes: [], ice: new AlpineIceGround(), firstDraw: false, stay: new Set<BodyMesh>(), stood }
      try {
        yield* steps
        this.showReplacement(next)
      } finally {
        if (this.replacement === next) { this.replacement = undefined; this.releaseInland(next.meshes.filter(m => !next.stay.has(m))) }
      }
    } else yield* steps
  }

  private *inlandSteps(data: TerrainData, ground: Ground, level: number, qualityOnly: boolean, moved: GroundTiles | null): Generator<SliceStep, void> {
    this.inlandLava = hasInland(data, 'lava')
    this.inlandWater = hasInland(data, 'water')
    // Keep the original river indices for the draped lines and their seat profiles.
    if (this.inlandWater || !this.inlandLava) yield* this.liquidSteps(data, ground, level, qualityOnly, moved, false)
    if (this.inlandLava) yield* this.liquidSteps(data, ground, level, qualityOnly, moved, true)
  }

  private *liquidSteps(data: TerrainData, ground: Ground, level: number, qualityOnly: boolean, moved: GroundTiles | null, hot: boolean): Generator<SliceStep, void> {
    const lava = data.lava
    const fallback = defaultLiquid(data.settings)
    const matches = (p: { liquid?: 'lava' | 'water' }) => ((p.liquid ?? fallback) === 'lava') === hot
    const mixed = this.inlandLava && this.inlandWater
    // Another tessellation of the same water: its banks, its bed and its mist stay as they are.
    const finer = !!this.replacement && !moved
    // Issue 289 (previewParams.ts riverSeating): rivers lie in the ground under them across
    // their width, lava rivers are draped like water ones, and a ribbon carries the weights
    // that blend it into the still liquid it meets. Off, every ribbon is built as before.
    const seated = !!data.settings.riverSeating
    const v2 = !!data.settings.waterwaysV2
    // Seated, a lake's or pool's rim lies on the ground where its lip is low, but for a river's way in or out.
    const crossing = riverCrossing(lava)
    const lip = seated ? (x: number, z: number) => !crossing(x, z) : undefined
    // Mesh spacing for lakes, pools and rivers: fine enough near the player's level of detail to
    // carry their waves (see surface.ts WaveSource). Quality 0 Minimal .. 5 Ultra.
    const stillSpacing = [4, 3, 2, 1.5, 1, 0.75][level]
    const riverStep = [4, 3, 2.5, 2, 1.5, 1][level]
    const iceLine = Math.fround(alpineIceLine(data, this.builtFrozen))
    // Frozen Alpine / ice worlds build alpineIceGround + Rapier trimesh colliders synchronously so
    // inlandIceHeightAt() is populated before the first physics step (#572).
    const defer = !mixed && this.deferInland && (!qualityOnly || finer) && !moved && (iceLine === Infinity || hot)
    // The frozen lakes and pools alone. They are all laid before the first stream.
    const bodies = this
    let lakes: AlpineIceGround | undefined
    const lakeIce = () => lakes ??= (this.replacement?.meshes ?? this.meshes).reduce((all, m) => m.lake && m.ice ? all.merge(m.ice) : all, new AlpineIceGround())
    const poolTouched = (x: number, z: number, radius: number) => !moved || poolOn(moved, { x, z, radius })
    // Splitting at the ice line, the drift along the shore and the solid ice are each a piece of their own (#866).
    // `spring`: the pool a stream starts in. It is one body with the stream, so it wears the stream's ice, thins out
    // at its banks the same way and lies over it with no line between. In a lake's ice, with the stream's cut away
    // under it, it lay across its own stream as a hard white slab (#1383).
    const add = function* (geometry: THREE.BufferGeometry, material: THREE.Material, worldUv: boolean, spacing = stillSpacing, order = 0, spring = false): Generator<SliceStep, void> {
      if (iceLine === Infinity || hot) {
        bodies.addMesh(geometry, material, worldUv, spacing, order, hot)
        return
      }
      // A still basin has one phase, including its tucked-down shore skirt. A river uses
      // the actual ribbon elevation at each point, so high and low reaches share a boundary.
      const { ice, water } = worldUv
        ? (geometry.getAttribute('position').getY(0) >= iceLine ? { ice: geometry, water: undefined } : { ice: undefined, water: geometry })
        : yield* splitWaterAtIceLineSteps(geometry, iceLine)
      yield
      // Clipping creates new vertices on the snowline. The terrain below
      // an intersection is not necessarily on the interpolated bed plane.
      if (ice && water) {
        for (const part of [ice, water]) {
          const pos = part.getAttribute('position'), edge = part.getAttribute('edge')
          const bed = part.getAttribute('groundHeight')
          for (let i = 0; i < pos.count; i++) {
            if (pos.getY(i) !== iceLine) continue
            const y = ground.heightAt(pos.getX(i), pos.getZ(i))
            bed.setX(i, y)
            if (y >= iceLine) edge.setX(i, 0)
          }
        }
      }
      let laid = !!ice
      if (ice && spring) thinPoolIce(ice)
      else if (ice && !worldUv) laid = tuckStreamIce(ice, lakeIce(), ground, IN_STILL)
      if (ice && !laid) ice.dispose()
      if (ice && laid) {
        // At a frozen mouth the other surface is the sea ice, not the seabed.
        // Feed that clearance to the existing depth fade so the last row
        // disappears into the sheet without moving the river or its collider.
        if (!worldUv && bodies.builtFrozen && !data.settings.dry && !isLandlocked(data.settings)) {
          const bed = ice.getAttribute('groundHeight')
          for (let i = 0; i < bed.count; i++) {
            if (bed.getX(i) < bodies.builtSea) bed.setX(i, bodies.builtSea)
          }
        }
        bakeIceShore(ice, worldUv && !spring ? bodies.sampler : undefined)
        yield
        // Lake ice is flat and needs none. With them it would compile a shader of its own, apart from the sea's (#1019).
        if (!worldUv || spring) ice.computeVertexNormals()
        yield
        const surface = new AlpineIceGround().add(ice), iceGround = bodies.replacement?.ice ?? bodies.alpineIceGround
        iceGround.merge(surface)
        const positions = ice.getAttribute('position')
        const index = ice.getIndex()
        const indices = index ? Uint32Array.from(index.array) : Uint32Array.from({ length: positions.count }, (_, i) => i)
        const collider = bodies.world?.createCollider(
          RAPIER.ColliderDesc.trimesh(Float32Array.from(positions.array), indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            .setFriction(bodies.builtFrozen ? surfaceSeaIceFriction.value : INLAND_ICE_FRICTION),
        )
        if (collider) markTerrainFloor(collider)
        // A spring's pool is not a lake: its stream's ice runs on under it, and must not be cut away there (#1383).
        bodies.addMesh(ice, worldUv && !spring ? bodies.seaIce : bodies.riverIce, false, spacing, spring ? RIVER_OVER_STILL : 0, hot, { collider, ice: surface, lake: worldUv && !spring })
      }
      if (water) bodies.addMesh(water, material, worldUv, spacing, order, hot)
      if (geometry !== ice && geometry !== water) geometry.dispose()
    }
    const seaLevel = data.settings.dry || isLandlocked(data.settings) ? -Infinity : this.builtSea
    // A deep hall keeps the height grid above it. Sample the same bed as the wheels.
    for (const c of data.caverns ?? []) if (c.pools) for (const p of c.pools) {
      if (!matches(p) || p.surface <= seaLevel + 0.02) continue
      const bed = { heightAt: (x: number, z: number) => cavernPoolBed(p, x, z) }
      yield* this.lay(this.nameBody('still', p, p.radius), poolTouched(p.x, p.z, p.radius), () => {
        const disc = buildStillSurface(bed, p.x, p.surface, p.z, p.radius, stillSpacing, undefined, true)
        disc.userData.hallIce = true
        return add(disc, hot ? this.lavaStill.material : this.newStill.material, true)
      })
      this.hasStillMesh = true
    }
    if (!hot) {
      if (!finer && !mixed) {
        this.banks.setSources({ strips: [], discs: [], worldSize: data.size })
        this.stonesFor = null
        this.stonesJob?.drop()
        this.bankRocks?.rebuild(this.banks.current, { size: data.size, heightAt: () => 0, roadDistanceAt: () => 1e6 }, data.seed)
      }
      // Receiving water for a river's mouth: the lake, a pool or the sea, never a river.
      const aboveSea = (surface: number) => data.settings.dry > 0 || surface > seaLevel + 0.02
      const pendingStills: PendingStillBody[] = []
      // Water: still surfaces with the bed under them, rivers at their true surface.
      // Skip inland pool or lake discs submerged at/below ocean sea level (#518).
      const still = this.newStill.material
      const queueStill = function* (x: number, y: number, z: number, radius: number, useLip: boolean, calm: boolean, material: THREE.Material = still, spring?: 'hall' | 'stream'): Generator<SliceStep, void> {
        const name = bodies.nameBody('still', { x, z }, radius)
        if (defer && material === still) {
          pendingStills.push({ name, x, y, z, radius, spacing: stillSpacing, useLip, calm, minY: seaLevel })
        } else {
          yield* bodies.lay(name, poolTouched(x, z, radius), () => {
            const disc = buildStillSurface(ground, x, y, z, radius, stillSpacing, useLip ? lip : undefined, calm, seaLevel)
            if (spring === 'hall') disc.userData.hallIce = true
            return add(disc, material, true, stillSpacing, 0, spring === 'stream')
          })
          bodies.hasStillMesh = true
        }
      }
      // A landlocked mountain-lake world's lakes and tarns wear the calm-lake look at their own height
      // (#762): canopy, traced shore, gravel, screen-space reflections, capillaries, caustics.
      const calmLakes = isLandlocked(data.settings) && hasMountainLakeWater(data)
      const calmLake = (): THREE.Material => {
        const lake = this.calmLake ??= createWaterSurface('river', true, true)
        if (!this.hasCalmLake) {
          lake.material.name = 'Calm lake'
          lake.setColours(0x2e5f52, 0x0a2c35)
          if (this.bed) lake.setBed(this.bed)
          lake.setIceLine(iceLine)
          lake.setWaveSource(() => liquidWaves(INLAND_BODY))
          lake.setEnvironment(this.scene.environment)
          lake.setCanopy?.(data)
          this.sunDirtyMask |= 4
          this.hasCalmLake = true
        }
        return lake.material
      }
      if (lava.lake && matches(lava.lake) && aboveSea(lava.lake.surface)) {
        yield* queueStill(lava.lake.x, lava.lake.surface, lava.lake.z, lava.lake.radius, true, false, calmLakes ? calmLake() : still)
      }
      yield
      const routeLake = alpineAscentActive(data) ? data.alpineAscent?.lake : null
      for (const p of lava.pools) {
        if (!matches(p) || !aboveSea(p.surface)) continue
        if (calmLakes && !p.hotSpring) {
          yield* queueStill(p.x, p.surface, p.z, p.radius, true, false, calmLake())
          yield
          continue
        }
        const isRouteLake = routeLake != null && p.x === routeLake.x && p.z === routeLake.z &&
          p.surface === routeLake.surface && p.radius === routeLake.radius
        if (isRouteLake && Math.fround(p.surface) < iceLine) {
          // This small mesh is available for covered pipeline discovery even when
          // the common inland mesh queue is deferred.
          const lake = this.ascentLake ??= createWaterSurface('river', true)
          lake.material.name = 'Alpine ascent lake'
          const palette = paletteFor(data.settings.look)
          lake.setColours(palette.seaShallow, palette.seaDeep)
          lake.setBed(this.bed!)
          lake.setIceLine(iceLine)
          lake.setWaveSource(() => liquidWaves(INLAND_BODY))
          lake.setEnvironment(this.scene.environment)
          this.sunDirtyMask |= 4
          yield* queueStill(p.x, p.surface, p.z, p.radius, true, false, lake.material)
          this.hasAscentLake = true
        } else {
          yield* queueStill(p.x, p.surface, p.z, p.radius, true, false)
        }
        yield
      }
      // Cave springs normally supply their own liquid disc, curtain and spray.
      // Keep the carved basin and give it the same solid lid as an outdoor pool.
      if (this.builtFrozen) for (const c of data.caverns ?? []) {
        const p = c.mineralPool
        if (p && aboveSea(p.surface)) yield* queueStill(p.x, p.surface, p.z, p.radius, false, false, still, 'hall')
      }
      const caves = data.caves ?? []
      for (const c of caves) {
        if (matches(c) && c.poolRadius > 0 && aboveSea(c.surfaceY)) {
          // Tuck the flat disc into the bank. Alpine springs reflect the cliff with the
          // same still-water material as the tarns they feed.
          const discR = v2 ? c.poolRadius + 0.85 : c.poolRadius
          yield* queueStill(c.poolX, c.surfaceY, c.poolZ, discR, false, v2 && !calmLakes, calmLakes ? calmLake() : still, 'stream')
          yield
        }
      }
      for (const { source: p } of lava.rivers) {
        if (!p || !matches(p) || !aboveSea(p.surface)) continue
        if (caves.some(c => c.poolRadius > 0 && c.poolX === p.x && c.poolZ === p.z)) continue
        yield* queueStill(p.x, p.surface, p.z, p.radius, true, false, calmLakes ? calmLake() : still, 'stream')
        yield
      }
      // On landlocked mountain-lake worlds (#212, #762), rivers feed calm-lake pools and must share
      // their material so settled confluence ribbons match pixel-for-pixel under WebGPU refraction.
      // A pending ribbon takes the active river material when it is built.
      const riverMaterial = calmLakes ? calmLake() : undefined
      const waterAt = receivingWater(lava, seaLevel)
      const poolAndSea = receivingWater({ lake: null, rivers: lava.rivers, pools: lava.pools }, seaLevel)
      const drawn: { points: { x: number; y: number; z: number }[]; width: number; drops: RiverDrop[] }[] = []
      const pendingRivers: PendingWaterRiver[] = []
      const beds: Parameters<typeof setRiverBed>[1][number][] = []
      // The drape physics floats on (ProceduralTerrain.waterRivers): one line for both.
      const lines = waterRiverLines(data, this.sampler, seaLevel)!
      yield
      for (const [ri, r] of lava.rivers.entries()) {
        if (!matches(r) || r.points.length < 2) continue
        // Drawn where the water is held up; off a lip it falls (falls.ts drapeRiver).
        const pieces = riverPieces(ground, r.points, r.width, r.overflow ? poolAndSea : waterAt, worldGravity.value, waterRiverMaxSpeed.value, lines[ri], v2, !!r.cascade)
        if (pieces.points.length < 2) continue
        const spacing = pieces.drops.length ? Math.min(riverStep, 1) : riverStep
        const { riverLine, riverBlendAt, halfWidths } = waterRibbon(lines[ri])
        if (riverLine.length < 2) continue
        // A cleft's sides are real cliff banks. Raising the water vertices to their height
        // makes spikes above the waterline at its throat (#572, #705).
        const carvedHead = r.headwater?.kind === 'cleft'
        const name = this.nameBody('stream', r.points[0], r.width), touched = !moved || streamOn(moved, r)
        const item = { name, river: r, strip: lines[ri], riverLine, riverBlendAt, spacing, carvedHead, halfWidths }
        if (defer) {
          pendingRivers.push(item)
        } else {
          // Seated, a river is drawn after the still water it runs onto, every frame from every
          // side (they were sorted by distance, and whichever came second covered the other where
          // the water composites what is behind it). Still below everything drawn over the water.
          yield* this.lay(name, touched, function* () {
            const ribbon = yield* waterRibbonSteps(ground, data.cell, seaLevel, seated, v2, item)
            yield
            yield* add(ribbon, riverMaterial ?? bodies.newRiver.material, false, spacing, seated ? RIVER_OVER_STILL : 0)
          })
          this.hasRiverMesh = true
          yield
        }
        const fell = yield* this.lay(`${name} falls`, touched, () => {
          for (const sheet of pieces.sheets) {
            const liquidSheet = liquidFallSheetAtIceLine(sheet, iceLine)
            if (liquidSheet) this.addMesh(liquidSheet, this.fallMaterial, false, stillSpacing, FALL_OVER_RIVER, false)
            if (liquidSheet !== sheet) sheet.dispose()
          }
        })
        if (!fell) for (const sheet of pieces.sheets) sheet.dispose()
        drawn.push({ ...pieces, width: r.width })
        // On solid ice the bank is snow. Wet gravel drawn over it traces every
        // triangle where the transparent margin meets the bed (#1470).
        if (iceLine === -Infinity) { yield; continue }
        // The ribbon fades out in still water, which also ends its gravel field. Carry
        // the stones through the submerged first reach so turf cannot show in the pool.
        if (r.source && r.headwater && aboveSea(r.source.surface)) {
          const { x, z, surface: y, radius } = r.source
          const { mouth, dirX, dirZ } = r.headwater
          const run = Math.min(radius, Math.hypot(mouth.x - x, mouth.z - z))
          if (run > 0) beds.push({
            points: [{ x, y, z }, { x: x + dirX * run, y, z: z + dirZ * run }],
            width: r.width,
            halves: [{ left: radius, right: radius }, { left: r.width / 2, right: r.width / 2 }],
          })
        }
        beds.push(item.halfWidths ? { points: riverLine, width: r.width, halves: item.halfWidths } : { points: pieces.points, width: r.width })
        yield
      }
      if (!finer) setRiverBed(this.scene, beds, data.size, waterRiverMaxSpeed.value, data.settings.look)
      const falls = fallsFromRivers(drawn).filter(fall => fall.y < iceLine)
      if (level >= 3) falls.push(...cascadeSpraySources(drawn, iceLine))
      this.hasFalls = falls.length > 0
      // Where nobody can pour a river (pathBrushes.ts) there is no mist to be ready for.
      if (falls.length || !(data.settings.dry > 0 || hasMarsOceans(data.settings))) this.mist.set(falls, data.size, level, worldGravity.value)
      else this.mist.clear()
      if (defer && (pendingStills.length > 0 || pendingRivers.length > 0)) {
        const pending = {
          revision: this.warmRevision,
          hot: false,
          data,
          ground,
          seaLevel,
          seated,
          v2,
          stillSpacing,
          riverStep,
          lip,
          riverMaterial,
          stills: pendingStills,
          waterRivers: pendingRivers,
          lavaRivers: [],
          needBankDress: false,
        }
        if (this.replacement) yield* this.pendingSteps(pending)
        else {
          this.pendingInland = pending
          this.ensureWarmInlandMesh(false, stillSpacing, pendingStills.length > 0 ? this.newStill.material : riverMaterial)
        }
      }
      if (this.replacement) return
      this.placedVents = []
      this.placedCamX = NaN
      this.place()
      return
    }
    if (!mixed) {
      this.hasFalls = false
      this.mist.clear()
    }
    const still = this.lavaStill.material
    const hotSeaLevel = seaLevel
    const aboveHotSea = (surface: number) => data.settings.dry > 0 || surface > hotSeaLevel + 0.02
    const pendingLavaStills: PendingStillBody[] = []
    const queueLavaStill = function* (x: number, y: number, z: number, radius: number, useLip: boolean, calm: boolean, minY: number): Generator<SliceStep, void> {
      const sp = stillSpacing * 1.5, name = bodies.nameBody('still', { x, z }, radius)
      if (defer) {
        pendingLavaStills.push({ name, x, y, z, radius, spacing: sp, useLip, calm, minY })
      } else {
        yield* bodies.lay(name, poolTouched(x, z, radius), () =>
          add(buildStillSurface(ground, x, y, z, radius, sp, useLip ? lip : undefined, calm, minY), still, true, sp))
        bodies.hasStillMesh = true
      }
    }
    // Lava lakes and pools use the same rings as water, so they can carry a slow swell too.
    if (lava.lake && matches(lava.lake) && aboveHotSea(lava.lake.surface)) yield* queueLavaStill(lava.lake.x, lava.lake.surface, lava.lake.z, lava.lake.radius, true, false, hotSeaLevel)
    for (const p of lava.pools) {
      if (!matches(p) || !aboveHotSea(p.surface)) continue
      yield* queueLavaStill(p.x, p.surface, p.z, p.radius, true, false, hotSeaLevel)
    }
    const hotCaves = data.caves ?? []
    for (const c of hotCaves) {
      if (matches(c) && c.poolRadius > 0 && aboveHotSea(c.surfaceY)) {
        const discR = v2 ? c.poolRadius + 0.85 : c.poolRadius
        yield* queueLavaStill(c.poolX, c.surfaceY, c.poolZ, discR, false, v2, -Infinity)
      }
    }
    for (const c of data.caverns ?? []) {
      const mp = c.magmaPool
      if (mp && aboveHotSea(mp.surface)) {
        // Extend disc 1.6 m past nominal radius so molten edge tucks seamlessly under the rising basalt dish lip (#705 Phase 3).
        yield* queueLavaStill(mp.x, mp.surface, mp.z, mp.radius + 1.6, false, true, -Infinity)
      }
    }
    for (const { source: p } of lava.rivers) {
      if (!p || !matches(p) || !aboveHotSea(p.surface)) continue
      if (hotCaves.some(c => c.poolRadius > 0 && c.poolX === p.x && c.poolZ === p.z)) continue
      yield* queueLavaStill(p.x, p.surface, p.z, p.radius, true, false, -Infinity)
    }
    // Seated, a lava river lies on the bed physics floats things on (ProceduralTerrain
    // .waterRivers, one line for both). Only a fitted glass sill can lift a thin sheet
    // off that bed. Its planned line stood metres above a steep flank, whose 4 m ground
    // cells are carved down to the lowest point of the channel crossing them, and tens of
    // metres above the bowl of the pool it ends in.
    const lines = seated ? waterRiverLines(data, this.sampler, hotSeaLevel) : undefined
    const stillAt = receivingWater(lava, hotSeaLevel, true)
    yield
    // The banks' field: every river as it is drawn, and the lake and pools.
    const strips: BankStrip[] = []
    const discs: BankDisc[] = lava.pools.filter(matches).map(p => ({ x: p.x, z: p.z, radius: p.radius, surface: p.surface }))
    if (lava.lake && matches(lava.lake)) discs.push({ x: lava.lake.x, z: lava.lake.z, radius: lava.lake.radius, surface: lava.lake.surface })
    for (const { source: p } of lava.rivers) {
      if (!p || !matches(p) || !aboveHotSea(p.surface)) continue
      if (hotCaves.some(c => c.poolRadius > 0 && c.poolX === p.x && c.poolZ === p.z)) continue
      discs.push({ x: p.x, z: p.z, radius: p.radius, surface: p.surface })
    }
    const pendingLavaRivers: PendingLavaRiver[] = []
    for (const [ri, r] of lava.rivers.entries()) {
      if (!matches(r) || r.points.length < 2) continue
      if (lines) {
        if (lines[ri].length < 2) continue
        const riverLine = lavaFeeders.get(lines[ri])?.ribbon
          ?? clipRiverAboveLevel(confluenceLine(lines[ri], stillAt), hotSeaLevel)
        const strip = { points: lines[ri], half: (r.width + 1.5) * 0.5, impacts: r.glassLips?.length ? fallImpacts(riverLine) : undefined }
        const spill = lavaFeeders.get(lines[ri])?.banks
        if (spill) {
          // Keep the existing bank glow and crust beside the actual wet
          // edges. The route can sit off-centre between the two shoulders.
          const at = (p: { x: number; z: number }) => strip.points.findIndex(q => Math.abs(q.x - p.x) + Math.abs(q.z - p.z) < .001)
          const bank = spill.map(p => {
            const side = (p.right - p.left) / 2
            return { x: p.x - p.dz * side, y: p.y, z: p.z + p.dx * side, width: p.left + p.right }
          })
          strips.push({ half: strip.half, points: strip.points.slice(0, at(spill[0]) + 1) })
          for (let k = 1; k < bank.length; k++) {
            const a = bank[k - 1], b = bank[k]
            strips.push({ points: [a, b], half: (a.width + b.width) / 4 + .75 })
          }
          strips.push({ ...strip, points: strip.points.slice(at(spill[spill.length - 1])) })
        } else strips.push(strip)
        if (riverLine.length < 2) continue
        const name = this.nameBody('stream', r.points[0], r.width)
        if (defer) {
          pendingLavaRivers.push({ name, river: r, riverLine, seated: true })
          yield
          continue
        }
        const make = () => v2
          ? buildRiverSurface(ground, riverLine, r.width + 2.5, () => 0, riverStep, {
            seat: seatLevel(r, stillAt),
            minY: hotSeaLevel,
            alongSurface: true,
            bankTucked: true,
            lavaBanks: { cell: data.cell },
            skirt: 1.25,
            halfWidths: computeContainedHalfWidths(ground, riverLine, r.width * 0.5, stillAt, true, true),
          })
          : buildRiverSurface(ground, riverLine, r.width + 1.5, () => 0, riverStep, { seat: seatLevel(r, stillAt), minY: hotSeaLevel, alongSurface: true })
        // Unlit lava material does not use vertex normals; omitting them matches buildStillSurface
        // so lava rivers and lava pools share one GPUShaderModule and render pipeline.
        yield* this.lay(name, !moved || streamOn(moved, r), () => {
          const ribbon = make()
          if (!v2) clearCascadeBed(ribbon, false, r.width * 0.5)
          return add(joinLava(ribbon, data, r, hotSeaLevel), this.lavaRiver.material, false, riverStep)
        })
        this.hasRiverMesh = true
        yield
        continue
      }
      // The liquid centreline reaches the pool level. Drape only the edges onto the banks.
      const unseatedLine = lavaFallLine(ground, r, clipRiverAboveLevel(r.points, hotSeaLevel), hotSeaLevel)
      if (unseatedLine.length < 2) continue
      strips.push({ points: unseatedLine, half: (r.width + 1.5) * 0.5, impacts: r.glassLips?.length ? fallImpacts(unseatedLine) : undefined })
      const name = this.nameBody('stream', r.points[0], r.width)
      if (defer) {
        pendingLavaRivers.push({ name, river: r, riverLine: unseatedLine, seated: false })
        continue
      }
      yield* this.lay(name, !moved || streamOn(moved, r), () =>
        add(joinLava(buildRiverSurface(ground, unseatedLine, r.width + 1.5, () => 0, riverStep, { minY: hotSeaLevel }),
          data, r, hotSeaLevel), this.lavaRiver.material, false, riverStep))
      this.hasRiverMesh = true
      yield
    }
    // Quality changes spacing, not the banks or the thousands of stones on them.
    if (!finer) {
      const fire = data.settings.look === 0
      this.banks.setSources({ strips, discs, worldSize: data.size }, fire, fire && !!moved)
      this.stonesFor = null
    }
    if (defer && (pendingLavaStills.length > 0 || pendingLavaRivers.length > 0 || this.banksWanted)) {
      const pending = {
        revision: this.warmRevision,
        hot: true,
        data,
        ground,
        seaLevel: hotSeaLevel,
        seated,
        v2,
        stillSpacing,
        riverStep,
        lip,
        stillAt,
        stills: pendingLavaStills,
        waterRivers: [],
        lavaRivers: pendingLavaRivers,
        needBankDress: this.banksWanted,
      }
      if (this.replacement) yield* this.pendingSteps(pending)
      else {
        this.pendingInland = pending
        if (pendingLavaStills.length > 0 || pendingLavaRivers.length > 0) {
          this.ensureWarmInlandMesh(true, stillSpacing * 1.5)
        }
      }
    } else {
      this.makeBankDress(true)
    }
    if (this.replacement) return
    this.placedVents = []
    this.placedCamX = NaN
    this.placedCamZ = NaN
    this.placedSeaLevel = NaN
    this.place()
  }

  private placedCamX = NaN
  private placedCamY = NaN
  private placedCamZ = NaN
  private placedFwdX = NaN
  private placedFwdY = NaN
  private placedFwdZ = NaN
  private placedSeaLevel = NaN

  /** Move everything to the images nearest the camera. Cheap when nothing changes. */
  private place(): void {
    const size = this.sampler.data.size
    const half = size / 2
    const camObj = this.camera
    const cam = camObj?.position
    const camX = cam?.x ?? 0
    const camY = cam?.y ?? 0
    const camZ = cam?.z ?? 0
    if (!Number.isFinite(camX) || !Number.isFinite(camY) || !Number.isFinite(camZ)) return
    let fx = 0, fy = 0, fz = -1, hasFwd = false
    if (camObj) {
      const ce = camObj.matrixWorld.elements
      fx = -ce[8]; fy = -ce[9]; fz = -ce[10]
      hasFwd = fx * fx + fy * fy + fz * fz > 0.5
    }
    const level = seaLevel()
    const vents = this.sampler.data.vents
    const samePos = camX === this.placedCamX && camY === this.placedCamY && camZ === this.placedCamZ && this.placedVents.length === vents.length
    const sameFwd = fx === this.placedFwdX && fy === this.placedFwdY && fz === this.placedFwdZ
    if (samePos && sameFwd && level === this.placedSeaLevel) return
    this.placedCamX = camX
    this.placedCamY = camY
    this.placedCamZ = camZ
    this.placedFwdX = fx
    this.placedFwdY = fy
    this.placedFwdZ = fz
    this.placedSeaLevel = level
    if (this.clip) {
      const outer = this.clip.update(camX, camZ, level, this.minGroundInSquare)
      syncStaticMeshPosition(this.apron!, outer.x, level, outer.z)
    }
    this.placeLeads(camX, camY, camZ, level, size, hasFwd, fx, fy, fz)
    if (!samePos || !sameFwd) {
      const invSize = 1 / size
      const invR = horizonState().invR
      for (let i = 0; i < this.meshes.length; i++) {
        const m = this.meshes[i]
        const dmx = m.x - camX, dmz = m.z - camZ
        const ox = dmx < half && dmx >= -half ? 0 : -size * Math.floor(dmx * invSize + 0.5)
        const oz = dmz < half && dmz >= -half ? 0 : -size * Math.floor(dmz * invSize + 0.5)
        if (!samePos) {
          if (m.collider && (m.mesh.position.x !== ox || m.mesh.position.z !== oz)) {
            m.collider.setTranslation({ x: ox, y: 0, z: oz })
          }
          shiftTo(m.mesh, ox, oz, m.worldUv)
        }
        const cx = m.x + ox, cz = m.z + oz
        if (overHorizon(cx, cz, m.radius, m.top)) {
          m.mesh.visible = false
          continue
        }
        if (hasFwd && behindView(cx - camX, cz - camZ, m.radius, m.top - camY, m.bottom - camY, fx, fy, fz, invR)) {
          m.mesh.visible = false
          continue
        }
        m.mesh.visible = true
      }
    }
    if (samePos) return
    // Re-adding restarts every vent's particles, so only do it once some vent is an eighth
    // of a tile past its nearest image: the restart then happens rarely and the vent that
    // forced it is far away.
    const limit = half + size / 8
    let stale = this.placedVents.length !== vents.length
    if (!stale) {
      for (let i = 0; i < this.placedVents.length; i++) {
        const v = this.placedVents[i]
        if (Math.abs(v.x - camX) > limit || Math.abs(v.z - camZ) > limit) { stale = true; break }
      }
    }
    if (stale) this.placeVents(camX, camZ)
  }

  /** Re-add every vent at its image nearest (x, z). */
  private placeVents(camX: number, camZ: number): void {
    this.emitters.clear()
    this.placedVents = []
    const size = this.sampler.data.size
    const data = this.sampler.data
    // Vents along a river were planned at its planned height. Seated, the river lies lower
    // wherever that line hung in the air, and its vents come down onto it with it.
    const lines = data.settings.riverSeating ? waterRiverLines(data, this.sampler, this.builtSea) : undefined
    for (const v of data.vents) {
      const x = nearestImage(v.x, camX, size)
      const z = nearestImage(v.z, camZ, size)
      this.placedVents.push({ x, z })
      const bed = lines ? this.sampler.heightAt(v.x, v.z) : 0
      const y = lines ? Math.min(v.y, Math.max(bed, lavaSurfaceAt(data.lava, v.x, v.z, -Infinity, lines, bed))) : v.y
      this.emitters.addVent(
        { x, y: y + 0.3, z },
        {
          kind: v.kind,
          radius: v.kind === 'embers' ? Math.max(0.6, v.size * 0.4) : v.size * 0.5,
          height: v.kind === 'smoke' ? 14 + v.size * 3 : 6 + v.size * 1.5,
          intensity: 1,
        },
      )
    }
  }

  /**
   * Build, or remove, the open leads' water and shelf for the current plan (#892). Called when the
   * world is built, under the loading cover, so the lead water's pipeline is prepared with the rest
   * of the world; again only if the leads are planned anew (a change to their shape settings).
   *
   * The first leads of a visit make the lead water's shader, the largest on a frozen world, and the
   * shelf's. A host who freezes the sea, or raises the leads from none, while people are driving
   * would have them built in view, so that one build goes through `veil` (#1019). Leads planned
   * again later reuse the built shaders and are swapped at once.
   */
  private syncLeadWater(): void {
    if (this.leadWaterStands()) return
    if (!this.veilsLeadWater()) { drain(this.leadWaterSteps()); return }
    if (this.leadBuildQueued) return
    this.leadBuildQueued = true
    // Under the loading cover the veil runs this at once; in play it runs it covered, then prepares what it made.
    this.veil!('Opening the sea ice', () => {
      this.leadBuildQueued = false
      if (this.group.parent) drain(this.leadWaterSteps())
    })
  }

  private leadWaterWanted(): boolean {
    return seaLeadsPresent() && seaFrozen() && this.clip !== null && this.bed !== null
  }

  private leadWaterStands(): boolean {
    return seaLeadRevision() === this.leadRev && (this.leadClip !== null) === this.leadWaterWanted()
  }

  /** The next leads would make the shaders, in a world people are already in. */
  private veilsLeadWater(): boolean {
    return this.veil !== undefined && this.leadWaterWanted() && !(this.leadWater && this.leadEdgeMaterial)
  }

  /** The leads' water for the sea and the plan as they are now, with the plan's shelf and walls unless they stand. */
  private *leadWaterSteps(): Generator<SliceStep, void> {
    this.leadRev = seaLeadRevision()
    if (this.leadClip) { this.group.remove(this.leadClip.group); this.leadClip.dispose(); this.leadClip = null }
    const wanted = this.leadWaterWanted(), stands = wanted && this.leadShapeRev === this.leadRev
    if (!stands) this.clearLeadShape()
    // The lead water shades its depth from the sea bed, which is built with the sea: no bed, no lead water.
    if (!(wanted && this.clip && this.bed)) return
    this.leadWater ??= createLeadWater()
    const palette = paletteFor(this.sampler.data.settings.look)
    this.leadWater.setColours(palette.seaShallow, palette.seaDeep)
    this.leadWater.setBed(this.bed)
    this.leadWater.setEnvironment(this.scene.environment)
    this.leadClip = leadWaterClip(this.clip.layout, this.leadWater)
    markStaticCurveTree(this.leadClip.group)
    this.group.add(this.leadClip.group)
    this.placedSeaLevel = NaN // place both clipmaps on the next frame
    if (stands) return
    yield
    const edge = this.leadEdgeMaterial ??= createLeadEdgeMaterial()
    const shelf = seaLeadShelf()
    if (shelf) {
      // One set of points for every tile, with normals from the whole surface so no joint shows.
      const whole = new THREE.BufferGeometry()
      whole.setAttribute('position', new THREE.BufferAttribute(shelf.positions, 3))
      whole.setIndex(new THREE.BufferAttribute(shelf.indices, 1))
      whole.computeVertexNormals()
      yield
      const top = currentSeaLeads()?.sea ?? seaLevel()
      for (const tile of shelf.tiles) {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', whole.getAttribute('position'))
        g.setAttribute('normal', whole.getAttribute('normal'))
        g.setIndex(new THREE.BufferAttribute(shelf.indices.slice(tile.start, tile.start + tile.count), 1))
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(tile.cx, (top + tile.bottom) / 2, tile.cz), Math.hypot(tile.radius, (top - tile.bottom) / 2))
        const mesh = new THREE.Mesh(g, edge)
        mesh.name = 'Sea lead shelf'
        mesh.userData[LEAD_SHELF_MESH] = true
        mesh.receiveShadow = true
        mesh.visible = false
        markStaticCurveTree(mesh)
        this.leadShelf.push({ mesh, tile })
        this.group.add(mesh)
        yield
      }
    }
    const walls = seaLeadWalls()
    if (walls.length) {
      for (const t of walls) {
        yield
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(t.positions, 3))
        g.setAttribute('normal', new THREE.BufferAttribute(t.normals, 3))
        g.setIndex(new THREE.BufferAttribute(t.indices, 1))
        g.computeBoundingSphere()
        const mesh = new THREE.Mesh(g, edge)
        mesh.name = 'Sea lead wall'
        mesh.receiveShadow = true
        mesh.visible = false
        markStaticCurveTree(mesh)
        const ball = g.boundingSphere!
        this.leadWalls.push({ mesh, tile: t, radius: Math.hypot(ball.center.x - t.cx, ball.center.z - t.cz) + ball.radius })
        this.group.add(mesh)
      }
    }
    this.leadShapeRev = this.leadRev
  }

  private clearLeadShape(): void {
    this.leadShapeRev = -1
    this.clearLeadShelf()
    this.clearLeadWalls()
  }

  private clearLeadShelf(): void {
    for (const { mesh } of this.leadShelf) { this.group.remove(mesh); mesh.geometry.dispose() }
    this.leadShelf.length = 0
  }

  /** Remove the lead walls' meshes (the material is kept for the next plan). */
  private clearLeadWalls(): void {
    for (const w of this.leadWalls) { this.group.remove(w.mesh); w.mesh.geometry.dispose() }
    this.leadWalls.length = 0
  }

  /**
   * Show the open leads' water, shelf and walls where the camera can see them, each at its image nearest the
   * camera (#892). What is past the horizon or behind the camera is hidden (#1019): the water has the picture
   * behind it copied in every frame it is drawn, over solid ice with no lead in sight too. The water is hidden ring
   * by ring and never as a group: a climb in quality prepares a hidden mesh only if what holds it is shown.
   */
  private placeLeads(camX: number, camY: number, camZ: number, level: number, size: number, hasFwd: boolean, fx: number, fy: number, fz: number): void {
    const plan = currentSeaLeads()
    if (!this.leadClip || !plan) return
    // The shelf and the walls are cut at the level the leads were planned for; while the sea glides they go with it.
    // Their highest point is the walls' lip, just above the sea; the walls' foot is no deeper than a metre.
    const curve = horizonState().invR, lift = level - plan.sea, top = level + WALL_LIP_MAX, img = this.wallImage, clip = this.leadClip
    const waterReach = surfaceReach(level, 0), lipReach = surfaceReach(level, WALL_LIP_MAX)
    const hidden = (x: number, z: number, radius: number, reach: number, high: number, low: number): boolean => {
      const dx = x - camX, dz = z - camZ
      return Math.hypot(dx, dz) > reach + radius || (hasFwd && behindView(dx, dz, radius, high - camY, low - camY, fx, fy, fz, curve))
    }
    let rings = 0
    openWaterInSight(plan, camX, camZ, (x, z, radius) => hidden(x, z, radius, waterReach, level, level), (x, z, radius) => {
      const d = Math.max(Math.abs(x - camX), Math.abs(z - camZ))
      rings |= clip.levelsBetween(d - radius, d + radius)
    })
    clip.show(rings)
    if (rings) clip.update(camX, camZ, level, this.minGroundInSquare)
    const inSight = (x: number, z: number, radius: number, bottom: number): boolean => !hidden(x, z, radius, lipReach, top, bottom)
    for (const { mesh, tile } of this.leadShelf) {
      wallTileImage(tile, camX, camZ, size, Infinity, img)
      this.showLeadTile(mesh, inSight(tile.cx + img.ox, tile.cz + img.oz, tile.radius, tile.bottom + lift), img, lift)
    }
    const range = WALL_RANGE[resolvedQualityProfile()]
    for (const { mesh, tile, radius } of this.leadWalls) {
      this.showLeadTile(mesh, wallTileImage(tile, camX, camZ, size, range, img) && inSight(tile.cx + img.ox, tile.cz + img.oz, radius, level - 1), img, lift)
    }
  }

  private showLeadTile(mesh: THREE.Mesh, shown: boolean, at: { ox: number; oz: number }, lift: number): void {
    mesh.visible = shown
    if (shown && (mesh.position.x !== at.ox || mesh.position.y !== lift || mesh.position.z !== at.oz)) syncStaticMeshPosition(mesh, at.ox, lift, at.oz)
  }

  /** The sea's material for the current sliders. */
  private seaMaterial(): THREE.Material {
    if (this.seaIsLava) return this.lavaSea.material
    // A frozen sea is a sheet of ice on the same meshes (seaIce.ts).
    if (seaFrozen()) return this.seaIce
    return this.newSea.material
  }

  /** Place the sea clipmap and drawn-sea lens band after the camera moves so both stay on the current frame. */
  afterCamera(): void {
    this.cameraLed = true
    this.place()
    this.syncDrawnSea(seaLevel())
  }

  private syncDrawnSea(level: number): void {
    const cam = this.camera?.position
    const opts = this.drawnSeaOpts
    // The full-screen passes cannot see transparent water in the depth buffer (water/seaShield.ts);
    // opaque lava seas write real depth and must never activate the water sea shield (#496).
    setSeaShield(this.clip && !this.seaIsLava ? level : null)
    if (cam && this.clip) {
      // Asked here, not of SEA_BODY: only the open sea's own update tells that one it is frozen, and it never runs
      // on a frozen sea. The lens took solid ice for open water, and a swell nobody draws turned the sky green (#1019).
      const frozen = !this.seaIsLava && seaFrozen()
      const field = liquidWaves(this.seaIsLava ? LAVA_BODY : frozen ? LEAD_BODY : SEA_BODY)
      let nearBand = false
      // A frozen sea has water at the lens only in an open lead (#892), and it is calm there.
      const water = !frozen || (this.leadClip !== null && seaLeadEdgeAt(cam.x, cam.z) < 0)
      if (waterUnderwater.value && water) {
        let reach = this.seaIsLava ? 0 : VISUAL_DETAIL_MAX + surfMaxAmplitude(frozen, false)
        for (let i = 0; i < field.components.length; i++) reach += Math.abs(field.components[i].amplitude)
        nearBand = Math.abs(cam.y - level) < LENS_BAND + reach
      }
      opts.level = level
      opts.components = field.components
      opts.cell = clipmapLayoutFor(this.clipLevel).base
      opts.liquid = this.seaIsLava ? 'lava' : 'water'
      opts.camX = cam.x
      opts.camZ = cam.z
      opts.nearReach = ((this.camera as THREE.PerspectiveCamera)?.near ?? 0.5) * 2.5
      if (nearBand) {
        const depth = level - this.sampler.heightAt(wrapCoord(cam.x, this.sampler.data.size), wrapCoord(cam.z, this.sampler.data.size))
        opts.shoal = shoal(depth, field)
        opts.lensDepth = depth
        opts.near = depth > 0
      } else {
        // Camera is outside the sea surface band (~98% of frames): skip heightAt + shoal.
        opts.shoal = 0
        opts.lensDepth = 0
        opts.near = false
      }
      updateDrawnSea(opts)
    } else {
      opts.level = level
      opts.components = EMPTY_COMPONENTS
      opts.shoal = 0
      opts.lensDepth = 0
      opts.cell = 1
      opts.liquid = 'water'
      opts.near = false
      updateDrawnSea(opts)
    }
  }

  update(): void {
    // The sea glides to a new level (world/seaLevel.ts); the surfaces below follow it every
    // frame. The bed texture and the river mouths bake the level in, so they rebuild once,
    // when it has settled.
    const level = seaLevel()
    // Gravity, river speed and a settled sea level are baked into the rivers and pools; the
    // clipmap's layout follows the quality level. In the middle of a stroke another level waits: it takes the banks and
    // the stream's stones for laid, and they were still the old course's.
    if (seaFrozen() !== this.builtFrozen || worldGravity.value !== this.builtGravity || waterRiverMaxSpeed.value !== this.builtRiverSpeed ||
      (!Object.is(level, this.builtSea) && seaSettled())) this.rebuild()
    else if (this.strokes === 0 && Math.round(qualityLevel.value) !== this.bodyLevel) this.rebuildSurfaces(true)
    if (this.pendingInland && !this.skipVisual?.() && !this.leavesInland()) this.flushPendingInland()
  }

  prepareWorldDraw(): void {
    // Covered draws skip the simulation update. Bind the same sky capture the water will use in play.
    const env = this.scene.environment
    this.newSea.setEnvironment(env)
    this.leadWater?.setEnvironment(env)
    this.newRiver.setEnvironment(env)
    if (this.hasAscentLake) this.ascentLake?.setEnvironment(env)
    if (this.hasCalmLake) this.calmLake?.setEnvironment(env)
  }

  renderUpdate(dt: number): void {
    if ((!this.laid && !this.replacement) || this.skipVisual?.()) return
    if (this.pendingInland && !this.leavesInland()) this.flushPendingInland()
    if (this.replacement) this.advanceReplacement()
    this.syncLiquidDraw(dt)
  }

  private syncLiquidDraw(dt: number): void {
    const level = seaLevel()
    if (!this.cameraLed) this.place()
    // The sea kind is a live slider: swap the look the moment it changes.
    const want = this.seaMaterial()
    if (this.clip) {
      const clipMat = want === this.seaIce ? this.seaIceClip : want
      if (this.clip.material !== clipMat) {
        this.clip.material = clipMat
        this.clip.receiveShadow = want === this.seaIce
        this.clip.setIceGround(want === this.seaIce ? this.sampler : undefined)
        markStaticCurveTree(this.clip.group)
      }
      this.clip.renderOrder = this.seaIsLava ? this.lavaSea.renderOrder : WATER_RENDER_ORDER
    }
    if (this.apron) {
      if (this.apron.position.y !== level) {
        syncStaticMeshPosition(this.apron, this.apron.position.x, level, this.apron.position.z)
      }
      this.apron.renderOrder = this.seaIsLava ? this.lavaSea.renderOrder : WATER_RENDER_ORDER
      if (this.apron.material !== want) {
        this.apron.material = want
        this.apron.receiveShadow = want === this.seaIce
      }
    }
    // Hold lava fissures readable at night while keeping dark basalt crust genuinely low-emissive
    // under high night exposure.
    const seaIsLava = this.seaIsLava
    const flowsAreLava = this.flowsAreLava
    const dry = !!this.sampler.data.settings.dry
    const lavaSeaLive = seaIsLava && !dry && !isLandlocked(this.sampler.data.settings)
    this.ambient.on = lavaSeaLive || (!dry && getLavaContacts().length > 0)
    const needExposureDim = seaIsLava || flowsAreLava || this.hasFalls || this.ambient.on
    let dim = 1
    let crustDim = 1
    let mistDim = 1
    if (needExposureDim) {
      const over = this.exposure() / Math.max(1e-3, this.dayExposure())
      if (over > 1) {
        dim = 1 / (over * 1.15 - 0.15)
        crustDim = 1 / (over * 2.8 - 1.8)
        mistDim = 1 / (over * 1.8 - 0.8)
      }
    }
    const seaWaterActive = !seaIsLava && !seaFrozen() && this.clip !== null
    this.syncLeadWater()
    const leadWaterActive = this.leadClip !== null
    const stillWaterActive = (this.inlandWater || !flowsAreLava) && (this.hasStillMesh || this.moonpools.length > 0)
    const riverWaterActive = (this.inlandWater || !flowsAreLava) && this.hasRiverMesh
    const fire = !!this.sampler.data.fireRegions && this.sampler.data.settings.look === 0
    if (seaIsLava) this.lavaSea.update(dt, level, dim, crustDim, fire)
    if (this.hasFalls) {
      this.mist.update(dt, this.camera?.position.x ?? 0, this.camera?.position.z ?? 0, this.camera?.position.y ?? 0, mistDim)
    }
    if (seaWaterActive || leadWaterActive || stillWaterActive || riverWaterActive) {
      if (!this.sunLight || this.sunLight.parent !== this.scene) {
        this.sunLight = null
        for (const o of this.scene.children) {
          if (o instanceof THREE.DirectionalLight) { this.sunLight = o; break }
        }
      }
      if (this.sunLight) {
        const sp = this.sunLight.position, sc = this.sunLight.color, si = this.sunLight.intensity
        if (sp.x !== this.lastSunPx || sp.y !== this.lastSunPy || sp.z !== this.lastSunPz ||
          sc.r !== this.lastSunR || sc.g !== this.lastSunG || sc.b !== this.lastSunB || si !== this.lastSunI) {
          this.lastSunPx = sp.x; this.lastSunPy = sp.y; this.lastSunPz = sp.z
          this.lastSunR = sc.r; this.lastSunG = sc.g; this.lastSunB = sc.b; this.lastSunI = si
          this.sunDirScratch.copy(sp)
          if (this.sunDirScratch.lengthSq() > 1e-6) this.sunDirScratch.normalize()
          else this.sunDirScratch.set(0, 1, 0)
          this.sunColScratch.copy(sc).multiplyScalar(si)
          this.sunDirtyMask = 15
        }
      } else if (this.lastSunI !== -1) {
        this.lastSunI = -1
        this.sunDirScratch.set(0.4, 0.5, 0.7).normalize()
        this.sunColScratch.setRGB(1, 1, 1)
        this.sunDirtyMask = 15
      }
      if (seaWaterActive) {
        if (this.sunDirtyMask & 1) { this.newSea.setSun(this.sunDirScratch, this.sunColScratch); this.sunDirtyMask &= ~1 }
        this.newSea.update(level)
      }
      if (leadWaterActive && this.leadWater) {
        if (this.sunDirtyMask & 8) { this.leadWater.setSun(this.sunDirScratch, this.sunColScratch); this.sunDirtyMask &= ~8 }
        this.leadWater.update(level)
      }
      if (stillWaterActive || riverWaterActive) {
        if (this.sunDirtyMask & 4) {
          this.newRiver.setSun(this.sunDirScratch, this.sunColScratch)
          if (this.hasAscentLake) this.ascentLake?.setSun(this.sunDirScratch, this.sunColScratch)
          if (this.hasCalmLake) this.calmLake?.setSun(this.sunDirScratch, this.sunColScratch)
          this.sunDirtyMask &= ~6
        }
        this.newRiver.update(0)
        if (this.hasAscentLake) this.ascentLake?.update(0)
        if (this.hasCalmLake) this.calmLake?.update(0)
      }
    }
    if (!this.cameraLed) this.syncDrawnSea(level)
    if (!(this.pendingInland && this.leavesInland()) && this.banks.update(this.camera?.position.x ?? 0, this.camera?.position.z ?? 0, dim) >= 0 && this.banksWanted) this.lightBanks()
    if (flowsAreLava) {
      // The sea may have drawn under cover before any inland mesh existed.
      if (this.hasStillMesh || this.hasRiverMesh) this.lavaRiver.update(dt, 0, dim, crustDim, fire, fire && seaIsLava ? this.lavaSea.age : undefined)
    }
    if (this.camera) { this.emitters.listener.x = this.camera.position.x; this.emitters.listener.y = this.camera.position.y; this.emitters.listener.z = this.camera.position.z }
    this.emitters.update(dt)
    const cam = this.camera?.position
    if (cam && (this.ambient.on || flowsAreLava)) windDrift(cam.x, cam.y, cam.z, this.wind)
    if (this.banksWanted) {
      // A setting turned on in play (the first time): plant then.
      if (!this.pendingInland) this.makeBankDress(true)
      if (this.camera) this.bankRocks?.update(dt, this.camera)
      if (this.camera) this.bankEmbers?.update(dt, this.banks.current, this.camera, dim, bankLightNow(), this.wind)
    }
    this.ambient.update(dt, level, dim, this.wind, lavaSeaLive ? liquidWaves(LAVA_BODY) : null, lavaSeaLive)
    if (flowsAreLava || this.geyserActive) {
      const nowSec = weatherTime()
      const gState = flowsAreLava ? sampleMagmaGeyser(this.sampler.data, nowSec) : null
      if (gState) {
        const gx = nearestImage(gState.x, cam?.x ?? 0, this.sampler.data.size)
        const gz = nearestImage(gState.z, cam?.z ?? 0, this.sampler.data.size)
        this.geyser.update(gState, gx, gz, dim, this.wind, nowSec)
        this.geyserActive = true
      } else {
        this.geyser.update(null, 0, 0, dim, this.wind, nowSec)
        this.geyserActive = false
      }
    }
  }

  private bankSun: THREE.DirectionalLight | null = null
  private bankSky: THREE.HemisphereLight | null = null
  /**
   * The light a level dark surface returns now: the lava's crust is unlit, and this is what makes
   * it the colour of the lit ground it meets (lavaBanks.ts setBankLight). Lambert: irradiance / pi.
   */
  private lightBanks(): void {
    if (!this.bankSun || this.bankSun.parent !== this.scene || !this.bankSky || this.bankSky.parent !== this.scene) {
      this.bankSun = null; this.bankSky = null
      for (const o of this.scene.children) {
        if (!this.bankSun && o instanceof THREE.DirectionalLight) this.bankSun = o
        else if (!this.bankSky && o instanceof THREE.HemisphereLight) this.bankSky = o
      }
    }
    let r = 0, g = 0, b = 0
    const sun = this.bankSun, sky = this.bankSky
    if (sun && sun.position.y > 0) {
      const p = sun.position, up = (p.y / (p.length() || 1)) * sun.intensity
      r += sun.color.r * up; g += sun.color.g * up; b += sun.color.b * up
    }
    if (sky) { r += sky.color.r * sky.intensity; g += sky.color.g * sky.intensity; b += sky.color.b * sky.intensity }
    setBankLight(r * INV_PI, g * INV_PI, b * INV_PI)
  }

  private releaseInland(items: BodyMesh[]): void {
    for (const { mesh, collider } of items) {
      if (collider) this.world?.removeCollider(collider, true)
      if (mesh.parent) {
        unregisterAcrossWater(mesh)
        this.group.remove(mesh)
        retire(mesh)
      }
      mesh.geometry.dispose()
    }
    items.length = 0
  }

  /**
   * `keep`: through a reshape the sea and its leads stay.
   * `keepInland`: through that and a change of quality the lakes and streams stay until their replacement is whole.
   */
  private clear(keep = false, keepInland = false): void {
    if (this.replacement) {
      const { meshes, stay } = this.replacement
      this.releaseInland(meshes.filter(m => !stay.has(m)))
      this.replacement = undefined
    }
    this.warmRevision++
    this.pendingInland = null
    this.clearWarmInlandMesh()
    this.placedCamX = NaN
    this.placedCamZ = NaN
    this.placedSeaLevel = NaN
    this.named.clear()
    if (!keep) {
      this.clip?.dispose()
      this.clip = null
      if (this.leadClip) { this.group.remove(this.leadClip.group); this.leadClip.dispose(); this.leadClip = null }
      if (this.leadShapeRev !== seaLeadRevision()) this.clearLeadShape()
      this.leadRev = -1
      setSeaShield(null)
      if (this.apron) {
        this.group.remove(this.apron)
        this.apron.geometry.dispose()
        retire(this.apron)
        this.apron = null
      }
    }
    if (keepInland) return
    this.releaseInland(this.meshes)
    this.alpineIceGround.clear()
    this.hasAscentLake = false
    this.hasCalmLake = false
    this.hasStillMesh = false
    this.hasRiverMesh = false
    this.hasFalls = false
    this.emitters.clear()
  }

  dispose(): void {
    this.clear()
    this.clearLeadShape()
    setRiverBed(this.scene, [], 0, 0)
    this.mist.dispose()
    this.geyser.dispose()
    this.fallMaterial.dispose()
    setWaterSplitBed(null)
    deferTextureDispose(this.bed?.texture)
    this.bed = null
    this.bedSource = null
    this.emitters.dispose()
    this.ambient.dispose()
    this.banks.dispose()
    this.stonesJob?.drop()
    this.bankRocks?.dispose()
    this.bankEmbers?.dispose()
    this.scene.remove(this.group)
    for (const l of [this.lavaSea, this.lavaRiver, this.ocean, this.singingOcean, this.basinWater, this.river, this.singingRiver]) l?.material.dispose()
    this.ascentLake?.material.dispose()
    this.calmLake?.material.dispose()
    this.riverIce.dispose()
    this.seaIce.dispose()
    this.leadEdgeMaterial?.dispose()
    this.seaIceClip.dispose()
    this.leadWater?.material.dispose()
  }
}
