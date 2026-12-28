import { Quaternion } from 'three/webgpu'
import type { CreatureEvent } from '../../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { padTurn } from '../../rig'
import { bankNormal, point, print } from '../../mireFauna/models/limb'
import { smooth, type Ground } from '../../worldFauna/sculpt'
import { COUNT, place, shore, station, type Pool } from './pool'
import { roundTime, visitor, VISIT } from './visits'

const beat=.45, pi=Math.PI
const up=point(0,1),ahead=point(),normal=point()
const ease=(t:number)=>smooth(t,0,1)
const windowAt=(t:number,from:number,to:number,fade:number)=>ease(Math.min(t-from,to-t)/fade)
type Guest=ReturnType<typeof visitor>
type Clear=(x:number,z:number,r:number)=>boolean

/** Each plant belongs to a room beat. Its coordinates, including the
 * angle of the sole, stay fixed until this foot comes up again. */
function foot() {
  return {from:print(),to:print(),at:point(),beat:-Infinity,wet:false}
}

export function dancer(i:number,random:()=>number) {
  const young=i===2 || i===9
  return {
    i,young,scale:(young ? .835 : .956)+.047*random(),
    early:(random()-.5)*.12,rest:random()*80,sign:i%2 ? -1 : 1,
    home:station(i),join:Math.floor(Math.abs(i-(COUNT-1)/2))*1.16,
    x:0,y:0,z:0,heading:0,feet:[foot(),foot()],reach:0,
    pose:{prints:[print(),print()],rise:0,shift:0,salute:0,stretch:0,turn:0,pitch:0,tilt:0,
      feed:0,tuck:0,blink:0,water:0},
  }
}
type Bird=ReturnType<typeof dancer>
type Ring=(x:number,y:number,z:number,yaw:number,side:number)=>void

/** One movement phrase for the flock. The two inner birds call the
 * steps. The outer pairs join the same beat, not six restarted phrases. */
function movement(b:Bird,t:number,guest:Guest|undefined,out:typeof move) {
  const time=roundTime(t)
  const inLine=windowAt(time,b.join,30-b.join*.39,1.42)
  const march=inLine*windowAt(time,1,18,1.9)
  const wave=pi*(time-1)/3.6
  const relax=(t+b.rest)%80
  const feed=windowAt(relax,3,27,2.3)+windowAt(relax,63,76,2)
  const sleep=windowAt(relax,32,49,2.6)
  const preen=windowAt(relax,52,60,1.5)
  const visiting=guest && (b.i===guest.left || b.i===guest.left+1)
  const age=visiting ? t-guest.start : -1
  // Most of the approach is at walking speed. Ease only the
  // first and last steps, so both feet can reach the next print.
  const leg=Math.min(6,Math.max(0,Math.min(age,VISIT-age)-.6))
  const walk=(leg<1 ? leg*leg/2 : leg>5 ? 5-(6-leg)**2/2 : leg-.5)/5
  const visit=windowAt(age,0,VISIT,1)
  const back=windowAt(age,10.4,17.9,1.6)
  const quiet=(1-visit)*(1-inLine)
  out.u=b.home+.56*Math.sin(wave)*march
  out.v=visiting ? walk*b.reach : 0
  out.angle=(.26*b.sign+1.27*feed*b.sign)*quiet+march*1.2*Math.cos(wave)+back*pi
  out.feed=quiet*feed
  out.tuck=quiet*sleep
  out.preen=quiet*preen
  out.visit=visit
  out.line=inLine
}
const move={u:0,v:0,angle:0,feed:0,tuck:0,preen:0,visit:0,line:0}

