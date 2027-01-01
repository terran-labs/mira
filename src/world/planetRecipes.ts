/** Renderer-independent planet presets shared by the room and the lobby. */
import { worldAtmosphere, worldGravity, type ParamValue } from '../../shared/params'
import { BIOME_NAMES, MERGED_WORLDS } from '../../shared/recipes'
import { SKY_PRESETS } from './sky/presets'
import { planetWeather } from './weather/planetWeather'

/**
 * A world as a body in the lobby's solar system. Both are read by the galaxy to lay the
 * system out, so a new recipe takes its place by what it is, not by its name.
 *  - size: its radius relative to an ordinary planet (1). A moon is well under half.
 *  - heat: 0 for a frozen world to 1 for a molten one. Orbits are ordered by it, hottest
 *    nearest the sun, so the icy worlds are the farthest out. It follows what the world is:
 *    molten and glassy worlds inside, then the hot dry ones, the living wet worlds in the
 *    temperate band, snow and ice beyond.
 *  - parent: a moon's planet, by recipe id. A moon circles its planet, not the sun, and
 *    shares its planet's distance from the sun; its own heat is then not used for its place.
 */
export interface PlanetBody {
  size: number; heat: number; density?: number; parent?: string
  /** Small captured moons in its sky, none by default: fast, close and lumpy, not round (issue 449). */
  moonlets?: number
}
export const ORDINARY_BODY: PlanetBody = { size: 1, heat: 0.5 }
export interface PlanetRecipe {
  id: string
  /** The world's name, shown to players: on a world's label under its own name, in lower case. A merged recipe carries the name of the world it joined. */
  label: string
  /** One line for the lobby card. */
  blurb: string
  /** What stands at the centre of the island. */
  centre: string
  /** Two colours for a lobby sphere before the real map is painted: land, sea. */
  swatch: [number, number]
  /**
   * The biome's accent on its cards, 0xRRGGBB: the heading, the row icons and the border read it
   * (#1031). Always a real hue, so a heading in it reads as coloured. Left out, it is the sea colour;
   * a biome whose sea is grey or says the wrong thing about it names its own.
   */
  accent?: number
  /** The body as the lobby's solar system shows it. Left out, it is an ordinary temperate planet. */
  body?: PlanetBody
  /** Parameter values by id. Anything not listed keeps its default. */
  values: Record<string, ParamValue>
}

/** Island size presets: a coast radius in metres, inside the 2 km square. */
export const ISLAND_SIZES = { small: 520, medium: 680, large: 824 } as const
export type IslandSize = keyof typeof ISLAND_SIZES

// World names players see come from one list, BIOME_NAMES in shared/recipes.ts, by look. The
// recipes of merged worlds ('obsidian', 'badlands') stay here so old saves and links open their
// ground; their label is the world they joined (shared/recipes.ts MERGED_WORLDS, #1093). The
// warm wetland (recipe id 'swamp', look 8) is the Mire, the owner's name of 16 November 2026;
// it was "Methane swamp". Ids and stored values never change with a name.

const MARS: Record<string, ParamValue> = {
  ...SKY_PRESETS['Mars day'],
  // Keep the sun high over the landing pad and out of the driver's view.
  'sun.timeOfDay': 11.5,
  'weather.fogDensity': 0.00012,
  'sky.aurora': 0.6, 'sky.meteors': 1.0,
  'terrain.kind': 0, 'terrain.look': 0, 'world.seaKind': 0, 'world.lavaAltitude': 0,
  'terrain.islandRadius': 800, 'terrain.coastWobble': 0.2,
  'terrain.volcanoHeight': 540, 'terrain.volcanoRadius': 360, 'terrain.calderaSize': 62,
  'terrain.mesaHeight': 120, 'terrain.cragDensity': 0.34, 'terrain.spireHeight': 190,
  'terrain.duneHeight': 4, 'terrain.roughness': 0.5, 'terrain.treeCover': 0,
  ...planetWeather('volcanic'),
}

