/**
 * Day and night on the round planet (sky.orbitalTerminator, issue #358).
 *
 * curve.ts draws the flat, wrapping world as a sphere of radius R seen from the camera: a point
 * at ground distance d from the camera's ground point stands at the angle t = d / R round the
 * planet from it, and the sphere's centre is R straight below the camera's ground point. The
 * sun is far away, so in the drawn picture it has one direction, the one Environment works out
 * for the camera's own place. What differs from place to place is which way is up:
 *
 *   up at the point       N = (u sin t, cos t, v sin t)     (u, v) the bearing from the camera
 *   the sun's height there    N . sun
 *
 * Under the camera t is 0, N is straight up and the height is the sun's own y, so the ground
 * the player stands on is lit exactly as it always was. A quarter of the way round, toward the
 * sun, it is noon while the camera has dusk; the other way it is night. That is the terminator.
 *
 * The world's shading stays in the flat world (curve.ts moves only the drawn position), so a
 * point's light is the camera's light turned into that point's own frame: `localSkyDirection`.
 * Things drawn in the picture's own space (the sky, the cloud shells) use the sun's direction as
 * it is and only need the height.
 *
 * Pure maths, no renderer imports. terminatorNodes.ts is the same as shader nodes, and
 * Environment writes `terminatorLive` each frame. With `on` 0 nothing here reaches the picture.
 *
 * What is true and what is chosen:
 *  - The geometry is exact for the drawn sphere. The wrapping tile is a torus, so the hour a
 *    place shows from orbit and the hour it has when the player lands there agree only as far
 *    as sun.spatialScale's own mapping does; the terminator is the drawn sphere's.
 *  - A point's light is the light the camera would have with the sun at that height: the same
 *    sunlight colour, the same cutoff just under the horizon, the same moon. So the far side's
 *    night is the ground's night, and nothing is tuned twice.
 *  - A body in the sky is hidden by the planet's sphere and by nothing else: `planetBlocks`.
 */
import { CUTOFF_ANGLE, MOON_RISE, clamp, smoothstep, sunDirection, type RGB, type Vec3 } from './skyMath'

/** The sun's height (sine of elevation) at which its direct light reaches zero: Preetham's cutoff. */
export const SUN_SET_HEIGHT = Math.cos(CUTOFF_ANGLE)
/** Heights at which the sun's light is sampled for the shader, set close together near the horizon. */
export const LIGHT_KEYS = 12
/**
 * Within this much of the camera's own sun height a point takes the camera's light exactly, so
 * the ground round the player is lit by the same numbers as with the preview off.
 */
export const NEAR_BAND = 0.08
/** Sun heights the sky light is sampled at: deep night, the horizon, full day. */
export const AMBIENT_HEIGHTS = [-0.3, 0.03, 0.6] as const
/** The most a place's sky light or fog is brightened over the camera's (a day side seen from night). */
export const AMBIENT_SCALE_MAX = 24

/** How much brighter than the moonlit land here the sky's light on land still at dusk may be, to an eye in full night (#1844). */
export const DUSK_LAND_MOST = 2
/**
 * The dusk key of the sky's light for an eye that has adapted to the night. On a small planet land a few hundred metres
 * off can still be in twilight, and through the night's exposure its snow clipped to flat white. `here` is the light on
 * level ground at the camera, `night` the deep night's key, `share` how far the eye is in that night: 0 by day and above
 * the air, where the day side is meant to be bright. Never under the night's own key.
 */
export function duskLandKey(dusk: number, night: number, here: number, share: number): number {
  const most = Math.max(night, DUSK_LAND_MOST * Math.max(0, here))
  return dusk > most ? dusk + (most - dusk) * clamp(share, 0, 1) : dusk
}

