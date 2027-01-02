/**
 * World arch (#993): a coarse true copy of the world on the other side of the arch.
 *
 * The far view draws another world as it really is. This file makes the data for that picture
 * from the same terrain passes as the world itself, with its own `archWorldSettings`:
 * 129 samples a side and a finer grid around the arch, what stands on it
 * (`farStanding.ts`), the ground's colour from the world's own palette, its sea (water, lava,
 * ice or none) and level, and its sky, sun and air from the scattering model the sky is drawn
 * with (`sky/skyMath.ts`).
 *
 * Pure: no three.js, no DOM. It runs in `farWorldJob.ts` off the main thread, and as a
 * generator (`farWorldSteps`) that yields between the terrain passes and between bands of rows
 * where there is no worker. Every array in the result is transferable.
 */
import { tileSize } from '../../../shared/protocol'
import { wrapDelta } from '../../../shared/wrap'
import { skyDensity } from '../weather/planetWeather'
import type { PlanetRecipe } from '../planetRecipes'
import { ATMO_EYE_HEIGHT, ATMO_MIN_ALTITUDE, FLAT_WORLD_RADIUS, aboveLimb, limbSine, atmoMarch, createAtmoState, planetarySkyRadiance, updateAtmoState, type AtmoState } from '../sky/planetaryAtmo'
import { duskLiftAtSun, planetStarFrame, terminatorSpread } from '../sky/terminator'
import { MARS_DUSK_TINT, dustFill, dustFillTint, marsDayStars, marsDustOptics, marsInsideAir, marsSkyActive, marsSunScale, sunDiscShape, type DustOptics } from '../sky/marsSky'
import { skyOrbitalTerminator, skyTerminatorScale, skyTerminatorScaleFrom } from '../../../shared/previewParams'
import { skyMarsRealism, skyMarsDusk, skyMarsDustWarmth, skyMarsBlueNoon, skyMarsBlueLow, skyMarsBlueTightness, skyMarsDustSpread, skyMarsSunSize, skyMarsSunsetDepth } from '../../../shared/previewParams'
import { applyFireCosmicVault, FIRE_COSMIC_VAULT, fireCosmicState, fireStarsClear, volcanicSky } from '../weather/volcanicSky'
import { settingsForRecipe } from '../planetMap'
import { generateTerrain, passesForWorld, terrainPassRunner, type TerrainData, type TerrainPass } from '../terrain/generate'
import { cachedCavitySteps, sampleCavity, type CavityField } from '../terrain/cavity'
import { TREE_STRIDE } from '../terrain/forest'
import { lavaSurfaceAt } from '../terrain/lava'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../terrain/glacialFields'
import { paletteFor, SEA_ICE } from '../terrain/palettes'
import { fireGroundLook } from '../terrain/pbrTerrainPackRegistry'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import {
  BADLANDS_PROVINCE_COLORS, LOOK_BADLANDS, LOOK_KALRAITH,
  badlandsProvinces, type BadlandsProvinces,
} from '../terrain/regionalGeology'
import { KIND_VOLCANIC } from '../terrain/settings'
import { nightClouds, storminess } from '../weather/params'
import { waterReflection } from '../water/params'
import { volcanicSkyRegime } from '../../../shared/params'
import { terrainMarsRealism } from '../../../shared/previewParams'
import { marsRealismActive } from '../terrain/marsRegolith'
import { SKY_PRESETS } from '../sky/presets'
import { twilightOpticsWeight, twilightSky } from '../sky/twilightSky'
import { autoExposure, DEFAULT_LATITUDE, horizonColors, lowSunGrade, luminance, moonAmount, nightAmount, skyRadiance, solarCoordinates, SUMMER_DECLINATION, sunDirection, wrapHour, type RGB, type SkyParams, type Vec3 } from '../sky/skyMath'
import { archWorldRecipe, archWorldSea, archWorldSettings, asPlayed } from './archGround'
import { farHourOf, farLight, own, type FarLight } from './farLight'
import { sightLane } from './archForest'
import { addFarPlants } from './farPlants'
import { FarStandingBuilder, addFarBases, type FarStanding } from './farStanding'
import { finishRift } from '../riftTraffic/plan'
import { archGroundOf, archSiteSteps } from './archLayout'
import type { ArchDestination, ArchSite } from './contract'

/** Samples a side of the copy. The generator's lattice is fixed in metres, so this is the same ground, coarser. */
export const FAR_WORLD_CELLS = 129
/** Depth of sea, metres, that the depth map's byte range covers. */
export const FAR_DEPTH_SPAN = 48
/** Cells a side of the ground the hills' shade is swept over (farShade.ts): as many as the game's own (`weather/terrainShade.ts` SHADE_CELLS, which brings the renderer with it). */
export const FAR_SHADE_CELLS = 256
/** Sky table: azimuth steps round the horizon (the first is toward +x) and elevation rows. */
export const FAR_SKY_AZ = 48
export const FAR_SKY_EL = 14

/**
 * The finer ground around the arch reaches 432 m along each axis. Fire's narrow peaks fall
 * between 16 m samples well beyond the old 256 m edge. Sampling every 6 m keeps the peaks
 * in view without doubling the number of vertices along each side.
 */
export const FAR_FINE_SIDE = 145
export const FAR_FINE_CELL = 6
/** Metres at the ring's edge over which it eases onto the coarse ground. */
const FAR_FINE_EASE = 32

export interface FarFine {
  /** World (x, z) of the ring's middle sample. */
  cx: number
  cz: number
  /** Row major, z rows: heights[iz * FAR_FINE_SIDE + ix] at (cx + (ix - half) * cell, cz + (iz - half) * cell). */
  heights: Float32Array
  /** As `FarWorld.colors`, at each of the ring's own samples: a road is a road's width here, not a sample's. */
  colors: Uint8Array
  /** As `FarWorld.rocks`, at the ring's own samples. */
  rocks: Uint8Array
}

/** The game's stars as they stand over that world (`Environment.ts`, `galacticSky.ts`). */
export interface FarStars {
  /** Rows of the turn from the far world's axes to the stars' own frame, which goes round with the hour and the place. */
  frame: number[]
  /** How strongly they show, before the brightness of the sky in front of them: 0 by day under air. */
  gain: number
  /** A star's size in pixels and in its cell, its twinkle, and how clear the air is: 0 at the ground of a world with air, 1 without. */
  size: number
  radius: number
  twinkle: number
  clarity: number
  milkyWay: number
  boost: number
  /** Fire's stars by day: how much of them its weather leaves, and how far its vapour tints them. 0 and 0 elsewhere. */
  byDay: [number, number]
  /** What the air lets through, by the sky table's rows from the horizon up. */
  clear: Float32Array
}

export type FarLiquidKind = 'water' | 'lava' | 'ice' | 'none'

