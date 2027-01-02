import { smoothstep } from './noise'

export type FireLook = 'A' | 'B' | 'C'

// The trial changes the forest floor and its distant tint together. All
// three cameras use the same terrain, land cover field and tree layout.
const query = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search)
const choice = query?.get('study1999') === 'forest' ? query.get('fireLook') : null
export function fireLook(): FireLook {
  return choice === 'B' || choice === 'C' ? choice : 'A'
}

/** Fraction of visible dry soil under low plants. Keep the near ground
 * and the shader's distant colour on the same slope and elevation ramps. */
export function greenCover(soil: number, up: number, height: number, look: FireLook) {
  // GroundCover rejects a root below 0.84 before it calls the layer.
  const mask = smoothstep(.16, .74, soil) * smoothstep(.84, .96, up)
  const hollow = 1 - smoothstep(18, 78, height)
  return mask * (look === 'B' ? .84 + .16 * hollow : look === 'C' ? .27 + .21 * hollow : .17 + .24 * hollow)
}
