/**
 * Planet recipes: the kinds of world a player can pick in the lobby.
 *
 * A world is three small things: a recipe id, a seed, and any slider the host has moved
 * since. All of it travels as ordinary shared parameters, so every client rebuilds the
 * identical island locally and nothing is downloaded. A recipe is just a named set of
 * parameter values: picking one applies them through the registry, exactly as if the host
 * had dragged each slider.
 *
 * The server consumes the recipe data separately from client slider registration.
 */
import { recipeIdForLook } from '../../shared/recipes'
import { defaultForChannel, params, type ParamSource, type ParamValue, worldNameSeed, worldSeed } from '../../shared/params'
import { randomNameSeed, seedName, worldName } from './worldName'
import { wrapHour } from './sky/skyMath'
import { ISLAND_SIZES, PLANETS, planetById, recipeKeys, type IslandSize, type PlanetRecipe } from './planetRecipes'
export * from './planetRecipes'
// Imported for their side effect: they register the sliders the recipes set.
import './sky/skyParams'
import './terrain/settings'
import './weather/fog'
import './weather/fogMap'
import './weather/params'
// Registers the water's sliders, among them world.seaFrozen once the liquids work defines it.
import './water/params'
import '../fx/params'

/** A fresh seed for a newly picked planet. Not used for generation itself, so Math.random is fine. */
export function randomSeed(): number {
  return 1 + Math.floor(Math.random() * 999998)
}

/**
 * Make the current world this planet: apply the recipe, then the seed, through the
 * registry, so sliders, the terrain and the network all see it. Returns the seed used.
 */
export function applyPlanet(
  id: string, seed?: number, options: { size?: IslandSize; source?: ParamSource; nameSeed?: number; timeOfDay?: number } = {},
): number {
  // A newly rolled world gets a name of its own. A given seed (a link, a saved session)
  // keeps the name that seed has always given, unless the caller names it.
  const nameSeed = options.nameSeed ?? (seed === undefined ? randomNameSeed() : 0)
  seed ??= randomSeed()
  const recipe = planetById(id) ?? PLANETS[0]
  const source = options.source ?? 'local'
  // One snapshot: defaults for everything a recipe could have moved, then this recipe.
  const values: Record<string, ParamValue> = {}
  for (const id of recipeKeys) {
    const def = params.get(id)?.def
    if (def) values[id] = def.default as ParamValue
  }
  const timeOverride = options.timeOfDay !== undefined && Number.isFinite(options.timeOfDay)
    ? { 'sun.timeOfDay': wrapHour(options.timeOfDay) }
    : {}
  params.applySnapshot({ ...values, ...recipe.values, ...timeOverride }, source)
  if (options.size) params.set('terrain.islandRadius', ISLAND_SIZES[options.size], source)
  params.set(worldSeed.def.id, seed, source)
  params.set(worldNameSeed.def.id, nameSeed, source)
  return seed
}

let cachedPlanetLook: unknown = Symbol('uninit')
let cachedPlanetRecipe: PlanetRecipe = PLANETS[0]
let cachedLookParam = params.get('terrain.look')
let cachedNameSeed = NaN
let cachedWorldSeed = NaN
let cachedWorldTitle = ''

/** The recipe whose look matches the current world, for labels and share links. */
export function currentPlanet(): PlanetRecipe {
  if (!cachedLookParam) cachedLookParam = params.get('terrain.look')
  const look = cachedLookParam?.value
  if (look !== cachedPlanetLook) {
    cachedPlanetLook = look
    cachedPlanetRecipe = PLANETS.find((p) => p.id === recipeIdForLook(look)) ?? PLANETS[0]
  }
  return cachedPlanetRecipe
}

// ---------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------

/** The name a terrain seed gave before names had their own setting. Prefer `currentWorldName`. */
export const planetName = seedName

/** The current world's name, from its name setting (see `world.nameSeed`). */
export function currentWorldName(): string {
  const ns = worldNameSeed.value
  const ws = worldSeed.value
  if (ns !== cachedNameSeed || ws !== cachedWorldSeed) {
    cachedNameSeed = ns
    cachedWorldSeed = ws
    cachedWorldTitle = worldName(ns, ws)
  }
  return cachedWorldTitle
}

/** A biome's name as the second line under a world's name: "alpine", "mire". */
export function biomeLine(recipe: PlanetRecipe): string {
  return recipe.label.toLowerCase()
}

// ---------------------------------------------------------------------------------------
// Share links
// ---------------------------------------------------------------------------------------

/**
 * The current world as a short string for a link: the recipe id, the seed, and settings
 * that differ from the recipe or whose defaults depend on which channel opens the link.
 */
export function encodeWorld(): string {
  const recipe = currentPlanet()
  const world = params.snapshot('world')
  const changed: string[] = []
  for (const id of Object.keys(world).sort()) {
    // The seed is a field of its own; the day clock's anchor is a moment, not part of the world.
    if (id === worldSeed.def.id || id === 'sun.dayEpoch') continue
    const def = params.get(id)!.def
    const recipeValue = recipe.values[id]
    const variesByChannel = recipeValue === undefined && def.betaDefault !== undefined &&
      def.betaDefault !== defaultForChannel(def, 'production')
    if (world[id] !== (recipeValue ?? def.default) || variesByChannel) changed.push(`${id}=${world[id]}`)
  }
  return [recipe.id, worldSeed.value, ...(changed.length ? [changed.join(',')] : [])].join('.')
    // The overrides contain dots (parameter ids): keep the first two fields unambiguous.
    .replace(/^([^.]+)\.(\d+)\./, '$1.$2~')
}

/** Apply a world link and return its explicit preview values for use after session restore. */
export function applyWorldLink(text: string, source: ParamSource = 'preset'): Record<string, ParamValue> | null {
  const m = /^([a-z]+)\.(\d+)(?:~(.*))?$/.exec(text.trim())
  if (!m) return null
  const recipe = planetById(m[1])
  if (!recipe) return null
  applyPlanet(recipe.id, Number(m[2]), { source })
  const previewValues: Record<string, ParamValue> = {}
  if (m[3]) {
    for (const pair of m[3].split(',')) {
      const i = pair.indexOf('=')
      if (i <= 0) continue
      const id = pair.slice(0, i)
      const raw = pair.slice(i + 1)
      // Only shared world sliders may come from a link.
      const param = params.get(id)
      if (param?.def.scope !== 'world') continue
      params.set(id, raw === 'true' ? true : raw === 'false' ? false : Number(raw), source)
      if (param.def.betaDefault !== undefined) previewValues[id] = param.value
    }
  }
  // Ordinary planet selection preserves unrelated manual settings. A world link opens
  // its own settings, so omitted preview values start from the destination defaults.
  for (const { def, value } of params.all()) {
    if (def.scope !== 'world' || def.betaDefault === undefined || value === def.default) continue
    if (recipe.values[def.id] === undefined && previewValues[def.id] === undefined) params.set(def.id, def.default, source)
  }
  return previewValues
}

/** Apply a string made by `encodeWorld`. Returns false if it is not one. */
export function decodeWorld(text: string, source: ParamSource = 'preset'): boolean {
  return applyWorldLink(text, source) !== null
}

/** A link that opens this exact world. */
export function shareLink(base: string = typeof location !== 'undefined' ? location.origin + location.pathname : ''): string {
  return `${base}?world=${encodeURIComponent(encodeWorld())}`
}