export interface FarWorld {
  recipe: string
  seed: number
  /** Which palette the ground is drawn with (`terrain.look`): the arch's stone is weathered by it too. */
  look: number
  /** Side of the wrapping tile in metres, samples a side, and metres between samples. */
  size: number
  resolution: number
  cell: number
  /** Row major, z rows, as TerrainData: heights[iz * resolution + ix] at (-size/2 + ix*cell, -size/2 + iz*cell). */
  heights: Float32Array
  /**
   * Ground colour per sample, unlit, sRGB bytes. Alpha is dryness: 255 ground, 0 a lake, river or
   * pool (drawn glossy, or glowing where the world's inland liquid is lava).
   */
  colors: Uint8Array
  /**
   * What the ground's shader needs to draw bare rock as the game does, bytes per sample: how much of
   * it is basalt, on Fire how far it lies in a hollow (terrain/cavity.ts, -1 to 1 over the byte), and how
   * much of the rock is covered, by snow, a road, a shore or trees: on Fire by a road alone. The fourth is spare.
   */
  rocks: Uint8Array
  /** The world's own ground at the middle of each of FAR_SHADE_CELLS cells a side, as `sampleShadeGround` takes it: what its hills' shade is swept over. */
  shade: Float32Array
  /** Depth of the sea over each sample, 0 at or above the shore to 255 at FAR_DEPTH_SPAN metres. */
  depth: Uint8Array
  lowest: number
  highest: number
  /** The sea. `level` is metres; `kind` is 'none' on a world with no sea. Colours are sRGB hex. `mirror`: how much of its sky that world's water gives back (`water.reflection`). */
  liquid: { kind: FarLiquidKind; level: number; deep: number; shallow: number; mirror: number }
  /** Lakes and rivers are lava on a volcanic world. */
  inlandLava: boolean
  /** The cliffs' two colours, the two of basalt, and the mineral in their seams or streaks (0: none), sRGB hex. */
  rock: { dark: number; light: number; basaltDark: number; basaltLight: number; accent: number }
  snow: { colour: number; line: number }
  sky: {
    /** Unit vector toward the sun, world axes (y up, -z north). */
    sun: Vec3
    dust: DustOptics
    disc: [number, number]
    sunsetDepth: number
    /** The light on the ground at this hour, the sun's or the night's, as the game lights its own. */
    light: FarLight
    /**
     * Sky radiance, linear, in the scattering model's own units (the game's sky before exposure):
     * FAR_SKY_EL rows from the horizon to the zenith (elevation = (row / (rows - 1))^2 * 90 degrees),
     * FAR_SKY_AZ columns.
     */
    dome: Float32Array
    limb: number
    vault: { x: number; y: number; weight: number }
    /** The same units: zenith, and the horizon toward and away from the sun and to its side. */
    zenith: RGB
    toward: RGB
    away: RGB
    side: RGB
    /** The colour distant ground fades to, toward the sun, away from it and to its side: the game's fog colours, capped as it caps them. */
    fog: {
      toward: RGB; away: RGB; side: RGB
      /** What it is for a sight line that rises well over level: the sky's own colour a third of the way up, beside the sun. */
      mid: RGB
    }
    /**
     * The exposure the game itself settles on in this world at this hour (`sky.exposure` times its
     * eye adaptation to this sky): what its renderer's tone mapping exposure would be there.
     */
    exposure: number
    /** Cloud cover, 0 to 1, from the recipe's weather. */
    clouds: number
    stars: FarStars
  }
  /**
   * Where this world's arch stands: the site the caller knows, or the one found by the search the
   * world itself uses (`archLayout.ts`) on the same ground.
   */
  site: ArchSite
  /** The finer ground round the far arch. */
  fine: FarFine
  /** What stands on this world, about the far arch: its space bases and its trees. */
  standing: FarStanding
  /** Where each plant in `standing` stands, x and z in turn, exactly as that world's own generator has it. A plant that is not here is not in the picture. */
  plants: Float32Array
  /** Milliseconds each stage took, for the report. */
  timings: Record<string, number>
}

type Rgb3 = [number, number, number]
const rgb = (hex: number): Rgb3 => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const smooth = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t) }
function mixInto(out: Rgb3, c: Rgb3, t: number): void {
  out[0] += (c[0] - out[0]) * t; out[1] += (c[1] - out[1]) * t; out[2] += (c[2] - out[2]) * t
}

const TREE = rgb(0x1d3a1a)
const LAVA_HOT = rgb(0xff7a1a)
const GLACIER = rgb(0xb8d3d7)
/** Fire's glass as a byte of sRGB (`fireGroundLook`). */
const GLASS = 255 * fireGroundLook.colour[3][0] ** (1 / 2.2)
/** How far from its middle a road shows on the finer ring, metres: its lane and its worn edge. */
const ROAD_SHOWN = ROAD_FLAT_HALF + 2

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/**
 * The recipe a destination names, as a world of it is made today (archGround.ts). A destination
 * room that someone has reshaped is not known here: this is the canonical world.
 */
export { archWorldRecipe as farRecipe } from './archGround'