/** What the renderer reads each frame, written by Environment. */
export const terminatorLive = {
  on: 0,
  /** The camera's ground point and curve.ts's 1 / R (0 on a flat world: then every height is the camera's). */
  camX: 0, camZ: 0, invR: 0,
  /** Unit vector to the sun, and to the night's light (the moon), both in the camera's frame. */
  sun: [0, 1, 0] as Vec3, night: [0, -1, 0] as Vec3,
  /** The direct light at the camera now, and a full night's (moonAmount 1, times sky.terminatorNight). */
  camLight: [0, 0, 0] as RGB, nightLight: [0, 0, 0] as RGB,
  /** The sun's light at each of keyHeight(0..LIGHT_KEYS-1), rgb. */
  sunKeys: new Float32Array(LIGHT_KEYS * 3),
  /** The sky light's luminance at AMBIENT_HEIGHTS, and at the camera now. */
  ambientKeys: [0, 0, 0] as RGB, camAmbient: 1,
  /** sky.terminatorSoftness. */
  softness: 1,
  /**
   * The share of each place's angle round the planet that its light is worked out for (issue 640), 1 / N with N from sky.terminatorScale eased to 1 by the top of the air.
   * invR above is already divided by N; the clouds' and sky's own sun heights read this.
   */
  lightSpread: 1,
  /** sky.duskSkyLift times how low the camera's sun is (terminator.duskLiftAtSun); 0 at midday and in deep night (issue 654). */
  duskLift: 0,
  /** The sun's angle above the planet's edge as the camera sees it, radians; negative behind the planet. */
  sunClearance: 1,
  /** The sun height the sky's low-sun grade is worked out for: the camera's on the ground, the brightest ground in view above the air. */
  gradeHeight: 1,
  /**
   * The sun height the sky's own colour grade is worked out for (issue 649): the sun's own height while the
   * upper air's daylight hold draws a daylit sky, moving to gradeHeight as the hold lets go toward space.
   */
  skyGradeHeight: 1,
  /** Rows of the turn from the camera's frame to the sky's own, so the stars turn with the day. */
  starFrame: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  /** The sun's look (sky.sunLook) and its strengths, already scaled for the exposure. */
  sunLook: 0, sunGlow: 0, sunRays: 0, sunSize: 1,
  /** Two unit vectors square to the sun's direction, for the pattern of its rays. */
  sunRight: [1, 0, 0] as Vec3, sunUp: [0, 0, 1] as Vec3,
}

/**
 * The sun height the sky's colour grade follows (issue 649). gradeHeight leans toward the brightest
 * ground over the planet's edge as the air at the camera thins, which is right above the air; but on a
 * small planet the air is a few percent of the ground's by 400 m, so a sunrise climb through the air
 * was graded for a sun about 24 degrees up and lost its warm light. While the hold
 * (sky.upperDaylight, `strength`) draws a daylit sky, below `to` of the air's height `top`, the sky's
 * grade keeps the sun's own height `sunY`, by `keep` (sky.upperDaylightSunrise); it lets go over the
 * hold's own release, to the top of the air. With the hold off it is gradeHeight.
 */
export function skyGradeHeight(sunY: number, gradeHeight: number, strength: number, keep: number, to: number, altitude: number, top: number): number {
  const held = clamp(strength, 0, 1) * clamp(keep, 0, 1)
  if (!(held > 0) || !(top > 0)) return gradeHeight
  const start = clamp(to, 0, 0.999) * top
  const share = held * (1 - smoothstep(start, top, altitude))
  return gradeHeight + (sunY - gradeHeight) * share
}

/**
 * The spread of the round planet's day and night at a camera `altitude` metres up (issue 640):
 * `scale` (sky.terminatorScale) on the ground and below `from` of the air's height, easing to 1 by
 * the air's top `shellTop`, so from orbit the line between day and night lies on the drawn globe.
 */
export function terminatorSpread(scale: number, from: number, altitude: number, shellTop: number): number {
  const n = Math.max(1, Number.isFinite(scale) ? scale : 1)
  if (!(shellTop > 0)) return n
  const start = clamp(from, 0, 1) * shellTop
  return 1 + (n - 1) * (1 - smoothstep(start, Math.max(shellTop, start + 1e-3), altitude))
}

/**
 * The sun light's direction at a place (issue 647), mirrored by TerminatorSunLightNode: its own
 * direction `own` moving to the camera's `cam` (both unit) by the near weight `w`. Where the two nearly
 * oppose their mix shrinks toward zero length, so below a squared length of 0.01 it takes whichever
 * holds the larger weight. Always finite and unit length.
 */
