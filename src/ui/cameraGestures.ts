interface Contact {
  id: number
  x: number
  y: number
  startX: number
  startY: number
  time: number
  eligible: boolean
  claimed: boolean
}

/** Tracks free canvas contacts across both hands. A claimed survivor stays silent until lift. */
export class CameraGestures {
  private contacts = new Map<number, Contact>()
  private lastTap?: { x: number; y: number; time: number }
  private pair?: { a: Contact; b: Contact; spread: number; tap: boolean; mode?: 'pinch' | 'swipe'; previousSpread: number; previousTravel: number }
  constructor(private toggle: () => void, private zoom: (delta: number) => void) {}

  claimed(id: number): boolean { return this.contacts.get(id)?.claimed === true }

  down(id: number, x: number, y: number, time: number, free: boolean): boolean {
    const [first] = this.contacts.values()
    const p = { id, x, y, startX: x, startY: y, time, eligible: free, claimed: false }
    this.contacts.set(id, p)
    if (!free || first) this.lastTap = undefined
    if (!first) return false
    const spread = Math.hypot(x - first.x, y - first.y)
    if (this.contacts.size === 2 && first.eligible && !first.claimed && free && spread <= 160) {
      first.claimed = p.claimed = true
      this.pair = { a: first, b: p, spread, tap: true, previousSpread: 0, previousTravel: 0 }
      return true
    }
    for (const contact of this.contacts.values()) contact.eligible = false
    if (this.pair) this.pair.tap = false
    return false
  }

  move(id: number, x: number, y: number): void {
    const p = this.contacts.get(id)
    if (!p) return
    p.x = x; p.y = y
    if (Math.hypot(x - p.startX, y - p.startY) >= 8) {
      p.eligible = false; this.lastTap = undefined
    }
    const pair = this.pair
    if (!pair || !p.claimed) return
    if (!p.eligible) pair.tap = false
    const { a, b } = pair
    if (!this.contacts.has(a.id) || !this.contacts.has(b.id)) return
    const spread = Math.hypot(a.x - b.x, a.y - b.y) - pair.spread
    if (Math.abs(spread) >= 8) pair.tap = false
    if (pair.tap) return
    const ay = a.y - a.startY, by = b.y - b.startY
    // Only vertical travel shared by both fingers counts. Up zooms in (negative wheel delta).
    const together = ay * by > 0 ? Math.sign(ay) * Math.min(Math.abs(ay), Math.abs(by)) : 0
    // Pointer moves arrive one finger at a time. A vertical move by the first finger
    // alone can be either a pinch or the first half of a parallel swipe.
    if (!pair.mode) {
      if (Math.abs(together) >= 8) pair.mode = Math.abs(together) >= Math.abs(spread) ? 'swipe' : 'pinch'
      else if (Math.abs(spread) >= 8 && (Math.abs(a.x - a.startX) >= 8 || Math.abs(b.x - b.startX) >= 8 || ay * by < 0)) pair.mode = 'pinch'
    }
    // While ambiguous, preserve pinch response. When a swipe becomes clear, apply only
    // its new travel so changing axes cannot replay the distance already covered.
    const delta = pair.mode === 'swipe' ? together - pair.previousTravel : pair.previousSpread - spread
    if (delta !== 0) this.zoom(delta)
    pair.previousTravel = together
    pair.previousSpread = spread
  }

  up(id: number, time: number, cancelled = false): void {
    const p = this.contacts.get(id)
    if (!p) return
    this.contacts.delete(id)
    if (p.claimed && this.pair) {
      const pair = this.pair
      if (cancelled || time - pair.a.time > 300) pair.tap = false
      if (!this.contacts.has(pair.a.id) && !this.contacts.has(pair.b.id)) {
        this.pair = undefined
        if (pair.tap) this.toggle()
      }
    } else if (!cancelled && p.eligible && time - p.time <= 300) {
      const last = this.lastTap
      if (last && time - last.time <= 300 && Math.hypot(p.startX - last.x, p.startY - last.y) <= 36) {
        this.lastTap = undefined; this.toggle()
      } else this.lastTap = { x: p.startX, y: p.startY, time: p.time }
    } else this.lastTap = undefined
  }

  reset(): void { this.contacts.clear(); this.lastTap = undefined; this.pair = undefined }
}
