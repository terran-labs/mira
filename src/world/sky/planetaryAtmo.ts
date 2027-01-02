/**
 * The planet's air as a shell round the drawn sphere (sky.planetaryAtmo, issue #284).
 *
 * Preetham's sky (skyMath.ts) is a model of the sky seen from the ground of a flat, endless
 * world: below the horizontal it has no answer, so a jet 500 m up saw a flat wall of horizon
 * colour from eye level down to the planet's edge, 53 degrees below. This is the same air laid
 * round the sphere curve.ts draws: Rayleigh and Mie single scattering through an exponential
 * atmosphere between the radius R and R + H. From the ground it is a sky; from high up it is a
 * glowing rim round a small planet, with space above it.
 *
 * Pure maths, no renderer imports: the optical depth table and a CPU march that
 * AlienSkyMesh's shader copies step for step (atmoNodes.ts). The CPU copy colours the fog and
 * the sky light, and is what the tests hold.
 *
 * What is true and what is chosen:
 *  - Geometry is the drawn planet's: its radius is curve.ts's, so the horizon dips where the
 *    terrain's does.
 *  - The shell's height is a setting (sky.atmoHeight, metres), not Earth's ratio: at Earth's
 *    ratio the air of a 770 m planet would end a metre up. The zenith optical depth at the
 *    ground is Preetham's (times sky.atmoDensity), so each planet keeps its own colours.
 *  - The planet's shadow in the air is real: a sun ray's air column is the one it crosses
 *    round the sphere, so low air goes red and dark first. But the sun's strength is one
 *    number for the whole sky, Preetham's own cutoff, reached when the sun meets the planet's
 *    edge as the camera sees it. Physically the air high over a small planet stays in
 *    sunlight long after sunset; that would leave no night, and the game's day, its lighting
 *    and its stars are keyed to the sun's height at the camera.
 *  - The result takes Preetham's 1.5 power and is scaled so each planet's day sky is as
 *    bright as it was. Both are grading, as Preetham's own were.
 */
import { createDustOptics, type DustOptics } from './marsSky'
import { duskLiftAway, spreadSunHeight, terminatorLive } from './terminator'
import {
  BETA_EPSILON, CUTOFF_ANGLE, MIE_ZENITH_LENGTH, RAYLEIGH_ZENITH_LENGTH, SKY_FLOOR, SKY_SCALE, TWILIGHT_LEVEL, type RGB, type SkyParams, type Vec3,
  betaM, betaR, clamp, smoothstep, diffuseSkyLevel, glowTint, gradeGlow, lowSunGrade, luminance, nightTint, skyRadianceBase, sunE, twilightAmount, twilightTint,
} from './skyMath'

/** The optical depth table's side, in texels. */
export const ATMO_LUT_SIZE = 64
/** Rayleigh and Mie scale heights as shares of the shell's height: the top is six Rayleigh heights up. */
export const RAYLEIGH_SCALE_SHARE = 1 / 6
export const MIE_SCALE_SHARE = 1 / 24
/** The radius used for a flat world (world.curve 0), and the largest any world's air is bent round. */
export const FLAT_WORLD_RADIUS = 50_000
/** Columns in the table stop here, in scale heights: exp(-64 * anything visible) is already black. */
export const ATMO_COLUMN_MAX = 64
/** The most steps a sky ray takes (sky.atmoRaySteps tops out here). */
export const ATMO_MAX_STEPS = 12
/** The camera is never treated as lower than this above the sphere, in metres. */
export const ATMO_MIN_ALTITUDE = 0.5
/** Below this height above the sphere the horizon is taken as level, as it has always been drawn. */
export const ATMO_EYE_HEIGHT = 3
/** Preetham's contrast: its in-scattered light is raised to this power, and so is this model's. */
export const ATMO_POWER = 1.5
/** Earth's planet radius over atmosphere shell height: 6371 km / (6 * 8.4 km), about 126.4 (issue 649). */
export const EARTH_ATMO_RATIO = 6_371_000 / (RAYLEIGH_ZENITH_LENGTH / RAYLEIGH_SCALE_SHARE)
/**
 * How far a step's altitude fraction in the Earth-like sun optical path is compressed into the
 * lower troposphere while flying inside the small planet's air (issue 649). On a 720 m shell,
 * 400 m is just above the cloud deck (~2 to 3 km on Earth), not the 28 km stratosphere where even
 * Earth has no sunrise colour. Multiplied by `sunPathPin`, so it is 0 when sunPath is 0 and eases
 * smoothly back to 0 by the top of the air for orbit.
 */
export const SUN_PATH_ALT_COMPRESS = 0.85
/**
 * Air-mass threshold above which Earth-path grazing multiple-scattering luminance recovery and
 * gentle Chappuis-band green absorption engage (issue 649). Strictly above noon's ~1.0 to 1.5
 * air-mass sun path so midday skies are identically untouched.
 */
export const SUN_PATH_MS_START = 2.0
/** Multiple-scattering sunrise luminance recovery slope and log cap (issue 649). */
export const SUN_PATH_MS_GAIN = 0.68
export const SUN_PATH_MS_CAP = 1.40
/** Gentle Chappuis-band ozone green absorption along grazing Earth-like sun paths on blue skies. */
export const SUN_PATH_OZONE_G = 0.015

/**
 * Effective planet radius over shell height for sunlight's optical path (issue 649, sky.atmoSunPath):
 * the drawn planet's own `radius / height` at 0 (exact shipped sky), interpolated linearly in square
 * root (so grazing horizon airmass grows linearly) to Earth's ratio at 1, and continuing smoothly above 1.
 */
export function sunPathRatio(shape: AtmoShape, sunPath: number): number {
  const base = shape.radius / Math.max(1, shape.height)
  if (!(sunPath > 0) || !Number.isFinite(sunPath)) return base
  const s0 = Math.sqrt(Math.max(1e-6, base))
  const s1 = Math.max(s0, Math.sqrt(EARTH_ATMO_RATIO))
  const s = s0 + (s1 - s0) * sunPath
  return s * s
}

/**
 * Share by which each sky ray step's local sun angle is held to the camera's own sun height when
 * sampling the Earth-like sun optical path (issue 649). On a planet of radius R_sun a ray of length t
 * wraps only R / R_sun as far round the sphere as on the drawn radius R, so pathCos = mix(sunCos, sunY, pin)
 * with pin = 1 - R / R_sun inside the air, easing back to 0 from half the shell height to the top so
 * orbital views keep every part of the globe on its own true sun angle. 0 whenever sunPath <= 0.
 */
export function sunPathPin(altitude: number, shape: AtmoShape, sunPath: number): number {
  if (!(sunPath > 0) || !Number.isFinite(sunPath) || !Number.isFinite(altitude)) return 0
  const base = shape.radius / Math.max(1, shape.height)
  const ratio = sunPathRatio(shape, sunPath)
  if (!(ratio > base)) return 0
  const inAir = 1 - smoothstep(0.5 * shape.height, shape.height, altitude)
  return (1 - base / ratio) * inAir
}

/**
 * The upper air's daylight hold (sky.upperDaylight, issue 556). The air thins to a third every
 * sixth of the shell, so from 420 m up on a 720 m shell a sight line above level crosses about
 * 3 percent of the ground's air and the day sky came out black with stars while the ground below
 * was in full sun. A jet's flight over the cloud deck is in that air.
 *
 * Graded, not physical: a thin sight line (under one zenith column) is lit as if the camera were
 * no higher than `from` of the shell, by at most `strength` of the way, and the hold lets go
 * between `to` of the shell and its top, evenly in log light (issue 649), where the sky is the black of
 * space as before.
 * Below `from` and above the shell nothing changes. Returned as scale heights of air given back:
 * the ray's column is multiplied by up to e to this power, never past one zenith column, so the
 * limb, whose sight lines cross more than that, is untouched and stays the brightest air in view.
 */
