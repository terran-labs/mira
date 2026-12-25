import { Group, Quaternion, Vector3 as V } from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import { solveLimb } from '../../rig'
import { fixed, strand } from '../../worldFauna/skin'
import { Sculpt, joint, sides, color, mix, smooth } from '../../worldFauna/sculpt'
import { signed, unit } from './face'
import type { FoxPose, IceBuilder } from './types'

const snow = color(0xfff8e9), shade = color(0x9cb5cf), deep = color(0x586d8c), soot = color(0x1c2839)
const STAND = .233

export const buildFox: IceBuilder<FoxPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.name = 'Winter fox'
  root.scale.setScalar(scale)
  const body = joint(root,'body'), haunch = joint(body,'haunch',-.078)
  const shoulders = joint(body,'shoulders',.055,.002)
  const neck = joint(shoulders,'neck',.06,.022), head = joint(neck,'head',.054,.035)
  const eyes = joint(head,'eyes',.085,.036), nose = joint(head,'nose',.155,.007)
  const powder = joint(head,'snow',.145,.018)
  const glance = new Chain([shoulders,neck,head],nose,[.65,1.08,1.4],[.205,.334,.461])
  const dock = joint(haunch,'tail1',-.103,.014), brush = joint(dock,'tail2',-.1)
  const curl = joint(brush,'tail3',-.096), end = joint(curl,'tail4',-.083)
  const tip = joint(end,'tip',-.085)
  const tail = new Chain([dock,brush,curl,end],tip,[1.55,1.29,1.08,.86],[.39,.29,.19,.13])
  const way = new V(1,0,0), down = new V(0,-1,0)
  const fur = strand(root,end,[
    {bone:curl,at:new V(-.46),way,soft:.053},{bone:brush,at:new V(-.377),way,soft:.057},
    {bone:dock,at:new V(-.281),way,soft:.063},{bone:haunch,at:new V(-.206),way,soft:.049},
    {bone:shoulders,at:new V(-.015),way,soft:.093},
    {bone:neck,at:new V(.115),way,soft:.046},{bone:head,at:new V(.167),way,soft:.042},
  ])
  const ears = sides.map(s => ({
    s, ear:joint(head,s < 0 ? 'earL' : 'earR',.03,.097,s*.048),
    socket:{at:new V(.199,.156,s*.048),way:new V(0,1,.22*s),along:.023,across:.035},
  }))
  const legs = [true,false].flatMap(fore => sides.map(s=>{
    const x = fore ? .12 : -.131, z = s*.066, base = fore ? shoulders : haunch
    const id = (fore ? 'fore' : 'hind') + (s < 0 ? 'L' : 'R')
    const upper = joint(base,id,x-base.position.x,-.028-base.position.y,z)
    const lower = joint(upper,id+'Lower',0,-.11)
    const foot = joint(lower,id+'Paw',0,-.133)
    const spec = {fore,upper:.11,lower:.111,ankle:.022}
    const goal = { at:new V(), turn:new Quaternion(), pole:new V(fore ? -1 : 1,0,0) }
    const socket = {at:new V(x,-.1,z),way:new V(0,-1,.39*s),along:fore ? .059 : .066,across:.046}
    return { fore,s,x,z,upper,lower,foot,spec,goal,socket }
  }))
  // One winter coat, from the blue shade beneath the brush to the short fur between the eyes.
  const suit = new Sculpt(ctx,body,'Winter ruff',false,fur)
  suit.loft([
    [-.545,.014,0,.009],[-.523,.014,0,.044],[-.469,.013,0,.083,.077],
    [-.424,.01,0,.093,.087],[-.348,.012,0,.086,.079],[-.274,.015,0,.079,.072],
    [-.217,.008,0,.084,.078],[-.173,0,0,.116,.106],[-.131,-.003,0,.131,.113],
    [-.046,.015,0,.095,.083],[.012,.005,0,.111,.099],[.074,-.003,0,.142,.118],
    [.111,.006,0,.154,.13],[.148,.025,0,.137,.125],[.174,.045,0,.111,.111],
    [.202,.068,0,.106,.116],[.225,.075,0,.097,.105],[.245,.075,0,.081,.085],
    [.259,.066,0,.052,.053],[.271,.055,0,.033,.038],[.292,.054,0,.028,.031],
    [.315,.057,0,.016,.018],
  ],(p,top,side)=>{
    // The cheek fans out above the chin. The throat hangs in a point between the forelegs.
    const bib = smooth(p.x,.036,.11)*(1-smooth(p.x,.13,.2))
    const ruff = smooth(p.x,.17,.2)*(1-smooth(p.x,.22,.26))
    p.z *= 1+.38*ruff*Math.min(0,top)
    p.y -= .021*bib*smooth(-top,.58,1)
    const cheek = ruff*smooth(Math.abs(side),.25,.92)
    const under = smooth(-top,.04,.94)
    const brush = 1-smooth(p.x,-.32,-.2)
    const rootShade = smooth(p.x,-.53,-.34)*brush
    const back = mix(shade,snow,.66+.3*top+.23*bib-.12*cheek-.27*rootShade)
    return mix(back,deep,.36*under+.27*rootShade*under-.15*bib*under)
  },{fixedUp:[0,1,0],rings:13,steps:2,grain:3,coat:.013,
    sockets:[...ears.map(e=>e.socket),...legs.map(l=>l.socket)]})
  for (const {s,ear,socket} of ears) {
    suit.over(strand(root,fur,[{bone:ear,at:socket.at,way:socket.way,soft:.015}])).limb(socket,[
      [.2,.17,s*.048,.02,.036],[.202,.19,s*.049,.017,.028],
      [.201,.216,s*.052,.01,.014],[.199,.235,s*.054,.003,.0035],
    ],(p,top,side,t)=>{
      const hollow = smooth(-top,.02,.82)*(1-smooth(t,.55,.91))
      p.x -= .014*hollow
      return mix(snow,deep,hollow*(1-.25*Math.abs(side)))
    },{fixedUp:[-1,0,0],rings:9,steps:2,grain:3,coat:.004})
  }
  for (const {x,z,s,upper,lower,foot,socket,fore} of legs) {
    const leg = strand(root,fur,[
      {bone:upper,at:socket.at,way:down,soft:.052},
      {bone:lower,at:new V(x,-.138,z),way:down,soft:.034},
      {bone:foot,at:new V(x,-.249,z),way:down,soft:.018},
    ])
    suit.over(leg).limb(socket,[
      [x,-.107,z,fore ? .056 : .062,.045],[x,-.144,z,fore ? .038 : .042,.035],
      [x,-.177,z,.029,.026],[x,-.211,z,.021,.02],[x,-.239,z,.02,.021],
      [x+.012,-.249,z,.033,.026],[x+.018,-.262,z,.038,.028],[x+.016,-.271,z,.034,.026],
    ],(_,top,side,t)=>mix(shade,snow,.43+.28*side*s+.1*top-.16*smooth(t,.69,1)),
    {fixedUp:[1,0,0],rings:8,steps:2,grain:3,coat:.005})
  }
  suit.over(fixed(root,head)).loft([[.304,.064,0,.011,.014],[.315,.067,0,.013,.017],
    [.324,.065,0,.006,.011]],soot,{rings:8})
  const glass = new Sculpt(ctx,eyes,'Fox eyes',true)
  for (const s of sides) {
    glass.oval([.001,0,s*.065],[.014,.011,.011],0x0b101a,.19,9,true)
    glass.oval([.008,.004,s*.073],[.0028,.0027,.002],0xe6f5ff,0,5)
    suit.loft([[.285,.05,s*.034,.0008],[.291,.044,s*.03,.0015],
      [.311,.045,s*.02,.0008]],soot,{rings:5,near:'only'})
  }
  glass.finish()
  suit.over(fixed(root,powder)).oval([.314,.079,0],[.014,.008,.015],0xffffff,0,7,true)
  suit.oval([.322,.073,.008],[.009,.007,.009],0xe3f4ff,0,6,true)
  suit.finish()
  const target = new V(), pad = new V(), inverse = new Quaternion()
  return {root,model:{
    length:.85,stand:STAND,nose,halfExtents:new V(.56,.25,.16),
    pose(p,t) {
      const sleep = unit(p.curl), free = 1-sleep
      const leap = free*unit(p.pounce), bow = free*unit(p.playBow)
      const low = sleep+free*unit(p.crouch), listen = free*unit(p.ears)*smooth(p.headPitch,.12,.45)
      const gait = free*unit(p.gait), bound = smooth(gait,.5,1)
      const phase = p.stride*Math.PI*2
      body.position.set(0,-.095*low-.04*bow+.009*gait*Math.sin(2*phase),-.018*listen)
      body.rotation.set(0,0,-.28*bow-.12*leap+.11*bound*Math.sin(phase))
      haunch.rotation.set(0,.32*sleep,.17*bound*Math.sin(phase-.55)+.14*bow)
      glance.spread(-.87*free*signed(p.headYaw)-2.65*sleep,
        .33*bow-.2*leap-.26*sleep-.67*free*signed(p.headPitch),.9*free*signed(p.headRoll))
      eyes.scale.y = 1-.965*Math.max(sleep,unit(p.blink))
      powder.scale.setScalar(Math.max(.001,unit(p.snow ?? 0)))
      for (const {s,ear} of ears) {
        ear.rotation.set(s*(.035+.425*sleep),s*.19*listen,.21-.45*unit(p.ears)+.54*sleep+.075*Math.sin(4*t+s))
      }
      // The last part of the brush follows the base. In sleep its tip comes round over the nose.
      tail.trail(t,.066,(at,a)=>{
        a.y = 3.31*sleep + free*(1.08*signed(p.tailSway)+.23*gait*Math.sin(phase+(at-t)*8))
        a.z = free*(.36-1.33*signed(p.tailLift)-.52*bow+.084*Math.sin(at*2.4))+.19*sleep
      })
      if (sleep > .62) {
        placeOf(nose,body,target)
        target.sub(haunch.position).applyQuaternion(inverse.copy(haunch.quaternion).invert())
        target.x += .032
        target.y -= .01
        tail.reach(pad.copy(tail.end).lerp(target,smooth(sleep,.62,1)))
      }

      for (const leg of legs) {
        const {fore,s,x,z,goal} = leg
        const offset = (fore ? 0 : .5) + (s < 0 ? .5*(1-bound) : 0)
        const cycle = p.stride + offset, u = cycle-Math.floor(cycle)
        const plant = .48-.16*bound, swing = unit((u-plant)/(1-plant))
        const step = gait > .75 ? .587 : gait > .4 ? .55 : .4
        const walk = smooth(gait,0,.22)
        const stride = walk*step*plant*(u < plant ? .5-u/plant : smooth(swing,0,1)-.5)
        const lifted = fore && s > 0 ? listen : 0
        goal.at.set(x + stride + (fore ? .093 : -.038)*bow + .033*lifted,
          -STAND + .046*walk*Math.sin(Math.PI*swing)+.058*lifted,z)
        if (leap || sleep) {
          placeOf(leg.upper,root,pad)
          pad.x += (fore ? .151 : -.14)*leap + (fore ? -.045 : .053)*sleep
          pad.y -= .122*leap+.101*sleep
          pad.z -= s*.038*leap
          goal.at.lerp(pad,leap+sleep)
        }
        solveLimb(leg,root,leg.spec,goal)
      }
    },
  }}
}
