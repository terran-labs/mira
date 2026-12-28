import { worldLavaAltitude } from '../../../../shared/params'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { SliceStep } from '../../../core/sliced'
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
const clearance = 25 + POOL_RADIUS

/** `garden`: where the gardeners work now. `laid`: where they worked when the world was made. The pool of the made world is chosen
 * beside that one, or whoever joins after a stroke has moved them finds the family in another pool than those who were there. */
export function manateeHome(garden?: Bed, laid = garden): HomeRecipe<ManateePool> {
  return {
    family: 'manatees',
    plan: ctx => poolSteps(ctx, ctx.data.made ? garden : laid, laid),
    stands(p, untouched, now) {
      return untouched(p.x,p.z,POOL_RADIUS) && now.clear?.(p.x,p.z,POOL_RADIUS) !== false &&
        (!garden || [garden.site,...garden.caps].every(q => wrapDistance(p.x,p.z,q.x,q.z,p.size) >= clearance))
    },
  }
}

/** Prefer shallow sheltered water with light enough to grow a bed of grass.
 * Survey from the starting point, sharing the bank's obstacle survey. */
export function* poolSteps(ctx: WorldFaunaContext, garden?: Bed, laid = garden): Generator<SliceStep, ManateePool | undefined> {
  const { sampler, data: { size, seed } } = ctx
  const { plan, free } = yield* mireHomeSteps(ctx)
  const start = materializationPointOf(sampler), water = worldLavaAltitude.value
  const phase = hash2(1298, 1, seed) % 96
  const avoid = [...(garden ? [garden.site, ...garden.caps] : []), ...(plan ? [plan.bank] : [])]
  function bed(x: number, z: number) {
    const depth = water - sampler.heightAt(x, z)
    if (depth < 2.5 || depth > 9 || avoid.some(p => wrapDistance(x, z, p.x, p.z, size) < clearance)) return Infinity
    if (!free(x, z, POOL_RADIUS)) return Infinity
    let shallow = depth, deep = depth
    for (let dx = -12; dx <= 12; dx += 2) for (let dz = -12; dz <= 12; dz += 2) {
      if (dx * dx + dz * dz > POOL_RADIUS ** 2) continue
      const h = water - sampler.heightAt(x + dx, z + dz)
      shallow = Math.min(shallow, h)
      deep = Math.max(deep, h)
    }
    if (shallow < 2.3 || deep > 11) return Infinity
    return 25 * (deep - shallow) + 18 * Math.abs(depth - 3.4)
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