const setting = (recipe: PlanetRecipe, p: { def: { id: string; default: number } }) => num(recipe, p.def.id, p.def.default)
function num(recipe: PlanetRecipe, id: string, fallback: number): number {
  const v = recipe.values[id]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** The recipe's scattering parameters. A value it does not set is the registry default, the Mars day preset. */
export function farSkyParams(recipe: PlanetRecipe): SkyParams {
  const d = SKY_PRESETS['Mars day']
  const mars = marsSkyActive(num(recipe, 'terrain.look', 2), setting(recipe, skyMarsRealism))
  return {
    rayleighColor: [num(recipe, 'sky.rayleighR', d['sky.rayleighR']), num(recipe, 'sky.rayleighG', d['sky.rayleighG']), num(recipe, 'sky.rayleighB', d['sky.rayleighB'])],
    rayleigh: num(recipe, 'sky.rayleigh', d['sky.rayleigh']),
    turbidity: num(recipe, 'sky.turbidity', d['sky.turbidity']),
    mieCoefficient: num(recipe, 'sky.mieCoefficient', d['sky.mieCoefficient']),
    mieDirectionalG: num(recipe, 'sky.mieDirectionalG', d['sky.mieDirectionalG']),
    nightBrightness: num(recipe, 'sky.nightBrightness', 1),
    atmosphere: Math.max(0, skyDensity(recipe.values['terrain.look'], num(recipe, 'world.atmosphere', 1))),
    blueSunset: num(recipe, 'sky.blueSunset', 0),
    ...(mars && { duskTint: MARS_DUSK_TINT, duskShare: setting(recipe, skyMarsDusk) }),
  }
}

/**
 * The radius the destination's planet is drawn with: the game's own rule (curve.ts `planetRadius`
 * and `curveRadius`, written out here so this file stays free of the renderer). The sphere whose
 * area is the tile's, R = size / (2 sqrt(pi)), over the world's roundness setting. Infinity: flat.
 */
export function farPlanetRadius(recipe: PlanetRecipe): number {
  const curve = num(recipe, 'world.curve', 0.75)
  const size = tileSize(settingsForRecipe(recipe).planetSize)
  return curve > 0 && size > 0 ? size / (2 * Math.sqrt(Math.PI)) / curve : Infinity
}

/**
 * How far under level the edge of a sea `overSea` metres below the eye is seen. `game`: on a true
 * sphere of the planet's radius. `drawn`: by the mapping the game's curve and the far view both
 * apply (a point d away along the ground goes to angle d / R on the sphere, the eye staying where
 * it is). Degrees. The two differ only where the mapping does from a sphere.
 */
export function farSeaDip(radius: number, overSea: number): { game: number; drawn: number } {
  if (!(overSea > 0) || !Number.isFinite(radius) || !(radius > 0)) return { game: 0, drawn: 0 }
  let highest = -Math.PI / 2
  for (let i = 1; i <= 2000; i++) {
    const t = (i / 2000) * Math.PI / 2
    highest = Math.max(highest, Math.atan2(radius * (Math.cos(t) - 1) - overSea, radius * Math.sin(t)))
  }
  return { game: Math.acos(radius / (radius + overSea)) * 180 / Math.PI, drawn: -highest * 180 / Math.PI }
}

/** When and where the far sky is seen: the hour of the destination's day, or the sun's own direction there if the caller knows it. */
export interface FarSkyAt {
  /** Camera height in the destination's atmosphere once the ring has a site. */
  eye?: number
  hour?: number | undefined
  /**
   * Toward the far world's sun (y up), as that world's own clock and the far arch's place on its
   * globe give it. The game's sun moves with both, so a recipe's opening hour is only a stand-in.
   */
  sun?: readonly [number, number, number] | undefined
  /**
   * Where on the far world the sky is seen from (x, z), when no sun is handed in: the far arch's
   * site. The game's hour and the sun's height both follow the observer's place on the globe
   * (`solarCoordinates`), so the recipe's hour is shifted and tilted as the game would there.
   */
  place?: readonly [number, number] | undefined
  /** The frame has no colour grade, as at the lowest quality level. */
  plain?: boolean | undefined
}

/**
 * The sun as the game finds it for an observer (Environment.ts): the planet's hour moved on by the
 * observer's longitude, at the observer's latitude, in the mild summer every world has with seasons off (#1335). Without a place: the planet's hour at the recipe's tilt.
 * `east`: how far that hour is ahead of the planet's own.
 */
function sunAt(recipe: PlanetRecipe, hour: number, place: readonly [number, number] | undefined): { sun: Vec3; hour: number; latitude: number; east: number } {
  const tilt = num(recipe, 'sun.tilt', DEFAULT_LATITUDE), azimuth = num(recipe, 'sun.azimuth', 0)
  if (!place) return { sun: sunDirection(hour, tilt, azimuth, [0, 0, 0], SUMMER_DECLINATION), hour, latitude: tilt, east: 0 }
  const observer = { longitude: 0, latitude: 0 }
  solarCoordinates(place[0], place[1], tileSize(settingsForRecipe(recipe).planetSize), num(recipe, 'sun.spatialScale', 1), tilt, observer)
  const east = observer.longitude * 12 / Math.PI, local = wrapHour(hour + east), latitude = observer.latitude * 180 / Math.PI
  return { sun: sunDirection(local, latitude, azimuth, [0, 0, 0], SUMMER_DECLINATION), hour: local, latitude, east }
}

/** How that world's sky is turned under a sun, seen from a place on it: the stars of `farSky` alone, cheap enough to ask for every few frames. */
export function farStarFrame(recipe: PlanetRecipe, sun: readonly [number, number, number], place?: readonly [number, number]): number[] {
  const { latitude, east } = sunAt(recipe, 0, place)
  return starsTurned(recipe, farHourOf([sun[0], sun[1], sun[2]], num(recipe, 'sun.azimuth', 0), latitude) - east)
}
const starsTurned = (recipe: PlanetRecipe, planetHour: number): number[] => planetStarFrame(wrapHour(planetHour), num(recipe, 'sun.tilt', DEFAULT_LATITUDE), num(recipe, 'sun.azimuth', 0))

/** The stars at the planet's own hour, by the sums the game's sky takes them from (`Environment.ts`). `clear`: what the air lets through, by row. */
function starsAt(recipe: PlanetRecipe, sun: Vec3, planetHour: number, clear: Float32Array, visible: number, exposure: number, fire: { lift: number; weight: number } | null): FarStars {
  const air = clamp01(skyDensity(recipe.values['terrain.look'], num(recipe, 'world.atmosphere', 1))), night = nightAmount(sun[1])
  const byDay = own('sky.milkyWayByDay', 0.1), shown = own('sky.orbitalStars', 1) > 0 ? num(recipe, 'sky.stars', 1) : 0
  // Over Fire's thin dark sky they are out by day as well, but for the ash of its weather.
  const open = fire ? fire.lift * fire.weight : 0, left = visible * (fire ? fireStarsClear(setting(recipe, storminess)) : 1), band = own('sky.milkyWay', 0.4)
  return {
    frame: starsTurned(recipe, planetHour),
    // Without air they are out by day too.
    gain: Math.max(shown * Math.max(night, smooth(0.5, 1, 1 - air)) * left, shown * FIRE_COSMIC_VAULT.starDay * open),
    size: num(recipe, 'sky.starSize', 1.8), radius: 0.24 - 0.12 * air, twinkle: num(recipe, 'sky.starTwinkle', 0.25) * air, clarity: 1 - air,
    milkyWay: Math.max(band * (byDay + (1 - byDay) * night) * left, band * Math.min(FIRE_COSMIC_VAULT.bandMost, FIRE_COSMIC_VAULT.bandDay / Math.max(0.22, exposure)) * open),
    boost: own('sky.orbitalStarBoost', 2.2) * (fire ? FIRE_COSMIC_VAULT.starBoost : 1), clear,
    byDay: fire ? [fire.lift, fire.lift * smooth(-0.05, 0.25, sun[1])] : [0, 0],
  }
}

/** One atmosphere table, refilled per call. Ray steps as at the default quality, and the sunrise air path at its default. */
const ATMO = { ...createAtmoState(), duskLift: 0, lightSpread: 1 }
const ATMO_STEPS = 8, ATMO_SUN_PATH = 1

/** The low sun's share in the eye's adaptation: the game's own number (`Environment.ts`). */
const SUNWARD_ADAPT = 0.1

/** The elevation, radians, of a sky table row. Rows crowd the horizon, where the colour changes fastest. */
export function farSkyElevation(row: number): number {
  const t = row / (FAR_SKY_EL - 1)
  return t * t * Math.PI / 2
}

/** The sine of the height `fog.mid` is read at (`Environment.ts` HORIZONTAL_MID). */
const MID_RISE = 0.35

/** A world's shell of air, for its sky and for the haze over its land (farAir.ts), or null where it has none. One table, brought up to date at each call. */
export function farAtmo(recipe: PlanetRecipe, p: SkyParams = farSkyParams(recipe)): AtmoState | null {
  if (!(p.atmosphere! > 0.01 && num(recipe, 'sky.planetaryAtmo', 1) > 0)) return null
  // Each stretch of the air has the sun over its own ground, as in the game: behind a low sun the sky is darker for it, and
  // toward it lighter. Its own place on the round planet too: the live one is the near world's.
  const height = num(recipe, 'sky.atmoHeight', 720)
  ATMO.local = setting(recipe, skyOrbitalTerminator) > 0 ? 1 : 0
  ATMO.lightSpread = 1 / terminatorSpread(setting(recipe, skyTerminatorScale), setting(recipe, skyTerminatorScaleFrom), ATMO_EYE_HEIGHT, height)
  return updateAtmoState(ATMO, p, Math.min(farPlanetRadius(recipe), FLAT_WORLD_RADIUS), height, num(recipe, 'sky.atmoDensity', 1), ATMO_STEPS, ATMO_SUN_PATH)
}

/** Run steps to their end with nothing in between, for a caller with the time. */
export function inOneGo<T>(steps: Generator<unknown, T, void>): T {
  for (;;) { const r = steps.next(); if (r.done) return r.value }
}

/**
 * The sky and sun of a recipe at an hour of its day (`hour` absent: the hour the recipe opens
 * at, or the sun direction handed in). A few hundred marched sight lines: in play they are spread
 * over frames (`farSkySteps`).
 */
export function farSky(recipe: PlanetRecipe, at?: number | FarSkyAt): { sky: FarWorld['sky'] } { return inOneGo(farSkySteps(recipe, at)) }

/** Rows of the sky's table marched in one step. */
export const FAR_SKY_STEP_ROWS = 8

/** `farSky` in steps, its table written into `dome`: `FAR_SKY_STEP_ROWS` rows at most in each. */
export function* farSkySteps(recipe: PlanetRecipe, at?: number | FarSkyAt, dome: Float32Array = new Float32Array(FAR_SKY_AZ * FAR_SKY_EL * 3)): Generator<void, { sky: FarWorld['sky'] }, void> {
  const when: FarSkyAt = typeof at === 'number' ? { hour: at } : at ?? {}
  const p = farSkyParams(recipe)
  const given = when.sun, givenLength = given ? Math.hypot(given[0], given[1], given[2]) : 0
  const known = given && givenLength > 1e-6 ? given : null, from = sunAt(recipe, when.hour ?? num(recipe, 'sun.timeOfDay', 16.5), when.place)
  const sun: Vec3 = known ? [known[0] / givenLength, known[1] / givenLength, known[2] / givenLength] : from.sun
  const h = horizonColors(sun, p)
  // The sky a player sees is the planetary atmosphere's (sky.planetaryAtmo, on by default): the
  // same scattering marched through the round planet's shell of air.
  let seen: typeof skyRadiance = skyRadiance
  const clear = new Float32Array(FAR_SKY_EL).fill(1)
  // The two faces share the air tables between steps. Keep this sun's dusk lift with its sky.
  const air = farAtmo(recipe, p)
  const duskLift = num(recipe, 'sky.orbitalTerminator', 1) > 0 ? duskLiftAtSun(own('sky.duskSkyLift', 4), sun[1]) : 0
  // Each face owns its dust optics. The shared atmosphere can be reused between rows.
  const dust = marsDustOptics(!!p.duskTint, sun[1], {
    warmth: setting(recipe, skyMarsDustWarmth), blueNoon: setting(recipe, skyMarsBlueNoon),
    blueLow: setting(recipe, skyMarsBlueLow), tightness: setting(recipe, skyMarsBlueTightness), spread: setting(recipe, skyMarsDustSpread),
  })
  const atmo = air && { ...air, duskLift, dust }
  /** Between steps another world's sky may have been worked out: bring the one table of air back to this one's. */
  function* rest(): Generator<void, void, void> { yield; if (atmo) farAtmo(recipe, p) }
  const eye = when.place ? Math.max(ATMO_MIN_ALTITUDE, when.eye ?? ATMO_EYE_HEIGHT) : ATMO_EYE_HEIGHT
  const limb = atmo ? limbSine(atmo.shape.radius, eye) : 0
  const marsStars = 1 - (1 - marsDayStars(!!p.duskTint, sun[1])) * marsInsideAir(eye, atmo?.shape.height ?? 720)
  if (atmo) {
    seen = (dir, sunDir, params, out) => planetarySkyRadiance(dir, sunDir, eye, atmo, params, out)
    for (let j = 0; j < FAR_SKY_EL; j++) {
      const el = Math.max(farSkyElevation(j), 0.02)
      clear[j] = clamp01(luminance(atmoMarch([Math.cos(el), Math.sin(el), 0], sun, eye, atmo).through))
    }
  }
  // Fire's vault colours the visible sky and fog, not the daylight meter (Environment).
  const look = Math.round(num(recipe, 'terrain.look', 0)), visible = clamp01(p.atmosphere!)
  const cosmic = { x: 0, y: 0, z: 0, w: 0, set(x: number, y: number, z: number, w: number) { this.x = x; this.y = y; this.z = z; this.w = w } }
  fireCosmicState(cosmic, look, setting(recipe, storminess), sun[1], visible)
  const weight = visible * (1 - smooth(0.72, 1.1, eye / Math.max(1, num(recipe, 'sky.atmoHeight', 720))))
  const vault = { x: cosmic.x, y: cosmic.y, weight }
  const tint = (c: RGB, y: number) => { if (cosmic.x > 0) applyFireCosmicVault(c, y, cosmic, sun[1], weight, c) }
  const hs = horizonColors(sun, p, undefined, seen)
  tint(hs.toward, 0); tint(hs.away, 0); tint(hs.side, 0)
  // The sky itself has the ozone's blue and the planet's shadow over it from a low sun to the end of twilight, on every world with
  // air (#1467). Over Fire they are taken from the sky its vault has not darkened, as the dome's shader takes them: a deep blue, no violet.
  const dusky = twilightOpticsWeight(sun[1]) > 0 && own('sky.atmoOptics', 1) > 0, day: RGB = [0, 0, 0], crossed = { day, air: 0 }, upper = { lo: FIRE_COSMIC_VAULT.upperLo, hi: FIRE_COSMIC_VAULT.upperHi }
  const drawn = (d: Vec3, c: RGB) => {
    if (!atmo || !(dusky || cosmic.x > 0)) { seen(d, sun, p, c); tint(c, aboveLimb(d[1], limb)); return }
    planetarySkyRadiance(d, sun, eye, atmo, p, c, crossed)
    const y = aboveLimb(d[1], limb), late = dusky ? twilightSky(c, [d[0], y, d[2]], sun, crossed.air) : c, share = cosmic.x * weight * smooth(upper.lo, upper.hi, y)
    const rest: RGB = [late[0] - day[0], late[1] - day[1], late[2] - day[2]]
    tint(day, y)
    for (let i = 0; i < 3; i++) c[i] = day[i] + rest[i] * (1 + (FIRE_COSMIC_VAULT.nightTint[i] - 1) * share)
  }
  const airless = !(p.atmosphere! > 0.01)
  const dir: Vec3 = [0, 0, 0], c: RGB = [0, 0, 0]
  for (let j = 0; j < FAR_SKY_EL; j++) {
    if (j % FAR_SKY_STEP_ROWS === 0) yield* rest()
    const el = Math.max(farSkyElevation(j), 0.02), ce = Math.cos(el)
    dir[1] = Math.sin(el)
    for (let i = 0; i < FAR_SKY_AZ; i++) {
      const az = (i / FAR_SKY_AZ) * Math.PI * 2
      dir[0] = Math.cos(az) * ce; dir[2] = Math.sin(az) * ce
      drawn(dir, c)
      const o = (j * FAR_SKY_AZ + i) * 3
      for (let ch = 0; ch < 3; ch++) dome[o + ch] = airless ? 0 : cap(c[ch], 64)
    }
  }
  yield* rest()
  const flat = Math.hypot(sun[0], sun[2]), across = Math.sqrt(1 - MID_RISE * MID_RISE), bx = flat > 1e-5 ? sun[0] / flat : 1, bz = flat > 1e-5 ? sun[2] / flat : 0
  const mid: RGB = [0, 0, 0]
  seen([-bz * across, MID_RISE, bx * across], sun, p, mid)
  tint(mid, MID_RISE)
  const held = (v: RGB): RGB => [cap(v[0], 50), cap(v[1], 50), cap(v[2], 50)], raw = (v: RGB): RGB => (airless ? [0, 0, 0] : held(v))
  const zenith = raw(h.zenith), toward = raw(h.toward), side = raw(h.side)
  // The game's eye adaptation, from the same sky: zenith and side horizon, with a share of the low sun's glow.
  const glow = lowSunGrade(sun[1]) * SUNWARD_ADAPT
  const metered: RGB = [0, 0, 0]
  for (let i = 0; i < 3; i++) metered[i] = (1 - glow) * (0.5 * zenith[i] + 0.5 * side[i]) + glow * toward[i]
  // Without air there is no sky to meter: the eye opens as the sun goes.
  const starlit = moonAmount(sun[1]) * (1 - clamp01(p.atmosphere!)) * num(recipe, 'sun.starlight', 0.38)
  const settled = num(recipe, 'sky.exposure', 0.3) * autoExposure(luminance(metered), num(recipe, 'sky.autoExposure', 0.8)) * (1 + 5 * starlit)
  const exposure = Number.isFinite(settled) && settled > 0 ? settled : 0.3
  // Without air none of this sky is seen, but the game still lights the ground with the little it holds. Under Mars' dust the ground has the dust's own hue from the sky, as bright as the meter reads it.
  const hue: RGB = [1, 1, 1], share = 1 - nightAmount(sun[1]), dusty = !!dust.on && !!atmo && share > 0
  if (dusty) dustFillTint(dust, lowSunGrade(sun[1]), hue)
  const under = (v: RGB): RGB => (dusty ? dustFill(v, hue, share, [0, 0, 0]) : v)
  const light = farLight(sun, p, { zenith: under(held(h.zenith)), mean: under(held(h.mean)), exposure, vault }, {
    kind: num(recipe, 'terrain.kind', 0), look, plain: when.plain === true, intensity: num(recipe, 'sun.intensity', 12), ambient: num(recipe, 'sun.ambient', 0.6),
    nightClouds: num(recipe, nightClouds.def.id, nightClouds.def.default),
    azimuth: num(recipe, 'sun.azimuth', 0), latitude: from.latitude, nightFill: num(recipe, 'sun.nightSkyFill', 0.38), fillSaturation: num(recipe, 'sky.fillSaturation', 1),
    // The seed tells only Obsidian's skies apart in their light, and no ring leads there.
    seed: 0, regime: setting(recipe, volcanicSkyRegime), storminess: setting(recipe, storminess), mars: marsRealismActive(look, setting(recipe, terrainMarsRealism)),
  })
  return {
    sky: {
      sun: [sun[0], sun[1], sun[2]], light, dome, limb, vault, zenith, toward, away: raw(h.away), side, dust,
      disc: sunDiscShape(marsSunScale(!!dust.on, setting(recipe, skyMarsSunSize))),
      sunsetDepth: dust.on ? setting(recipe, skyMarsSunsetDepth) : 0,
      fog: { toward: fogCap(raw(hs.toward)), away: fogCap(raw(hs.away)), side: fogCap(raw(hs.side)), mid: fogCap(raw(mid)) },
      exposure,
      // The seed and override choose which volcanic sky. All of them replace ordinary cloud.
      clouds: airless || dust.on || volcanicSky(look, 0, 0) ? 0 : clamp01(num(recipe, 'weather.cloudCoverage', 0.15)),
      stars: starsAt(recipe, sun, (known ? farHourOf(sun, num(recipe, 'sun.azimuth', 0), from.latitude) : from.hour) - from.east, clear, marsStars, exposure, cosmic.x > 0 ? { lift: cosmic.w, weight } : null),
    },
  }
}
/** The game caps a fog colour's brightest channel (Environment.ts FOG_MAX), so the glow round a low sun does not flood the ground. */
function fogCap(c: RGB): RGB {
  const m = Math.max(c[0], c[1], c[2])
  return m > 8 ? [c[0] * 8 / m, c[1] * 8 / m, c[2] * 8 / m] : c
}
const cap = (v: number, most: number): number => (Number.isFinite(v) ? Math.min(Math.max(v, 0), most) : 0)

/** Mark cells of a grid within `radius` metres of a point, wrapping, with a soft edge. */
function stamp(grid: Float32Array, n: number, size: number, x: number, z: number, radius: number): void {
  const cell = size / (n - 1), half = size / 2, last = n - 1
  const r = Math.ceil(radius / cell) + 2
  const cx = Math.round((x + half) / cell), cz = Math.round((z + half) / cell)
  for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
    const px = -half + (cx + dx) * cell - x, pz = -half + (cz + dz) * cell - z
    const v = smooth(0.3, 0.6, 0.5 + (radius - Math.sqrt(px * px + pz * pz)) / (2 * cell))
    if (v <= 0) continue
    const ix = (((cx + dx) % last) + last) % last, iz = (((cz + dz) % last) + last) % last
    const i = iz * n + ix
    if (v > grid[i]) grid[i] = v
  }
}

