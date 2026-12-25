/**
 * Which biome ground pack holds graphics memory (#926).
 *
 * A player is in one world at a time, so at most one pack's texture is resident. Entering a
 * world names its pack (or none); every other pack is released, and a download still in flight
 * for a world the player has left is discarded when it arrives instead of being installed.
 *
 * This module is bookkeeping only. It knows nothing of three.js, the network or the window, so
 * `tests/world/terrain-pack-residency-926.test.ts` drives it directly: loading and disposal are
 * the host's, passed in.
 */
export interface PackResidencyHost<Id extends string, Tex> {
  /** Free a texture that is no longer wanted (a released pack, a replaced tier, a stale arrival). */
  discard(tex: Tex): void
  /** `id` no longer holds a texture or an admitted load: reset whatever the host shows for it. */
  released(id: Id): void
}

/** Handed out when a load starts; presented again when its texture arrives or the load fails. */
export interface PackLoadTicket<Id extends string> {
  readonly id: Id
  readonly generation: number
}

export interface PackResidency<Id extends string, Tex> {
  /** The pack of the world the player is in, or null. */
  resident(): Id | null
  /** Packs holding a texture right now (never more than one). */
  held(): Id[]
  /** May `id` start a load? False for any pack but the entered world's. */
  admits(id: Id): boolean
  /** Nothing may load until `open`, and a load on its way is discarded when it lands. The entered world still names its pack. */
  hold(): void
  /** A player is entering the world as built: its pack may load. Returns that pack, or null. */
  open(): Id | null
  /** World entry: `id` is the entered world's pack (null for a world without one). Releases the rest. */
  enter(id: Id | null): void
  /** Start a load for `id`. Null when the pack does not belong to the entered world. */
  begin(id: Id): PackLoadTicket<Id> | null
  /** A load finished. True when the texture was installed, false when it was stale and discarded. */
  settle(ticket: PackLoadTicket<Id>, tex: Tex): boolean
  /** A load failed. */
  abandon(ticket: PackLoadTicket<Id>): void
  /** Does this ticket still belong to the entered world (false once the player has left it)? */
  current(ticket: PackLoadTicket<Id>): boolean
}

export function createPackResidency<Id extends string, Tex>(host: PackResidencyHost<Id, Tex>): PackResidency<Id, Tex> {
  // Until a world has been entered, the first pack asked for becomes the resident, so a caller
  // that loads before any world entry (a lab page) keeps working.
  let entered = false
  let held = false
  let resident: Id | null = null
  let generation = 0
  const textures = new Map<Id, Tex>()
  const loading = new Map<Id, number>()

  const switchTo = (id: Id | null): void => {
    if (id !== resident) generation++
    resident = id
    const leaving = new Set<Id>([...textures.keys(), ...loading.keys()])
    for (const other of leaving) {
      if (other === id) continue
      const tex = textures.get(other)
      textures.delete(other)
      loading.delete(other)
      if (tex !== undefined) host.discard(tex)
      host.released(other)
    }
  }

  const finish = (id: Id): void => {
    const open = (loading.get(id) ?? 0) - 1
    if (open > 0) loading.set(id, open)
    else loading.delete(id)
  }

  return {
    resident: () => resident,
    held: () => [...textures.keys()],
    admits: id => !held && (!entered || resident === id),
    hold() {
      held = true
      generation++
      loading.clear()
    },
    open() {
      held = false
      return resident
    },
    enter(id) {
      entered = true
      switchTo(id)
    },
    begin(id) {
      if (held) return null
      if (resident !== id) {
        if (entered) return null
        switchTo(id)
      }
      loading.set(id, (loading.get(id) ?? 0) + 1)
      return { id, generation }
    },
    settle(ticket, tex) {
      if (ticket.generation !== generation || resident !== ticket.id) {
        host.discard(tex)
        return false
      }
      finish(ticket.id)
      const prev = textures.get(ticket.id)
      textures.set(ticket.id, tex)
      if (prev !== undefined && prev !== tex) host.discard(prev)
      return true
    },
    abandon(ticket) {
      if (ticket.generation === generation && resident === ticket.id) finish(ticket.id)
    },
    current: ticket => ticket.generation === generation && resident === ticket.id,
  }
}
