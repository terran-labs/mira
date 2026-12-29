/**
 * What a family of animals leaves to itself (#542).
 *
 * Shape the ground a home was chosen by, and the family is made again in view, on the world as it now is. They are the
 * same animals: their coats, their sculpted shapes and the shields fitted to them do not hang on the ground. Made
 * afresh, they held a frame for half a second on Glacial and built new shaders, since the renderer shares none between
 * an old material and a new one. So whatever a family asks for here waits for its next making, and is freed when that
 * one no longer wants it.
 */
import { drain, finished, type SliceStep } from '../../core/sliced'
import { sameValue } from '../terrain/groundTiles'

interface Thing { dispose(): void }
/** `next`: what takes its place at the next making, made while it is still worn (`aheadSteps`). */
interface Kept { thing: Thing; of: unknown; free(): void; wanted: boolean; late?: boolean; next?: Kept }

/** What the family being made now left last time. */
let open: Map<string, Kept> | undefined
/** Set while a family makes something long after it was mounted (`holding`). */
let late = false
/** Set while a family looks ahead: what it wears has to stay as it is. */
let early = false

export class Keepsakes {
  private readonly families = new Map<string, Map<string, Kept>>()

  /** Make a family, out of what its last making left here. */
  make<T>(family: string, make: () => T): T {
    return drain(this.makeSteps(family, make))
  }

  /** The same for a family that may be made in pieces (#866): between two of them, whoever else is made keeps nothing here. */
  *makeSteps<T>(family: string, make: () => T | Generator<SliceStep, T>): Generator<SliceStep, T> {
    let own = this.families.get(family)
    if (!own) this.families.set(family, own = new Map())
    for (const kept of own.values()) kept.wanted = false
    const keep = own, inside = <R>(work: () => R): R => {
      const outer = open
      open = keep
      try { return work() } finally { open = outer }
    }
    let job: Generator<SliceStep, T> | undefined
    try {
      job = finished(inside(make))
      for (;;) {
        const step = inside(() => job!.next())
        if (step.done) return step.value
        yield step.value
      }
    } finally {
      // Closed early: it puts away what it had made.
      inside(() => job?.return(undefined as T))
      for (const [key, kept] of own) {
        dropNext(kept)
        if (!kept.wanted && !kept.late) { own.delete(key); kept.free() }
      }
    }
  }

  /** What a family finds before its next making (ahead.ts), while those it takes the place of still wear what is kept here. What it
   * makes here waits for that one making. */
  *aheadSteps(family: string, find: () => Generator<SliceStep, void>): Generator<SliceStep, void> {
    const own = this.families.get(family)
    if (!own) return yield* find()
    const inside = <R>(work: () => R): R => {
      const outer = open, before = early
      open = own
      early = true
      try { return work() } finally { open = outer; early = before }
    }
    const job = find()
    try {
      for (;;) {
        const step = inside(() => job.next())
        if (step.done) return
        yield step.value
      }
    } finally { inside(() => job.return(undefined)) }
  }

  /** Another world, or none: everything goes. Call it once the families are disposed. */
  dispose(): void {
    for (const own of this.families.values()) for (const kept of own.values()) { dropNext(kept); kept.free() }
    this.families.clear()
  }
}

/**
 * For what the family being made now makes later, in play: run it in here, and it is kept too. It stays until the world goes,
 * since the next making cannot tell whether it will be asked for again.
 */
export function holding(): <R>(work: () => R) => R {
  const own = open
  return work => {
    if (!own) return work()
    const outer = open, before = late
    open = own
    late = true
    try { return work() } finally { open = outer; late = before }
  }
}

/** Whether what is made now is kept for the next making. */
export const keeping = (): boolean => !!open

/**
 * A thing as the last making of this family left it, or a new one. While it is kept its `dispose` does nothing, so a
 * family puts away what it wears as it always did. `of` is what it was made from: another one, and it is made again.
 * Anything it holds that hangs on the ground must be set by whoever takes it. Outside a keeping, in a laboratory or a
 * test, it is simply made.
 */
export function keepsake<T extends Thing>(key: string, make: () => T, of?: unknown): T {
  return drain(keepsakeSteps(key, function* () { return make() }, of))
}

/** `keepsake`, for a thing made in pieces (#866). One closed early was never made. `same`: whether what it was made from still holds. */
export function* keepsakeSteps<T extends Thing>(key: string, make: () => Generator<SliceStep, T>, of?: unknown,
  same = (was: unknown) => was === of): Generator<SliceStep, T> {
  const own = open, inPlay = late, ahead = early
  if (!own) return yield* make()
  const had = own.get(key), worn = (kept: Kept) => { kept.wanted = true; kept.late ||= inPlay; return kept.thing as T }
  if (had && same(had.of)) return ahead ? had.thing as T : worn(had)
  const next = had?.next, ready = next && same(next.of)
  if (ahead) { if (ready) return next.thing as T } else if (had) {
    own.delete(key)
    had.free()
    if (ready) {
      next.late = had.late
      own.set(key, next)
      return worn(next)
    }
    dropNext(had)
  }
  const thing = yield* make(), kept: Kept = { thing, of, free: held(thing), wanted: true, late: inPlay }
  // Between two pieces of a look ahead the family can finish the same thing in play, and the other way round. Of the two it wears that
  // one, and the one made ahead takes its place later.
  const now = own.get(key)
  if (now) dropNext(now)
  if (ahead && now) now.next = kept
  else {
    kept.next = now
    own.set(key, kept)
  }
  return thing
}

/** Only its keeper puts it away from now on, by what this gives back. */
function held(thing: Thing): () => void {
  const free = thing.dispose.bind(thing)
  // Out of sight of whoever lists a material's fields: the renderer does, to tell two of them apart.
  Object.defineProperty(thing, 'dispose', { value: () => {}, configurable: true, writable: true, enumerable: false })
  return free
}

function dropNext(kept: Kept): void {
  kept.next?.free()
  kept.next = undefined
}

type Height = (x: number, z: number) => number

/**
 * Shapes as the last making of this family left them, for as long as what they are made `from` is the same by value and the ground is as
 * high wherever they asked. The Yetis' cave village was built again, all in one frame, at every stroke of a brush by their fire (#1504).
 * `parts`: whatever of it has to be freed.
 */
export function* shapeSteps<T>(key: string, from: unknown, heightAt: Height, make: (heightAt: Height) => Generator<SliceStep, T>,
  parts: (made: T) => readonly Thing[]): Generator<SliceStep, T> {
  if (!open) return yield* make(heightAt)
  const asked: number[] = []
  const stands = (was: unknown) => {
    const { from: old, asked: at } = was as { from: unknown; asked: number[] }
    if (!sameValue(old, from)) return false
    for (let i = 0; i < at.length; i += 3) if (heightAt(at[i], at[i + 1]) !== at[i + 2]) return false
    return true
  }
  return (yield* keepsakeSteps(key, function* () {
    const made = yield* make((x, z) => { const y = heightAt(x, z); asked.push(x, z, y); return y }), free = parts(made).map(held)
    return { made, dispose() { for (const one of free) one() } }
  }, { from, asked }, stands)).made
}
