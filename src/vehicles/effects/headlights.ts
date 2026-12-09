/**
 * How bright the buggy's headlights are, as one setting. The owner, 18 November 2026: "The
 * buggy's headlights are too bright by default. I think they should be about 50% of this bright."
 *
 * Two things make up what a player sees, and both follow this setting:
 *   - the beam: the two real spot lights a local buggy casts on the road (effects/index.ts),
 *     on from dusk to dawn;
 *   - the lamps: the glowing lens faces on the buggy's body (skins/MiraBuggySkin.ts), which
 *     everyone sees, day and night, and which bloom picks up.
 * 1 is the brightness before 18 November. The default, 0.4, halves what a player sees: measured
 * as the light the headlights add over the same frame with them off, at dusk and at night, from
 * the chase camera (the glow round the buggy) and from in front (the lamps and the lit ground).
 * Tone mapping and bloom compress the brightest parts, so halving the strength alone left about
 * 65 percent showing; 0.35 left 47 percent, 0.4 about half. At midday the lamps add nothing
 * measurable. One factor serves both parts. (/tmp/headlights, 18 November 2026.)
 */
import { defineParam, params } from '../../../shared/params'

/**
 * Your own vehicle's real-time headlights: the two spot lights that light the ground ahead of
 * you. Quality-level owned in core/quality.ts (High+ on desktop, Cinematic+ on mobile); when off,
 * both SpotLights are detached from the scene so lit shaders skip compiling and running them.
 * Players can still toggle this override on or off in Settings -> Light.
 */
export const headlightsEnabled = defineParam<boolean>({
  id: 'light.headlights', label: 'Real-time headlights', group: 'Light', scope: 'client', default: true,
})

export const headlightBrightness = defineParam<number>({
  id: 'light.headlightBrightness', label: 'Headlight brightness', group: 'Light', scope: 'client',
  default: 0.125, min: 0, max: 1, step: 0.025,
})

export const headlightFadeIn = defineParam<number>({
  id: 'light.headlightFadeIn', label: 'Headlight fade in (s)', group: 'Light', scope: 'client',
  default: 0.45, min: 0, max: 3, step: 0.05,
})
export const headlightFadeOut = defineParam<number>({
  id: 'light.headlightFadeOut', label: 'Headlight fade out (s)', group: 'Light', scope: 'client',
  default: 0.65, min: 0, max: 3, step: 0.05,
})

/** One envelope per vehicle, shared by its skin, both cameras and every light batch. */
export class HeadlightFade {
  value: number | undefined
  private phase = 0
  private lastFrame = -1

  constructor(private readonly frame: () => number, private readonly target: () => number) {}

  /** Snap immediately to a target level (used behind covered quality-level veils so SpotLights detach before preparation). */
  snap(target: number): void {
    const up = headlightFadeIn.value, down = headlightFadeOut.value
    if (up === 0 && down === 0) { this.phase = 0; this.value = undefined; this.lastFrame = -1; return }
    const clamped = Number.isFinite(target) ? Math.min(1, Math.max(0, target)) : 0
    this.phase = clamped === 0 || clamped === 1 ? clamped : .5 - Math.sin(Math.asin(1 - 2 * clamped) / 3)
    this.value = clamped
    this.lastFrame = -1
  }

  sample(dt: number): number | undefined {
    const up = headlightFadeIn.value, down = headlightFadeOut.value
    if (up === 0 && down === 0) { this.phase = 0; this.value = undefined; this.lastFrame = -1; return undefined }
    const frame = this.frame()
    if (frame >= 0 && frame === this.lastFrame) return this.value
    this.lastFrame = frame
    const current = this.value ?? 0
    const reading = this.target()
    if (!Number.isFinite(reading) || !Number.isFinite(dt) || dt < 0) return this.value = current
    const target = Math.min(1, Math.max(0, reading))
    if (target === current) return this.value = current
    const rising = target > current
    const seconds = rising ? up : down
    const delta = seconds > 0 ? dt / seconds : 1
    const phase = Math.max(0, Math.min(1, this.phase + (rising ? delta : -delta)))
    const light = phase * phase * (3 - 2 * phase)
    if (rising ? light < target : light > target) {
      this.phase = phase
      return this.value = light
    }
    // Keep the exact twilight level. Inverting smoothstep here lets a reversal start
    // from the same point on the curve, including after the daylight sensor moves.
    this.phase = target === 0 || target === 1 ? target : .5 - Math.sin(Math.asin(1 - 2 * target) / 3)
    return this.value = target
  }
}

/** A standalone model has no effects rig and continues to use its own lighting. */
export function sampleBodyHeadlight(object: { userData: Record<string, unknown> }, dt: number): number | undefined {
  return (object.userData.headlightFade as HeadlightFade | undefined)?.sample(dt)
}

/** Restore headlight brightness before the first vehicle is drawn (light.headlights is owned by QualityController). */
export function restoreHeadlightPreferences(): void {
  const brightnessId = headlightBrightness.def.id
  try {
    const raw = localStorage.getItem('mira.' + brightnessId)
    if (raw !== null) {
      const saved: unknown = JSON.parse(raw)
      if (typeof saved === typeof headlightBrightness.def.default) params.set(brightnessId, saved)
    }
  } catch { /* Storage is optional. */ }
  params.onChange((id, value) => {
    if (id !== brightnessId) return
    try { localStorage.setItem('mira.' + id, JSON.stringify(value)) } catch { /* Storage is optional. */ }
  })
}

export const buggyHeadlights = defineParam({
  id: 'light.buggyHeadlights', label: 'Buggy headlights (1 is the old brightness)', group: 'Vehicle looks', scope: 'world',
  default: 0.4, min: 0, max: 2, step: 0.05,
})

/**
 * Always-on HDR daytime running light / headlight lens intensity (owner, 8 December 2026).
 * Keeps vehicle headlights and DRLs visibly blooming above the HDR glow threshold in daylight
 * while brightening further at dusk and night (still off inside a Zorb). Set 0 for night-only lenses.
 */
export const headlightDrl = defineParam<number>({
  id: 'light.headlightDrl', label: 'Daytime running lights', group: 'Vehicle looks', scope: 'world',
  default: 1, min: 0, max: 1.5, step: 0.05,
})

const scaleScratch = { beam: 0, lamp: 0 }

/** The factor the beam's and the lamps' old strengths are multiplied by, for a setting `s`. */
export function headlightScale(s: number = Number(buggyHeadlights.value)): { beam: number; lamp: number } {
  const v = Math.max(0, Number.isFinite(s) ? s : buggyHeadlights.def.default)
  scaleScratch.beam = v
  scaleScratch.lamp = v
  return scaleScratch
}