/**
 * A world's ground, one terrain pass to a step. generateTerrain runs its passes in one call: to
 * yield between them it is given one pass that only notes the settings the passes are meant to
 * see, and the world's own passes are run here, at the world's own 4 m cells.
 */
export function* terrainSteps(seed: number, settings: ReturnType<typeof settingsForRecipe>, timings: Record<string, number>): Generator<string, TerrainData, void> {
  let t = now()
  let generationDry = settings.dry
  const note: TerrainPass = { name: 'note', run: d => { generationDry = d.settings.dry } }
  const data: TerrainData = generateTerrain(seed, settings, { passes: [note] })
  data.settings.dry = generationDry
  timings.layout = now() - t
  yield 'layout'
  const runPass = terrainPassRunner(data)
  for (const pass of passesForWorld(data)) {
    t = now()
    runPass(pass)
    timings[pass.name] = now() - t
    yield pass.name
  }
  data.settings.dry = settings.dry
  // The lava pass replaces the layout. Finish it as generateTerrain does so water wraps at the seam.
  data.lava.size = data.size
  return data
}

/**
 * The far world in steps. Each `next()` does one terrain pass or one band of rows and yields a
 * label, so a caller with no worker can spend a frame's spare milliseconds on it; the last returns
 * the world. `hour` sets the destination's time of day (absent: the hour its recipe opens at).
 * `known` is the far arch's site where the caller has it, which spares the search for it.
 */
