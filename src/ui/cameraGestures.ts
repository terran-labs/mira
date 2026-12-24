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
    if (!Number.isFinite(x + y + time)) return false
    const first = this.contacts.size > 0 ? this.contacts.values().next().value : undefined
    const p = { id, x, y, startX: x, startY: y, time, eligible: free, claimed: false }
    this.contacts.set(id, p)
    if (!free || first) this.lastTap = undefined
    if (!first) return false
    const dx = x - first.x, dy = y - first.y
    const spreadSq = dx * dx + dy * dy
    if (this.contacts.size === 2 && first.eligible && !first.claimed && free && spreadSq <= 25600) {
      first.claimed = p.claimed = true
      this.pair = { a: first, b: p, spread: Math.sqrt(spreadSq), tap: true, previousSpread: 0, previousTravel: 0 }
      return true
    }
    for (const contact of this.contacts.values()) contact.eligible = false
    if (this.pair) this.pair.tap = false
    return false
  }

  move(id: number, x: number, y: number): void {
    if (!Number.isFinite(x + y)) return
    const p = this.contacts.get(id)
    if (!p) return
    p.x = x; p.y = y
    if (p.eligible) {
      const mdx = x - p.startX, mdy = y - p.startY
      if (mdx * mdx + mdy * mdy >= 64) {
        p.eligible = false; this.lastTap = undefined
      }
    }
    const pair = this.pair
    if (!pair || !p.claimed) return
    if (!p.eligible) pair.tap = false
    const { a, b } = pair
    if (!this.contacts.has(a.id) || !this.contacts.has(b.id)) return
    const sdx = a.x - b.x, sdy = a.y - b.y
    const spread = Math.sqrt(sdx * sdx + sdy * sdy) - pair.spread
    const absSpread = spread < 0 ? -spread : spread
    if (absSpread >= 8) pair.tap = false
    if (pair.tap) return
    const ay = a.y - a.startY, by = b.y - b.startY
    // Only vertical travel shared by both fingers counts. Up zooms in (negative wheel delta).
    let together = 0
    if (ay * by > 0) {
      const absAy = ay < 0 ? -ay : ay, absBy = by < 0 ? -by : by
      const mag = absAy < absBy ? absAy : absBy
      together = ay > 0 ? mag : -mag
    }
    // Pointer moves arrive one finger at a time. A vertical move by the first finger
    // alone can be either a pinch or the first half of a parallel swipe.
    if (!pair.mode) {
      const absTogether = together < 0 ? -together : together
      if (absTogether >= 8) pair.mode = absTogether >= absSpread ? 'swipe' : 'pinch'
      else if (absSpread >= 8 && (Math.abs(a.x - a.startX) >= 8 || Math.abs(b.x - b.startX) >= 8 || ay * by < 0)) pair.mode = 'pinch'
    }
    // While ambiguous, preserve pinch response. When a swipe becomes clear, apply only
    // its new travel so changing axes cannot replay the distance already covered.
    const delta = pair.mode === 'swipe' ? together - pair.previousTravel : pair.previousSpread - spread
    if (Number.isFinite(delta) && delta !== 0) this.zoom(delta)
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
      if (last && time - last.time <= 300) {
        const dx = p.startX - last.x, dy = p.startY - last.y
        if (dx * dx + dy * dy <= 1296) {
          this.lastTap = undefined; this.toggle()
          return
        }
      }
      this.lastTap = { x: p.startX, y: p.startY, time: p.time }
    } else this.lastTap = undefined
  }

  reset(): void { this.contacts.clear(); this.lastTap = undefined; this.pair = undefined }
}
