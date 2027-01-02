import { angleDiff, clamp, ease, sit } from './motion'
import type { SlabPlan } from './slabPlan'

type Bed=SlabPlan['beds'][number]
const lead=.31
// The uncurled throat needs a little room above the rising weave.
export const landing=.027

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
  const elapsed=age<.75 ? age*age/1.5 : age>5.25 ? 5.25-(6-age)**2/1.5 : age-.375
  const d=(end+lead)*elapsed/5.25-lead
  const active=ease(age/.48)*ease((6-age)/.56)
  const turn=angleDiff(bed.heading-heading)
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
  function path(distance:number,side:number) {
    const t=clamp(distance/length)
    const left=cord.strand(-1,t), right=cord.strand(1,t)
    const mix=(1+side)*.5
    const u=left.u+(right.u-left.u)*mix, v=left.v+(right.v-left.v)*mix
    const h=left.h+(right.h-left.h)*mix-(left.drop+(right.drop-left.drop)*mix)*load-left.give*(leftPull+(rightPull-leftPull)*mix)
    if (distance<0) return {u:u+distance*Math.cos(heading),v:v+distance*Math.sin(heading),
      h:h-.009*ease(-distance/.09),yaw:heading,slope:0}
    if (distance>length) {
      const f=clamp((distance-length)/across), tail=Math.max(0,distance-end)
      const yaw=heading+turn*ease(f)
      return {u:u+(bed.u-sign*.078*side-u)*f,v:v+(bed.v-v)*f+sign*tail,
        h:h+(bed.h+landing-bed.sag*load-h)*ease(f),yaw,slope:0}
    }
    return {u,v,h,yaw:heading,slope:pitch}
  }

  // Keep the haunch and shoulder a belly's depth above their respective
  // surfaces. The shoulder crests the rim before the hind legs do.
  function spine(s:number) {
    const a=path(s,0)
    const angle=pitch*ease((s+.09)/.18)*ease((length+.08-s)/.16)
    const r=.067*size+.009*weight, back=r*Math.sin(angle)
    return {u:a.u-back*Math.cos(a.yaw),v:a.v-back*Math.sin(a.yaw),
      h:Math.max(foot.h-.009+r,a.h+r*Math.cos(angle))}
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
    const i=Math.floor(step), f=ease((step-i-.25)*2)
    const at=(j:number)=>path(j===count ? length : j*interval,side)
    const a=at(i),b=at(i+1)
    const slope=a.slope+(b.slope-a.slope)*f
    const yaw=a.yaw+(b.yaw-a.yaw)*f
    const height=(j:number)=>j>=0 && j<=count ? .0125 : j>count ? .008 : 0
    const knot=f===0 ? i : f===1 ? i+1 : -1
    const pad=height(i)+(height(i+1)-height(i))*f+.012*Math.sin(Math.PI*f)
    const x=a.u+(b.u-a.u)*f-move.u-pad*Math.sin(slope)*Math.cos(yaw)
    const z=a.v+(b.v-a.v)*f-move.v-pad*Math.sin(slope)*Math.sin(yaw)
    return {x:(c*x+s*z)/cm,z:(c*z-s*x)/cm,y:(a.h+(b.h-a.h)*f+pad*Math.cos(slope)-move.h!)/cm,
      knot:knot>count ? -1 : knot,slope,yaw:angleDiff(bearing-yaw)}
  }
  // Follow the incline back to the deck, a link at a time. The tip is
  // still at the bottom when the shoulders have already turned uphill.
  function trail(i:number) {
    const at=d-(.058+i*.076)*size
    return pitch*ease((at-.02)/.17)*ease((length+.02-at)/.18)
  }
  move.grips={leftPull,rightPull,angle,grip,trail}
  return move
}

export type Grips={leftPull:number;rightPull:number;angle:number;trail:(i:number)=>number;grip:(side:number,fore:boolean)=>{
  x:number;y:number;z:number;slope:number;yaw:number;knot:number
}}
