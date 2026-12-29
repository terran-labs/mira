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
import { defineParam } from '../../../shared/params'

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

/** The soft reef's motion (issue 465), live on the parameter registry. */
export const reefBend = defineParam({ id: 'water.reefBend', label: 'Soft reef: how far a passing wake bends it', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const reefSway = defineParam({ id: 'water.reefSway', label: 'Soft reef: how much the current sways it', group: 'Water', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
export const reefAnemoneSupple = defineParam({ id: 'water.reefAnemoneSupple', label: 'Soft reef: anemone suppleness', group: 'Water', scope: 'client', default: 1, min: 0, max: 1.5, step: 0.05 })
export const reefFanSupple = defineParam({ id: 'water.reefFanSupple', label: 'Soft reef: sea fan suppleness', group: 'Water', scope: 'client', default: 0.7, min: 0, max: 1.5, step: 0.05 })
export const reefStaghornSupple = defineParam({ id: 'water.reefStaghornSupple', label: 'Soft reef: staghorn suppleness', group: 'Water', scope: 'client', default: 0.3, min: 0, max: 1.5, step: 0.05 })
/**
 * Preview (issue 533): soft reef growth pushes back on a vehicle in it like a spring, softer up
 * the form, and slows it (seaShaft.ts `shaftContact`, which never lifts, holds or speeds one up).
 * 0 is the reef as shipped: a drag alone (water.reefBrushDrag).
 */
export const reefSpring = defineParam({ id: 'water.reefSpring', label: 'Soft reef: springs back against a vehicle (preview)', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const reefBrushDrag = defineParam({ id: 'water.reefBrushDrag', label: 'Soft reef: drag on a vehicle brushing through', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

/** How supple a soft kind is: 1 bends like an anemone's arms, 0 not at all. */
const suppleOf = (kind: number): number =>
  kind === REEF_KIND.anemoneCrown ? reefAnemoneSupple.value
    : kind === REEF_KIND.fanCoral ? reefFanSupple.value
      : kind === REEF_KIND.staghornCoral ? reefStaghornSupple.value : 0
/**
 * Share of a full wake lean that the tip of a supple form moves, of its height: about a 24
 * degree bend beside a slow vehicle. Sway is a few degrees.
 */
const REEF_BEND_REACH = 0.45
const REEF_SWAY_REACH = 0.06
/** Velocity a full brush takes from a vehicle each second, and the most any one physics step takes. */
const REEF_DRAG_RATE = 0.9
const REEF_DRAG_MOST = 0.08
/** How firmly each soft kind holds a vehicle back, at the setting's 1. */
const reefFirmness = (kind: number): number =>
  kind === REEF_KIND.staghornCoral ? 1 : kind === REEF_KIND.fanCoral ? 0.75 : 0.55

/** What one draw of the polyp material is told about its kind (`onObjectUpdate`). */
interface ReefFlex {
  kind: number; invTop: number; v: THREE.Vector4; chained: boolean
  /** The patch's number, for its forms' keys in the chain slots. */
  patch?: number
  /** A chained form's neck at unit size (plantChain.ts): it bends below it, the rest rides its tangent. */
  neck?: number
}
const NO_FLEX = new THREE.Vector4(0, 0, 0, 0)
/**
 * (bend, 1 / the shape's top, sway, neck) for a soft patch; all zero for anything stony. The neck,
 * a chained form's at unit size, is 0 for a form that is not chained.
 * A chained patch (issue 710) is bent by its springs through its instances, not by the wake.
 */
function reefFlexOf(object: THREE.Object3D | undefined): THREE.Vector4 {
  const f = object?.userData.reefFlex as ReefFlex | undefined
  if (!f) return NO_FLEX
  // The preview off (water.plantWake): the soft reef stands still.
  const supple = waterPlantWake.value > 0 ? Math.max(0, Math.min(1.5, suppleOf(f.kind))) : 0
  const bend = f.chained ? 0 : Math.max(0, Math.min(2, reefBend.value)) * supple
  const sway = Math.max(0, Math.min(3, reefSway.value)) * supple
  return f.v.set(Number.isFinite(bend) ? bend : 0, f.invTop, Number.isFinite(sway) ? sway : 0, f.chained ? Math.max(0.05, f.neck ?? 1) : 0)
}

/**
 * The soft reef forms bent on their springs right now (issue 710), for the shader: (lean x, lean z,
 * neck in metres, key), the key a patch's number times 4096 plus the instance's slot, -1 when free.
 * A handful are bent at once (a body only near a vehicle); a form past the sixteenth bent at the
 * same moment is drawn upright while its colliders bend. Uniforms, not the instance matrix: a
 * further read of that pushed the reef's shared stone shader past WebGPU's 16 vertex inputs.
 */
const CHAIN_SLOTS = 16
const chainSlots = Array.from({ length: CHAIN_SLOTS }, () => new THREE.Vector4(0, 0, 0, -1))
const chainSlotOf = new Map<number, number>()
const chainSlotsU = (uniformArray(chainSlots, 'vec4') as N).setGroup(renderGroup)
/** Publish a form's lean for its key, or free its slot when it stands upright. */
function setChainLean(key: number, x: number, z: number, neck: number): void {
  let slot = chainSlotOf.get(key)
  if (!(x * x + z * z > 1e-10) || !Number.isFinite(x + z + neck)) {
    if (slot !== undefined) { chainSlots[slot].set(0, 0, 0, -1); chainSlotOf.delete(key) }
    return
  }
  if (slot === undefined) {
    slot = chainSlots.findIndex(v => v.w < 0)
    if (slot < 0) return
    chainSlotOf.set(key, slot)
  }
  chainSlots[slot].set(x, z, neck, key)
}
function clearChainLeans(): void {
  for (const v of chainSlots) v.set(0, 0, 0, -1)
  chainSlotOf.clear()
}

/** A soft form a vehicle can brush, for the drag. */
interface SoftForm {
  mesh: THREE.InstancedMesh; slot: number; x: number; y: number; z: number; height: number; reach: number; firm: number
  /** Its chain is solid (issue 710): the vehicle meets its colliders and needs no drag here. */
  solid: boolean
}

/**
 * The flex for the polyp material's vertices (issue 465). Three has placed the vertex by its
 * instance here, so `positionLocal` is in the patch's frame, which only translates. The
 * instance's foot (`batchCurvePivot`) addresses the wake, so a form bends as one; the share
 * of the shape's height a vertex is at (`positionGeometry.y`, which is unscaled) sets how far
 * it moves: the root stays planted, the tips go furthest. A push far above or below the form
 * leaves it alone. Stony kinds get zero from their object uniform and skip all of it.
 */
function reefFlexNode(flex: N, patch: N): N {
  const foot = batchCurvePivot('instance') as N
  return Fn((_: unknown[], builder: N) => {
    const p = positionLocal.toVar()
    If(flex.x.add(flex.z).add(flex.w).greaterThan(0), () => {
      const share = positionGeometry.y.mul(flex.y).clamp(0, 1).toVar()
      // A chained form (issue 710): its spring's tilt is in the instance. Swing each section onto
      // the spring's curve, as the colliders are posed, before the current's sway goes on top.
      // Below the neck it is on the curve; above it, rigid on the neck's tangent (t held at 1).
      // The stone shader builds its own normal from normalLocal, so it is left alone here.
      // A chained form bent on its spring (issue 710): its lean is in the slots, under its key.
      // Below the neck it is on the curve; above it, rigid on the neck's tangent (t held at 1).
      If(flex.w.greaterThan(0.001), () => {
        const key = patch.mul(4096).add(float(instanceIndex)).toVar()
        const found = vec4(0, 0, 0, -1).toVar()
        Loop(CHAIN_SLOTS, ({ i }: { i: N }) => {
          const slot = chainSlotsU.element(i)
          If(slot.w.equal(key), () => { found.assign(slot) })
        })
        If(found.z.greaterThan(0), () => {
          const angle = found.xy.length().toVar()
          const dir = found.xy.div(max(angle, 1e-6)).toVar()
          // The neck's tip direction, at the instance's height scale (neck metres over unit neck).
          const column = vec3(dir.x.mul(sin(angle)), cos(angle), dir.y.mul(sin(angle))).mul(found.z.div(flex.w))
          // The root is `foot`, the node this stage already reads, less the patch's own wrap shift (a
          // uniform): any further read of the instance matrix set up vertex inputs of its own, and in
          // this crowded shader that drew black and white blocks on every coral.
          curveOntoSpring(p, positionGeometry.y.div(flex.w).clamp(0, 1), flex.w, true, { column, root: foot.sub(modelPosition), tilted: false })
        })
      })
      If(share.greaterThan(0.001), () => {
        const above = max(p.y.sub(foot.y), 0).toVar()
        // Height above the foot over share of the height is the drawn form's whole height.
        const tall = above.div(max(share, 0.02)).toVar()
        // A cantilever's curve: flat at the root, the full reach at the tip.
        const curve = share.mul(share).mul(float(3).sub(share)).mul(0.5).mul(tall).toVar()
        const wake = wakeNode(foot.xz).toVar()
        const bottom = wake.z.sub(wake.w), top = wake.z.add(wake.w)
        const gap = max(bottom.sub(foot.y.add(tall)), foot.y.sub(top))
        const reach = float(1).sub(gap.sub(0.5).mul(1 / 2.5)).clamp(0, 1)
        const bent = wake.xy.mul(flex.x.mul(reach).mul(REEF_BEND_REACH))
        // The current: a slow swing with a quicker one over it, each instance in its own phase,
        // the tips a little behind the root so the form ripples instead of rocking.
        const phase = float(instanceIndex).mul(0.6180339887).fract().mul(6.2831853).toVar()
        const lag = share.mul(1.3)
        const swing: N = sin(time.mul(0.9).add(phase).sub(lag)).mul(0.65).add(sin(time.mul(1.57).add(phase.mul(2.1)).sub(lag.mul(0.7))).mul(0.35))
        const across: N = sin(time.mul(0.63).add(phase.mul(1.7)).sub(lag)).mul(0.35)
        const current: N = vec2(swing.mul(0.8).sub(across.mul(0.6)), swing.mul(0.6).add(across.mul(0.8))).mul(flex.z.mul(REEF_SWAY_REACH))
        const off = bent.add(current).mul(curve).toVar()
        // Never further than most of the vertex's own height, however the settings are turned.
        const most = above.mul(0.8)
        const size = off.length().toVar()
        If(size.greaterThan(most), () => { off.mulAssign(most.div(max(size, 1e-4))) })
        // Swung, not sheared: what leans over also sinks a little, as a rod bending does.
        const drop = off.dot(off).div(max(above, 0.3).mul(2)).min(above.mul(0.5)).toVar()
        // Under a hull the form bows to its keel instead of standing through it (issue 533,
        // keelBend.ts): an anemone's arms or a fan lie down beneath a truck and rise behind it.
        // A chained form never: it stands in the hull's way and bends on its own joints instead.
        If(flex.w.lessThan(0.001).and(keelUniform.x.greaterThan(0.001)).and(wake.xy.dot(wake.xy).mul(reach.mul(reach)).greaterThan(KEEL_LEAN_FROM * KEEL_LEAN_FROM)), () => {
          const asideNow = off.length().toVar()
          const standing = above.sub(drop).toVar()
          const bow = keelBowNode(vec4(wake.xy.mul(reach), wake.z, wake.w), foot.y, above, asideNow, standing, wakeCoverNode(foot.xz)).toVar()
          If(bow.y.lessThan(standing.sub(1e-4)), () => {
            const dir = vec2(wake.xy.normalize()).toVar()
            If(asideNow.greaterThan(1e-4), () => { dir.assign(off.div(asideNow)) })
            off.assign(dir.mul(bow.x))
            drop.assign(above.sub(bow.y))
          })
        })
        p.assign(vec3(p.x.add(off.x), p.y.sub(drop), p.z.add(off.y)))
      })
    })
    // The motion vectors see the form where it is drawn now, as mushroomBendNode does.
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()
}
export interface StoneOptions {
  /** How fine the stone's features are: 1 for a boulder metres across, about 3 for a cobble. */
  scale?: number | N
  /** Depth of the surface relief the light reads, 1 as drawn on the reef. */
  relief?: number | N
  /** Share of the bedding (partings, bed tones, laminae), 0..1: 1 for bedded outcrop, less for a cobble. */
  bedding?: number | N
  /** Share of the silt that settles on faces turned up, 0..1. */
  silt?: number | N
  /**
   * Where the beds are laid out, when that is not `at`: a reef formation cuts its ledges in
   * its own metres (`bedCoord` in reefShapes.ts), so its beds are drawn there too and every
   * parting lies in the recess the mesh has for it.
   */
  bedAt?: N
  /**
   * 1 to draw the stone, 0 when nothing reads it (a material that shares this shader for a look
   * of its own, like the reef's polyps): the noise octaves and the beds are then skipped. Exactly
   * 0 or 1, and best a uniform, so every pixel of a draw takes the same branch.
   */
  on?: N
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
  /** Zero-valued top-level anchor node so color/roughness/normal channels share one WGSL emission. */
  anchor: N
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
const stoneBodyRoughF16 = wgslFn(`
fn stoneBodyRoughF16(
  hasBed: f32, toneIn: f32, castIn: f32, partIn: f32, bedSeenIn: f32, edgeIn: f32, lamIn: f32,
  lumpIn: f32, gritIn: f32, sandIn: f32, pitIn: f32, upIn: f32, patinaIn: f32, siltIn: f32
) -> vec4<f32> {
  let bedSeen = f16(bedSeenIn);
  let lump = f16(lumpIn);
  let grit = f16(gritIn);
  let sand = f16(sandIn);
  let pit = f16(pitIn);
  let pat = f16(patinaIn);
  let slt = f16(siltIn);
  let upAO = smoothstep(-1.0h, 0.1h, f16(upIn)) * 0.24h + 0.76h;
  var shade = 1.0h + lump * 0.12h + grit * 0.08h + sand * 0.05h;
  var hue = mix(vec3<f16>(1.0h), vec3<f16>(1.1h, 0.98h, 0.8h), pat * 0.5h);
  let part = f16(partIn);
  if (hasBed > 0.5) {
    let castSeen = f16(castIn) * bedSeen;
    let bedFootAO = mix(1.0h, smoothstep(0.0h, 0.3h, f16(edgeIn)) * 0.24h + 0.76h, bedSeen);
    shade = (shade + (f16(toneIn) - 0.5h) * 0.42h * bedSeen + f16(lamIn) * 0.04h) * (1.0h - part * 0.6h) * bedFootAO;
    hue = hue * vec3<f16>(1.0h + castSeen * 0.07h, 1.0h, 1.0h - castSeen * 0.09h);
  }
  shade = shade * (1.0h - pit * 0.17h) * upAO;
  let rough = clamp(0.9h - pat * 0.2h + slt * 0.1h + grit * 0.05h + part * 0.08h, 0.5h, 1.0h);
  return vec4<f32>(vec3<f32>(hue * shade), f32(rough));
}
`)

const stonePaintSiltF16 = wgslFn(`
fn stonePaintSiltF16(baseIn: vec3<f32>, bodyIn: vec3<f32>, siltIn: f32, gritIn: f32) -> vec3<f32> {
  let bCol = vec3<f16>(baseIn);
  var result = bCol * vec3<f16>(bodyIn);
  let s = f16(siltIn);
  if (s > 0.001h) {
    let lum = dot(bCol, vec3<f16>(0.3h, 0.55h, 0.15h));
    let pale = vec3<f16>(1.5h, 1.46h, 1.3h);
    result = mix(result, mix(bCol, vec3<f16>(lum), 0.6h) * pale * (f16(gritIn) * 0.1h + 1.0h), s);
  }
  return vec3<f32>(result);
}
`)

export function stoneLook(at: N, opt: StoneOptions = {}): StoneLook {
  const scale = opt.scale ?? 1, relief = opt.relief ?? 1, bedding = opt.bedding ?? 1, siltShare = opt.silt ?? 1
  const mobileStone = resolvedQualityProfile() === 'mobile'
  const q: N = at.mul(scale).toVar()
  const aDx: N = at.dFdx().toVar(), aDy: N = at.dFdy().toVar()
  const footprint: N = max(aDx.dot(aDx), aDy.dot(aDy)).sqrt().mul(scale).toVar()
  /** 1 while a feature of `frequency` to the metre is wider than a pixel, 0 once it is not. */
  const resolved = (frequency: number): N => float(1).sub(smoothstep(0.25, 0.75, footprint.mul(frequency)))

  const hasBedding = typeof bedding === 'number' ? bedding > 0 : true
  let b: N = float(0), bed: N = float(0), through: N = float(0), edge: N = float(0.5), bedPixel: N = float(0), bedSeen: N = float(0)
  if (hasBedding) {
    // The beds: the same sums as `bedCoord`, so they fall where the shapes have their ledges.
    const bq: N = (opt.bedAt ?? at).mul(scale).toVar()
    const b0: N = bq.y.mul(BED.rise).add(sin(bq.x.mul(BED.kx).add(BED.px)).mul(BED.ax)).add(sin(bq.z.mul(BED.kz).add(BED.pz)).mul(BED.az))
      .add(sin(bq.x.sub(bq.z).mul(BED.kd).add(bq.y.mul(BED.ky))).mul(BED.ad)).toVar()
    b = b0.add(sin(b0.mul(BED.ku).add(BED.pu)).mul(BED.uneven)).toVar()
    bed = b.floor().toVar()
    through = b.fract().toVar()
    /** 0 on a parting, 0.5 in the middle of a bed. */
    edge = min(through, float(1).sub(through)).toVar()
    // Beds thinner than a couple of pixels are one calm tone, not a moire.
    bedPixel = max(abs(b.dFdx()), abs(b.dFdy())).toVar()
    const seen = float(1).sub(smoothstep(0.25, 0.6, bedPixel)).mul(bedding)
    bedSeen = (opt.on === undefined ? seen : seen.mul(opt.on)).toVar()
  }
  const hardOf = (id: N): N => sin(id.mul(BED.hardK).add(BED.hardP)).mul(0.5).add(0.5)
  const castOf = (id: N): N => sin(id.mul(1.3).add(2.1))
  const broad: N = mx_noise_float(q.mul(0.21)).toVar()
  // Skip sub-pixel high-frequency 3D Simplex noise octaves hierarchically: since resolved(f) is
  // strictly decreasing in frequency (1.7 < 3.1 < 6.5 < 21), a pixel past the lump cutoff skips
  // all three finer octaves in one check.
  const fineNoise: N = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const wLump = (opt.on === undefined ? resolved(1.7) : resolved(1.7).mul(opt.on)).toVar()
    If(wLump.greaterThan(0.001), () => {
      out.x.assign(mx_noise_float(q.mul(1.7)).mul(wLump))
      const wPit = resolved(3.1).toVar()
      If(wPit.greaterThan(0.001), () => {
        const pitN = mx_noise_float(q.mul(3.1).add(31))
        out.y.assign(smoothstep(0.42, 0.74, pitN).mul(wPit))
        const wGrit = resolved(6.5).toVar()
        If(wGrit.greaterThan(0.001), () => {
          out.z.assign(mx_noise_float(q.mul(6.5)).mul(wGrit))
          if (!mobileStone) {
            const wSand = resolved(21).toVar()
            If(wSand.greaterThan(0.001), () => {
              out.w.assign(mx_noise_float(q.mul(21)).mul(wSand))
            })
          }
        })
      })
    })
    return out
  })().toVar()
  const lump: N = fineNoise.x
  const pit: N = fineNoise.y
  const grit: N = fineNoise.z
  const sand: N = mobileStone ? float(0) : fineNoise.w
  // Guard all 5 bedding sin() calls and parting smoothsteps behind bedSeen > 0.001 so distant
  // reef, cobble, arch, and cave pixels skip them (derivatives above run unconditionally).
  const bedData: N = hasBedding ? Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    const bs = bedSeen.toVar()
    If(bs.greaterThan(0.001), () => {
      const hard: N = hardOf(bed).toVar()
      // A bed's tone runs into its neighbour's over a few pixels at their boundary, so a parting
      // that has healed leaves a soft change of tone and never a stair of pixels.
      // Skip neighbour hardOf/castOf (2x sin) on ~85% of bed interior pixels.
      const tone: N = float(hard).toVar()
      const cast0: N = castOf(bed).toVar()
      const cast: N = float(cast0).toVar()
      const intoW: N = max(float(0.035), bedPixel.mul(1.5)).toVar()
      If(edge.lessThan(intoW), () => {
        const into: N = float(0.5).sub(smoothstep(0, intoW, edge).mul(0.5)).toVar()
        If(into.greaterThan(0.001), () => {
          const beside: N = bed.add(through.sub(0.5).sign()).toVar()
          tone.assign(mix(hard, hardOf(beside), into))
          cast.assign(mix(cast0, castOf(beside), into))
        })
      })
      // A parting is as open as its own number says, and breaks off where the stone has healed.
      // Skip parting sin() on ~76% of bed interior pixels away from partings.
      const part: N = float(0).toVar()
      const partW: N = max(float(0.06), bedPixel.mul(2.5)).toVar()
      If(edge.lessThan(partW), () => {
        const partBand: N = float(1).sub(smoothstep(0.012, partW, edge)).toVar()
        If(partBand.greaterThan(0.001), () => {
          const open: N = sin(b.add(0.5).floor().mul(3.7).add(1.1)).mul(0.4).add(0.6)
          part.assign(partBand.mul(open).mul(smoothstep(-0.45, 0.1, lump)).mul(bs))
        })
      })
      const x: N = through.mul(2).sub(1).toVar(), x2: N = x.mul(x).toVar()
      const nose: N = float(1).sub(x2.mul(x2)).mul(hard.mul(0.55).add(0.45))
      out.assign(vec4(tone, cast, part, nose))
    })
    return out
  })().toVar() : vec4(0.5, 0, 0, 0)
  const tone: N = bedData.x
  const cast: N = bedData.y
  const parting: N = bedData.z
  const nose: N = bedData.w
  const up: N = normalWorldGeometry.y
  // Laminae run on through the partings without a step, so the relief has no edge to catch.
  // Some beds are finely laminated and some are massive; each fades out toward its partings.
  // Skip both sin() evaluations once beds or laminae fall below a pixel (~10 m away);
  // omit sub-pixel laminae on mobile to shrink fragment WGSL and register pressure.
  const hasLaminae = hasBedding && !mobileStone
  const laminae: N = hasLaminae ? Fn(() => {
    const out = float(0).toVar()
    If(bedSeen.greaterThan(0.001), () => {
      const w = bedSeen.mul(resolved(9)).toVar()
      If(w.greaterThan(0.001), () => {
        const edgeFade = smoothstep(0, 0.18, edge)
        out.assign(sin(b.mul(31).add(lump.mul(5))).mul(sin(bed.mul(4.1).add(0.3)).mul(0.5).add(0.5)).mul(edgeFade).mul(w))
      })
    })
    return out
  })().toVar() : float(0)
  const patina: N = smoothstep(0.1, 0.55, broad.add(lump.mul(0.25))).toVar()
  const hasSilt = typeof siltShare === 'number' ? siltShare > 0 : true
  const silt: N = hasSilt
    ? smoothstep(0.5, 0.95, up.add(lump.mul(0.22)).add(grit.mul(0.08))).mul(float(1).sub(pit.mul(0.5))).mul(float(0.5).mul(siltShare)).toVar()
    : float(0)

  const bodyRough: N = (Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return stoneBodyRoughF16({
        hasBed: float(hasBedding ? 1 : 0), toneIn: tone, castIn: cast, partIn: parting, bedSeenIn: bedSeen, edgeIn: edge, lamIn: laminae,
        lumpIn: lump, gritIn: grit, sandIn: sand, pitIn: pit, upIn: up, patinaIn: patina, siltIn: silt,
      })
    }
    const castSeen: N = hasBedding ? cast.mul(bedSeen).toVar() : float(0)
    const bedFootAO: N = hasBedding ? mix(float(1), smoothstep(0, 0.3, edge).mul(0.24).add(0.76), bedSeen) : float(1)
    const upAO: N = smoothstep(-1.0, 0.1, up).mul(0.24).add(0.76)
    const shade: N = float(1)
      .add(hasBedding ? tone.sub(0.5).mul(0.42).mul(bedSeen) : float(0))
      .add(hasLaminae ? laminae.mul(0.04) : float(0))
      .add(lump.mul(0.12)).add(grit.mul(0.08)).add(mobileStone ? float(0) : sand.mul(0.05))
      // Partings and pits hold no light; nor does the foot of a bed, or an overhang.
      .mul(hasBedding ? float(1).sub(parting.mul(0.6)) : float(1)).mul(float(1).sub(pit.mul(0.17)))
      .mul(bedFootAO)
      .mul(upAO)
    // Each bed has its own cast, warm to cool; patina warms and darkens what it stains.
    const hue: N = hasBedding
      ? mix(vec3(1), vec3(1.1, 0.98, 0.8), patina.mul(0.5))
        .mul(vec3(float(1).add(castSeen.mul(0.07)), 1, float(1).sub(castSeen.mul(0.09))))
      : mix(vec3(1), vec3(1.1, 0.98, 0.8), patina.mul(0.5))
    const rVal: N = float(0.9).sub(patina.mul(0.2)).add(silt.mul(0.1)).add(grit.mul(0.05)).add(parting.mul(0.08)).clamp(0.5, 1)
    return vec4(hue.mul(shade), rVal)
  })() as N).toVar()
  const body: N = bodyRough.xyz
  const pale = vec3(1.5, 1.46, 1.3)
  const paleGain = vec3(1.5 * 0.9, 1.46 * 0.9, 1.3 * 0.9)
  const paint = (base: N): N => {
    if (!hasSilt) return base.mul(body)
    return Fn((_: unknown[], builder: N) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return stonePaintSiltF16({ baseIn: base, bodyIn: body, siltIn: silt, gritIn: grit })
      }
      const bCol = base.toVar()
      const out = bCol.mul(body).toVar()
      const s = silt.toVar()
      // Skip silt luminance dot + double mix on vertical rock walls and undersides (~65% of rock pixels).
      If(s.greaterThan(0.001), () => {
        const lum = bCol.dot(vec3(0.3, 0.55, 0.15))
        // Silt is its own pale grey-buff, only loosely the colour of the stone under it.
        out.assign(mix(out, mix(bCol, vec3(lum), 0.6).mul(pale).mul(grit.mul(0.1).add(1)), s))
      })
      return out
    })()
  }
  const gain: N = hasSilt ? mix(body, paleGain, silt) : body
  const roughness: N = bodyRough.w

  // Metres of relief: proud beds, lumps and grain, pressed-in pits, and silt filling the
  // finest grain.
  const reliefScale = typeof relief === 'number' && typeof scale === 'number' ? relief / scale : float(relief).div(scale)
  const rawHeight: N = hasLaminae
    ? nose.mul(0.06).mul(bedSeen).add(laminae.mul(0.004)).add(lump.mul(0.03)).add(grit.mul(0.012)).add(sand.mul(0.0035).mul(float(1).sub(silt)))
    : mobileStone
      ? nose.mul(0.06).mul(bedSeen).add(lump.mul(0.03)).add(grit.mul(0.012))
      : nose.mul(0.06).mul(bedSeen).add(lump.mul(0.03)).add(grit.mul(0.012)).add(sand.mul(0.0035).mul(float(1).sub(silt)))
  const height: N = rawHeight.sub(pit.mul(0.022)).mul(reliefScale).toVar()
  const normal = (weight: N = 1): N => Fn(() => {
    // The relief's shared values (the noise octaves, the beds, the laminae) are first written at
    // the top of the shader by the colour's `anchor`. In PostChain's normals pre-pass the colour is
    // not built (skipInNormalsPrePass), so the height met them first inside the beds' and the
    // laminae's branches and wrote the four noise octaves there, twice, and once more at the top.
    // There the height reads them at the top first: zero times them, plus the height, is the
    // height. Every other pass builds the height as before.
    const relief: N = (hasLaminae ? fineNoise.x.add(bedData.x).add(laminae) : fineNoise.x.add(bedData.x)).mul(0).add(height)
    const dH = skipInNormalsPrePass(vec2(height.dFdx(), height.dFdy()), vec2(relief.dFdx(), relief.dFdy())).mul(weight).toVar()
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
  const anchor: N = (hasLaminae ? fineNoise.x.add(bedData.x).add(laminae) : fineNoise.x.add(bedData.x)).add(patina).add(silt).add(height).add(bodyRough.w).mul(0)
  return { gain, paint, roughness, normal, anchor }
}

/** Wrap a generated shape's arrays as a geometry. `living` adds what the living glow reads (bioGlow.ts). */
export function solidGeometry(shape: SolidMesh, living = false): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(shape.position, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(shape.normal, 3))
  g.setAttribute('color', new THREE.BufferAttribute(shape.color, 3))
  g.setAttribute('surf', new THREE.BufferAttribute(shape.surf, 2))
  if (living) g.setAttribute('bio', new THREE.BufferAttribute(shape.bio, 4))
  if (shape.index.length > 0) g.setIndex(new THREE.BufferAttribute(shape.index, 1))
  return g
}

/**
 * The closed solids of `shape` that `pick` keeps, as a shape of their own: the same vertices in
 * the same order, nothing moved. `pick` is given a solid's first vertex. The wraps for the
 * physics stay with the whole shape.
 */
export function solidParts(shape: SolidMesh, pick: (firstVertex: number) => boolean): SolidMesh {
  const ranges: [number, number, number, number][] = []
  for (let i = 0; i < shape.parts.length; i += 2) {
    if (pick(shape.parts[i])) {
      ranges.push([shape.parts[i], shape.parts[i + 1], shape.indexParts[i], shape.indexParts[i + 1]])
    }
  }
  const count = ranges.reduce((sum, [a, b]) => sum + b - a, 0)
  const iCount = ranges.reduce((sum, [, , ia, ib]) => sum + ib - ia, 0)
  const take = (from: Float32Array, width: number): Float32Array => {
    const out = new Float32Array(count * width)
    let at = 0
    for (const [a, b] of ranges) { out.set(from.subarray(a * width, b * width), at); at += (b - a) * width }
    return out
  }
  const parts = new Uint32Array(ranges.length * 2)
  const indexParts = new Uint32Array(ranges.length * 2)
  const index = new Uint32Array(iCount)
  let vAt = 0, iAt = 0
  for (let r = 0; r < ranges.length; r++) {
    const [va, vb, ia, ib] = ranges[r]
    const shift = vAt - va
    parts[r * 2] = vAt; vAt += vb - va; parts[r * 2 + 1] = vAt
    indexParts[r * 2] = iAt
    for (let k = ia; k < ib; k++) index[iAt++] = shape.index[k] + shift
    indexParts[r * 2 + 1] = iAt
  }
  return {
    position: take(shape.position, 3), normal: take(shape.normal, 3), color: take(shape.color, 3),
    surf: take(shape.surf, 2), bio: take(shape.bio, 4), index, parts, indexParts, hulls: [], top: shape.top,
  }
}

/** Whether the solid starting at `firstVertex` is bare stone (`Ring.gloss` 1): a crystal cluster's host rock, not a spire. */
export const bareSolid = (shape: SolidMesh, firstVertex: number): boolean => shape.surf[firstVertex * 2 + 1] > 0.5

/** Keys in the reef's geometry cache for the two halves of a kind drawn split. */
const ROCK_HALF = 100, CLEAR_HALF = 200

/**
 * Shared instanced opaque stone/reef material builder used by BenthicReef (rock, mineral, polyp)
 * and SeabedLife (seabed-cobbles + hydrothermal chimneys). Parameterizing stone scale/relief/
 * bedding/silt, polyp mode, roughness bias, pebble variety, and per-object soft-reef flex via
 * uniforms lets all four reuse one WGSL module and one GPURenderPipeline (~98 KB saved on mobile PowerVR).
 */
export function createOpaqueStoneMaterial(opts: {
  isPolyp?: number
  scale?: number
  relief?: number
  bedding?: number
  silt?: number
  roughBias?: number
  cobbleVariety?: number
  /** The material's name (one shader for all of them, labelled by whichever compiles it first). */
  name?: string
} = {}): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.88, metalness: 0.03 })
  mat.name = opts.name ?? 'benthic-stone'
  mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.84)
  const stoneU = uniform(new THREE.Vector4(opts.scale ?? 1, opts.relief ?? 1, opts.bedding ?? 1, opts.silt ?? 1))
  const modeU = uniform(new THREE.Vector4(opts.isPolyp ?? 0, opts.roughBias ?? 0, opts.cobbleVariety ?? 0, 0))
  const isPolyp = modeU.x.greaterThan(0.5)
  const roughBias = modeU.y
  const cobbleVar = modeU.z
  // Soft growth flexes (issue 465): one object uniform, so rock, stony coral, cobbles and soft
  // coral patches all share one material pipeline (stony/rock/cobble get NO_FLEX = 0 and skip it).
  const flex = (uniform(new THREE.Vector4()) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => reefFlexOf(object))
  const patch = (uniform(-1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.reefFlex as ReefFlex | undefined)?.patch ?? -1)
  mat.positionNode = reefFlexNode(flex, patch)
  Object.assign(mat, { stationaryPositionHistory: flex.x.add(flex.z).add(flex.w).greaterThan(0) })
  const viewDist = positionView.length().toVar()
  const vReefVert = vec3(
    float(1).sub(smoothstep(35, 75, viewDist)),
    float(instanceIndex).mul(0.6180339887).fract(),
    wakeFlare(positionWorld),
  ).toVarying('vReefVert')
  const fineMottleW = vReefVert.x
  const colony = vReefVert.y
  const flare = vReefVert.z
  const mobileStone = resolvedQualityProfile() === 'mobile'
  const makeMottle = (() => {
    if (mobileStone) {
      const fn = Fn(([pos]: [N]) => mx_noise_float(pos.mul(1.7)).mul(0.16).add(1), { pos: 'vec3', return: 'float' })
      return () => fn(positionLocal)
    }
    const fn = Fn(([pos, w]: [N, N]) => {
      const fine = float(0).toVar()
      If(w.greaterThan(0.001), () => { fine.assign(mx_noise_float(pos.mul(6.5)).mul(0.07).mul(w)) })
      return mx_noise_float(pos.mul(1.7)).mul(0.16).add(fine).add(1)
    }, { pos: 'vec3', w: 'float', return: 'float' })
    return () => fn(positionLocal, fineMottleW)
  })()
  const tint = attribute('color', 'vec3')
  const surf = attribute('surf', 'vec2')
  const bio = attribute('bio', 'vec4')
  const polypF = modeU.x
  const bare = surf.y.mul(float(1).sub(polypF)).toVar()
  // A polyp is painted with its mottle alone, its roughness and metalness are its own and its
  // normal takes none of the stone's relief (`bare` is 0), so nothing it draws reads the stone:
  // its noise octaves and beds are skipped. Times 1 for stone, so stone draws exactly as before.
  const stone = stoneLook(positionLocal, {
    bedAt: positionGeometry, scale: stoneU.x, relief: stoneU.y, bedding: stoneU.z, silt: stoneU.w, on: float(1).sub(polypF),
  })
  mat.colorNode = skipInNormalsPrePass(Fn(() => {
    // Anchor stoneLook's shared noise/bedding/relief vars once at top-level so color, roughness,
    // and normal reuse one WGSL emission instead of re-emitting 4x 3D Simplex + bedding 3x.
    const out = vec3(stone.anchor, stone.anchor, stone.anchor).toVar()
    If(isPolyp, () => {
      out.assign(tint.mul(makeMottle()))
    }).Else(() => {
      const b = bare.toVar()
      const baseTint = vec3(tint).toVar()
      If(cobbleVar.greaterThan(0.001).and(fineMottleW.greaterThan(0.001)), () => {
        baseTint.mulAssign(float(1).add(mx_noise_float(positionLocal.mul(1.9).add(41)).mul(0.14).mul(fineMottleW)))
      })
      const painted = stone.paint(baseTint).toVar()
      out.assign(painted)
      If(b.lessThan(0.999), () => {
        out.assign(mix(baseTint.mul(makeMottle()), painted, b))
      })
    })
    return out
  })(), vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(mix(mix(float(0.38), stone.roughness, bare), float(0.62), polypF).add(roughBias), float(1))
  mat.metalnessNode = skipInNormalsPrePass(mix(mix(float(0.1), float(0.03), bare), float(0.04), polypF), float(0))
  mat.normalNode = stone.normal(bare)
  const glow = surf.x
  const sight = positionWorld.sub(cameraPosition).normalize().toVar()
  // Use geometric view normal here so emissive mineral core glow does not force Three.js to
  // re-emit the entire stone.normal() dFdx/dFdy Mikkelsen block inside the emissive branch (#151).
  const facing = normalViewGeometry.dot(positionViewDirection).toVar()
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const out = vec3(0).toVar()
    If(glow.greaterThan(0.001), () => {
      If(isPolyp, () => {
        out.assign(polypGlow({
          color: tint.mul(1.0), mask: glow, cells: positionGeometry.mul(POLYP_DENSITY),
          along: bio.x, organ: bio.z, colony, dots: bio.w, world: positionWorld, flare,
        }))
      }).Else(() => {
        out.assign(mineralGlow({
          color: tint.mul(1.1), mask: glow, world: positionWorld, sight,
          along: bio.x, organ: bio.z.add(colony), vent: bio.w, facing,
        }))
      })
    })
    return out
  })(), vec3(0))
  applyCurve(mat, 'instance')
  return mat
}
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
