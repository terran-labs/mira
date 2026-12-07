/** One short motion opens the requested panel directly from the lobby. */
export const PANEL_TRANSITION_MS = 240
export function easeInOutQuad(t: number): number { return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2 }
export function easeOutQuad(t: number): number { return 1 - (1 - t) ** 2 }

const OPEN_FRAMES: Keyframe[] = [
  { opacity: 0, transform: 'translateY(16px) scale(.98)' },
  { opacity: 1, transform: 'translateY(0) scale(1)' },
]
const CLOSE_FRAMES: Keyframe[] = [OPEN_FRAMES[1], OPEN_FRAMES[0]]
const TRANSITION_OPTIONS: KeyframeAnimationOptions = {
  duration: PANEL_TRANSITION_MS,
  easing: 'cubic-bezier(.2,.8,.2,1)',
  fill: 'both',
}

export class SlidingPanels {
  private readonly panels = new Map<string, HTMLElement>()
  private readonly panelList: HTMLElement[] = []
  private generation = 0
  private readonly animations: Animation[] = []
  private current = ''
  constructor(readonly element: HTMLElement) {
    const nodes = element.querySelectorAll<HTMLElement>('[data-panel]')
    for (let i = 0; i < nodes.length; i++) {
      const panel = nodes[i]
      this.panels.set(panel.dataset.panel!, panel)
      this.panelList.push(panel)
      panel.hidden = true; panel.inert = true
    }
  }
  get active(): string { return this.current }
  async show(id: string, immediate = false): Promise<void> {
    const next = this.panels.get(id)
    // The galaxy is a state, not a hidden welcome panel to animate through.
    if ((!next && id !== 'index') || id === this.current && this.element.dataset.busy !== 'true') return
    const token = ++this.generation
    for (let i = 0; i < this.animations.length; i++) this.animations[i].cancel()
    this.animations.length = 0
    const previous = this.panels.get(this.current)
    this.current = id; this.element.dataset.busy = 'true'
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const visible = next ?? previous
    for (let i = 0; i < this.panelList.length; i++) {
      const panel = this.panelList[i]
      panel.hidden = panel !== visible
      panel.inert = true
    }
    if (visible) {
      this.element.hidden = false
      visible.hidden = false
      if (!immediate && !reduced) {
        const animation = visible.animate(next ? OPEN_FRAMES : CLOSE_FRAMES, TRANSITION_OPTIONS)
        this.animations.push(animation)
        try { await animation.finished } catch { /* A later selection owns the transition. */ }
        animation.cancel()
      }
    }
    if (token !== this.generation) return
    for (let i = 0; i < this.panelList.length; i++) {
      const panel = this.panelList[i]
      const inactive = panel !== next
      panel.hidden = inactive
      panel.inert = inactive
    }
    this.element.hidden = !next
    this.element.dataset.activePanel = id; this.element.dataset.busy = 'false'
    next?.querySelector<HTMLElement>('h1, h2, input, button')?.focus({ preventScroll: true })
  }
  dispose(): void {
    ++this.generation
    for (let i = 0; i < this.animations.length; i++) this.animations[i].cancel()
    this.animations.length = 0
  }
}
