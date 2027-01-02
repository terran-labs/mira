import { RECIPE_IDS } from '../../../shared/recipes'
import { GAMEPLAY_STATES } from '../../audio/score/soundscapes'
import { ATMOSPHERE_CAMERA_IDS, DEFAULT_ATMOSPHERE_PLANET, normalizeAtmospherePlanet } from './atmospherePresets'
import { FORMER_NAMES, sections } from './routes'
import {
  parseSpaceBasesState,
  SPACE_BASE_DESIGN_IDS,
  SPACE_BASE_LIGHTING_IDS,
  SPACE_BASE_MODES,
  SPACE_BASE_VEHICLE_IDS,
} from './spaceBasesState'

/**
 * The UFO Studies' link keys: the shape bench (class, form, wseed, scale, style, lod), the mist
 * board, the arrival, departure, idle and beam studies, and the GPU timing switch, as read by
 * ufoStudies.ts and world/ufo/motion/labStudies.ts. A key a study adds must be added here too.
 */
export const UFO_STUDY_KEYS: ReadonlySet<string> = new Set([
  'u.act', 'u.arrival', 'u.at', 'u.bat', 'u.bcraft', 'u.bseed', 'u.class', 'u.craft', 'u.depart', 'u.fight', 'u.form',
  'u.gpu', 'u.heavy', 'u.idle', 'u.lod', 'u.mist', 'u.scale', 'u.seed', 'u.style', 'u.surface', 'u.tat', 'u.wseed',
])

