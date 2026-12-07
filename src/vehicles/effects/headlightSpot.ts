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

class HeadlightSpotNode extends T.SpotLightNode {
  override setupDirect(builder: T.NodeBuilder) {
    const direct = super.setupDirect(builder)!
    const spot = this.light as HeadlightSpot
    const range = uniform(spot.waterRange).setGroup(renderGroup)
    const strength = Fn(() => {
      const gain = float(1).toVar()
      If(range.x.greaterThan(1), () => {
        const d = (this.getLightVector(builder) as T.Node<'vec3'>).length().toVar()
        const far = smoothstep(3, 12, d)
        // Re-aiming wet spots picks up the underwater source gain. Reserve that gain
        // for the extended beam so the ground immediately in front keeps its exposure.
        const throwGain = grazingGain(d, range.x).mul(mix(range.z.reciprocal(), float(1), far))
        // The scene still absorbs everything normally. Compensate only the light from this
        // emitter, for the extra sight path in water. Bound amplification in the far haze.
        const extraPath = d.mul(float(1).sub(range.x.reciprocal())).mul(far)
        const transmission = exp(extraPath.mul(extinction).mul(cameraInWaterNode).min(3))
        const below = smoothstep(0, .5, range.y.sub(positionWorld.y))
        gain.assign(throwGain.mul(transmission).mul(mix(float(1), below, smoothstep(1, 1.25, range.x))))
      })
      return gain
    })()
    return { ...direct, lightColor: (direct.lightColor as T.Node<'vec3'>).mul(strength) }
  }
}

HeadlightSpot.registerNode(HeadlightSpotNode)