export function* farWorldSteps(dest: ArchDestination, hour?: number, resolution = FAR_WORLD_CELLS, known?: ArchSite): Generator<string, FarWorld, void> {
  const timings: Record<string, number> = {}
  let t = now()
  // The ground a player who enters that world stands on, not the bare recipe's (archGround.ts).
  const recipe = archWorldRecipe(dest)
  const settings = archWorldSettings(dest)
  // The ground is the world's own at its own spacing, and the copy is samples of it. A copy generated
  // at 16 m is another world in its details: its passes choose other places for a base, a road or a
  // pad, and level the ground there and not where the real one stands.
  const full = asPlayed(yield* terrainSteps(dest.seed, settings, timings))
  t = now()
  let site = known
  timings.site = 0
  if (!site) {
    const search = archSiteSteps(archGroundOf(full, archWorldSea(dest)), recipe.id, dest.seed)
    for (;;) {
      const step = search.next()
      timings.site += now() - t
      if (step.done) { site = step.value.site; break }
      yield 'site'
      t = now()
    }
  }
  yield 'site'

  t = now()
  if (recipe.id === 'ares') {
    full.worldArch = site
    finishRift(full, archWorldSea(dest).level)
    yield 'site'
  }
  const ground = { resolution: full.resolution, size: full.size, cell: full.cell, heights: full.heights }
  const data = {
    resolution, size: full.size, cell: full.size / (resolution - 1), layout: full.layout, lava: full.lava, trees: full.trees,
    heights: new Float32Array(resolution * resolution), volcanic: new Float32Array(resolution * resolution), roadDist: new Float32Array(resolution * resolution),
  }
  const every = (full.resolution - 1) / (resolution - 1)
  for (let iz = 0; iz < resolution; iz++) for (let ix = 0; ix < resolution; ix++) {
    const from = Math.round(iz * every) * full.resolution + Math.round(ix * every), i = iz * resolution + ix
    data.heights[i] = full.heights[from]; data.volcanic[i] = full.volcanic[from]; data.roadDist[i] = full.roadDist[from]
  }

  // The finer ring samples the full ground about the arch. At its edge it eases onto the
  // copy, so the two meet without a step.
  const fine: FarFine = { cx: site.pose.p[0], cz: site.pose.p[2], heights: new Float32Array(FAR_FINE_SIDE * FAR_FINE_SIDE), colors: new Uint8Array(FAR_FINE_SIDE * FAR_FINE_SIDE * 4), rocks: new Uint8Array(FAR_FINE_SIDE * FAR_FINE_SIDE * 4) }
  const fineHalf = (FAR_FINE_SIDE - 1) / 2, reach = fineHalf * FAR_FINE_CELL
  /** How much of the ring's own ground shows at a sample: all of it, down to none at the edge. */
  const own = (ix: number, iz: number): number => smooth(reach, reach - FAR_FINE_EASE, Math.max(Math.abs(ix - fineHalf), Math.abs(iz - fineHalf)) * FAR_FINE_CELL)
  for (let iz = 0; iz < FAR_FINE_SIDE; iz++) for (let ix = 0; ix < FAR_FINE_SIDE; ix++) {
    const x = fine.cx + (ix - fineHalf) * FAR_FINE_CELL, z = fine.cz + (iz - fineHalf) * FAR_FINE_CELL
    const low = farHeightAt(data, x, z)
    fine.heights[iz * FAR_FINE_SIDE + ix] = low + (farHeightAt(ground, x, z) - low) * own(ix, iz)
  }
  const shade = new Float32Array(FAR_SHADE_CELLS * FAR_SHADE_CELLS), stride = full.size / FAR_SHADE_CELLS, first = (stride - full.size) / 2
  for (let j = 0; j < FAR_SHADE_CELLS; j++) for (let i = 0; i < FAR_SHADE_CELLS; i++) shade[j * FAR_SHADE_CELLS + i] = farHeightAt(ground, first + i * stride, first + j * stride)
  timings.copy = now() - t
  yield 'copy'

  t = now()
  const things = new FarStandingBuilder()
  addFarBases(things, full.spaceBases ?? [], (x, z) => farHeightAt(ground, x, z), fine.cx, fine.cz, full.size)
  const bases = things.triangles
  // The ground as it is drawn: where the ring gives way to the copy it may lie lower than the real one, and a tree goes down with it.
  const drawn = (x: number, z: number): number => (Math.max(Math.abs(wrapDelta(fine.cx, x, full.size)), Math.abs(wrapDelta(fine.cz, z, full.size))) < reach - FAR_FINE_EASE ? farHeightAt(ground, x, z) : farHeightAt(data, x, z))
  const plants = addFarPlants(things, full, site, farPlanetRadius(recipe), drawn, sightLane(full, site, archWorldSea(dest)))
  const standing = things.finish(bases)
  timings.standing = now() - t
  yield 'standing'

  t = now()
  const n = data.resolution, size = data.size, half = size / 2, cell = data.cell, H = data.heights, last = n - 1
  const look = settings.look
  const pal = paletteFor(look)
  const glacial = recipe.id === 'ice' && look === LOOK_GLACIAL ? glacialFieldPhases(dest.seed) : null
  const groundPal = glacial ? paletteFor(7) : pal
  const lavaSea = recipe.values['world.seaKind'] === 0
  const frozen = !lavaSea && recipe.values['world.seaFrozen'] === true
  const dry = settings.dry > 0
  const seaLevel = num(recipe, 'world.lavaAltitude', 0)
  const inlandLava = settings.kind === KIND_VOLCANIC
  const snowLine = settings.snowLine < 2 ? data.layout.summitHeight * settings.snowLine : Infinity
  const isAlpine = look === 2
  const alpineBroaden = isAlpine && settings.snowLine < 1
  const effSnow = alpineBroaden ? snowLine * 0.62 : snowLine
  // Fire's ground is black glass all over, and its shader works the glass out as the game's does (FarView.ts). It is
  // told the hollows, where the fines collect, from the same bake of the same heights.
  let hollows: CavityField | null = null
  if (look === LOOK_KALRAITH) {
    const bake = cachedCavitySteps(full)
    for (;;) { const step = bake.next(); if (step.done) { hollows = step.value; break } yield 'hollows' }
  }
  const C = {
    gd: rgb(groundPal.groundDark), gl: rgb(groundPal.groundLight), rd: rgb(groundPal.rockDark), rl: rgb(groundPal.rockLight),
    ba: rgb(groundPal.darkRockA), bb: rgb(groundPal.darkRockB), shore: rgb(lavaSea ? 0x241715 : pal.shore), snow: rgb(pal.snow),
    road: rgb(pal.roadLight), deep: rgb(pal.seaDeep), shallow: rgb(pal.seaShallow),
    alkali: rgb(BADLANDS_PROVINCE_COLORS.alkaliFlat), basalt: rgb(BADLANDS_PROVINCE_COLORS.basaltDark), hoodoo: rgb(BADLANDS_PROVINCE_COLORS.hoodooOchre),
  }
  // Keep thin rivers visible between samples. A lake's radius only bounds its bowl:
  // the water has to stand above the height drawn here, even where the fine grid eases onto the coarse one.
  const still = { ...data.lava, rivers: [] }
  const wetAt = (x: number, z: number, h: number, river: number): number =>
    lavaSurfaceAt(still, x, z, -Infinity) > h ? 1 : river
  const riverMask = (side: number): Float32Array => {
    const mask = new Float32Array(side * side), between = size / (side - 1)
    for (const r of data.lava.rivers) for (const p of r.points) stamp(mask, side, size, p.x, p.z, Math.max(r.width * 0.5, between * 0.6))
    // stamp wraps onto the first row and column. Interpolation also reads their far edges.
    for (let i = 0; i < side - 1; i++) mask[i * side + side - 1] = mask[i * side]
    mask.copyWithin(side * (side - 1), 0, side)
    return mask
  }
  const rivers = riverMask(n), riversFull = riverMask(full.resolution), trees = new Float32Array(n * n)
  const coarseRiver = { resolution: n, size, cell, heights: rivers }
  const tr = data.trees
  for (let i = 0; i + TREE_STRIDE - 1 < tr.length; i += TREE_STRIDE) {
    const ix = Math.round((tr[i] + half) / cell), iz = Math.round((tr[i + 2] + half) / cell)
    if (ix >= 0 && iz >= 0 && ix < n && iz < n) trees[iz * n + ix] = Math.min(1, trees[iz * n + ix] + 0.34)
  }
  timings.masks = now() - t
  yield 'masks'

  t = now()
  const colors = new Uint8Array(n * n * 4), rocks = new Uint8Array(n * n * 4), depth = new Uint8Array(n * n)
  const col: Rgb3 = [0, 0, 0], rock: Rgb3 = [0, 0, 0]
  const prov: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 }
  /** The sample's basalt, how far it lies in a hollow on Fire and how much of its rock is covered, as `FarWorld.rocks`. */
  const laid = [0, 0, 0]
  const cover = (colour: Rgb3, amount: number): void => { mixInto(col, colour, amount); laid[2] = 1 - (1 - laid[2]) * (1 - clamp01(amount)) }
  /**
   * One sample's colour into `col`, what its rock is into `laid`, and its dryness back: the ground at world (wx, wz), `h` high,
   * on a slope of (gx, gz), with `vol` of volcanic rock, `wetHere` of open liquid and `leaf` of tree
   * cover on it, and a road whose middle is `road` metres off. A road shows out to `wide` metres
   * from its middle, `share` of its colour.
   */
  const colourAt = (wx: number, wz: number, h: number, gx: number, gz: number, vol: number, wetHere: number, leaf: number, road: number, wide: number, share: number): number => {
      const wet = (): number => {
        if (wetHere <= 0) return 1
        cover(inlandLava ? LAVA_HOT : frozen ? rgb(SEA_ICE.floe) : C.shallow, wetHere * (inlandLava ? 1 : 0.8))
        return 1 - wetHere
      }
      if (hollows) {
        // The shader has the glass's own colour: this one only meets the lava at a pool's edge.
        col[0] = col[1] = col[2] = GLASS
        laid[0] = laid[2] = 0
        laid[1] = sampleCavity(hollows, full.size, full.cell, wx, wz) * 0.5 + 0.5
        if (road < wide) laid[2] = clamp01(smooth(wide, wide * 0.25, road) * share)
        return wet()
      }
      const slope = 1 - 1 / Math.sqrt(gx * gx + gz * gz + 1)
      // A cheap stable variation, so flats are not one flat colour before the shader adds its grain.
      const v = 0.5 + 0.5 * Math.sin(wx * 0.011 + Math.sin(wz * 0.007) * 2.1) * Math.cos(wz * 0.013 + Math.sin(wx * 0.005) * 1.7)
      col[0] = C.gd[0]; col[1] = C.gd[1]; col[2] = C.gd[2]
      mixInto(col, C.gl, smooth(0.15, 0.85, v))
      const cliff = smooth(0.1, 0.34, slope)
      laid[0] = clamp01(vol); laid[1] = laid[2] = 0
      rock[0] = C.rd[0] + (C.rl[0] - C.rd[0]) * v; rock[1] = C.rd[1] + (C.rl[1] - C.rd[1]) * v; rock[2] = C.rd[2] + (C.rl[2] - C.rd[2]) * v
      mixInto(col, rock, cliff * 0.75)
      if (vol > 0) {
        rock[0] = C.ba[0] + (C.bb[0] - C.ba[0]) * v; rock[1] = C.ba[1] + (C.bb[1] - C.ba[1]) * v; rock[2] = C.ba[2] + (C.bb[2] - C.ba[2]) * v
        mixInto(col, rock, clamp01(vol * (0.45 + smooth(0.03, 0.2, slope) * 0.35)))
      }
      if (look === LOOK_BADLANDS) {
        badlandsProvinces(wx, wz, size, prov)
        if (prov.alkali > 0.02) mixInto(col, C.alkali, prov.alkali * (1 - cliff * 0.8) * 0.82)
        if (prov.basalt > 0.02) mixInto(col, C.basalt, clamp01(prov.basalt * (0.3 + 0.65 * Math.max(cliff, vol))))
        if (prov.hoodoo > 0.02) mixInto(col, C.hoodoo, clamp01(prov.hoodoo * (0.35 + 0.55 * cliff)))
      }
      if (glacial) cover(GLACIER, sampleGlacialField(wx, wz, size, glacial) * 0.9)
      if (!dry) cover(C.shore, smooth(8, 2, h - seaLevel) * 0.9)
      if (leaf > 0) cover(TREE, clamp01(leaf * 1.4) * 0.75)
      if (!glacial && h + v * 40 > effSnow) {
        const amt = smooth(effSnow, effSnow + (alpineBroaden ? 36 : 50), h + v * 40) * smooth(alpineBroaden ? 0.62 : 0.5, 0.2, slope)
        cover(C.snow, alpineBroaden ? clamp01(amt * 1.15) : amt)
      }
      if (road < wide) cover(C.road, smooth(wide, wide * 0.25, road) * share)
      return wet()
  }
  let lowest = Infinity, highest = -Infinity
  const inv2Cell = 0.5 / cell
  for (let iz = 0; iz < n; iz++) {
    const zr = (iz % last) * n, zm = ((iz - 1 + last) % last) * n, zp = ((iz + 1) % last) * n
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix, x0 = ix % last, xm = (ix - 1 + last) % last, xp = (ix + 1) % last, h = H[i], o = i * 4
      if (h < lowest) lowest = h
      if (h > highest) highest = h
      const x = -half + ix * cell, z = -half + iz * cell
      const dryness = colourAt(x, z, h, (H[zr + xp] - H[zr + xm]) * inv2Cell, (H[zp + x0] - H[zm + x0]) * inv2Cell, data.volcanic[i], wetAt(x, z, h, rivers[i]), trees[i], data.roadDist[i], cell, 0.5)
      colors[o] = col[0] + 0.5; colors[o + 1] = col[1] + 0.5; colors[o + 2] = col[2] + 0.5; colors[o + 3] = dryness * 255 + 0.5
      for (let k = 0; k < 3; k++) rocks[o + k] = laid[k] * 255 + 0.5
      depth[i] = dry ? 0 : clamp01((seaLevel - h) / FAR_DEPTH_SPAN) * 255 + 0.5
    }
    if (iz % 32 === 31) yield 'colour'
  }
  // The ring's own colours, from the ground's own samples, easing onto the copy's as its heights do.
  {
    const F = full.heights, fn = full.resolution, fl = fn - 1, wrap = (i: number): number => ((i % fl) + fl) % fl
    const under = [0, 0, 0, 0]
    for (let iz = 0; iz < FAR_FINE_SIDE; iz++) for (let ix = 0; ix < FAR_FINE_SIDE; ix++) {
      const x = fine.cx + (ix - fineHalf) * FAR_FINE_CELL, z = fine.cz + (iz - fineHalf) * FAR_FINE_CELL
      const gx = wrap(Math.round((x + half) / full.cell)), gz = wrap(Math.round((z + half) / full.cell)), at = gz * fn + gx
      const leaf = trees[wrapTo(Math.round((z + half) / cell), last) * n + wrapTo(Math.round((x + half) / cell), last)]
      // Ease the river's coverage with the colour. The lake still follows the drawn height.
      const i = iz * FAR_FINE_SIDE + ix, share = own(ix, iz), o = i * 4
      const river = share < 1 ? farHeightAt(coarseRiver, x, z) * (1 - share) + riversFull[at] * share : riversFull[at]
      const wet = wetAt(x, z, fine.heights[i], river)
      const dryness = colourAt(-half + gx * full.cell, -half + gz * full.cell, F[at], (F[gz * fn + wrap(gx + 1)] - F[gz * fn + wrap(gx - 1)]) / (2 * full.cell), (F[wrap(gz + 1) * fn + gx] - F[wrap(gz - 1) * fn + gx]) / (2 * full.cell), full.volcanic[at], wet, leaf * 0.5, full.roadDist[at], ROAD_SHOWN, 0.8)
      farColourAt(colors, n, size, x, z, under)
      for (let k = 0; k < 3; k++) fine.colors[o + k] = under[k] + (col[k] - under[k]) * share + 0.5
      fine.colors[o + 3] = dryness * 255 + 0.5
      farColourAt(rocks, n, size, x, z, under)
      for (let k = 0; k < 3; k++) fine.rocks[o + k] = under[k] + (laid[k] * 255 - under[k]) * share + 0.5
    }
  }
  timings.colour = now() - t

  t = now()
  const { sky } = farSky(recipe, hour)
  timings.sky = now() - t
  const kind: FarLiquidKind = dry ? 'none' : lavaSea ? 'lava' : frozen ? 'ice' : 'water'
  return {
    recipe: recipe.id, seed: dest.seed | 0, look, size, resolution: n, cell, heights: H, colors, rocks, shade, depth,
    lowest: Number.isFinite(lowest) ? lowest : 0, highest: Number.isFinite(highest) ? highest : 0,
    liquid: {
      kind, level: seaLevel,
      deep: lavaSea ? 0x2a0703 : frozen ? SEA_ICE.old : pal.seaDeep,
      shallow: lavaSea ? 0xff7a1a : frozen ? SEA_ICE.floe : pal.seaShallow,
      mirror: setting(recipe, waterReflection),
    },
    inlandLava,
    // A mineral that lies along the shore instead (accentShore) is not on the cliffs.
    rock: { dark: groundPal.rockDark, light: groundPal.rockLight, basaltDark: groundPal.darkRockA, basaltLight: groundPal.darkRockB, accent: groundPal.accentShore > 0 ? 0 : groundPal.accent },
    snow: { colour: pal.snow, line: Number.isFinite(effSnow) ? effSnow : 1e9 },
    site, fine, standing, plants, sky, timings,
  }
}

