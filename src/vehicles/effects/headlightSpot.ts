import * as T from 'three/webgpu'
import {
  Fn, If, dot, exp, float, getDistanceAttenuation, inverseSqrt, lightTargetDirection, max, mix,
  positionWorld, renderGroup, smoothstep, uniform, vec3,
} from 'three/tsl'
import { cameraInWaterNode } from '../../world/water/daylight'
import { waterSight } from '../../world/water/sight'

/** Forward optics on the player's existing spots. No extra light, shadow map or render pass. */
export class HeadlightSpot extends T.SpotLight {
  readonly waterRange = new T.Vector3(1, 0, 1) // range multiplier, source water level, wet source gain
}

const extinction = uniform(0).setGroup(renderGroup).onRenderUpdate(() => waterSight.extinction)

/** Keep the first few metres at the original power. Farther out, a grazing bed loses
 * one power of distance to the lamp and another to the angle of incidence. */
export function grazingGain(distance: T.Node<'float'>, scale: T.Node<'float'>) {
  return mix(float(1), scale, smoothstep(3, 12, distance)).pow2()
}

const headlightWaterAttenFn = Fn(([lc, lightDist, range, worldY, camWater, ext]: [T.Node<'vec3'>, T.Node<'float'>, T.Node<'vec3'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>]) => {
  const out = lc.toVar()
  // Outside the spotlight cone or reach (~95% of underwater fragments), lc is zero: skip exp() and smoothsteps.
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
    out.mulAssign(throwGain.mul(transmission).mul(mix(float(1), below, depthMix)))
  })
  return out
}, {
  lc: 'vec3', lightDist: 'float', range: 'vec3', worldY: 'float', camWater: 'float', ext: 'float',
  return: 'vec3',
})

class HeadlightSpotNode extends T.SpotLightNode {
  override setupDirect(builder: T.NodeBuilder) {
    const spot = this.light as HeadlightSpot
    const self = this as unknown as {
      colorNode: T.Node<'vec3'>
      cutoffDistanceNode: T.Node<'float'>
      decayExponentNode: T.Node<'float'>
      getLightVector(b: T.NodeBuilder): T.Node<'vec3'>
      getSpotAttenuation(b: T.NodeBuilder, angleCos: T.Node<'float'>): T.Node<'float'>
    }
    const range = uniform(spot.waterRange).setGroup(renderGroup)
    if ((spot as unknown as { colorNode?: unknown }).colorNode || spot.map) {
      const direct = super.setupDirect(builder)!
      const lc = (direct.lightColor as T.Node<'vec3'>).toVar()
      const lightColor = headlightWaterAttenFn(lc, self.getLightVector(builder).length(), range, positionWorld.y, cameraInWaterNode, extinction)
      return { ...direct, lightColor }
    }
    const { colorNode, cutoffDistanceNode, decayExponentNode } = self
    const lightVector = self.getLightVector(builder)
    // Guard headlight cone, distance attenuation, mat4 spot-direction transform, and underwater beam
    // extinction behind uniform intensity > 0 (100% skipped in daytime) and squared cutoff distance
    // (~90% skipped at night), sharing one inverseSqrt for direction and distance.
    const lightDirOut = vec3(0, 0, 1).toVar()
    const lightColor = Fn(() => {
      const out = vec3(0).toVar()
      const c = colorNode.toVar()
      If(c.x.add(c.y).add(c.z).greaterThan(1e-5), () => {
        const lv = lightVector.toVar()
        const d2 = dot(lv, lv).toVar()
        const cutoff = cutoffDistanceNode.toVar()
        If(cutoff.lessThanEqual(0).or(d2.lessThan(cutoff.mul(cutoff))), () => {
          const invD = inverseSqrt(max(d2, 1e-12)).toVar()
          const dir = lv.mul(invD).toVar()
          lightDirOut.assign(dir)
          const angleCos = dir.dot(lightTargetDirection(spot))
          const spotAtten = self.getSpotAttenuation(builder, angleCos).toVar()
          If(spotAtten.greaterThan(1e-5), () => {
            const lightDistance = d2.mul(invD).toVar()
            const distAtten = getDistanceAttenuation({
              lightDistance,
              cutoffDistance: cutoff,
              decayExponent: decayExponentNode,
            })
            const lc = c.mul(spotAtten).mul(distAtten).toVar()
            out.assign(headlightWaterAttenFn(lc, lightDistance, range, positionWorld.y, cameraInWaterNode, extinction))
          })
        })
      })
      return out
    })().toVar()
    // Depend on lightColor so lightDirOut is guaranteed written before any consumer reads lightDirection.
    const lightDirection = lightDirOut.add(lightColor.mul(0))
    return { lightColor, lightDirection }
  }
}

HeadlightSpot.registerNode(HeadlightSpotNode)