export function blendLightDirection(own: Vec3, cam: Vec3, w: number, out: Vec3 = [0, 1, 0]): Vec3 {
  const t = clamp(Number.isFinite(w) ? w : 1, 0, 1)
  const x = own[0] + (cam[0] - own[0]) * t, y = own[1] + (cam[1] - own[1]) * t, z = own[2] + (cam[2] - own[2]) * t
  const len2 = x * x + y * y + z * z
  if (len2 > 0.01) { const k = 1 / Math.sqrt(len2); out[0] = x * k; out[1] = y * k; out[2] = z * k; return out }
  const pick = t >= 0.5 ? cam : own
  out[0] = pick[0]; out[1] = pick[1]; out[2] = pick[2]
  return out
}

/**
 * Issue 654: how much of sky.duskSkyLift (`lift`) applies for a camera sun height `sunY`: all of it while
 * the sun is within about 6 degrees either side of the horizon, none by 20 degrees up or 11 below, so
 * midday and deep night are untouched.
 */
export function duskLiftAtSun(lift: number, sunY: number): number {
  if (!(lift > 0) || !Number.isFinite(sunY)) return 0
  return lift * smoothstep(-0.2, -0.1, sunY) * (1 - smoothstep(0.1, 0.35, sunY))
}

/**
 * Issue 654: the dusk lift's share in a sight line whose cosine to the sun is `cosToSun`: 0 within about
 * 53 degrees of the sun, all of it from about 100 degrees away, so the whole dome away from a low sun,
 * the zenith with it, takes the lift and the sun side does not.
 */
export function duskLiftAway(cosToSun: number): number {
  return smoothstep(0.6, -0.2, clamp(cosToSun, -1, 1))
}

/** Which way is up at the point (dx, dz) metres from the camera's ground point, in the drawn picture. */
export function sphereUp(dx: number, dz: number, invR: number, out: Vec3 = [0, 1, 0]): Vec3 {
  if (!(invR > 0)) { out[0] = 0; out[1] = 1; out[2] = 0; return out }
  const d2 = dx * dx + dz * dz
  if (d2 < 1e-18) { out[0] = 0; out[1] = 1; out[2] = 0; return out }
  const d = Math.sqrt(d2)
  const t = Math.min(d * invR, Math.PI), s = Math.sin(t) / d
  out[0] = dx * s; out[1] = Math.cos(t); out[2] = dz * s
  return out
}

/** The sine of the sun's elevation over the point (dx, dz) from the camera's ground point. */
export function localSunHeight(dx: number, dz: number, invR: number, sun: Vec3): number {
  const up = sphereUp(dx, dz, invR, _up)
  return clamp(up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2], -1, 1)
}
const _up: Vec3 = [0, 1, 0]

/**
 * Issue 640. The sun height over the drawn place whose unit up is (x, y, z),
 * with the camera's up being +y, after turning that place back toward the camera by `spread`
 * of its angle (terminatorLive.lightSpread). spread 1 is the drawn sphere's own.
 */
export function spreadSunHeight(x: number, y: number, z: number, sun: Vec3, spread: number): number {
  if (!(spread < 0.9999)) return clamp(x * sun[0] + y * sun[1] + z * sun[2], -1, 1)
  const a = Math.acos(clamp(y, -1, 1)) * spread, flat = Math.hypot(x, z)
  const s = flat > 1e-9 ? Math.sin(a) / flat : 0
  return clamp(x * s * sun[0] + Math.cos(a) * sun[1] + z * s * sun[2], -1, 1)
}

/**
 * A sky direction given in the camera's frame, in the frame of the point (dx, dz): its y is the
 * direction's height over that point, and at the camera it is the direction unchanged.
 */
export function localSkyDirection(dx: number, dz: number, invR: number, v: Vec3, out: Vec3 = [0, 0, 0]): Vec3 {
  if (!(invR > 0)) { out[0] = v[0]; out[1] = v[1]; out[2] = v[2]; return out }
  const d2 = dx * dx + dz * dz
  if (d2 < 1e-18) { out[0] = v[0]; out[1] = v[1]; out[2] = v[2]; return out }
  const d = Math.sqrt(d2), invD = 1 / d
  const t = Math.min(d * invR, Math.PI), st = Math.sin(t), ct = Math.cos(t)
  const u = dx * invD, w = dz * invD
  const radial = v[0] * u + v[2] * w
  const shift = radial * ct - v[1] * st - radial
  out[0] = v[0] + u * shift
  out[1] = radial * st + v[1] * ct
  out[2] = v[2] + w * shift
  return out
}

