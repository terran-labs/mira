import * as T from 'three/webgpu'
import {
  Fn, If, diffuseColor, dot, exp, float, getDistanceAttenuation, inverseSqrt, lightTargetDirection, max, mix,
  positionWorld, renderGroup, smoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import { LAMP_DARK_GAIN_MAX, headlightDarkGround } from './lampDarkGround'
import { cameraInWaterNode } from '../../world/water/daylight'
import { waterSight } from '../../world/water/sight'
import { RIDE_HULL_LAYER } from './rideOverlayState'
import { RIDE_LAMP_OFF } from './rideLamp'

/** Forward optics on the player's existing spots. No extra light, shadow map or render pass. */
export class HeadlightSpot extends T.SpotLight {
  readonly waterRange = new T.Vector3(1, 0, 1) // range multiplier, source water level, wet source gain
  /** Metres from the lamp where its light starts and where it is full (rideLamp.ts). Negative: no fade. */
  readonly rideNear = new T.Vector2(RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1)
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

// Pure typed helper shared by both headlights in every lit shader (one compiled WGSL/GLSL
// function instead of two inlined copies). Returns vec4(lightColor.rgb, invDist).
const evalHeadlightSpotFn = Fn(([c, lv, d2, cutoff, decay, coneCos, penumbraCos, spotDir, range, worldY, camWater, ext, near]: [
  T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>,
  T.Node<'float'>, T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>,
  T.Node<'vec2'>,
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
    })
    // From the Ride camera the driver's own lamp eases in over its first metres (#858, rideLamp.ts):
    // both edges are negative everywhere else, which is 1 at every distance.
    const lc = c.mul(spotAtten).mul(distAtten).mul(smoothstep(near.x, near.y, lightDist)).toVar()
    If(range.x.greaterThan(1).and(lc.x.add(lc.y).add(lc.z).greaterThan(1e-6)), () => {
      const far = smoothstep(3, 12, lightDist).toVar()
      // Re-aiming wet spots picks up the underwater source gain. Reserve that gain
      // for the extended beam so the ground immediately in front keeps its exposure.
      const throwGain = mix(float(1), range.x, far).pow2().mul(mix(range.z.reciprocal(), float(1), far))
      // The scene still absorbs everything normally. Compensate only the light from this
      // emitter, for the extra sight path in water. Bound amplification in the far haze.
      const transmission = float(1).toVar()
      If(far.greaterThan(0).and(camWater.greaterThan(0.001)), () => {
        const extraPath = lightDist.mul(float(1).sub(range.x.reciprocal())).mul(far)
        transmission.assign(exp(extraPath.mul(ext).mul(camWater).min(3)))
      })
      // Clip submerged spotlights cleanly at the water surface even at shallow submergence (#508).
      const below = smoothstep(-0.05, 0.25, range.y.sub(worldY))
      const depthMix = smoothstep(1, 1.04, range.x)
      lc.mulAssign(throwGain.mul(transmission).mul(mix(float(1), below, depthMix)))
    })
    out.assign(vec4(lc, invD))
  })
  return out
}, {
  c: 'vec3', lv: 'vec3', d2: 'float', cutoff: 'float', decay: 'float', coneCos: 'float',
  penumbraCos: 'float', spotDir: 'vec3', range: 'vec3', worldY: 'float', camWater: 'float', ext: 'float',
  near: 'vec2',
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
    if ((spot as unknown as { colorNode?: unknown }).colorNode || spot.map) {
      return super.setupDirect(builder)!
    }
    const { colorNode, coneCosNode, penumbraCosNode, cutoffDistanceNode, decayExponentNode } = self
    const lightVector = self.getLightVector(builder)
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
            lightTargetDirection(spot), range, positionWorld.y, cameraInWaterNode, extinction, near,
          ))
        })
      })
      return out
    })().toVar()
    // Headlights light dark ground (#715): the lamps see every surface as reflecting at least
    // light.headlightDarkGround, so basalt and black glass return a visible pool (lampDarkGround.ts).
    // What is marked as no ground, an animal above all, is lit as it is painted (`lampsAsPainted`, #1065).
    if ((builder.material as { lampsAsPainted?: boolean } | undefined)?.lampsAsPainted) return { lightColor: packed.xyz, lightDirection: lightVector.mul(packed.w) }
    const albedo = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)).max(1e-4)
    const darkGain = leastReflectance.div(albedo).clamp(1, LAMP_DARK_GAIN_MAX)
    return { lightColor: packed.xyz.mul(darkGain), lightDirection: lightVector.mul(packed.w) }
  }
}

HeadlightSpot.registerNode(HeadlightSpotNode)
