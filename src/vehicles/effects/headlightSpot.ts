import * as T from 'three/webgpu'
import { Fn, If, exp, float, mix, positionWorld, renderGroup, smoothstep, uniform } from 'three/tsl'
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

const headlightWaterAttenFn = Fn(([lc, lightVec, range, worldY, camWater, ext]: [T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'vec3'>, T.Node<'float'>, T.Node<'float'>, T.Node<'float'>]) => {
  const out = lc.toVar()
  // Outside the spotlight cone or reach (~95% of underwater fragments), lc is zero: skip length(), exp(), and smoothsteps.
  If(range.x.greaterThan(1).and(lc.x.add(lc.y).add(lc.z).greaterThan(1e-6)), () => {
    const d = lightVec.length().toVar()
    const far = smoothstep(3, 12, d).toVar()
    // Re-aiming wet spots picks up the underwater source gain. Reserve that gain
    // for the extended beam so the ground immediately in front keeps its exposure.
    const throwGain = mix(float(1), range.x, far).pow2().mul(mix(range.z.reciprocal(), float(1), far))
    // The scene still absorbs everything normally. Compensate only the light from this
    // emitter, for the extra sight path in water. Bound amplification in the far haze.
    const transmission = float(1).toVar()
    If(far.greaterThan(0).and(camWater.greaterThan(0.001)), () => {
      const extraPath = d.mul(float(1).sub(range.x.reciprocal())).mul(far)
      transmission.assign(exp(extraPath.mul(ext).mul(camWater).min(3)))
    })
    // Clip submerged spotlights cleanly at the water surface even at shallow submergence (#508).
    const below = smoothstep(-0.05, 0.25, range.y.sub(worldY))
    const depthMix = smoothstep(1, 1.04, range.x)
    out.mulAssign(throwGain.mul(transmission).mul(mix(float(1), below, depthMix)))
  })
  return out
}, {
  lc: 'vec3', lightVec: 'vec3', range: 'vec3', worldY: 'float', camWater: 'float', ext: 'float',
  return: 'vec3',
})

class HeadlightSpotNode extends T.SpotLightNode {
  override setupDirect(builder: T.NodeBuilder) {
    const direct = super.setupDirect(builder)!
    const spot = this.light as HeadlightSpot
    const range = uniform(spot.waterRange).setGroup(renderGroup)
    const lc = (direct.lightColor as T.Node<'vec3'>).toVar()
    const lightColor = headlightWaterAttenFn(lc, this.getLightVector(builder) as T.Node<'vec3'>, range, positionWorld.y, cameraInWaterNode, extinction)
    return { ...direct, lightColor }
  }
}

HeadlightSpot.registerNode(HeadlightSpotNode)
