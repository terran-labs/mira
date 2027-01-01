/**
 * How a world looks from space besides its painted map, for the lobby. Read from the same
 * recipe values the world itself uses, so the lobby cannot drift from the world. No renderer
 * imports and no terrain generation: cheap enough for the lobby's first frame and for tests.
 */
import { params } from '../../shared/params'
import { PLANETS, planetById, type PlanetRecipe } from './planets'
import { skyDensity } from './weather/planetWeather'
import { LOOK_GLACIAL } from './terrain/glacialFields'
import { GLACIAL_ROCK_LOOK } from './terrain/glacialGround'
import { paletteFor, SEA_ICE } from './terrain/palettes'
import { defaultTerrainSettings, hasMarsOceans, KIND_VOLCANIC, type TerrainSettings } from './terrain/settings'

function applyTerrainSettings(s: TerrainSettings, values: PlanetRecipe['values']): void {
  for (const id in values) {
    if (!id.startsWith('terrain.')) continue
    const value = values[id]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    const key = id.slice(8) as keyof TerrainSettings
    if (key in s) s[key] = value
  }
}

function mixHex(a: number, b: number, t: number): number {
  const k = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0
  const omt = 1 - k
  const r = Math.round(((a >> 16) & 255) * omt + ((b >> 16) & 255) * k)
  const g = Math.round(((a >> 8) & 255) * omt + ((b >> 8) & 255) * k)
  const bl = Math.round((a & 255) * omt + (b & 255) * k)
  return (r << 16) | (g << 8) | bl
}

/**
 * What the lobby needs to draw a world as it is, read from the same recipe values the world
 * itself uses: the colour and depth of its air (from its sky's scattering and its haze), its
 * cloud cover and the cloud's tint, how glossy its ground is, what glows on its night side,
 * and the palette ball to show until its map is painted. Plain numbers, so tests read it too.
 */
export interface LobbyLook {
  /** Ground and sea for the ball shown before the map: 0xRRGGBB. A dry world's sea is its ground. */
  land: number; sea: number
  /** Share of the surface that is land, for that ball. */
  landShare: number
  /** The limb's colour, 0..1, and how deep the air is: 0 for none (the Moon), about 1 for Earth's. */
  air: [number, number, number]; airDepth: number
  /** Cloud cover from space, 0..1, and its tint. */
  cloud: number; cloudTint: [number, number, number]
  /** Glint of the dry ground: 0 matt dust, up to 1 for glass. Water always glints. */
  gloss: number
  /** What lights the night side: 0 nothing, 1 lava, 2 the glowcaps of a wetland. */
  night: number
}

export function lobbyLook(recipeId: string, overrides?: PlanetRecipe['values']): LobbyLook {
  const base = planetById(recipeId) ?? PLANETS[0]
  const baseValues = base.values
  const num = (id: string) => {
    const v = overrides && id in overrides ? overrides[id] : id in baseValues ? baseValues[id] : params.get(id)?.def.default
    const n = typeof v === 'number' ? v : Number(v ?? 0)
    return Number.isFinite(n) ? n : 0
  }
  const settings = defaultTerrainSettings()
  applyTerrainSettings(settings, baseValues)
  if (overrides) applyTerrainSettings(settings, overrides)
  const pal = paletteFor(settings.look)
  const glacial = base.id === 'ice' && settings.look === LOOK_GLACIAL
  const groundPal = glacial ? paletteFor(GLACIAL_ROCK_LOOK) : pal
  const lava = num('world.seaKind') === 0
  const dry = settings.dry > 0
  const volcanicGlow = settings.kind === KIND_VOLCANIC && !dry && !hasMarsOceans(settings)
  const air = Math.max(0, skyDensity(settings.look, num('world.atmosphere')) * Math.min(1.6, Math.max(0, num('sky.rayleigh'))))
  // Rayleigh scattering is strongest in the colours with the largest coefficients: the sky's
  // own colour, normalised. Haze (turbidity and the weather's tint) greys and warms it.
  const bR = Math.max(0, num('sky.rayleighR')), bG = Math.max(0, num('sky.rayleighG')), bB = Math.max(0, num('sky.rayleighB'))
  const invTop = 1 / Math.max(bR, bG, bB, 1e-6)
  const hR = num('weather.hazeTintR') || 1, hG = num('weather.hazeTintG') || 1, hB = num('weather.hazeTintB') || 1
  const murk = Math.max(0, Math.min(0.6, num('sky.turbidity') / 12 + num('weather.hazeTintAmount') * 0.4))
  const omMurk = 1 - murk
  // Seen edge on from space the air is paler than its sky: a third of the way to grey.
  const tint: [number, number, number] = [
    ((0.25 + 0.75 * bR * invTop) * omMurk + hR * murk) * 0.67 + 0.22,
    ((0.25 + 0.75 * bG * invTop) * omMurk + hG * murk) * 0.67 + 0.22,
    ((0.25 + 0.75 * bB * invTop) * omMurk + hB * murk) * 0.67 + 0.22,
  ]
  const ground = mixHex(pal.groundDark, pal.groundLight, 0.5)
  const land = glacial ? mixHex(ground, pal.snow, 0.7)
    : settings.snowLine < 0.2 ? mixHex(ground, pal.snow, 0.7) : ground
  const m6 = murk * 0.6, omM6 = 1 - m6, dim = 1 - murk * 0.55
  return {
    land,
    sea: dry ? mixHex(groundPal.groundDark, groundPal.darkRockA, 0.5) : lava ? 0x5a1406
      : glacial && num('world.seaFrozen') ? SEA_ICE.scour : mixHex(pal.seaDeep, pal.seaShallow, 0.3),
    landShare: dry ? 1 : Math.max(0, Math.min(1, settings.landShare)),
    air: tint, airDepth: air,
    cloud: air > 0 ? Math.max(0, Math.min(1, num('weather.cloudCoverage'))) : 0,
    // Cloud is white where the air is clean, and takes the haze's colour, and dims, where it is murky.
    cloudTint: [
      (0.94 * omM6 + hR * m6) * dim,
      (0.95 * omM6 + hG * m6) * dim,
      (0.97 * omM6 + hB * m6) * dim,
    ],
    // Glacial's dry-land gloss is shared by the globe shader, including over its matt snow.
    gloss: Math.min(1, pal.gloss * (glacial ? 1.75 : 3.5)),
    night: lava || volcanicGlow ? 1 : settings.look === 8 ? 2 : 0,
  }
}

