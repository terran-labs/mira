/**
 * Bot-on-bot contact, on the host (the only client that simulates both bots): which pairs began
 * touching this step, one report per contact, spaced like a person's rams.
 *
 * `enabled` follows the room's welcome (`botRams`): an older room does not know a ram reported
 * for a bot and would credit the host's own player with it, so nothing is reported until the
 * room says it understands.
 */
export interface BotRamReport { bot: number; other: number }

export class BotRamReporter {
  enabled = false
  private readonly pairs = new Map<number, { touching: boolean; at: number; seen: number }>()
  private tick = 0
  constructor(private readonly repeat: number) {}

  /** Forget tracked contacts (room switch, disconnect, or losing host). */
  reset(): void {
    if (this.pairs.size > 0) this.pairs.clear()
  }

  /**
   * One physics step. `bots` are the host's live bots with their speeds; `touching(a, b)` says
   * whether two of them are in contact. Returns the new contacts, the faster bot as the rammer.
   */
  step<T>(now: number, bots: readonly (readonly [number, T, number])[], touching: (a: T, b: T) => boolean): BotRamReport[] {
    const out: BotRamReport[] = []
    if (!this.enabled) {
      if (this.pairs.size > 0) this.pairs.clear()
      return out
    }
    if (!Number.isFinite(now)) return out
    const stamp = ++this.tick
    for (let i = 0; i < bots.length; i++) {
      const bi = bots[i]
      const idA = bi[0], a = bi[1], speedA = bi[2]
      for (let j = i + 1; j < bots.length; j++) {
        const bj = bots[j]
        const idB = bj[0], b = bj[1], speedB = bj[2]
        const lo = idA < idB ? idA : idB
        const hi = idA < idB ? idB : idA
        const key = lo * 65536 + hi
        const now_ = touching(a, b)
        let entry = this.pairs.get(key)
        if (!now_) {
          if (entry) {
            entry.seen = stamp
            if (entry.touching) entry.touching = false
          }
          continue
        }
        if (!entry) {
          entry = { touching: false, at: -Infinity, seen: stamp }
          this.pairs.set(key, entry)
        } else {
          entry.seen = stamp
        }
        if (!entry.touching && now - entry.at > this.repeat) {
          const sA = Number.isFinite(speedA) ? speedA : -Infinity
          const sB = Number.isFinite(speedB) ? speedB : -Infinity
          out.push(sA >= sB ? { bot: idA, other: idB } : { bot: idB, other: idA })
          entry.touching = true
          entry.at = now
        } else {
          entry.touching = true
        }
      }
    }
    if (this.pairs.size > 0) {
      for (const [key, entry] of this.pairs) {
        if (entry.seen !== stamp) this.pairs.delete(key)
      }
    }
    return out
  }
}
