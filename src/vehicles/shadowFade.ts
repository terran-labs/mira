/**
 * Another vehicle's shadow dissolves at the end of its reach (`vehicle.shadowFar`) and comes back
 * the same way, over `lod.fadeSeconds` (issue 1015). It used to go in one frame, a dark patch as
 * wide as the car blinking out 45 m ahead of you, and 20 m ahead for a Buggy.
 *
 * The parts that cast are the same ones all the way through: while the shadow leaves, each texel
 * of the shadow map keeps or drops them by the shared screen threshold, and the shadow filter
 * turns that screen into a paler shadow. Three calls a part before and after it draws that part
 * into a shadow map, so the look of the vehicle's own materials is never touched.
 *
 * Every vehicle wears it all the time, the player's own too, and a whole shadow is the same shader
 * with a share of 1: nothing is built the first time a shadow fades. A part must wear it before its
 * first shadow draw, whose shader the renderer keeps for good: the vehicle's matrix walk sees to it.
 *
 * Dropping texels costs a phone's GPU work it saves by itself, and that is not measured for shadow
 * maps, so where `lod.solidMask` keeps masks off solid shapes a shadow still goes in one frame.
 */
import type * as THREE from 'three/webgpu'
import { Fn, uniform, vec4 } from 'three/tsl'
import { ditherThreshold } from '../world/lod/ditherThreshold'
import { resolvedQualityProfile } from '../core/quality'
import { lodFadeSeconds, solidMask } from '../world/lod/lodTransitions'

type ShadowCall = THREE.Object3D['onBeforeShadow']
type ShadowMaterial = THREE.Material & { colorNode?: unknown }

const wearers = new WeakMap<object, VehicleShadowFade>()
const share = uniform(1).onObjectUpdate(({ object }) => (object ? wearers.get(object)?.share : undefined) ?? 1)
const dissolved = Fn(() => {
  ditherThreshold().greaterThanEqual(share).discard()
  return vec4(0, 0, 0, 1)
})()

/** The shadow pass's own output, put back after each part. Parts are drawn one after another, so one slot is enough. */
let plain: unknown = null
/** Whether shadows dissolve on this device: read by every vehicle's step, before any shadow is drawn. */
let soft: boolean | null = null
const softHere = () => solidMask(resolvedQualityProfile() === 'mobile')
const before = (...call: Parameters<ShadowCall>) => {
  const material = call[5] as ShadowMaterial
  plain = material.colorNode
  if (soft ??= softHere()) material.colorNode = dissolved
}
const after = (...call: Parameters<ShadowCall>) => { (call[5] as ShadowMaterial).colorNode = plain }

/** Give a stand in that is only drawn to build its shaders the shadow shader of the real part. */
export function wearShadowFade(part: THREE.Object3D): void { part.onBeforeShadow = before; part.onAfterShadow = after }

export class VehicleShadowFade {
  /** How much of the shadow is there: 1 whole, 0 gone. */
  share = 1
  private started = false

  /** One frame toward whole or gone. True while the vehicle casts at all. A vehicle seen for the first time starts at its end state. */
  step(dt: number, gone: boolean): boolean {
    soft = softHere()
    const end = gone ? 0 : 1, seconds = soft ? lodFadeSeconds.value : 0
    if (!this.started || !(seconds > 0)) this.share = end
    else this.share = gone ? Math.max(0, this.share - dt / seconds) : Math.min(1, this.share + dt / seconds)
    this.started = true
    return this.share > 0
  }

  /** Put the fade on a part. A part with shadow calls of its own (Rey's outline) keeps them; one that came from another vehicle fades with this one. */
  wear(part: THREE.Object3D): void {
    const worn = wearers.has(part)
    wearers.set(part, this)
    if (worn) return
    const own = Object.prototype.hasOwnProperty.call(part, 'onBeforeShadow') ? part.onBeforeShadow : null
    const ownAfter = Object.prototype.hasOwnProperty.call(part, 'onAfterShadow') ? part.onAfterShadow : null
    part.onBeforeShadow = own ? (...call) => { own.apply(part, call); before(...call) } : before
    part.onAfterShadow = ownAfter ? (...call) => { after(...call); ownAfter.apply(part, call) } : after
  }
}
