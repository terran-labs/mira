import type { FaunaStimulus } from './AbyssalFauna'
import { MathUtils, Vector2, Vector4 } from 'three/webgpu'

/** Drawn headlight axis in world space. The fourth component fades with beam intensity. */
export const fishLamp = new Vector4(0, 0, -1, 0)

/** The additional horizontal separation of a fish from a moving hull and a lit cone.
 * Inputs are in the nearest image of the torus, relative to the vehicle. */
export function fishSeparation(dx: number, dy: number, dz: number, speed: number, lamp: Vector4, out: Vector2): void {
  const distance = Math.hypot(dx,dy,dz)
  const motion = (1 - MathUtils.smoothstep(distance,2,10)) * Math.min(1,speed/8)
  const radial = 2*motion/Math.max(0.7,Math.hypot(dx,dz))
  out.set(dx*radial,dz*radial)
  const along = dx*lamp.x + dy*lamp.y + dz*lamp.z
  if (lamp.w <= 0 || along <= 0 || along >= 18) return
  const sx = dx-lamp.x*along, sy = dy-lamp.y*along, sz = dz-lamp.z*along
  const beam = (1-MathUtils.smoothstep(Math.hypot(sx,sy,sz),0,1.1+0.28*along))
    * MathUtils.smoothstep(along,0,2) * (1-MathUtils.smoothstep(along,12,18)) * lamp.w
  const gain = 3*beam/Math.max(0.7,Math.hypot(sx,sz))
  out.x += sx*gain
  out.y += sz*gain
}

/** Near-field vehicles collected by WaterEffects once for the shoals, mantas and jellies. */
export const shoalTraffic: { vehicles: readonly FaunaStimulus[] } = { vehicles: [] }
