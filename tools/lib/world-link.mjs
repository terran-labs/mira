/**
 * The `world=` link for the ground a new world gets today (#1135).
 *
 *   import { worldToday } from './lib/world-link.mjs'
 *   page.goto(`${base}?autoplay=1&world=${worldToday('alpine.4', { 'terrain.wildflowers': 1 })}`)
 *
 * A bare `world=alpine.4` is an old link: it opens Alpine as it was before the Sierra ranges, so a
 * picture taken there does not show the shipped game. Without settings, `planet=alpine&seed=4` does.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra.ts'
import { LINK_VERSION_KEY, currentLinkVersion } from '../../shared/worldLinkVersion.ts'

export function worldToday(world, settings = {}) {
  const alpine = world.startsWith('alpine.')
  const all = { ...(alpine ? { 'terrain.alpineRevision': ALPINE_SIERRA_SETTINGS['terrain.alpineRevision'] } : {}), ...settings, [LINK_VERSION_KEY]: currentLinkVersion() }
  return `${world}~${Object.entries(all).map(([id, value]) => `${id}=${value}`).join(',')}`
}
