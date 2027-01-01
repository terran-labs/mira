import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { basilisk, scales } from '../../src/world/creatures/drylandFauna/lizards/model'
import { newPose, sit, stand } from '../../src/world/creatures/drylandFauna/lizards/motion'
import { chaseSeconds, period, play, runStart, schedule } from '../../src/world/creatures/drylandFauna/lizards/games'
import { inspect } from '../../src/world/creatures/drylandFauna/lizards/traffic'

const dt=1/60, seed=373048
const home={x:0,y:0,z:0,dx:1,dz:0,seed,shore:true}
const plan=schedule(seed,home)
const first=1800000000

it('takes up the bank over the stride, both at the ramp foot and at the water line',()=>{
  const p=newPose(), foot=plan.rock.ramp.foot.u, shore=foot+3
  const grade=(x:number,z:number)=>.5*(x-foot)+.4*z
  // Check a half metre tail against the change of supporting plane.
  for (const [at,speed] of [[foot,1],[shore,6]]) {
    function up(t:number) {
      const m={...sit(at+t*speed,0,0),speed}
      stand(p,home,m,t,grade,()=>at===shore ? grade(shore,0) : -Infinity,undefined,plan.rock)
      return new T.Vector3(-p.slopeX,1,-p.slopeZ).normalize()
    }
    expect(up(-dt/2).distanceTo(up(dt/2))*.5).toBeLessThan(.025)
  }
})

it('finishes cooling and waking without starting half way into a head lift',()=>{
  let worst=0
  for (let n=0;n<23;n++) {
    for (const dawn of [false,true]) {
      const at=first+n*period+(dawn ? 35 : runStart+chaseSeconds+17)
      const sun=(t:number)=>({...plan.sun(t),up:22+t-at})
      const s=dawn ? {...plan,sun} : plan
      const prev=play(s,at-dt).moves
      play(s,at).moves.forEach((m,i)=>{
        worst=Math.max(worst,Math.abs((m.rest??0)-(prev[i].rest??0)))
      })
    }
  }
  // A scan takes the neck through roughly a tenth of a metre.
  expect(worst*.1).toBeLessThan(.025)
})

it('lowers the head before the runners begin to stretch',()=>{
  plan.round(first/period).runners.forEach((i,rank)=>{
    const at=first+runStart-26+1.7*rank
    const before=play(plan,at-dt), after=play(plan,at)
    expect(Math.abs(before.moves[i].look-after.moves[i].look)*.25).toBeLessThan(.025)
  })
})

it('looks ahead between shoulders when the visitor is directly behind',()=>{
  const look=(t:number)=>{
    const match=play(plan,first+dt)
    const i=match.curious[0]
    match.moves[i]=sit(0,0,t)
    match.t=6
    inspect(plan,match,{u:-5,v:0,visit:1,settle:0,id:1,du:0,dv:0,c:1,s:0,
      beam:1,length:2,halfU:1,halfV:2,parked:true},i,()=>true)
    return match.moves[i].look
  }
  expect(Math.abs(look(dt/2)-look(-dt/2))*.15).toBeLessThan(.025)
})

it('folds the splayed feet into bed and reaches from the balancing arms to the board',()=>{
  const root=new T.Group(), rig=basilisk(root,true), palette=scales(true)
  const batch=new FaunaBatch()
  const coat={batch,palette,mobile:true,random:randomStream(seed)}
  try {
    drain(batch.alikeSteps('rider',()=>rig.sculpt(coat,plan.pack[0].coat)))
    const paws=['left fore paw','right fore paw','left hind paw','right hind paw'].map(name=>root.getObjectByName(name)!)
    for (const bed of [true,false]) {
      const points=(t:number)=>{
        const p={...newPose(),rest:bed ? 1 : 0,curl:bed ? t*t : 0}
        const board={x:0,y:0,z:0,roll:0,bearing:0,pitch:0}
        rig.pose(p,bed ? undefined : {board,ride:.25,grip:t*t,hold:0,turn:0,length:1.25,seated:0})
        return paws.map(paw=>paw.getWorldPosition(new T.Vector3()))
      }
      const before=points(0)
      points(dt).forEach((point,i)=>expect(point.distanceTo(before[i]),paws[i].name).toBeLessThan(.025))
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
})
