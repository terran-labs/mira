/**
 * The residents' sculpt: the shared one, built at one of three triangle budgets.
 *
 * Eleven Yeti and six bears are drawn at once. A creature's near level may not pass 12,000
 * triangles unless it is a named hero animal, which may go to 35,000 under a budget for the
 * scene (the owner, 24 December 2026). The shapes were modelled at about 24,000, so one rule
 * here thins or thickens every loft, not a hand edit at every call:
 *
 *   0  lean      about 12,000: fewer rings round each part, one step fewer along it
 *   1  modelled  about 24,000: as sculpted
 *   2  hero      under 35,000: the same skin as modelled, with the extra spent on locks of hair,
 *                because the coat and its outline are where a close look finds the difference
 *
 * Eyes and noses (the glossy parts) keep their sculpted roundness at every budget: they are
 * small, and a faceted eye is the first thing a close look finds.
 */
import type * as THREE from 'three/webgpu'
import { Sculpt, type Coat } from '../worldFauna/sculpt'

type Loft = Sculpt['loft']
/** A lock's length against the coat length its part was modelled with, and locks to a square metre of skin at each budget. */
const SHAG_LENGTH = 2.8, SHAG = [90, 220, 420]
/** A coat with the budget its animal is built at, `fauna.residentDetail`. */
export type ResidentCoat = Coat & { detail?: number }

export class Lean extends Sculpt {
  private readonly detail: number

  constructor(ctx: ResidentCoat, parent: THREE.Group, name: string, glossy = false) {
    super(ctx, parent, name, glossy)
    this.detail = glossy ? 1 : ctx.detail ?? 0
  }

  override loft(points: Parameters<Loft>[0], paint: Parameters<Loft>[1], options: Parameters<Loft>[2] = {}) {
    const { rings = 12, steps = 2, coat = 0 } = options
    // The coat is locks of long hair; the short needle tufts under them are kept few and short.
    const hair = coat ? { coat: coat * .5, shag: coat * SHAG_LENGTH, shagDensity: SHAG[this.detail] } : {}
    if (this.detail < 1) super.loft(points, paint, { ...options, ...hair, rings: Math.max(6, Math.round(rings * .7)), steps: Math.max(1, steps - 1) })
    else super.loft(points, paint, { ...options, ...hair })
  }
}
