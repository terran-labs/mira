/**
 * World arch (#993): a coarse true copy of the world on the other side of the arch.
 *
 * The far view draws another world as it really is. This file makes the data for that picture
 * from the same generator the world itself is built with (`generateTerrain` through
 * `settingsForRecipe`, as the lobby's globes are in `planetMap.ts`): the same heights at about
 * 129 samples a side, the ground's colour from the world's own palette, its sea (water, lava,
 * ice or none) and level, and its sky, sun and air from the scattering model the sky is drawn
 * with (`sky/skyMath.ts`).
 *
 * Pure: no three.js, no DOM. It runs in `farWorld.worker.ts` off the main thread, and as a
 * generator (`farWorldSteps`) that yields between the terrain passes and between bands of rows
 * where there is no worker. Every array in the result is transferable.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../../shared/alpineSierra'
import { currentLinkVersion, linkVersionValues } from '../../../shared/worldLinkVersion'
import { tileSize } from '../../../shared/protocol'
import { planetById, PLANETS, type PlanetRecipe } from '../planetRecipes'
import { ATMO_EYE_HEIGHT, createAtmoState, planetarySkyRadiance, updateAtmoState } from '../sky/planetaryAtmo'
import { settingsForRecipe } from '../planetMap'
import { generateTerrain, passesForWorld, shapeHeight, type TerrainData, type TerrainPass } from '../terrain/generate'
import { TREE_STRIDE } from '../terrain/forest'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from '../terrain/glacialFields'
import { paletteFor, SEA_ICE } from '../terrain/palettes'
import {
  BADLANDS_PROVINCE_COLORS, KALRAITH_OBSIDIAN_COLORS, LOOK_BADLANDS, LOOK_KALRAITH,
  badlandsProvinces, kalraithObsidianZone, type BadlandsProvinces,
} from '../terrain/regionalGeology'
import { KIND_VOLCANIC } from '../terrain/settings'
import { SKY_PRESETS } from '../sky/presets'
import { autoExposure, horizonColors, lowSunGrade, luminance, skyRadiance, solarCoordinates, sunDirection, sunlightColor, wrapHour, type RGB, type SkyParams, type Vec3 } from '../sky/skyMath'
import { archGroundOf, archSite } from './archLayout'
import type { ArchDestination, ArchSite } from './contract'

/** Samples a side of the copy. The generator's lattice is fixed in metres, so this is the same ground, coarser. */
export const FAR_WORLD_CELLS = 129
/** Depth of sea, metres, that the depth map's byte range covers. */
export const FAR_DEPTH_SPAN = 48
/** Sky table: azimuth steps round the horizon (the first is toward +x) and elevation rows. */
export const FAR_SKY_AZ = 48
export const FAR_SKY_EL = 14

/**
 * The finer ground round the far arch: samples a side and metres between them. The coarse copy's
 * 16 m samples read as soft blobs right in front of the opening, where the eye is; this ring is the
 * world's own analytic height field at the world's own 4 m spacing, for the 256 m round the arch.
 */
export const FAR_FINE_SIDE = 129
export const FAR_FINE_CELL = 4
/** Metres at the ring's edge over which it eases onto the coarse ground. */
const FAR_FINE_EASE = 64

export interface FarFine {
  /** World (x, z) of the ring's middle sample. */
  cx: number
  cz: number
  /** Row major, z rows: heights[iz * FAR_FINE_SIDE + ix] at (cx + (ix - half) * cell, cz + (iz - half) * cell). */
  heights: Float32Array
}

export type FarLiquidKind = 'water' | 'lava' | 'ice' | 'none'

