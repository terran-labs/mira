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
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraPosition, float, instanceIndex, max, min, mix, mx_noise_float, normalView, normalWorld, normalWorldGeometry, positionGeometry,
  positionLocal, positionView, positionViewDirection, positionWorld, sin, smoothstep, vec2, vec3, vec4,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { qualityLevel } from '../../core/quality'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { seaLevel, seaSettled } from '../seaLevel'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { waterClarity } from '../water/params'
import { CRYSTAL, crystalGlow, crystalOpacityNode, mineralGlow, polypGlow, wakeFlare } from './bioGlow'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import { BENTHIC_KIND_COUNT, BENTHIC_STRIDE, benthicSolid, worldReefLayout, type BenthicLayout } from './benthic'
import { BED, REEF_KIND, REEF_KIND_HEIGHT, buildReefShape, reefKindFamily, type ReefFamily, type SolidMesh } from './reefShapes'
import { crystalTranslucency, scenerySpringPhysics } from '../../../shared/previewParams'
import { SceneryCatalog } from './sceneryCatalog'
import { SceneryOccupancy, type Footprint } from './sceneryOccupancy'
import { applyContact, vehicleContact, newLean, recover, type Lean } from './sceneryContact'

const PATCHES = 8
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

/** Polyps to a metre of coral. */
const POLYP_DENSITY = 7.5

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export interface StoneOptions {
  /** How fine the stone's features are: 1 for a boulder metres across, about 3 for a cobble. */
  scale?: number
  /** Depth of the surface relief the light reads, 1 as drawn on the reef. */
  relief?: number
  /** Share of the bedding (partings, bed tones, laminae), 0..1: 1 for bedded outcrop, less for a cobble. */
  bedding?: number
  /** Share of the silt that settles on faces turned up, 0..1. */
  silt?: number
  /**
   * Where the beds are laid out, when that is not `at`: a reef formation cuts its ledges in
   * its own metres (`bedCoord` in reefShapes.ts), so its beds are drawn there too and every
   * parting lies in the recess the mesh has for it.
   */
  bedAt?: N
}

export interface StoneLook {
  /** What multiplies a stone's own colour: beds, grain, patina, dark partings and pale silt. */
  gain: N
  /** The stone's colour drawn over `base` (linear), silt and all. */
  paint: (base: N) => N
  /** Roughness: damp mineral patina shines a little, silt and broken grain do not. */
  roughness: N
  /** The view-space normal with the relief pressed into it; `weight` 0 leaves it as the mesh has it. */
  normal: (weight?: N) => N
}

/**
 * Weathered bedded stone as arithmetic on a position: nothing is stored and nothing is sampled.
 * `at` is a position in metres that stays with the stone (an instanced mesh's local position,
 * or the local position of a plain mesh). What it draws:
 *
 *   beds       level beds of uneven thickness, each its own tone, the hard ones paler and
 *              proud, with a thin dark parting between each pair and faint laminae inside
 *   grain      three sizes of mottle, the finest fading out before it can shimmer
 *   pits       weathering hollows, darker and pressed into the relief
 *   patina     broad damp mineral staining, warmer and a little glossier
 *   silt       pale sediment settled on whatever faces up
 *
 * The relief is a height whose screen derivatives tilt the shading normal, the way the ground
 * does it (terrain/material.ts): one form for WebGPU and WebGL 2, and no extra geometry. Every
 * band is faded by how much of it one pixel covers, so far stone is calm, not noisy.
 * Shared by the reef's rock, the seabed cobbles and the natural arches.
 */
