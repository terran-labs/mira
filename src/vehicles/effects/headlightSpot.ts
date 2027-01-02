import * as T from 'three/webgpu'
import {
  Fn, If, diffuseColor, dot, exp, float, getDistanceAttenuation, inverseSqrt, lightTargetDirection, max, min, mix,
  normalView, positionView, positionWorld, renderGroup, select, smoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import { LAMP_DARK_GAIN_MAX, headlightDarkGround } from './lampDarkGround'
import { cameraInWaterNode } from '../../world/water/daylight'
import { waterSight } from '../../world/water/sight'
import { RIDE_HULL_LAYER } from './rideOverlayState'
import {
  RIDE_FAR_SPAN_MIN, RIDE_FAR_SPAN_MULT, RIDE_GRAZE_REF_NEAR, RIDE_GRAZE_SPAN_MIN, RIDE_GRAZE_SPAN_MULT,
  RIDE_GRAZE_START_MULT, RIDE_LAMP_OFF,
} from './rideLamp'

/** Forward optics on the player's existing spots. No extra light, shadow map or render pass. */
export class HeadlightSpot extends T.SpotLight {
  readonly waterRange = new T.Vector3(1, 0, 1) // range multiplier, source water level, wet source gain
  /** Metres from the lamp where its light starts and where it is full (rideLamp.ts). Negative: no fade. */
  readonly rideNear = new T.Vector2(RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1)
  /** Ride-camera far-beam ratio and rough-ground grazing lift (rideLamp.ts, #912). (1, 0) outside Ride. */
  readonly rideFar = new T.Vector2(RIDE_LAMP_OFF.farRatio, RIDE_LAMP_OFF.graze)
  constructor(
    color?: T.ColorRepresentation,
    intensity?: number,
    distance?: number,
    angle?: number,
    penumbra?: number,
    decay?: number,
  ) {
    super(color, intensity, distance, angle, penumbra, decay)
    // Keep the isolated Ride hull overlay's lightsNode identical to scenePass so opaque hulls
    // reuse scenePass's compiled WebGPU PBR pipelines with zero recompiles (#782).
    this.layers.enable(RIDE_HULL_LAYER)
  }
}

const extinction = uniform(0).setGroup(renderGroup).onRenderUpdate(() => waterSight.extinction)
/** light.headlightDarkGround, the least reflectance the lamps see (#715). */
const leastReflectance = uniform(headlightDarkGround.value).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, headlightDarkGround.value))

/** Keep the first few metres at the original power. Farther out, a grazing bed loses
 * one power of distance to the lamp and another to the angle of incidence. */
export function grazingGain(distance: T.Node<'float'>, scale: T.Node<'float'>) {
  return mix(float(1), scale, smoothstep(3, 12, distance)).pow2()
}

/**
 * Geometric incidence range over which underwater grazing-bed gain (the 2nd power of `waterRange.x`)
 * fades out on steep walls facing the headlights (#2089). Flat beds (`gNL <= 0.15`) keep full
 * squared grazing gain; steep walls (`gNL >= 0.65`) receive distance scaling without grazing over-boost.
 */
export const UNDERWATER_GRAZING_NL_START = 0.15
export const UNDERWATER_GRAZING_NL_END = 0.65

/**
 * Distance window (m) over which underwater source gain enters on steep surfaces facing the lamp,
 * holding back close pale lake walls while leaving far underwater reach intact (#2089).
 */
export const UNDERWATER_WALL_GAIN_START = 14
export const UNDERWATER_WALL_GAIN_END = 30

/**
 * Soft geometric irradiance ceiling for submerged HeadlightSpots (`spotAtten * distAtten *
 * underwaterGain * geomNL`, #2089). Matches GroundPools' ~2.5 * 0.067 bound smoothly without a hard
 * flat disc and reads the unperturbed geometric normal so bump-normal rock relief stays crisp.
 */
export const UNDERWATER_NEAR_IRRADIANCE_CAP = 0.16

