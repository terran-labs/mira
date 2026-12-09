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
  Fn, If, abs, attribute, cameraPosition, float, instanceIndex, max, min, mix, mx_noise_float, normalView, normalWorld, normalWorldGeometry, positionGeometry,
  positionLocal, positionPrevious, positionView, positionViewDirection, positionWorld, sin, time, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { qualityLevel } from '../../core/quality'
import { retire } from '../../core/retire'
import { applyCurve, batchCurvePivot, horizonState, markStaticCurveTree } from '../curve'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { seaLevel, seaSettled } from '../seaLevel'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { waterClarity } from '../water/params'
import { CRYSTAL, crystalGlow, crystalOpacityNode, mineralGlow, polypGlow, wakeFlare } from './bioGlow'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import { BENTHIC_KIND_COUNT, BENTHIC_STRIDE, benthicSoft, benthicSolid, worldReefLayout, type BenthicLayout } from './benthic'
import { BED, REEF_KIND, buildReefShape, reefKindFamily, type ReefFamily, type SolidMesh } from './reefShapes'
import { chassisGap } from './sceneryContact'
import { seaWake, wakeNode } from './seaWake'
import { crystalTranslucency, scenerySpringPhysics, waterPlantWake } from '../../../shared/previewParams'
import { defineParam } from '../../../shared/params'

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

