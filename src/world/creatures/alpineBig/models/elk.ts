import { drain } from '../../../../core/sliced'
import * as THREE from 'three/webgpu'
import { color, joint, mix, sides, smooth, type Coat, Sculpt } from '../../worldFauna/sculpt'
import type { CreatureFoot } from '../../pose'
import { mouthToGround, placeOf } from '../../chain'
import { fixed, strand, type Hold } from '../../worldFauna/skin'
import { legs } from './shared'
import { at, V, valleySkeleton, pelt, sockets, lids, tailFur, coatSteps, type ValleyBones } from './pelt'

export type ElkKind = 'bull' | 'cow' | 'calf'
export interface ElkLook {
  graze: number
  listen: number
  bugle: number
  lie: number
  chew: number
  yaw: number
  blink: number
  time?: number
  breath?: number
}

export const elkScale = { bull:1, cow:.88, calf:.54 }
export const elkLegs = legs(
  {hipX:.481,hipY:1.155,upper:.394,lower:.445,cannon:.323,ankle:.079,footX:.509},
  {hipX:-.494,hipY:1.155,upper:.394,lower:.445,cannon:.323,ankle:.079,footX:-.548},
  .158,.178)
// Stagger the prints themselves so neither hoof slides into a grazing pose.
elkLegs[0].footX += .058
elkLegs[1].footX -= .058

const cream = color(0xe6d2a7), ivory = color(0xf6e5c3), velvet = color(0x704d37)
const black = color(0x251b19), chocolate = color(0x4e3224), muzzle = color(0xb69a7d)
const earFold = color(0x82462f), earLining = color(0xe2b887)
const { lerp } = THREE.MathUtils
const flat = () => 0

// Each tine has the same root and tip even when too distant to see its bow.
function* antlers(ctx: Coat, b: ValleyBones) {
  const rack = new Sculpt(ctx,b.head,'Wapiti antlers',false,fixed(b.rig.root,b.head))
  const beam = [[-.039,.054,.052,.047],[-.086,.205,.155,.043],[-.157,.329,.294,.037],
    [-.304,.454,.423,.032],[-.531,.61,.494,.028],[-.704,.796,.476,.019],[-.821,.94,.395,.006]]
  const tines = [[.213,.445,.172,.04,-.048,.025],[.101,.619,.287,.041,-.052,.025],
    [-.121,.918,.421,.052,-.018,.047],[-.427,1.02,.483,.049,-.014,.039],[-.649,1.067,.421,.023,0,.028]]
  for (const side of sides) {
    // The pedicle rises from inside the skull. A knobbled burr surrounds
    // the beam just above the hairline.
    rack.loft([[-.039,.059,.057*side,.038],[-.058,.117,.095*side,.051],
      [-.06,.136,.106*side,.064],[-.064,.15,.116*side,.058],[-.067,.164,.125*side,.042]],
    (p,h,f,t) => {
      const ring = Math.sin(6*Math.atan2(f,h))*smooth(t,.13,.42)
      p.y += .005*ring
      return mix(chocolate,velvet,smooth(t,.17,.55)+.085*ring)
    },{rings:8,nearRings:14,steps:1,near:true})
    rack.loft(beam.map(([x,y,z,r]) => [x,y,z*side,r]),
      (p,h,f,t) => mix(velvet,cream,.16+.13*h+.62*t*t),{rings:8,nearRings:11,steps:2})
    tines.forEach(([x,y,z,dx,dy,dz],i) => {
      const [a,c,d,r] = beam[i+1]
      rack.loft([[a,c,d*side,r*.84],[x,y,z*side,.004]],(p,h,f,t) => {
        const bow = 4*t*(1-t)
        p.x += dx*bow
        p.y += dy*bow
        p.z += dz*side*bow
        return mix(velvet,cream,.23+.12*h+.63*t*t)
      }, {rings:6,nearRings:8,steps:5})
    })
  }
  yield* rack.finishSteps()
}

