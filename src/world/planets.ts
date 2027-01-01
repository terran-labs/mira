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
import { randomSeed } from '../../shared/publicWorldIdentity'
import { recipeIdForLook } from '../../shared/recipes'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { LINK_VERSION_KEY, currentLinkVersion, linkRowsFor, linkVersionValues, matchingLinkVersion, parseLinkVersion } from '../../shared/worldLinkVersion'
import { params, type ParamSource, type ParamValue, VOLCANIC_SKY_SETTINGS, worldNameSeed, worldSeed } from '../../shared/params'
import { terrainGridStep } from '../../shared/previewParams'
import { flashSwitches } from '../core/flashSwitches'
import { noteNewerWorld } from '../core/newerLink'
import { randomNameSeed, seedName, worldName } from './worldName'
import { wrapHour } from './sky/skyMath'
import { ISLAND_SIZES, PLANETS, planetById, recipeKeys, type IslandSize, type PlanetRecipe } from './planetRecipes'
export * from './planetRecipes'
// Imported for their side effect: they register the sliders the recipes set.
import './sky/skyParams'
import './curve'
import { KIND_ALPINE, TERRAIN_PARAM_IDS } from './terrain/settings'
import './weather/fog'
import './weather/fogMap'
import './weather/params'
// Registers the water's sliders, among them world.seaFrozen once the liquids work defines it.
import './water/params'
import '../fx/params'
// Known from the start: a room or a link may say how many of these plants stand before the file that draws them has loaded.
import '../../shared/obsidianFloraParams'

const WORLD_LINK_RE = /^([a-z]+)\.(\d+)(?:~(.*))?$/
// Space bases, volcanic skies and heightfield spacing reset with the recipe: a previous world must not leak them
// onto the next world picked in the same visit (#542, #1352).
const RECIPE_KEYS: readonly string[] = [...recipeKeys, 'world.spaceBases', terrainGridStep.def.id, 'weather.volcanicSkyRegime', ...VOLCANIC_SKY_SETTINGS]
const ALPINE_SIERRA_REVISION = ALPINE_SIERRA_SETTINGS['terrain.alpineRevision']
/** Use the previous biome when selecting a recipe, including after relief slider edits. */
export function hasAlpineWorldSettings(): boolean {
  return params.get('terrain.kind')?.value === KIND_ALPINE
    && (currentPlanet().id === 'alpine' || params.get('terrain.alpineAscent')?.value === 1)
}

/**
 * Mark a world code written now with the current link version (#827), when a versioned setting can
 * apply to its biome, so it keeps opening this version's ground. Codes that already carry one are kept.
 */
export function stampLinkVersion(code: string): string {
  const recipe = /^([a-z0-9]+)\./.exec(code)?.[1]
  if (!recipe || !linkRowsFor(recipe, true).length || new RegExp(`(?:~|,)${LINK_VERSION_KEY}=`).test(code)) return code
  return `${code}${code.includes('~') ? ',' : '~'}${LINK_VERSION_KEY}=${currentLinkVersion()}`
}

/** Use only when an entry creates a world, before it becomes an ordinary versioned link. */
export function freshAlpineWorldCode(code: string): string {
  if (code.startsWith('alpine.') && !/(?:~|,)terrain\.alpineRevision=/.test(code)) {
    code += (code.includes('~') ? ',' : '~') + `terrain.alpineRevision=${ALPINE_SIERRA_REVISION}`
  }
  return stampLinkVersion(code)
}

export { randomSeed } from '../../shared/publicWorldIdentity'

/**
 * Make the current world this planet: apply the recipe, then the seed, through the
 * registry, so sliders, the terrain and the network all see it. Returns the seed used.
 * `fresh` makes a new Alpine; `currentGround` only orders the current Alpine ground, for a
 * room known to stand on it, and leaves everything else to the room (#1481).
 */
