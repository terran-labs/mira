/**
 * What falls round the camera now (#954): FallingWeather.ts writes it once a frame and the sound
 * (src/audio/fallVoice.ts) and the filming tools read it. `amount` is 0 to 1, squalls and shelter in it.
 * `built` is false while there is nothing to draw it with.
 */
import type { FallLook } from './looks'

export const fallNow: { amount: number; look: FallLook | null; built: boolean } = { amount: 0, look: null, built: false }
