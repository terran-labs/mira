import { Vector2 } from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'

/** GroundCover advances the gust once per frame, from calm (.35) to gale (1.6).
 * Grass and the cascade ferns feel the same front at the same world position. */
export const windDir = uniform(new Vector2(.86, .51)).setGroup(renderGroup)
export const windAmp = uniform(1).setGroup(renderGroup)
export const gustPhase = uniform(0).setGroup(renderGroup)
