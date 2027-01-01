import { Quaternion, type Group } from 'three/webgpu'
import { placeOf } from '../../chain'
import { limb, point, settle, unit, type Print } from '../../mireFauna/models/limb'
import { color, joint, mix, Sculpt, sides, smooth, type Coat, type Socket } from '../../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { face } from './face'
import { pinion, wing } from './wing'

/** Colour stays with an individual, including at the lower detail levels. */
export const plumages = [
  [0xffcebc,0xff9b8b,0xf35049,0xab273d],
  [0xffdec9,0xffb6a3,0xea6862,0x943345],
  [0xfcb0a6,0xfb8175,0xf43846,0xb1213a],
  [0xe8ded5,0xd4bbb1,0xc3968e,0x935964],
].map(([down,blush,coral,ruff])=>({down:color(down),blush:color(blush),coral:color(coral),ruff:color(ruff)}))
export type Plumage = typeof plumages[number]

/** Root at the bed. A print is in the root frame, before any weight shift. */
export interface FlamingoPose {
  water?: number
  feed?: number
  tuck?: number
  stretch?: number
  salute?: number
  turn?: number
  pitch?: number
  tilt?: number
  blink?: number
  shift?: number
  rise?: number
  prints?: readonly Print[]
}

const count=19, length=.03058, breast=.218, base=.815
const up=point(0,1), down=point(0,-1), across=point(0,0,1),forward=point(1)
const hipX=.029,hipY=.648
// The cervical chain folds forward from the breast and turns back in
// the last links. Its vertical reach sets the pitch needed at the hip.
const fishing=Array.from({length:count},(_,i)=>{
  const u=(i+.5)/count
  return -1.69-1.49*smooth(u,0,.245)+.57*smooth(u,.82,1)
})
const drop=fishing.reduce((d,bend)=>d-length*Math.cos(bend),0)
const lever=Math.hypot(breast-hipX,base-hipY)
const slope=Math.atan2(breast-hipX,base-hipY)
const slate=color(0x53616e), silver=color(0x97a3a5), ankle=color(0xcf656b)

function spine(root: Group, body: Group) {
  const neck:Group[]=[]
  for(let i=0;i<count;i++) {
    neck.push(i ? joint(neck[i-1],'neck '+(i+1),0,length) : joint(body,'neck 1',breast,base))
  }
  const head=joint(neck[count-1],'skull',0,length)
  const links=strand(root,body,[...neck,head].map((bone,i)=>({
    bone,at:point(breast,base+i*length-(i===count ? .033 : 0)),way:up,soft:i ? .025 : .036,
  })))
  // Both the mantle and the breast reach this height. Only the breast turns.
  const hold:Hold={...links,weigh(p,w,out) {
    if (p.x<.153 && p.y<.93) out.set(body,w)
    else links.weigh(p,w,out)
  }}
  const previous=new Quaternion(),turn=new Quaternion(),twist=new Quaternion()
  const level=new Quaternion(),sweep=new Quaternion()
  function pose(stretch:number,yaw:number,pitch:number,tilt:number,feed:number,tuck:number,water:number) {
    // Pitch about the hips rather than shortening the supporting legs.
    // Keep the crown just above the water as the head sweeps a shallow arc.
    const reach=water+.063-hipY-body.position.y+drop*Math.cos(yaw)
    const lean=feed*Math.max(0,Math.min(.66,Math.acos(Math.max(-1,Math.min(1,reach/lever)))-slope))
    body.rotation.z=-lean
    body.position.x=hipX*(1-Math.cos(lean))-hipY*Math.sin(lean)
    body.position.y+=hipY*(1-Math.cos(lean))+hipX*Math.sin(lean)
    level.setFromAxisAngle(across,lean)
    sweep.setFromAxisAngle(forward,feed*yaw)
    previous.identity()
    for(let i=0;i<count;i++) {
      const u=(i+.5)/count
      // Absolute tangent at each vertebra. The lower loop opens first, then
      // the upper one straightens. The head flags through the whole nape.
      const sway=1.02*Math.sin(2.22*Math.PI*u-.53)*(1-smooth(stretch,.16*u,.88+.12*u))
      const reach=sway-.14*(1-u)-.014+pitch*smooth(u,.62,1)*.62
      // The inverted bill skims the surface. The feeding curve rolls
      // forward from the breast, the sleeping arc curls over the back.
      const curl=-.25+2.98*smooth(u,.04,.76)-2.32*smooth(u,.74,1)
      const bend=reach+(fishing[i]-reach)*feed+(curl-reach)*tuck
      turn.setFromAxisAngle(up,-yaw*smooth(u,.29,1)*.81*(1-feed)+.23*tuck)
      turn.multiply(neck[i].quaternion.setFromAxisAngle(across,bend))
      // Roll around the local tangent so the bill lies back over the
      // wing without asking the skull joint for a half turn.
      if(feed) turn.premultiply(sweep).premultiply(level)
      if(tuck) turn.multiply(twist.setFromAxisAngle(up,Math.PI*tuck*smooth(u,.15,.97)))
      neck[i].quaternion.copy(previous).invert().multiply(turn)
      previous.copy(turn)
    }
    head.rotation.set(tilt,-yaw+(Math.PI+.23)*tuck,pitch*(1-feed)-1.91*feed-.48*tuck,'YZX')
    head.quaternion.premultiply(level).premultiply(previous.invert())
  }
  return {head,hold,pose}
}

