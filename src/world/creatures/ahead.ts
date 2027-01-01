/**
 * The long part of a family's planning, found while those it takes the place of still live there (#542).
 *
 * A stroke on the ground a family lives by has it made again in view, and the old one goes in the same step as the new
 * one comes. Searching a whole marsh for the new home in that step held the picture for 0.2 s on a slow phone. So the search
 * runs first, a few milliseconds a frame (`planAhead`), and the making that follows takes what it found (`planned`).
 */
import type { SliceStep } from '../../core/sliced'
import { NotingSampler, type GroundTiles } from '../terrain/groundTiles'
import type { WorldFaunaContext } from './worldFauna'

/** Whoever plans: the context a family is made with, its own object each time. */
type Asker = Pick<WorldFaunaContext, 'data'> & Partial<Pick<WorldFaunaContext, 'sampler'>>

const found = new WeakMap<Asker, Map<string, { plan: unknown; asked?: GroundTiles }>>()

/** Find now what `planned` is asked for by the same name and with the same context. Nobody may be made between the two. */
export function* planAhead<T>(ctx: WorldFaunaContext, name: string, find: () => Generator<SliceStep, T>): Generator<SliceStep, void> {
  const { sampler } = ctx
  const { made: plan, asked } = sampler instanceof NotingSampler ? yield* sampler.during(find, true) : { made: yield* find(), asked: undefined }
  let mine = found.get(ctx)
  if (!mine) found.set(ctx, mine = new Map())
  mine.set(name, { plan, asked })
}

/** A plan that was found ahead, once, with all the ground it was found by. Or else found now. */
export function* planned<T>(ctx: Asker, name: string, find: () => Generator<SliceStep, T>): Generator<SliceStep, T> {
  const mine = found.get(ctx), had = mine?.get(name), { sampler } = ctx
  if (!had) return yield* find()
  mine!.delete(name)
  if (had.asked && sampler instanceof NotingSampler) sampler.recall(had.asked)
  return had.plan as T
}
