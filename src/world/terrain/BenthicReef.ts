/**
 * Draws the deep seabed's rock and coral formations (`buildBenthicLayout`) as an 8x8
 * instanced patch grid with 3 opaque materials (rock, and one for each kind of living light:
 * polyp corals and minerals; see bioGlow.ts), and gives the solid ones (spires, arches,
 * the larger boulders, tables, tube stands and domes) convex colliders wrapped round the
 * same rings their skin is drawn on. The shapes are built at run time by reefShapes.ts from
 * the world's seed: no models, no bitmaps.
 *
 * With the `water.crystalTranslucency` preview on (issue #314) a crystal cluster is drawn in two
 * halves from the one shape: its host rock, solid as before, and its spires in a fourth
 * material that is slightly translucent and carries a slow light inside (`crystalGlow`).
 * With it off nothing here differs from the three materials above.
 *
 * Issue 465: stony corals (tables, brain domes, tube stands) never bend; each is a firm static
 * obstacle wrapped where it is drawn. The soft reef (staghorn antlers, sea fans, anemones) is
 * no longer a rigid statue rocked on a tilting spring: its vertex shader sways it in the
 * current and bends it away from whatever pushes through the sea's wake (seaWake.ts), tips
 * moving and roots planted. A vehicle brushing through soft growth feels only a gentle drag.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, abs, attribute, cameraPosition, cos, float, instanceIndex, max, min, mix, modelPosition, renderGroup, uniformArray, normalView, normalViewGeometry, normalWorld, normalWorldGeometry, positionGeometry,
  positionLocal, positionPrevious, positionView, positionViewDirection, positionWorld, sin, smoothstep, time, uniform, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, fastNoise3 as mx_noise_float, useShaderF16 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { drain, type SliceStep } from '../../core/sliced'
import { applyCurve, batchCurvePivot, horizonState, markStaticCurveTree } from '../curve'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { seaLevel, seaSettled } from '../seaLevel'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { waterClarity, waterSeaFrozen } from '../water/params'
import { CRYSTAL, crystalGlow, crystalOpacityNode, exciteBioGlow, mineralGlow, polypGlow, wakeFlare } from './bioGlow'
import { emitFaunaFlash } from '../water/AbyssalFauna'
import { type GroundTiles, sameValue } from './groundTiles'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { hasMarsOceans, worldSeaKind } from './settings'
import { isFreshwaterWorld } from './worldTraits'
import { BENTHIC_KIND_COUNT, BENTHIC_STRIDE, benthicSoft, benthicSolid, worldReefLayout, worldReefLayoutSteps, type BenthicCollider, type BenthicLayout } from './benthic'
import { BED, REEF_KIND, buildReefShape, reefKindFamily, type ReefFamily, type SolidMesh } from './reefShapes'
import { chassisGap } from './sceneryContact'
import { shaftContact, type ShaftForce } from './seaShaft'
import { seaWake, wakeCoverNode, wakeNode } from './seaWake'
import { KEEL_LEAN_FROM, keelBowNode, keelUniform } from '../seabed/keelBend'
import { crystalTranslucency, scenerySpringPhysics, waterChimneyContact, waterPlantWake } from '../../../shared/previewParams'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { SpringFlora, type FloraWheels } from './springFlora'
import { chainShape, plantChain, plantChainContact, type ChainShape } from './plantChain'
import { curveOntoSpring } from './mushroomBendNode'
import {
  clearChainLeans, createOpaqueStoneMaterial, setChainLean, solidGeometry, solidParts, bareSolid, stoneLook,
  type ReefFlex, type StoneLook, type StoneOptions,
} from './stoneMaterial'
import {
  reefAnemoneSupple, reefBend, reefBrushDrag, reefFanSupple, reefSpring, reefStaghornSupple, reefSway,
} from './biomeFloraParams'
export {
  createOpaqueStoneMaterial, solidGeometry, solidParts, bareSolid, stoneLook,
  type StoneLook, type StoneOptions,
} from './stoneMaterial'
export {
  reefAnemoneSupple, reefBend, reefBrushDrag, reefFanSupple, reefSpring, reefStaghornSupple, reefSway,
} from './biomeFloraParams'

const PATCHES = 8
/** Spatial-bucket collider streaming radii around player (px, pz), matching Trees/SeabedLife (#151, #445). */
const STREAM_ACTIVATE_R = 120
const STREAM_ACTIVATE_R_SQ = STREAM_ACTIVATE_R * STREAM_ACTIVATE_R
const STREAM_PRUNE_R = 145
const STREAM_PRUNE_R_SQ = STREAM_PRUNE_R * STREAM_PRUNE_R
const STREAM_SYNC_STEP = 12

interface HeldCollider {
  collider: RAPIER.Collider
  x: number
  y: number
  z: number
  wx: number
  wz: number
}
/** The families the reef draws. */
type DrawnFamily = Exclude<ReefFamily, 'fungal'>
/** What a patch is drawn in: a family's material, or the translucent crystal's (#314). */
type DrawnIn = DrawnFamily | 'crystal'
/**
 * Translucent crystal spires draw straight after the water and before every other transparent
 * thing, and they write depth: a jelly or a mote behind a spire is hidden by it as by any
 * stone, and one in front is drawn over it. The spires are far below the surface, so from the
 * air they are lowered below the water's order with the rest of the seabed's transparent
 * things (`registerAcrossWater`, 'below').
 */
export const CRYSTAL_RENDER_ORDER = -1
/** Share of the non-solid growth drawn at each graphics level. Solid formations always draw. */
const QUALITY_DENSITY = [0, 0.35, 0.65, 0.85, 1.0, 1.0] as const
const MOBILE_QUALITY_DENSITY = [0, 0.25, 0.45, 0.60, 0.80, 0.85] as const

/** Polyps to a metre of coral. */
const POLYP_DENSITY = 7.5

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Velocity a full brush takes from a vehicle each second, and the most any one physics step takes. */
const REEF_DRAG_RATE = 0.9
const REEF_DRAG_MOST = 0.08
/** How firmly each soft kind holds a vehicle back, at the setting's 1. */
const reefFirmness = (kind: number): number =>
  kind === REEF_KIND.staghornCoral ? 1 : kind === REEF_KIND.fanCoral ? 0.75 : 0.55

/** A soft form a vehicle can brush, for the drag. */
interface SoftForm {
  mesh: THREE.InstancedMesh; slot: number; x: number; y: number; z: number; height: number; reach: number; firm: number
  /** Its chain is solid (issue 710): the vehicle meets its colliders and needs no drag here. */
  solid: boolean
}