export function lineDance(pool:Pool,land:Ground,random:()=>number,clear?:Clear) {
  const birds=Array.from({length:COUNT},(_,i)=>dancer(i,random))
  const {hx,hz,size,water}=pool
  const facing=Math.atan2(hz,hx)
  let last=-Infinity,guest:Guest|undefined
  const turn=new Quaternion(),inverse=new Quaternion()
  const target=print()
  const obstacles:{u:number;v:number;r:number}[]=[]
  let used=0
  function traffic(cars:readonly WorldPerson[]) {
    used=0
    for(let i=0;i<cars.length;i++) {
      const car=cars[i]
      const dx=wrapDelta(pool.x,car.x,size),dz=wrapDelta(pool.z,car.z,size)
      const r=Math.max(car.hull || car.radius || 2,Math.hypot(car.long??0,car.beam??0))
      if(Math.abs(car.y-water)>r+2 || dx*dx+dz*dz>(r+18)**2) continue
      const a=obstacles[used] ??= {u:0,v:0,r:0}
      a.u=dz*hx-dx*hz
      a.v=dx*hx+dz*hz
      a.r=r+1.12
      used++
    }
  }

  // Bow the line up the bank around a hull on the curve. Vehicles on
  // dry ground shorten the walk out instead. No bird loses its beat.
  function locate(b:Bird,time:number,side:number,out:ReturnType<typeof print>) {
    movement(b,time,guest,move)
    const {u}=move,home=shore(pool,u)
    let bank=home,limit=Infinity
    for(let i=0;i<used;i++) {
      const a=obstacles[i],du=Math.abs(a.u-b.home)
      if(du>a.r+1) continue
      const near=Math.sqrt(Math.max(0,a.r*a.r-(Math.max(0,du-.65))**2))
      if(a.v-shore(pool,a.u)>a.r) limit=Math.min(limit,a.v-near)
      else if(a.v+a.r>home) bank=Math.max(bank,home+(a.v+near-home)*ease(a.r+1-du))
    }
    const v=Math.max(bank,Math.min(home+move.v,limit))
    const angle=facing+move.angle,c=Math.cos(angle),s=Math.sin(angle)
    const x=pool.x-hz*u+hx*v+side*b.scale*(.021*c-.048*s)
    const z=pool.z+hx*u+hz*v+side*b.scale*(.021*s+.048*c)
    out.at.set(x,land(x,z),z)
    bankNormal(land,x,z,.065,normal)
    padTurn(normal,ahead.set(c,0,s),out.turn)
  }

  function advance(b:Bird,j:number,t:number,reset:boolean) {
    const side=j ? 1 : -1,foot=b.feet[j],{from,to,at}=foot
    const k=2*Math.floor((t/beat-j)/2)+j
    if(reset || k!==foot.beat) {
      if(reset) locate(b,(k-.5)*beat,side,from)
      else {
        from.at.copy(to.at)
        from.turn.copy(to.turn)
      }
      locate(b,(k+1.5)*beat,side,target)
      const stride=from.at.distanceTo(target.at)
      const step=reset || stride<.6 ? 1 : .6/stride
      to.at.copy(from.at).lerp(target.at,step)
      if(!reset && clear && stride>.01 && !clear(to.at.x,to.at.z,.48)) to.at.copy(from.at)
      to.at.y=land(to.at.x,to.at.z)
      to.turn.copy(target.turn)
      foot.beat=k
    }
    const swing=ease((t/beat-k-.045)/.91)
    const height=Math.sin(pi*swing)
    at.lerpVectors(from.at,to.at,swing)
    const p=b.pose.prints[j]
    const march=windowAt(roundTime(t),b.join,30-b.join*.39,1)
    const travel=ease(from.at.distanceToSquared(to.at)/.003)
    p.lift=height*Math.max(march,travel)
    at.y+=Math.min(.295,Math.max(.162,water-at.y+.098))*p.lift
    p.turn.slerpQuaternions(from.turn,to.turn,swing)
  }

  function perform(b:Bird,now:number,reset:boolean,ring?:Ring) {
    const t=now+b.early
    advance(b,0,t,reset)
    advance(b,1,t,reset)
    movement(b,t,guest,move)
    const {line,tuck,preen,visit}=move
    const {pose:p,scale,feet}=b
    b.x=(feet[0].at.x+feet[1].at.x)/2
    b.z=(feet[0].at.z+feet[1].at.z)/2
    b.y=land(b.x,b.z)
    b.heading=facing+move.angle
    const depth=water-b.y
    const sleep=tuck
    p.water=depth/scale
    p.feed=move.feed*smooth(depth,.03,.09)
    p.tuck=sleep+preen*(.84+.11*Math.sin(4*t))
    const time=roundTime(t),phase=pi*t/beat
    const salute=time-17.6-b.i*.44
    p.salute=windowAt(salute,0,4.48,.82)*(1-.045*Math.sin(salute*2.5)**2)
    const flag=windowAt(time,6.8,21,1.7)*line
    const breath=Math.sin(2.6*t+b.rest)
    p.stretch=line*(.78+.07*Math.sin(2*phase))+.15*p.salute+.12*visit
    const gaze=Math.tanh(2.65*Math.sin(phase*.5))
    p.turn=.22*Math.sin(.93*t+b.rest)*(1-p.feed)*(1-line)*(1-visit)+p.feed*.177*Math.sin(1.18*t+b.rest)
      +1.33*gaze*flag+preen*.41*b.sign
    if(visit && guest) {
      const age=t-guest.start
      p.turn+=visit*windowAt(age,1,11,1)*(Math.atan2(guest.u-b.home,Math.max(1,guest.v-move.v))
        +.69*(1-2*ease((age-8.05)/.61)))
    }
    p.pitch=.06*breath+.14*p.salute+.07*flag-.14*visit
    p.tilt=.14*flag*gaze+.2*visit*Math.sin(3*t)+preen*.37
    p.blink=Math.max(sleep,windowAt((t+b.rest)%4.6,0,.23,.09))
    p.rise=.005*breath-.012*p.feed-.033*line*(.5+.5*Math.cos(2*phase))
    p.shift=.021*Math.sin(phase)*line-.047*sleep
    inverse.setFromAxisAngle(up,b.heading)
    for(let j=0;j<2;j++) {
      const foot=feet[j],print=p.prints[j],{at}=foot
      print.at.set(at.x-b.x,at.y-b.y,at.z-b.z).multiplyScalar(1/scale).applyQuaternion(inverse)
      print.turn.premultiply(inverse)
      if(j && sleep>0) {
        print.at.y+=.537*sleep
        print.at.x+=(.039-print.at.x)*sleep
        print.turn.slerp(turn.setFromAxisAngle(ahead.set(0,0,1),-1.57),sleep)
      }
      const wet=at.y+(j ? .537*sleep*scale : 0)<water
      if(!reset && foot.wet!==wet) ring?.(at.x,water,at.z,-b.heading,j?1:-1)
      foot.wet=wet
    }
  }

  function update(now:number,cars:readonly WorldPerson[],event?:CreatureEvent,ring?:Ring) {
    if(now===last) return
    const reset=now<last || now-last>.35
    traffic(cars)
    if(event?.start!==guest?.start) {
      guest=event && visitor(pool,event)
      for(const b of birds) {
        b.reach=0
        if(!guest || (b.i!==guest.left && b.i!==guest.left+1)) continue
        const v=shore(pool,b.home)
        for(let step=1;step<=12;step++) {
          const reach=step*guest.reach/12,p=place(pool,b.home,v+reach)
          if(clear && !clear(p.x,p.z,.6)) break
          b.reach=reach
        }
      }
    }
    for(const b of birds) perform(b,now,reset,ring)
    last=now
  }
  return {birds,update}
}