const INV_SUN_SPAN = 1 / (1 - SUN_SET_HEIGHT)

/** The sun height the light is sampled at for key `i`: SUN_SET_HEIGHT at 0, straight overhead at the last. */
export function keyHeight(i: number): number {
  const x = i / (LIGHT_KEYS - 1)
  return SUN_SET_HEIGHT + x * x * (1 - SUN_SET_HEIGHT)
}

/** Where a sun height falls among the keys, 0 to LIGHT_KEYS - 1. The shader's own mapping. */
export function keyPosition(height: number): number {
  return Math.sqrt(clamp((height - SUN_SET_HEIGHT) * INV_SUN_SPAN, 0, 1)) * (LIGHT_KEYS - 1)
}

/**
 * sky.terminatorSoftness: the height the light is looked up at. Near the horizon it is divided
 * by the softness, so a wider belt takes longer to go from day to night; high sun is untouched.
 */
export function softenedHeight(height: number, softness: number): number {
  const k = 1 / Math.max(softness, 1e-3)
  return height * (k + (1 - k) * smoothstep(0.2, 0.5, Math.abs(height)))
}

/** 1 where a point's sun height is the camera's, 0 beyond NEAR_BAND of it. */
export function nearWeight(height: number, cameraHeight: number): number {
  return 1 - smoothstep(0, NEAR_BAND, Math.abs(height - cameraHeight))
}

/** skyMath.moonAmount, on the looked-up height. */
const moonShare = (height: number) => smoothstep(MOON_RISE, -0.2, height)

export interface TerminatorLight {
  sunKeys: ArrayLike<number>; nightLight: RGB; camLight: RGB; softness: number
}

/**
 * The direct light on a place where the sun's height is `height`, with the camera's at
 * `cameraHeight`: the sun's by day, the moon's by night, black at the cutoff between them, and
 * the camera's own light exactly where the two heights agree.
 */
export function directLightAt(height: number, cameraHeight: number, live: TerminatorLight = terminatorLive, out: RGB = [0, 0, 0]): RGB {
  const h = softenedHeight(height, live.softness)
  let r: number, g: number, b: number
  if (h > SUN_SET_HEIGHT) {
    const p = keyPosition(h), i = Math.min(LIGHT_KEYS - 2, Math.floor(p)), f = p - i, o = i * 3
    const sk = live.sunKeys
    r = sk[o] + (sk[o + 3] - sk[o]) * f
    g = sk[o + 1] + (sk[o + 4] - sk[o + 1]) * f
    b = sk[o + 2] + (sk[o + 5] - sk[o + 2]) * f
  } else {
    const m = moonShare(h)
    r = live.nightLight[0] * m
    g = live.nightLight[1] * m
    b = live.nightLight[2] * m
  }
  const w = nearWeight(height, cameraHeight), w1 = 1 - w
  // The shader's mix: at w 1 it is the camera's light to the last bit.
  out[0] = r * w1 + live.camLight[0] * w
  out[1] = g * w1 + live.camLight[1] * w
  out[2] = b * w1 + live.camLight[2] * w
  return out
}

/** True where a place's direct light is the sun's, false where it is the night's. */
export function sunLit(height: number, softness = terminatorLive.softness): boolean {
  return softenedHeight(height, softness) > SUN_SET_HEIGHT
}

/** The sky light's luminance where the sun's height is `height`, from the three samples. */
export function ambientAt(height: number, keys: RGB = terminatorLive.ambientKeys, softness = terminatorLive.softness): number {
  const h = softenedHeight(height, softness)
  return h < AMBIENT_HEIGHTS[1]
    ? keys[0] + (keys[1] - keys[0]) * smoothstep(-0.2, AMBIENT_HEIGHTS[1], h)
    : keys[1] + (keys[2] - keys[1]) * smoothstep(AMBIENT_HEIGHTS[1], 0.45, h)
}