export interface FarWorld {
  recipe: string
  seed: number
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
  /** Depth of the sea over each sample, 0 at or above the shore to 255 at FAR_DEPTH_SPAN metres. */
  depth: Uint8Array
  lowest: number
  highest: number
  /** The sea. `level` is metres; `kind` is 'none' on a world with no sea. Colours are sRGB hex. */
  liquid: { kind: FarLiquidKind; level: number; deep: number; shallow: number }
  /** Lakes and rivers are lava on a volcanic world. */
  inlandLava: boolean
  /** Cliff strata (desert, badlands, Mars): the two rock colours, sRGB hex, and whether to band them. */
  rock: { dark: number; light: number; banded: boolean }
  snow: { colour: number; line: number }
  sky: {
    /** Unit vector toward the sun, world axes (y up, -z north). */
    sun: Vec3
    /** The sun's light on the ground, linear, in the game's own units: the scattering model's sunlight times `sun.intensity`. */
    sunlight: RGB
    /**
     * Sky radiance, linear, in the scattering model's own units (the game's sky before exposure):
     * FAR_SKY_EL rows from the horizon to the zenith (elevation = (row / (rows - 1))^2 * 90 degrees),
     * FAR_SKY_AZ columns.
     */
    dome: Float32Array
    /** The same units: zenith, and the horizon toward and away from the sun and to its side. */
    zenith: RGB
    toward: RGB
    away: RGB
    side: RGB
    /** The colour distant ground fades to, toward the sun, away from it and to its side: the game's fog colours, capped as it caps them. */
    fog: { toward: RGB; away: RGB; side: RGB }
    /** The sky's light on ground that faces up, and on ground that faces down: the game's hemisphere light. */
    fillSky: RGB
    fillGround: RGB
    /**
     * The exposure the game itself settles on in this world at this hour (`sky.exposure` times its
     * eye adaptation to this sky): what its renderer's tone mapping exposure would be there.
     */
    exposure: number
    /** Cloud cover, 0 to 1, from the recipe's weather. */
    clouds: number
  }
  /**
   * Where this world's arch stands, found by the same search the world itself uses (`archLayout.ts`)
   * on the same full resolution ground, so it is the world's own site. Only when the caller names
   * the centre (it already knows the site) is the search run on this coarse copy instead.
   */
  site: ArchSite
  /** The finer ground round the far arch (or round the centre asked for). */
  fine: FarFine
  /** Haze per metre from the recipe's weather and air density. */
  air: { density: number }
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

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/**
 * The recipe a destination names (the first if it names none we know), as a public world of it is
 * made today: the plain recipe is only the baseline that old links open. A new world also takes
 * what `applyPlanet` stamps on a fresh one, which is Alpine's Sierra settings (its forest, its
 * lakes and no sea, its own hour, exposure and air) and any versioned world setting
 * (`shared/worldLinkVersion.ts`, none today). Alpine is the only world with such a stamp.
 * A destination room that someone has reshaped is not known here: this is the canonical world.
 */
export function farRecipe(dest: ArchDestination): PlanetRecipe {
  const recipe = planetById(dest.recipe) ?? PLANETS[0]
  const sierra = recipe.id === 'alpine'
  const stamped = linkVersionValues(recipe.id, sierra, currentLinkVersion())
  if (!sierra && Object.keys(stamped).length === 0) return recipe
  return { ...recipe, values: { ...recipe.values, ...(sierra ? ALPINE_SIERRA_SETTINGS : {}), ...stamped } }
}

function num(recipe: PlanetRecipe, id: string, fallback: number): number {
  const v = recipe.values[id]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** The recipe's scattering parameters. A value it does not set is the registry default, the Mars day preset. */
export function farSkyParams(recipe: PlanetRecipe): SkyParams {
  const d = SKY_PRESETS['Mars day']
  return {
    rayleighColor: [num(recipe, 'sky.rayleighR', d['sky.rayleighR']), num(recipe, 'sky.rayleighG', d['sky.rayleighG']), num(recipe, 'sky.rayleighB', d['sky.rayleighB'])],
    rayleigh: num(recipe, 'sky.rayleigh', d['sky.rayleigh']),
    turbidity: num(recipe, 'sky.turbidity', d['sky.turbidity']),
    mieCoefficient: num(recipe, 'sky.mieCoefficient', d['sky.mieCoefficient']),
    mieDirectionalG: num(recipe, 'sky.mieDirectionalG', d['sky.mieDirectionalG']),
    nightBrightness: num(recipe, 'sky.nightBrightness', 1),
    atmosphere: Math.max(0, num(recipe, 'world.atmosphere', 1)),
    blueSunset: num(recipe, 'sky.blueSunset', 0),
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
}

/**
 * The sun as the game finds it for an observer (Environment.ts): the planet's hour moved on by the
 * observer's longitude, at the observer's latitude, with no season. Without a place: the planet's hour at the recipe's tilt.
 */
function sunAt(recipe: PlanetRecipe, hour: number, place: readonly [number, number] | undefined): Vec3 {
  const tilt = num(recipe, 'sun.tilt', 30), azimuth = num(recipe, 'sun.azimuth', 0)
  if (!place) return sunDirection(hour, tilt, azimuth, [0, 0, 0])
  const observer = { longitude: 0, latitude: 0 }
  solarCoordinates(place[0], place[1], tileSize(settingsForRecipe(recipe).planetSize), num(recipe, 'sun.spatialScale', 1), tilt, observer)
  return sunDirection(wrapHour(hour + observer.longitude * 12 / Math.PI), observer.latitude * 180 / Math.PI, azimuth, [0, 0, 0])
}

/** One atmosphere table, refilled per call. Ray steps as at the default quality, and the sunrise air path at its default. */
const ATMO = createAtmoState()
const ATMO_STEPS = 8, ATMO_SUN_PATH = 1

/** The low sun's share in the eye's adaptation and in the sky's fill: the game's own numbers (`Environment.ts`). */
const SUNWARD_ADAPT = 0.1, LOW_SUN_FILL = 0.45

/** The elevation, radians, of a sky table row. Rows crowd the horizon, where the colour changes fastest. */
export function farSkyElevation(row: number): number {
  const t = row / (FAR_SKY_EL - 1)
  return t * t * Math.PI / 2
}

/**
 * The sky, sun and air of a recipe at an hour of its day (`hour` absent: the hour the recipe opens
 * at, or the sun direction handed in). A few hundred marched sight lines: call it again when the
 * destination's sun has moved far enough to see, not every frame.
 */
export function farSky(recipe: PlanetRecipe, at?: number | FarSkyAt): { sky: FarWorld['sky']; air: FarWorld['air'] } {
  const when: FarSkyAt = typeof at === 'number' ? { hour: at } : at ?? {}
  const p = farSkyParams(recipe)
  const given = when.sun, givenLength = given ? Math.hypot(given[0], given[1], given[2]) : 0
  const sun: Vec3 = given && givenLength > 1e-6
    ? [given[0] / givenLength, given[1] / givenLength, given[2] / givenLength]
    : sunAt(recipe, when.hour ?? num(recipe, 'sun.timeOfDay', 16.5), when.place)
  const h = horizonColors(sun, p)
  // The sky a player sees is the planetary atmosphere's (sky.planetaryAtmo, on by default): the
  // same scattering marched through the round planet's shell of air.
  let seen: typeof skyRadiance = skyRadiance
  if (p.atmosphere! > 0.01 && num(recipe, 'sky.planetaryAtmo', 1) > 0) {
    const round = farPlanetRadius(recipe)
    const radius = Number.isFinite(round) ? round : 50_000 // planetaryAtmo.ts FLAT_WORLD_RADIUS
    const atmo = updateAtmoState(ATMO, p, radius, num(recipe, 'sky.atmoHeight', 720), num(recipe, 'sky.atmoDensity', 1), ATMO_STEPS, ATMO_SUN_PATH)
    seen = (dir, sunDir, params, out) => planetarySkyRadiance(dir, sunDir, ATMO_EYE_HEIGHT, atmo, params, out)
  }
  const hs = horizonColors(sun, p, undefined, seen)
  const airless = !(p.atmosphere! > 0.01)
  // The sun's light as the game lights its ground: the model's sunlight, capped at 1, times sun.intensity.
  const direct = sunlightColor(sun, p, [0, 0, 0])
  const strength = num(recipe, 'sun.intensity', 12)
  const sunlight: RGB = [cap(direct[0], 1) * strength, cap(direct[1], 1) * strength, cap(direct[2], 1) * strength]
  const dome = new Float32Array(FAR_SKY_AZ * FAR_SKY_EL * 3)
  const dir: Vec3 = [0, 0, 0], c: RGB = [0, 0, 0]
  for (let j = 0; j < FAR_SKY_EL; j++) {
    const el = Math.max(farSkyElevation(j), 0.02), ce = Math.cos(el)
    dir[1] = Math.sin(el)
    for (let i = 0; i < FAR_SKY_AZ; i++) {
      const az = (i / FAR_SKY_AZ) * Math.PI * 2
      dir[0] = Math.cos(az) * ce; dir[2] = Math.sin(az) * ce
      seen(dir, sun, p, c)
      const o = (j * FAR_SKY_AZ + i) * 3
      for (let ch = 0; ch < 3; ch++) dome[o + ch] = airless ? 0 : cap(c[ch], 64)
    }
  }
  const raw = (v: RGB): RGB => (airless ? [0, 0, 0] : [cap(v[0], 50), cap(v[1], 50), cap(v[2], 50)])
  const zenith = raw(h.zenith), mean = raw(h.mean), toward = raw(h.toward), side = raw(h.side)
  // The game's eye adaptation, from the same sky: zenith and side horizon, with a share of the low sun's glow.
  const low = lowSunGrade(sun[1])
  const glow = low * SUNWARD_ADAPT
  const metered: RGB = [0, 0, 0]
  for (let i = 0; i < 3; i++) metered[i] = (1 - glow) * (0.5 * zenith[i] + 0.5 * side[i]) + glow * toward[i]
  const exposure = num(recipe, 'sky.exposure', 0.3) * autoExposure(luminance(metered), num(recipe, 'sky.autoExposure', 0.8))
  // The game's hemisphere light: the zenith by sun.ambient, a share of the horizon at a low sun, half the horizon from below.
  const amb = Math.PI * num(recipe, 'sun.ambient', 0.6), fill = low * LOW_SUN_FILL * amb
  const fillSky: RGB = [zenith[0] * amb + mean[0] * fill, zenith[1] * amb + mean[1] * fill, zenith[2] * amb + mean[2] * fill]
  const fillGround: RGB = [mean[0] * amb * 0.5, mean[1] * amb * 0.5, mean[2] * amb * 0.5]
  return {
    sky: {
      sun: [sun[0], sun[1], sun[2]], sunlight, dome, zenith, toward, away: raw(h.away), side, fillSky, fillGround,
      fog: { toward: fogCap(raw(hs.toward)), away: fogCap(raw(hs.away)), side: fogCap(raw(hs.side)) },
      exposure: Number.isFinite(exposure) && exposure > 0 ? exposure : 0.3,
      clouds: airless ? 0 : clamp01(num(recipe, 'weather.cloudCoverage', 0.15)),
    },
    air: { density: Math.max(0, num(recipe, 'weather.fogDensity', 0.0002)) * Math.max(0, num(recipe, 'world.atmosphere', 1)) },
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
    const v = clamp01(0.5 + (radius - Math.sqrt(px * px + pz * pz)) / (2 * cell))
    if (v <= 0) continue
    const ix = (((cx + dx) % last) + last) % last, iz = (((cz + dz) % last) + last) % last
    const i = iz * n + ix
    if (v > grid[i]) grid[i] = v
  }
}

/**
 * A world's ground, one terrain pass to a step. generateTerrain runs its passes in one call: to
 * yield between them it is given one pass that only notes the settings the passes are meant to
 * see, and the world's own passes are run here. `resolution` absent: the world's own, 4 m cells.
 */
function* terrainSteps(seed: number, settings: ReturnType<typeof settingsForRecipe>, resolution: number | undefined, timings: Record<string, number>, prefix: string): Generator<string, TerrainData, void> {
  let t = now()
  let generationDry = settings.dry
  const note: TerrainPass = { name: 'note', run: d => { generationDry = d.settings.dry } }
  const data: TerrainData = generateTerrain(seed, settings, resolution === undefined ? { passes: [note] } : { resolution, passes: [note] })
  data.settings.dry = generationDry
  timings[prefix + 'layout'] = now() - t
  yield prefix + 'layout'
  for (const pass of passesForWorld(data)) {
    t = now()
    pass.run(data)
    timings[prefix + pass.name] = now() - t
    yield prefix + pass.name
  }
  data.settings.dry = settings.dry
  return data
}

/**
 * The far world in steps. Each `next()` does one terrain pass or one band of rows and yields a
 * label, so a caller with no worker can spend a frame's spare milliseconds on it; the last returns
 * the world. `hour` sets the destination's time of day (absent: the hour its recipe opens at).
 * `centre` is where the finer ring is built; absent, round the arch site found on the copy.
 */
export function* farWorldSteps(dest: ArchDestination, hour?: number, resolution = FAR_WORLD_CELLS, centre?: readonly [number, number]): Generator<string, FarWorld, void> {
  const timings: Record<string, number> = {}
  let t = now()
  const recipe = farRecipe(dest)
  const settings = settingsForRecipe(recipe)
  const data = yield* terrainSteps(dest.seed, settings, resolution, timings, '')

  // Where the far arch stands. The search wants the ground the world itself is built on: on the
  // 129 cell copy it landed up to 125 m off and 61 degrees round. So unless the caller already
  // knows the site (`centre`), the world's full ground is generated here too, searched, and let go.
  // The copy is only for drawing.
  const sea = { level: num(recipe, 'world.lavaAltitude', 0), frozen: recipe.values['world.seaKind'] !== 0 && recipe.values['world.seaFrozen'] === true }
  let site: ArchSite
  if (centre) {
    t = now()
    site = archSite(archGroundOf(data, sea), recipe.id, dest.seed)
    timings.site = now() - t
  } else {
    const full = yield* terrainSteps(dest.seed, settings, undefined, timings, 'full.')
    t = now()
    site = archSite(archGroundOf(full, sea), recipe.id, dest.seed)
    timings.site = now() - t
  }
  yield 'site'

  // The finer ring: the analytic height field (the shape pass's own function) on a 4 m lattice.
  // Later passes cut roads, lakes and pads into the real ground; where the copy differs from the
  // analytic height by more than a few metres the copy is right, and the ring keeps to it. At its
  // edge it eases onto the copy, so the two meet without a step.
  t = now()
  const fine: FarFine = { cx: centre ? centre[0] : site.pose.p[0], cz: centre ? centre[1] : site.pose.p[2], heights: new Float32Array(FAR_FINE_SIDE * FAR_FINE_SIDE) }
  {
    const fh = (FAR_FINE_SIDE - 1) / 2, reach = fh * FAR_FINE_CELL
    const coarse = { resolution: data.resolution, size: data.size, cell: data.cell, heights: data.heights }
    for (let iz = 0; iz < FAR_FINE_SIDE; iz++) {
      const z = fine.cz + (iz - fh) * FAR_FINE_CELL
      for (let ix = 0; ix < FAR_FINE_SIDE; ix++) {
        const x = fine.cx + (ix - fh) * FAR_FINE_CELL
        const low = farHeightAt(coarse, x, z)
        const shaped = shapeHeight(data.layout, settings, x, z)
        const d = Math.max(Math.abs(ix - fh), Math.abs(iz - fh)) * FAR_FINE_CELL
        const w = Number.isFinite(shaped) ? smooth(reach, reach - FAR_FINE_EASE, d) * smooth(14, 6, Math.abs(shaped - low)) : 0
        fine.heights[iz * FAR_FINE_SIDE + ix] = low + (shaped - low) * w || low
      }
      if (iz % 16 === 15) { timings.fine = (timings.fine ?? 0) + now() - t; yield 'fine'; t = now() }
    }
  }
  timings.fine = (timings.fine ?? 0) + now() - t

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
  const banded = look === 1 || look === 6 || look === 9
  const C = {
    gd: rgb(groundPal.groundDark), gl: rgb(groundPal.groundLight), rd: rgb(groundPal.rockDark), rl: rgb(groundPal.rockLight),
    ba: rgb(groundPal.darkRockA), bb: rgb(groundPal.darkRockB), shore: rgb(lavaSea ? 0x241715 : pal.shore), snow: rgb(pal.snow),
    road: rgb(pal.roadLight), deep: rgb(pal.seaDeep), shallow: rgb(pal.seaShallow),
    obsDark: rgb(KALRAITH_OBSIDIAN_COLORS.groundDark), obsLight: rgb(KALRAITH_OBSIDIAN_COLORS.groundLight),
    alkali: rgb(BADLANDS_PROVINCE_COLORS.alkaliFlat), basalt: rgb(BADLANDS_PROVINCE_COLORS.basaltDark), hoodoo: rgb(BADLANDS_PROVINCE_COLORS.hoodooOchre),
  }
  // Lakes, pools and rivers as a mask, and trees as a density, on the copy's own grid.
  const wet = new Float32Array(n * n), trees = new Float32Array(n * n)
  const { lake, rivers, pools } = data.lava
  if (lake) stamp(wet, n, size, lake.x, lake.z, lake.radius)
  for (const p of pools) stamp(wet, n, size, p.x, p.z, p.radius)
  for (const r of rivers) for (const p of r.points) stamp(wet, n, size, p.x, p.z, Math.max(r.width * 0.5, cell * 0.6))
  const tr = data.trees
  for (let i = 0; i + TREE_STRIDE - 1 < tr.length; i += TREE_STRIDE) {
    const ix = Math.round((tr[i] + half) / cell), iz = Math.round((tr[i + 2] + half) / cell)
    if (ix >= 0 && iz >= 0 && ix < n && iz < n) trees[iz * n + ix] = Math.min(1, trees[iz * n + ix] + 0.34)
  }
  timings.masks = now() - t
  yield 'masks'

  t = now()
  const colors = new Uint8Array(n * n * 4), depth = new Uint8Array(n * n)
  const col: Rgb3 = [0, 0, 0], rock: Rgb3 = [0, 0, 0]
  const prov: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 }
  let lowest = Infinity, highest = -Infinity
  const inv2Cell = 0.5 / cell
  for (let iz = 0; iz < n; iz++) {
    const zr = (iz % last) * n, zm = ((iz - 1 + last) % last) * n, zp = ((iz + 1) % last) * n
    const wz = -half + iz * cell
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix, x0 = ix % last, xm = (ix - 1 + last) % last, xp = (ix + 1) % last
      const h = H[i]
      if (h < lowest) lowest = h
      if (h > highest) highest = h
      const gx = (H[zr + xp] - H[zr + xm]) * inv2Cell, gz = (H[zp + x0] - H[zm + x0]) * inv2Cell
      const slope = 1 - 1 / Math.sqrt(gx * gx + gz * gz + 1)
      const wx = -half + ix * cell
      // A cheap stable variation, so flats are not one flat colour before the shader adds its grain.
      const v = 0.5 + 0.5 * Math.sin(wx * 0.011 + Math.sin(wz * 0.007) * 2.1) * Math.cos(wz * 0.013 + Math.sin(wx * 0.005) * 1.7)
      col[0] = C.gd[0]; col[1] = C.gd[1]; col[2] = C.gd[2]
      mixInto(col, C.gl, smooth(0.15, 0.85, v))
      const cliff = smooth(0.1, 0.34, slope)
      rock[0] = C.rd[0] + (C.rl[0] - C.rd[0]) * v; rock[1] = C.rd[1] + (C.rl[1] - C.rd[1]) * v; rock[2] = C.rd[2] + (C.rl[2] - C.rd[2]) * v
      mixInto(col, rock, cliff * 0.75)
      const vol = data.volcanic[i]
      if (vol > 0) {
        rock[0] = C.ba[0] + (C.bb[0] - C.ba[0]) * v; rock[1] = C.ba[1] + (C.bb[1] - C.ba[1]) * v; rock[2] = C.ba[2] + (C.bb[2] - C.ba[2]) * v
        mixInto(col, rock, clamp01(vol * (0.45 + smooth(0.03, 0.2, slope) * 0.35)))
      }
      if (look === LOOK_KALRAITH) {
        const obs = kalraithObsidianZone(wx, wz, size)
        if (obs > 0.01) {
          rock[0] = C.obsDark[0] + (C.obsLight[0] - C.obsDark[0]) * v; rock[1] = C.obsDark[1] + (C.obsLight[1] - C.obsDark[1]) * v; rock[2] = C.obsDark[2] + (C.obsLight[2] - C.obsDark[2]) * v
          mixInto(col, rock, obs * 0.92)
        }
      } else if (look === LOOK_BADLANDS) {
        badlandsProvinces(wx, wz, size, prov)
        if (prov.alkali > 0.02) mixInto(col, C.alkali, prov.alkali * (1 - cliff * 0.8) * 0.82)
        if (prov.basalt > 0.02) mixInto(col, C.basalt, clamp01(prov.basalt * (0.3 + 0.65 * Math.max(cliff, vol))))
        if (prov.hoodoo > 0.02) mixInto(col, C.hoodoo, clamp01(prov.hoodoo * (0.35 + 0.55 * cliff)))
      }
      if (glacial) mixInto(col, GLACIER, sampleGlacialField(wx, wz, size, glacial) * 0.9)
      if (!dry) mixInto(col, C.shore, smooth(8, 2, h - seaLevel) * 0.9)
      if (trees[i] > 0) mixInto(col, TREE, clamp01(trees[i] * 1.4) * 0.75)
      if (!glacial && h + v * 40 > effSnow) {
        const amt = smooth(effSnow, effSnow + (alpineBroaden ? 36 : 50), h + v * 40) * smooth(alpineBroaden ? 0.62 : 0.5, 0.2, slope)
        mixInto(col, C.snow, alpineBroaden ? clamp01(amt * 1.15) : amt)
      }
      const road = data.roadDist[i]
      if (road < cell) mixInto(col, C.road, smooth(cell, cell * 0.25, road) * 0.5)
      let dryness = 1
      const w = wet[i]
      if (w > 0.3) {
        const tWet = smooth(0.3, 0.6, w)
        mixInto(col, inlandLava ? LAVA_HOT : frozen ? rgb(SEA_ICE.floe) : C.shallow, tWet * (inlandLava ? 1 : 0.8))
        dryness = 1 - tWet
      }
      const o = i * 4
      colors[o] = col[0] + 0.5; colors[o + 1] = col[1] + 0.5; colors[o + 2] = col[2] + 0.5; colors[o + 3] = dryness * 255 + 0.5
      depth[i] = dry ? 0 : clamp01((seaLevel - h) / FAR_DEPTH_SPAN) * 255 + 0.5
    }
    if (iz % 32 === 31) yield 'colour'
  }
  timings.colour = now() - t

  t = now()
  const { sky, air } = farSky(recipe, hour)
  timings.sky = now() - t
  const kind: FarLiquidKind = dry ? 'none' : lavaSea ? 'lava' : frozen ? 'ice' : 'water'
  return {
    recipe: recipe.id, seed: dest.seed | 0, size, resolution: n, cell, heights: H, colors, depth,
    lowest: Number.isFinite(lowest) ? lowest : 0, highest: Number.isFinite(highest) ? highest : 0,
    liquid: {
      kind, level: seaLevel,
      deep: lavaSea ? 0x2a0703 : frozen ? SEA_ICE.old : pal.seaDeep,
      shallow: lavaSea ? 0xff7a1a : frozen ? SEA_ICE.floe : pal.seaShallow,
    },
    inlandLava,
    rock: { dark: groundPal.rockDark, light: groundPal.rockLight, banded },
    snow: { colour: pal.snow, line: Number.isFinite(effSnow) ? effSnow : 1e9 },
    site, fine, sky, air, timings,
  }
}

/** The far world in one call: a worker's whole job, and a test's. */
export function buildFarWorld(dest: ArchDestination, hour?: number, resolution = FAR_WORLD_CELLS, centre?: readonly [number, number]): FarWorld {
  const steps = farWorldSteps(dest, hour, resolution, centre)
  for (;;) {
    const r = steps.next()
    if (r.done) return r.value
  }
}

/** The buffers to hand over with a far world posted from a worker. */
export function farWorldTransfers(w: FarWorld): ArrayBuffer[] {
  return [w.heights.buffer as ArrayBuffer, w.colors.buffer as ArrayBuffer, w.depth.buffer as ArrayBuffer, w.sky.dome.buffer as ArrayBuffer, w.fine.heights.buffer as ArrayBuffer]
}

/** Ground height at world (x, z), bilinear on the coarse grid, wrapping. */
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
