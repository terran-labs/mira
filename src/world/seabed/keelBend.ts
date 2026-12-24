/**
 * A tall sea plant bows under a hull instead of standing up through it (issue 533).
 *
 * Kelp, seaweed, lantern plumes and the soft reef (anemone crowns, sea fans, staghorn) lean
 * away from a hull through the sea's wake (seaWake.ts), but only sideways, and a shaft is held
 * to about a 45 degree bow. A 12 m kelp or a 6 m anemone crown under an Omega leaned aside and
 * still stood through its cabin and out of its roof.
 *
 * The wake already knows, for each cell, the world height of the hull that last pressed it
 * and half that hull's height. So a plant under a hull knows where the hull's keel is. Each
 * point of the stalk keeps its distance from the root (it swings, it does not stretch), and a
 * point that would stand above the keel is brought down to it, the height it gives up going
 * aside along the way the plant already leans. Low on the stalk nothing changes; above the keel
 * the stalk curves over and lies under the hull. The change is eased over KEEL_SOFT metres so
 * the stalk bends rather than kinks.
 *
 * It answers the wake's lean: full under a hull, nothing once the lean has fallen away. When
 * the hull leaves, the wake's springs let go and the plant rises back upright as they settle.
 *
 * `keelBow` is the plain function, for tests and for anything on the CPU; `keelBowNode` is the
 * same arithmetic for a plant's vertex shader, weighted by how much a hull covers the plant. Both shaders that draw tall sea plants use it
 * (SeabedLife.ts, BenthicReef.ts). Everything it reads is a uniform: no setting builds a shader.
 */
import { abs, float, max, min, renderGroup, smoothstep, step, uniform, vec2 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../shared/params'

/**
 * Preview (issue 533): tall sea plants bow under a hull. 0 is the sea as shipped: plants lean
 * aside and may stand through a vehicle. On in the beta for the owner to sign off.
 */
export const waterPlantKeel = defineParam({
  id: 'water.plantKeel', label: 'Sea plants bow under a hull instead of through it (preview)', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** Metres kept between a bowed plant and the keel over it. */
export const waterPlantKeelGap = defineParam({
  id: 'water.plantKeelGap', label: 'Sea plants: room kept under a hull, metres', group: 'Water', scope: 'client',
  default: 0.35, min: 0, max: 2, step: 0.05,
})

/** Metres over which a stalk eases from standing to lying under a keel. */
export const KEEL_SOFT = 0.8
/** The lowest a stalk is pressed, metres above its root, however low the keel. */
export const KEEL_FLOOR = 0.12
/** The wake lean (shader units) at which a plant starts to bow under the hull over it, and at which it is wholly bowed. */
export const KEEL_LEAN_FROM = 0.5
export const KEEL_LEAN_FULL = 0.8

const smooth01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

/** How much a plant bows to the keel for a wake lean (x, z), times the setting. */
export function keelWeight(leanX: number, leanZ: number, setting = waterPlantKeel.value): number {
  const s = Math.max(0, Math.min(1, Number.isFinite(setting) ? setting : 0))
  if (!(s > 0)) return 0
  const lean = Math.hypot(leanX, leanZ)
  return Number.isFinite(lean) ? s * smooth01((lean - KEEL_LEAN_FROM) / (KEEL_LEAN_FULL - KEEL_LEAN_FROM)) : 0
}

/**
 * The most a point of a plant rooted at `footY` may stand above its root under a hull whose
 * middle was at `touchY` and is `halfHeight` half tall, with `gap` metres kept clear. Infinity
 * where the hull is not over the plant (its middle below the root).
 */
export function keelClearance(footY: number, touchY: number, halfHeight: number, gap = waterPlantKeelGap.value): number {
  if (!Number.isFinite(footY + touchY + halfHeight + gap) || touchY < footY) return Infinity
  return Math.max(KEEL_FLOOR, touchY - Math.max(0, halfHeight) - Math.max(0, gap) - footY)
}

export interface KeelBow { aside: number; height: number }

/**
 * A point of a stalk `arm` metres from its root, drawn `aside` metres out and `height` metres
 * up, under a keel `clear` metres above the root, bowed by `weight` (0..1): where it is drawn
 * now. It keeps its distance from the root; what it comes down it goes aside. It never rises,
 * never comes in toward the root's axis, never goes below the root and never returns anything not finite.
 */
export function keelBow(arm: number, aside: number, height: number, clear: number, weight: number, out: KeelBow = { aside: 0, height: 0 }): KeelBow {
  out.aside = Number.isFinite(aside) ? aside : 0
  out.height = Number.isFinite(height) ? height : 0
  if (!(weight > 0) || !Number.isFinite(arm + aside + height + weight) || !Number.isFinite(clear)) return out
  const k = KEEL_SOFT
  const h = Math.max(k - Math.abs(height - clear), 0) / k
  const capped = Math.max(0, Math.min(height, clear) - h * h * k * 0.25)
  const target = height + (capped - height) * Math.min(1, weight)
  const reach = Math.max(arm, Math.hypot(aside, height))
  out.height = target
  out.aside = Math.max(aside, Math.sqrt(Math.max(reach * reach - target * target, 0)))
  return out
}

/**
 * The keel settings for a shader, (on, gap, 0, 0): one uniform in the render group, read by
 * every sea plant material.
 */
const keelSettings = new THREE.Vector4()
export const keelUniform = uniform(keelSettings).setGroup(renderGroup).onRenderUpdate(() => {
  const on = waterPlantKeel.value, gap = waterPlantKeelGap.value
  return keelSettings.set(Number.isFinite(on) ? Math.max(0, Math.min(1, on)) : 0, Number.isFinite(gap) ? Math.max(0, gap) : 0.35, 0, 0)
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * `keelWeight` times `keelClearance` and `keelBow`, for a vertex shader: from the wake read at
 * the plant's foot (`wake`: lean x, lean z, the pusher's height, its half height), the root's
 * world height, and the point's `arm`, `aside` and `height` (metres), a vec2 of where it is
 * drawn now: (aside, height). Unchanged with the setting at 0, under no hull, or for a hull
 * below the root. The caller turns `aside` along the way the plant already leans.
 */
export function keelBowNode(wake: N, footY: N, arm: N, aside: N, height: N, cover: N = float(1)): N {
  const on = keelUniform.x
  const lean = wake.xy.length()
  // `cover`: how much of the water over the plant a hull covers (seaWake.ts `wakeCoverNode`). The
  // wake's push reaches metres past a hull; only a plant a keel is over bows to it (issue 710:
  // seaweed and plumes lay flat on the sand while a hull was still metres away).
  const weight = smoothstep(KEEL_LEAN_FROM, KEEL_LEAN_FULL, lean).mul(on)
    .mul(step(footY, wake.z)).mul(cover)
  const clear = max(float(KEEL_FLOOR), wake.z.sub(max(wake.w, 0)).sub(keelUniform.y).sub(footY))
  const h = max(float(KEEL_SOFT).sub(abs(height.sub(clear))), 0).div(KEEL_SOFT)
  const capped = max(min(height, clear).sub(h.mul(h).mul(KEEL_SOFT * 0.25)), 0)
  const target = height.add(capped.sub(height).mul(weight.min(1)))
  const reach = max(arm, vec2(aside, height).length())
  const out = max(aside, max(reach.mul(reach).sub(target.mul(target)), 0).sqrt())
  return vec2(out, target)
}
