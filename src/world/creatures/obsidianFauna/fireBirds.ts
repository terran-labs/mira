import { faunaRange } from '../../../../shared/faunaParams'
import { chimeStage } from '../../../audio/song/chimeStage'
import type { SliceStep } from '../../../core/sliced'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { worldVehicles } from '../../people'
import { volcanicSoilShareAt } from '../../terrain/surface'
import { dayNow } from '../../sky/dayCycle'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastFamily, CastMember } from '../cast'
import { memberOf, planWay, planWhereabouts, type Whereabouts } from '../meet'
import type { CreaturePlan } from '../plan'
import type { WorldFaunaContext } from '../worldFauna'
import { roundThePieces, type Way } from '../ways'
import { birdBodies, birdFrames } from './birdBodies'
import type { CoolGround } from './birdTraffic'
import { birdEncounter, NOTICE, sampleBirds } from './birdEncounter'
import { glassBankSteps, perchOf, ROOSTS, type GlassBank } from './glassBank'
import { glassFlight, gliderFrame } from './glassFlight'
import { planEmberlings } from './pack'

/** How far a Glasswing's open wing reaches from the middle of it, metres. */
export const GLASSWING_REACH = 2.3
/** A bird higher than this over the Emberling flies above the picture of it, metres. */
const OVERHEAD = 3
/** One that will be lower than that so soon counts as low already, seconds. */
const LANDING = 3

/** The bank they keep, with their roosts and the glass they walk on. */
function* glassWays(bank?: GlassBank): Generator<Way> {
  if (!bank) return
  yield {x:bank.x,z:bank.z,radius:6}
  for (const i of ROOSTS.keys()) yield {...perchOf(bank,i),radius:2.1}
}

export const FIRE_GLASS_BIRDS = {
  id:'fire-glass-birds',
  matches: data => isFeaturePermitted(resolveBiomeContext({ settings:data.settings }),'fauna:fire-glass-birds'),
  *create(ctx:WorldFaunaContext, herd?:CastMember & { plan?:CreaturePlan }): Generator<SliceStep,CastMember> {
    const {plan:bank, displaced} = yield* roundThePieces(ctx,world => glassBankSteps(world,herd?.plan),glassWays)
    const keep = {displaced, round: () => bank}
    if (!bank) return {...keep,update(){},dispose(){}}
    const birds = atBank(ctx,bank,(x,z) => {
      const floor = ctx.sampler.heightAt(x,z)
      return floor>ctx.liquidHeightAt(x,z)+.2 && volcanicSoilShareAt(ctx.sampler,x,z,floor)>=.58
    })
    return Object.assign(birds,keep,{ways: () => glassWays(bank)})
  },
} satisfies CastFamily

export function atBank(ctx:WorldFaunaContext, bank:GlassBank, cool?:CoolGround) {
  const {game,sampler,data} = ctx
  const land = (x:number,z:number) => sampler.heightAt(x,z)
  const plan = planEmberlings(bank,data.seed), frames = birdFrames(plan,bank)
  const encounter = birdEncounter(bank,land(bank.x,bank.z),data.size)
  const skins = birdBodies(ctx,bank,frames)
  let last = NaN, held = dayNow(), disposed = false
  const dry = () => ctx.liquidHeightAt(bank.x,bank.z) < land(bank.x,bank.z)
  let present = dry()
  sampleBirds(bank,plan,data.size,held,land,frames,undefined,undefined,worldVehicles(),cool)
  const mark: WildlifeMark = { kind:'glasswing',x:0,z:0 }
  const unmark = registerWildlifeMarkSource(emit => {
    if (!present || !faunaRange.value) return
    mark.kind = 'glasswing'
    for (const p of frames.wings) { mark.x=p.x; mark.z=p.z; emit(mark) }
    mark.kind = 'emberling'
    for (const {body:p} of frames.walkers) { mark.x=p.x; mark.z=p.z; emit(mark) }
  })
  const unregister = registerWildlifeSource(visit => {
    if (!present || !faunaRange.value) return
    for (const {body:p,member} of frames.walkers) {
      visit(p.x,p.y+.32*member.spec.scale,p.z,.52*member.spec.scale,3,'emberling','Emberlings',true,NOTICE)
    }
    for (const p of frames.wings) visit(p.x,p.y,p.z,.85+1.15*p.pose.spread,5,'glasswing','Glasswings',true,NOTICE)
  })
  function update(seconds:number) {
    if (disposed || !Number.isFinite(seconds)) return
    const fresh = !Number.isFinite(last)
    const dt = fresh || game.isPaused ? 0 : Math.max(0,seconds-last)
    const vehicles = worldVehicles()
    last = seconds
    present = dry()
    if (fresh || dt>0) {
      held = dayNow()
      // The link can ask for a position before the room's vehicles arrive.
      // Start play from the current room, without walking from that preview.
      if (fresh) frames.sampled = NaN
      sampleBirds(bank,plan,data.size,held,land,frames,encounter(held,vehicles),chimeStage.part,vehicles,cool,dt)
    }
    if (present) skins.draw(held,dt,seconds,vehicles)
    else skins.hide()
  }
  const {roosts} = frames
  function whereabouts(animal:string,t:number):Whereabouts | undefined {
    if (disposed || !present || !faunaRange.value) return
    const runner = memberOf(animal,'emberling'), glider = memberOf(animal,'glasswing')
    const about = () => ({home:bank.x,way:[...roosts,...planWay(plan,0,t,land)],hour:17})
    if (runner === undefined && (glider===undefined || glider>=roosts.length)) return
    const bird = (i:number,t:number) => {
      const f = gliderFrame()
      glassFlight(bank,i,t,land,f,roosts[i])
      return {x:f.x,y:f.y-.45,z:f.z,hx:f.hx,hz:f.hz,tall:.95}
    }
    const flock = roosts.map((_,i) => bird(i,t))
    if (runner !== undefined) {
      // A Glasswing's open wing once stood between the lens and these small ones, and filled half the picture (27 December 2026).
      // Only the low ones: counting those overhead gave the good places away, and a friend was left behind the one bird on the ground (27 December 2026).
      const at = planWhereabouts(plan,0,runner,t,land)
      if (!at) return
      const low = flock.filter(({y},i) => y < at.y+OVERHEAD || bird(i,t+LANDING).y < at.y+OVERHEAD)
      return { ...at,tall:.62*plan.groups[0].members[runner].spec.scale,keep:6,among:low.map(({x,z}) => ({x,z,wide:GLASSWING_REACH})),about }
    }
    if (glider===undefined) return
    return {...flock[glider],herd:flock.filter((_,i)=>i!==glider),keep:7,long:4,about}
  }
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    unmark()
    skins.dispose()
  }
  return {update,whereabouts,dispose,frames,skins}
}
