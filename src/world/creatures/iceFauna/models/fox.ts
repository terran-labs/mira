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
  const eyes = joint(head,'eyes',.075,.037), nose = joint(head,'nose',.161,.008)
  const powder = joint(head,'snow',.151,.018)
  const glance = new Chain([shoulders,neck,head],nose,[.65,1.08,1.4],[.205,.334,.461])
  const dock = joint(haunch,'tail1',-.103,.014), brush = joint(dock,'tail2',-.1)
  const curl = joint(brush,'tail3',-.096), end = joint(curl,'tail4',-.083)
  const tip = joint(end,'tip',-.085)
  const tail = new Chain([dock,brush,curl,end],tip,[1.55,1.29,1.08,.86],[.39,.29,.19,.13])
  const way = new V(1,0,0), down = new V(0,-1,0)
  const fur = strand(root,end,[
    {bone:curl,at:new V(-.46),way,soft:.053},{bone:brush,at:new V(-.377),way,soft:.057},
    {bone:dock,at:new V(-.281),way,soft:.063},{bone:haunch,at:new V(-.206),way,soft:.049},
    {bone:body,at:new V(-.078),way,soft:.082},{bone:shoulders,at:new V(.055),way,soft:.078},
    {bone:neck,at:new V(.115),way,soft:.046},{bone:head,at:new V(.167),way,soft:.042},
  ])
  const ears = sides.map(s => ({
    s, ear:joint(head,s < 0 ? 'earL' : 'earR',.024,.087,s*.064),
    socket:{at:new V(.19,.149,s*.065),way:new V(0,1,.47*s),along:.029,across:.026},
  }))
  const legs = [true,false].flatMap(fore => sides.map(s=>{
    const x = fore ? .12 : -.131, z = s*.066, base = fore ? shoulders : haunch
    const id = (fore ? 'fore' : 'hind') + (s < 0 ? 'L' : 'R')
    const upper = joint(base,id,x-base.position.x,-.028-base.position.y,z)
    const lower = joint(upper,id+'Lower',0,-.11)
    const foot = joint(lower,id+'Paw',0,-.133)
    const spec = {fore,upper:.11,lower:.111,ankle:.022}
    const goal = { at:new V(), turn:new Quaternion(), pole:new V(fore ? -1 : 1,0,0) }
    const socket = {at:new V(x,-.091,z),way:new V(0,-1,.42*s),along:fore ? .049 : .058,across:.041}
    return { fore,s,x,z,upper,lower,foot,spec,goal,socket }
  }))
  // One winter coat, from the blue shade beneath the brush to the short fur between the eyes.
  const suit = new Sculpt(ctx,body,'Winter ruff',false,fur)
  suit.loft([
    [-.545,.014,0,.009],[-.519,.014,0,.046],[-.465,.013,0,.072,.069],
    [-.396,.011,0,.086,.079],[-.323,.014,0,.086,.078],[-.263,.014,0,.067],
    [-.225,.014,0,.055],[-.194,.003,0,.099,.094],[-.138,-.003,0,.128,.116],
    [-.054,-.009,0,.124,.108],[.022,-.008,0,.122,.105],[.094,.003,0,.142,.125],
    [.132,.02,0,.14,.128],[.165,.043,0,.118,.116],[.19,.065,0,.107,.112],
    [.224,.076,0,.096,.105],[.249,.076,0,.079,.086],[.271,.071,0,.054,.064],
    [.297,.054,0,.035,.043],[.32,.058,0,.02,.025],
  ],(p,top,side)=>{
    const bib = smooth(p.x,.04,.14)*(1-smooth(p.x,.14,.21))
    const cheek = smooth(p.x,.18,.24)*smooth(Math.abs(side),.25,.92)
    const under = smooth(-top,.04,.94)
    const brush = 1-smooth(p.x,-.32,-.2)
    const rootShade = smooth(p.x,-.53,-.34)*brush
    const back = mix(shade,snow,.66+.3*top+.14*bib-.19*cheek-.27*rootShade)
    return mix(back,deep,.36*under+.27*rootShade*under)
  },{fixedUp:[0,1,0],rings:13,nearRings:14,steps:2,grain:3,coat:.013,
    sockets:[...ears.map(e=>e.socket),...legs.map(l=>l.socket)]})
  for (const {s,ear,socket} of ears) {
    suit.over(strand(root,fur,[{bone:ear,at:socket.at,way:socket.way,soft:.015}])).limb(socket,[
      [.191,.16,s*.069,.028,.029],[.195,.179,s*.075,.025,.027],
      [.197,.198,s*.079,.014,.018],[.198,.204,s*.08,.004,.006],
    ],(_,top,side,t)=>mix(snow,deep,smooth(-top,.08,.88)*(1-smooth(t,.58,.87))*(1-.2*Math.abs(side))),
    {rings:9,steps:2,grain:3,coat:.004})
  }
  for (const {x,z,s,upper,lower,foot,socket,fore} of legs) {
    const leg = strand(root,fur,[
      {bone:upper,at:socket.at,way:down,soft:.035},
      {bone:lower,at:new V(x,-.138,z),way:down,soft:.034},
      {bone:foot,at:new V(x,-.249,z),way:down,soft:.018},
    ])
    suit.over(leg).limb(socket,[
      [x,-.109,z,fore ? .042 : .049,.038],[x,-.139,z,.034,.033],
      [x,-.169,z,.026,.025],[x,-.211,z,.019,.019],[x,-.239,z,.02,.021],
      [x+.012,-.249,z,.033,.026],[x+.018,-.262,z,.038,.028],[x+.016,-.271,z,.034,.026],
    ],(_,top,side,t)=>mix(shade,snow,.47+.29*side*s+.16*top-.17*smooth(t,.69,1)),
    {fixedUp:[1,0,0],rings:8,steps:2,grain:3,coat:.005})
  }
  suit.over(fixed(root,head)).loft([[.302,.065,0,.012,.018],[.319,.069,0,.016,.023],
    [.33,.065,0,.007,.013]],soot,{rings:8})
  const glass = new Sculpt(ctx,eyes,'Fox eyes',true)
  for (const s of sides) {
    glass.oval([.001,0,s*.083],[.017,.014,.012],0x0b101a,.19,9,true)
    glass.oval([.006,.005,s*.093],[.0034,.0033,.002],0xe6f5ff,0,5)
    suit.loft([[.269,.051,s*.058,.001],[.283,.043,s*.051,.0023],
      [.303,.043,s*.034,.002],[.32,.049,s*.019,.001]],soot,{rings:5,near:'only'})
  }
  glass.finish()
  suit.over(fixed(root,powder)).oval([.319,.081,0],[.017,.009,.018],0xffffff,0,7,true)
  suit.oval([.328,.075,.01],[.009,.007,.009],0xe3f4ff,0,6,true)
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
        ear.rotation.set(s*(.17+.29*sleep),s*.19*listen,.21-.45*unit(p.ears)+.54*sleep+.075*Math.sin(4*t+s))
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
