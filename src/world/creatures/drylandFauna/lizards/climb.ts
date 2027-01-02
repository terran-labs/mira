import { angleDiff, clamp, ease, sit } from './motion'
import type { SlabPlan } from './slabPlan'

type Bed=SlabPlan['beds'][number]
const lead=.25
// The uncurled throat needs a little room above the rising weave.
export const landing=.031

// Ease on and off each hold with a level speed between. A short step
// needs the same peak speed as a long one, especially at the rim.
function travel(t:number,ramp:number) {
  const x=clamp(t)
  const near=Math.min(x,1-x)
  const d=(near<ramp ? near*near/(2*ramp) : near-ramp*.5)/(1-ramp)
  return x<.5 ? d : 1-d
}

export function footOfClimb({cord:{foot,heading}}:Bed) {
  return sit(foot.u-lead*Math.cos(heading),foot.v-lead*Math.sin(heading),heading)
}

// The same six seconds run backwards at dawn. Distance is measured up
// the cords, with the last few steps turning along the bed. A planted
// toe follows its knot as the line gives, even on the first frame.
export function climb(bed:Bed,age:number,size:number,load:number) {
  const {cord}=bed
  const {length,count,foot,top,heading,pitch}=cord
  const across=Math.hypot(bed.u-top.u,bed.v-top.v)
  const end=length+across, interval=length/count
  // Accelerate only at the ends. A smoothstep over the whole climb
  // rushes the elbows through the grips in the middle.
  const d=(end+lead)*travel(age/6,.10)-lead
  const active=ease(age/.48)*ease((6-age)/.56)
  const sign=Math.sign(bed.v)
  // The outer cord reaches the lip sooner. Lead with that hand so
  // the shoulder is already over the binding on the longer side.
  function stride(side:number,fore:boolean) {
    return (d+(fore ? .16 : -.05)*size)/interval+side*sign*(fore ? .25 : -.25)
  }
  const weight=ease((d+.18)/.23)*ease((length+.09-d)/.22)
  function pressure(side:number) {
    const wave=(fore:boolean)=>Math.cos(2*Math.PI*stride(side,fore))
    return weight*(.76+.16*wave(true)+.08*wave(false))
  }
  const leftPull=pressure(-1), rightPull=pressure(1)
  function path(distance:number) {
    const t=clamp(distance/length)
    const left=cord.strand(-1,t), right=cord.strand(1,t)
    const u=(left.u+right.u)*.5, v=(left.v+right.v)*.5
    const h=(left.h+right.h-(left.drop+right.drop)*load-left.give*(leftPull+rightPull))*.5
    if (distance<0) return {u:u+distance*Math.cos(heading),v:v+distance*Math.sin(heading),
      h:h-.009*ease(-distance/.09)}
    if (distance>length) {
      const f=clamp((distance-length)/across)
      return {u:u+(bed.u-u)*f,v:v+(bed.v-v)*f+sign*Math.max(0,distance-end),
        h:h+(bed.h+landing-bed.sag*load-h)*ease(f)}
    }
    return {u,v,h}
  }

  // Keep the haunch and shoulder a belly's depth above their respective
  // surfaces. The shoulder crests the rim before the hind legs do.
  function spine(s:number) {
    const a=path(s)
    const angle=pitch*ease((s+.12)/.24)*ease((length+.12-s)/.24)
    // Keep room to bend the forearm while the paw stays on the cord.
    const r=.067*size+.031*weight, back=r*Math.sin(angle)
    // The spine cuts the corner as the forelegs cross the high edge.
    const arch=.045*ease((s-length+.21)/.19)*ease((length+.22-s)/.22)
    return {u:a.u-back*Math.cos(heading),v:a.v-back*Math.sin(heading),
      h:Math.max(foot.h-.009+r,a.h+r*Math.cos(angle)+arch)}
  }
  const haunch=spine(d), shoulder=spine(d+.16*size)
  const du=shoulder.u-haunch.u,dv=shoulder.v-haunch.v
  const bearing=Math.atan2(dv,du)
  const angle=Math.atan2(shoulder.h-haunch.h,Math.hypot(du,dv))
  const move=sit(haunch.u,haunch.v,bearing)
  const cm=.01*size
  move.h=haunch.h-.067*size
  move.rest=ease((age-5.42)/.58)
  move.stage='climb'
  move.climb=active
  const c=Math.cos(bearing),s=Math.sin(bearing)
  function grip(side:number,fore:boolean) {
    // Diagonal pairs trade the load. For half a step the toe is on a
    // specific binding. Only the unloaded pair crosses between knots.
    const step=stride(side,fore)
    const i=Math.floor(step), f=travel((step-i-.25)*2,.12)
    const pull=side<0 ? leftPull : rightPull
    const a=cord.strand(side,clamp(i/count)),b=cord.strand(side,clamp((i+1)/count))
    const pad=.0125+.003*Math.sin(Math.PI*f)
    const x=a.u+(b.u-a.u)*f-move.u-pad*Math.sin(pitch)*Math.cos(heading)
    const z=a.v+(b.v-a.v)*f-move.v-pad*Math.sin(pitch)*Math.sin(heading)
    const h=a.h+(b.h-a.h)*f-(a.drop+(b.drop-a.drop)*f)*load-(a.give+(b.give-a.give)*f)*pull
    // Transfer the load over the first and last three knots. At the
    // rim the shoulder is already turning across the bed while the
    // hind feet are still on the incline.
    const transfer=3.25
    const reach=ease((step+.25)/transfer)*ease((count+.25-step)/transfer)
    const knot=reach<1 ? -1 : f===0 ? i : f===1 ? i+1 : -1
    const along=fore ? .16 : -.05
    const stepX=(along*Math.cos(angle)+.067*Math.sin(angle))*size
    const stepY=(along*Math.sin(angle)+.067*(1-Math.cos(angle)))*size
    const stepZ=side*.078*size
    let px=stepX+(c*x+s*z-stepX)*reach, pz=stepZ+(c*z-s*x-stepZ)*reach
    let py=stepY+(h+pad*Math.cos(pitch)-move.h!-stepY)*reach
    // Brace on the outer weave while the hind feet come over the rim.
    // The basket sinks under the palm as it takes the animal's weight.
    if (fore && side===-sign && d>length-.14) {
      const brace=ease((d-length+.14)/.15)
      const u=move.u+c*px-s*pz
      const rim=cord.palm(u,move.v+s*px+c*pz,load)
      px+=c*(rim.u-u)*brace
      pz-=s*(rim.u-u)*brace
      py+=(rim.h-move.h!-py)*brace
    }
    return {x:px/cm,z:pz/cm,y:py/cm,
      knot,slope:angle+(pitch-angle)*reach,yaw:angleDiff(bearing-heading)*reach}
  }
  // Follow the incline back to the deck, a link at a time. The tip is
  // still at the bottom when the shoulders have already turned uphill.
  // Once the hips cross the lip, lift the trailing end clear of the
  // rising weave instead of letting it keep pointing down the cord.
  const over=ease((d-length+.10)/.30)
  function trail(i:number) {
    const at=d-(.058+i*.076)*size
    return pitch*(1-over)*ease((at-.02)/.17)*ease((length+.02-at)/.18)
  }
  move.grips={leftPull,rightPull,angle,over,grip,trail}
  return move
}

export type Grips={leftPull:number;rightPull:number;angle:number;over:number;trail:(i:number)=>number;grip:(side:number,fore:boolean)=>{
  x:number;y:number;z:number;slope:number;yaw:number;knot:number
}}