const smooth01 = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export interface UnderwaterHeadlightGainInput {
  readonly lightDist: number
  readonly camDist: number
  readonly spotAtten: number
  readonly distAtten: number
  readonly geomNL: number
  readonly rangeX: number
  readonly rangeZ: number
  readonly waterLevel: number
  readonly worldY: number
  readonly camWater: number
  readonly ext: number
}

/**
 * Pure JS twin of the underwater multiplier inside `evalHeadlightSpotFn` (#2089).
 * Returns the scalar factor applied to `c * spotAtten * distAtten * rideEnv` (exact 1 in dry air).
 */
export function evalUnderwaterHeadlightGain(input: UnderwaterHeadlightGainInput): number {
  const {
    lightDist, camDist, spotAtten, distAtten, geomNL, rangeX, rangeZ, waterLevel, worldY, camWater, ext,
  } = input
  if (!(rangeX > 1) || !(lightDist >= 0) || !Number.isFinite(lightDist + camDist + spotAtten + distAtten + geomNL + rangeX + rangeZ)) {
    return 1
  }
  const safeRangeZ = Math.max(rangeZ, 1e-4)
  const gNL = Math.max(0, Math.min(1, geomNL))
  const far = smooth01(3, 12, lightDist)
  const s = 1 + (rangeX - 1) * far
  const graze = 1 - smooth01(UNDERWATER_GRAZING_NL_START, UNDERWATER_GRAZING_NL_END, gNL)
  const s2 = 1 + (s - 1) * graze
  const wallFar = smooth01(UNDERWATER_WALL_GAIN_START, UNDERWATER_WALL_GAIN_END, lightDist)
  const gainMix = wallFar + (far - wallFar) * graze
  const throwGain = s * s2 * (1 / safeRangeZ + (1 - 1 / safeRangeZ) * gainMix)
  const depthMix = smooth01(1, 1.04, rangeX)
  const geomIrr = Math.max(0, spotAtten) * Math.max(0, distAtten) * (safeRangeZ * throwGain) * gNL
  const irRatio = geomIrr / UNDERWATER_NEAR_IRRADIANCE_CAP
  const rawHold = 1 / Math.sqrt(irRatio * irRatio + 1)
  const nearHold = 1 + (rawHold - 1) * depthMix
  let transmission = 1
  if (far > 0 && camWater > 0.001) {
    const sightDist = Math.min(lightDist, Math.max(0, camDist))
    const extraPath = sightDist * (1 - 1 / rangeX) * far
    transmission = Math.exp(Math.min(3, extraPath * ext * camWater))
  }
  const below = smooth01(-0.05, 0.25, waterLevel - worldY)
  const surfaceClip = 1 + (below - 1) * depthMix
  return throwGain * nearHold * transmission * surfaceClip
}

