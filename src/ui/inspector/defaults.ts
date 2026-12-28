/**
 * What "back to default" means for a setting, in one place.
 *
 * Most settings go back to their registry default (shared/params.ts). A few start somewhere
 * that depends on this device, another setting, or the active biome recipe, and their reset
 * must return them there, not to the raw number in their declaration:
 *  - Tint: each glass style has its own measured tint (glassMaterial.ts).
 *  - Show new chat over the game: off on touch-first devices (chat/overlayPreference.ts).
 *  - World settings overridden by the active biome recipe (planetRecipes.ts, ALPINE_SIERRA_SETTINGS)
 *    and the planet's orbital day length (`sun.dayLength`, dayCycle.ts).
 * A row can also be given its own default by whoever builds it (the Performance card's
 * fine-tune rows return to the quality level's value); see `ResetTarget`.
 *
 * Nothing here changes a value. Resetting goes through the same setter as dragging, so a
 * shared setting obeys the host's lock exactly as an edit would.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../../shared/alpineSierra'
import { params, type ParamValue } from '../../../shared/params'
import { recipeIdForLook } from '../../../shared/recipes'
import { planetById } from '../../world/planetRecipes'
import { planetDayLength } from '../../world/sky/dayCycle'
import { defaultTint } from '../glassMaterial'
import { touchFirst } from '../chat/overlayPreference'
import type { PropertyDef } from './model'

const ALPINE_SIERRA_REVISION = ALPINE_SIERRA_SETTINGS['terrain.alpineRevision']

/** Settings whose default is worked out at the moment of asking. */
const DEVICE_DEFAULTS: Record<string, () => ParamValue> = {
  'hud.surfaceCoverage': () => defaultTint(),
  'chat.overlay': () => !touchFirst(),
}

/**
 * Registered values a row shows but a reset must not touch, with the reason; their rows keep
 * the empty slot. The world's name is given to each new world (a generated name seed), so it
 * is never "at its default" and is an identity, like a player's name, not a preference.
 *
 * The seed and the biome are the planet itself, given to each new world in the same way (#964).
 * Counting them as changes made "Reset 2 changes" set the seed to 1 and the biome to Volcanic,
 * which replaced the planet for everyone in the room. A player changes either on its own row.
 */
export const NOT_RESET: Readonly<Record<string, string>> = {
  'world.nameSeed': 'the world’s name, given to each new world',
  'world.seed': 'the planet’s seed, given to each new world',
  'terrain.look': 'the planet’s biome, chosen with the world',
  // A picker that applies a sky preset and returns to 0: an action, not a value to go back to.
  'sky.preset': 'an action that applies a sky preset',
}

/**
 * The active biome recipe's default for a shared world setting, or undefined when the setting is
 * client-scoped, selects the biome itself (`terrain.look`), has no active recipe (custom look),
 * or is not overridden by the active recipe.
 */
export function worldRecipeDefault(
  def: Pick<PropertyDef, 'id' | 'default'> & { scope?: PropertyDef['scope'] },
): ParamValue | undefined {
  if (def.scope === 'client' || def.id === 'terrain.look') return undefined
  const look = params.get('terrain.look')?.value
  const recipe = planetById(recipeIdForLook(look))
  if (!recipe) return undefined
  if (def.id === 'sun.dayLength') return planetDayLength(recipe.id)
  if (recipe.id === 'alpine') {
    const rev = params.get('terrain.alpineRevision')?.value
    const ascent = params.get('terrain.alpineAscent')?.value
    const sierra = (typeof rev === 'number' && rev >= 1 && rev <= ALPINE_SIERRA_REVISION) || ascent === 1
    if (sierra && Object.hasOwn(ALPINE_SIERRA_SETTINGS, def.id)) {
      return ALPINE_SIERRA_SETTINGS[def.id]
    }
  }
  return Object.hasOwn(recipe.values, def.id) ? recipe.values[def.id] : undefined
}

/** The value a reset of this setting restores, as stored (not as shown). */
export function defaultOf(
  def: Pick<PropertyDef, 'id' | 'default'> & { scope?: PropertyDef['scope'] },
): ParamValue {
  const device = DEVICE_DEFAULTS[def.id]
  if (device) return device()
  const recipe = worldRecipeDefault(def)
  if (recipe !== undefined) return recipe
  return def.default
}

/**
 * A row's own idea of its default, for a builder that knows better than the registry. `value`
 * is the stored value a reset restores, or undefined while there is none; `apply` performs the
 * reset when restoring is more than setting one value (clearing a quality override).
 */
export interface ResetTarget {
  value(): ParamValue | undefined
  apply?(): void
}

/** Whether a value counts as changed from its default. Numbers within a hair are the same. */
export function differs(value: ParamValue, target: ParamValue | undefined): boolean {
  if (target === undefined || value === target) return false
  if (typeof value === 'number' && typeof target === 'number') {
    const absTarget = target < 0 ? -target : target
    return Math.abs(value - target) > 1e-9 * (absTarget > 1 ? absTarget : 1)
  }
  return true
}
