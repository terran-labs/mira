/**
 * What a family of animals leaves to itself (#542).
 *
 * Shape the ground a home was chosen by, and the family is made again in view, on the world as it now is. They are the
 * same animals: their coats, their sculpted shapes and the shields fitted to them do not hang on the ground. Made
 * afresh, they held a frame for half a second on Glacial and built new shaders, since the renderer shares none between
 * an old material and a new one. So whatever a family asks for here waits for its next making, and is freed when that
 * one no longer wants it.
 */
interface Thing { dispose(): void }
interface Kept { thing: Thing; of: unknown; free(): void; wanted: boolean }

/** What the family being made now left last time. */
let open: Map<string, Kept> | undefined

export class Keepsakes {
  private readonly families = new Map<string, Map<string, Kept>>()

  /** Make a family, out of what its last making left here. */
  make<T>(family: string, make: () => T): T {
    let own = this.families.get(family)
    if (!own) this.families.set(family, own = new Map())
    for (const kept of own.values()) kept.wanted = false
    const outer = open
    open = own
    try { return make() } finally {
      open = outer
      for (const [key, kept] of own) if (!kept.wanted) { own.delete(key); kept.free() }
    }
  }

  /** Another world, or none: everything goes. Call it once the families are disposed. */
  dispose(): void {
    for (const own of this.families.values()) for (const kept of own.values()) kept.free()
    this.families.clear()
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
  if (!open) return make()
  const had = open.get(key)
  if (had?.of === of && had) { had.wanted = true; return had.thing as T }
  had?.free()
  const thing = make(), free = thing.dispose.bind(thing)
  // Out of sight of whoever lists a material's fields: the renderer does, to tell two of them apart.
  Object.defineProperty(thing, 'dispose', { value: () => {}, configurable: true, writable: true, enumerable: false })
  open.set(key, { thing, of, free, wanted: true })
  return thing
}