// Pure typed helper shared by both headlights in every lit shader (one compiled WGSL/GLSL
// function instead of two inlined copies). Returns vec4(lightColor.rgb, invDist).
const evalHeadlightSpotFn = Fn(([
  c, lv, d2, cutoff, decay, coneCos, penumbraCos, spotDir, range, worldY, camWater, ext, near, farRatio,
  geomNormal, viewPos,
]: [
  T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>,
  T.Node<'float'>, T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>,
  T.Node<'vec2'>, T.Node<'float'>, T.Node<'vec3'>, T.Node<'vec3'>,
]) => {
  const out = vec4(0, 0, 0, 0).toVar()
  const invD = inverseSqrt(max(d2, 1e-12)).toVar()
  const spotAtten = smoothstep(coneCos, penumbraCos, dot(lv.mul(invD), spotDir)).toVar()
  If(spotAtten.greaterThan(1e-5), () => {
    const lightDist = d2.mul(invD).toVar()
    const distAtten = getDistanceAttenuation({
      lightDistance: lightDist,
      cutoffDistance: cutoff,
      decayExponent: decay,
    }).toVar()
    // From the Ride camera the driver's own lamp eases in over its first metres (#858) and recovers
    // full driving power down the road beyond near.y (#912). Outside Ride near.y < 0 -> exact 1.
    const nearFade = smoothstep(near.x, near.y, lightDist)
    const farSpan = max(near.y.mul(RIDE_FAR_SPAN_MULT), float(RIDE_FAR_SPAN_MIN))
    const farRamp = smoothstep(near.y, near.y.add(farSpan), lightDist)
    const rideEnv = select(near.y.greaterThan(0), nearFade.mul(mix(float(1), farRatio, farRamp)), float(1))
    const lc = c.mul(spotAtten).mul(distAtten).mul(rideEnv).toVar()
    If(range.x.greaterThan(1).and(lc.x.add(lc.y).add(lc.z).greaterThan(1e-6)), () => {
      const far = smoothstep(3, 12, lightDist).toVar()
      // Unperturbed geometric incidence: flat beds (gNL small) lose a second power of distance to
      // grazing angle and keep full s^2 throw gain; steep lake walls facing the lamp (gNL high) do
      // not, and defer source gain to far reach while holding near-field irradiance smoothly below
      // white-out without flattening bump-normal rock relief (#2089).
      const gNL = max(
        dot(geomNormal, lv.mul(invD)).mul(inverseSqrt(max(dot(geomNormal, geomNormal), float(1e-10)))),
        float(0),
      ).toVar()
      const s = mix(float(1), range.x, far).toVar()
      const graze = float(1).sub(smoothstep(float(UNDERWATER_GRAZING_NL_START), float(UNDERWATER_GRAZING_NL_END), gNL)).toVar()
      const s2 = mix(float(1), s, graze)
      const wallFar = smoothstep(float(UNDERWATER_WALL_GAIN_START), float(UNDERWATER_WALL_GAIN_END), lightDist)
      const gainMix = mix(wallFar, far, graze)
      const safeRangeZ = max(range.z, float(1e-4)).toVar()
      // Re-aiming wet spots picks up the underwater source gain. Reserve that gain
      // for the extended beam so the ground immediately in front keeps its exposure.
      const throwGain = s.mul(s2).mul(mix(safeRangeZ.reciprocal(), float(1), gainMix)).toVar()
      const depthMix = smoothstep(1, 1.04, range.x).toVar()
      const geomIrr = spotAtten.mul(distAtten).mul(safeRangeZ.mul(throwGain)).mul(gNL)
      const irRatio = geomIrr.mul(1 / UNDERWATER_NEAR_IRRADIANCE_CAP).toVar()
      const rawHold = inverseSqrt(irRatio.mul(irRatio).add(1))
      const nearHold = mix(float(1), rawHold, depthMix)
      // The scene still absorbs everything normally. Compensate only the light from this
      // emitter for the extra sight path actually traversed in water (bounded by camera distance so
      // close-up views never over-amplify beyond dry exposure). Bound amplification in the far haze.
      const transmission = float(1).toVar()
      If(far.greaterThan(0).and(camWater.greaterThan(0.001)), () => {
        const camDist = max(dot(viewPos, viewPos), float(1e-10)).sqrt()
        const sightDist = min(lightDist, camDist)
        const extraPath = sightDist.mul(float(1).sub(range.x.reciprocal())).mul(far)
        transmission.assign(exp(extraPath.mul(ext).mul(camWater).min(3)))
      })
      // Clip submerged spotlights cleanly at the water surface even at shallow submergence (#508).
      const below = smoothstep(-0.05, 0.25, range.y.sub(worldY))
      lc.mulAssign(throwGain.mul(nearHold).mul(transmission).mul(mix(float(1), below, depthMix)))
    })
    out.assign(vec4(lc, invD))
  })
  return out
}, {
  c: 'vec3', lv: 'vec3', d2: 'float', cutoff: 'float', decay: 'float', coneCos: 'float',
  penumbraCos: 'float', spotDir: 'vec3', range: 'vec3', worldY: 'float', camWater: 'float', ext: 'float',
  near: 'vec2', farRatio: 'float', geomNormal: 'vec3', viewPos: 'vec3',
  return: 'vec4',
})

