/**
 * What the ground does to the look of an animal on it (#1065), as the coat's lighting reads it (coatLight.ts).
 * Glacial's animals alone ask for that lighting, so this is Glacial's snow: shade as blue as the sky, so a white
 * coat's blue has no limit there, and all of the night's light thrown back at what stands on it.
 */
import { float } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** The most blue a pale coat has in shade here, as a share of its red. */
export const shadeBlueNode: N = float(1e3)
/** How bright the ground is at this height, as a share of snow. */
export const groundBrightnessAt = (_height: N): N => float(1)
