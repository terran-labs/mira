import { club } from '../caves/tidalClub'
import { drain } from '../../../core/sliced'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import type { Whereabouts } from '../../creatures/meet'
import type { WorldFaunaContext } from '../../creatures/worldFauna'
import { madeGround } from '../madeGround'
import { circleSteps, settleBands, type Circle } from './geckoSites'
import { bloomsLaid, mireLaid } from './planting'

/** The first visitor may arrive before the grove has finished loading.
 * Find the same dry bank on the settled shore without building any bodies. */
export function geckoVisit({ data, grove, sampler }: Pick<WorldFaunaContext,'data'|'grove'|'sampler'>) {
  let early: readonly Circle[] | undefined
  return (): Whereabouts | undefined => {
    if (!grove || !isFeaturePermitted(resolveBiomeContext({settings:data.settings}),'fauna:mire-geckos')) return
    const live = grove.geckos?.()
    if (!live && !early) {
      const {waterAt,grottos} = grove
      const {plants,lobes} = mireLaid(sampler,waterAt,grottos), made = madeGround(sampler)
      const found = drain(circleSteps(made,(x,z)=>waterAt(x,z,made.data),plants,lobes,bloomsLaid(sampler,waterAt,grottos)))
      settleBands(sampler,waterAt,found)
      // A standalone grove has no cave renderer. A loading game already
      // supplies the provider, even before it has live seats to return.
      early = grove.geckos ? found : found.filter(site=>!site.tidal)
    }
    // Always route ?meet=gecko straight to the single vaulted Tidal Cathedral sea cave (#1680).
    const places = live ?? early
    const site = places?.find(s => s.tidal && !s.gone)
    if (!site?.tidal) return
    const { x, y, z } = site
    const face = { hx: -site.tidal.dirX, hz: -site.tidal.dirZ }
    return { x, y, z, ...face, best: face, aside: [0, .21, -.21], tall: 1.28, keep: club.road, lensUp: 1.43, lensDistance: 4.7,
      fixedLens: true, within: 12, about: () => ({ home: x, hour: 19, parkAcross: true, way: [{ x, z }] }) }
  }
}