/**
 * Geometric incidence (dot(N_geom, L)) above which headlights use 100% of the perturbed bump normal.
 * Below this grazing threshold (flat or gently sloped ground 5..40 m ahead of low headlamps),
 * screen-space dFdx/dFdy terrain bump slopes otherwise swing dot(N, L) between 0 and 400%+,
 * producing wavy horizontal zebra/diffractive streaks across the headlight cone (#1278).
 */
export const HEADLIGHT_GRAZING_RELIEF_END = 0.55

/** Minimum dot(normalView, L_eff) floor keeping irradiance = effNL * lightColor nonsingular (#1278). */
export const HEADLIGHT_GRAZING_DOT_FLOOR = 0.25

/** Pure JS twin of the grazing headlight normal stabilization used in HeadlightSpotNode (#1278). */
export function grazingHeadlightNormalFactor(geomNL: number, bumpNL: number): number {
  if (!Number.isFinite(geomNL) || !Number.isFinite(bumpNL) || geomNL <= 0) return 0
  const t = Math.min(1, Math.max(0, geomNL / HEADLIGHT_GRAZING_RELIEF_END))
  const reliefShare = t * t * (3 - 2 * t)
  return Math.max(0, geomNL + (bumpNL - geomNL) * reliefShare)
}

// Pure typed helper shared by both headlights on terrain and cave rock (#1278): blends perturbed
// bump incidence smoothly toward the unperturbed geometric incidence at grazing headlight angles
// while preserving 100% of bump relief on hills, cliffs and walls facing the beam.
// Returns vec4(effLightDir.xyz, colorScale) so PhysicalLightingModel's
// clamp(dot(normalView, effLightDir), 0, 1) * (lightColor * colorScale) === effNL * lightColor.
const stabilizeHeadlightGrazingFn = Fn(([rawDir, nBump, nGeom, grazeWeight]: [
  T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'float'>,
]) => {
  const gNL = dot(nGeom, rawDir).toVar()
  const bNL = dot(nBump, rawDir).toVar()
  const reliefShare = smoothstep(float(0), float(HEADLIGHT_GRAZING_RELIEF_END), gNL)
  const baseNL = max(mix(gNL, bNL, reliefShare), float(0)).toVar()
  // Ride-camera rough-ground grazing lift (#912): lifts shallow front-facing road angles toward
  // sqrt(gNL) past the near foreground; 0 on backfaces (gNL <= 0) and 0 outside Ride (grazeWeight === 0).
  const liftedNL = select(gNL.greaterThan(0), min(gNL, float(1)).sqrt(), float(0))
  const effNL = select(
    grazeWeight.greaterThan(0).and(gNL.greaterThan(0)),
    mix(baseNL, max(baseNL, liftedNL), grazeWeight),
    baseNL,
  ).toVar()
  const lift = max(float(HEADLIGHT_GRAZING_DOT_FLOOR).sub(bNL), float(0))
  const effDir = rawDir.add(nBump.mul(lift)).normalize().toVar()
  const effDot = max(dot(nBump, effDir), float(1e-4))
  return vec4(effDir, effNL.div(effDot))
}, {
  rawDir: 'vec3', nBump: 'vec3', nGeom: 'vec3', grazeWeight: 'float',
  return: 'vec4',
})

