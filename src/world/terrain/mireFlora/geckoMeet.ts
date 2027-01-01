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
      early = found
    }
    // Always route ?meet=gecko straight to the single vaulted Tidal Cathedral sea cave (#1680).
    const places = live ?? early
    const site = places?.find(s => s.tidal && !s.gone)
    if (!site?.tidal) return
    const { x, y, z } = site
    const { dirX, dirZ } = site.tidal
    const face = { hx: -dirX, hz: -dirZ }
    // Park arriving visitors cleanly on the wide dry coastal beach entrance causeway
    // (+x flank, angle +0.62 rad toward +x) looking across the incoming ocean channel
    // into the glowing asymmetric multi-alcove cathedral (#1690 Wave 1).
    const ca = Math.cos(0.62), sa = Math.sin(0.62)
    const best = { hx: -dirX * ca - dirZ * sa, hz: -dirZ * ca + dirX * sa }
    return { x, y, z, ...face, best, aside: [-0.62, -0.48, -0.76], tall: 1.28, keep: club.road, lensUp: 1.52, lensDistance: 5.2,
      fixedLens: true, within: 14, about: () => ({ home: x, hour: 19, parkAcross: true, way: [{ x, z }] }) }
  }
}
