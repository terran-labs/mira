import { Group, MathUtils, Quaternion, type Vector3 } from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import { groom } from '../../worldFauna/groom'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { Sculpt, color, joint, mix, randomStream, sides, smooth, type Ground, type Socket } from '../../worldFauna/sculpt'
import { bankNormal, limb, point, settle, unit } from './limb'
import type { CapybaraModel, MireBuilder } from './types'

const straw = color(0xaa7749), flax = color(0xebc186), umber = color(0x674332)
const coffee = color(0x422c24), dark = color(0x21181a), black = color(0x100f10)
const stand = .412
export const capyPads = [true,false].flatMap(fore => sides.map(s => point(fore ? .263 : -.294,-stand,s*.139)))
export const loafShift = (fore: boolean, loaf: number) => (fore ? .045 : -.042)*loaf

// A low stroke can reach the bed even when the belly is afloat. Fold the
// wrist up just enough for both edges of the web and the heel to clear it.
function clearBed(ground: Ground, at: Vector3, turn: Quaternion, swim: number) {
  let floor = at.y
  for (const s of sides) for (let i=0;i<2;i++) {
    sweep.set(i*.112,0,s*.045).applyQuaternion(turn)
    floor = Math.max(floor,ground(at.x+sweep.x,at.z+sweep.z)-sweep.y+.002*swim)
  }
  at.y = floor
}