export function applyPlanet(
  id: string, seed?: number, options: { size?: IslandSize; source?: ParamSource; nameSeed?: number; timeOfDay?: number; fresh?: boolean; currentGround?: boolean; resetWorld?: boolean } = {},
): number {
  // A newly rolled world gets a name of its own. A given seed (a link, a saved session)
  // keeps the name that seed has always given, unless the caller names it.
  const nameSeed = options.nameSeed ?? (seed === undefined ? randomNameSeed() : 0)
  const resolvedSeed = seed !== undefined && Number.isFinite(seed) ? Math.min(999999, Math.max(1, Math.round(seed))) : randomSeed()
  seed = resolvedSeed
  const recipe = planetById(id) ?? PLANETS[0]
  const source = options.source ?? 'local'
  // One snapshot: defaults for everything the target world should reset, then this recipe.
  const values: Record<string, ParamValue> = {}
  if (options.resetWorld) {
    // Switching to another world clears every shared world setting back to its registry default
    // before applying the destination recipe, while leaving all client preferences untouched.
    for (const { def, value } of params.all()) {
      if (def.scope !== 'world' || def.id === worldSeed.def.id || def.id === worldNameSeed.def.id || def.id === 'sun.dayEpoch') continue
      if (value !== def.default) values[def.id] = def.default
    }
  } else {
    for (let i = 0; i < RECIPE_KEYS.length; i++) {
      const k = RECIPE_KEYS[i]
      const def = params.get(k)?.def
      if (def) values[k] = def.default as ParamValue
    }
    // A selection from Alpine resets its world options alongside the normal recipe keys.
    // Keep the old recipe as the baseline for sparse links and old worlds.
    if (hasAlpineWorldSettings()) {
      for (const k of [...Object.keys(ALPINE_SIERRA_SETTINGS), 'sun.dayLength']) {
        const def = params.get(k)?.def
        if (def?.scope === 'world') values[k] = def.default as ParamValue
      }
    }
  }
  Object.assign(values, recipe.values)
  const sierra = options.fresh && recipe.id === 'alpine'
  if (sierra) Object.assign(values, freshAlpineSettings())
  else if (options.currentGround && recipe.id === 'alpine') {
    // A public proposal has the mountains, so its opening hour must match them too.
    Object.assign(values, currentAlpineGround())
    values['sun.timeOfDay'] = ALPINE_SIERRA_SETTINGS['sun.timeOfDay']
  }
  // Only apply an explicit ?gridStep=2 or ?gridStep=4 visit switch here; fresh worlds and public
  // rooms stay at 4 m by default so Desktop hosts never force 2 m onto joining phones (#1352).
  if (flashSwitches.gridStep !== null) {
    values[terrainGridStep.def.id] = flashSwitches.gridStep
  }
  if ((!sierra || ALPINE_SIERRA_SETTINGS['sun.timeOfDay'] === undefined)
      && options.timeOfDay !== undefined && Number.isFinite(options.timeOfDay)) {
    values['sun.timeOfDay'] = wrapHour(options.timeOfDay)
  }
  params.applySnapshot(values, source)
  if (options.size) params.set('terrain.islandRadius', ISLAND_SIZES[options.size], source)
  params.set(worldSeed.def.id, seed, source)
  params.set(worldNameSeed.def.id, nameSeed, source)
  return seed
}

/** A new ordinary world runs its orbital day, including when entered from a frozen study. */
export function freshAlpineSettings(): Record<string, ParamValue> {
  return { ...ALPINE_SIERRA_SETTINGS, 'sun.dayLength': params.get('sun.dayLength')!.def.default }
}

