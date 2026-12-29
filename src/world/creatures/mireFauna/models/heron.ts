import { MathUtils, Quaternion, type Group } from 'three/webgpu'
import { placeOf } from '../../chain'
import { fixed, strand } from '../../worldFauna/skin'
import { Sculpt, joint, color, mix, sides, smooth, type Coat, type Socket } from '../../worldFauna/sculpt'
import { limb, point, settle, unit } from './limb'
import type { HeronModel } from './types'

const slate = color(0x69859a), silver = color(0xb2c4cb), ink = color(0x1e3145)
const snow = color(0xfff6dc), tan = color(0xb69474), gold = color(0xecac3e), reed = color(0x65664b)
const perch = point(-.044,-.568)
export const heronPads = sides.map(s => point(perch.x,perch.y,.044*s))

export function greatBlueHeron(ctx: Coat,root: Group): HeronModel {
  const body = joint(root,'mantle')
  const chest = joint(body,'neck',.166,.044)
  const bend = joint(chest,'throat',.086,.124)
  const nape = joint(bend,'nape',-.107,.154)
  const head = joint(nape,'head',.076,.087)
  const beakTip = joint(head,'beakTip',.245,.003)
  const jaw = joint(head,'lower bill',.045,-.004)
  const tail = joint(body,'tail',-.221,.026)
  const legs = heronPads.map((pad,i) => {
    const s = sides[i], hip = point(-.022,-.073,pad.z)
    const leg = limb(root,body,s<0 ? 'left leg' : 'right leg',hip,pad,
      {upper:.256,lower:.25,ankle:.01,fore:true},point(-1))
    const hock = point()
    placeOf(leg.lower,root,hock)
    const socket: Socket = {at:point(-.021,-.11,pad.z),way:point(0,-1,.18*s),along:.058,across:.042}
    return {...leg,hip,hock,socket,s}
  })
  const wings = sides.map(s=>{
    const name = s<0 ? 'L' : 'R'
    const arm = joint(body,'shoulder'+name,.068,.035,.098*s)
    const coverts = joint(arm,'shoulder coverts '+name)
    const elbow = joint(arm,'elbow'+name,0,0,.211*s)
    const hand = joint(elbow,'wrist'+name,0,0,.222*s)
    const socket: Socket = {at:point(.029,.036,.121*s),way:point(0,.25,s),along:.135,across:.055}
    return {arm,coverts,elbow,hand,s,socket}
  })
  // The curves return over the breast. Transfer by height up the neck
  // and then by distance along the nape so the entire skull faces together.
  const coat = new Sculpt(ctx,root,'Mantle to crown',false,strand(root,body,[
    {bone:chest,at:point(.171,.065),way:point(.72,1),soft:.085},
    {bone:bend,at:point(.25,.17),way:point(0,1),soft:.079},
    {bone:head,at:point(.148,.32),way:point(.14,1),soft:.073},
  ]))
  coat.loft([
    [-.33,.014,0,.015,.023],[-.267,.021,0,.068,.088],[-.192,.017,0,.105,.12],
    [-.086,.009,0,.133,.137],[.018,.003,0,.141,.128],[.099,.006,0,.124,.107],
    [.163,.024,0,.098,.083],[.217,.065,0,.074,.065],[.247,.12,0,.056,.052],
    [.249,.167,0,.047,.043],[.222,.214,0,.039,.037],[.174,.269,0,.035,.033],
    [.147,.319,0,.032,.032],[.151,.367,0,.033,.032],[.178,.398,0,.043,.039],
    [.215,.412,0,.049,.045],[.25,.414,0,.041,.039],[.277,.411,0,.021,.021],
    [.297,.418,0,.011,.014],[.466,.412,0,.0015,.001],
  ],(p,h,f,t)=>{
    if (t>.86) return mix(gold,tan,smooth(h,.23,.94))
    if (t>.72) {
      const stripe = smooth(h,.23,.41)*(1-smooth(h,.63,.84))
      return mix(snow,ink,stripe*smooth(p.x,.146,.185))
    }
    const bib = smooth(t,.26,.4)
    const streak = smooth(-h,.44,.93)*smooth(Math.cos(f*16),.18,.93)
    const throat = mix(mix(tan,snow,smooth(-h,-.55,.77)),ink,streak*(.28+.14*Math.cos(63*p.y+7*Math.abs(f))))
    return mix(mix(silver,slate,smooth(h,-.7,.69)),throat,bib)
  },{rings:12,nearRings:16,steps:3,grain:.32,sockets:[...legs,...wings].map(l=>l.socket)})

  const down = point(0,-1)
  for (const {upper,lower,foot,hock,pad,socket,s} of legs) {
    const z = pad.z
    coat.over(strand(root,upper,[
      {bone:lower,at:hock,way:down,soft:.029},
      {bone:foot,at:point(pad.x,-.556),way:down,soft:.016},
    ]))
    const leg = [
      [-.036,-.123,z,.042,.035],[-.054,-.184,z,.024,.02],
      [hock.x+.005,hock.y+.021,z,.01],[hock.x,hock.y,z,.013],
      [hock.x+.006,hock.y-.023,z,.009],[pad.x,-.549,z,.008],[pad.x,-.56,z,.009],
    ]
    // At distance keep six sides for pixel coverage, with a ring only
    // where the leg leaves the body, bends at the hock or meets the foot.
    coat.limb(socket,leg,(_p,h,f,t)=>mix(mix(tan,reed,smooth(t,.13,.25)),ink,.21*smooth(-h,.1,.95)),
    {rings:coat.mobile?10:7,farRings:coat.mobile?6:undefined,farPoints:coat.mobile?[leg[0],leg[3],leg[6]]:undefined,
      thin:true,steps:2,grain:.21,fixedUp:[1,0,0]})
    coat.over(fixed(root,foot))
    for (const toe of [-1,0,1,2]) {
      const x = toe===2 ? -.053 : .115-.027*Math.abs(toe)
      // The inside digits leave a gap even in the narrow riding stance.
      const spread = toe===2 ? 0 : toe*(toe===-s ? .036 : .049)
      coat.tube([[pad.x,-.56,z,.006],[pad.x+.46*x,-.564,z+.43*spread,.004],
        [pad.x+x,-.566,z+spread,.002]],reed,5,2)
    }
  }
  for (const {coverts,hand,s,socket} of wings) {
    const along = point(0,0,s)
    coat.over(strand(root,coverts,[{bone:hand,at:point(0,0,.421*s),way:along,soft:.186}]))
    const axis: [number,number,number] = [-s,0,0]
    coat.limb(socket,[
      [.028,.033,.146*s,.043,.121],[.016,.027,.23*s,.042,.146],
      [.011,.021,.32*s,.035,.151],[.018,.024,.428*s,.027,.149],
      [.034,.032,.531*s,.022,.13],[.023,.029,.621*s,.018,.128],
      [-.006,.021,.73*s,.014,.109],[-.048,.023,.821*s,.008,.05],[-.045,.035,.925*s,.003,.029],
    ],(p,h,f,t)=>{
      const scallop = Math.cos(110*Math.abs(p.z)+24*p.x)
      const blue = mix(slate,silver,.23+.27*h+.12*scallop)
      return mix(blue,ink,.57*smooth(-p.x,.019,.153)+.14*t+.07*scallop)
    },{axis,rings:10,nearRings:15,steps:3,grain:.27})
    coat.over(fixed(root,hand))
    for (let j=0;j<7;j++) {
      const x = .127-.036*j, reach = .952-.008*(j-2)**2
      coat.loft([[x,.031,.647*s,.006,.021],[x-.031,.032,.797*s,.006,.02],
        [x-.07-.008*j,.046,reach*s,.001,.006]],mix(ink,slate,.27-.03*j),
      {axis,rings:6,steps:1,near:j%2 ? 'only' : true,grain:.2})
    }
  }
  coat.over(fixed(root,tail))
  coat.loft([[-.386,.004,0,.006,.054],[-.326,.019,0,.019,.092],[-.196,.03,0,.043,.08]],
    (_p,h,f)=>mix(ink,slate,.19+.24*h+.17*Math.cos(14*f)),{rings:8,steps:3,grain:.18})
  coat.over(fixed(root,body))
  // Scapular feathers lie over the folded wrist. They stay on the back
  // when the arm opens, leaving the darker flight feathers visible below.
  for (const s of sides) {
    coat.loft([[-.277,.004,.111*s,.01,.007],[-.202,.026,.129*s,.048,.026],
      [-.099,.024,.133*s,.087,.041],[-.004,.031,.121*s,.08,.041],
      [.084,.036,.092*s,.046,.027],[.13,.037,.059*s,.016,.011]],
    (p,h)=>mix(slate,silver,.21+.18*h+.085*Math.cos(84*p.y-17*p.x)),
    {rings:8,steps:2,grain:.25,near:true,fixedUp:[0,1,0]})
  }
  for (const s of sides) for (let i=0;i<2;i++) {
    coat.tube([[.19,.034,s*(.014+.019*i),.005],[.217,-.046,s*(.019+.019*i),.008],
      [.148-.011*i,-.144+i*.015,s*(.024+.022*i),.001]],i===1 ? slate : snow,6,2)
  }
  coat.finish()

  const mask = new Sculpt(ctx,head,'Crown plumes',false,fixed(root,head))
  const eyes = new Sculpt(ctx,head,'Gold iris',true,fixed(root,head))
  for (const s of sides) {
    mask.tube([[.009,.029,.033*s,.007],[-.077,.036,.024*s,.006],
      [-.158,.011,.016*s,.001]],ink,7,3)
    eyes.oval([.02,.009,.041*s],[.011,.01,.006],gold,0,8,true)
    eyes.oval([.021,.01,.046*s],[.005,.005,.002],0x16212b,0,7,'only')
    eyes.oval([.023,.012,.048*s],[.0016,.0016,.001],snow,0,5)
  }
  mask.finish()
  eyes.over(fixed(root,jaw))
  eyes.loft([[.038,-.005,0,.008,.015],[.112,-.007,0,.007,.011],[.24,.001,0,.001]],
    (_p,h)=>mix(tan,gold,smooth(h,-.61,.72)),{rings:8,steps:2,near:true})
  eyes.finish()
  const angles = new Quaternion(), counter = new Quaternion(), at = point()
  const sideways = point(0,0,1)
  return {
    span:1.905,length:1.12,perch:perch.clone(),beakTip,
    pose(p,t) {
      const open = unit(p.spread)*(1-unit(p.tuck))
      const balance = p.balance??0, dip = unit(p.dip)
      const fly = unit(p.level), extend = unit(p.legs)
      const rest = MathUtils.clamp(p.restLeg??0,-1,1)*extend
      const shake = unit(p.shake)*Math.sin(28*t)
      const fluff = unit(p.ruffle), breath = Math.sin(t*1.94+.32*Math.sin(t))
      const stretch = unit(p.stretch)*(1-fly), watch = unit(p.step)
      const yaw = -MathUtils.clamp(p.headYaw,-1.05,1.05)+.087*shake
      const lean = .18*watch*(1-fly)
      const a = .54*stretch-.59*fly-lean+.012*breath
      const b = -.64*stretch+.75*fly-.81*lean
      const c = .61*stretch-.63*fly-.45*lean
      body.position.set(0,.003*breath-.009-.007*Math.abs(rest)-.018*balance*balance-.021*dip,
        -.044*rest-.021*balance)
      body.rotation.x = .061*shake-.023*rest-.105*balance+.076*dip
      body.scale.set(1,1+.044*fluff,1+.068*fluff)
      chest.rotation.set(0,.13*yaw,a,'YZX')
      bend.rotation.set(0,.31*yaw,b-a,'YZX')
      nape.rotation.z = c-b
      placeOf(nape,root,at,counter)
      head.rotation.set(.08*watch+.008*balance,yaw,-p.headPitch-.22*watch,'YZX')
      head.quaternion.premultiply(counter.invert())
      jaw.rotation.z = -.17*unit(p.beak)
      tail.rotation.set(p.tailTwist,0,p.tailPitch)
      tail.scale.z = .64+.36*unit(p.tail)
      for (const [i,{s,goal,pad}] of legs.entries()) {
        const lift = smooth(s*rest,.18,1)
        const print = p.prints?.[i]
        const arc = Math.max(0,s*Math.cos(p.stride))*watch
        goal.at.copy(print?.at??pad)
        goal.turn.identity()
        if (print) goal.turn.slerp(print.turn,extend*(1-lift))
        else {
          goal.at.x += .094*s*Math.sin(p.stride)*watch
          goal.at.y += .087*arc
        }
        goal.at.lerp(at.set(.076,-.141,s*.057),lift)
        goal.at.lerp(at.set(-.515,-.134,s*.057),1-extend)
        goal.turn.multiply(angles.setFromAxisAngle(sideways,
          -.46*(print?.lift??arc)-1.64*lift-2.74*(1-extend)-.16*unit(p.grip)))
      }
      settle(body,legs)
      for (const {arm,coverts,elbow,hand,s} of wings) {
        // The right wing catches the dip first. The left joins it and
        // folds back a little sooner as the rider finds its balance.
        const brace = s>0 ? smooth(dip,0,.86) : smooth(dip,.14,1)
        const spread = open+.47*brace, fold = 1-spread
        const beat = MathUtils.clamp(p.flap,-1,1)*open+.39*brace
        const flex = unit(p.flex)*spread
        const sweep = 1.481*fold+.28*flex
        arm.position.set(.068-.026*fold,.035+.005*fold,s*(.098-.011*fold))
        arm.rotation.set(-s*(spread*p.dihedral+.74*beat),-s*sweep,0,'YXZ')
        elbow.rotation.set(-s*.29*beat,s*(2.96*fold+.61*flex),0,'YXZ')
        hand.rotation.set(s*.55*beat,-s*(3.03*fold+.47*flex),0,'YXZ')
        // Turn the broad vanes onto the flank around the long axis of each
        // section, leaving the elbow's actual pivot where the arm took it.
        coverts.rotation.z = 1.41*fold
        coverts.scale.x = 1-.27*fold
        hand.rotateZ(1.48*fold)
        hand.scale.set(1-.68*fold,1,1+.122*fold)
      }
    },
  }
}
