import { faunaRange } from '../../../../shared/faunaParams'
import { chimeStage } from '../../../audio/song/chimeStage'
import type { SliceStep } from '../../../core/sliced'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastFamily, CastMember } from '../cast'
import { memberOf, planWay, planWhereabouts, type Whereabouts } from '../meet'
import type { CreaturePlan } from '../plan'
import type { WorldFaunaContext } from '../worldFauna'
import { birdBodies, birdFrames } from './birdBodies'
import { birdEncounter, NOTICE, sampleBirds } from './birdEncounter'
import { glassBankSteps, perchOf, ROOSTS, type GlassBank } from './glassBank'
import { glassFlight, gliderFrame } from './glassFlight'
import { planEmberlings } from './pack'

export const FIRE_GLASS_BIRDS = {
  id:'fire-glass-birds',
  matches: data => isFeaturePermitted(resolveBiomeContext({ settings:data.settings }),'fauna:fire-glass-birds'),
  *create(ctx:WorldFaunaContext, herd?:CastMember & { plan?:CreaturePlan }): Generator<SliceStep,CastMember> {
    const bank = yield* glassBankSteps(ctx,herd?.plan)
    if (!bank) return {update(){},dispose(){}}
    return atBank(ctx,bank)
  },
} satisfies CastFamily

export function atBank(ctx:WorldFaunaContext, bank:GlassBank) {
  const {game,sampler,data} = ctx
  const land = (x:number,z:number) => sampler.heightAt(x,z)
  const plan = planEmberlings(bank,data.seed), frames = birdFrames(plan)
  const encounter = birdEncounter(bank,land(bank.x,bank.z),data.size)
  const skins = birdBodies(ctx,bank,frames)
  let last = NaN, held = dayNow(), disposed = false
  const dry = () => ctx.liquidHeightAt(bank.x,bank.z) < land(bank.x,bank.z)
  let present = dry()
  sampleBirds(bank,plan,data.size,held,land,frames)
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
    if (fresh || dt>0) {
      held = dayNow()
      last = seconds
      present = dry()
      sampleBirds(bank,plan,data.size,held,land,frames,encounter(held,worldVehicles()),chimeStage.part)
    }
    if (present) skins.draw(held,dt,seconds)
    else skins.top.visible = false
  }
  const roosts = ROOSTS.map((_,i)=>perchOf(bank,i))
  function whereabouts(animal:string,t:number):Whereabouts | undefined {
    if (disposed || !present || !faunaRange.value) return
    const runner = memberOf(animal,'emberling'), glider = memberOf(animal,'glasswing')
    const about = () => ({home:bank.x,way:[...roosts,...planWay(plan,0,t,land)],hour:17})
    if (runner !== undefined) {
      const at = planWhereabouts(plan,0,runner,t,land)
      return at && { ...at,tall:.62*plan.groups[0].members[runner].spec.scale,keep:6,about }
    }
    if (glider===undefined || glider>=roosts.length) return
    const flock = roosts.map((_,i) => {
      const f = gliderFrame()
      glassFlight(bank,i,t,land,f)
      return {x:f.x,y:f.y-.45,z:f.z,hx:f.hx,hz:f.hz,tall:.95}
    })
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