export const PLANETS: readonly PlanetRecipe[] = [
  {
    id: 'volcanic', label: BIOME_NAMES[0], centre: 'A volcano with a lava lake in its crater',
    blurb: 'Martian rust plains and black obsidian spirefields round a live volcano, in a sea of glowing lava.',
    swatch: [0xc24a22, 0xff7a1a], body: { size: 0.9, heat: 1.0, density: 3.1 }, values: MARS,
  },
  {
    id: 'desert', label: BIOME_NAMES[1], centre: 'A great mesa with an oasis on top',
    blurb: 'Gold dunes and sandstone buttes round a towering mesa, with one last warm, shallow sea.',
    swatch: [0xe6b866, 0x2fb7b0], accent: 0xe6b866, body: { size: 1.0, heat: 0.75, density: 2.6 },
    values: {
      ...planetWeather('desert'),
      ...SKY_PRESETS['Earthlike'], 'sky.turbidity': 5, 'sky.aurora': 0.35, 'sky.meteors': 1.35, 'weather.cloudCoverage': 0.12, 'weather.fogDensity': 0.00022,
      'terrain.kind': 1, 'terrain.look': 1, 'world.seaKind': 1, 'world.lavaAltitude': 0,
      // A dry world (the owner, 16 November 2026): land almost everywhere, the sea shrunk to
      // a remnant between the dunes. Its rivers, oasis and pools stay.
      'terrain.landShare': 0.85,
      'terrain.islandRadius': 800, 'terrain.coastWobble': 0.26,
      'terrain.volcanoHeight': 230, 'terrain.volcanoRadius': 420, 'terrain.calderaSize': 70, 'terrain.treeCover': 0,
      'terrain.mesaHeight': 95, 'terrain.cragDensity': 0.22, 'terrain.spireHeight': 120,
      'terrain.duneHeight': 16, 'terrain.roughness': 0.3,
    },
  },
  {
    id: 'alpine', label: BIOME_NAMES[2], centre: 'A glacial lake below granite cliffs',
    blurb: 'Fir groves line the lake. Above the meadows, snow holds in the cracks of the granite walls.',
    swatch: [0x5f8a3a, 0x1c5f9a], body: { size: 1.0, heat: 0.4, density: 2.8 },
    values: {
      ...planetWeather('alpine'),
      ...SKY_PRESETS['Earthlike'], 'sky.aurora': 1.05, 'sky.meteors': 1.0, 'weather.cloudCoverage': 0.45, 'weather.fogDensity': 0.0003,
      'terrain.kind': 2, 'terrain.look': 2, 'terrain.snowLine': 0.36, 'world.seaKind': 1, 'world.lavaAltitude': 0,
      'terrain.islandRadius': 800, 'terrain.coastWobble': 0.3,
      'terrain.volcanoHeight': 600, 'terrain.volcanoRadius': 380, 'terrain.calderaSize': 55,
      'terrain.mesaHeight': 330, 'terrain.cragDensity': 0.56, 'terrain.spireHeight': 0,
      'terrain.duneHeight': 0, 'terrain.roughness': 0.5, 'terrain.treeCover': 0,
    },
  },
  {
    id: 'archipelago', label: BIOME_NAMES[3], centre: 'A low green mesa over a turquoise lagoon',
    blurb: 'A small world of sandy islands in turquoise shallows. Bring a hovercraft or a jet.',
    swatch: [0xa6c95e, 0x58ecd8], body: { size: 0.9, heat: 0.5, density: 2.5 },
    values: {
      ...planetWeather('archipelago'),
      ...SKY_PRESETS['Earthlike'], 'sky.aurora': 0.5, 'sky.meteors': 1.0, 'weather.cloudCoverage': 0.3, 'weather.fogDensity': 0.00016,
      'terrain.kind': 1, 'terrain.look': 3, 'world.seaKind': 1, 'world.lavaAltitude': 0,
      // A real archipelago: a medium tile, a modest home island round the landing point,
      // and a scatter of isles across the rest with channels between them (landforms.ts).
      'terrain.planetSize': 1, 'terrain.landShare': 0.3, 'terrain.isles': 9, 'terrain.landforms': 3,
      'terrain.islandRadius': 480, 'terrain.coastWobble': 0.3,
      'terrain.volcanoHeight': 150, 'terrain.volcanoRadius': 220, 'terrain.calderaSize': 60,
      'terrain.mesaHeight': 34, 'terrain.cragDensity': 0.14, 'terrain.spireHeight': 0,
      'terrain.duneHeight': 3, 'terrain.roughness': 0.25, 'terrain.treeCover': 0,
    },
  },
  {
    id: 'ice', label: BIOME_NAMES[4], centre: 'A frozen horn with a tarn at its summit',
    blurb: 'Opaline glaciers wind through deep, wind-carved snow, and only the cliffs are too steep to hold it. Below the frozen summit, a hard sea of ice stretches beneath a low winter sun.',
    swatch: [0xf1f5fa, 0xb8d3d7], accent: 0x7cc4f0, body: { size: 0.5, heat: 0.05, density: 1.2 },
    values: {
      ...planetWeather('ice'),
      ...SKY_PRESETS['Glacial haze'], 'sky.aurora': 1.45, 'sky.meteors': 1.1, 'weather.cloudCoverage': 0.2, 'sun.timeOfDay': 16.0,
      'terrain.kind': 2, 'terrain.look': 4, 'terrain.snowLine': 0.03, 'world.seaKind': 1, 'world.lavaAltitude': 0,
      'terrain.islandRadius': 800, 'terrain.coastWobble': 0.24,
      'terrain.volcanoHeight': 520, 'terrain.volcanoRadius': 400, 'terrain.calderaSize': 70,
      'terrain.mesaHeight': 240, 'terrain.cragDensity': 0.4, 'terrain.spireHeight': 90,
      'terrain.duneHeight': 2, 'terrain.roughness': 0.45, 'terrain.treeCover': 0,
      'terrain.groundCover': 0,
      'world.seaFrozen': true,
    },
  },
  {
    id: 'obsidian', label: BIOME_NAMES[5], centre: 'A glass volcano ringed by giant shards',
    blurb: 'Black glass and needle spires veined with magenta, standing in a sea of lava.',
    swatch: [0x262130, 0xff5a1a], body: { size: 0.8, heat: 0.9, density: 2.4 },
    values: {
      ...planetWeather('obsidian'),
      ...SKY_PRESETS['Violet dusk'],
      // Lava-aligned volcanic atmosphere (#677): rayleighR < rayleighG < rayleighB eliminates
      // long-path green/teal transmission while balanced Rayleigh (1.0) and warm volcanic
      // aerosol (turbidity 3.4, mie 0.0085) sweep from deep smoked indigo-plum at noon through
      // burgundy mid-sky to molten copper-amber and crimson at dusk without noon Mie washout.
      'sky.rayleighR': 13, 'sky.rayleighG': 14.5, 'sky.rayleighB': 28, 'sky.rayleigh': 1.0,
      'sky.turbidity': 3.4, 'sky.mieCoefficient': 0.0085, 'sky.mieDirectionalG': 0.78, 'sky.nightBrightness': 1.15,
      'sky.aurora': 1.15, 'sky.meteors': 1.25, 'weather.cloudCoverage': 0.12, 'weather.fogDensity': 0.00010, 'sun.timeOfDay': 16.3, 'world.atmosphere': worldAtmosphere.def.default,
      // The black glass reflects much less skylight than the other ground palettes.
      'sun.nightSkyFill': 1.8,
      'terrain.kind': 0, 'terrain.look': 5, 'world.seaKind': 0, 'world.lavaAltitude': 0,
      'terrain.islandRadius': 800, 'terrain.coastWobble': 0.28,
      'terrain.volcanoHeight': 600, 'terrain.volcanoRadius': 330, 'terrain.calderaSize': 62,
      'terrain.mesaHeight': 150, 'terrain.cragDensity': 0.3, 'terrain.spireHeight': 300,
      'terrain.duneHeight': 0, 'terrain.roughness': 0.8, 'terrain.treeCover': 0,
      'lava.fissureSpacing': 2.1, 'lava.crust': 0.56, 'lava.crustGlow': 0.25, 'lava.glow': 3.6,
    },
  },
  {
    id: 'badlands', label: BIOME_NAMES[6], centre: 'The tallest butte, with a road spiralling up it',
    blurb: 'Painted red buttes, pale alkali salt flats, dark basalt caprock and sandstone hoodoo canyons.',
    swatch: [0xd27a4a, 0x3fb0a0], body: { size: 1.05, heat: 0.65, density: 2.7 },
    values: {
      ...planetWeather('badlands'),
      ...SKY_PRESETS['Mars day'], 'sky.turbidity': 4, 'sky.aurora': 0.65, 'sky.meteors': 1.2, 'weather.cloudCoverage': 0.2, 'sun.timeOfDay': 15.5,
      'terrain.kind': 1, 'terrain.look': 6, 'world.seaKind': 1, 'world.lavaAltitude': 0,
      'terrain.landShare': 0.85, 'terrain.fords': 1,
      'terrain.islandRadius': 824, 'terrain.coastWobble': 0.3,
      'terrain.volcanoHeight': 330, 'terrain.volcanoRadius': 400, 'terrain.calderaSize': 60,
      'terrain.mesaHeight': 210, 'terrain.cragDensity': 0.58, 'terrain.spireHeight': 150,
      'terrain.duneHeight': 2, 'terrain.roughness': 0.6, 'terrain.treeCover': 0,
    },
  },
  {
    id: 'moon', label: BIOME_NAMES[7], centre: 'A giant impact crater with a central peak',
    blurb: 'Jump a crater rim and glide under a sky full of stars.',
    swatch: [0xa6a6a8, 0x3a3a3e], accent: 0xaab4c8, body: { size: 0.42, heat: 0.32, density: 3.3, parent: 'alpine' },
    values: {
      ...planetWeather('moon'),
      'sky.rayleighR': 5.8, 'sky.rayleighG': 13.5, 'sky.rayleighB': 30, 'sky.rayleigh': 0,
      'sky.turbidity': 0, 'sky.mieCoefficient': 0, 'sky.mieDirectionalG': 0.8,
      'sky.nightBrightness': 3, 'sky.aurora': 0, 'sky.meteors': 0, 'weather.cloudCoverage': 0, 'weather.fogDensity': 0,
      'sun.timeOfDay': 15.2,
      // No sky to meter from: a black sky would push the auto exposure until the dust burns white.
      'sky.autoExposure': 0, 'sky.exposure': 0.28,
      'world.gravity': worldGravity.def.default, 'world.atmosphere': worldAtmosphere.def.default,
      'terrain.kind': 0, 'terrain.look': 7, 'terrain.dry': 1, 'terrain.craters': 0.7,
      'world.seaKind': 1, 'world.lavaAltitude': -80,
      'terrain.landShare': 0.7,
      'terrain.islandRadius': 800, 'terrain.coastWobble': 0.2,
      'terrain.volcanoHeight': 170, 'terrain.volcanoRadius': 460, 'terrain.calderaSize': 120,
      'terrain.mesaHeight': 70, 'terrain.cragDensity': 0.12, 'terrain.spireHeight': 0,
      'terrain.duneHeight': 0, 'terrain.roughness': 0.3, 'terrain.treeCover': 0,
      'terrain.groundCover': 0, 'world.grottos': 0,
    },
  },
  {
    id: 'swamp', label: BIOME_NAMES[8], centre: 'A low reed plateau in the mist',
    blurb: 'Olive mud flats, reed beds and low mesas in warm green haze, round murky water.',
    // Warm and wet: the inner edge of the temperate band, between the dry worlds and the sea.
    swatch: [0x8c8a3a, 0x4a5228], body: { size: 1.25, heat: 0.58, density: 2.2 },
    values: {
      ...planetWeather('swamp'),
      ...SKY_PRESETS['Mire green'], 'sky.aurora': 0.9, 'sky.meteors': 0.8, 'weather.cloudCoverage': 0.56, 'weather.fogDensity': 0.00044, 'world.atmosphere': worldAtmosphere.def.default,
      'sun.timeOfDay': 11,
      // Murky: a tenth of the bed's light is left after 6 m of water, not the clear default's 15 (#77).
      'water.clarity': 6,
      'terrain.kind': 1, 'terrain.look': 8, 'world.seaKind': 1, 'world.lavaAltitude': 0,
      'terrain.landShare': 0.6,
      'terrain.islandRadius': 800, 'terrain.coastWobble': 0.35,
      'terrain.volcanoHeight': 140, 'terrain.volcanoRadius': 440, 'terrain.calderaSize': 90,
      'terrain.mesaHeight': 46, 'terrain.cragDensity': 0.3, 'terrain.spireHeight': 40,
      'terrain.duneHeight': 1, 'terrain.roughness': 0.35, 'terrain.treeCover': 0,
    },
  },
  {
    // Mars (issue 449, #485, graduated to first-class orbiting planet in #698; recipe id stays 'ares'
    // for backward-compatible links): a small cold barren rust desert under a dusty sky. A broad
    // shield volcano with a wide caldera, rift canyons between mesas, old craters softened by dust,
    // frost on the heights, small seas, no rivers, and zero puffy cumulus clouds.
    id: 'ares', label: BIOME_NAMES[9], centre: 'A shield volcano with a caldera you could lose a city in',
    blurb: 'Rust dust, rift canyons, old craters and small seas under a butterscotch sky. The sunsets are blue.',
    // Rift orbits between Desert and Mire. Two captured moonlets cross its sky.
    swatch: [0xc77a44, 0x4a2c20], accent: 0xe07b42, body: { size: 0.65, heat: 0.62, density: 3.93, moonlets: 2 },
    values: {
      ...planetWeather('ares'),
      ...SKY_PRESETS['Mars blue'], 'sky.aurora': 0.2, 'sky.meteors': 1.4,
      'weather.cloudCoverage': 0,
      'world.gravity': worldGravity.def.default, 'world.atmosphere': worldAtmosphere.def.default, 'world.grottos': 0,
      'terrain.kind': 0, 'terrain.look': 9, 'terrain.dry': 0, 'terrain.marsOceans': 1, 'terrain.craters': 0.55,
      'world.seaKind': 1, 'world.lavaAltitude': -65,
      'terrain.landShare': 0.75,
      'terrain.islandRadius': 800, 'terrain.coastWobble': 0.22,
      // The shield: low for its width (the widest the terrain allows), with a caldera a quarter of its radius across.
      'terrain.volcanoHeight': 300, 'terrain.volcanoRadius': 480, 'terrain.calderaSize': 120,
      'terrain.mesaHeight': 130, 'terrain.cragDensity': 0.26, 'terrain.spireHeight': 0,
      'terrain.duneHeight': 7, 'terrain.roughness': 0.42, 'terrain.treeCover': 0,
      'terrain.groundCover': 0,
      // Frost on the summit and the highest rims only.
      'terrain.snowLine': 0.72,
    },
  },
]