/** Translate the public entry into the existing workbench query. This module loads with the portal. */
export function forgeRoute(query: URLSearchParams): URLSearchParams {
  const slug = query.get('forge')?.trim().toLowerCase()
  const result = new URLSearchParams()
  if (slug === undefined) return result
  const exhibit = slug === 'hover-sub' ? 'hover-sub-morph' : slug === 'splashes' ? 'water-splashes' : slug
  const studies = ['jet-headlights', 'buggy-headlights', 'hover-sub-morph']
  const section = studies.includes(exhibit) ? 'vehicles'
    : slug === 'hidden-gems' ? 'hidden gems'
    : slug === 'shareable-links' || slug === 'links' || slug === 'aliases' || slug === 'vanity-links' ? 'shareable links'
    : slug === 'volcanoes' ? 'planets'
    : slug === 'atmosphere' || slug === 'atmospheric-studies' || slug === 'skies' ? 'atmosphere'
    : slug === 'space-bases' || slug === 'spacebases' || slug === 'arrival-court' ? 'space bases'
    : slug === 'audio' || slug === 'music' || slug === 'soundscapes' ? 'audio'
    : exhibit === 'water-splashes' ? 'effects'
    : sections.find(name => name.toLowerCase() === (FORMER_NAMES[slug] ?? slug))?.toLowerCase() ?? 'in this build'
  result.set('section', section)
  const choice = (key: string, choices: readonly string[], fallback?: string) => {
    const raw = query.get(key)
    const value = raw !== null && choices.includes(raw) ? raw : fallback
    if (value !== undefined) result.set(key, value)
  }
  const number = (key: string, min: number, max: number, integer = false) => {
    const raw = query.get(key)
    if (!raw?.trim()) return
    const value = Number(raw)
    if (Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value))) result.set(key, String(value))
  }
  const id = (key: string) => {
    const value = query.get(key)
    if (value && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value)) result.set(key, value)
  }
  /** An animal's name as the game spells it. The page takes it only if the family has one of that name. */
  const name = (key: string) => {
    const value = query.get(key)
    if (value && /^[a-z0-9][a-z0-9 .,'-]{0,59}$/i.test(value)) result.set(key, value)
  }
  if (section === 'planets') {
    choice('planet', RECIPE_IDS, query.get('planet') === 'mire' ? 'swamp' : 'volcanic')
    choice('volcano', ['breached-caldera', 'rift-spine', 'sector-collapse', 'basalt-trap', 'spire-crown', 'stock'], 'breached-caldera')
    choice('camera', ['hero', 'overview', 'rim', 'ground', 'horizon', 'map'])
    choice('display', ['surface', 'wire', 'slope', 'contour'])
    choice('roads', ['0', '1']); choice('flows', ['0', '1'])
    number('seed', 1, 999998, true); number('hour', 0, 23.75)
    number('height', 0.4, 1.6); number('angle', -180, 180); number('sharpness', 0, 1)
    number('erosion', 0, 1); number('vents', 0, 12, true); number('depth', 0, 1)
  } else if (section === 'atmosphere') {
    const normalized = normalizeAtmospherePlanet(query.get('planet'))
    result.set('planet', normalized ?? DEFAULT_ATMOSPHERE_PLANET)
    id('style')
    choice('camera', ATMOSPHERE_CAMERA_IDS)
    number('seed', 1, 999998, true)
    number('hour', 0, 23.75)
  } else if (section === 'space bases') {
    choice('archetype', SPACE_BASE_DESIGN_IDS, slug === 'arrival-court' ? 'arrival-court' : undefined)
    const rawBiome = query.get('biome') === 'mire' ? 'swamp' : query.get('biome')
    if (rawBiome !== null && (RECIPE_IDS as readonly string[]).includes(rawBiome)) {
      result.set('biome', rawBiome)
    }
    choice('vehicle', SPACE_BASE_VEHICLE_IDS)
    const { config } = parseSpaceBasesState(query)
    if (config) result.set('config', String(config))
    choice('mode', SPACE_BASE_MODES)
    choice('lod', ['0', '1', '2', '3'])
    choice('lighting', SPACE_BASE_LIGHTING_IDS)
    number('seed', 1, 999998, true)
  } else if (section === 'audio') {
    const rawWorld = query.get('world') === 'mire' ? 'swamp' : query.get('world')
    if (rawWorld === 'lobby' || (rawWorld !== null && (RECIPE_IDS as readonly string[]).includes(rawWorld))) {
      result.set('world', rawWorld)
    }
    choice('variation', ['0', '1', '2', '3'])
    choice('state', GAMEPLAY_STATES.map(s => s.id))
    number('seed', 1, 999998, true)
  } else if (section === 'vehicles') {
    if (studies.includes(exhibit)) result.set('vehicle', exhibit)
    else id('vehicle')
    id('group'); id('design')
    switch (result.get('vehicle')) {
      case 'jet-headlights':
        choice('scheme', ['cheek-chin', 'boom-nose', 'dual-slit', 'wing-root', 'nose-intake', 'stock'])
        choice('pair', ['0', '1']); choice('angle', ['front', 'nose', 'side', 'chase', 'pilot'])
        break
      case 'buggy-headlights':
        choice('variant', ['nacelle', 'slit', 'twin']); choice('lights', ['0', '1'])
        choice('env', ['day', 'dusk', 'deep']); choice('view', ['nose', 'front', 'side', 'pair']); choice('beam', ['cool', 'warm'])
        break
      case 'hover-sub-morph':
        choice('scheme', ['mantle', 'dive', 'veil', 'lantern', 'lantern-shroud', 'lantern-venturi', 'lantern-keel', 'venturi-wrap', 'venturi-intake', 'venturi-trim', '0', '1', '2', '3'],
          query.has('scheme') ? 'mantle' : 'venturi-wrap')
        choice('env', ['surface', 'underwater']); number('morph', 0, 100)
        break
    }
  } else if (section === 'ufo studies') {
    // The studies' own selectors, so a link can open a particular shape or finish. Only the keys
    // the studies read are forwarded; their page validates each value against its own lists.
    for (const [key, value] of query) {
      if (UFO_STUDY_KEYS.has(key) && /^-?[a-z0-9][a-z0-9.+-]{0,39}$/.test(value)) result.set(key, value)
    }
  } else if (section !== 'in this build') {
    if (exhibit === 'water-splashes') {
      result.set('item', 'water-splashes')
      choice('look', ['1', '2', '3'])
      choice('trigger', ['omega-entry', 'buggy-entry', 'upward-breach'])
      choice('pulse', ['0', '1'])
      choice('cycle', ['0', '1'])
      choice('slow', ['0', '1'])
      choice('biome', RECIPE_IDS, query.get('biome') === 'mire' ? 'swamp' : undefined)
    } else {
      id('item'); choice('biome', RECIPE_IDS); choice('lineup', ['0', '1'])
      if (section === 'npcs') { name('who'); choice('planet', RECIPE_IDS); id('pose'); id('view'); choice('detail', ['near', 'middle', 'far']); choice('shapes', ['desktop', 'phone']); choice('light', ['day', 'night', 'own']); choice('show', ['coat', 'skeleton']) }
    }
  }
  return result
}
