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
 * you, and with them other vehicles' lit ground where your quality level draws it
 * (light.groundPools, core/quality.ts). On by default at every quality level since 2 December
 * 2026 (#176): the spot lights are always in the scene, so the switch only changes their
 * strength. Measured 3 December 2026 (M2 Max, headless Chrome, night, four parked bots, native
 * GPU span): the player's beam alone against off moved by -6 to +7 ms with no consistent sign
 * at every level on WebGPU and WebGL 2, within the noise of a busy machine. Each device keeps
 * its own choice.
 */
export const headlightsEnabled = defineParam<boolean>({
  id: 'light.headlights', label: 'Headlights', group: 'Light', scope: 'client', default: true,
})

export const headlightBrightness = defineParam<number>({
  id: 'light.headlightBrightness', label: 'Headlight brightness', group: 'Light', scope: 'client',
  default: 0.125, min: 0, max: 1, step: 0.025,
})

/** Restore the two personal controls before the first vehicle is drawn. */
export function restoreHeadlightPreferences(): void {
  const controls = [headlightsEnabled.def.id, headlightBrightness.def.id]
  for (const id of controls) {
    try {
      const saved = JSON.parse(localStorage.getItem('mira.' + id) ?? 'null')
      if (typeof saved === typeof params.get(id)?.def.default) params.set(id, saved)
    } catch { /* Storage is optional. */ }
  }
  params.onChange((id, value) => {
    if (!controls.includes(id)) return
    try { localStorage.setItem('mira.' + id, JSON.stringify(value)) } catch { /* Storage is optional. */ }
  })
}

export const buggyHeadlights = defineParam({
  id: 'light.buggyHeadlights', label: 'Buggy headlights (1 is the old brightness)', group: 'Vehicle looks', scope: 'world',
  default: 0.4, min: 0, max: 2, step: 0.05,
})

const scaleScratch = { beam: 0, lamp: 0 }

/** The factor the beam's and the lamps' old strengths are multiplied by, for a setting `s`. */
export function headlightScale(s: number = Number(buggyHeadlights.value)): { beam: number; lamp: number } {
  const v = Math.max(0, Number.isFinite(s) ? s : buggyHeadlights.def.default)
  scaleScratch.beam = v
  scaleScratch.lamp = v
  return scaleScratch
}
