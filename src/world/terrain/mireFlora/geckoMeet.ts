import { drain } from '../../../core/sliced'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import type { Whereabouts } from '../../creatures/meet'
import type { WorldFaunaContext } from '../../creatures/worldFauna'
import { circleSteps, type Circle } from './geckoSites'
import { mireBlooms, mirePlants } from './planting'

/** The first visitor may arrive before the grove has finished loading.
 * Find the same dry bank on the settled shore without building any bodies. */
export function geckoVisit({ data, grove, sampler }: WorldFaunaContext) {
  let early: readonly Circle[] | undefined
  return (): Whereabouts | undefined => {
    if (!grove || !isFeaturePermitted(resolveBiomeContext({settings:data.settings}),'fauna:mire-geckos')) return
    const live = grove.geckos?.()
    if (!live && !early) {
      const {waterAt,grottos} = grove
      const {plants,lobes} = mirePlants(sampler,waterAt,grottos)
      early = drain(circleSteps(sampler,waterAt,plants,lobes,mireBlooms(sampler,waterAt,grottos)))
    }
    // The visitor stays on dry land, away from the dancing feet. Aim at
    // the ring itself, so the lens stays still when a solo changes hands.
    const site = (live ?? early)?.find(s=>s.kind==='reef')
    if (!site) return
    const {x,y,z} = site
    return { x,y,z,hx:0,hz:1,tall:.62,keep:6.8,lensUp:2.55,lensDistance:5.25,
      fixedLens:true,within:8,about:()=>({home:x,hour:22,parkAcross:true,way:[{x,z}]}) }
  }
}