/** The soft reef's motion (issue 465), live on the parameter registry. */
export const reefBend = defineParam({ id: 'water.reefBend', label: 'Soft reef: how far a passing wake bends it', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const reefSway = defineParam({ id: 'water.reefSway', label: 'Soft reef: how much the current sways it', group: 'Water', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
export const reefAnemoneSupple = defineParam({ id: 'water.reefAnemoneSupple', label: 'Soft reef: anemone suppleness', group: 'Water', scope: 'client', default: 1, min: 0, max: 1.5, step: 0.05 })
export const reefFanSupple = defineParam({ id: 'water.reefFanSupple', label: 'Soft reef: sea fan suppleness', group: 'Water', scope: 'client', default: 0.7, min: 0, max: 1.5, step: 0.05 })
export const reefStaghornSupple = defineParam({ id: 'water.reefStaghornSupple', label: 'Soft reef: staghorn suppleness', group: 'Water', scope: 'client', default: 0.3, min: 0, max: 1.5, step: 0.05 })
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
interface ReefFlex { kind: number; invTop: number; v: THREE.Vector4 }
const NO_FLEX = new THREE.Vector4(0, 0, 0, 0)
/** (bend, 1 / the shape's top, sway, 0) for a soft patch; all zero for anything stony. */
function reefFlexOf(object: THREE.Object3D | undefined): THREE.Vector4 {
  const f = object?.userData.reefFlex as ReefFlex | undefined
  if (!f) return NO_FLEX
  // The preview off (water.plantWake): the soft reef stands still.
  const supple = waterPlantWake.value > 0 ? Math.max(0, Math.min(1.5, suppleOf(f.kind))) : 0
  const bend = Math.max(0, Math.min(2, reefBend.value)) * supple
  const sway = Math.max(0, Math.min(3, reefSway.value)) * supple
  return f.v.set(Number.isFinite(bend) ? bend : 0, f.invTop, Number.isFinite(sway) ? sway : 0, 0)
}

/** A soft form a vehicle can brush, for the drag. */
interface SoftForm { mesh: THREE.InstancedMesh; slot: number; x: number; y: number; z: number; height: number; reach: number; firm: number }

/**
 * The flex for the polyp material's vertices (issue 465). Three has placed the vertex by its
 * instance here, so `positionLocal` is in the patch's frame, which only translates. The
 * instance's foot (`batchCurvePivot`) addresses the wake, so a form bends as one; the share
 * of the shape's height a vertex is at (`positionGeometry.y`, which is unscaled) sets how far
 * it moves: the root stays planted, the tips go furthest. A push far above or below the form
 * leaves it alone. Stony kinds get zero from their object uniform and skip all of it.
 */
function reefFlexNode(flex: N): N {
  const foot = batchCurvePivot('instance') as N
  return Fn((_: unknown[], builder: N) => {
    const p = positionLocal.toVar()
    If(flex.x.add(flex.z).greaterThan(0), () => {
      const share = positionGeometry.y.mul(flex.y).clamp(0, 1).toVar()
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
        const drop = off.dot(off).div(max(above, 0.3).mul(2)).min(above.mul(0.5))
        p.assign(vec3(p.x.add(off.x), p.y.sub(drop), p.z.add(off.y)))
      })
    })
    // The motion vectors see the form where it is drawn now, as mushroomBendNode does.
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()
}

const hermite = (x: N, lo: number, invSpan: number): N => {
  const shifted = lo === 0 ? x : x.sub(lo)
  const u = (invSpan === 1 ? shifted : shifted.mul(invSpan)).clamp(0, 1).toVar()
  return u.mul(u).mul(float(3).sub(u.mul(2)))
}
const invHermite = (x: N, lo: number, invSpan: number): N => float(1).sub(hermite(x, lo, invSpan))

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
  const resolved = (frequency: number): N => Fn(() => {
    const w = float(0).toVar()
    const fp = footprint.mul(frequency).toVar()
    If(fp.lessThan(0.75), () => {
      If(fp.greaterThan(0.25), () => { w.assign(invHermite(fp, 0.25, 2)) })
        .Else(() => { w.assign(1) })
    })
    return w
  })()

  const hasBedding = bedding > 0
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
    bedSeen = Fn(() => {
      const s = float(0).toVar()
      If(bedPixel.lessThan(0.6), () => {
        If(bedPixel.greaterThan(0.25), () => { s.assign(invHermite(bedPixel, 0.25, 1 / 0.35).mul(bedding)) })
          .Else(() => { s.assign(bedding) })
      })
      return s
    })().toVar()
  }
  const hardOf = (id: N): N => sin(id.mul(BED.hardK).add(BED.hardP)).mul(0.5).add(0.5)
  const castOf = (id: N): N => sin(id.mul(1.3).add(2.1))
  const broad: N = mx_noise_float(q.mul(0.21)).toVar()
  // Skip sub-pixel high-frequency 3D Simplex noise octaves hierarchically: since resolved(f) is
  // strictly decreasing in frequency (1.7 < 3.1 < 6.5 < 21), a pixel past the lump cutoff skips
  // all three finer Hermite curves and branches in one check.
  const fineNoise: N = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const wLump = resolved(1.7).toVar()
    If(wLump.greaterThan(0.001), () => {
      out.x.assign(mx_noise_float(q.mul(1.7)).mul(wLump))
      const wPit = resolved(3.1).toVar()
      If(wPit.greaterThan(0.001), () => {
        const pitN = mx_noise_float(q.mul(3.1).add(31)).toVar()
        If(pitN.greaterThan(0.42), () => {
          If(pitN.lessThan(0.74), () => { out.y.assign(hermite(pitN, 0.42, 1 / 0.32).mul(wPit)) })
            .Else(() => { out.y.assign(wPit) })
        })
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
  const bedData: N = hasBedding ? Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    const bs = bedSeen.toVar()
    If(bs.greaterThan(0.001), () => {
      const hard: N = hardOf(bed).toVar()
      // A bed's tone runs into its neighbour's over a few pixels at their boundary, so a parting
      // that has healed leaves a soft change of tone and never a stair of pixels.
      // Skip smoothstep division and neighbour hardOf/castOf (2x sin) on ~85% of bed interior pixels.
      const tone: N = float(hard).toVar()
      const cast0: N = castOf(bed).toVar()
      const cast: N = float(cast0).toVar()
      const intoW: N = max(float(0.035), bedPixel.mul(1.5)).toVar()
      If(edge.lessThan(intoW), () => {
        const iu: N = edge.div(intoW).toVar()
        const into: N = float(0.5).sub(iu.mul(iu).mul(float(3).sub(iu.mul(2))).mul(0.5)).toVar()
        If(into.greaterThan(0.001), () => {
          const beside: N = bed.add(through.sub(0.5).sign()).toVar()
          tone.assign(mix(hard, hardOf(beside), into))
          cast.assign(mix(cast0, castOf(beside), into))
        })
      })
      // A parting is as open as its own number says, and breaks off where the stone has healed.
      // Skip smoothstep division and parting sin() on ~76% of bed interior pixels away from partings.
      const part: N = float(0).toVar()
      const partW: N = max(float(0.06), bedPixel.mul(2.5)).toVar()
      If(edge.lessThan(partW), () => {
        const partBand: N = float(1).toVar()
        If(edge.greaterThan(0.012), () => {
          const pu: N = edge.sub(0.012).div(partW.sub(0.012)).toVar()
          partBand.assign(float(1).sub(pu.mul(pu).mul(float(3).sub(pu.mul(2)))))
        })
        If(partBand.greaterThan(0.001), () => {
          const open: N = sin(b.add(0.5).floor().mul(3.7).add(1.1)).mul(0.4).add(0.6)
          part.assign(partBand.mul(open).mul(hermite(lump, -0.45, 1 / 0.55)).mul(bs))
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
  // Skip resolved(9) Hermite and both sin() evaluations once beds or laminae fall below a pixel (~10 m away).
  const laminae: N = hasBedding ? Fn(() => {
    const out = float(0).toVar()
    If(bedSeen.greaterThan(0.001), () => {
      const w = bedSeen.mul(resolved(9)).toVar()
      If(w.greaterThan(0.001), () => {
        const edgeFade = float(1).toVar()
        If(edge.lessThan(0.18), () => { edgeFade.assign(hermite(edge, 0, 1 / 0.18)) })
        out.assign(sin(b.mul(31).add(lump.mul(5))).mul(sin(bed.mul(4.1).add(0.3)).mul(0.5).add(0.5)).mul(edgeFade).mul(w))
      })
    })
    return out
  })().toVar() : float(0)
  const patina: N = Fn(() => {
    const p = float(0).toVar()
    const x = broad.add(lump.mul(0.25)).toVar()
    If(x.greaterThan(0.1), () => {
      If(x.lessThan(0.55), () => { p.assign(hermite(x, 0.1, 1 / 0.45)) })
        .Else(() => { p.assign(1) })
    })
    return p
  })().toVar()
  const silt: N = siltShare > 0
    ? Fn(() => {
      const s = float(0).toVar()
      const x = up.add(lump.mul(0.22)).add(grit.mul(0.08)).toVar()
      If(x.greaterThan(0.5), () => {
        const sh = float(1).toVar()
        If(x.lessThan(0.95), () => { sh.assign(hermite(x, 0.5, 1 / 0.45)) })
        s.assign(sh.mul(float(1).sub(pit.mul(0.5))).mul(0.5 * siltShare))
      })
      return s
    })().toVar()
    : float(0)

  const castSeen: N = hasBedding ? cast.mul(bedSeen).toVar() : float(0)
  const bedFootAO: N = hasBedding ? Fn(() => {
    const ao = float(1).toVar()
    If(bedSeen.greaterThan(0.001).and(edge.lessThan(0.3)), () => {
      ao.assign(mix(float(1), hermite(edge, 0, 1 / 0.3).mul(0.24).add(0.76), bedSeen))
    })
    return ao
  })() : float(1)
  const upAO: N = Fn(() => {
    const ao = float(1).toVar()
    If(up.lessThan(0.1), () => {
      ao.assign(hermite(up, -1.0, 1 / 1.1).mul(0.24).add(0.76))
    })
    return ao
  })()
  const shade: N = float(1)
    .add(hasBedding ? tone.sub(0.5).mul(0.42).mul(bedSeen) : float(0))
    .add(hasBedding ? laminae.mul(0.04) : float(0))
    .add(lump.mul(0.12)).add(grit.mul(0.08)).add(sand.mul(0.05))
    // Partings and pits hold no light; nor does the foot of a bed, or an overhang.
    .mul(hasBedding ? float(1).sub(parting.mul(0.6)) : float(1)).mul(float(1).sub(pit.mul(0.17)))
    .mul(bedFootAO)
    .mul(upAO)
  // Each bed has its own cast, warm to cool; patina warms and darkens what it stains.
  const hue: N = hasBedding
    ? mix(vec3(1), vec3(1.1, 0.98, 0.8), patina.mul(0.5))
      .mul(vec3(float(1).add(castSeen.mul(0.07)), 1, float(1).sub(castSeen.mul(0.09))))
    : mix(vec3(1), vec3(1.1, 0.98, 0.8), patina.mul(0.5))
  const body: N = hue.mul(shade).toVar()
  const pale = vec3(1.5, 1.46, 1.3)
  const paleGain = vec3(1.5 * 0.9, 1.46 * 0.9, 1.3 * 0.9)
  const paint = (base: N): N => {
    if (!(siltShare > 0)) return base.mul(body)
    return Fn(() => {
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
  const gain: N = siltShare > 0 ? mix(body, paleGain, silt) : body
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

export class BenthicReef implements System {
  /** `world.scenerySpringPhysics`: on, soft growth drags gently at a vehicle passing through. */
  private brushEnabled = false
  /** Soft forms by patch, for the brush drag. */
  private soft: SoftForm[][] = []
  private softCount = 0
  private readonly softReach = new Map<number, number>()
  private readonly probe = { x: 0, y: 0, z: 0 }
  private readonly dragImpulse = { x: 0, y: 0, z: 0 }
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
    this.group.matrixAutoUpdate = false
    this.group.matrixWorldAutoUpdate = false
    this.unregisterPrePassSkip = registerPrePassSkip(scene, this.group)
    // Every material: a mottle drawn from position, so a 10 m spire is not flat paint. The
    // colour node multiplies the vertex and instance colours; it does not replace them.
    // Pack fine-mottle fade, colony phase, and wake flare into one vec3 varying to stay well under WebGPU's 16-varying limit.
    const viewDist = positionView.length().toVar()
    const vReefVert = vec3(
      invHermite(viewDist, 35, 1 / 40),
      float(instanceIndex).mul(0.6180339887).fract(),
      wakeFlare(positionWorld),
    ).toVarying('vReefVert')
    const fineMottleW = vReefVert.x
    const colony = vReefVert.y
    const flare = vReefVert.z
    const makeMottle = () => Fn(() => {
      const fine = float(0).toVar()
      const w = fineMottleW.toVar()
      If(w.greaterThan(0.001), () => { fine.assign(mx_noise_float(positionLocal.mul(6.5)).mul(0.07).mul(w)) })
      return mx_noise_float(positionLocal.mul(1.7)).mul(0.16).add(fine).add(1)
    })()
    this.polypMaterial.colorNode = vec3(makeMottle())
    // Soft growth flexes (issue 465): one object uniform, so a stony patch and a soft one share
    // this material and its pipeline, and no setting builds a shader.
    const flex = (uniform(new THREE.Vector4()) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => reefFlexOf(object))
    this.polypMaterial.positionNode = reefFlexNode(flex)
    // The flex carries itself into positionPrevious, so the motion vectors (CurvedVelocity)
    // keep their history for every coral at rest, the stony ones always, and reject it only on
    // a soft vertex that is moving this frame, as the grottos' mushrooms do.
    Object.assign(this.polypMaterial, { stationaryPositionHistory: flex.x.add(flex.z).greaterThan(0) })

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
    // Build mottle inside the bare < 0.999 branch so bare host rock truly skips both 3D Simplex noise calls,
    // while keeping `stone.gain` unconditional so stoneLook's screen derivatives stay in uniform control flow.
    const bare = surf.y
    this.mineralMaterial.colorNode = Fn(() => {
      const b = bare.toVar()
      const gain = stone.gain.toVar()
      const out = vec3(gain).toVar()
      If(b.lessThan(0.999), () => {
        out.assign(mix(vec3(makeMottle()), gain, b))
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
    const crystalNear = invHermite(viewDist, CRYSTAL.lightNear, 1 / (CRYSTAL.lightFar - CRYSTAL.lightNear)).toVarying('vCrystalNear')
    this.crystalMaterial.colorNode = vec3(makeMottle())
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

  /** How far out from its axis a soft kind's growth reaches at unit girth, from its drawn shape. */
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
    this.soft = []
    this.softCount = 0
    for (const p of this.patches) {
      if (p.family === 'crystal') unregisterAcrossWater(p.mesh)
      this.group.remove(p.mesh)
      p.mesh.dispose()
      retire(p.mesh)
    }
    this.patches = []
    this.patchHorizonBase = []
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

  /**
   * True while a rebuild is under way. A rebuild ends by calling update, and update rebuilds when
   * a setting has changed: without this, a setting that never reads the same twice (a number
   * that is not a number, issue 419) had the two call each other until the stack ran out.
   */
  private rebuilding = false
  rebuild(): void {
    if (this.rebuilding) return
    this.rebuilding = true
    try { this.plant() } finally { this.rebuilding = false }
  }

  private plant(): void {
    this.clear()
    this.brushEnabled = scenerySpringPhysics.value > 0
    this.translucent = crystalTranslucency.value > 0
    this.softReach.clear()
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
      const softKind = benthicSoft(kindIdx)
      if (softKind) {
        const flex: ReefFlex = { kind: kindIdx, invTop: 1 / Math.max(0.5, this.shapeFor(kindIdx).top), v: new THREE.Vector4() }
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
        const h = hash2(i, kindIdx, data.seed)
        q.setFromAxisAngle(up, yaw)
        const girth = inst[i * BENTHIC_STRIDE + 6]
        m.compose(p.set(x, y, z), q, sc.set(girth, s, girth))
        mesh.setMatrixAt(slot, m)
        if (softKind && this.brushEnabled) {
          softList.push({ mesh, slot, x, y, z, height: this.shapeFor(kindIdx).top * s, reach: this.reachOf(kindIdx) * girth, firm: reefFirmness(kindIdx) })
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
      mesh.castShadow = false
      mesh.receiveShadow = true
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
        spires.receiveShadow = true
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
    })

    // Solid formations: each of the shape's convex wraps, scaled and turned as the instance is
    // drawn. An arch gets one wrap per stretch of its curve, so the way through stays open.
    const scaled: number[] = []
    for (const c of layout.colliders) {
      const half = c.yaw / 2
      const rotation = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
      const hulls = this.shapeFor(c.kind).hulls
      for (const hull of hulls) {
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
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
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
  }

  /**
   * A vehicle brushing through soft growth (antlers, fans, anemones) is held back a little: a
   * drag on its level velocity, firmer low on a form than at its tips, only where the growth is
   * drawn. It only ever takes speed away, never along the vertical, and never more than a small
   * share in a step, so it cannot lift, launch, turn or speed up a vehicle (AGENTS.md: nothing
   * but physics moves a player). Stony corals are firm static colliders and need nothing here.
   */
  interact(body: RAPIER.RigidBody, dt: number): void {
    if (!this.brushEnabled || this.softCount === 0 || !(dt > 0) || !body.isDynamic()) return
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
    for (let iz = iz0; iz <= iz1; iz++) {
      const row = (((iz % PATCHES) + PATCHES) % PATCHES) * PATCHES
      for (let ix = ix0; ix <= ix1; ix++) {
        const list = this.soft[row + (((ix % PATCHES) + PATCHES) % PATCHES)]
        if (!list) continue
        for (let i = 0; i < list.length; i++) {
          const f = list[i]
          if (p.y < f.y - 2 || p.y > f.y + f.height + 2 || f.slot >= f.mesh.count) continue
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
          share += depth * (1 - 0.6 * up) * f.firm
        }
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

  update(): void {
    const qLevel = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    // Never from inside a rebuild, and never because the sea's level is not a number both times (issue 419).
    if (!this.rebuilding && (
      !this.built || this.brushEnabled !== (scenerySpringPhysics.value > 0) ||
      this.translucent !== (crystalTranslucency.value > 0) ||
      kind !== this.builtSeaKind ||
      (!Object.is(sea, this.builtSea) && seaSettled())
    )) {
      this.rebuild()
      return
    }
    if (qLevel !== this.activeQuality) this.applyQuality(qLevel)
    if (!this.group.visible || !this.camera) return
    const c = this.camera.position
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
    const maxDist = aboveSea ? Math.min(this.drawDistance, 140) : this.drawDistance
    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum = aboveSea && Math.abs(proj0) > 1e-6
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
    this.clear()
    this.unregisterPrePassSkip()
    this.scene.remove(this.group)
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    for (const m of Object.values(this.materials)) m.dispose()
  }
}