/** Keys in the reef's geometry cache for the two halves of a kind drawn split. */
const ROCK_HALF = 100, CLEAR_HALF = 200
/** The settings a reef's forms are chosen by when it is planted. How many of them are drawn follows the graphics level by itself (applyQuality). */
const plantedWith = (): string => [scenerySpringPhysics.value, plantChainContact.value, crystalTranslucency.value, waterChimneyContact.value].map(v => Number(v) > 0).join()

export class BenthicReef implements System {
  /** `world.scenerySpringPhysics`: on, soft growth drags gently at a vehicle passing through. */
  private brushEnabled = false
  /** Soft forms by patch, for the brush drag. */
  private soft: SoftForm[][] = []
  private softCount = 0
  private readonly softReach = new Map<number, number>()
  /** The soft reef on jointed springs (issue 710), when `world.plantChain` and spring physics are on. */
  private springs?: SpringFlora
  /** Each soft kind's chain, cut once from its drawn shape. */
  private readonly chains = new Map<number, ChainShape>()
  private readonly probe = { x: 0, y: 0, z: 0 }
  private readonly dragImpulse = { x: 0, y: 0, z: 0 }
  private readonly springForce: ShaftForce = { x: 0, y: 0, z: 0 }
  private readonly group = new THREE.Group()
  // Rock, mineral, polyp reef formations, seabed cobbles, and hydrothermal chimneys share one
  // unified opaque shader (`createOpaqueStoneMaterial`), saving ~280 KB of fragment shaders and pipelines.
  private readonly rockMaterial = createOpaqueStoneMaterial({ isPolyp: 0 })
  // Every formation is a closed solid wound outward, so one side is all that is ever seen.
  private readonly polypMaterial = createOpaqueStoneMaterial({ isPolyp: 1, name: 'benthic-polyp' })
  /**
   * Translucent crystal spires (#314), used only with `water.crystalTranslucency` on. One side
   * and depth written: the nearest face of the nearest spire is what is seen, with the rock,
   * the bed and the water behind showing faintly through it. No back faces, so no hollow shell,
   * and overlapping spires never draw through one another in the wrong order.
   */
  private readonly crystalMaterial = new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: 0.26, metalness: 0.1, transparent: true, depthWrite: true, side: THREE.FrontSide,
  })
  /**
   * No `fungal`: mushrooms do not grow under water (#186), so the reef builds no material for
   * them. The layout never places one; `rebuild` skips the kind if a layout ever did.
   */
  private readonly materials: Record<DrawnIn, THREE.MeshStandardNodeMaterial> = {
    rock: this.rockMaterial, polyp: this.polypMaterial, mineral: this.rockMaterial, crystal: this.crystalMaterial,
  }
  /** `water.crystalTranslucency` as this reef was built. */
  private translucent = false
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private readonly shapes = new Map<number, SolidMesh>()
  private shapeSeed = -1
  private shapeLook = -1
  /** What is built now, kept for capture tools and diagnostics. */
  private layout: BenthicLayout | null = null
  private patches: { mesh: THREE.InstancedMesh; fullCount: number; solidCount: number; family: DrawnIn; maxY: number; sx: number; sy: number; sz: number; sr: number }[] = []
  private patchHorizonBase: number[] = []
  private patchTopAngleR = 0
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly cullSphere = new THREE.Sphere()
  private readonly colliderPos = { x: 0, y: 0, z: 0 }
  private readonly lastCamMat = new Float32Array(16)
  private lastCamPosX = NaN
  private lastCamPosY = NaN
  private lastCamPosZ = NaN
  private lastCamQx = NaN
  private lastCamQy = NaN
  private lastCamQz = NaN
  private lastCamQw = NaN
  private lastProj0 = NaN
  private lastCullSea = NaN
  private lastCullClarity = NaN
  private lastCullDist = NaN
  private lastCullHx = NaN
  private lastCullHz = NaN
  private lastCullR = NaN
  private lastCullMargin = NaN
  private cullDirty = true
  private readonly unregisterPrePassSkip: () => void
  private colliders: HeldCollider[] = []
  private colliderSpecs: readonly BenthicCollider[] = []
  private colliderBuckets: (number[] | undefined)[] = []
  private activeStreamed = new Map<number, HeldCollider[]>()
  private scaledBuf = new Float32Array(256)
  private syncX = NaN
  private syncZ = NaN
  private lastSyncX = NaN
  private lastSyncZ = NaN
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private builtSeaFrozen = false
  private chimneyContact = false
  /** The settings this reef was planted with, apart from the sea's (plantedWith). */
  private planted = ''
  private activeQuality = -1
  private activeMobile = false
  private drawDistance = 260
  private requestedDrawDistance = 260
  private readonly warmMeshes = new Map<'rock' | 'polyp' | 'crystal', THREE.InstancedMesh>()
  private disposed = false
  count = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly streamColliders = false,
    deferInitialRebuild = false,
  ) {
    this.group.name = 'benthic-reef'
    this.group.matrixAutoUpdate = false
    this.group.matrixWorldAutoUpdate = false
    this.unregisterPrePassSkip = registerPrePassSkip(scene, this.group)
    // Every material: a mottle drawn from position, so a 10 m spire is not flat paint. The
    // colour node multiplies the vertex and instance colours; it does not replace them.
    // Pack fine-mottle fade, colony phase, and wake flare into one vec3 varying to stay well under WebGPU's 16-varying limit.
    const mobileCrystal = resolvedQualityProfile() === 'mobile'
    const viewDist = positionView.length().toVar()
    // Crystals do not react to wakeFlare; pack only the fields crystalMaterial actually reads
    // (colony + crystalNear on mobile; plus fineMottleW on desktop) to drop dead wakeFlare VS WGSL (#151).
    const crystalNear = float(1).sub(smoothstep(CRYSTAL.lightNear, CRYSTAL.lightFar, viewDist))
    const colonyExpr = float(instanceIndex).mul(0.6180339887).fract()
    const vCrystalVert: N = mobileCrystal
      ? vec2(colonyExpr, crystalNear).toVarying('vCrystalVert')
      : vec3(float(1).sub(smoothstep(35, 75, viewDist)), colonyExpr, crystalNear).toVarying('vCrystalVert')
    const fineMottleW = mobileCrystal ? float(0) : vCrystalVert.x
    const colony = mobileCrystal ? vCrystalVert.x : vCrystalVert.y
    const crystalNearV = mobileCrystal ? vCrystalVert.y : vCrystalVert.z
    const makeMottle = mobileCrystal
      ? () => mx_noise_float(positionLocal.mul(1.7)).mul(0.16).add(1)
      : () => Fn(() => {
        const fine = float(0).toVar()
        const w = fineMottleW.toVar()
        If(w.greaterThan(0.001), () => { fine.assign(mx_noise_float(positionLocal.mul(6.5)).mul(0.07).mul(w)) })
        return mx_noise_float(positionLocal.mul(1.7)).mul(0.16).add(fine).add(1)
      })()


    // Translucent spires (#314): the crystal's own colour, its fracture light set drifting
    // inside it, and its upper faces let a little clear. The deep light and the ridges are drawn
    // near the eye only; the fade is worked out a vertex at a time.
    const tint = attribute('color', 'vec3')
    const surf = attribute('surf', 'vec2')
    const bio = attribute('bio', 'vec4')
    const glow = surf.x
    const sight = positionWorld.sub(cameraPosition).normalize().toVar()
    const facing = normalView.dot(positionViewDirection).toVar()
    this.crystalMaterial.name = 'benthic-crystal'
    this.crystalMaterial.userData.leanFog = 'underwater'
    this.crystalMaterial.colorNode = vec3(makeMottle())
    this.crystalMaterial.emissiveNode = crystalGlow({
      color: tint.mul(1.1), mask: glow, world: positionWorld, sight, normal: normalWorld,
      along: bio.x, organ: bio.z.add(colony), facing, near: crystalNearV,
    })
    this.crystalMaterial.opacityNode = crystalOpacityNode({ facing, around: bio.y, along: bio.x, near: crystalNearV })
    applyCurve(this.crystalMaterial, 'instance')
    scene.add(this.group)
    if (deferInitialRebuild) {
      this.group.visible = false
    } else {
      this.rebuild()
    }
  }

  /** Overlap the deferred reef layout & patch population with entry shader compilation (#151). */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (this.built) return
    this.rebuild()
    if (this.streamColliders && Number.isFinite(this.lastSyncX) && Number.isFinite(this.lastSyncZ)) {
      this.syncColliders(this.lastSyncX, this.lastSyncZ)
    }
    await yieldFrame('Benthic reef')
  }

  private clearWarmMeshes(): void {
    for (const mesh of this.warmMeshes.values()) {
      this.group.remove(mesh)
      mesh.geometry.dispose()
      retire(mesh)
    }
    this.warmMeshes.clear()
  }

  /**
   * Reef material families this world can draw at any sea level (#1210). Warming every eligible
   * family under the entry/settings cover ensures raising sea level later in play never compiles
   * `benthic-stone` (or coral/crystal on warm seas) on the spot even when entry sea level had 0 patches.
   */
  private expectedWarmFamilies(): readonly ('rock' | 'polyp' | 'crystal')[] {
    const data = this.sampler.data
    if (data.settings.dry > 0 || hasMarsOceans(data.settings) || (worldSeaKind.value as number) !== 1) return []
    const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
    if (look === 4 || isFreshwaterWorld(data)) return ['rock']
    return crystalTranslucency.value > 0 ? ['rock', 'polyp', 'crystal'] : ['rock', 'polyp']
  }

  /** Build or reuse a 1-triangle stand-in InstancedMesh matching exact reef vertex attributes and shadow flags. */
  private ensureWarmMesh(family: 'rock' | 'polyp' | 'crystal'): THREE.InstancedMesh {
    const receiveShadow = resolvedQualityProfile() !== 'mobile'
    const existing = this.warmMeshes.get(family)
    if (existing) {
      existing.receiveShadow = receiveShadow
      return existing
    }
    const material = this.materials[family]
    const name = family === 'rock' ? 'benthic-rock' : family === 'polyp' ? 'benthic-coral' : 'benthic-crystal'
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0]), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]), 3))
    g.setAttribute('surf', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 1, 0, 1]), 2))
    g.setAttribute('bio', new THREE.BufferAttribute(new Float32Array(12), 4))
    g.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1))
    const mesh = new THREE.InstancedMesh(g, material, 1)
    mesh.setMatrixAt(0, new THREE.Matrix4())
    mesh.setColorAt(0, new THREE.Color(1, 1, 1))
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.castShadow = false
    mesh.receiveShadow = receiveShadow
    mesh.visible = false
    mesh.name = name
    if (family === 'polyp') mesh.userData.reefFlex = { kind: 0, invTop: 1, v: new THREE.Vector4(), chained: false }
    if (family === 'crystal') mesh.renderOrder = CRYSTAL_RENDER_ORDER
    this.group.add(mesh)
    this.warmMeshes.set(family, mesh)
    return mesh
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
    if (!g) {
      const shape = this.shapeFor(kind)
      g = solidGeometry(shape, true)
      if (reefKindFamily(kind) === 'rock') {
        // Ensure rock formations carry glow=0, bare=1 for the shared rock/mineral shader.
        const surfAttr = g.getAttribute('surf') as THREE.BufferAttribute
        const arr = (surfAttr.array as Float32Array).slice()
        for (let i = 0; i < arr.length; i += 2) { arr[i] = 0; arr[i + 1] = 1 }
        g.setAttribute('surf', new THREE.BufferAttribute(arr, 2))
      }
      this.geometries.set(kind, g)
    }
    return g
  }

  /** One half of a kind drawn split (#314): its bare rock, or everything else of it. */
  private halfFor(kind: number, half: typeof ROCK_HALF | typeof CLEAR_HALF): THREE.BufferGeometry {
    let g = this.geometries.get(kind + half)
    if (!g) {
      const shape = this.shapeFor(kind)
      const rock = half === ROCK_HALF
      this.geometries.set(kind + half, (g = solidGeometry(solidParts(shape, v => bareSolid(shape, v) === rock), true)))
    }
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
    this.chains.clear()
    this.softReach.clear()
  }

  /** How far out from its axis a soft kind's growth reaches at unit girth, from its drawn shape. */
  private chainFor(kind: number): ChainShape {
    let c = this.chains.get(kind)
    if (!c) {
      const shape = this.shapeFor(kind)
      this.chains.set(kind, (c = chainShape(shape.position, shape.top)))
    }
    return c
  }

  private reachOf(kind: number): number {
    let r = this.softReach.get(kind)
    if (r === undefined) {
      const pos = this.shapeFor(kind).position
      r = 0
      for (let i = 0; i < pos.length; i += 3) if (pos[i + 1] > 0.3) r = Math.max(r, Math.hypot(pos[i], pos[i + 2]))
      // The outermost tips are thin; most of the body is inside about four fifths of that.
      r = Math.max(0.5, r * 0.8)
      this.softReach.set(kind, r)
    }
    return r
  }

  private clear(): void {
    this.clearWarmMeshes()
    this.springs?.dispose()
    this.springs = undefined
    clearChainLeans()
    this.soft = []
    this.softCount = 0
    for (const p of this.patches) {
      if (p.family === 'crystal') unregisterAcrossWater(p.mesh)
      this.group.remove(p.mesh)
      retire(p.mesh)
    }
    this.patches = []
    this.patchHorizonBase = []
    this.patchTopAngleR = 0
    for (const c of this.colliders) {
      if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.colliders = []
    this.activeStreamed.clear()
    this.colliderSpecs = []
    this.colliderBuckets = []
    this.layout = null
    this.syncX = this.streamColliders ? Infinity : NaN
    this.syncZ = this.streamColliders ? Infinity : NaN
    this.cullDirty = true
    this.count = 0
  }

  /** Instantiate Rapier convex hull or chimney shell collider(s) for one BenthicCollider spec at (wx, wz). */
  private createSpecColliders(c: BenthicCollider, wx: number, wz: number, out: HeldCollider[]): void {
    const half = c.yaw / 2
    const rotation = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
    const shape = this.shapeFor(c.kind)
    const shell = this.chimneyContact ? shape.chimneyContact : undefined
    const hulls = shell ? [shell.vertices] : shape.hulls
    for (const hull of hulls) {
      const len = hull.length
      if (len > this.scaledBuf.length) this.scaledBuf = new Float32Array(len)
      for (let k = 0; k < len; k += 3) {
        this.scaledBuf[k] = hull[k] * c.girth
        this.scaledBuf[k + 1] = hull[k + 1] * c.scale
        this.scaledBuf[k + 2] = hull[k + 2] * c.girth
      }
      const vertices = this.scaledBuf.subarray(0, len)
      const desc = shell
        ? RAPIER.ColliderDesc.trimesh(vertices, shell.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        : RAPIER.ColliderDesc.convexHull(vertices)
      if (!desc) continue
      desc.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.6)
        .setRotation(rotation)
        .setTranslation(wx, c.y, wz)
      out.push({ collider: this.world.createCollider(desc), x: c.x, y: c.y, z: c.z, wx, wz })
    }
  }

  /**
   * True while a rebuild is under way. A rebuild ends by calling update, and update rebuilds when
   * a setting has changed: without this, a setting that never reads the same twice (a number
   * that is not a number, issue 419) had the two call each other until the stack ran out.
   */
  private rebuilding = false
  /** `changed`: the ground that moved since the last one, in the same world. Then the reef stays, unless the stroke moved something of it (#542). */
  rebuild(changed?: GroundTiles | null): void {
    if (this.disposed || this.rebuilding) return
    if (changed && this.built && this.stands()) return
    this.rebuilding = true
    try { drain(this.plantSteps()) } finally { this.rebuilding = false; this.built = true }
  }

  private stands(): boolean {
    const was = this.layout, sea = seaLevel(), frozen = waterSeaFrozen.value
    if (!was || !Object.is(sea, this.builtSea) || worldSeaKind.value !== this.builtSeaKind || frozen !== this.builtSeaFrozen || this.planted !== plantedWith()) return false
    const next = worldReefLayout(this.sampler.data, sea, frozen)
    // `from` is missing in a world nobody has shaped: every formation is then in its own place.
    if (next.shapeSeed !== was.shapeSeed || next.look !== was.look || !sameValue(was.instances, next.instances) || !sameValue(was.colliders, next.colliders)) return false
    for (let i = next.instances.length / BENTHIC_STRIDE; i-- > 0;) if ((was.from?.[i] ?? i) !== (next.from?.[i] ?? i)) return false
    this.layout = next
    this.colliderSpecs = next.colliders
    return true
  }

  /**
   * The first planting, a piece at a time, before an entry needs it (ProceduralTerrain.aheadSteps).
   * Stopped halfway it leaves `built` false, so update() clears what there is and plants anew.
   */
  *aheadSteps(): Generator<SliceStep, void> {
    const job = this.plantSteps()
    while (!this.built && !this.disposed && !job.next().done) yield
  }

  private *plantSteps(): Generator<SliceStep, void> {
    this.clear()
    this.planted = plantedWith()
    this.brushEnabled = scenerySpringPhysics.value > 0
    this.translucent = crystalTranslucency.value > 0
    this.chimneyContact = waterChimneyContact.value > 0
    const data = this.sampler.data
    const qLevel = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    const frozen = waterSeaFrozen.value
    this.built = false
    this.builtSea = sea
    this.builtSeaKind = kind
    this.builtSeaFrozen = frozen
    this.activeQuality = qLevel

    if (data.settings.dry > 0 || kind !== 1) {
      this.group.visible = false
      this.built = true
      return
    }

    const layout = yield* worldReefLayoutSteps(data, sea, frozen)
    yield
    this.layout = layout
    this.useShapeSeed(layout.shapeSeed, layout.look)
    const inst = layout.instances
    const fullTotal = inst.length / BENTHIC_STRIDE
    if (!fullTotal) {
      this.group.visible = false
      this.built = true
      return
    }

    const half = data.size / 2
    const cell = data.size / PATCHES
    if (this.brushEnabled && plantChainContact.value > 0) this.springs = new SpringFlora(this.world, data.size)
    this.soft = Array.from({ length: PATCHES * PATCHES }, () => [])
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

    for (let b = 0; b < buckets.length; b++) {
      const list = buckets[b]
      if (!list.length) continue
      const kindIdx = b % BENTHIC_KIND_COUNT
      const family = reefKindFamily(kindIdx)
      if (family === 'fungal') continue
      yield
      // A kind's shape is made the first time it is met: a piece of its own.
      if (!this.shapes.has(kindIdx)) { this.shapeFor(kindIdx); yield }
      const isRock = family === 'rock'
      // Solid formations first: thinning the growth for a weaker device never hides something
      // a vehicle can hit.
      const solid = (i: number): boolean => benthicSolid(kindIdx, inst[i * BENTHIC_STRIDE + 3])
      list.sort((a, c) => Number(solid(c)) - Number(solid(a)) || a - c)
      const solidCount = list.filter(solid).length
      // A crystal cluster with the preview on: this mesh is its host rock, the spires follow.
      const split = this.translucent && kindIdx === REEF_KIND.crystalCluster
      const mesh = new THREE.InstancedMesh(split ? this.halfFor(kindIdx, ROCK_HALF) : this.geometryFor(kindIdx), this.materials[family], list.length)
      const softKind = benthicSoft(kindIdx)
      if (softKind) {
        const flex: ReefFlex = {
          kind: kindIdx, invTop: 1 / Math.max(0.5, this.shapeFor(kindIdx).top), v: new THREE.Vector4(),
          chained: !!this.springs, neck: this.springs ? this.chainFor(kindIdx).neck : undefined, patch: this.patches.length,
        }
        mesh.userData.reefFlex = flex
      }
      const softList = this.soft[Math.floor(b / BENTHIC_KIND_COUNT)]
      const box = new THREE.Box3()
      let maxY = -Infinity
      list.forEach((i, slot) => {
        const x = inst[i * BENTHIC_STRIDE]
        const y = inst[i * BENTHIC_STRIDE + 1]
        const z = inst[i * BENTHIC_STRIDE + 2]
        const s = inst[i * BENTHIC_STRIDE + 3]
        const yaw = inst[i * BENTHIC_STRIDE + 4]
        const h = hash2(layout.from?.[i] ?? i, kindIdx, data.seed)
        q.setFromAxisAngle(up, yaw)
        const girth = inst[i * BENTHIC_STRIDE + 6]
        m.compose(p.set(x, y, z), q, sc.set(girth, s, girth))
        mesh.setMatrixAt(slot, m)
        if (softKind && this.brushEnabled) {
          const reach = this.reachOf(kindIdx) * girth
          let solid = false
          if (this.springs) {
            // Issue 710: the form on jointed springs, cut from its own drawn shape. It has a body
            // only while a vehicle is within its reach and a hull's length or so.
            const chain = plantChain(this.chainFor(kindIdx), girth, s, yaw)
            const key = this.patches.length * 4096 + slot
            solid = !chain.soft
            this.springs.register({
              x, y, z, yaw, radius: reach + chain.height * 0.25, chain, wake: reach + 16,
              visible: () => slot < mesh.count, shapes: () => [],
              // The instance stays as placed; the shader bends it from its lean (setChainLean).
              draw: (_tilt, lean) => setChainLean(key, lean?.x ?? 0, lean?.z ?? 0, chain.neck),
            })
          }
          softList.push({ mesh, slot, x, y, z, height: this.shapeFor(kindIdx).top * s, reach, firm: reefFirmness(kindIdx), solid })
          this.softCount++
        }
        const shade = 0.78 + 0.38 * (((h >>> 8) & 255) / 255)
        if (isRock) tint.setRGB(shade, shade, shade)
        else tint.setRGB(shade * (0.9 + 0.2 * (((h >>> 16) & 255) / 255)), shade, shade * (0.92 + 0.18 * (((h >>> 24) & 255) / 255)))
        mesh.setColorAt(slot, tint)
        box.expandByPoint(p.set(x, y, z))
        const topY = y + s * 2.5
        if (topY > maxY) maxY = topY
      })
      box.expandByScalar(22)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingBox = box
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      mesh.boundingSphere = sphere
      const receiveShadow = resolvedQualityProfile() !== 'mobile'
      mesh.castShadow = false
      mesh.receiveShadow = receiveShadow
      mesh.matrixAutoUpdate = false
      mesh.matrixWorldAutoUpdate = false
      mesh.updateMatrix()
      mesh.matrixWorld.copy(mesh.matrix)
      mesh.name = isRock ? 'benthic-rock' : 'benthic-coral'
      this.patches.push({ mesh, fullCount: list.length, solidCount, family, maxY, sx: sphere.center.x, sy: sphere.center.y, sz: sphere.center.z, sr: sphere.radius })
      this.group.add(mesh)
      if (split) {
        // The spires: the same instances, placed and tinted exactly as the rock they stand in.
        const spires = new THREE.InstancedMesh(this.halfFor(kindIdx, CLEAR_HALF), this.crystalMaterial, list.length)
        spires.instanceMatrix.copy(mesh.instanceMatrix)
        spires.instanceMatrix.needsUpdate = true
        if (mesh.instanceColor) {
          const colours = new THREE.InstancedBufferAttribute((mesh.instanceColor.array as Float32Array).slice(), 3)
          colours.needsUpdate = true
          spires.instanceColor = colours
        }
        spires.boundingBox = box.clone()
        spires.boundingSphere = sphere.clone()
        spires.castShadow = false
        spires.receiveShadow = receiveShadow
        spires.matrixAutoUpdate = false
        spires.matrixWorldAutoUpdate = false
        spires.updateMatrix()
        spires.matrixWorld.copy(spires.matrix)
        spires.name = 'benthic-crystal'
        spires.renderOrder = CRYSTAL_RENDER_ORDER
        registerAcrossWater(spires, 'below')
        this.patches.push({ mesh: spires, fullCount: list.length, solidCount, family: 'crystal', maxY, sx: sphere.center.x, sy: sphere.center.y, sz: sphere.center.z, sr: sphere.radius })
        this.group.add(spires)
      }
    }
    yield

    // Solid formations share the draw transform. Chimney walls use a shell so their
    // mouths and gaps remain open. Other formations keep their separate convex wraps.
    // Index specs into PATCHES x PATCHES toroidal buckets; when streamColliders is enabled,
    // colliders are materialized strictly within STREAM_ACTIVATE_R of the player instead of
    // bloating boot CPU and the 60 Hz broadphase BVH with 4,000+ distant seabed hulls (#151, #445).
    this.colliderSpecs = layout.colliders
    const colBuckets: (number[] | undefined)[] = new Array(PATCHES * PATCHES)
    for (let i = 0; i < layout.colliders.length; i++) {
      const c = layout.colliders[i]
      const bx = ((Math.floor((c.x + half) / cell) % PATCHES) + PATCHES) % PATCHES
      const bz = ((Math.floor((c.z + half) / cell) % PATCHES) + PATCHES) % PATCHES
      const bi = bz * PATCHES + bx
      let bucket = colBuckets[bi]
      if (!bucket) colBuckets[bi] = bucket = []
      bucket.push(i)
    }
    this.colliderBuckets = colBuckets
    if (!this.streamColliders) {
      for (const c of layout.colliders) this.createSpecColliders(c, c.x, c.z, this.colliders)
    } else {
      this.activeStreamed.clear()
      this.colliders.length = 0
      this.syncX = Infinity
      this.syncZ = Infinity
    }
    this.applyQuality(qLevel)
    markStaticCurveTree(this.group)
    this.built = true
    const within = this.rebuilding
    this.rebuilding = true
    try { this.update() } finally { this.rebuilding = within }
  }

  private applyQuality(qLevel: number): void {
    const data = this.sampler.data
    const kind = worldSeaKind.value as number
    const isMobile = resolvedQualityProfile() === 'mobile'
    this.activeQuality = qLevel
    this.activeMobile = isMobile
    this.setDrawDistance(this.requestedDrawDistance)
    const receiveShadow = !isMobile
    for (const mesh of this.warmMeshes.values()) mesh.receiveShadow = receiveShadow
    if (data.settings.dry > 0 || kind !== 1 || !this.patches.length) {
      this.group.visible = false
      this.count = 0
      return
    }
    const density = (isMobile ? MOBILE_QUALITY_DENSITY : QUALITY_DENSITY)[qLevel]
    this.group.visible = true
    let total = 0
    for (const p of this.patches) {
      p.mesh.receiveShadow = receiveShadow
      // At least one instance a patch, so every material is warm before a level change needs it.
      p.mesh.count = Math.max(1, Math.min(p.fullCount, p.solidCount + Math.round((p.fullCount - p.solidCount) * density)))
      total += p.mesh.count
    }
    this.count = total
    this.cullDirty = true
  }

  /** One mesh of each eligible reef material so moving sea level never compiles a stone shader in play (#1210). */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const expected = this.expectedWarmFamilies()
    if (!expected.length) return
    const warmed = new Set<THREE.Material>()
    if (this.built) {
      for (const p of this.patches) {
        const mat = p.mesh.material as THREE.Material
        if (warmed.has(mat)) continue
        warmed.add(mat)
        yield p.mesh
      }
    }
    for (const family of expected) {
      const mat = this.materials[family]
      if (warmed.has(mat)) continue
      warmed.add(mat)
      yield this.ensureWarmMesh(family)
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  /** Keep each collider on the tile image nearest the player (`keepSeam()`), streaming nearby specs when enabled. */
  syncColliders(px: number, pz: number): void {
    if (this.disposed || !Number.isFinite(px + pz)) return
    if (!this.built) {
      this.lastSyncX = px
      this.lastSyncZ = pz
      return
    }
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    if (!this.streamColliders) {
      // An image changes only for a formation half a world away, so a few metres of travel
      // between checks leaves nothing near the player stale.
      if (Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6) return
      this.syncX = px
      this.syncZ = pz
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i]
        const relX = c.x - px, relZ = c.z - pz
        const wx = relX >= -half && relX < half ? c.x : c.x - size * Math.floor(relX * invSize + 0.5)
        const wz = relZ >= -half && relZ < half ? c.z : c.z - size * Math.floor(relZ * invSize + 0.5)
        if (wx === c.wx && wz === c.wz) continue
        c.wx = wx
        c.wz = wz
        if (c.collider.isValid()) {
          this.colliderPos.x = wx; this.colliderPos.y = c.y; this.colliderPos.z = wz
          c.collider.setTranslation(this.colliderPos)
        }
      }
      return
    }
    this.lastSyncX = px
    this.lastSyncZ = pz
    if (Math.abs(px - this.syncX) < STREAM_SYNC_STEP && Math.abs(pz - this.syncZ) < STREAM_SYNC_STEP) return
    this.syncX = px
    this.syncZ = pz

    let dirty = false
    // 1. Prune active colliders outside STREAM_PRUNE_R and toroidal-wrap active colliders that stay in range.
    for (const [idx, list] of this.activeStreamed) {
      const spec = this.colliderSpecs[idx]
      const relX = spec.x - px, relZ = spec.z - pz
      const wx = relX >= -half && relX < half ? spec.x : spec.x - size * Math.floor(relX * invSize + 0.5)
      const wz = relZ >= -half && relZ < half ? spec.z : spec.z - size * Math.floor(relZ * invSize + 0.5)
      const dx = wx - px, dz = wz - pz
      if (dx * dx + dz * dz > STREAM_PRUNE_R_SQ) {
        for (let k = 0; k < list.length; k++) {
          if (list[k].collider.isValid()) this.world.removeCollider(list[k].collider, true)
        }
        this.activeStreamed.delete(idx)
        dirty = true
      } else {
        for (let k = 0; k < list.length; k++) {
          const h = list[k]
          if (wx === h.wx && wz === h.wz) continue
          h.wx = wx
          h.wz = wz
          if (h.collider.isValid()) {
            this.colliderPos.x = wx; this.colliderPos.y = h.y; this.colliderPos.z = wz
            h.collider.setTranslation(this.colliderPos)
          }
        }
      }
    }

    // 2. Activate specs inside overlapping toroidal buckets within STREAM_ACTIVATE_R.
    if (this.colliderSpecs.length > 0 && this.colliderBuckets.length > 0) {
      const cell = size / PATCHES
      const ix0 = Math.floor((px - STREAM_ACTIVATE_R + half) / cell)
      const ix1 = Math.min(Math.floor((px + STREAM_ACTIVATE_R + half) / cell), ix0 + PATCHES - 1)
      const iz0 = Math.floor((pz - STREAM_ACTIVATE_R + half) / cell)
      const iz1 = Math.min(Math.floor((pz + STREAM_ACTIVATE_R + half) / cell), iz0 + PATCHES - 1)
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = (((iz % PATCHES) + PATCHES) % PATCHES) * PATCHES
        for (let ix = ix0; ix <= ix1; ix++) {
          const bucket = this.colliderBuckets[row + (((ix % PATCHES) + PATCHES) % PATCHES)]
          if (!bucket) continue
          for (let j = 0; j < bucket.length; j++) {
            const idx = bucket[j]
            if (this.activeStreamed.has(idx)) continue
            const spec = this.colliderSpecs[idx]
            const relX = spec.x - px, relZ = spec.z - pz
            const wx = relX >= -half && relX < half ? spec.x : spec.x - size * Math.floor(relX * invSize + 0.5)
            const wz = relZ >= -half && relZ < half ? spec.z : spec.z - size * Math.floor(relZ * invSize + 0.5)
            const dx = wx - px, dz = wz - pz
            if (dx * dx + dz * dz > STREAM_ACTIVATE_R_SQ) continue
            const list: HeldCollider[] = []
            this.createSpecColliders(spec, wx, wz, list)
            if (list.length > 0) {
              this.activeStreamed.set(idx, list)
              dirty = true
            }
          }
        }
      }
    }

    if (dirty) {
      this.colliders.length = 0
      for (const list of this.activeStreamed.values()) {
        for (let k = 0; k < list.length; k++) this.colliders.push(list[k])
      }
    }
  }

  private lastBumpGlow = -Infinity

  /**
   * A vehicle brushing through soft growth (antlers, fans, anemones) is held back a little: a
   * drag on its level velocity, firmer low on a form than at its tips, only where the growth is
   * drawn. It only ever takes speed away, never along the vertical, and never more than a small
   * share in a step, so it cannot lift, launch, turn or speed up a vehicle (AGENTS.md: nothing
   * but physics moves a player). Stony corals are firm static colliders and need nothing here.
   */
  interact(body: RAPIER.RigidBody, dt: number): void {
    if (this.disposed || !this.brushEnabled || this.softCount === 0 || !(dt > 0 && Number.isFinite(dt)) || !body.isDynamic()) return
    const strength = waterPlantWake.value > 0 ? Math.max(0, Math.min(2, reefBrushDrag.value)) : 0
    if (!(strength > 0)) return
    const p = body.translation()
    if (!Number.isFinite(p.x + p.y + p.z) || p.y > this.builtSea + 1.5) return
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size, cell = size / PATCHES
    // The widest soft form reaches a few metres; 16 m covers it and any hull.
    const R = 16
    const ix0 = Math.floor((p.x - R + half) / cell), ix1 = Math.floor((p.x + R + half) / cell)
    const iz0 = Math.floor((p.z - R + half) / cell), iz1 = Math.floor((p.z + R + half) / cell)
    let share = 0
    let bumpGlow = 0, bumpX = 0, bumpY = 0, bumpZ = 0
    const spring = Math.max(0, Math.min(2, reefSpring.value))
    const v0 = spring > 0 ? body.linvel() : null, mass = spring > 0 ? body.mass() : 0
    for (let iz = iz0; iz <= iz1; iz++) {
      const row = (((iz % PATCHES) + PATCHES) % PATCHES) * PATCHES
      for (let ix = ix0; ix <= ix1; ix++) {
        const list = this.soft[row + (((ix % PATCHES) + PATCHES) % PATCHES)]
        if (!list) continue
        for (let i = 0; i < list.length; i++) {
          const f = list[i]
          // A solid chained form (issue 710) answers with its colliders, not a drag.
          if (f.solid || p.y < f.y - 2 || p.y > f.y + f.height + 2 || f.slot >= f.mesh.count) continue
          let dx = p.x - f.x, dz = p.z - f.z
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
          const near = f.reach + 8
          if (dx > near || dx < -near || dz > near || dz < -near || dx * dx + dz * dz > near * near) continue
          // The form's axis at the vehicle's height, and how far the chassis is from it.
          const pr = this.probe
          pr.x = p.x - dx; pr.z = p.z - dz; pr.y = Math.max(f.y, Math.min(f.y + f.height, p.y))
          const gap = chassisGap(body, pr)
          if (!(gap < f.reach)) continue
          const depth = Math.min(1, (f.reach - Math.max(0, gap)) / f.reach)
          const up = f.height > 0 ? (pr.y - f.y) / f.height : 0
          if (depth > bumpGlow) { bumpGlow = depth; bumpX = pr.x; bumpY = pr.y; bumpZ = pr.z }
          if (v0) {
            // A spring out of the form at the height it is pressed, and a drag (issue 533).
            const force = shaftContact('softReef', up, f.reach - gap, f.reach, dx, dz, v0.x, v0.y, v0.z, dt, spring * strength * f.firm, this.springForce)
            if (force.x !== 0 || force.y !== 0 || force.z !== 0) {
              const imp = this.dragImpulse
              imp.x = force.x * mass; imp.y = force.y * mass; imp.z = force.z * mass
              if (Number.isFinite(imp.x + imp.y + imp.z)) body.applyImpulse(imp, true)
            }
            continue
          }
          share += depth * (1 - 0.6 * up) * f.firm
        }
      }
    }
    if (bumpGlow > 0.15) {
      const now = performance.now() / 1000
      if (now - this.lastBumpGlow >= 0.25) {
        this.lastBumpGlow = now
        const glow = Math.min(1, 0.35 + bumpGlow * 0.65)
        exciteBioGlow(bumpX, bumpY, bumpZ, glow, now)
        emitFaunaFlash(bumpX, bumpY, bumpZ, glow * 0.85, 0.45)
      }
    }
    if (!(share > 0)) return
    const take = Math.min(REEF_DRAG_MOST, REEF_DRAG_RATE * strength * Math.min(1.5, share) * dt)
    if (!(take > 0)) return
    const v = body.linvel(), m = body.mass()
    if (!Number.isFinite(v.x + v.z + m)) return
    const imp = this.dragImpulse
    imp.x = -v.x * take * m; imp.y = 0; imp.z = -v.z * take * m
    body.applyImpulse(imp, true)
  }

  /**
   * The soft reef's springs for one physics step (issue 710): the player's body and every other
   * vehicle in the water push the chained forms, as `Grottos.interact` does for mushrooms.
   */
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheelsOf?: FloraWheels): void {
    if (this.disposed || !(dt > 0 && Number.isFinite(dt))) return
    this.springs?.step(body, dt, extraBodies, wheelsOf)
  }

  /** The chained soft reef, for the gear, grapple and blast hooks the land's springs answer. */
  get floraSprings(): SpringFlora | undefined { return this.springs }

  /**
   * A point in the sea for the hooks below, or nothing: a reef must be built, the point finite
   * and at or under the surface.
   */
  private wakePoint(at: { x: number; y: number; z: number }): boolean {
    return !!this.layout && this.layout.instances.length > 0
      && Number.isFinite(at.x + at.y + at.z) && at.y <= seaLevel()
  }

  /**
   * A burst at `at` (an explosion, a mine): soft reef growth within `radius` is thrown out from
   * it, through the sea's one wake (seaWake.ts). The seabed's plants read the same wake, so a
   * caller with both systems calls `SeabedLife`'s hook alone; this one is for a caller that only
   * has the reef, and is a thin stamp with nothing reef-only on top, so calling both stirs the
   * wake twice. Nothing above the sea, nothing for a non-finite input.
   */
  applyRadialBlast(at: { x: number; y: number; z: number }, radius: number, strength: number): void {
    if (!this.wakePoint(at) || !Number.isFinite(radius + strength)) return
    seaWake.blast(at.x, at.y, at.z, radius, strength)
  }

  /**
   * A gust from `origin` along `dir` within a cone (a thruster, a water cannon): soft growth in
   * it is swept along it; a negative strength pulls. One shared wake, as `applyRadialBlast`:
   * call `SeabedLife`'s hook instead when both exist.
   */
  applyConeGust(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, cosHalfAngle: number, strength: number): void {
    if (!this.wakePoint(origin) || !Number.isFinite(dir.x + dir.y + dir.z + range + cosHalfAngle + strength)) return
    seaWake.gust(origin.x, origin.y, origin.z, dir.x, dir.z, range, cosHalfAngle, strength)
  }

  /**
   * A push at one point (a laser's strike, a grapple's tug): growth near it is shoved along
   * `dir`. One shared wake, as `applyRadialBlast`: call `SeabedLife`'s hook instead when both exist.
   */
  impulseAt(point: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, strength: number): void {
    if (!this.wakePoint(point) || !Number.isFinite(dir.x + dir.y + dir.z + strength)) return
    seaWake.impulse(point.x, point.y, point.z, dir.x, dir.z, strength)
  }

  /** As SeabedLife.holdRebuild: no replant in update() while the terrain's staged rebuild runs (#904). */
  holdRebuild: (() => boolean) | null = null

  update(): void {
    if (this.disposed) return
    const qLevel = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    const frozen = waterSeaFrozen.value
    // Never from inside a rebuild, and never because the sea's level is not a number both times (issue 419).
    if (!this.rebuilding && !this.holdRebuild?.() && (
      !this.built || this.brushEnabled !== (scenerySpringPhysics.value > 0) ||
      this.translucent !== (crystalTranslucency.value > 0) ||
      this.chimneyContact !== (waterChimneyContact.value > 0) ||
      kind !== this.builtSeaKind ||
      frozen !== this.builtSeaFrozen ||
      (!Object.is(sea, this.builtSea) && seaSettled())
    )) {
      const hadSync = this.streamColliders && Number.isFinite(this.lastSyncX) && Number.isFinite(this.lastSyncZ)
      this.rebuild()
      if (hadSync) this.syncColliders(this.lastSyncX, this.lastSyncZ)
      return
    }
    const isMobile = resolvedQualityProfile() === 'mobile'
    if (qLevel !== this.activeQuality || isMobile !== this.activeMobile) this.applyQuality(qLevel)
    if (!this.group.visible || !this.camera) return
    const c = this.camera.position
    if (!Number.isFinite(c.x + c.y + c.z)) return
    const q = this.camera.quaternion
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    // From above the sea surface, Beer-Lambert absorption + grazing Fresnel make deep abyss
    // formations (> 1.8x water clarity below the surface) < 1% visible. Skip them until the
    // camera approaches or enters the water.
    const aboveSea = c.y > sea + 1.5
    const clarity = waterClarity.value
    const deepCutoffY = sea - Math.max(18, clarity * 1.8)
    const maxDist = aboveSea
      ? Math.min(this.drawDistance, 140)
      : Math.min(this.drawDistance, isMobile ? Math.max(70, clarity * 3.4) : Math.max(120, clarity * 4.5))
    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum = Math.abs(proj0) > 1e-6
    const camPoseMoved = c.x !== this.lastCamPosX || c.y !== this.lastCamPosY || c.z !== this.lastCamPosZ
      || q.x !== this.lastCamQx || q.y !== this.lastCamQy || q.z !== this.lastCamQz || q.w !== this.lastCamQw
    if (hasFrustum && (camPoseMoved || this.cullDirty)) {
      this.camera.updateMatrixWorld()
      this.lastCamPosX = c.x; this.lastCamPosY = c.y; this.lastCamPosZ = c.z
      this.lastCamQx = q.x; this.lastCamQy = q.y; this.lastCamQz = q.z; this.lastCamQw = q.w
    }
    const hs = horizonState()
    const curved = hs.invR > 0
    const hx = hs.x, hz = hs.z, hR = hs.R, eyeMargin = hs.eyeAngleMargin
    const camInv = this.camera.matrixWorldInverse.elements
    let camChanged = this.cullDirty
      || proj0 !== this.lastProj0
      || sea !== this.lastCullSea
      || clarity !== this.lastCullClarity
      || maxDist !== this.lastCullDist
      || (curved ? (hx !== this.lastCullHx || hz !== this.lastCullHz || hR !== this.lastCullR || eyeMargin !== this.lastCullMargin) : this.lastCullR !== 0)
    if (!camChanged) {
      for (let i = 0; i < 16; i++) {
        if (camInv[i] !== this.lastCamMat[i]) { camChanged = true; break }
      }
    }
    if (!camChanged) return
    this.cullDirty = false
    this.lastProj0 = proj0
    this.lastCullSea = sea
    this.lastCullClarity = clarity
    this.lastCullDist = maxDist
    this.lastCullHx = curved ? hx : 0
    this.lastCullHz = curved ? hz : 0
    this.lastCullR = curved ? hR : 0
    this.lastCullMargin = curved ? eyeMargin : 0
    for (let i = 0; i < 16; i++) this.lastCamMat[i] = camInv[i]
    if (hasFrustum) {
      this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
    }
    const hBase = this.patchHorizonBase
    if (curved && this.patchTopAngleR !== hR) {
      this.patchTopAngleR = hR
      hBase.length = this.patches.length
      for (let pi = 0; pi < this.patches.length; pi++) {
        const pe = this.patches[pi]
        const top = pe.sy + pe.sr
        hBase[pi] = Math.acos(hR / (hR + (top > 0 ? top : 0) + 2)) * hR + pe.sr
      }
    }
    const eyeDist = curved ? eyeMargin * hR : 0
    for (let pi = 0; pi < this.patches.length; pi++) {
      const pe = this.patches[pi]
      const p = pe.mesh
      if (aboveSea && pe.maxY < deepCutoffY) {
        p.visible = false
        continue
      }
      const rawDx = c.x - pe.sx, rawDz = c.z - pe.sz
      const ox = rawDx > halfSize || rawDx < -halfSize ? size * Math.round(rawDx * invSize) : 0
      const oz = rawDz > halfSize || rawDz < -halfSize ? size * Math.round(rawDz * invSize) : 0
      if (ox !== p.position.x || oz !== p.position.z) {
        p.position.set(ox, 0, oz)
        p.updateMatrix()
        p.matrixWorld.copy(p.matrix)
      }
      const cx = pe.sx + ox, cz = pe.sz + oz
      const dx = cx - c.x, dy = pe.sy - c.y, dz = cz - c.z
      const maxR = maxDist + pe.sr
      let inRange = p.count > 0 && dx * dx + dy * dy + dz * dz < maxR * maxR
      if (inRange && curved) {
        const hdx = cx - hx, hdz = cz - hz
        const hDist = eyeDist + hBase[pi]
        inRange = hdx * hdx + hdz * hdz <= hDist * hDist
      }
      if (!inRange) { p.visible = false; continue }
      if (hasFrustum) {
        this.cullSphere.center.set(cx, pe.sy, cz)
        this.cullSphere.radius = pe.sr + 16
        p.visible = this.frustum.intersectsSphere(this.cullSphere)
      } else {
        p.visible = true
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clear()
    this.lastSyncX = NaN
    this.lastSyncZ = NaN
    this.unregisterPrePassSkip()
    this.scene.remove(this.group)
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    for (const m of new Set(Object.values(this.materials))) m.dispose()
  }
}