function torso(coat:Sculpt, paint:Plumage, sockets:Socket[]) {
  const {down,blush,coral}=paint
  const top=base+count*length
  const neck=Array.from({length:count-1},(_,i)=>{
    const u=i/(count-1),r=.0212+.0273*(1-u)**4+.005*u**6
    return [breast,base+i*length,0,r,r*.95]
  })
  // Keep the last sections horizontal all the way up to the crown.
  // Turning a ring with the bill pinches the skin under the chin.
  coat.loft([
    [-.312,.714,0,.009,.024],[-.267,.734,0,.042,.061],[-.209,.746,0,.072,.087],
    [-.141,.753,0,.107,.108],[-.079,.744,0,.136,.129],[-.019,.732,0,.139,.129],
    [.043,.723,0,.132,.122],[.106,.715,0,.111,.097],[.152,.714,0,.088,.078],
    [.183,.731,0,.072,.068],[.204,.758,0,.063,.059],[.215,.784,0,.055,.052],
    ...neck,
    [breast,top-.031,0,.031,.028],[breast+.003,top-.015,0,.042,.036],
    [breast+.007,top-.004,0,.05,.041],[breast+.009,top+.01,0,.054,.044],
    [breast+.009,top+.022,0,.053,.043],[breast+.006,top+.032,0,.047,.039],
    [breast+.003,top+.041,0,.039,.033],[breast+.002,top+.046,0,.03,.026],
    [breast,top+.049,0,.018,.016],[breast,top+.05,0,.002,.002],
  ],(p,h,f)=>{
    const throat=smooth(p.x,.06,.18)*(1-smooth(p.y,.73,1.28))
    const edge=.06*Math.cos(41*p.x-24*p.y+f*4)
    const pink=mix(down,blush,.26+.26*h+throat*.32+edge)
    const breastColor=mix(pink,coral,throat*(.18+.13*h))
    const crown=mix(breastColor,down,smooth(p.y,1.17,1.34)*.65)
    return mix(crown,blush,smooth(p.x,.225,.26)*smooth(p.y,top-.03,top-.01))
  },{rings:12,nearRings:18,steps:2,grain:5.5,sockets,farRings:6,
    thin:center=>center.y>=base && center.y<=top-.031})
}

function wader(root:Group,body:Group,s:number) {
  const pad=point(.021*s,0,s*.044)
  // The knee is concealed in the plumage. The long visible link below
  // the backward bend is the tarsometatarsus.
  const leg=limb(root,body,s<0?'left shin':'right shin',point(hipX,hipY,pad.z),pad,
    {upper:.294,lower:.349,ankle:.013,fore:true},point(-1))
  const hock=point()
  placeOf(leg.lower,root,hock)
  const socket:Socket={at:point(.012,.605,pad.z),way:point(0,-1,.18*s),along:.045,across:.032}
  return {...leg,hock,socket}
}

