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

interface Thing { dispose(): void }
interface Kept { thing: Thing; of: unknown; free(): void; wanted: boolean; late?: boolean }

/** What the family being made now left last time. */
let open: Map<string, Kept> | undefined
/** Set while a family makes something long after it was mounted (`holding`). */
let late = false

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
      for (const [key, kept] of own) if (!kept.wanted && !kept.late) { own.delete(key); kept.free() }
    }
  }

  /** Another world, or none: everything goes. Call it once the families are disposed. */
  dispose(): void {
    for (const own of this.families.values()) for (const kept of own.values()) kept.free()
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

/** `keepsake`, for a thing made in pieces (#866). One closed early was never made. */
export function* keepsakeSteps<T extends Thing>(key: string, make: () => Generator<SliceStep, T>, of?: unknown): Generator<SliceStep, T> {
  const own = open, inPlay = late
  if (!own) return yield* make()
  const had = own.get(key)
  if (had?.of === of && had) { had.wanted = true; had.late ||= late; return had.thing as T }
  if (had) { own.delete(key); had.free() }
  const thing = yield* make(), free = thing.dispose.bind(thing)
  // Out of sight of whoever lists a material's fields: the renderer does, to tell two of them apart.
  Object.defineProperty(thing, 'dispose', { value: () => {}, configurable: true, writable: true, enumerable: false })
  own.set(key, { thing, of, free, wanted: true, late: inPlay })
  return thing
}
