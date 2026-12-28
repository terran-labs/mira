/**
 * The ground a family walks and rests on, for a player who builds there (#542).
 *
 * Every plan is laid clear of the player's pieces, but a piece set down on open snow or grass is in nobody's way
 * and the world is not made again for it, so a family went on walking its old round through the new walls. Build mode
 * asks here whether somebody walks where a piece goes (madeGround.ts `makesRoom`).
 */
import type { SliceStep } from '../../core/sliced'
import { builtOn } from '../terrain/madeGround'
import { currentKeepOut, pieceGap, type KeepOut } from '../terrain/scatter'
import type { CreaturePath, CreaturePlan } from './plan'
import type { WorldFaunaContext } from './worldFauna'

/** A place on somebody's way, and the room they take up there, metres. */
export interface Way { x: number; z: number; radius: number }

/** Every step of a path, a metre or less apart. */
export function* pathWays(path: CreaturePath, radius: number): Generator<Way> {
  for (let i = 0, step = Math.max(1, Math.floor(1 / path.ds)); i < path.n; i += step) yield { x: path.x[i], z: path.z[i], radius }
}

/** Every step of a plan's rounds, and where those stand who have none. */
export function* waysOf(...plans: readonly (CreaturePlan | undefined)[]): Generator<Way> {
  for (const plan of plans) for (const { members } of plan?.groups ?? []) for (const { spec, legs, x, z } of members) {
    const radius = spec.species.radius * spec.scale
    if (!legs.length) yield { x, z, radius }
    for (const { path } of legs) yield* pathWays(path, radius)
  }
}

/** A plan as plain facts, for CastMember.round: who stands and walks where, and when. The ground it was found on is left out. */
export const roundsOf = (...plans: readonly (CreaturePlan | undefined)[]) => plans.map(plan => plan?.groups.map(({ grid, tripNeighbours, members, ...group }) =>
  ({ ...group, members: members.map(({ returns, ...member }) => member) })))

type Clear = NonNullable<WorldFaunaContext['clear']>
type World = Pick<WorldFaunaContext, 'clear' | 'open' | 'bare' | 'unbuilt' | 'arrival'> & { data: Pick<WorldFaunaContext['data'], 'built' | 'size'> }

/**
 * Plan a family as if nothing were built, and again round the pieces only where one stands in its way (#542).
 *
 * The world is made again for a piece only when somebody has to make room for it. Planned round every piece from the start, whoever
 * came later met other rounds than those who had watched the house go up beside the old ones. So a piece counts for a family from
 * the moment it stands on ground they use, and until then for nobody. They are `displaced` from then on: the plan hangs on every
 * piece in the ground it asked about (CastMember.displaced). `built`: only while planning round them, whether one reaches a disc.
 */
export function* roundThePieces<C extends World, T>(ctx: C, plan: (world: C, built?: Clear) => Generator<SliceStep, T>,
  ways: (plan: T) => Iterable<Way>): Generator<SliceStep, { plan: T; displaced: boolean }> {
  const { data, arrival, unbuilt } = ctx, pieces = data.built ?? [], taken = arrival?.taken
  if (!pieces.length) return { plan: yield* plan(ctx), displaced: false }
  if (unbuilt) {
    const first = yield* plan({ ...ctx, ...unbuilt }), all = [...ways(first)]
    if (!pieces.some(piece => crossesWay(piece, all, data.size))) return { plan: first, displaced: false }
    // The place in the first view goes to the plan they live by.
    if (arrival) arrival.taken = taken
    yield
  }
  return { plan: yield* plan(ctx, (x, z, r) => builtOn(data, x, z, r)), displaced: true }
}

let standing: readonly KeepOut[] | undefined = [], span = 0
/**
 * Somebody built or took away. Rounds go round a piece once it is in their way; a walk off the round, to somebody or out of
 * a vehicle's, can come by any other, so those ask what stands at that moment (plan.ts `sideTrip`).
 */
export function piecesChanged(worldSize: number): void { standing = undefined; span = worldSize }
/** What stands now, the same list until something changes, in a world this wide. */
export const piecesStanding = (): { pieces: readonly KeepOut[]; size: number } => ({ pieces: standing ??= currentKeepOut(), size: span })

/** Whether a piece reaches into any of it. */
export function crossesWay(piece: KeepOut, ways: Iterable<Way>, size: number): boolean {
  for (const { x, z, radius } of ways) if (pieceGap(piece, x, z, size) < piece.r + radius) return true
  return false
}
