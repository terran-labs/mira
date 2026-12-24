const INSET_RE = /^inset\(([^)]*)\)$/
const ROUND_RE = /\s+round\s+/
const WS_RE = /\s+/
const MOTION_PROPERTIES = [
  'transform', 'scale', 'translate', 'opacity', 'clipPath', 'height', 'width', 'flexBasis', 'borderRadius',
] as const

function parseInsetLength(value: string, extent: number, scale: number): number {
  return value.endsWith('%') ? parseFloat(value) * extent * 0.01 : parseFloat(value) * scale
}

function hasMotionProperty(keyframes: ComputedKeyframe[]): boolean {
  for (let i = 0; i < keyframes.length; i++) {
    const frame = keyframes[i]
    for (let j = 0; j < MOTION_PROPERTIES.length; j++) {
      if (MOTION_PROPERTIES[j] in frame) return true
    }
  }
  return false
}

// Inspector.openPanel animates a rounded inset independently of the layout
// border box. Read the resolved inset on the same draw as the transformed box.
export function paintedInset(rect: DOMRect, clip: string, sx: number, sy: number): DOMRect {
  const inset = INSET_RE.exec(clip)
  if (!inset) return rect
  const sides = inset[1].split(ROUND_RE)[0].trim().split(WS_RE)
  const t = sides[0]
  const r = sides[1] ?? t
  const b = sides[2] ?? t
  const l = sides[3] ?? r
  const left = parseInsetLength(l, rect.width, sx), right = parseInsetLength(r, rect.width, sx)
  const top = parseInsetLength(t, rect.height, sy), bottom = parseInsetLength(b, rect.height, sy)
  if (!Number.isFinite(left) || !Number.isFinite(right) || !Number.isFinite(top) || !Number.isFinite(bottom)) return rect
  return new DOMRect(rect.left + left, rect.top + top,
    Math.max(0, rect.width - left - right), Math.max(0, rect.height - top - bottom))
}

// Compositor animations normally advance between game draws. Keep the original
// keyframes, easing and finish/cancel handlers, but present their pose only
// when the canvas can present the same pose. This matters on 30 Hz phones.
export class GlassMotionClock {
  private readonly running = new Map<Animation, { start: number; initial: number; end: number }>()

  follow(element: Element, now: number): void {
    const animations = element.getAnimations()
    for (let i = 0; i < animations.length; i++) {
      const animation = animations[i]
      if (this.running.has(animation) || animation.playState !== 'running') continue
      const effect = animation.effect
      if (!(effect instanceof KeyframeEffect) || animation.playbackRate <= 0) continue
      const end = Number(effect.getComputedTiming().endTime)
      if (!Number.isFinite(end) || !hasMotionProperty(effect.getKeyframes())) continue
      const initial = Number(animation.currentTime ?? 0)
      animation.pause()
      animation.currentTime = initial
      this.running.set(animation, { start: now, initial, end })
    }
  }

  get active(): boolean { return this.running.size > 0 }

  advance(now: number): boolean {
    if (this.running.size === 0 || !Number.isFinite(now)) return false
    for (const [animation, state] of this.running) {
      if (animation.playState === 'paused') {
        const target = (animation.effect as KeyframeEffect | null)?.target
        if (target && 'isConnected' in target && !target.isConnected) {
          this.running.delete(animation)
          continue
        }
        if (!(animation.playbackRate > 0) || !Number.isFinite(animation.playbackRate)) {
          animation.play()
          this.running.delete(animation)
          continue
        }
        const time = state.initial + (now - state.start) * animation.playbackRate
        if (time < state.end) { animation.currentTime = time; continue }
        try { animation.finish() } catch { animation.play() }
      }
      this.running.delete(animation)
    }
    return true
  }

  release(): void {
    if (this.running.size === 0) return
    for (const animation of this.running.keys()) if (animation.playState === 'paused') animation.play()
    this.running.clear()
  }
}