export function stoneLook(at: N, opt: StoneOptions = {}): StoneLook {
  const scale = opt.scale ?? 1, relief = opt.relief ?? 1, bedding = opt.bedding ?? 1, siltShare = opt.silt ?? 1
  const q: N = at.mul(scale).toVar()
  const aDx: N = at.dFdx().toVar(), aDy: N = at.dFdy().toVar()
  const footprint: N = max(aDx.dot(aDx), aDy.dot(aDy)).sqrt().mul(scale).toVar()
  /** 1 while a feature of `frequency` to the metre is wider than a pixel, 0 once it is not. */
  const resolved = (frequency: number): N => float(1).sub(smoothstep(0.25, 0.75, footprint.mul(frequency)))

  // The beds: the same sums as `bedCoord`, so they fall where the shapes have their ledges.
  const bq: N = (opt.bedAt ?? at).mul(scale).toVar()
  const b0: N = bq.y.mul(BED.rise).add(sin(bq.x.mul(BED.kx).add(BED.px)).mul(BED.ax)).add(sin(bq.z.mul(BED.kz).add(BED.pz)).mul(BED.az))
    .add(sin(bq.x.sub(bq.z).mul(BED.kd).add(bq.y.mul(BED.ky))).mul(BED.ad)).toVar()
  const b: N = b0.add(sin(b0.mul(BED.ku).add(BED.pu)).mul(BED.uneven)).toVar()
  const bed: N = b.floor().toVar(), through: N = b.fract().toVar()
  /** 0 on a parting, 0.5 in the middle of a bed. */
  const edge: N = min(through, float(1).sub(through)).toVar()
  // Beds thinner than a couple of pixels are one calm tone, not a moire.
  const bedPixel: N = max(abs(b.dFdx()), abs(b.dFdy())).toVar()
  const bedSeen: N = float(1).sub(smoothstep(0.25, 0.6, bedPixel)).mul(bedding).toVar()
  const hardOf = (id: N): N => sin(id.mul(BED.hardK).add(BED.hardP)).mul(0.5).add(0.5)
  const castOf = (id: N): N => sin(id.mul(1.3).add(2.1))
  const broad: N = mx_noise_float(q.mul(0.21)).toVar()
  // Skip sub-pixel high-frequency 3D Simplex noise octaves hierarchically: since resolved(f) is
  // strictly decreasing in frequency (1.7 < 3.1 < 6.5 < 21), a pixel past the lump cutoff skips
  // all three finer smoothsteps and branches in one check.
  const fineNoise: N = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const wLump = resolved(1.7).toVar()
    If(wLump.greaterThan(0.001), () => {
      out.x.assign(mx_noise_float(q.mul(1.7)).mul(wLump))
      const wPit = resolved(3.1).toVar()
      If(wPit.greaterThan(0.001), () => {
        out.y.assign(smoothstep(0.42, 0.74, mx_noise_float(q.mul(3.1).add(31))).mul(wPit))
        const wGrit = resolved(6.5).toVar()
        If(wGrit.greaterThan(0.001), () => {
          out.z.assign(mx_noise_float(q.mul(6.5)).mul(wGrit))
          const wSand = resolved(21).toVar()
          If(wSand.greaterThan(0.001), () => {
            out.w.assign(mx_noise_float(q.mul(21)).mul(wSand))
          })
        })
      })
    })
    return out
  })().toVar()
  const lump: N = fineNoise.x
  const pit: N = fineNoise.y
  const grit: N = fineNoise.z
  const sand: N = fineNoise.w
  // Guard all 5 bedding sin() calls and parting smoothsteps behind bedSeen > 0.001 so distant
  // reef, cobble, arch, and cave pixels skip them (derivatives above run unconditionally).
  const bedData: N = Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    const bs = bedSeen.toVar()
    If(bs.greaterThan(0.001), () => {
      const hard: N = hardOf(bed).toVar()
      // A bed's tone runs into its neighbour's over a few pixels at their boundary, so a parting
      // that has healed leaves a soft change of tone and never a stair of pixels.
      // Skip neighbour hardOf/castOf (2x sin) on ~85% of bed interior pixels where into == 0.
      const into: N = float(0.5).sub(smoothstep(0.0, max(float(0.035), bedPixel.mul(1.5)), edge).mul(0.5)).toVar()
      const tone: N = float(hard).toVar()
      const cast0: N = castOf(bed).toVar()
      const cast: N = float(cast0).toVar()
      If(into.greaterThan(0.001), () => {
        const beside: N = bed.add(through.sub(0.5).sign()).toVar()
        tone.assign(mix(hard, hardOf(beside), into))
        cast.assign(mix(cast0, castOf(beside), into))
      })
      // A parting is as open as its own number says, and breaks off where the stone has healed.
      // Skip parting sin() + smoothstep on ~76% of bed interior pixels away from partings.
      const partBand: N = float(1).sub(smoothstep(0.012, max(float(0.06), bedPixel.mul(2.5)), edge)).toVar()
      const part: N = float(0).toVar()
      If(partBand.greaterThan(0.001), () => {
        const open: N = sin(b.add(0.5).floor().mul(3.7).add(1.1)).mul(0.4).add(0.6)
        part.assign(partBand.mul(open).mul(smoothstep(-0.45, 0.1, lump)).mul(bs))
      })
      const x: N = through.mul(2).sub(1).toVar(), x2: N = x.mul(x).toVar()
      const nose: N = float(1).sub(x2.mul(x2)).mul(hard.mul(0.55).add(0.45))
      out.assign(vec4(tone, cast, part, nose))
    })
    return out
  })().toVar()
  const tone: N = bedData.x
  const cast: N = bedData.y
  const parting: N = bedData.z
  const nose: N = bedData.w
  const up: N = normalWorldGeometry.y
  // Laminae run on through the partings without a step, so the relief has no edge to catch.
  // Some beds are finely laminated and some are massive; each fades out toward its partings.
  // Skip both sin() evaluations once laminae fall below a pixel (~10 m away).
  const lamWeight: N = bedSeen.mul(resolved(9))
  const laminae: N = Fn(() => {
    const out = float(0).toVar()
    const w = lamWeight.toVar()
    If(w.greaterThan(0.001), () => {
      out.assign(sin(b.mul(31).add(lump.mul(5))).mul(sin(bed.mul(4.1).add(0.3)).mul(0.5).add(0.5)).mul(smoothstep(0.0, 0.18, edge)).mul(w))
    })
    return out
  })().toVar()
  const patina: N = smoothstep(0.1, 0.55, broad.add(lump.mul(0.25))).toVar()
  const silt: N = siltShare > 0
    ? smoothstep(0.5, 0.95, up.add(lump.mul(0.22)).add(grit.mul(0.08))).mul(float(1).sub(pit.mul(0.5))).mul(0.5 * siltShare).toVar()
    : float(0)

  const shade: N = float(1).add(tone.sub(0.5).mul(0.42).mul(bedSeen)).add(laminae.mul(0.04)).add(lump.mul(0.12)).add(grit.mul(0.08)).add(sand.mul(0.05))
    // Partings and pits hold no light; nor does the foot of a bed, or an overhang.
    .mul(float(1).sub(parting.mul(0.6))).mul(float(1).sub(pit.mul(0.17)))
    .mul(mix(float(1), smoothstep(0.0, 0.3, edge).mul(0.24).add(0.76), bedSeen))
    .mul(smoothstep(-1.0, 0.1, up).mul(0.24).add(0.76))
  // Each bed has its own cast, warm to cool; patina warms and darkens what it stains.
  const hue: N = mix(vec3(1), vec3(1.1, 0.98, 0.8), patina.mul(0.5))
    .mul(vec3(float(1).add(cast.mul(0.07).mul(bedSeen)), 1, float(1).sub(cast.mul(0.09).mul(bedSeen))))
  const body: N = hue.mul(shade).toVar()
  const pale = vec3(1.5, 1.46, 1.3)
  const paint = (base: N): N => {
    const bCol = base.toVar()
    const lum = bCol.dot(vec3(0.3, 0.55, 0.15)).toVar()
    // Silt is its own pale grey-buff, only loosely the colour of the stone under it.
    return mix(bCol.mul(body), mix(bCol, vec3(lum), 0.6).mul(pale).mul(grit.mul(0.1).add(1)), silt)
  }
  const gain: N = mix(body, pale.mul(0.9), silt)
  const roughness: N = float(0.9).sub(patina.mul(0.2)).add(silt.mul(0.1)).add(grit.mul(0.05)).add(parting.mul(0.08)).clamp(0.5, 1)

  // Metres of relief: proud beds, lumps and grain, pressed-in pits, and silt filling the
  // finest grain.
  const height: N = nose.mul(0.06).mul(bedSeen).add(laminae.mul(0.004))
    .add(lump.mul(0.03)).add(grit.mul(0.012)).add(sand.mul(0.0035).mul(float(1).sub(silt)))
    .sub(pit.mul(0.022)).mul(relief / scale).toVar()
  const normal = (weight: N = 1): N => Fn(() => {
    const dH = vec2(height.dFdx(), height.dFdy()).mul(weight).toVar()
    const sx = positionView.dFdx().toVar()
    const sy = positionView.dFdy().toVar()
    const n = normalView
    const out = vec3(n).toVar()
    // Derivatives run unconditionally for uniform 2x2 quad evaluation; skip Mikkelsen cross/normalize on flat/distant pixels.
    If(dH.x.abs().add(dH.y.abs()).greaterThan(1e-6), () => {
      const r1 = sy.cross(n).toVar()
      const r2 = n.cross(sx)
      const det = sx.dot(r1).toVar()
      const grad = det.sign().mul(r1.mul(dH.x).add(r2.mul(dH.y)))
      out.assign(det.abs().mul(n).sub(grad).normalize())
    })
    return out
  })()
  return { gain, paint, roughness, normal }
}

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

