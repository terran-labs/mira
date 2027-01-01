// Measure physical events, including two taps between rendered frames.
const TAP_MS = 230
const GAP_MS = 300
type Source = 'ShiftLeft' | 'ShiftRight' | 'touch'

/** One run preference, but keyboard and touch taps never form a pair. */
export class ReyRun {
  latched = false
  private held = new Set<Source>()
  private downAt = -Infinity
  private firstUp = -Infinity
  private touch = false

  get active() { return this.latched || this.held.size > 0 }

  press(source: Source, at: number): void {
    if (this.held.has(source)) return
    this.held.add(source)
    const touch = source === 'touch'
    if (touch !== this.touch) this.firstUp = -Infinity
    this.touch = touch
    // Two overlapping presses are one hold, never a double tap.
    this.downAt = this.held.size === 1 ? at : -Infinity
  }

  release(source: Source, at?: number): void {
    if (!this.held.delete(source)) return
    const gap = this.downAt - this.firstUp
    this.firstUp = -Infinity
    // Cancellation and long holds cannot arm, toggle or complete a pair.
    if (at === undefined || at < this.downAt || at - this.downAt > TAP_MS) return
    if (this.latched) this.latched = false
    else if (gap >= 0 && gap <= GAP_MS) this.latched = true
    else this.firstUp = at
  }

  reset(): void {
    this.latched = false
    this.held.clear()
    this.firstUp = -Infinity
  }
}
