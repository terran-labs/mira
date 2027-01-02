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
 * (labs, tests) they describe dry air and the share is 1. The column over a mark seen from above is
 * measured to the mark's own water from the terrain's water field when it is live (localSurface.ts).
 */
import { Fn, If, cameraPosition, exp, float, inverseSqrt, max, mix, positionWorld, renderGroup, uniform } from 'three/tsl'
import { lensBlend, mediumHere } from './drawnSurface'
import { waterFieldParams } from './localSurface'
import { surfaceOffsetNode } from './sideOfSurface'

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
export const waterSight = { extinction: 0.06, level: -1e9, columnLoss: 0.23, lava: 0, hue: [1, 1, 1] as [number, number, number] }
const extinctionNode = uniform(0.06).setGroup(renderGroup).onRenderUpdate(() => waterSight.extinction)
const levelNode = uniform(-1e9).setGroup(renderGroup).onRenderUpdate(() => waterSight.level)
const columnLossNode = uniform(0.23).setGroup(renderGroup).onRenderUpdate(() => waterSight.columnLoss)
const lavaNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => waterSight.lava)

/** The uniforms a material's graph holds when it fades with the water, for checks. */
export const waterSightNodes: readonly N[] = [extinctionNode, levelNode, columnLossNode, lavaNode]

/** Dry air again, for a world torn down. */
export function resetWaterSight(): void {
  waterSight.extinction = 0.06; waterSight.level = -1e9; waterSight.columnLoss = 0.23; waterSight.lava = 0; waterSight.hue.fill(1)
}

/**
 * Share of a lamp's light on the bed that reaches a camera in the same water, into `out` by colour: what the scene fog leaves
 * of an opaque bed (underwater.ts: its colour drawn toward the water's own hue, then dissolved), for light that is added to the
 * picture afterwards and so never meets that fog. Far ground loses red first. `toEye` is the metres of water to the camera and
 * `thrown` those the lamp's long throw makes up for, as the real spot lights do (headlightSpot.ts).
 */
export function lampLightThroughWater(toEye: number, thrown: number, out: [number, number, number]): void {
  const { extinction, hue } = waterSight, kept = Math.exp(-toEye * extinction)
  const share = groundSeenThroughWater(sightNumbers, 1, toEye, extinction, 0, 0) * Math.exp(Math.min(3, thrown * extinction))
  for (let k = 0; k < 3; k++) out[k] = share * (hue[k] + (1 - hue[k]) * kept)
}

/**
 * `groundSeenThroughWater` for the fragment being shaded, with the same sight line the scene
 * fog measures (underwater.ts): the liquid ends at its surface for a line that leaves upward.
 */
export function groundSeenThroughWaterNode(): N {
  // Pass all four waterSightNodes as explicit Fn parameters so node traversal still discovers
  // them, while skipping sqrt/mat3/exp on dry-ground tyre marks above water (~99% of marks).
  return Fn(([ext, lvl, colLoss, isLava, under]: [N, N, N, N, N]) => {
    const out = float(1).toVar()
    // The water over this mark is its own water (#563): a lake's level where the field says it lies
    // under a lake, whatever water the camera is at. Without a field, the one level as before.
    const belowRaw = lvl.sub(positionWorld.y).toVar()
    If(waterFieldParams.x.greaterThan(0.5), () => {
      belowRaw.assign(-1)
      const local = surfaceOffsetNode(positionWorld).toVar()
      If(local.x.greaterThan(0.5), () => { belowRaw.assign(local.y.negate()) })
    })
    If(under.lessThanEqual(0.001), () => {
      If(belowRaw.greaterThan(0.001), () => {
        const below = belowRaw.min(1e3)
        const d = positionWorld.sub(cameraPosition).toVar()
        const absY = d.y.abs().mul(inverseSqrt(max(d.dot(d), 1e-10)))
        const column = below.mul(float(1.9).sub(absY.mul(0.6)))
        out.assign(exp(column.mul(colLoss.mul(COLUMN_SCATTER)).negate()))
      })
    }).Else(() => {
      const d = positionWorld.sub(cameraPosition).toVar()
      const distSq = max(d.dot(d), 1e-10).toVar()
      const invDist = inverseSqrt(distSq).toVar()
      const distance = distSq.mul(invDist).toVar()
      const viewY = d.y.mul(invDist).toVar()
      const exits = viewY.greaterThan(0).and(isLava.lessThan(0.5))
      const waterPath = distance.toVar()
      // Skip surface-exit division on downward underwater sight lines (nearly all ground marks).
      If(exits, () => {
        const toSurface = lvl.sub(cameraPosition.y).max(0).div(viewY.max(1e-5))
        waterPath.assign(distance.min(toSurface))
      })
      const kept = exp(waterPath.mul(ext).negate()).toVar()
      // Only the last tenth of visibility (kept < 0.1) eases out; closer marks skip Hermite + multiply.
      const within = kept.toVar()
      If(kept.lessThan(0.1), () => {
        const kt = kept.mul(10).toVar()
        within.assign(kept.mul(kt.mul(kt).mul(float(3).sub(kt.mul(2)))))
      })
      If(under.greaterThanEqual(0.999), () => {
        out.assign(within)
      }).Else(() => {
        const above = float(1).toVar()
        If(belowRaw.greaterThan(0.001), () => {
          const below = belowRaw.min(1e3)
          // viewY is already d.y * invDist (unit sight-line Y); reuse directly instead of dividing by distance again.
          const absY = viewY.abs()
          const column = below.mul(float(1.9).sub(absY.mul(0.6)))
          above.assign(exp(column.mul(colLoss.mul(COLUMN_SCATTER)).negate()))
        })
        out.assign(mix(above, within, under))
      })
    })
    return out
  })(extinctionNode, levelNode, columnLossNode, lavaNode, mediumHere(lensBlend))
}
