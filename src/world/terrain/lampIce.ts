/**
 * The frozen sea round a headlight (#1233). A frozen sea with open water in it has two surfaces side by
 * side: the ice, and the sea's bed metres below. The light on the ground (vehicles/effects/pools.ts) is a
 * sheet of 4 m squares, so a sheet laid on both hung from the ice's edge like a curtain, and its top half
 * lay over the open water as a pale corner. The owner's rule is that no lamp lights the water (#277).
 *
 * One answer for a lamp, as LampCave is for caves:
 *   - over the ice, its light falls on the ice. The ice is carried on level past its edge, and the distance
 *     to that edge says where the light ends. The sheet stays flat, and is cut along the true edge and not
 *     along its own squares;
 *   - under the ice's level, in the open water or beneath the ice, its light falls on the bed alone.
 *
 * The edge is the one the ice is drawn and driven on (seaLeads.ts leadEdgeAt). Null on every world and
 * place without such an edge, where nothing changes. Plain numbers, no renderer; a query allocates nothing.
 */
import { EDGE_KNOWN, RAGGED_AMP, leadEdgeAt, nearestLead, type LeadPlan, type LeadPoint } from './seaLeads'

/** What a lamp's light lands on by an edge of the ice, for one lamp until the next `find`. */
export interface LampIce {
  /** The ice's top (or the land above it), carried on level over open water; the bed, for a lamp under the ice's level. */
  readonly surfaceAt: (x: number, z: number) => number
  /** Metres from a place to the edge of the ice: positive on it, negative over open water, never over ICE_EDGE_FAR. */
  readonly edgeAt: (x: number, z: number) => number
}

/**
 * The most `edgeAt` says: as far as the plan is exact. The sheet interpolates it across a 4 m square, and
 * a distance that is not the true one at a corner would move the edge between the corners.
 */
export const ICE_EDGE_FAR = EDGE_KNOWN
/** Metres past a lamp's reach an edge still matters: the far corners of the squares its light ends in. */
const PAST_REACH = 8

export class LampIces implements LampIce {
  private under = false
  private level = 0
  private plan: LeadPlan | null = null
  private readonly nearest: LeadPoint = { x: 0, z: 0, hx: 1, hz: 0, edge: 0, open: 0 }

  /** `sea` is read on each query: its ice comes, goes and moves with the world's settings. */
  constructor(private readonly sea: {
    seaLeads(): LeadPlan
    /** The ice's top, or -Infinity with no frozen sea. */
    readonly iceSurfaceLevel: number
    /** The ground as drawn, without the sea's ice. */
    renderHeightAt(x: number, z: number): number
  }) {}

  /** The ice for a lamp at (x, y, z) that is under it or has an edge of it within `reach` metres; null for every other lamp. */
  find(x: number, y: number, z: number, reach: number): LampIce | null {
    const level = this.sea.iceSurfaceLevel
    if (!(level > -Infinity) || !Number.isFinite(x + y + z + reach)) return null
    const plan = this.sea.seaLeads()
    this.under = y < level
    // Nobody gets under a whole sheet of ice, and one with no edge near is plain ground.
    if (plan.count === 0) return null
    if (!this.under && !nearestLead(plan, x, z, reach + PAST_REACH + RAGGED_AMP * plan.ragged, this.nearest)) return null
    this.level = level
    this.plan = plan
    return this
  }

  readonly surfaceAt = (x: number, z: number): number => {
    const bed = this.sea.renderHeightAt(x, z)
    return this.under || bed > this.level ? bed : this.level
  }

  readonly edgeAt = (x: number, z: number): number =>
    this.under ? ICE_EDGE_FAR : Math.min(ICE_EDGE_FAR, leadEdgeAt(this.plan!, x, z))
}