function* robe(ctx: Coat, b: ValleyBones, kind: ElkKind, end: number, fur: THREE.Color) {
  const bull = kind === 'bull', calf = kind === 'calf', root = b.rig.root
  const poll = at(b.head,root), size = b.head.scale.x, collar = bull ? 1 : calf ? .74 : .81
  const hide = pelt(b,elkLegs,false,!bull), eyes = sockets(b,false,calf)
  const body = new Sculpt(ctx,root,'Wapiti mantle',false,hide.back)
  const face = (x: number, y: number, h: number, w: number) =>
    [poll.x+x*size,poll.y+y*size,0,h*size,w*size]
  // The bull has a mane. On a bare neck let the ribs taper all the
  // way from the withers, across several rings before the throat.
  const neck = (x: number, y: number, h: number, w: number, share = 1) => {
    const size = 1 - (1 - collar)*share
    return [x,y,0,h*size,w*size]
  }
  const spots = calf ? Array.from({length:18},(_,i) => ({
    x: -.55+.147*(i%6)+.056*(Math.floor(i/6)%2)+.043*ctx.random(),
    y: 1.055+.109*Math.floor(i/6)+.045*ctx.random(),
    width: .038+.02*ctx.random(),
  })) : []
  body.loft([
    [-.803,1.173,0,.124,.121],[-.75,1.164,0,.234,.2],[-.635,1.157,0,.316,.26],
    [-.439,1.161,0,.331,.271],[-.259,1.135,0,.303,.239],[-.078,1.128,0,.315,.24],
    [.095,1.139,0,.352,.259],[.241,1.158,0,.378,.251],neck(.367,1.188,.386,.244,.11),
    neck(.463,1.233,.377,.212,.36),neck(.541,1.321,.362,.197,.67),
    neck(.636,1.463,.31,.176,.9),neck(.721,1.584,.27,.155),neck(.789,1.679,.231,.136),
    face(-.067,-.076,.182,.126),face(.008,-.015,.152,.128),face(.075,-.013,.135,.116),
    face(.134,-.042,.109,.091),face(end*.55,-.077,.083,.076),
    face(end*.73,-.115,.074,.07),face(end*.898,-.139,.071,.076),
    face(end,-.146,.057,.066),face(end+.03,-.143,.024,.041),
  ], (p,h,f) => {
    const x = (p.x-poll.x)/size, y = (p.y-poll.y)/size
    const rump = (1-smooth(p.x+.064*h,-.721,-.565)) * smooth(h,-.74,-.17)
    const belly = smooth(-h,.52,.94) * (1-smooth(p.x,.16,.48))
    const shoulders = smooth(p.x+.13*h,.24,.59)
    const saddle = mix(mix(fur,chocolate,.27*smooth(h,.59,.98)),cream,belly*.53)
    const robe = mix(mix(saddle,ivory,rump),bull ? chocolate : velvet,shoulders)
    if (calf && p.x > -.62 && p.x < .36 && h > -.33 && h < .84) {
      let dot = 0
      for (const mark of spots) {
        const d = ((p.x-mark.x)/mark.width)**2 + ((p.y-mark.y)/.057)**2
        dot = Math.max(dot,1-smooth(d,.05,1.45))
      }
      return mix(robe,ivory,.56*dot)
    }
    const cheek = mix(robe,muzzle,.61*smooth(-h,.46,.97)*smooth(x,-.15,.092))
    const mask = ((x-.08)/.083)**2 + (y/.056)**2
    const face = mix(mix(cheek,black,.64*(1-smooth(mask,.17,1.47))),muzzle,.61*smooth(x,.155,end))
    return mix(face,black,smooth(x,end-.042,end+.014))
  }, {rings:13,nearRings:calf ? 24 : 20,steps:calf ? 3 : 2,fixedUp:[0,1,0],sockets:[...hide.legs.map(l=>l.socket),...eyes]})
  const blink = lids(ctx,body,b,eyes,chocolate)
  hide.legs.forEach(({ socket, skin, elbow, wrist, pad },i) => {
    const { footX:x, footZ:z, fore } = elkLegs[i]
    const row = (dx: number, y: number, h: number, w: number) => [dx,y,z,h,w]
    body.over(skin).limb(socket,[
      row(lerp(x,elbow.x,.54),elbow.y+.019,fore ? .117 : .15,fore ? .086 : .107),
      row(lerp(x,elbow.x,.62),elbow.y-.055,fore ? .091 : .119,fore ? .073 : .091),
      row(lerp(wrist.x,elbow.x,.6),lerp(elbow.y,wrist.y,.37),fore ? .073 : .088,.062),
      row(lerp(wrist.x,elbow.x,.23),lerp(elbow.y,wrist.y,.71),.052,.044),
      row(wrist.x,wrist.y+.018,.047,.041),row(wrist.x,wrist.y-.06,.036,.032),
      row(x-.006,.112,.038,.038),row(x+.016,.065,.057,.048),row(x+.035,.003,.071,.057),
    ], (p,h,f,t) => {
      // The inside of the elbow begins below the chest, the outside
      // blends higher up the flank.
      p.y -= .065 * smooth(-f*Math.sign(z),-.3,.85) * (1-smooth(t,0,.28))
      const coat = mix(fur,bull ? chocolate : velvet,smooth(p.x,.29,.63))
      const lower = mix(fur,chocolate,.71-.12*h)
      const wool = mix(lower,coat,smooth(p.y,.494,.904))
      return mix(black,wool,smooth(p.y,.041,.09))
    }, {rings:9,nearRings:12,steps:2,fixedUp:[1,0,0]})
    body.over(fixed(root,pad))
    for (const s of sides) {
      body.loft([[x-.024,.034,z+s*.022,.027,.021],[x+.029,.038,z+s*.024,.037,.031],
        [x+.076,.031,z+s*.029,.029,.026],[x+.113,.019,z+s*.031,.016,.017]],black,
      {rings:6,nearRings:8,steps:1,near:true})
    }
  })
  yield* coatSteps(ctx, body, {
    hairs:[bull ? 1710 : 1460,320,0,0],length:.039,root:1.09,tip:1.21,
    thick(p,n) {
      if (p.x > poll.x+.024) return 0
      const mane = smooth(p.x,.296,.565)*smooth(-n.y,-.67,.54)
      return smooth(p.y,.39,.7)*(.19+.39*(1-Math.abs(n.z))+mane*(bull ? 2.45 : .81))
    },
    lie(p,n,random,along,hair) {
      const mane = smooth(p.x,.313,.568)*(1-smooth(p.x,poll.x-.17,poll.x+.04))
      const fringe = mane * smooth(-n.y,-.45,.63)
      const wave = Math.sin(31*p.x-21*p.y+7*p.z)
      along.set(-.93+.63*mane+.16*wave,-.51-.79*mane,.23*Math.sin(24*p.z+1.56*wave))
        .projectOnPlane(n).normalize()
      hair.flare = .08*fringe
      hair.spread = .83 + .21*fringe
      hair.lift = .68 + .24*fringe
      return (.036 + (bull ? .105 : .033)*fringe + .019*mane)*(1+.25*wave+.16*(random()-.5))
    },
  })
  return { blink, skin: hide.back }
}