const PLANETS_BY_ID = new Map<string, PlanetRecipe>()
export const recipeKeys = new Set<string>()
for (let i = 0; i < PLANETS.length; i++) {
  const planet = PLANETS[i]
  PLANETS_BY_ID.set(planet.id, planet)
  for (const key in planet.values) recipeKeys.add(key)
}

export function planetById(id: string | null | undefined): PlanetRecipe | undefined {
  if (!id) return undefined
  const direct = PLANETS_BY_ID.get(id)
  if (direct) return direct
  const lower = id.toLowerCase()
  if (lower === 'kalraith') return PLANETS_BY_ID.get('volcanic')
  if (lower === 'mars' || lower === 'rift') return PLANETS_BY_ID.get('ares')
  return undefined
}

/**
 * Recipes the lobby does not offer. Their recipes still resolve for saves, links and rooms.
 * The merged worlds come from the one merge map (shared/recipes.ts MERGED_WORLDS): Obsidian is
 * the obsidian country of the Fire world (#690) and the Badlands are a region of Rift (#746, #1097).
 */
export const LOBBY_ORBIT_HIDDEN: ReadonlySet<string> = new Set([...Object.keys(MERGED_WORLDS)])

/** The destinations offered in the lobby galaxy and flat selector. */
export function lobbyOrbitPlanets(): readonly PlanetRecipe[] {
  return PLANETS.filter(planet => !LOBBY_ORBIT_HIDDEN.has(planet.id))
}

/** The lobby's orbits from the sun out. A moon shares its parent's lane. */
export function solarOrder(bodies: readonly (PlanetBody & { id?: string; roomOrbit?: unknown })[], count = bodies.length) {
  const indices = Array.from({ length: count }, (_, index) => index).filter(index => !bodies[index].roomOrbit)
  const parentOf = (i: number) => {
    const id = bodies[i].parent
    const p = id === undefined ? -1 : bodies.findIndex((b, j) => j < count && j !== i && b.id === id && b.parent === undefined)
    return p < 0 ? undefined : p
  }
  const moons = new Map<number, number[]>()
  for (const i of indices) { const p = parentOf(i); if (p !== undefined) moons.set(p, [...(moons.get(p) ?? []), i]) }
  const isMoon = (i: number) => parentOf(i) !== undefined
  const order = indices.filter(i => !isMoon(i)).sort((a, b) => bodies[b].heat - bodies[a].heat || a - b)
  return { indices, order, moons, isMoon }
}