export const buildCapybara: MireBuilder<CapybaraModel> = (ctx, scale = 1) => {
  // Timing and coat colour must be chosen before the levels diverge.
  const phase = ctx.random()*Math.PI*2
  const bristles = randomStream(Math.floor(ctx.random()*0x100000000))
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
  const ears = sides.map(s => joint(head,s<0 ? 'left ear' : 'right ear',-.02,.139,s*.119))
  const neck = new Chain([base],head,[.64],[1])
  const legs = capyPads.map((pad,i) => {
    const fore = i<2, s = Math.sign(pad.z), x = fore ? .242 : -.3
    const leg = limb(root,fore ? chest : pelvis,(fore ? 'fore' : 'hind')+(s<0 ? ' L' : ' R'),
      point(x-(fore ? .153 : -.29),-.037,pad.z),pad,
      {fore,upper:.184,lower:.191,ankle:.032},point(fore ? -1 : 1,0,s*.07))
    const socket: Socket = {at:point(x,-.146,s*.155),way:point(0,-1,s*.66),along:fore ? .114 : .136,across:.116}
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
    [-.549,-.071,0,.036,.049],[-.53,-.036,0,.11,.131],[-.472,.007,0,.21,.201],
    [-.428,.027,0,.239,.217],[-.384,.037,0,.254,.228],[-.336,.038,0,.262,.237],
    [-.288,.027,0,.265,.243],[-.202,.008,0,.251,.245],
    [-.105,.004,0,.245,.243],[.005,.003,0,.238,.238],[.113,.009,0,.226,.219],
    [.217,.024,0,.215,.204],[.297,.056,0,.194,.181],[.359,.085,0,.178,.162],
    [.421,.111,0,.17,.161],[.458,.118,0,.17,.16],[.493,.121,0,.165,.158],
    [.524,.118,0,.161,.155],[.553,.113,0,.156,.15],
    [.617,.103,0,.143,.132],[.66,.104,0,.13,.114],[.681,.106,0,.109,.092],[.689,.107,0,.076,.067],
  ],(p,h,f) => {
    // Flatten the end and sides of the muzzle. Leave the cheek full behind it.
    const face = smooth(p.x,.517,.682)
    p.z *= 1+.31*face*(1-Math.abs(f))
    p.y += .027*h*(1-Math.abs(h))*face
    p.y -= .026*smooth(-h,.06,.94)*(1-smooth(Math.abs(p.x),.13,.41))
    const cheek = smooth(p.x,.334,.534)*(1-face)*smooth(-h,.13,.84)
    const gold = mix(coat,flax,.43*cheek+.26*smooth(-h,.31,.87))
    return mix(mix(gold,umber,.39*smooth(h,.08,.94)+.053*Math.sin(92*p.x+57*p.z)),coffee,.91*smooth(p.x,.483,.665))
  },{rings:17,nearRings:24,steps:2,grain:2.7,fixedUp:[0,1,0],sockets:legs.map(l=>l.socket)})

  for (const {upper,lower,foot,fore,s,pad,x,socket} of legs) {
    const k = fore ? 1 : 1.14, e = x+(fore ? -.022 : .03), z = pad.z
    const down = point(0,-1)
    hair.over(strand(root,upper,[
      {bone:lower,at:point(e,-.234),way:down,soft:.143},
      {bone:foot,at:point(pad.x,-.367),way:down,soft:.032},
    ]))
    hair.limb(socket,[
      [x,-.12,z,.105*k,.073],[e*.5+x*.5,-.166,z,.098*k,.072],
      [e,-.212,z,.08*k,.066],[e,-.253,z,.066,.058],
      [e*.65+pad.x*.35,-.295,z,.049,.048],[pad.x,-.349,z,.034,.035],
      [pad.x,-.375,z,.037,.038],[pad.x+.02,-.395,z,.052,.041],
      [pad.x+.029,-.409,z,.045,.035],
    ],(p,h,f,t)=>{
      // The inside starts beneath the belly and descends all the way to the paw.
      const inside = .5-.5*s*f
      p.y += inside*Math.min(0,-.257-.148*t-p.y)
      return mix(coat,coffee,.16+.69*smooth(t,.33,.93))
    },{rings:9,nearRings:12,steps:2,fixedUp:[1,0,0],grain:2})
    hair.over(fixed(root,foot))
    // Use the samples saved on the web and short toes for the longer
    // curves of the rump and crown. Keep every toe and its contact point.
    const digits = fore ? 4 : 3
    hair.loft([[pad.x+.017,-.389,z,.009,.037],[pad.x+.062,-.399,z,.008,.013*digits],
      [pad.x+.082,-.403,z,.004,.012*digits]],umber,{rings:6,steps:1,near:true})
    for (let i=0;i<digits;i++) {
      const j=i-(digits-1)*.5, end=pad.x+.11-.011*Math.abs(j)
      hair.loft([[pad.x+.031,-.39,z+.015*j,.016,.019],[end-.022,-.397,z+.023*j,.014,.013],
        [end,-.406,z+.027*j,.005,.008]],(_p,h,f,t)=>mix(umber,dark,.36+.64*t),
      {rings:6,steps:1,near:true,fixedUp:[0,1,0]})
    }
  }
  const comb = groom({...ctx,random:bristles},{
    hairs:[2810,396,135,0],length:.031,root:1.02,tip:1.21,
    thick(p) { return smooth(p.y,-.37,-.289)*(1-smooth(p.x,.355,.61))*(1+(ctx.mobile ? .75 : 1.65)*smooth(-p.y,.096,.265)) },
    lie(p,n,random,along,hair) {
      const side = Math.tanh(20*p.z)
      const crest = smooth(p.y,.084,.23)
      // A narrow part over the spine opens into russet streaks on the flanks.
      const cuff = smooth(-p.y,.085,.26)
      along.set(-.74+.68*cuff,-.72+.53*crest,.56*side*crest+.15*(random()-.5))
      along.addScaledVector(n,-along.dot(n)).normalize()
      hair.shade.x *= 1.065
      hair.spread = .75
      hair.lift = .73-.66*crest
      const ruff = smooth(Math.abs(p.x),.124,.284)*(1-smooth(p.x,.341,.55))
      return (.021+.012*random())*(.85+.49*ruff+.25*cuff)*(1-.48*crest)
    },
    under(p,uv,n,shade) {
      const crest = smooth(p.y,.14,.22)*(1-smooth(p.x,.351,.512))
      const wave = Math.sin(46*p.x-24*p.y+30*Math.abs(p.z))
      uv.set(-1.42*p.y-.56*p.x+.013*wave,3.65*(p.x-.34*p.y+.4*Math.abs(p.z)))
      shade.multiplyScalar(.94+.046*wave-.16*crest*(1-smooth(Math.abs(p.z),0,.045)))
      shade.z *= 1+.17*crest
    },
  })
  hair.finish(false, (surface, level) => { comb(surface, level) })

  const skull = fixed(root,head)
  const face = new Sculpt(ctx,head,'Cheeks',false,skull)
  const pad = new Sculpt(ctx,head,'Nose pad',false,skull)
  pad.loft([[.251,.059,0,.031,.07],[.277,.054,0,.05,.099],
    [.295,.054,0,.033,.079],[.3,.057,0,.013,.051]],
  (_p,h)=>mix(dark,coffee,.08*(1+h)),{rings:13,steps:2,fixedUp:[0,1,0]})
  for (const s of sides) pad.oval([.293,.073,.05*s],[.009,.012,.017],black,.42,7,true)
  pad.finish(false,({attributes:{uv}}) => {
    // A constant coordinate keeps hair relief off the smooth pad at every distance.
    for (let i=0;i<uv.count;i++) uv.setXY(i,-8,0)
  })
  for (const [i,s] of sides.entries()) {
    face.tube([[.206,-.067,.119*s,.001],[.261,-.064,.091*s,.004],
      [.289,-.066,.042*s,.003],[.292,-.069,0,.003]],dark,5,2)
    // The lid grows up around the eye. Its inner corner stays high.
    face.loft([[.062,.094,s*.107,.007],[.096,.095,s*.12,.032,.021],
      [.123,.094,s*.115,.027,.019],[.148,.094,s*.098,.004]],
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
      face.tube([[.179,y,.123*s,.00097],[.241,y-.006,.149*s,.00075],
        [.289+.009*j,y-.019,.182*s,.0002]],coat,4,1)
    }
  }
  face.finish()
  const wet = new Sculpt(ctx,head,'Eyes',true,fixed(root,eyes))
  for (const s of sides) {
    wet.loft([[.08,.092,.144*s,.003],[.098,.093,.146*s,.016,.012],
      [.115,.094,.141*s,.015,.012],[.131,.096,.133*s,.002]],
    (_p,h)=>mix(black,coffee,.47*smooth(-h,.14,.9)),{rings:10,steps:2,near:true})
    wet.oval([.111,.099,.154*s],[.004,.003,.002],0xfff8dc,0,5,'only')
  }
  wet.finish()
  const turn = new Quaternion()
  return { root,model:{
    length:1.25,stand,perch,nose,waterline:.263,halfExtents:point(.72,.42,.29),
    pose(p,t) {
      const roll = MathUtils.clamp(p.side,-1,1), resting = Math.abs(roll)
      const swim = unit(p.float)*(1-resting)
      const loaf = unit(p.loaf)*(1-swim)*(1-resting)
      const walk = unit(p.gait)*(1-loaf)*(1-resting)*(1-swim)
      const breath = Math.sin(1.74*t+phase+.27*Math.sin(.46*t+phase))
      // Hind paws push first. The chest rises, then dips onto the leading forepaw.
      const run = unit(p.gallop)*walk
      // Follow the uphill grade through the shoulders. Otherwise the hind
      // feet pull the belly down while the forelegs fold into the bank.
      let grade = 0
      const climb = unit(p.climb)*(1-swim)
      if (climb && p.ground) {
        bankNormal(p.ground,0,0,.3,sweep)
        grade = climb*Math.atan2(-sweep.x,sweep.y)
      }
      const spring = Math.sin(p.stride)
      const sway = (walk-run)*spring
      const rock = (.008+.01*(1-unit(p.passenger)))*(walk-run)*Math.cos(p.stride*2-.42)
        + run*(.029-.046*Math.cos(2*p.stride-1.8))
      const sink = .038*(1-loaf)*(1-swim)*(1-resting)*(1-.53*walk)
      pelvis.position.set(-.29,-sink-.145*loaf-.144*resting+rock,.012*sway)
      pelvis.rotation.set(1.57*roll+.052*sway,-.038*sway,.009*walk*Math.cos(p.stride)+.118*run*spring+grade)
      loin.position.y = .004*breath-.009*unit(p.passenger)
      loin.rotation.set(-.058*sway,.033*sway,.011*walk*Math.sin(p.stride*2)-.05*run*spring)
      chest.rotation.set(-.039*sway,.037*sway,.013*breath-.019*loaf-.48*sink)
      const doze = loaf*unit(p.doze)
      const pitch = MathUtils.clamp(p.headPitch+.52*grade,-.4,.45)*(1-swim)*(1-doze)
      const yaw = MathUtils.clamp(p.headYaw,-.68,.68)
      neck.spread(-.44*yaw,.28*swim-.65*pitch-.044*loaf-.589*doze)
      head.rotation.set(.047*yaw,-.56*yaw,-.065*swim-.35*pitch+.01*breath-.016*sway-.347*doze,'YZX')
      if (loaf && p.ground) {
        // Roll the belly about its contact with the bank. Keep looking level
        // until the chin comes down and shares the slope with the forepaws.
        placeOf(head,root,sweep,gaze)
        bankNormal(p.ground,0,0,.3,sweep)
        turn.setFromUnitVectors(up,sweep).slerp(level,1-loaf)
        pelvis.position.y += stand
        pelvis.position.applyQuaternion(turn)
        pelvis.position.y -= stand
        pelvis.quaternion.premultiply(turn)
        placeOf(base,root,sweep,turn)
        head.quaternion.slerp(turn.invert().multiply(gaze),1-doze)
      }
      eyes.scale.y = 1-.96*Math.max(unit(p.blink),doze)
      for (let i=0;i<ears.length;i++) {
        const ear = ears[i], perk = Math.max((walk+.45*run)*(1-unit(p.passenger)), p.earPerk ?? 0)
        const flick = Math.max(0,Math.cos(1.91*t+phase+2.73*i))**34
        ear.rotation.set(sides[i]*(.26*flick+.1*loaf-.17*perk),-.68*sides[i]-.38*yaw,.11*flick-.06*swim-.13*perk)
      }
      for (let i=0;i<legs.length;i++) {
        const {goal,pad,fore,s} = legs[i]
        const print = p.prints?.[i]
        const stroke = p.stride+(s<0 ? Math.PI : 0)+(fore ? 1.64 : 0)+.6*Math.sin(2.2*t+phase)*swim
        goal.at.copy(print?.at??pad)
        goal.turn.identity()
        if (print) goal.turn.copy(print.turn).slerp(level,swim)
        else {
          goal.at.x += .092*walk*Math.cos(stroke)+loafShift(fore,loaf)
          goal.at.y += .063*walk*Math.max(0,Math.sin(stroke))
        }
        goal.at.lerp(sweep.set(pad.x-.148+.104*Math.cos(stroke),-.229+.056*Math.sin(stroke),s*.164),swim)
        goal.turn.multiply(turn.setFromAxisAngle(across,-.58*swim-.25*(print?.lift??0)))
        if (swim && p.ground) clearBed(p.ground,goal.at,goal.turn,swim)
        if (run && p.ground) {
          const y = goal.at.y
          clearBed(p.ground,goal.at,goal.turn,run)
          goal.at.y = y+run*(goal.at.y-y)
        }
        if (resting) {
          goal.at.lerp(sweep.copy(pad).applyQuaternion(pelvis.quaternion),resting)
          goal.at.y -= .144*resting
          goal.turn.slerp(pelvis.quaternion,resting)
        }
      }
      settle(pelvis,legs)
    },
  }}
}

const sweep = point(), across = point(0,0,1), up = point(0,1)
const level = new Quaternion(), gaze = new Quaternion()