class HeadlightSpotNode extends T.SpotLightNode {
  override setupDirect(builder: T.NodeBuilder) {
    const spot = this.light as HeadlightSpot
    const self = this as unknown as {
      colorNode: T.Node<'vec3'>
      coneCosNode: T.Node<'float'>
      penumbraCosNode: T.Node<'float'>
      cutoffDistanceNode: T.Node<'float'>
      decayExponentNode: T.Node<'float'>
      getLightVector(b: T.NodeBuilder): T.Node<'vec3'>
    }
    const range = uniform(spot.waterRange).setGroup(renderGroup)
    const near = uniform(spot.rideNear).setGroup(renderGroup)
    const rideFar = uniform(spot.rideFar).setGroup(renderGroup)
    if ((spot as unknown as { colorNode?: unknown }).colorNode || spot.map) {
      return super.setupDirect(builder)!
    }
    const { colorNode, coneCosNode, penumbraCosNode, cutoffDistanceNode, decayExponentNode } = self
    const lightVector = self.getLightVector(builder)
    const mat = builder.material as { lampsAsPainted?: boolean; headlightBaseNormal?: T.Node<'vec3'> } | undefined
    const geomNormal = mat?.headlightBaseNormal ?? normalView
    // Guard headlight cone, distance attenuation, mat4 spot-direction transform, and underwater beam
    // extinction behind uniform intensity > 0 (100% skipped in daytime) and squared cutoff distance
    // (~90% skipped at night), sharing one compiled helper and one inverseSqrt across both spotlights.
    const packed = Fn(() => {
      const out = vec4(0, 0, 0, 0).toVar()
      const c = colorNode.toVar()
      If(c.x.add(c.y).add(c.z).greaterThan(1e-5), () => {
        const lv = lightVector.toVar()
        const d2 = dot(lv, lv).toVar()
        const cutoff = cutoffDistanceNode.toVar()
        If(cutoff.lessThanEqual(0).or(d2.lessThan(cutoff.mul(cutoff))), () => {
          out.assign(evalHeadlightSpotFn(
            c, lv, d2, cutoff, decayExponentNode, coneCosNode, penumbraCosNode,
            lightTargetDirection(spot), range, positionWorld.y, cameraInWaterNode, extinction, near, rideFar.x,
            geomNormal, positionView,
          ))
        })
      })
      return out
    })().toVar()
    const rawDir = lightVector.mul(packed.w)
    // Headlights light dark ground (#715): the lamps see every surface as reflecting at least
    // light.headlightDarkGround, so basalt and black glass return a visible pool (lampDarkGround.ts).
    // What is marked as no ground, an animal above all, is lit as it is painted (`lampsAsPainted`, #1065).
    if (mat?.lampsAsPainted) return { lightColor: packed.xyz, lightDirection: rawDir }
    const albedo = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)).max(1e-4)
    const darkGain = leastReflectance.div(albedo).clamp(1, LAMP_DARK_GAIN_MAX)
    const baseColor = packed.xyz.mul(darkGain)
    if (!mat?.headlightBaseNormal) return { lightColor: baseColor, lightDirection: rawDir }
    // On terrain and cave rock, guard grazing-normal stabilization inside the active beam cone so
    // daytime and out-of-cone fragments skip it completely (#1278).
    const baseNormal = mat.headlightBaseNormal
    const stabilized = Fn(() => {
      const out = vec4(rawDir, float(1)).toVar()
      If(packed.w.greaterThan(0), () => {
        const refNear = select(near.y.greaterThan(0), near.y, float(RIDE_GRAZE_REF_NEAR))
        const gStart = refNear.mul(RIDE_GRAZE_START_MULT)
        const gSpan = max(refNear.mul(RIDE_GRAZE_SPAN_MULT), float(RIDE_GRAZE_SPAN_MIN))
        const grazeWeight = select(
          rideFar.y.greaterThan(0),
          rideFar.y.mul(smoothstep(gStart, gStart.add(gSpan), packed.w.reciprocal())),
          float(0),
        )
        out.assign(stabilizeHeadlightGrazingFn(rawDir, normalView, baseNormal.normalize(), grazeWeight))
      })
      return out
    })().toVar()
    return { lightColor: baseColor.mul(stabilized.w), lightDirection: stabilized.xyz }
  }
}

HeadlightSpot.registerNode(HeadlightSpotNode)
