/**
 * How much of a detail painted on the ground survives the water between it and the camera.
 *
 * Issue 331 (the owner, 5 December 2026: "Your underwater tread marks suck"). A tyre mark
 * multiplies the picture already drawn (RibbonBatch.ts). Under water that picture is the bed
 * already dissolved into the water's haze by the scene fog (underwater.ts), so a mark at full
 * strength darkened the haze itself: two charcoal stripes running out through the teal distance.
 * A mark is a shade of the bed, so it must lose its contrast exactly as the bed does.
 *
 * `groundSeenThroughWater` is that share, one function for numbers (tests) and shader nodes:
 *
 * - Camera in the water: the share of the bed's own colour left in the pixel, the fog node's
 *   `residual` (underwater.ts): e^(-distance x extinction), with the same soft last tenth.
 * - Camera above the water: the fog's column absorption is a multiply, which a multiplying mark
 *   already passes through unchanged, and the water surface drawn over it tints both alike.
 *   What is left is the fine contrast scattered away by the column: e^(-column x loss).
 *
 * The uniforms are written by `Underwater.update` once a frame. With no Underwater installed
 * (labs, tests) they describe dry air and the share is 1.
 */
import { cameraPosition, cameraWorldMatrix, exp, float, mix, normalize, positionView, positionWorld, renderGroup, select, smoothstep, uniform } from 'three/tsl'
import { lensBlend, mediumHere } from './drawnSurface'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** The arithmetic `groundSeenThroughWater` needs, for numbers (tests) or shader nodes. */
export interface SightOps<X> {
  /** e^(-a x b) */
  decay(a: X, b: X): X
  smoothstep(a: number, b: number, x: X): X
  mul(a: X, b: X): X
  mix(a: X, b: X, t: X): X
}
export const sightNumbers: SightOps<number> = {
  decay: (a, b) => Math.exp(-a * b),
  smoothstep: (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) },
  mul: (a, b) => a * b,
  mix: (a, b, t) => a + (b - a) * t,
}
const sightNodes: SightOps<N> = {
  decay: (a, b) => exp(a.mul(b).negate()),
  smoothstep: (a, b, x) => smoothstep(a, b, x),
  mul: (a, b) => a.mul(b),
  mix: (a, b, t) => mix(a, b, t),
}

/**
 * Share (0..1) of a ground detail's contrast that reaches the camera. `under` is 0..1 how far
 * the pixel is seen from inside the liquid; `waterPath` the metres of liquid along the sight
 * line and `extinction` its loss per metre (camera in the liquid); `column` the metres of water
 * over the detail along the sight line and `columnLoss` its loss per metre (camera above; 0
 * column on dry ground).
 */
export function groundSeenThroughWater<X>(o: SightOps<X>, under: X, waterPath: X, extinction: X, column: X, columnLoss: X): X {
  const kept = o.decay(waterPath, extinction)
  // The fog node's `residual`: the last tenth of the bed dissolves softly, and so does the mark.
  const within = o.mul(kept, o.smoothstep(0, 0.1, kept))
  return o.mix(o.decay(column, columnLoss), within, under)
}

/** Share of the column's per-metre loss that is contrast scattered away, seen from above. */
export const COLUMN_SCATTER = 0.5

/** Written by `Underwater.update`; dry air until then. */
export const waterSight = { extinction: 0.06, level: -1e9, columnLoss: 0.23, lava: 0 }
const extinctionNode = uniform(0.06).setGroup(renderGroup).onRenderUpdate(() => waterSight.extinction)
const levelNode = uniform(-1e9).setGroup(renderGroup).onRenderUpdate(() => waterSight.level)
const columnLossNode = uniform(0.23).setGroup(renderGroup).onRenderUpdate(() => waterSight.columnLoss)
const lavaNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => waterSight.lava)

/** The uniforms a material's graph holds when it fades with the water, for checks. */
export const waterSightNodes: readonly N[] = [extinctionNode, levelNode, columnLossNode, lavaNode]

/** Dry air again, for a world torn down. */
export function resetWaterSight(): void {
  waterSight.extinction = 0.06; waterSight.level = -1e9; waterSight.columnLoss = 0.23; waterSight.lava = 0
}

/**
 * `groundSeenThroughWater` for the fragment being shaded, with the same sight line the scene
 * fog measures (underwater.ts): the liquid ends at its surface for a line that leaves upward.
 */
export function groundSeenThroughWaterNode(): N {
  const distance = positionView.length()
  const view = cameraWorldMatrix.transformDirection(positionView)
  const toSurface = levelNode.sub(cameraPosition.y).max(0).div(view.y.max(1e-5))
  const exits = view.y.greaterThan(0).and(lavaNode.lessThan(0.5))
  const waterPath = select(exits, distance.min(toSurface), distance)
  const sight = normalize(positionWorld.sub(cameraPosition))
  // Nothing over dry ground, and nothing where no water surface is live (level far below).
  const below = levelNode.sub(positionWorld.y).clamp(0, 1e3)
  const column = below.mul(float(1.3).add(float(1).sub(sight.y.abs()).mul(0.6)))
  // Half the column's loss: its absorption already reaches the mark through the multiply.
  return groundSeenThroughWater(sightNodes, mediumHere(lensBlend), waterPath, extinctionNode, column, columnLossNode.mul(COLUMN_SCATTER))
}
