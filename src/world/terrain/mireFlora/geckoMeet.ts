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
    // The visitor stays on dry land, away from the dancing feet. Aim at
    // the ring itself, so the lens stays still when a solo changes hands.
    const places = live ?? early
    const site = places?.find(s=>s.tidal && !s.gone) ?? places?.find(s=>s.kind==='reef' && !s.gone)
    if (!site) return
    const {x,y,z} = site
    if (site.tidal) {
      const face = { hx:-site.tidal.dirX, hz:-site.tidal.dirZ }
      return { x,y,z,...face,best:face,aside:[0,.21,-.21],tall:1.28,keep:club.road,lensUp:2.3,lensDistance:7.15,
        fixedLens:true,within:12,about:()=>({home:x,hour:19,parkAcross:true,way:[{x,z}]}) }
    }
    // Look between two tails towards the three singers on the far arc.
    // The spot search still rejects occupied or submerged camera positions.
    const face = { hx:Math.sin(.19), hz:Math.cos(.19) }
    return { x,y,z,...face,best:face,aside:[0,.24,-.24],tall:.62,keep:6.8,lensUp:2.16,lensDistance:4.22,
      fixedLens:true,within:8,about:()=>({home:x,hour:22,parkAcross:true,way:[{x,z}]}) }
  }
}