function features(ctx: Coat, b: ValleyBones, end: number, fur: THREE.Color, skin: Hold, bull: boolean) {
  const { rig:{root}, head, jaw, ears } = b
  const nose = joint(head,'Nose tip',end+.029,-.162)
  const nostrils = new Sculpt(ctx,head,'Nostrils',true,fixed(root,head))
  for (const side of sides) nostrils.oval([end+.011,-.135,side*.044],[.014,.009,.011],0x0f0b0a,-.61,7,true)
  nostrils.finish()
  const chin = new Sculpt(ctx,head,'Lower lip',false,strand(root,head,[
    {bone:jaw,at:at(jaw,root),way:V(.7,-1),soft:.041},
  ]))
  chin.loft([[.025,-.093,0,.038,.075],[.092,-.117,0,.047,.077],[.164,-.157,0,.04,.067],
    [end-.06,-.197,0,.034,.063],[end-.008,-.198,0,.024,.047]],
    (p,h,f,t) => mix(mix(muzzle,chocolate,.31*t),black,smooth(h,.15,.69)),{rings:8,nearRings:12,near:true})
  chin.finish()
  const tips = ears.map((ear,i) => {
    const side = sides[i]
    // The bull's stem passes behind the burr before opening above the eye.
    if (bull) ear.position.set(-.126,.045,side*.108)
    const rootRing = bull ? [.046,-.08,-side*.09,.011,.014] : [.013,-.076,-side*.03,.014,.018]
    const endRing = bull ? [-.1,.133,side*.285,.004,.006] : [-.077,.19,side*.246,.004,.006]
    // The ear turns the cup. Only its child takes a skin slot, so the outer
    // half can flex about the widest ring without another shader bone.
    const tip = bull ? joint(ear,'Ear tip',-.064,.081,side*.18) : joint(ear,'Ear tip',-.047,.116,side*.123)
    const start = at(ear,root), way = at(tip,root).sub(start)
    // Hold the bull's stem against the skull until the cup clears the burr.
    // At a distance the skin runs straight from the root to the widest ring.
    const blade = new Sculpt(ctx,ear,'Pale ear lining',false,strand(root,bull ? head : skin,[
      {bone:tip,at:start.addScaledVector(way,bull ? 1.16 : .7),way,soft:(bull ? .55 : .7)*way.length()},
    ]))
    blade.loft([rootRing,[...tip.position.toArray(),.034,bull ? .062 : .067],endRing],
      (p,h,f,t) => {
        // Roll the base into a short tube before the broad part of the ear.
        const stem = smooth(t,0,.33)*(1-smooth(t,.22,.49))
        p.y -= side*f*(bull ? .029 : .021)*stem
        p.z += f*(bull ? .016 : .024)*stem
        p.x -= .011*h*stem
        if (bull) p.x -= .034*smooth(t,0,.15)*(1-smooth(t,.17,.45))
        // Round the outer third before tapering to the point.
        const round = smooth(t,.53,.71)*(1-smooth(t,.73,1))
        p.y += side*f*.008*round
        p.z -= f*.004*round
        // Fold the middle in and turn the pale leading edge towards the light.
        const cup = smooth(t,.25,.5)*(1-smooth(t,.58,.98))
        const rim = smooth(h,-.14,.43)*(1-smooth(h,.51,.96))
        p.x += cup*(.008*rim-.044*smooth(h,.45,1))
        const outside = mix(mix(chocolate,fur,smooth(t,.22,.49)),black,smooth(t,.61,.96))
        const lining = mix(earFold,earLining,smooth(t,.33,.82))
        return mix(mix(outside,lining,cup*smooth(h,-.09,.53)),cream,rim*cup)
      },{rings:9,nearRings:12,steps:3,fixedUp:[1,0,0]})
    blade.finish()
    return tip
  })
  return { nose, tips }
}