/**
 * What the camera's sky light (and its fog colour) is multiplied by at a place where the sun's
 * height is `height`: 1 where it is the camera's, and never more than AMBIENT_SCALE_MAX.
 */
export function ambientScaleAt(height: number, cameraHeight: number, live: { ambientKeys: RGB; camAmbient: number; softness: number } = terminatorLive): number {
  const scale = clamp(ambientAt(height, live.ambientKeys, live.softness) / Math.max(live.camAmbient, 1e-6), 0, AMBIENT_SCALE_MAX)
  const w = nearWeight(height, cameraHeight)
  return scale * (1 - w) + w
}

/** 0 by day to 1 in full night at a place: skyMath.nightAmount on its own sun height. */
export function nightAt(height: number, softness = terminatorLive.softness): number {
  return 1 - smoothstep(-0.2, 0, softenedHeight(height, softness))
}

/**
 * Does the planet's sphere hide the sky direction `dir` (a unit vector in the camera's frame)
 * from a camera `altitude` metres above it? A ray against a sphere, nothing else: no horizon
 * band, no fade. Products, not differences of squares, as in planetaryAtmo.atmoMarch.
 */
export function planetBlocks(dir: Vec3, altitude: number, radius: number): boolean {
  const rc = radius + Math.max(0, altitude)
  const s = Math.sqrt(dir[0] * dir[0] + dir[2] * dir[2])
  return dir[1] < 0 && (radius - rc * s) * (radius + rc * s) > 0
}

/**
 * The angle of a sky direction above the planet's edge as the camera sees it, radians: 0 on the
 * edge, negative behind the planet. From the ground it is the direction's elevation.
 */
export function limbClearance(dirY: number, altitude: number, radius: number): number {
  return Math.asin(clamp(dirY, -1, 1)) + Math.acos(radius / (radius + Math.max(0, altitude)))
}

/** The share of a disc of angular radius `size` (radians) that shows over the planet's edge, 0 to 1. */
export function discShowing(dirY: number, altitude: number, radius: number, size: number): number {
  return clamp((limbClearance(dirY, altitude, radius) + size) / Math.max(2 * size, 1e-9), 0, 1)
}

/**
 * The highest the sun stands over any ground the camera can see: its own height raised by the
 * dip of the planet's edge. What the exposure meters as the camera climbs over a night side
 * with the day side in view.
 */
export function brightestSunHeight(sunY: number, altitude: number, radius: number): number {
  return Math.sin(Math.min(Math.PI / 2, limbClearance(sunY, altitude, radius)))
}

/**
 * Rows of the turn that takes a direction in the camera's frame to the sky's own frame, which
 * turns with the hour and the place. `direction(hour, declination)` is the observer's own
 * mapping (skyMath.sunDirection with the latitude and azimuth filled in); three bodies a
 * quarter turn apart give the frame's axes.
 */
export function starFrame(direction: (hour: number, declination: number, out: Vec3) => Vec3, hour: number, out: number[] = []): number[] {
  direction(hour, 0, _a)
  direction(hour + 6, 0, _b)
  direction(hour, Math.PI / 2, _c)
  out[0] = _a[0]; out[1] = _a[1]; out[2] = _a[2]
  out[3] = _b[0]; out[4] = _b[1]; out[5] = _b[2]
  out[6] = _c[0]; out[7] = _c[1]; out[8] = _c[2]
  return out
}

let _tilt = 0, _azimuth = 0
const bodyOverPole = (hour: number, declination: number, out: Vec3): Vec3 => sunDirection(hour, _tilt, _azimuth, out, declination)
/**
 * The turn of a planet's stars at its own hour: round its pole, the same for every place on it, so
 * that driving does not whip them round (#1335). The sky's own, and what a view of another world asks for.
 */
export function planetStarFrame(planetHour: number, tilt: number, azimuth: number, out: number[] = []): number[] {
  _tilt = tilt; _azimuth = azimuth
  return starFrame(bodyOverPole, planetHour, out)
}
const _a: Vec3 = [0, 0, 0], _b: Vec3 = [0, 0, 0], _c: Vec3 = [0, 0, 0]

// Debug handle for tools/orbital-terminator-shots.mjs: the numbers behind a frame.
if (typeof window !== 'undefined') Object.assign(window, { __miraTerminator: terminatorLive })