/**
 * The closed solids of `shape` that `pick` keeps, as a shape of their own: the same vertices in
 * the same order, nothing moved. `pick` is given a solid's first vertex. The wraps for the
 * physics stay with the whole shape.
 */
export function solidParts(shape: SolidMesh, pick: (firstVertex: number) => boolean): SolidMesh {
  const ranges: [number, number][] = []
  for (let i = 0; i < shape.parts.length; i += 2) if (pick(shape.parts[i])) ranges.push([shape.parts[i], shape.parts[i + 1]])
  const count = ranges.reduce((sum, [a, b]) => sum + b - a, 0)
  const take = (from: Float32Array, width: number): Float32Array => {
    const out = new Float32Array(count * width)
    let at = 0
    for (const [a, b] of ranges) { out.set(from.subarray(a * width, b * width), at); at += (b - a) * width }
    return out
  }
  const parts = new Uint32Array(ranges.length * 2)
  let at = 0
  ranges.forEach(([a, b], i) => { parts[i * 2] = at; at += b - a; parts[i * 2 + 1] = at })
  return {
    position: take(shape.position, 3), normal: take(shape.normal, 3), color: take(shape.color, 3),
    surf: take(shape.surf, 2), bio: take(shape.bio, 4), parts, hulls: [], top: shape.top,
  }
}