const flick = (t: number, i: number) => .056*Math.sin(t*2.2+i)

export function elk(ctx: Coat, root: THREE.Group, kind: ElkKind) {
  return drain(elkSteps(ctx, root, kind))
}

export function* elkSteps(ctx: Coat, root: THREE.Group, kind: ElkKind) {
  const bull = kind === 'bull', calf = kind === 'calf', end = calf ? .299 : .354
  root.scale.setScalar(elkScale[kind])
  const b = valleySkeleton(root,elkLegs,false,calf ? 1.135 : 1)
  const { rig, pelvis, loin, chest, head, neck, jaw, eyes, ears } = b
  const fur = color(bull ? 0xa47c55 : calf ? 0xb7774b : 0xa27a56)
  yield
  const { blink, skin } = yield* robe(ctx,b,kind,end,fur)
  const { nose, tips } = features(ctx,b,end,fur,skin,bull)
  yield
  if (bull) yield* antlers(ctx,b)
  tailFur(ctx,b,cream,ivory)
  const aim = new THREE.Quaternion(), turn = new THREE.Euler(), target = V(), pole = V()
  const give = { joint:chest, rest:chest.position.clone(), most:.265 }
  const sway = (t: number, angle: THREE.Euler) => angle.set(0,.19*Math.sin(3.3*t),.063*Math.sin(4.9*t))
  const load = () => 1
  // Turn each segment in the trunk frame. The elbow always folds back
  // and the stifle forward. Swapping knee poles halfway through a fold
  // sends the joint across the body before the hoof is tucked.
  const folded = b.limbs.map(({upper,lower,cannon,foot},i) => {
    const angles = i < 2 ? [-.715,1.55,-1.59,0] : [.922,-1.42,1.59,0]
    return [upper,lower,cannon,foot].map((joint,k) => ({
      joint, angle:new THREE.Quaternion().setFromAxisAngle(V(0,0,1),angles[k]),
    }))
  })
  const parent = new THREE.Quaternion(), up = V()
  function bed(lie: number) {
    let settle = Infinity
    for (const leg of folded) {
      placeOf(leg[0].joint.parent!,rig.trunk,up,parent)
      for (const {joint,angle} of leg) {
        aim.copy(parent).invert().multiply(angle)
        joint.quaternion.slerp(aim,lie)
        parent.multiply(joint.quaternion)
      }
      // Let the underside of the nearest folded leg find the ground
      // as the body settles onto it.
      for (let k = 1; k < 4; k++) {
        placeOf(leg[k].joint,root,up)
        const radius = k === 1 ? .083 : k === 2 ? .049 : 0
        const ground = rig.tread
        let height = 0
        if (ground) {
          target.copy(up).applyQuaternion(root.quaternion).multiplyScalar(root.scale.x).add(root.position)
          height = (ground(target.x,target.z)-root.position.y)/root.scale.x
        }
        if (Number.isFinite(height)) settle = Math.min(settle,up.y-radius-height)
      }
    }
    if (Number.isFinite(settle)) pelvis.position.add(up.set(0,-settle,0).applyQuaternion(parent.copy(rig.trunk.quaternion).invert()))
  }
  return {
    rig, eyes, nose, ears, jaw,
    pose(p: ElkLook, feet?: readonly CreatureFoot[]) {
      const dip = p.graze*(1-p.lie), call = p.bugle*(1-dip)
      const listen = p.listen*(1-dip)*(1-call), time = p.time ?? 0
      const exhale = p.breath ?? call, lift = smooth(call,.17,1)
      const yaw = p.yaw*(1-.49*dip)
      // Downhill, let the weight move over the leading hoof so the
      // muzzle lands beyond its toes without shifting a planted foot.
      const downhill = smooth(-rig.trunk.rotation.z,0,.18)*dip*dip
      pelvis.position.set(elkLegs[2].hipX+.086*downhill,0,0)
      loin.rotation.set(0,-.049*yaw,-.06*dip+.032*lift)
      give.rest.y = .007*Math.sin(2*time)+.032*(lift-exhale)-.051*dip*dip
      chest.position.copy(give.rest)
      chest.rotation.set(0,-.068*yaw,-.104*dip+.049*lift)
      // The blades slide up the rib cage as the neck drops between them.
      b.shoulders(1-p.lie,.117*dip,0)
      b.balance(load)
      // Stretch forward before lifting the nose. A call spends the held
      // breath. The rack and jaw follow the poll throughout the turn.
      const stretch = .34*Math.sin(Math.PI*call)
      // A grazing elk hinges mainly at the shoulder. Keep the far end
      // of the neck extended so the lips reach beyond the forefeet.
      b.shares[0] = .41 + (bull ? .38 : .28)*dip
      b.shares[1] = .33 - (bull ? .17 : .12)*dip
      b.shares[2] = .26 - (bull ? .21 : .16)*dip
      neck.spread(-.61*yaw,.23*listen+.12*lift-stretch-1.84*dip-.22*p.lie)
      aim.setFromEuler(turn.set(0,-yaw,.092*listen+.715*lift-.89*dip+.068*downhill,'YZX'))
      mouthToGround(neck,head,nose.position,aim,1.32,rig.tread ?? flat,smooth(dip,.78,1),.04,give)
      jaw.rotation.z = -.32*lift-.064*p.chew
      jaw.position.z = .012*p.chew
      blink(Math.max(p.blink,.48*lift),yaw)
      for (let i = 0; i < ears.length; i++) {
        const side = sides[i], lead = smooth(listen,.01,.43)
        const roll = flick(time,i)
        ears[i].rotation.set(side*(-.19*lead+.09*call),side*.51*lead-.38*yaw,roll)
        // The cup already carries this frame's roll. Sample the same flick
        // a little earlier so a paused pose and a late join agree.
        tips[i].rotation.z = flick(time-.12,i)-roll
      }
      b.flag.trail(time,.086,sway)
      for (let i = 0; i < 4; i++) {
        // The shared walk tucks the toe by .9 radians. That rolls the
        // bull's long cannon over the wrist. Ease only the lifted hoof.
        const unroll = bull && feet && i < 2 ? .52*Math.sin(Math.PI*feet[i].swing) : 0
        b.step(i,0,target,turn,pole,0,unroll)
      }
      if (p.lie > 0) bed(p.lie)
    },
  }
}
