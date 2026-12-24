/**
 * "See on a world" for the UFO Studies (#630): a playtest link into a real world, through the same
 * private parallel room and autoplay entry every Forge playtest uses (buildManifest.playtestURL),
 * with one extra switch naming the shape and finish. The game takes that switch out of the address
 * as it starts (src/world/ufo/motion/opalVisitSwitch.ts) and flies that craft past the arrival site
 * once, for this visit only.
 */
import type { CraftStyleId } from '../../world/ufo/craft/types'
import { UFO_VISIT_SWITCH, ufoVisitValue, type OpalShape } from '../../world/ufo/motion/opalVisitSwitch'
import { playtestURL } from './buildManifest'

/** An open alpine world in afternoon light, where a white craft reads against the sky and hills. */
export const UFO_VISIT_WORLD = { planet: 'alpine', seed: 42, vehicle: 'buggy', settings: { 'sun.timeOfDay': 15, 'sun.dayLength': 0 } } as const

export function ufoVisitURL(shape: OpalShape['id'], finish: CraftStyleId, entry = new URL(location.href)): URL {
  return playtestURL({
    kind: 'playtest', planet: UFO_VISIT_WORLD.planet, seed: UFO_VISIT_WORLD.seed, vehicle: UFO_VISIT_WORLD.vehicle,
    settings: { ...UFO_VISIT_WORLD.settings }, switches: { [UFO_VISIT_SWITCH]: ufoVisitValue(shape, finish) },
  }, entry)
}

/**
 * Point a link at the visit. Standalone, the link opens it; inside the Forge's portal the page asks
 * its host to leave the Forge and play (the `mira-lab-playtest` message, src/dev/theLab/mount.ts).
 */
export function wireUfoVisitLink(link: HTMLAnchorElement, current: () => { shape: OpalShape['id']; finish: CraftStyleId }, portal: boolean, signal: AbortSignal): void {
  const refresh = () => { const c = current(); link.href = ufoVisitURL(c.shape, c.finish).href }
  refresh()
  link.addEventListener('click', event => {
    refresh()
    if (!portal) return
    event.preventDefault()
    parent.postMessage({ type: 'mira-lab-playtest', href: link.href }, location.origin)
  }, { signal })
  link.addEventListener('focus', refresh, { signal })
  link.addEventListener('pointerenter', refresh, { signal })
}
