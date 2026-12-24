/**
 * The residents' sculpt: the shared one, built at one of three triangle budgets.
 *
 * Eleven Yeti and six bears are drawn at once. A creature's near level may not pass 12,000
 * triangles unless it is a named hero animal, which may go to 35,000 under a budget for the
 * scene (the owner, 24 December 2026). The shapes were modelled at about 24,000, so one rule
 * here thins or thickens every loft, not a hand edit at every call:
 *
 *   0  lean      about 12,000: fewer rings round each part, one step fewer along it, a thin coat of broad locks
 *   1  middle    about 24,000: most of the modelled rings, twice the locks
 *   2  hero      under 35,000: the skin as modelled, with the rest spent on locks of hair,
 *                because the coat and its outline are where a close look finds the difference
 *
 * Eyes and noses (the glossy parts) keep their sculpted roundness at every budget: they are
 * small, and a faceted eye is the first thing a close look finds.
 */
import type * as THREE from 'three/webgpu'
import { Sculpt, type Coat } from '../worldFauna/sculpt'

type Loft = Sculpt['loft']
/** A lock's length against the coat length its part was modelled with. */
const SHAG_LENGTH = 2.8
/** Each budget: rings round a loft against the modelled count, steps taken off along it, locks to a square metre of skin. */
const BUDGETS = [
  { rings: .7, fewerSteps: 1, locks: 55 },
  { rings: .85, fewerSteps: 0, locks: 115 },
  { rings: 1, fewerSteps: 0, locks: 195 },
]

export class Lean extends Sculpt {
  private readonly detail: number

  constructor(ctx: ResidentCoat, parent: THREE.Group, name: string, glossy = false) {
    super(ctx, parent, name, glossy)
    // Glossy parts are built as modelled at every budget (and carry no hair).
    this.detail = glossy ? 2 : Math.min(2, Math.max(0, Math.round(ctx.detail ?? 0)))
  }

  override loft(points: Parameters<Loft>[0], paint: Parameters<Loft>[1], options: Parameters<Loft>[2] = {}) {
    const { rings = 12, steps = 2, coat = 0 } = options
    const budget = BUDGETS[this.detail]
    // The coat is locks of long hair. The short needle tufts the shapes were modelled with are left
    // out under it: they showed as bright splinters between the locks.
    const hair = coat ? { coat: 0, shag: coat * SHAG_LENGTH, shagDensity: budget.locks } : {}
    super.loft(points, paint, { ...options, ...hair, rings: Math.max(6, Math.round(rings * budget.rings)), steps: Math.max(1, steps - budget.fewerSteps) })
  }
}