/** Whether the solid starting at `firstVertex` is bare stone (`Ring.gloss` 1): a crystal cluster's host rock, not a spire. */
export const bareSolid = (shape: SolidMesh, firstVertex: number): boolean => shape.surf[firstVertex * 2 + 1] > 0.5

/** Keys in the reef's geometry cache for the two halves of a kind drawn split. */
const ROCK_HALF = 100, CLEAR_HALF = 200

interface BrushCluster extends Footprint {
  mesh: THREE.InstancedMesh; slot: number; kind: number; x: number; y: number; z: number
  yaw: number; scale: number; girth: number
}

export class BenthicReef implements System {
  private brushEnabled = false
  private clusters?: SceneryOccupancy<BrushCluster>
  private readonly bending = new Map<BrushCluster, Lean>()
  private readonly pose = new THREE.Object3D()
  private readonly tilt = new THREE.Quaternion()
  private readonly angles = new THREE.Euler()
  private readonly group = new THREE.Group()
  // Rock paints its own vertex colour (`stoneLook`), so the material does not multiply it in again.
  private readonly rockMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.88, metalness: 0.03 })
  // Every formation is a closed solid wound outward, so one side is all that is ever seen.
  private readonly polypMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.04 })
  private readonly mineralMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.1 })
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
    rock: this.rockMaterial, polyp: this.polypMaterial, mineral: this.mineralMaterial, crystal: this.crystalMaterial,
  }
  /** `water.crystalTranslucency` as this reef was built. */
  private translucent = false
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private readonly shapes = new Map<number, SolidMesh>()
  private shapeSeed = -1
  private shapeLook = -1
  /** What is built now, kept for capture tools and diagnostics. */
  private layout: BenthicLayout | null = null
  private patches: { mesh: THREE.InstancedMesh; fullCount: number; solidCount: number; family: DrawnIn; maxY: number }[] = []
  private patchTopAngles: number[] = []
  private patchTopAngleR = 0
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly cullSphere = new THREE.Sphere()
  private readonly colliderPos = { x: 0, y: 0, z: 0 }
  private readonly lastCamMat = new Float32Array(16)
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
    this.unregisterPrePassSkip = registerPrePassSkip(scene, this.group)
    // Every material: a mottle drawn from position, so a 10 m spire is not flat paint. The
    // colour node multiplies the vertex and instance colours; it does not replace them.
    // Pack fine-mottle fade, colony phase, and wake flare into one vec3 varying to stay well under WebGPU's 16-varying limit.
    const viewDist = positionView.length().toVar()
    const vReefVert = vec3(
      float(1).sub(smoothstep(35, 75, viewDist)),
      float(instanceIndex).mul(0.6180339887).fract(),
      wakeFlare(positionWorld),
    ).toVarying('vReefVert')
    const fineMottleW = vReefVert.x
    const colony = vReefVert.y
    const flare = vReefVert.z
    const fineMottle = Fn(() => {
      const out = float(0).toVar()
      const w = fineMottleW.toVar()
      If(w.greaterThan(0.001), () => { out.assign(mx_noise_float(positionLocal.mul(6.5)).mul(0.07).mul(w)) })
      return out
    })().toVar()
    const mottle = mx_noise_float(positionLocal.mul(1.7)).mul(0.16).add(fineMottle).add(1).toVar()
    this.polypMaterial.colorNode = vec3(mottle)

    // Bare rock is weathered stone all over. An instanced mesh's local position is where the
    // instance put the vertex, so every boulder has its own grain, staining and silt; its beds
    // are laid out in the shape's own metres, where the mesh has its ledges.
    const tint = attribute('color', 'vec3')
    const surf = attribute('surf', 'vec2')
    const stone = stoneLook(positionLocal, { bedAt: positionGeometry })
    this.rockMaterial.colorNode = stone.paint(tint)
    this.rockMaterial.roughnessNode = stone.roughness
    this.rockMaterial.normalNode = stone.normal()
    // A crystal's host rock and a chimney's crust are the same stone, by the share each vertex
    // says is bare (`Ring.gloss`); quartz and the open throat keep their polish.
    // Skip mottle's two 3D Simplex noise calls on bare host rock (`bare >= 0.999`) while keeping
    // `stone.gain` unconditional so stoneLook's screen derivatives stay in uniform control flow.
    const bare = surf.y
    this.mineralMaterial.colorNode = Fn(() => {
      const b = bare.toVar()
      const gain = stone.gain.toVar()
      const out = vec3(gain).toVar()
      If(b.lessThan(0.999), () => {
        out.assign(mix(vec3(mottle), gain, b))
      })
      return out
    })()
    this.mineralMaterial.roughnessNode = mix(float(0.38), stone.roughness, bare)
    this.mineralMaterial.normalNode = stone.normal(bare)

    // The living light (bioGlow.ts). What a vertex's `bio` means is its family's business: see
    // `BioCoords` in reefShapes.ts.
    const glow = surf.x
    const bio = attribute('bio', 'vec4')
    this.polypMaterial.emissiveNode = polypGlow({
      color: tint.mul(1.0), mask: glow, cells: positionGeometry.mul(POLYP_DENSITY),
      along: bio.x, organ: bio.z, colony, dots: bio.w, world: positionWorld, flare,
    })
    const sight = positionWorld.sub(cameraPosition).normalize().toVar()
    const facing = normalView.dot(positionViewDirection).toVar()
    this.mineralMaterial.emissiveNode = mineralGlow({
      color: tint.mul(1.1), mask: glow, world: positionWorld, sight,
      along: bio.x, organ: bio.z.add(colony), vent: bio.w, facing,
    })
    // Translucent spires (#314): the crystal's own colour, its fracture light set drifting
    // inside it, and its upper faces let a little clear. The deep light and the ridges are drawn
    // near the eye only; the fade is worked out a vertex at a time.
    const crystalNear = float(1).sub(smoothstep(CRYSTAL.lightNear, CRYSTAL.lightFar, viewDist)).toVarying('vCrystalNear')
    this.crystalMaterial.colorNode = vec3(mottle)
    this.crystalMaterial.emissiveNode = crystalGlow({
      color: tint.mul(1.1), mask: glow, world: positionWorld, sight, normal: normalWorld,
      along: bio.x, organ: bio.z.add(colony), facing, near: crystalNear,
    })
    this.crystalMaterial.opacityNode = crystalOpacityNode({ facing, around: bio.y, along: bio.x, near: crystalNear })
    for (const m of Object.values(this.materials)) applyCurve(m, 'instance')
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
  }

  private clear(): void {
    for (const p of this.patches) {
      if (p.family === 'crystal') unregisterAcrossWater(p.mesh)
      this.group.remove(p.mesh)
      p.mesh.dispose()
      retire(p.mesh)
    }
    this.patches = []
    this.patchTopAngles = []
    this.patchTopAngleR = 0
    for (const c of this.colliders) {
      if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.colliders = []
    this.layout = null
    this.syncX = NaN
    this.syncZ = NaN
    this.cullDirty = true
    this.count = 0
  }

  rebuild(): void {
    this.clear()
    this.brushEnabled = scenerySpringPhysics.value > 0
    this.translucent = crystalTranslucency.value > 0
    this.clusters = this.brushEnabled ? new SceneryOccupancy(this.sampler.data.size) : undefined
    this.bending.clear()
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

    const layout = worldReefLayout(data, sea)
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
      if (family === 'fungal') return
      const isRock = family === 'rock'
      // Solid formations first: thinning the growth for a weaker device never hides something
      // a vehicle can hit.
      const solid = (i: number): boolean => benthicSolid(kindIdx, inst[i * BENTHIC_STRIDE + 3])
      list.sort((a, c) => Number(solid(c)) - Number(solid(a)) || a - c)
      const solidCount = list.filter(solid).length
      // A crystal cluster with the preview on: this mesh is its host rock, the spires follow.
      const split = this.translucent && kindIdx === REEF_KIND.crystalCluster
      const mesh = new THREE.InstancedMesh(split ? this.halfFor(kindIdx, ROCK_HALF) : this.geometryFor(kindIdx), this.materials[family], list.length)
      const box = new THREE.Box3()
      let maxY = -Infinity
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
        if (this.brushEnabled && (kindIdx === REEF_KIND.staghornCoral || kindIdx === REEF_KIND.tubeCoral)) {
          this.clusters?.register({ mesh, slot, kind: kindIdx, x, y, z, yaw, scale: s, girth,
            radius: 5 * girth, clearance: 8, category: 'reef' })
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
      mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.name = isRock ? 'benthic-rock' : 'benthic-coral'
      this.patches.push({ mesh, fullCount: list.length, solidCount, family, maxY })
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
        spires.boundingSphere = mesh.boundingSphere!.clone()
        spires.castShadow = false
        spires.receiveShadow = true
        spires.matrixAutoUpdate = false
        spires.name = 'benthic-crystal'
        spires.renderOrder = CRYSTAL_RENDER_ORDER
        registerAcrossWater(spires, 'below')
        this.patches.push({ mesh: spires, fullCount: list.length, solidCount, family: 'crystal', maxY })
        this.group.add(spires)
      }
    })

    // Solid formations: each of the shape's convex wraps, scaled and turned as the instance is
    // drawn. An arch gets one wrap per stretch of its curve, so the way through stays open.
    const scaled: number[] = []
    for (const c of layout.colliders) {
      const half = c.yaw / 2
      const rotation = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
      const hulls = this.shapeFor(c.kind).hulls
      for (const hull of this.brushEnabled && c.kind === REEF_KIND.tubeCoral ? hulls.slice(0, 1) : hulls) {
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
    this.cullDirty = true
  }

  /** One mesh of each material this world drew. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const warmed = new Set<DrawnIn>()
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
      if (c.collider.isValid()) {
        this.colliderPos.x = wx; this.colliderPos.y = c.y; this.colliderPos.z = wz
        c.collider.setTranslation(this.colliderPos)
      }
    }
  }

  interact(body: RAPIER.RigidBody, dt: number): void {
    if (!this.clusters && this.bending.size === 0) return
    const p = body.translation()
    // Reefs grow strictly underwater below builtSea: skip linvel + spatial lookup when driving on dry land.
    const aboveReef = p.y > this.builtSea + 5
    if (aboveReef && this.bending.size === 0) return
    if (!aboveReef && this.clusters) {
      const v = body.linvel(), size = this.sampler.data.size
      for (const c of this.clusters.candidates(p.x, p.z)) {
        const h = p.y - c.y
        if (c.slot >= c.mesh.count || h < -1 || h > REEF_KIND_HEIGHT[c.kind] * c.scale + 1) continue
        const dx = p.x - nearestImage(c.x, p.x, size), dz = p.z - nearestImage(c.z, p.z, size)
        const reach = 8 + 5 * c.girth
        if (dx * dx + dz * dz > reach * reach) continue
        const tube = c.kind === REEF_KIND.tubeCoral
        const part = tube ? SceneryCatalog.tubeCoral.parts.stems : SceneryCatalog.staghornCoral.parts.branches
        let force = tube ? undefined : vehicleContact(body, part, c.scale, dx, dz, 3 * c.girth, v.x, v.z, dt)
        if (tube) {
          const stems = this.shapeFor(c.kind).brushStems
          if (stems && stems.length > 0) {
            const cosY = Math.cos(c.yaw), sinY = Math.sin(c.yaw)
            const invScale = 1 / c.scale
            for (let si = 0; si < stems.length; si++) {
              const stem = stems[si]
              if (h > stem.top[1] * c.scale + 1) continue
              const t = Math.max(0, Math.min(1, (h * invScale - stem.base[1]) / (stem.top[1] - stem.base[1])))
              const x = (stem.base[0] + (stem.top[0] - stem.base[0]) * t) * c.girth
              const z = (stem.base[2] + (stem.top[2] - stem.base[2]) * t) * c.girth
              force = vehicleContact(body, part, c.scale, dx - x * cosY - z * sinY,
                dz + x * sinY - z * cosY, stem.radius * c.girth, v.x, v.z, dt)
              if (force) break
            }
          }
        }
        if (!force) continue
        applyContact(body, force)
        const lean = this.bending.get(c) ?? newLean()
        lean.vx += force.bendX
        lean.vz += force.bendZ
        this.bending.set(c, lean)
      }
    }
    for (const [c, lean] of this.bending) {
      const moving = recover(lean, dt, 16, 4, 0.18)
      const o = this.pose
      o.position.set(c.x, c.y - Math.sqrt(lean.x * lean.x + lean.z * lean.z) * c.scale * 0.12, c.z)
      o.rotation.set(0, c.yaw, 0)
      o.quaternion.premultiply(this.tilt.setFromEuler(this.angles.set(lean.z, 0, -lean.x)))
      o.scale.set(c.girth, c.scale, c.girth)
      o.updateMatrix()
      c.mesh.setMatrixAt(c.slot, o.matrix)
      c.mesh.instanceMatrix.needsUpdate = true
      if (!moving) this.bending.delete(c)
    }
  }

  update(): void {
    const qLevel = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    if (
      !this.built || this.brushEnabled !== (scenerySpringPhysics.value > 0) ||
      this.translucent !== (crystalTranslucency.value > 0) ||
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
    const invSize = 1 / size
    // From above the sea surface, Beer-Lambert absorption + grazing Fresnel make deep abyss
    // formations (> 1.8x water clarity below the surface) < 1% visible. Skip them until the
    // camera approaches or enters the water.
    const aboveSea = c.y > sea + 1.5
    const clarity = waterClarity.value
    const deepCutoffY = sea - Math.max(18, clarity * 1.8)
    const maxDist = aboveSea ? Math.min(this.drawDistance, 140) : this.drawDistance
    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum = aboveSea && Math.abs(proj0) > 1e-6
    if (hasFrustum) this.camera.updateMatrixWorld()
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
    const angles = this.patchTopAngles
    if (curved && this.patchTopAngleR !== hR) {
      this.patchTopAngleR = hR
      angles.length = this.patches.length
      for (let pi = 0; pi < this.patches.length; pi++) {
        const s = this.patches[pi].mesh.boundingSphere!
        const top = s.center.y + s.radius
        angles[pi] = Math.acos(hR / (hR + (top > 0 ? top : 0) + 2))
      }
    }
    for (let pi = 0; pi < this.patches.length; pi++) {
      const { mesh: p, maxY } = this.patches[pi]
      if (aboveSea && maxY < deepCutoffY) {
        p.visible = false
        continue
      }
      const s = p.boundingSphere!
      const ox = size * Math.round((c.x - s.center.x) * invSize)
      const oz = size * Math.round((c.z - s.center.z) * invSize)
      if (ox !== p.position.x || oz !== p.position.z) {
        p.position.set(ox, 0, oz)
        p.updateMatrix()
      }
      const cx = s.center.x + ox, cz = s.center.z + oz
      const dx = cx - c.x, dy = s.center.y - c.y, dz = cz - c.z
      const maxR = maxDist + s.radius
      let inRange = p.count > 0 && dx * dx + dy * dy + dz * dz < maxR * maxR
      if (inRange && curved) {
        const hdx = cx - hx, hdz = cz - hz
        const hDist = (eyeMargin + angles[pi]) * hR + s.radius
        inRange = hdx * hdx + hdz * hdz <= hDist * hDist
      }
      if (!inRange) { p.visible = false; continue }
      if (hasFrustum) {
        this.cullSphere.center.set(cx, s.center.y, cz)
        this.cullSphere.radius = s.radius + 16
        p.visible = this.frustum.intersectsSphere(this.cullSphere)
      } else {
        p.visible = true
      }
    }
  }

  dispose(): void {
    this.clear()
    this.unregisterPrePassSkip()
    this.scene.remove(this.group)
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    for (const m of Object.values(this.materials)) m.dispose()
  }
}
