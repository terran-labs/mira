import { worldLavaAltitude } from '../../../../shared/params'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { faunaGround } from '../../terrain/faunaGround'
import { GroundTiles } from '../../terrain/groundTiles'
import { madeWorld } from '../../terrain/madeGround'
import type { CastMember } from '../cast'
import { homeSteps, livesAtSteps, type Grounds, type Home, type HomeRecipe } from '../home'
import type { WorldFaunaContext } from '../worldFauna'

// Neither family takes the first view. Its original shore must be surveyed with
// the original water too, even for somebody joining after the lake was shaped.
function habitat(ctx:WorldFaunaContext) {
  if (!ctx.data.made) return {...ctx,arrival:undefined}
  const original=madeWorld(ctx.sampler)
  const asMade={...ctx.asMade,bare:ctx.asMade?.clear,
    stillWater:faunaGround(original,worldLavaAltitude.value).stillWater}
  return {...ctx,arrival:undefined,asMade}
}

export function* originalHome<T>(ctx:WorldFaunaContext,recipe:HomeRecipe<T>) {
  const sampler=madeWorld(ctx.sampler)
  return yield* livesAtSteps({...ctx,...ctx.asMade,data:sampler.data,sampler,arrival:undefined},recipe)
}

export function* desertHome<T>(ctx:WorldFaunaContext,recipe:HomeRecipe<T>) {
  return yield* homeSteps(habitat(ctx),recipe)
}

/** A stroke can arrive during a search. Drop that search before it samples a
 * second world. Only a finished replacement can take over the existing rigs.
 * The cast stops noting reads after reseat returns, so keep the actual grounds
 * of both the original and the replacement until the next stroke. */
export function followHome<T>(ctx:WorldFaunaContext,recipe:HomeRecipe<T>,first:Home<T>,
    original:T,grounds:(plan:T)=>Grounds,move:(plan:T|undefined)=>Generator<SliceStep,void>) {
  function footprint(home:Home<T>) {
    const under=new GroundTiles(ctx.data.size)
    const cover=(plan:T)=>{
      for (const [x,z,r] of grounds(plan)) under.cover(x,z,r)
    }
    cover(original)
    if (!home.asMade && home.plan) cover(home.plan)
    return under
  }
  let under=footprint(first),pending:LateJob|undefined
  const stays:NonNullable<CastMember['stays']>=(_now,_spared,untouched)=>
    !pending && untouched(under)
  function reseat(now:WorldFaunaContext) {
    pending?.drop()
    pending=new LateJob((function*(){
      try {
        const next=yield* desertHome(now,recipe)
        yield* move(next.plan)
        under=footprint(next)
      } finally { pending=undefined }
    })())
    void pending.sliced(2)
  }
  return {stays,reseat,dispose(){ pending?.drop() }}
}