/** The settings of the current Alpine that shape its ground, without its light, weather or water. */
export function currentAlpineGround(): Record<string, number> {
  return Object.fromEntries(Object.entries(ALPINE_SIERRA_SETTINGS).filter(([id]) => TERRAIN_PARAM_IDS.has(id)))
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
    cachedPlanetRecipe = planetById(recipeIdForLook(look)) ?? PLANETS[0]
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
 * that differ from the recipe or unified defaults.
 */
export function encodeWorld(): string {
  const recipe = currentPlanet()
  const world = params.snapshot('world')
  // Sierra Alpine (rev 1+) diffs against ALPINE_SIERRA_SETTINGS and emits terrain.alpineRevision=N
  // as the compact preset marker, keeping Alpine invite URLs inside QR v10 capacity (#793, #762).
  const rev = world['terrain.alpineRevision']
  const alpineSierra = recipe.id === 'alpine' && typeof rev === 'number' && rev >= 1 && rev <= ALPINE_SIERRA_REVISION
  const changed: string[] = []
  // Versioned settings (#827): name the newest link version whose values this world has, so an older
  // world shared now keeps a short marker (or none, at version 0) instead of naming each setting. When
  // no version matches, the link names the current version and the settings that differ from it.
  const version = matchingLinkVersion(recipe.id, alpineSierra, id => world[id]) ?? currentLinkVersion()
  const versioned = new Map(Object.entries(linkVersionValues(recipe.id, alpineSierra, version)))
  for (const id of Object.keys(world).sort()) {
    // The seed is a field of its own; the day clock's anchor is a moment, not part of the world.
    if (id === worldSeed.def.id || id === 'sun.dayEpoch') continue
    if (alpineSierra && id === 'terrain.alpineRevision') {
      changed.push(`${id}=${world[id]}`)
      continue
    }
    const def = params.get(id)!.def
    const baseline = versioned.has(id) ? versioned.get(id)
      : alpineSierra && Object.hasOwn(ALPINE_SIERRA_SETTINGS, id)
        ? ALPINE_SIERRA_SETTINGS[id]
        : (recipe.values[id] ?? def.default)
    if (world[id] !== baseline) changed.push(`${id}=${world[id]}`)
  }
  if (version > 0) changed.push(`${LINK_VERSION_KEY}=${version}`)
  const base = `${recipe.id}.${worldSeed.value}`
  return changed.length ? `${base}~${changed.join(',')}` : base
}

/**
 * True when a world link carries a version marker newer than this build's table (#1036): it was
 * written by a Mira that knows versioned settings this one does not. A link names only what
 * differs from a fresh world, so this build could not even tell which settings it is missing.
 */
export function worldLinkIsNewer(text: string): boolean {
  const settings = WORLD_LINK_RE.exec(text.trim())?.[3]
  if (!settings) return false
  const marker = `${LINK_VERSION_KEY}=`
  for (const pair of settings.split(',')) {
    if (pair.startsWith(marker) && parseLinkVersion(pair.slice(marker.length)) > currentLinkVersion()) return true
  }
  return false
}

/** Apply a world link and return the world values it set (its own, the Sierra preset and its versioned settings) for use after session restore. */
export function applyWorldLink(text: string, source: ParamSource = 'preset'): Record<string, ParamValue> | null {
  const m = WORLD_LINK_RE.exec(text.trim())
  if (!m) return null
  const recipe = planetById(m[1])
  if (!recipe) return null
  // A link from a newer Mira is not opened on lowered ground (#1036): nothing is applied, and the
  // update notice offers the reload.
  if (worldLinkIsNewer(text)) { noteNewerWorld(); return null }
  applyPlanet(recipe.id, Number(m[2]), { source })
  const pairs: [string, ParamValue][] = []
  let alpineSierra = false
  // A link with no version marker is version 0: the ground it opened on v26.12.2307 (#827).
  let linkVersion = 0
  if (m[3]) {
    for (const pair of m[3].split(',')) {
      const i = pair.indexOf('=')
      if (i <= 0) continue
      const id = pair.slice(0, i)
      const raw = pair.slice(i + 1)
      if (id === LINK_VERSION_KEY) { linkVersion = parseLinkVersion(raw); continue }
      // Only shared world sliders may come from a link.
      const param = params.get(id)
      if (param?.def.scope !== 'world') continue
      let value: ParamValue
      if (typeof param.def.default === 'boolean') {
        const s = raw.trim().toLowerCase()
        if (s === 'true' || s === '1') value = true
        else if (s === 'false' || s === '0') value = false
        else continue
      } else {
        const trimmed = raw.trim()
        if (!trimmed) continue
        const n = Number(trimmed)
        if (!Number.isFinite(n)) continue
        value = n
      }
      pairs.push([id, value])
      if (recipe.id === 'alpine' && id === 'terrain.alpineRevision') {
        alpineSierra = typeof value === 'number' && value >= 1 && value <= ALPINE_SIERRA_REVISION
      }
    }
  }
  const linkedValues: Record<string, ParamValue> = {}
  if (alpineSierra) {
    // Expand the canonical Sierra preset first so compact links (rev 1 & rev 2) and legacy verbose
    // links both restore every Sierra setting, with explicit URL overrides (and exact revision) winning below (#793).
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
      const param = params.get(id)
      if (param?.def.scope !== 'world') continue
      params.set(id, value, source)
      linkedValues[id] = param.value
    }
  }
  // Versioned settings at the values this link's version had; settings it names outright win below.
  for (const [id, value] of Object.entries(linkVersionValues(recipe.id, alpineSierra, linkVersion))) {
    const param = params.get(id)
    if (param?.def.scope !== 'world') continue
    params.set(id, value, source)
    linkedValues[id] = param.value
  }
  for (const [id, value] of pairs) {
    const param = params.get(id)!
    params.set(id, value, source)
    linkedValues[id] = param.value
  }
  // Ordinary planet selection preserves unrelated manual settings. A world link opens
  // its own settings, so omitted world values start from the destination defaults.
  for (const { def, value } of params.all()) {
    if (def.scope !== 'world' || def.id === worldSeed.def.id || def.id === worldNameSeed.def.id || def.id === 'sun.dayEpoch' || value === def.default) continue
    if (recipe.values[def.id] === undefined && linkedValues[def.id] === undefined) params.set(def.id, def.default, source)
  }
  return linkedValues
}

/** Apply a string made by `encodeWorld`. Returns false if it is not one. */
export function decodeWorld(text: string, source: ParamSource = 'preset'): boolean {
  return applyWorldLink(text, source) !== null
}

/** A link that opens this exact world. */
export function shareLink(base: string = typeof location !== 'undefined' ? location.origin + location.pathname : ''): string {
  return `${base}?world=${encodeURIComponent(encodeWorld())}`
}
