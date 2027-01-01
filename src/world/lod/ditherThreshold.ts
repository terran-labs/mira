import { Fn, floor, fract, screenCoordinate } from 'three/tsl'

/**
 * Screen-door threshold for dithered hand-overs, stable per pixel. Use it in maskNode, not to
 * choose an opacity: select() is a branch, and a leaf texture read inside a branch that differs
 * between neighbouring pixels gets an undefined mip, which dropped half the pixels kept (#1158).
 */
export const ditherThreshold = Fn(() => {
  // Interleaved gradient noise (Jimenez 2014): evenly spread thresholds, so a half-faded
  // tree reads as an even screen of needles rather than clumped white noise.
  const p = floor(screenCoordinate.xy)
  return fract(fract(p.x.mul(0.06711056).add(p.y.mul(0.00583715))).mul(52.9829189))
})
