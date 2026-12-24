/**
 * What happened to the page in the last few seconds, for the diagnostic counters
 * (frameCanary.ts, frameProbe.ts): quality steps, pixel ratio and size changes, the page hidden or
 * shown. Each bad frame they count is reported with these notes, so a pattern (every black frame
 * just after a rotation, say) shows in one report.
 */
export class RecentEvents {
  private readonly events: { t: number; what: string }[] = []
  private readonly cleanups: (() => void)[] = []
  private lastPixelRatio = 0

  constructor() {
    if (typeof window !== 'undefined') {
      const onQuality = (event: Event) => {
        const d = (event as CustomEvent<{ level?: number; rung?: number }>).detail
        this.note(`quality level ${d?.level} rung ${d?.rung}`)
      }
      const onResize = () => this.note(`resize ${window.innerWidth}x${window.innerHeight}`)
      window.addEventListener('mira:quality', onQuality)
      window.addEventListener('resize', onResize)
      this.cleanups.push(
        () => window.removeEventListener('mira:quality', onQuality),
        () => window.removeEventListener('resize', onResize),
      )
    }
    if (typeof document !== 'undefined') {
      const onVisibility = () => this.note(`page ${document.visibilityState}`)
      document.addEventListener('visibilitychange', onVisibility)
      this.cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility))
    }
  }

  note(what: string): void { this.events.push({ t: now(), what }); if (this.events.length > 40) this.events.shift() }

  /** Note a pixel ratio change; call once per frame. */
  pixelRatio(ratio: number): void {
    if (!Number.isFinite(ratio) || ratio <= 0) return
    if (ratio !== this.lastPixelRatio) { if (this.lastPixelRatio) this.note(`pixel ratio ${this.lastPixelRatio}→${ratio}`); this.lastPixelRatio = ratio }
  }

  /** The notes of the last `seconds`, newest last, as "-1.2 s what". */
  within(seconds: number, t = now()): string[] {
    if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(t)) return []
    const out: string[] = []
    for (let i = 0; i < this.events.length; i++) {
      const e = this.events[i], dt = Math.max(0, t - e.t)
      if (dt <= seconds) out.push(`-${dt.toFixed(1)} s ${e.what}`)
    }
    return out
  }

  dispose(): void {
    for (let i = this.cleanups.length - 1; i >= 0; i--) this.cleanups[i]()
    this.cleanups.length = 0
    this.events.length = 0
  }
}

export const now = (): number => performance.now() / 1000