export function upperDaylightLift(altitude: number, shellHeight: number, strength: number, from: number, to: number): number {
  if (!(strength > 0) || !(shellHeight > 0)) return 0
  const held = Math.max(0, altitude - from * shellHeight)
  if (held === 0) return 0
  const scale = shellHeight * RAYLEIGH_SCALE_SHARE, k = Math.min(1, strength)
  const start = Math.max(from, Math.min(to, 0.999)) * shellHeight
  if (altitude <= start) return k * held / scale
  if (altitude >= shellHeight) return 0
  // The release (issue 649): the lift held at its value where the release starts, let go linearly to
  // the top. The air's log falls linearly with height, so the held sight line's log light falls at one
  // even rate per metre climbed from start to top: no part of the climb darkens faster than another.
  // A smoothstep on the growing lift had put most of the drop in a few tens of metres near the middle.
  return k * (start - from * shellHeight) / scale * (shellHeight - altitude) / (shellHeight - start)
}

/**
 * The gain a sight line's graded light takes for `lift` (upperDaylightLift): its column raised
 * by e^lift, capped at one zenith column, all to ATMO_POWER. 1 for lift 0 or a column of 1 or more.
 */
export function upperDaylightGain(column: number, lift: number): number {
  if (!(lift > 0) || !(column < 1)) return 1
  const raise = Math.min(Math.exp(lift), 1 / Math.max(column, 1e-4))
  return ATMO_POWER === 1.5 ? raise * Math.sqrt(raise) : Math.pow(raise, ATMO_POWER)
}

/**
 * The share of the day's stars that shows under the upper air's daylight hold (issue 645), 1 to 0.
 *
 * The hold (upperDaylightLift) lights a thin sight line as if its column of air were e^lift times
 * deeper, up to one zenith column. Near the top of the air the column is so thin that even raised
 * it draws a black sky, and hiding the stars there left a black zenith with none in it. So the stars
 * follow the light the hold adds to the zenith, not whether it is lifting: the raised column to
 * ATMO_POWER, as upperDaylightGain grades it, less the column's own. Hidden from `to` of that added
 * light up, all back at `from` and below, smoothly between. 1 wherever the hold does not lift.
 * `column` is the camera's zenith column as a share of the ground's (airAt).
 */
export function upperDaylightStars(column: number, lift: number, from: number, to: number): number {
  if (!(lift > 0)) return 1
  const c = clamp(column, 0, 1)
  const raised = Math.min(1, c * Math.exp(lift))
  const added = Math.pow(raised, ATMO_POWER) - Math.pow(c, ATMO_POWER)
  const share = 1 - smoothstep(from, Math.max(to, from + 1e-6), added)
  return Number.isFinite(share) ? share : 1
}

const THREE_OVER_SIXTEENPI = 0.05968310365946075
const ONE_OVER_FOURPI = 0.07957747154594767

/**
 * The sky's drawn light at a camera `altitude` metres up, for the setting `glow` (sky.orbitGlow) and a
 * shell `height` metres deep: exactly 1 below a quarter of the shell, so the sky from the ground never
 * changes, `glow` from the shell's top up, and smooth between.
 */
export function orbitGlowScale(glow: number, altitude: number, height: number): number {
  if (!Number.isFinite(glow) || glow === 1) return 1
  const from = 0.25 * height, to = Math.max(from + 1, height)
  const t = Math.min(1, Math.max(0, (altitude - from) / (to - from)))
  return 1 + (Math.max(0, glow) - 1) * t * t * (3 - 2 * t)
}

/**
 * The night-side glow at strength 1 where a sight line grazes deep air, as a share of the planet's own day
 * sky brightness (Environment multiplies by AtmoState.sunScale): 0.08 percent of the day limb. Solved
 * analytically through Three.js r187 AgX (post.toneMap 1) and ACESFilmic (post.toneMap 0) plus orbital
 * autoExposure (#607, 13 December 2026) with the fixed-reference sunlit suppression gate below: at beta
 * default 0.5, terminator limb pixels land around AgX RGB (23, 67, 52) on Desert and (25, 70, 54) on
 * Archipelago/Alpine (sat 0.64 to 0.66), fading to a soft tinted antisolar limb around (0, 21, 12); at max
 * slider 3.0, terminator pixels rise to (98, 149, 130) to (116, 154, 127) across all worlds while staying
 * cleanly saturated (AgX sat >= 0.25) and well below bloom threshold.
 */
export const NIGHT_GLOW_BASE = 0.0008
/**
 * Fixed share of the sky's sunlit scale (`atmoU.light.x`) above which sunlit air suppresses the night-side
 * glow (`1 - smoothstep(0.25 * ref, ref, litLum)`). Held independent of `sky.nightGlow` and `towardDusk`
 * so the night limb stays linear in slider strength and never gets cut off at beta default or opposite the
 * sun, while handing over monotonically to the sunlit day halo across the terminator with zero sunlit tint.
 */
export const NIGHT_GLOW_SUN_SUPPRESS = 0.0012

/**
 * Geometric terminator weight for the night-side limb glow, keyed on `sunUp = dot(limbUp, sunDir)`.
 * Held fixed to the shipped curve: 0 on the sunlit arc (`sunUp >= 0.35`), 1 at the terminator (`sunUp = 0`),
 * and 0.25 opposite the sun (`sunUp <= -0.7`). Uses ascending smoothstep bounds for strict WGSL/GLSL parity.
 */
export function nightGlowLimbWeight(sunUp: number): { dayCut: number; towardDusk: number } {
  const dayCut = 1 - smoothstep(0, 0.35, sunUp)
  const towardDusk = (smoothstep(-0.7, 0, sunUp) * 0.75 + 0.25) * dayCut
  return { dayCut, towardDusk }
}

/**
 * Fixed-reference sunlit-air suppression gate matching `AlienSkyMesh.ts`: 1 where the air's own sunlit
 * luminance `litLum` is dim (`<= 0.25 * ref`), fading smoothly to 0 by `ref = max(1e-5, lightScale * NIGHT_GLOW_SUN_SUPPRESS)`.
 */
export function nightGlowSunGate(litLum: number, lightScale: number): number {
  const ref = Math.max(1e-5, Math.max(0, lightScale) * NIGHT_GLOW_SUN_SUPPRESS)
  return 1 - smoothstep(ref * 0.25, ref, Math.max(0, litLum))
}
/** Oxygen's green airglow line, the colour the upper air of an Earth-like world gives off by itself. */
const AIRGLOW_OXYGEN: RGB = [0.15, 1, 0.45]
/** Starlight scattered by the air: faint and a neutral blue. Its share of the night glow. */
const STARLIGHT: RGB = [0.62, 0.75, 1], STARLIGHT_SHARE = 0.1
/** A neighbour this size (6 degrees across), fully lit and of middling brightness, gives planetshine 1. */
export const PLANETSHINE_REF = Math.sin(3 * Math.PI / 180) ** 2 * 0.6

const lumOf = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
const toLum1 = (c: RGB, out: RGB): RGB => { const l = Math.max(1e-6, lumOf(c)); out[0] = c[0] / l; out[1] = c[1] / l; out[2] = c[2] / l; return out }

/**
 * The airglow's colour for a world whose air scatters by `betaR` (Rayleigh, per channel): oxygen's green
 * leaned toward the world's own sky colour, so an Earth-like air glows teal and a redder air warmer.
 * Luminance 1.
 */
export function airglowTint(betaR: ArrayLike<number>, out: RGB = [0, 0, 0]): RGB {
  const top = Math.max(1e-12, betaR[0], betaR[1], betaR[2])
  const sky: RGB = [betaR[0] / top, betaR[1] / top, betaR[2] / top]
  // Mostly oxygen's own green, so the night glow reads as its own colour and not a dim copy of the day
  // halo. The shares are kept saturated on purpose: the tone curve pales a faint glow, and at 0.75 oxygen
  // with a fifth of starlight the #607 frames of 12 December read cream-white on Desert 2.
  const mixed: RGB = [AIRGLOW_OXYGEN[0] * 0.85 + sky[0] * 0.15, AIRGLOW_OXYGEN[1] * 0.85 + sky[1] * 0.15, AIRGLOW_OXYGEN[2] * 0.85 + sky[2] * 0.15]
  return toLum1(mixed, out)
}