/** The far world in one call: a worker's whole job, and a test's. */
export function buildFarWorld(dest: ArchDestination, hour?: number, resolution = FAR_WORLD_CELLS, known?: ArchSite): FarWorld {
  return inOneGo(farWorldSteps(dest, hour, resolution, known))
}

/** The buffers to hand over with a far world posted from a worker. */
export function farWorldTransfers(w: FarWorld): ArrayBuffer[] {
  const { positions, normals, colors, indices } = w.standing
  return [w.heights, w.colors, w.rocks, w.shade, w.depth, w.plants, w.sky.dome, w.fine.heights, w.fine.colors, w.fine.rocks, positions, normals, colors, indices].map(a => a.buffer as ArrayBuffer)
}

const wrapTo = (i: number, side: number): number => ((i % side) + side) % side

/** The copy's four bytes (its colour and dryness, or its rock) at world (x, z) into `out`, between its four samples, through the wrap. */
function farColourAt(colors: Uint8Array, n: number, size: number, x: number, z: number, out: number[]): void {
  const last = n - 1, cell = size / last
  let fx = ((x + size / 2) / cell) % last, fz = ((z + size / 2) / cell) % last
  if (fx < 0) fx += last
  if (fz < 0) fz += last
  const ix = Math.min(Math.floor(fx), last - 1), iz = Math.min(Math.floor(fz), last - 1), tx = fx - ix, tz = fz - iz
  const a = (iz * n + ix) * 4, d = a + n * 4
  for (let k = 0; k < 4; k++) {
    const top = colors[a + k] + (colors[a + 4 + k] - colors[a + k]) * tx, bottom = colors[d + k] + (colors[d + 4 + k] - colors[d + k]) * tx
    out[k] = top + (bottom - top) * tz
  }
}

/** Ground height at world (x, z), bilinear on the grid, wrapping. */
export function farHeightAt(w: Pick<FarWorld, 'resolution' | 'size' | 'cell' | 'heights'>, x: number, z: number): number {
  const n = w.resolution, last = n - 1
  let gx = ((x + w.size / 2) / w.cell) % last, gz = ((z + w.size / 2) / w.cell) % last
  if (gx < 0) gx += last
  if (gz < 0) gz += last
  const ix = Math.min(Math.floor(gx), last - 1), iz = Math.min(Math.floor(gz), last - 1), fx = gx - ix, fz = gz - iz
  const i = iz * n + ix, H = w.heights
  const a = H[i] + (H[i + 1] - H[i]) * fx, b = H[i + n] + (H[i + n + 1] - H[i + n]) * fx
  return a + (b - a) * fz
}
