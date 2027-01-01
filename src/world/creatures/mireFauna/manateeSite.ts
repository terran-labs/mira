import { worldLavaAltitude } from '../../../../shared/params'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { SliceStep } from '../../../core/sliced'
import { nearCavern } from '../../terrain/caves/cavernLayout'
import { hash2 } from '../../terrain/noise'
import { materializationPointOf } from '../../terrain/spawn'
import { livesAtSteps, type HomeRecipe } from '../home'
import type { Bed } from '../waft/plant'
import type { WorldFaunaContext } from '../worldFauna'
import { mireHomeSteps } from './bank'

export interface ManateePool {
  x: number
  z: number
  water: number
  size: number
  phase: number
}

// Includes the calf outside the round, the adults' paddles and room to visit.
export const POOL_RADIUS = 12
/** Extra open-water buffer around POOL_RADIUS so no cliff, wall, or cave rises at the perimeter (#1729). */
export const POOL_BUFFER = 4
const clearance = 25 + POOL_RADIUS

/** True when (x, z) lies inside or too close to any cavern or spring cave rock mass (#1729). */
export function nearAnyManateeCave(data: WorldFaunaContext['data'], x: number, z: number, margin: number): boolean {
  if (nearCavern(data, x, z, margin)) return true
  for (const c of data.caves ?? []) {
    if (wrapDistance(x, z, c.x, c.z, data.size) < c.depthBack + c.halfWidth + margin) return true
  }
  return false
}

/** `garden`: where the gardeners work now. `laid`: where they worked when the world was made. The pool of the made world is chosen
 * beside that one, or whoever joins after a stroke has moved them finds the family in another pool than those who were there. */
export function manateeHome(garden?: Bed, laid = garden): HomeRecipe<ManateePool> {
  const outer = POOL_RADIUS + POOL_BUFFER
  return {
    family: 'manatees',
    plan: ctx => poolSteps(ctx, ctx.data.made ? garden : laid, laid),
    stands(p, untouched, now) {
      return untouched(p.x,p.z,POOL_RADIUS) && now.clear?.(p.x,p.z,outer) !== false &&
        now.open?.(p.x,p.z,outer) !== false && !nearAnyManateeCave(now.data, p.x, p.z, outer) &&
        (!garden || [garden.site,...garden.caps].every(q => wrapDistance(p.x,p.z,q.x,q.z,p.size) >= clearance))
    },
  }
}

/** Prefer shallow sheltered water with light enough to grow a bed of grass.
 * Survey from the starting point, sharing the bank's obstacle survey. */
export function* poolSteps(ctx: WorldFaunaContext, garden?: Bed, laid = garden): Generator<SliceStep, ManateePool | undefined> {
  const { sampler, data, data: { size, seed } } = ctx
  const { plan, free } = yield* mireHomeSteps(ctx)
  const start = materializationPointOf(sampler), water = worldLavaAltitude.value
  const phase = hash2(1298, 1, seed) % 96
  const avoid = [...(garden ? [garden.site, ...garden.caps] : []), ...(plan ? [plan.bank] : [])]
  const outer = POOL_RADIUS + POOL_BUFFER
  const outer2 = outer * outer, inner2 = POOL_RADIUS * POOL_RADIUS
  function bed(x: number, z: number) {
    const depth = water - sampler.heightAt(x, z)
    if (depth < 2.6 || depth > 9 || avoid.some(p => wrapDistance(x, z, p.x, p.z, size) < clearance)) return Infinity
    if (!free(x, z, outer) || ctx.open?.(x, z, outer) === false || nearAnyManateeCave(data, x, z, outer)) return Infinity
    // Fast cardinal/diagonal pre-reject before the 1 m fine depth & cliff-slope scan (#1729).
    for (const r of [6, POOL_RADIUS, outer]) {
      const minD = r <= POOL_RADIUS ? 2.5 : 1.85
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI * 0.25
        const h = water - sampler.heightAt(x + r * Math.cos(a), z + r * Math.sin(a))
        if (h < minD || h > 11.5) return Infinity
      }
    }
    let shallow = depth, deep = depth
    for (let dx = -outer; dx <= outer; dx += 1) for (let dz = -outer; dz <= outer; dz += 1) {
      const r2 = dx * dx + dz * dz
      if (r2 > outer2) continue
      const h = water - sampler.heightAt(x + dx, z + dz)
      if (r2 <= inner2) {
        if (h < 2.5 || h > 11) return Infinity
        // Reject sharp submerged ledges, walls, or vertical banks inside the pool (#1729).
        const hx = water - sampler.heightAt(x + dx + 1, z + dz)
        const hz = water - sampler.heightAt(x + dx, z + dz + 1)
        if (Math.abs(hx - h) > 0.55 || Math.abs(hz - h) > 0.55) return Infinity
        shallow = Math.min(shallow, h)
        deep = Math.max(deep, h)
      } else if (h < 1.85) {
        return Infinity
      }
    }
    return 25 * (deep - shallow) + 18 * Math.abs(depth - 3.6)
  }
  // A change to the bed need not displace a family that can still swim over it.
  if (ctx.data.made) {
    const first = yield* livesAtSteps(ctx, { ...manateeHome(garden, laid), stands: () => true })
    if (first && Number.isFinite(bed(first.x, first.z))) return first
  }
  let best: ManateePool | undefined, score = Infinity
  // Equal area per candidate. Prefer a level bed near the landing over
  // an abrupt underwater slope that the nose could reach but the fins cannot.
  for (let i = 1; i <= 4096; i++) {
    if (i % 32 === 0) yield
    const radius = 12 * Math.sqrt(i)
    if (radius > score) break
    const a = i * 2.399963229728653 + phase
    const x = wrapCoord(start.x + radius * Math.cos(a), size)
    const z = wrapCoord(start.z + radius * Math.sin(a), size)
    const cost = radius + bed(x, z)
    if (cost < score) {
      score = cost
      best = { x, z, water, size, phase }
    }
  }
  return best
}