/** A hue in degrees at a gentle saturation, luminance 1: the owner's override of the airglow's colour. */
function hueColour(hueDegrees: number, out: RGB): RGB {
  const h = (((hueDegrees % 360) + 360) % 360) / 60, c = 0.75, x = c * (1 - Math.abs((h % 2) - 1)), m = 0.45 * (1 - c)
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]
  return toLum1([r + m, g + m, b + m], out)
}

/** The camera-height fade shared by the glow settings: 0 below a quarter of the shell, 1 from its top. */
function highFade(altitude: number, height: number): number {
  const from = 0.25 * height, to = Math.max(from + 1, height)
  const t = Math.min(1, Math.max(0, (altitude - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

/**
 * The night-side glow (the owner, 12 December 2026: "there's still atmosphere on the dark side and it's
 * still being... illuminated by starlight slash bounce lights off planets"), into `out`. Two of its
 * three sources, each luminance-weighted: the upper air's own airglow (its colour from `airTint`, the
 * world's air, unless `hueDegrees` is 0 or more, the owner's override) and starlight scattered by the air
 * (a neutral blue, STARLIGHT_SHARE of it). At `strength` times NIGHT_GLOW_BASE, faded in with the
 * camera's height, so the night sky from the ground is unchanged. The third source, planetshine, is
 * planetshineColour. AlienSkyMesh shapes all of it by the sight line's air (strongest at the limb) and
 * lets the sun's own scattered light outshine it, so it hands over to the day glow without a seam.
 */
export function nightGlowColour(strength: number, hueDegrees: number, airTint: RGB, altitude: number, height: number, out: RGB): RGB {
  const k = Math.max(0, Number.isFinite(strength) ? strength : 0) * NIGHT_GLOW_BASE * highFade(altitude, height)
  if (!(k > 0)) { out[0] = 0; out[1] = 0; out[2] = 0; return out }
  const air: RGB = hueDegrees >= 0 ? hueColour(hueDegrees, [0, 0, 0]) : [airTint[0], airTint[1], airTint[2]]
  const star = toLum1(STARLIGHT, [0, 0, 0])
  for (let i = 0; i < 3; i++) out[i] = (air[i] * (1 - STARLIGHT_SHARE) + star[i] * STARLIGHT_SHARE) * k
  return out
}

/** How much light a neighbouring world or moon throws on the air, 0 to 1: its apparent area, lit share and brightness. */
export function planetshineWeight(sinRadius: number, phase: number, colour: RGB): number {
  if (!(sinRadius > 0) || !(phase > 0)) return 0
  return Math.min(1, (sinRadius * sinRadius * phase * lumOf(colour)) / PLANETSHINE_REF)
}

/**
 * Planetshine on the night-side glow, into `out`: the brightest neighbour's colour (luminance 1) at
 * `strength` times `share` (sky.nightGlowPlanetshine) times its weight, faded with height as the glow is.
 */
export function planetshineColour(strength: number, share: number, weight: number, colour: RGB, altitude: number, height: number, out: RGB): RGB {
  const k = Math.max(0, strength) * Math.max(0, share) * Math.max(0, weight) * NIGHT_GLOW_BASE * highFade(altitude, height)
  if (!(k > 0)) { out[0] = 0; out[1] = 0; out[2] = 0; return out }
  toLum1(colour, out)
  out[0] *= k; out[1] *= k; out[2] *= k
  return out
}

/**
 * What the renderer reads each frame, written by Environment: the gate, and the numbers the
 * fog and the sky's haze band need where they cannot take a whole AtmoState. With `on` 0
 * nothing else here is read.
 */
export const atmoLive = {
  on: 0, radius: 770, height: 720,
  /** The camera's height above the sphere, metres, never below ATMO_MIN_ALTITUDE. */
  altitude: ATMO_MIN_ALTITUDE,
  /** Ray steps, and the sky's brightness scale now: the planet's (AtmoState.sunScale) times the sun's strength to ATMO_POWER. */
  steps: 8, sunScale: 0,
  /** sky.orbitGlow for the camera's height now (orbitGlowScale): multiplies only the sky's drawn light. */
  glow: 1,
  /** The night-side glow's colour now (nightGlowColour): added to the sky where its own light is dim. */
  nightGlow: [0, 0, 0] as RGB,
  /** Planetshine on the night glow (planetshineColour), and the direction of the neighbour that throws it. */
  planetshine: [0, 0, 0] as RGB, planetshineDir: [0, 1, 0] as RGB,
  /** The planet's own air, 0 to 1 (AtmoState.air). */
  planetAir: 1,
  /** limbSine for the camera. */
  limb: 0,
  /** Share of the ground's air at the camera: airAt, times the planet's own air up to 1. */
  air: 1,
  /** The sky cloud layer's height above the sphere, metres. */
  cloudHeight: 380,
  /** Star brightness where the sky is dark in daylight: 0 on the ground of a world with air. */
  starGain: 0,
  /** Preetham's sun intensity for the disc (atmoDiscE). */
  discE: 0,
  tauR: [0, 0, 0] as RGB, tauM: [0, 0, 0] as RGB,
  /** What a sky ray that ends on the planet sees there, behind the terrain. */
  ground: [0, 0, 0] as RGB,
  /** Martian dust for the shader's march (marsSky.ts): `on` 0 everywhere but Mars with sky.marsRealism. */
  dust: createDustOptics(),
  /** The solid planet's radius as a sky ray from `altitude` meets it (skyGroundRadius): `radius` on a world with its sea at 0 and the camera above it. */
  groundRadius: 770,
  /** 1 while each stretch of air takes the sun's strength over its own ground (sky.orbitalTerminator), 0 for one strength for the whole sky. */
  local: 0,
  /** upperDaylightLift for the camera now (sky.upperDaylight): 0 below the hold and above the air. */
  daylightLift: 0,
  /** Earth-like sun optical path strength (sky.atmoSunPath, issue 649): 0 is the shipped small-planet path. */
  sunPath: 0,
  /** sunPathPin for the camera now (issue 649): 0 when sunPath is 0 or above the air. */
  sunPathPin: 0,
}

/**
 * The radius of the solid planet's sphere for the sky's ground test (issue 489). The sky's ray
 * starts `radius + max(cameraY, ATMO_MIN_ALTITUDE)` from the centre, so the air is measured
 * from height 0 as it always was. The ground it can end on is the sphere at `floor`
 * (skyFloorHeight), and never less than ATMO_MIN_ALTITUDE below the camera. A ray from radius a meets a sphere of radius g
 * exactly when it meets one of radius g k from radius a k, so that sphere is scaled to the
 * ray's start: the test is the true one from the camera's real height, while the air's march
 * is untouched. Exactly `radius` whenever `floor` is 0 and the camera is at or above 0.
 */
export function skyGroundRadius(radius: number, cameraY: number, floor: number): number {
  if (!(floor < 0) || !Number.isFinite(cameraY) || !(radius > 0)) return radius
  const f = Math.max(Math.min(floor, cameraY - ATMO_MIN_ALTITUDE), -0.9 * radius)
  const from = Math.max(cameraY, ATMO_MIN_ALTITUDE)
  return (radius + from) * (radius + f) / (radius + cameraY)
}

/**
 * Where the sky's solid planet stands, metres from height 0 (issue 489, the coordinator's
 * decision of 9 December 2026). A dry world (`terrain.dry`) has no sea at 0 to stop the eye,
 * so its ground is the lowest ground in the world's own data, from every camera: past a ridge
 * or over a basin the sky shows down to where the real land can be, and the land, drawn in
 * front, hides it by depth. A world with a sea keeps its ground at the lower of 0 and the sea.
 *
 * One guard: the land is drawn only `reach` metres round the planet from the camera. Once the
 * dry floor's own horizon would lie past that edge, the sky's sphere is what is seen there, so
 * from there up to orbit the floor rises back to 0, and the planet's limb and the stars round
 * it are as shipped. It starts rising when that horizon is at 0.8 of the edge and is at 0 by
 * the height where it would reach the edge.
 */
export function skyFloorHeight(dry: boolean, lowest: number, sea: number, cameraY: number, radius: number, reach: number): number {
  if (!dry) return Math.min(0, Number.isFinite(sea) ? sea : 0)
  if (!(lowest < 0) || !(radius > 0)) return 0
  const floor = Math.max(lowest, -0.9 * radius)
  const edge = reach / radius
  if (!(edge > 0)) return 0
  // Land drawn a quarter of the way round or more reaches past every horizon the floor can have.
  if (edge >= Math.PI / 2) return floor
  const g = radius + floor
  const from = g / Math.cos(0.8 * edge) - radius, to = g / Math.cos(edge) - radius
  if (!(cameraY > from)) return floor
  if (cameraY >= to) return 0
  const t = (cameraY - from) / (to - from)
  return floor * (1 - t * t * (3 - 2 * t))
}

/** Ground projection stays fixed. Add the climb beyond the shell to the depth range. */
export function orbitFar(base: number, altitude: number, shellHeight: number, enabled: boolean): number {
  return base + (enabled ? Math.max(0, altitude - shellHeight) : 0)
}

export interface AtmoShape {
  /** The drawn planet's radius, metres. */
  radius: number
  /** The shell's height above it, metres. */
  height: number
}

/** The radius the air is bent round for curve.ts's 1 / R (0 when flat): the drawn planet's, up to FLAT_WORLD_RADIUS. */
export function atmoRadius(inverseRadius: number): number {
  return inverseRadius > 1 / FLAT_WORLD_RADIUS ? 1 / inverseRadius : FLAT_WORLD_RADIUS
}

/** How far below level the planet's edge is seen from `altitude` metres above the sphere, radians. */
export function horizonDip(radius: number, altitude: number): number {
  return Math.acos(radius / (radius + Math.max(0, altitude)))
}

/**
 * The sine of the dip the sky's ornaments (stars, moons, twilight, aurora) are lowered by.
 * 0 at eye height, so the ground's sky sits where it always has.
 */
let _limbR = NaN, _limbAlt = NaN, _limbVal = 0
export function limbSine(radius: number, altitude: number): number {
  const h = altitude - ATMO_EYE_HEIGHT
  if (!(h > 0)) return 0
  if (radius === _limbR && altitude === _limbAlt) return _limbVal
  const c = radius / (radius + h)
  _limbR = radius; _limbAlt = altitude
  return (_limbVal = Math.sqrt(Math.max(0, 1 - c * c)))
}

/** Share of the ground's air left at `altitude`: 1 on the ground, 0 in space. */
export function airAt(altitude: number, shape: AtmoShape): number {
  return Math.exp(-Math.max(0, altitude) / (shape.height * RAYLEIGH_SCALE_SHARE))
}

export interface AtmoLut {
  /** R / H the table was built for; it depends on nothing else. */
  ratio: number
  /**
   * ATMO_LUT_SIZE squared texels of (Rayleigh column, Mie column, 0, 1), by
   * (altitude / H, cosine of the sun's zenith angle from -1 to 1). Columns are to the top of
   * the air toward the sun, in scale heights. The third channel is localSunlight by the same
   * cosine alone.
   */
  data: Float32Array
}

/**
 * Build the table. A sun ray that enters the planet keeps gathering air as if the density
 * went on rising below the ground, so the column climbs steeply and smoothly to
 * ATMO_COLUMN_MAX there: the planet's shadow, with no step for the table's filter to smear.
 */
export function buildAtmoLut(shape: AtmoShape, out?: AtmoLut): AtmoLut {
  const n = ATMO_LUT_SIZE
  const lut = out ?? { ratio: 0, data: new Float32Array(n * n * 4) }
  // Dimensionless: lengths in units of the shell's height.
  const R = shape.radius / shape.height, top = R + 1
  const hr = RAYLEIGH_SCALE_SHARE, hm = MIE_SCALE_SHARE
  const invHr = 1 / hr, invHm = 1 / hm
  const exactMieQuartic = RAYLEIGH_SCALE_SHARE === MIE_SCALE_SHARE * 4
  const STEPS = 48
  const invSteps = 1 / STEPS
  const invNMinus1 = 1 / (n - 1)
  const top2 = top * top
  const maxColR = ATMO_COLUMN_MAX * hr
  for (let j = 0; j < n; j++) {
    const mu = j * invNMinus1 * 2 - 1
    for (let i = 0; i < n; i++) {
      const r0 = R + i * invNMinus1
      const r02 = r0 * r0
      const b = r0 * mu, b2 = 2 * b
      const reach = Math.max(0, -b + Math.sqrt(Math.max(0, b * b - r02 + top2)))
      const ds = reach * invSteps
      let sumR = 0, sumM = 0
      if (ds > 0) {
        const maxSumR = maxColR / ds
        for (let k = 0; k < STEPS && sumR < maxSumR; k++) {
          const s = (k + 0.5) * ds
          const h = Math.sqrt(r02 + s * (s + b2)) - R
          const eR = Math.exp(-h * invHr)
          sumR += eR
          const eR2 = eR * eR
          sumM += exactMieQuartic ? eR2 * eR2 : Math.exp(-h * invHm)
        }
      }
      const o = (j * n + i) * 4
      lut.data[o] = Math.min(sumR * ds * invHr, ATMO_COLUMN_MAX)
      lut.data[o + 1] = Math.min(sumM * ds * invHm, ATMO_COLUMN_MAX)
      // The sun's strength where its height is mu, for sky.orbitalTerminator. Read only with that on.
      lut.data[o + 2] = localSunlight(mu)
      lut.data[o + 3] = 1
    }
  }
  lut.ratio = shape.radius / shape.height
  return lut
}

/** Read the table as the GPU does: bilinear, clamped at its edges. */
export function sampleAtmoLut(lut: AtmoLut, altitudeFrac: number, sunCos: number, out: [number, number] = [0, 0]): [number, number] {
  const n = ATMO_LUT_SIZE, nm1 = n - 1, nm2 = n - 2
  const x = clamp(altitudeFrac, 0, 1) * nm1, y = clamp(sunCos * 0.5 + 0.5, 0, 1) * nm1
  const x0 = Math.min(nm2, Math.floor(x)), y0 = Math.min(nm2, Math.floor(y))
  const fx = x - x0, fy = y - y0, omx = 1 - fx, omy = 1 - fy
  const w00 = omx * omy, w10 = fx * omy, w01 = omx * fy, w11 = fx * fy
  const d = lut.data
  const i00 = (y0 * n + x0) * 4, i10 = i00 + 4, i01 = i00 + n * 4, i11 = i01 + 4
  out[0] = d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11
  out[1] = d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11
  return out
}

/** Everything a sky ray needs. Environment keeps one and writes the shader's uniforms from it. */
export interface AtmoState {
  shape: AtmoShape
  lut: AtmoLut
  /** Earth-like sun optical depth table for sky.atmoSunPath > 0 (issue 649); unused at 0. */
  sunLut: AtmoLut
  /** sky.atmoSunPath strength (issue 649): 0 uses `lut` directly with exact zero change. */
  sunPath: number
  /** Rayleigh and Mie optical depth straight up from the ground, per channel. */
  tauR: RGB
  tauM: RGB
  /** Mie asymmetry (sky.mieDirectionalG). */
  g: number
  /** Steps a sky ray takes (sky.atmoRaySteps). */
  steps: number
  /** Scale that makes this planet's day sky as bright as Preetham's (atmoSunScale). */
  sunScale: number
  /** The planet's own air, 0 none to 1 (world.atmosphere up to 1): scales what is not scattered sunlight. */
  air: number
  /**
   * sky.orbitalTerminator: above 0, each step of a sky ray takes the sun's strength over its own
   * ground (localSunlight), so the air is in daylight where the land under it is, and
   * atmoSunlight's one number for the whole sky is not applied.
   */
  local: number
  /** A second sky has its own sun. The camera's sky follows the live twilight as usual. */
  duskLift?: number
  /** And its own place on the round planet: `terminatorLive.lightSpread` of whoever looks at it. */
  lightSpread?: number
  /** Martian dust (marsSky.ts, sky.marsRealism): off everywhere else, and the march is as shipped. */
  dust: DustOptics
  /** The upper air's daylight hold (upperDaylightLift): strength 0 is off and the sky is as shipped. */
  daylight?: { strength: number; from: number; to: number }
}

export function createAtmoState(): AtmoState {
  return {
    shape: { radius: 770, height: 720 },
    lut: { ratio: 0, data: new Float32Array(ATMO_LUT_SIZE * ATMO_LUT_SIZE * 4) },
    sunLut: { ratio: 0, data: new Float32Array(ATMO_LUT_SIZE * ATMO_LUT_SIZE * 4) },
    sunPath: 0,
    tauR: [0, 0, 0], tauM: [0, 0, 0], g: 0.8, steps: 8, sunScale: 0, air: 1, local: 0,
    dust: createDustOptics(), daylight: { strength: 0, from: 0.2, to: 0.8 },
  }
}

/** Sample the sun optical path table: Earth-like `sunLut` while sky.atmoSunPath > 0, else the drawn planet's `lut`. */
export function sampleAtmoSunLut(a: AtmoState, altitudeFrac: number, sunCos: number, out: [number, number] = [0, 0]): [number, number] {
  return sampleAtmoLut(a.sunPath > 0 && a.sunLut.ratio > 0 ? a.sunLut : a.lut, altitudeFrac, sunCos, out)
}

/**
 * Energy-preserving warm Earth-path chromatic multiplier for volumetric cloud lighting at low sun
 * (issue 649). Returns `[1, 1, 1]` whenever `sky.atmoSunPath <= 0` (production default) or at high
 * sun (`lowSunGrade(sunY) === 0`, exact noon parity), so cloud undersides catch luminous amber-pink
 * sunrise light without darkening or altering noon clouds.
 */
export function atmoSunPathCloudTint(a: AtmoState, sunY: number, altitude: number, out: RGB = [1, 1, 1]): RGB {
  const grade = lowSunGrade(sunY)
  if (!(a.sunPath > 0) || !(a.sunLut.ratio > 0) || !(grade > 0)) {
    out[0] = 1; out[1] = 1; out[2] = 1
    return out
  }
  const h = Math.max(altitude, ATMO_MIN_ALTITUDE)
  const pin = sunPathPin(h, a.shape, a.sunPath)
  const altFrac = (h / Math.max(1, a.shape.height)) * (1 - SUN_PATH_ALT_COMPRESS * pin)
  const toSun = sampleAtmoLut(a.sunLut, altFrac, sunY, _cloudLut)
  const exR = Math.max(0, toSun[0] - SUN_PATH_MS_START)
  const blueSky = Math.max(0, a.tauR[2] - a.tauR[0]) / Math.max(a.tauR[2], 1e-6)
  const ozG = exR * SUN_PATH_OZONE_G * blueSky
  const tr0 = Math.exp(-(a.tauR[0] * toSun[0] + a.tauM[0] * toSun[1]))
  const tr1 = Math.exp(-(a.tauR[1] * toSun[0] + a.tauM[1] * toSun[1] + ozG))
  const tr2 = Math.exp(-(a.tauR[2] * toSun[0] + a.tauM[2] * toSun[1]))
  const peak = Math.max(tr0, tr1, tr2, 1e-6)
  const n0 = Math.max(0.18, tr0 / peak)
  const n1 = Math.max(0.18, tr1 / peak)
  const n2 = Math.max(0.18, tr2 / peak)
  const lum = Math.max(1e-6, luminance([n0, n1, n2]))
  const k = grade * Math.min(1, a.sunPath)
  const c0 = Math.min(1.85, n0 / lum)
  const c1 = Math.min(1.85, n1 / lum)
  const c2 = Math.min(1.85, n2 / lum)
  out[0] = 1 + (c0 - 1) * k
  out[1] = 1 + (c1 - 1) * k
  out[2] = 1 + (c2 - 1) * k
  return out
}
const _cloudLut: [number, number] = [0, 0]

interface AtmoCacheKey {
  radius: number; height: number; density: number; steps: number; sunPath: number
  rayleigh: number; turbidity: number; mieCoefficient: number; mieDirectionalG: number
  atmosphere: number; r0: number; r1: number; r2: number
}
const atmoStateCache = new WeakMap<AtmoState, AtmoCacheKey>()

/**
 * Bring `state` up to date with the sky's settings and the planet's size. The table is rebuilt
 * only when R / H has changed. `density` is sky.atmoDensity. `sunPath` is sky.atmoSunPath (0 shipped).
 */
export function updateAtmoState(state: AtmoState, p: SkyParams, radius: number, height: number, density: number, steps: number, sunPath = 0): AtmoState {
  const clampedH = Math.max(1, height)
  const clampedD = Math.max(0, density)
  const clampedSteps = clamp(Math.round(steps), 2, ATMO_MAX_STEPS)
  const clampedSunPath = Math.max(0, Number.isFinite(sunPath) ? sunPath : 0)
  const atmo = p.atmosphere ?? 1
  const rc = p.rayleighColor
  const cached = atmoStateCache.get(state)
  if (
    cached
    && cached.radius === radius && cached.height === clampedH
    && cached.density === clampedD && cached.steps === clampedSteps && cached.sunPath === clampedSunPath
    && cached.rayleigh === p.rayleigh && cached.turbidity === p.turbidity
    && cached.mieCoefficient === p.mieCoefficient && cached.mieDirectionalG === p.mieDirectionalG
    && cached.atmosphere === atmo && cached.r0 === rc[0] && cached.r1 === rc[1] && cached.r2 === rc[2]
  ) {
    return state
  }
  state.shape.radius = radius
  state.shape.height = clampedH
  state.sunPath = clampedSunPath
  const ratio = state.shape.radius / state.shape.height
  if (Math.abs(ratio - state.lut.ratio) > 1e-6 * ratio) buildAtmoLut(state.shape, state.lut)
  if (clampedSunPath > 0) {
    const sunRatio = sunPathRatio(state.shape, clampedSunPath)
    if (Math.abs(sunRatio - state.sunLut.ratio) > 1e-6 * sunRatio) {
      buildAtmoLut({ radius: sunRatio * state.shape.height, height: state.shape.height }, state.sunLut)
    }
  }
  betaR(p, state.tauR)
  betaM(p, state.tauM)
  const rayScale = RAYLEIGH_ZENITH_LENGTH * clampedD
  const mieScale = MIE_ZENITH_LENGTH * clampedD
  for (let i = 0; i < 3; i++) { state.tauR[i] *= rayScale; state.tauM[i] *= mieScale }
  state.g = clamp(p.mieDirectionalG, 0, 0.9999)
  state.steps = clampedSteps
  state.air = clamp(atmo, 0, 1)
  state.sunScale = atmoSunScale(state, p)
  if (cached) {
    cached.radius = radius; cached.height = clampedH; cached.density = clampedD; cached.steps = clampedSteps; cached.sunPath = clampedSunPath
    cached.rayleigh = p.rayleigh; cached.turbidity = p.turbidity
    cached.mieCoefficient = p.mieCoefficient; cached.mieDirectionalG = p.mieDirectionalG
    cached.atmosphere = atmo; cached.r0 = rc[0]; cached.r1 = rc[1]; cached.r2 = rc[2]
  } else {
    atmoStateCache.set(state, {
      radius, height: clampedH, density: clampedD, steps: clampedSteps, sunPath: clampedSunPath,
      rayleigh: p.rayleigh, turbidity: p.turbidity,
      mieCoefficient: p.mieCoefficient, mieDirectionalG: p.mieDirectionalG,
      atmosphere: atmo, r0: rc[0], r1: rc[1], r2: rc[2],
    })
  }
  return state
}

export interface AtmoRay {
  /** In-scattered sunlight before the power and the scale, per channel. */
  light: RGB
  /** What the air lets through along the ray, per channel. */
  through: RGB
  /** Rayleigh air crossed, in zenith columns: 1 looking straight up from the ground. */
  column: number
  /** The ray ends on the planet. */
  ground: boolean
}
export const createAtmoRay = (): AtmoRay => ({ light: [0, 0, 0], through: [1, 1, 1], column: 0, ground: false })

/**
 * One sky ray from `altitude` metres above the sphere toward the unit direction `dir`:
 * Rayleigh and Mie single scattering, the same steps the shader takes.
 */
export function atmoMarch(dir: Vec3, sun: Vec3, altitude: number, a: AtmoState, out: AtmoRay = createAtmoRay(), groundRadius = a.shape.radius): AtmoRay {
  const R = a.shape.radius, H = a.shape.height, top = R + H, Rg = groundRadius
  const hr = H * RAYLEIGH_SCALE_SHARE, hm = H * MIE_SCALE_SHARE
  const h0 = Math.max(altitude, ATMO_MIN_ALTITUDE), rc = R + h0
  const mu = dir[1], s = Math.sqrt(dir[0] * dir[0] + dir[2] * dir[2])
  out.light[0] = out.light[1] = out.light[2] = 0
  out.through[0] = out.through[1] = out.through[2] = 1
  out.column = 0
  // Products, not differences of squares: exact where a ray grazes a large sphere.
  const discGround = (Rg - rc * s) * (Rg + rc * s)
  out.ground = mu < 0 && discGround > 0
  const discTop = (top - rc * s) * (top + rc * s)
  if (!(discTop > 0)) return out
  const b = rc * mu, rootTop = Math.sqrt(discTop)
  const t0 = Math.max(0, -b - rootTop)
  let t1 = -b + rootTop
  if (out.ground) t1 = Math.min(t1, -b - Math.sqrt(discGround))
  if (!(t1 > t0)) return out
  const cosTheta = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2]
  const c = cosTheta * 0.5 + 0.5
  const rPhase = THREE_OVER_SIXTEENPI * (1 + c * c)
  const g2 = a.g * a.g
  const mDen = Math.max(1e-6, 1 - 2 * a.g * cosTheta + g2)
  const mPhase = ONE_OVER_FOURPI * (1 - g2) / (mDen * Math.sqrt(mDen))
  const n = a.steps, ds = (t1 - t0) / n
  const invHr = 1 / hr, invHm = 1 / hm, invH = 1 / H
  const dsOverHr = ds * invHr, dsOverHm = ds * invHm
  const rc2 = rc * rc, b2 = 2 * b, rcSunY = rc * sun[1]
  const tauR0 = a.tauR[0], tauR1 = a.tauR[1], tauR2 = a.tauR[2]
  // Martian dust (marsSky.ts) dims every colour alike: its own extinction. Off, the shipped Mie's.
  const dExt = a.dust && a.dust.on > 0 ? a.dust.ext : null
  const tauM0 = a.tauM[0] * (dExt ? dExt[0] : 1), tauM1 = a.tauM[1] * (dExt ? dExt[1] : 1), tauM2 = a.tauM[2] * (dExt ? dExt[2] : 1)
  const tauRP0 = tauR0 * rPhase, tauRP1 = tauR1 * rPhase, tauRP2 = tauR2 * rPhase
  let tauMP0 = tauM0 * mPhase, tauMP1 = tauM1 * mPhase, tauMP2 = tauM2 * mPhase
  const dust = a.dust
  if (dust && dust.on > 0) {
    // Martian dust (marsSky.ts): a broad warm lobe and a narrow blue forward one; extinction is unchanged.
    const fg = dust.forwardG, fg2 = fg * fg
    const fDen = Math.max(1e-6, 1 - 2 * fg * cosTheta + fg2)
    const fPhase = ONE_OVER_FOURPI * (1 - fg2) / (fDen * Math.sqrt(fDen))
    const bg = dust.broadG, bg2 = bg * bg
    const bDen = Math.max(1e-6, 1 - 2 * bg * cosTheta + bg2)
    const bPhase = ONE_OVER_FOURPI * (1 - bg2) / (bDen * Math.sqrt(bDen))
    tauMP0 = a.tauM[0] * (dust.broad[0] * bPhase + dust.forward[0] * fPhase)
    tauMP1 = a.tauM[1] * (dust.broad[1] * bPhase + dust.forward[1] * fPhase)
    tauMP2 = a.tauM[2] * (dust.broad[2] * bPhase + dust.forward[2] * fPhase)
  }
  const exactMieQuartic = RAYLEIGH_SCALE_SHARE === MIE_SCALE_SHARE * 4
  const local = a.local > 0
  const spread = local ? a.lightSpread ?? terminatorLive.lightSpread : 1
  // Issue 649 (sky.atmoSunPath): sun optical path from Earth-like sunLut while view ray and terminator stay small-planet.
  const useSunPath = a.sunPath > 0 && a.sunLut.ratio > 0
  const pin = useSunPath ? sunPathPin(h0, a.shape, a.sunPath) : 0
  const sunAltScale = 1 - SUN_PATH_ALT_COMPRESS * pin
  const sunLut = useSunPath ? a.sunLut : a.lut
  const avgTauR = (tauR0 + tauR1 + tauR2) * (1 / 3)
  const avgTauM = (tauM0 + tauM1 + tauM2) * (1 / 3)
  const blueSky = Math.max(0, tauR2 - tauR0) / Math.max(tauR2, 1e-6)
  let colR = 0, colM = 0
  let light0 = 0, light1 = 0, light2 = 0
  for (let i = 0; i < n; i++) {
    const t = t0 + (i + 0.5) * ds
    const q = t * (t + b2)
    const pr = Math.sqrt(rc2 + q)
    const h = Math.max(0, h0 + q / (pr + rc))
    const eR = Math.exp(-h * invHr)
    const dR = eR * dsOverHr
    const eR2 = eR * eR
    const dM = (exactMieQuartic ? eR2 * eR2 : Math.exp(-h * invHm)) * dsOverHm
    const sunCos = (rcSunY + t * cosTheta) / pr
    const pathCos = pin > 0 ? sunCos + (sun[1] - sunCos) * pin : sunCos
    const toSun = sampleAtmoLut(sunLut, h * invH * sunAltScale, pathCos, _lut)
    const midR = colR + 0.5 * dR + toSun[0], midM = colM + 0.5 * dM + toSun[1]
    // Issue 640: the step's light from the spread geometry (terminatorLive.lightSpread).
    let lit = local ? localSunlight(spread < 0.9999 ? spreadSunHeight(dir[0] * t / pr, (rc + dir[1] * t) / pr, dir[2] * t / pr, sun, spread) : sunCos) : 1
    let ozG = 0
    if (pin > 0 && lit > 0 && toSun[0] > SUN_PATH_MS_START) {
      const exR = toSun[0] - SUN_PATH_MS_START
      const exM = Math.max(0, toSun[1] - SUN_PATH_MS_START)
      lit *= Math.exp(Math.min((exR * avgTauR + exM * avgTauM) * SUN_PATH_MS_GAIN, SUN_PATH_MS_CAP) * pin)
      ozG = exR * SUN_PATH_OZONE_G * blueSky * pin
    }
    light0 += (tauRP0 * dR + tauMP0 * dM) * Math.exp(-(tauR0 * midR + tauM0 * midM)) * lit
    light1 += (tauRP1 * dR + tauMP1 * dM) * Math.exp(-(tauR1 * midR + tauM1 * midM + ozG)) * lit
    light2 += (tauRP2 * dR + tauMP2 * dM) * Math.exp(-(tauR2 * midR + tauM2 * midM)) * lit
    colR += dR; colM += dM
  }
  // Issue 654 (sky.duskSkyLift): the dusk and dawn lift away from the sun, as the shader's march takes it.
  const lift = 1 + (a.duskLift ?? terminatorLive.duskLift) * duskLiftAway(cosTheta)
  out.light[0] = light0 * lift; out.light[1] = light1 * lift; out.light[2] = light2 * lift
  out.through[0] = Math.exp(-(tauR0 * colR + tauM0 * colM))
  out.through[1] = Math.exp(-(tauR1 * colR + tauM1 * colM))
  out.through[2] = Math.exp(-(tauR2 * colR + tauM2 * colM))
  out.column = colR
  return out
}
const _lut: [number, number] = [0, 0]

/**
 * The sine of the sun's height above the planet's edge as seen from `altitude`. Within the
 * dense air (up to one Rayleigh scale height) it is the sun's own height, so day ends in the
 * sky when it ends on the ground, on a hilltop as on the shore: the edge of a 770 m planet is
 * already 14 degrees below level from 23 m up, and a sky lit that long over a dark hill read
 * as a fault. The edge's dip comes in over the next two scale heights.
 */
function sunAboveLimb(sunY: number, shape: AtmoShape, altitude: number): number {
  const clamped = clamp(sunY, -1, 1)
  const scale = shape.height * RAYLEIGH_SCALE_SHARE
  if (altitude <= scale) return clamped
  const dip = horizonDip(shape.radius, altitude) * smoothstep(scale, 3 * scale, altitude)
  return Math.sin(Math.min(Math.PI / 2, Math.asin(clamped) + dip))
}

/**
 * How fast the sky's sunlight fades as the sun nears Preetham's cutoff, radians. Preetham's own
 * 1.5 dims the sun to a seventh six degrees up and relies on its horizon, 37 air masses deep,
 * to stay bright; a small planet's horizon is 3 deep, and its air already dims a low sun by
 * the column it crosses.
 */
export const ATMO_SUN_STEEPNESS = 0.35
/**
 * How far a low sun's scattered light leans to the planet's glow tint (skyMath.glowTint,
 * squared), along a sight line 2.5 zenith columns deep or more. Three air masses redden a sun
 * far less than Earth's thirty-seven; this is the rest of a sunset's colour, as grading.
 */
export const ATMO_DUSK_WARMTH = 1
export const ATMO_DUSK_COLUMN = 2.5
/**
 * Deep air glows pale. Light scattered more than once fills a long sight line and whitens it,
 * and single scattering leaves that out: the low sky of a small planet came out a third as
 * bright as the flat-world sky's and more saturated. A sight line's scattered light is
 * multiplied up to ATMO_DEEP_GAIN and drawn ATMO_DEEP_PALE of the way to grey as the air it
 * crosses goes from 1 zenith column to ATMO_DEEP_COLUMN. The zenith from the ground is untouched,
 * and a low sun's sky keeps its colour: the paling fades out with the low sun grade.
 */
export const ATMO_DEEP_GAIN = 2.4
export const ATMO_DEEP_PALE = 0.3
export const ATMO_DEEP_COLUMN = 3

/**
 * The sun's strength for the whole sky, 1 at noon and 0 at Preetham's cutoff just below the
 * horizon, with the sun counted as up from high above until it meets the planet's edge as
 * seen from `altitude`. On the ground the sky goes dark when it always has.
 */
const INV_ATMO_SUN_STEEPNESS = 1 / ATMO_SUN_STEEPNESS
const INV_ATMO_DUSK_COLUMN = 1 / ATMO_DUSK_COLUMN
const ATMO_SUN_ZENITH = Math.max(0, 1 - Math.exp(-CUTOFF_ANGLE * INV_ATMO_SUN_STEEPNESS))
const INV_ATMO_SUN_ZENITH = 1 / ATMO_SUN_ZENITH
/** Issue 640: localSunlight's constants, for the sky march's spread step sun on the GPU. */
export const LOCAL_SUN = { invSteepness: INV_ATMO_SUN_STEEPNESS, invZenith: INV_ATMO_SUN_ZENITH }
let _sunL_y = NaN, _sunL_r = NaN, _sunL_h = NaN, _sunL_alt = NaN, _sunL_val = 0
export function atmoSunlight(sunY: number, shape: AtmoShape, altitude: number): number {
  if (sunY === _sunL_y && shape.radius === _sunL_r && shape.height === _sunL_h && altitude === _sunL_alt) return _sunL_val
  const y = sunAboveLimb(sunY, shape, altitude)
  _sunL_y = sunY; _sunL_r = shape.radius; _sunL_h = shape.height; _sunL_alt = altitude
  return (_sunL_val = Math.max(0, 1 - Math.exp(-(CUTOFF_ANGLE - Math.acos(clamp(y, -1, 1))) * INV_ATMO_SUN_STEEPNESS)) * INV_ATMO_SUN_ZENITH)
}

/**
 * The sun's strength over ground where the cosine of its zenith angle is `sunCos`: atmoSunlight
 * without the camera's altitude, for sky.orbitalTerminator. 1 at noon, 0 at Preetham's cutoff.
 */
export function localSunlight(sunCos: number): number {
  return Math.max(0, 1 - Math.exp(-(CUTOFF_ANGLE - Math.acos(clamp(sunCos, -1, 1))) * INV_ATMO_SUN_STEEPNESS)) * INV_ATMO_SUN_ZENITH
}

/** Preetham's sun intensity for the sun's disc, lit from high above until it meets the planet's edge. */
export function atmoDiscE(sunY: number, shape: AtmoShape, altitude: number): number {
  return sunE(sunAboveLimb(sunY, shape, altitude))
}

/** Where the brightness is matched: the zenith, under a sun 60 degrees up (too high for the low sun grade). */
const MATCH_SUN: Vec3 = [0.5, Math.sqrt(0.75), 0]
const MATCH_DIR: Vec3 = [0, 1, 0]

/**
 * The scale that gives this planet's zenith the luminance Preetham gave it, from the ground
 * under a 60 degree sun. 0 for a world with no air.
 */
export function atmoSunScale(a: AtmoState, p: SkyParams): number {
  const ray = atmoMarch(MATCH_DIR, MATCH_SUN, 0, a, _ray)
  // Straight up from the ground every step has the camera's own sun, so the two agree.
  const sunlight = a.local > 0 ? 1 : atmoSunlight(MATCH_SUN[1], a.shape, 0)
  for (let i = 0; i < 3; i++) {
    const v = Math.max(0, ray.light[i] * sunlight)
    _rgb[i] = ATMO_POWER === 1.5 ? v * Math.sqrt(v) : Math.pow(v, ATMO_POWER)
  }
  const mine = luminance(_rgb)
  if (!(mine > BETA_EPSILON)) return 0
  skyRadianceBase(MATCH_DIR, MATCH_SUN, p, _ref)
  // Preetham's constant terms (its floor and its 0.1 Fex) are not scattered sunlight.
  for (let i = 0; i < 3; i++) _ref[i] = Math.max(0, _ref[i] - SKY_FLOOR[i] - 0.1 * SKY_SCALE * ray.through[i])
  return luminance(_ref) / mine
}
const _ray = createAtmoRay()
const _rgb: RGB = [0, 0, 0]
const _ref: RGB = [0, 0, 0]

/**
 * The planetary sky's scattered light toward `dir` with the low sun grade: what skyRadianceBase
 * is to Preetham. Returns the ray too when `ray` is given.
 */
/**
 * The tint a low sun's deep sight lines lean to (ATMO_DUSK_WARMTH): the glow tint, as shipped,
 * except on Mars with sky.marsRealism, where it goes `duskShare` of the way to the dusky brown
 * grey of SkyParams.duskTint (marsSky.ts). Luminance 1.
 */
export function duskTint(p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  glowTint(p, out)
  const share = p.duskTint && Number(p.duskShare) > 0 ? Math.min(1, Number(p.duskShare)) : 0
  if (share === 0) return out
  const d = p.duskTint!, l = 1 / Math.max(luminance(d), 1e-9)
  for (let i = 0; i < 3; i++) out[i] += (d[i] * l - out[i]) * share
  const inv = 1 / Math.max(luminance(out), 1e-9)
  out[0] *= inv; out[1] *= inv; out[2] *= inv
  return out
}
const _dusk: RGB = [0, 0, 0]

export function planetarySkyBase(dir: Vec3, sun: Vec3, altitude: number, a: AtmoState, p: SkyParams, out: RGB = [0, 0, 0], ray: AtmoRay = _ray): RGB {
  atmoMarch(dir, sun, altitude, a, ray)
  const air = Math.min(1, ray.column) * a.air
  const sunlight = a.local > 0 ? 1 : atmoSunlight(sun[1], a.shape, altitude)
  const grade = lowSunGrade(sun[1])
  const tint = grade > 0 ? glowTint(p, _glow) : _glow
  const dusk = grade > 0 ? duskTint(p, _dusk) : _dusk
  const airFloorScale = 0.1 * SKY_SCALE * air
  if (sunlight > 0 && a.sunScale > 0) {
    const warm = grade * ATMO_DUSK_WARMTH * Math.min(1, ray.column * INV_ATMO_DUSK_COLUMN)
    const v0 = Math.max(0, ray.light[0] * sunlight)
    const v1 = Math.max(0, ray.light[1] * sunlight)
    const v2 = Math.max(0, ray.light[2] * sunlight)
    const p0 = ATMO_POWER === 1.5 ? v0 * Math.sqrt(v0) : Math.pow(v0, ATMO_POWER)
    const p1 = ATMO_POWER === 1.5 ? v1 * Math.sqrt(v1) : Math.pow(v1, ATMO_POWER)
    const p2 = ATMO_POWER === 1.5 ? v2 * Math.sqrt(v2) : Math.pow(v2, ATMO_POWER)
    const d = a.daylight
    const lift = d ? upperDaylightLift(altitude, a.shape.height, d.strength, d.from, d.to) : 0
    const scale = a.sunScale * upperDaylightGain(ray.column, lift)
    out[0] = scale * p0 * (grade > 0 ? 1 + (dusk[0] * dusk[0] - 1) * warm : 1)
    out[1] = scale * p1 * (grade > 0 ? 1 + (dusk[1] * dusk[1] - 1) * warm : 1)
    out[2] = scale * p2 * (grade > 0 ? 1 + (dusk[2] * dusk[2] - 1) * warm : 1)
    const deep = smoothstep(1, ATMO_DEEP_COLUMN, ray.column), grey = luminance(out)
    const paleK = ATMO_DEEP_PALE * deep * (1 - grade)
    const gainK = 1 + (ATMO_DEEP_GAIN - 1) * deep
    out[0] = (out[0] + (grey - out[0]) * paleK) * gainK + airFloorScale * ray.through[0] + SKY_FLOOR[0] * air
    out[1] = (out[1] + (grey - out[1]) * paleK) * gainK + airFloorScale * ray.through[1] + SKY_FLOOR[1] * air
    out[2] = (out[2] + (grey - out[2]) * paleK) * gainK + airFloorScale * ray.through[2] + SKY_FLOOR[2] * air
  } else {
    out[0] = airFloorScale * ray.through[0] + SKY_FLOOR[0] * air
    out[1] = airFloorScale * ray.through[1] + SKY_FLOOR[1] * air
    out[2] = airFloorScale * ray.through[2] + SKY_FLOOR[2] * air
  }
  return grade > 0 ? gradeGlow(out, grade, tint) : out
}
const _glow: RGB = [0, 0, 0]

/** A sky direction's height above the planet's edge, 0 at the edge and 1 overhead (the shader's skyY). */
export function aboveLimb(dirY: number, limb: number): number {
  return (dirY + limb) / (1 + limb)
}

/**
 * The planetary sky's radiance toward `dir`, without the sun disc, stars, clouds or the
 * planet's own surface: what skyRadiance is to Preetham. Night and twilight keep their
 * colours and their shape, lowered to the planet's edge and thinned with the air crossed.
 * `own`: given the day's light by itself, and how much air the sight line crosses, 0 to 1.
 */
export function planetarySkyRadiance(dir: Vec3, sun: Vec3, altitude: number, a: AtmoState, p: SkyParams, out: RGB = [0, 0, 0], own?: { day: RGB; air: number }): RGB {
  const ray = _ray2
  planetarySkyBase(dir, sun, altitude, a, p, out, ray)
  const air = Math.min(1, ray.column) * a.air
  if (own) { own.day[0] = out[0]; own.day[1] = out[1]; own.day[2] = out[2]; own.air = air }
  const diffuse = diffuseSkyLevel(sun[1], p)
  const twAmt = twilightAmount(sun[1])
  if (diffuse === 0 && twAmt === 0) return out
  const y = aboveLimb(dir[1], limbSine(a.shape.radius, altitude))
  if (diffuse > 0) {
    const tint = nightTint(p, _tint)
    const nightScale = diffuse * (0.6 + 0.4 * (1 - clamp(y, 0, 1))) * air
    out[0] += nightScale * tint[0]; out[1] += nightScale * tint[1]; out[2] += nightScale * tint[2]
  }
  if (twAmt > 0) {
    const c = (dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2]) * 0.5 + 0.5
    const tw = twAmt * TWILIGHT_LEVEL * c * c * c * Math.exp(-Math.max(y, 0) * 6) * air
    if (tw > 0) {
      const twTint = twilightTint(p, _twTint)
      out[0] += tw * twTint[0]; out[1] += tw * twTint[1]; out[2] += tw * twTint[2]
    }
  }
  return out
}
const _ray2 = createAtmoRay()
const _zenith: RGB = [0, 0, 0]
const UP: Vec3 = [0, 1, 0]

/**
 * How lit the sky drawn straight overhead is now (issue 654), as a share of this planet's zenith seen
 * from the ground at noon: the CPU sky at the camera's `altitude` with the sun at `sun`, times `sunPow`
 * (the sun's strength to ATMO_POWER where the shader applies it outside the march, sky.orbitalTerminator
 * off), over the same sky from the ground with the sun overhead. It carries the upper-air hold, the
 * round-planet light and the dusk lift as the shaders draw them. 0 for an airless sky.
 */
export function zenithSkyShare(sun: Vec3, altitude: number, a: AtmoState, p: SkyParams, sunPow = 1): number {
  const now = luminance(planetarySkyRadiance(UP, sun, altitude, a, p, _zenith)) * sunPow
  const ref = luminance(planetarySkyRadiance(UP, UP, 2, a, p, _zenith))
  const share = ref > 0 ? now / ref : 0
  return Number.isFinite(share) ? Math.max(0, share) : 0
}

/**
 * The share of the day's stars that shows (issue 654): all of them while the sky drawn overhead is darker
 * than `from` of the ground's noon zenith (zenithSkyShare), none once it is lit past `to`, smooth between.
 * `from` and `to` are sky.upperDaylightStarsFrom and sky.upperDaylightStarsTo (issue 645), so the one
 * pair of sliders sets where stars come and go, with or without the hold.
 */
export function daylightStarShare(skyShare: number, from: number, to: number): number {
  const s = 1 - smoothstep(from, Math.max(to, from + 1e-6), skyShare)
  return Number.isFinite(s) ? s : 1
}
const _tint: RGB = [0, 0, 0]
const _twTint: RGB = [0, 0, 0]