function shin(root:Group,coat:Sculpt,paint:Plumage,leg:ReturnType<typeof wader>) {
  const {upper,lower,foot,hock:h,pad,socket}=leg
  const {x,z}=pad
  coat.over(strand(root,upper,[
    {bone:lower,at:h,way:down,soft:.025},
    {bone:foot,at:point(x,.013,z),way:down,soft:.014},
  ]))
  const at=(y:number)=>h.x+(x-h.x)*(h.y-y)/(h.y-.013)
  coat.limb(socket,[
    [.015,.591,z,.034,.029],[.01,.561,z,.018,.015],[.006,.543,z,.009],
    [h.x+.007,h.y+.034,z,.0075],[h.x+.002,h.y+.014,z,.0105],
    [h.x,h.y,z,.014,.011],[at(h.y-.014),h.y-.014,z,.0105],
    [at(h.y-.04),h.y-.04,z,.0073],[at(.058),.058,z,.0067],
    [at(.026),.026,z,.008],[x,.011,z,.011,.013],
  ],(p,hue)=>{
    const skin=mix(slate,silver,.34+.31*hue)
    const joint=Math.max(1-smooth(Math.abs(p.y-h.y),.012,.036),1-smooth(p.y,.024,.061))
    return mix(mix(skin,ankle,.83*joint),paint.down,smooth(p.y,.539,.562))
  },{rings:coat.mobile?10:8,nearRings:10,farRings:coat.mobile?6:undefined,thin:true,steps:2,grain:6,fixedUp:[1,0,0]})
  coat.over(fixed(root,foot))
  // The web has a sole as well as a top. Its end curves in behind
  // each toe and the outer digits project beyond the membrane.
  coat.loft([[x-.013,.01,z,.006,.009],[x+.014,.009,z,.007,.017],[x+.05,.006,z,.004,.032],
    [x+.076,.004,z,.0027,.045],[x+.085,.004,z,.002,.034],[x+.093,.004,z,.0014,.009]],
  (p,h)=>mix(ankle,slate,.27-.17*h),{rings:6,nearRings:10,steps:1,grain:5,fixedUp:[0,1,0]})
  for(const toe of [-1,0,1]) {
    const reach=toe ? .088 : .115
    coat.loft([[x,.011,z,.006],[x+.04,.009,z+.023*toe,.0047],
      [x+reach-.012,.006,z+.045*toe,.004],[x+reach,.003,z+.05*toe,.002]],
    (p,h,f,t)=>mix(ankle,slate,smooth(t,.68,1)),{rings:5,steps:1,grain:5,near:true})
  }
}

export function* flamingo(ctx:Coat,root:Group,paint:Plumage) {
  const body=joint(root,'keel')
  const spineRig=spine(root,body)
  const tail=joint(body,'tail',-.19,.726)
  const legs=sides.map(s=>wader(root,body,s))
  const wings=sides.map(s=>wing(body,s))
  const coat=new Sculpt(ctx,root,'Salt plumage',false,spineRig.hold)
  torso(coat,paint,[...legs,...wings].map(x=>x.socket))
  coat.over(fixed(root,tail))
  coat.loft([[-.374,.684,0,.004,.029],[-.33,.703,0,.016,.063],[-.263,.727,0,.032,.081],
    [-.168,.735,0,.046,.07]],(_p,h)=>mix(paint.blush,paint.coral,.32+.32*h),
    {rings:7,steps:2,grain:3.5})
  for(const leg of legs) shin(root,coat,paint,leg)
  yield
  for(const w of wings) {
    pinion(root,coat,paint,body,w,ctx.mobile)
    yield
  }
  yield* coat.finishSteps()
  const {blink,bill}=yield* face(ctx,root,spineRig.head,paint)
  const roll=new Quaternion()
  return {
    bill,head:spineRig.head,
    pose(p:FlamingoPose) {
      const open=unit(p.salute)
      body.position.set(0,p.rise??0,p.shift??0)
      spineRig.pose(unit(p.stretch),p.turn??0,p.pitch??0,p.tilt??0,unit(p.feed),unit(p.tuck),p.water??.12)
      blink(unit(p.blink))
      tail.rotation.z=-.32*open
      for(let i=0;i<legs.length;i++) {
        const {goal,pad}=legs[i], print=p.prints?.[i]
        goal.at.copy(print?.at??pad)
        goal.turn.identity()
        if(print) goal.turn.copy(print.turn).multiply(roll.setFromAxisAngle(across,-.53*print.lift))
      }
      settle(body,legs)
      for(const w of wings) w.pose(open)
    },
  }
}
