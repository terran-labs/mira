/** Local frame at the centre of the mount. -Z is the tiled belly, +Y the nose.
 * Heights refer to the lowest nozzle lip. The skirt rests a metre above it. */
export const PIN = 35
export const STAND = 9
export const CATCH = 16
export const HINGE_Z = -13.2
export const HINGE_X = 5.6

function ease(t: number, start: number, end: number) {
  const u = Math.max(0, Math.min(1, (t - start) / (end - start)))
  return u * u * (3 - 2 * u)
}

/** One pass from entry to departure. No dependence on the previous frame.
 * Rotate about midships, then express the transform at the bell plane. */
export function portPose(t: number) {
  const pitch = (ease(t, .12, .32) - 1) * Math.PI / 2
  const drop = 1 - Math.min(1, Math.max(0, t / .46))
  const climb = Math.max(0, Math.min(1, (t - .8) / .2))
  const lower = ease(t, .51, .63)
  const height = CATCH - (CATCH - STAND) * lower
  const armY = height + PIN - .65 * ease(t, .64, .67) + (CATCH - STAND + .65) * ease(t, .82, 1)
  return {
    y: height + 206 * drop ** 2 + 25 * (1 - Math.cos(pitch)) + 260 * climb ** 2,
    z: 62 * (1 - ease(t, 0, .315)) - 25 * Math.sin(pitch),
    pitch,
    armY,
    spread: .53 * (1 - ease(t, .33, .425) + ease(t, .67, .755)),
    thrust: ease(t, .15, .29) * (1 - ease(t, .4, .46)) + ease(t, .77, .82),
  }
}
