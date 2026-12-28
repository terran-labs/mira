import { allOf, type Grounds, type HomeRecipe } from '../../home'
import type { WorldFaunaContext } from '../../worldFauna'
import { originalHome } from '../homes'
import { along, paddleStands, type Fan, type Slide } from './grove'
import { territories, world, type Site } from './habitat'

export interface Courts {
  sites:Site[]
  fans:Fan[]
  slides:Map<Site,Slide>
  // Only one family owns the four start and stop records. A new
  // slope beside the other court must not take them away.
  riders?:boolean
}

export function courtGrounds({sites,fans,slides}:Courts):Grounds {
  const places:[number,number,number][]=[]
  for (const site of sites) {
    // Shelves and spectators, then the hairpin out over the water.
    places.push([site.x,site.z,8])
    for (const u of [8,16,22]) {
      const p=world(site,u,0)
      places.push([p.x,p.z,8])
    }
    const slide=slides.get(site)
    if (!slide) continue
    const {foot,uphill,length}=slide
    // The fan stands straddle the walk to the foot. Include the
    // whole width of the turns and both ends of the board.
    places.push([site.x,site.z,16])
    const n=Math.ceil(Math.hypot(foot.u,foot.v)/6)
    for(let i=1;i<=n;i++) {
      const p=world(site,foot.u*i/n,foot.v*i/n)
      places.push([p.x,p.z,7])
    }
    const steps=Math.ceil(length/6)
    for(let i=0;i<=steps;i++) {
      const q=along(foot,uphill,length*i/steps),p=world(site,q.u,q.v)
      places.push([p.x,p.z,6])
    }
  }
  for (const {x,z,landing} of fans) places.push([x,z,2],[landing.x,landing.z,1])
  return places
}

// A small stroke can change a descent time without changing the start
// or end of the run. Include the sand across both lanes in the comparison.
export function slopeProfile(site:Site,slide:Slide,ctx:WorldFaunaContext) {
  const heights:number[]=[]
  for(let i=0;i<=slide.length;i++) {
    for(let j=-4;j<=4;j++) {
      const q=along(slide.foot,slide.uphill,i,j),p=world(site,q.u,q.v)
      heights.push(ctx.sampler.heightAt(p.x,p.z))
    }
  }
  return heights
}

export const LIZARD_HOME:HomeRecipe<Courts>={
  family:'desert-lizards',
  *plan(ctx) {
    const original=ctx.data.made ? yield* originalHome(ctx,LIZARD_HOME) : undefined
    const sites=yield* territories(ctx,original?.sites)
    const {fans,slides}=yield* paddleStands(ctx,sites,original)
    const riders=original ? original.riders : sites.find(site=>slides.has(site))?.shore
    return {sites,fans,slides,riders}
  },
  stands:(home,untouched)=>allOf(courtGrounds(home),untouched),
}
