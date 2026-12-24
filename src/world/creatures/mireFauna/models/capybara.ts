import { Group, MathUtils, Quaternion } from 'three/webgpu'
import { Chain } from '../../chain'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { Sculpt, color, joint, mix, sides, smooth, type Socket } from '../../worldFauna/sculpt'
import { limb, point, unit } from './limb'
import type { CapybaraModel, MireBuilder } from './types'

const straw = color(0xaa7749), flax = color(0xebc186), umber = color(0x674332)
const coffee = color(0x422c24), dark = color(0x21181a), black = color(0x100f10)
const stand = .412
export const capyPads = [true,false].flatMap(fore => sides.map(s => point(fore ? .263 : -.294,-stand,s*.139)))

export const buildCapybara: MireBuilder<CapybaraModel> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const pelvis = joint(root,'pelvis',-.29)
  const loin = joint(pelvis,'loin',.185)
  const perch = joint(loin,'perch',0,.249)
  const chest = joint(loin,'chest',.258)
  const base = joint(chest,'neck',.111,.049)
  const head = joint(base,'head',.137,.073)
  const nose = joint(head,'nose',.296,.078)
  const eyes = joint(head,'eyes',.106,.093)
  const ears = sides.map(s => joint(head,s<0?'left ear':'right ear',-.02,.139,s*.119))
  const neck = new Chain([base],head,[.64],[1])
  const legs = capyPads.map((pad,i) => {
    const fore = i<2, s = Math.sign(pad.z), x = fore ? .242 : -.3
    const leg = limb(root,fore ? chest : pelvis,(fore?'fore':'hind')+(s<0?' L':' R'),
      point(x-(fore?.153:-.29),-.037,pad.z),pad,
      {fore,upper:.184,lower:.191,ankle:.032},point(fore?-1:1,0,s*.07))
    const socket: Socket = {at:point(x,-.146,s*.155),way:point(0,-1,s*.66),along:fore?.114:.136,across:.116}
    return {...leg,s,fore,x,socket}
  })

  // Each shoulder and haunch carries some of the flank. The top of the back
  // between them rides on the loin alone, including the passenger's seat.
  const back = strand(root,pelvis,[
    {bone:loin,at:point(-.255),way:point(1),soft:.105},
    {bone:chest,at:point(.051),way:point(1),soft:.111},
    {bone:base,at:point(.245,.054),way:point(1,.31),soft:.14},
    {bone:head,at:point(.398,.111),way:point(1,.22),soft:.113},
  ])
  const pelt: Hold = {
    root,bones:[...back.bones,...legs.map(l=>l.upper)],
    weigh(p,amount,shares) {
      const leg = legs[(p.x>0?0:2)+(p.z>0?1:0)]
      const take = .65*smooth(Math.abs(p.z),.036,.158)*(1-smooth(p.y,-.13,.132))*
        (1-smooth(Math.abs(p.x-leg.x),.055,.208))
      back.weigh(p,amount*(1-take),shares)
      if (take) shares.set(leg.upper,amount*take)
    },
  }
  const coat = mix(straw,umber,.22*ctx.random())
  const hair = new Sculpt(ctx,root,'Russet guard coat',false,pelt)
  hair.loft([
    [-.549,-.018,0,.035,.047],[-.53,-.008,0,.121,.139],[-.472,.006,0,.185,.192],
    [-.384,.014,0,.226,.22],[-.288,.014,0,.242,.239],[-.202,.006,0,.246,.245],
    [-.105,.004,0,.245,.243],[.005,.003,0,.238,.238],[.113,.009,0,.226,.219],
    [.217,.024,0,.215,.204],[.297,.056,0,.194,.181],[.359,.085,0,.178,.162],
    [.421,.111,0,.17,.161],[.493,.12,0,.164,.158],[.553,.112,0,.152,.15],
    [.617,.103,0,.143,.132],[.66,.104,0,.13,.114],[.681,.106,0,.109,.092],[.689,.107,0,.076,.067],
  ],(p,h,f) => {
    // Flatten the end and sides of the muzzle. Leave the cheek full behind it.
    const face = smooth(p.x,.517,.682)
    p.z *= 1+.31*face*(1-Math.abs(f))
    p.y += .027*h*(1-Math.abs(h))*face
    const cheek = smooth(p.x,.334,.534)*(1-face)*smooth(-h,.13,.84)
    const gold = mix(coat,flax,.29*cheek+.13*smooth(-h,.31,.87))
    return mix(mix(gold,umber,.18*h*h+.06*Math.sin(92*p.x+57*p.z)),coffee,.82*face)
  },{rings:17,nearRings:24,steps:2,coat:.012,grain:2.7,fixedUp:[0,1,0],sockets:legs.map(l=>l.socket)})

  for (const {upper,lower,foot,fore,s,pad,x,socket} of legs) {
    const k = fore?1:1.16, e = x+(fore?-.052:.066), z = pad.z
    const down = point(0,-1)
    hair.over(strand(root,upper,[
      {bone:lower,at:point(e,-.207),way:down,soft:.086},
      {bone:foot,at:point(pad.x,-.367),way:down,soft:.032},
    ]))
    hair.limb(socket,[
      [x,-.16,z,.108*k,.078],[e*.5+x*.5,-.195,z,.091*k,.075],
      [e,-.22,z,.075*k,.062],[e,-.25,z,.066,.059],
      [e*.65+pad.x*.35,-.295,z,.049,.048],[pad.x,-.349,z,.034,.035],
      [pad.x,-.375,z,.037,.038],[pad.x+.02,-.395,z,.052,.041],
      [pad.x+.029,-.409,z,.045,.035],
    ],(p,h,f,t)=>{
      p.y += (.064*s*f-.038)*(1-smooth(t,0,.48))
      return mix(coat,coffee,.16+.69*smooth(t,.33,.93))
    },{rings:9,nearRings:12,steps:2,fixedUp:[1,0,0],grain:2})
    hair.over(fixed(root,foot))
    const digits = fore?4:3
    for (let i=0;i<digits;i++) {
      const j=i-(digits-1)*.5, end=pad.x+.11-.011*Math.abs(j)
      hair.loft([[pad.x+.031,-.39,z+.015*j,.016,.019],[end-.022,-.397,z+.023*j,.014,.013],
        [end,-.406,z+.027*j,.005,.008]],(_p,h,f,t)=>mix(umber,dark,.36+.64*t),
      {rings:6,steps:2,near:true,fixedUp:[0,1,0]})
    }
  }
  hair.finish()

  const skull = fixed(root,head)
  const face = new Sculpt(ctx,head,'Cheeks',false,skull)
  const wet = new Sculpt(ctx,head,'Nostrils',true,skull)
  wet.loft([[.251,.059,0,.031,.07],[.277,.054,0,.05,.099],
    [.295,.054,0,.033,.079],[.3,.057,0,.013,.051]],
  (_p,h)=>mix(dark,umber,.19*(1+h)),{rings:13,steps:2,fixedUp:[0,1,0]})
  for (const [i,s] of sides.entries()) {
    wet.oval([.293,.073,.05*s],[.009,.012,.017],black,.42,7,true)
    face.tube([[.206,-.067,.119*s,.001],[.261,-.064,.091*s,.004],
      [.289,-.066,.042*s,.003],[.292,-.069,0,.003]],dark,5,2)
    // The lid grows up around the eye. Its inner corner stays high.
    face.loft([[.062,.094,s*.126,.007],[.096,.095,s*.13,.032,.021],
      [.123,.094,s*.124,.027,.02],[.148,.094,s*.113,.004]],
    (_p,h)=>mix(umber,coat,.6+.29*h),{rings:9,steps:3,near:true})
    const ear = new Sculpt(ctx,ears[i],'Round pinna',false,strand(root,head,[
      {bone:ears[i],at:point(.381,.265,s*.119),way:point(0,1,s*.2),soft:.037},
    ]))
    ear.loft([[-.003,-.035,-.016*s,.019,.024],[0,.003,.008*s,.024,.038],
      [-.006,.038,.029*s,.021,.045],[-.01,.066,.032*s,.015,.032],[-.015,.077,.033*s,.006,.01]],
    (p,h,f,t) => {
      const bowl = smooth(h,.38,.95)*smooth(t,.17,.46)*(1-smooth(t,.63,.9))
      p.x -= .023*bowl
      return mix(mix(coat,coffee,smooth(t,.07,.6)),dark,bowl)
    },{rings:9,nearRings:13,steps:2,fixedUp:[1,0,0]})
    ear.finish()
    for (let j=0;j<3;j++) {
      const y = -.027+.014*j
      face.tube([[.211,y,.134*s,.0014],[.256,y-.006,.157*s,.001],
        [.289+.009*j,y-.019,.191*s,.0003]],flax,4,1)
    }
  }
  face.finish()
  wet.over(fixed(root,eyes))
  for (const s of sides) {
    wet.loft([[.08,.092,.144*s,.003],[.098,.093,.146*s,.016,.012],
      [.115,.094,.141*s,.015,.012],[.131,.096,.133*s,.002]],
    (_p,h)=>mix(black,coffee,.47*smooth(-h,.14,.9)),{rings:10,steps:2,near:true})
    wet.oval([.111,.099,.154*s],[.004,.003,.002],0xfff8dc,0,5,'only')
  }
  wet.finish()
  const phase = ctx.random()*Math.PI*2
  const turn = new Quaternion()
  return { root,model:{
    length:1.25,stand,perch,nose,waterline:.263,halfExtents:point(.72,.42,.29),
    pose(p,t) {
      const roll = MathUtils.clamp(p.side,-1,1), resting = Math.abs(roll)
      const swim = unit(p.float)*(1-resting)
      const loaf = unit(p.loaf)*(1-swim)*(1-resting)
      const walk = unit(p.gait)*(1-loaf)*(1-resting)*(1-swim)
      const breath = Math.sin(1.74*t+phase+.27*Math.sin(.46*t+phase))
      const sway = walk*Math.sin(p.stride)
      const rock = .008*walk*Math.cos(p.stride*2-.42)
      pelvis.position.set(-.29,-.145*loaf-.144*resting+rock,.012*sway)
      pelvis.rotation.set(1.57*roll+.052*sway,-.038*sway,.009*walk*Math.cos(p.stride))
      loin.position.y = .004*breath-.009*unit(p.passenger)
      loin.rotation.set(-.058*sway,.033*sway,.011*walk*Math.sin(p.stride*2))
      chest.rotation.set(-.039*sway,.037*sway,.013*breath-.019*loaf)
      const pitch = MathUtils.clamp(p.headPitch,-.4,.45)*(1-swim)
      const yaw = MathUtils.clamp(p.headYaw,-.68,.68)
      neck.spread(-.44*yaw,.28*swim-.65*pitch-.044*loaf)
      head.rotation.set(.047*yaw,-.56*yaw,-.065*swim-.35*pitch+.01*breath-.016*sway,'YZX')
      eyes.scale.y = 1-.96*unit(p.blink)
      for (const [i,ear] of ears.entries()) {
        const flick = Math.max(0,Math.cos(1.91*t+phase+2.73*i))**34
        ear.rotation.set(sides[i]*(.26*flick+.1*loaf),-.38*yaw,.11*flick-.06*swim)
      }
      for (const [i,l] of legs.entries()) {
        const {goal,pad,fore,s} = l
        const print = p.prints?.[i]
        const stroke = p.stride+(s<0?Math.PI:0)+(fore?1.64:0)+.6*Math.sin(2.2*t+phase)*swim
        goal.at.copy(print?.at??pad)
        goal.turn.identity()
        if (print) goal.turn.copy(print.turn)
        else {
          goal.at.x += .092*walk*Math.cos(stroke)
          goal.at.y += .063*walk*Math.max(0,Math.sin(stroke))
        }
        goal.at.x += (fore?.045:-.042)*loaf
        goal.at.lerp(sweep.set(pad.x-.148+.104*Math.cos(stroke),-.229+.056*Math.sin(stroke),s*.164),swim)
        goal.turn.multiply(turn.setFromAxisAngle(across,-.58*swim-.25*(print?.lift??0)))
        if (resting) {
          goal.at.lerp(sweep.copy(pad).applyQuaternion(pelvis.quaternion),resting)
          goal.at.y -= .144*resting
          goal.turn.slerp(pelvis.quaternion,resting)
        }
        l.solve()
      }
    },
  }}
}

const sweep = point(), across = point(0,0,1)
