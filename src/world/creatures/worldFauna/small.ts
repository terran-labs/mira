import * as THREE from 'three/webgpu'
import type { LegSpec, CreatureMember } from '../plan'
import type { CreaturePose } from '../pose'
import type { SliceStep } from '../../../core/sliced'
import { placeOf } from '../chain'
import { solveLimb, type CreatureRig, type LegJoints } from '../rig'
import { groom } from './groom'
import { fixed, strand } from './skin'
import { cut, foldLeg, smallLegs } from './smallSkeleton'
import type { Coat, Paint } from './sculpt'
import { Sculpt, color, joint, mix, sides, smooth } from './sculpt'
import { BEAVER, BEAVER_RISE, sitUp, waddle } from './speciesSmall'

const ivory = color(0xede0c7)
const dark = color(0x37251d)
const cinnamon = color(0x90603b)
const straw = color(0xb98e62)
const chestnut = color(0x694029)
const ash = color(0x89705d)

function eyes(face: Sculpt, wet: Sculpt, x: number, y: number, width: number, r: number, rim: number) {
  for (const s of sides) {
    const z = s*width
    face.oval([x,y,z],[r*1.54,r*1.26,r*.45],rim,.11,13)
    face.oval([x+.08*r,y,z+s*r*.17],[r*1.18,r*1.06,r*.48],0x39251a,.09,11)
    wet.oval([x+.14*r,y,z+s*r*.33],[r,r*.92,r*.71],0x211712,.09,15)
    wet.oval([x+.33*r,y+.1*r,z+s*r*.71],[r*.69,r*.64,r*.36],0x0b0c0d,0,12)
    wet.oval([x+.49*r,y+.4*r,z+s*r],[r*.13,r*.12,r*.07],0xfff6e4,0,7)
    face.tube([[x-r*1.13,y,z,.08*r],[x-.5*r,y+.93*r,z+s*r*.54,.13*r],
      [x+.42*r,y+r,z+s*r*.6,.12*r],[x+r*1.23,y+.32*r,z,.045*r]],0x2c201b,6,2)
  }
}

function whiskers(face: Sculpt, x: number, y: number, z: number, length: number, darkHair: boolean) {
  for (const side of sides) {
    for (let i = 0; i < (face.mobile ? 4 : 9); i++) {
      const sweep = face.random() * .57 - .3
      const up = face.random() * .7 - .45
      const l = length*(.72 + .45*face.random())
      const root = x - length*.13*face.random()
      const height = y + .06*length*(face.random()-.5)
      const shade = (i % 3 === 0) === darkHair ? ivory : dark
      face.tube([[root,height,side*z,l*.006],[root+l*sweep*.38,height+up*l*.48,side*(z+l*.48),l*.004],
        [root+l*sweep-l*.16,height+up*l*.78,side*(z+l),l*.0005]],shade,4,2)
    }
  }
}

/** What a small animal's face and tail are doing this frame, from its pose and the visit glance. */
export interface SmallLook {
  /** Head down to nibble, gnaw or drink, 0 to 1. */
  feed: number
  /** Up and attentive: looking about, or at a quiet visitor, 0 to 1. */
  alert: number
  /** Where the alert head turns, radians from straight ahead. */
  turn: number
  /** Sitting easy, 0 to 1. */
  rest: number
  /** How fast it is going against its cruise, 0 to 1, and strides taken. */
  pace: number
  stride: number
  /** Playful curiosity while greeting a patient visitor (binky hop, head tilt, tail wag), 0 to 1. */
  play?: number
}

/** A small animal built to be driven by `creatures/rig.ts`. */
export interface SmallAnimal {
  rig: CreatureRig
  /** Rear up or carry the fore paws for the moment, before the rig is applied. Display only. */
  posture(pose: CreaturePose, member: CreatureMember, look: SmallLook): void
  animate(t: number, look: SmallLook): void
  /** Rises now and then to look about while it lingers, on the room clock (`lookout`). */
  lookout?: boolean
  /** After terrain IK, take the weight off the paws as the belly floats. */
  paddle?(t: number, pace: number, afloat: number): void
}

interface LimbShape {
  /** Sections for the forearm or gaskin and the cannon, hanging down -Y from each joint. */
  lower?: number[][]
  cannon?: number[][]
  /** The paw, built at the sole with +X forward. */
  paw(foot: Sculpt): void
  paint: THREE.ColorRepresentation | Paint
}

// One leg as rigid parts on their own nodes. The upper bone stays inside the haunch or chest,
// so it carries no mesh: fewer draws for something nobody can see.
function limb(ctx: Coat, root: THREE.Group, name: string, shape: LimbShape): LegJoints {
  const upper = joint(root,`${name} upper`), lower = joint(root,`${name} lower`)
  const cannon = joint(root,`${name} cannon`), foot = joint(root,`${name} paw`)
  for (const [node, sections] of [[lower, shape.lower], [cannon, shape.cannon]] as const) {
    if (!sections) continue
    const part = new Sculpt(ctx,node,name)
    part.loft(sections,shape.paint,{rings:8,steps:2})
    part.finish()
  }
  const paw = new Sculpt(ctx,foot,`${name} paw`)
  shape.paw(paw)
  paw.finish()
  return { upper, lower, cannon, foot }
}

function rabbitEar(ctx: Coat, head: THREE.Group, s: number, swept: boolean) {
  const ear = joint(head,'Ear pivot',-.027,.041,.019*s)
  const shell = new Sculpt(ctx,ear,'Cottontail ear')
  // Long dark tips, warm inner skin and a light fringe inside the rim.
  shell.loft([[0,0,0,.008,.009],[-.006,.021,s*.004,.009,.014],[-.014,.055,s*.008,.008,.019],
    [-.021,.095,s*.012,.006,.018],[-.023,.125,s*.013,.004,.01],[-.018,.14,s*.014,.0004,.001]],
    (p,h,f,t) => {
      const edge = mix(ash,dark,smooth(t,.57,.98))
      const skin = mix(color(0xaf7364),ivory,.79*smooth(Math.abs(f),.3,.93))
      return mix(edge,skin,(1-smooth(h,-.36,.21))*(1-smooth(t,.77,.93)))
    },{rings:18,steps:3,coat:.003,grain:4})
  shell.finish()
  // Ears lie back along the shoulders at speed and stand up to listen.
  return (t: number, alert: number, pace: number) => {
    const flick = Math.max(0,Math.cos(t*1.85 + s))**36*(1-pace)
    ear.rotation.x = s*(.22 + .09*Math.sin(t*.85 + s) + flick*.33 - .1*pace)
    ear.rotation.z = (swept && s === -1 ? .6 : .025)*(1-alert)*(1-pace) + .04*Math.sin(t*1.6) + .12*flick - .16*alert + .75*pace
  }
}

/** A cottontail on four jointed legs. `kit` carries one ear swept back, as the old statue did. */
export function cottontail(ctx: Coat, root: THREE.Group, kit: boolean, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  const trunk = joint(root,'Cottontail trunk',0,hipHeight)
  const torso = joint(trunk,'Cottontail torso',0,-hipHeight)
  const body = new Sculpt(ctx, torso, 'Cottontail')
  const coat = (p: THREE.Vector3, h: number) => {
    const flecks = .22*Math.sin(p.x*242+p.y*115)*Math.cos(p.z*217)
    const agouti = mix(ash, dark, .34*smooth(h,.35,1)+flecks)
    return mix(agouti,ivory,.77*(1-smooth(h,-.93,-.37)))
  }
  body.loft([[-.158,.092,0,.03,.033],[-.127,.109,0,.086,.076],[-.07,.119,0,.103,.089],
    [.005,.109,0,.084,.074],[.075,.122,0,.079,.069],[.104,.149,0,.061,.051],
    [.113,.175,0,.044,.046]],coat,{rings:24,steps:4,coat:.012,grain:2})
  body.oval([-.166,.105,0],[.046,.044,.041],0xefe6d4,-.49,16)
  for (const s of sides) {
    // The haunch rides the body; the gaskin and the long hind paw below it are the leg.
    body.loft([[-.137,.089,.047*s,.025,.026],[-.086,.091,.056*s,.082,.049],
      [-.018,.069,.052*s,.06,.043],[.011,.051,.042*s,.018,.02]],
      coat,{rings:16,steps:3,coat:.008,grain:2})
  }
  body.finish()
  const shin: Paint = (p,h,f,t) => mix(ash,ivory,.35+.5*t)
  const joints = legs.map(spec => limb(ctx,root,spec.fore ? 'Cottontail foreleg' : 'Cottontail hind leg', spec.fore ? {
    lower: [[0,.012,0,.014,.013],[0,-.035,0,.012,.011],[0,-.076,0,.009,.009],[0,-.083,0,.006,.006]],
    cannon: [[0,.006,0,.008],[0,-.03,0,.007],[0,-.036,0,.005]],
    paw: paw => paw.loft([[-.006,.012,0,.008,.009],[.008,.008,0,.008,.01],[.022,.005,0,.005,.008],[.028,.004,0,.001,.002]],0xe1cbaf,{rings:8,steps:2}),
    paint: shin,
  } : {
    lower: [[0,.015,0,.022,.018],[0,-.04,0,.015,.013],[0,-.085,0,.01,.01],[0,-.095,0,.007,.007]],
    cannon: [[0,.008,0,.011],[0,-.035,0,.01],[0,-.045,0,.007]],
    paw: paw => paw.loft([[-.012,.014,0,.012,.012],[.015,.011,0,.012,.017],[.05,.008,0,.009,.016],
      [.08,.006,0,.005,.01],[.088,.005,0,.001,.002]],0xb3997f,{rings:10,steps:2}),
    paint: shin,
  }))
  const head = joint(torso,'Rabbit head',.098,.186)
  const face = new Sculpt(ctx,head,'Cottontail muzzle')
  const wet = new Sculpt(ctx,head,'Rabbit eyes',true)
  const agouti = (p: THREE.Vector3, h: number) => {
    const cheek = Math.abs(p.z)
    const orbit = ((p.x-.021)/.027)**2 + ((p.y-.012)/.021)**2
    const highlight = .42*smooth(cheek,.032,.05)*(1-smooth(orbit,.8,1.55))
    return mix(mix(coat(p,h),straw,highlight),dark,.66*(1-smooth(orbit,.26,.71)))
  }
  face.loft([[-.066,0,0,.011,.022],[-.046,.005,0,.054,.046],[-.012,.005,0,.066,.059],
    [.022,.007,0,.061,.056],[.049,-.003,0,.044,.043],[.076,-.02,0,.025,.028],
    [.088,-.021,0,.011,.013]],agouti,{rings:30,steps:5,coat:.006,grain:2.5})
  for (const s of sides) {
    face.oval([.049,-.027,.019*s],[.034,.024,.024],0xb1977b,-.16,14)
    face.tube([[.054,-.043,.022*s,.0005],[.07,-.044,.014*s,.0014],[.086,-.032,0,.001]],0x49332b,5)
  }
  eyes(face,wet,.022,.012,.05,.011,0x947659)
  face.oval([.063,-.043,0],[.023,.012,.021],ivory,0,12)
  whiskers(face,.074,-.026,.024,.076,false)
  face.finish()
  wet.finish()
  const nose = new Sculpt(ctx,head,'Twitching nose',true)
  nose.oval([.087,-.021,0],[.007,.006,.01],0x6e4843,-.28,10)
  const noseMesh = nose.finish(true)
  const ears = sides.map(s => rabbitEar(ctx,head,s,kit))
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [.6,.3] }
  return {
    rig,
    // In tall grass a rabbit is seen when it sits up, so it does so of its own accord too.
    lookout: true,
    // Up on the haunches to look about, fore paws off the ground.
    posture: (pose, member, look) => {
      const upright = Math.max(look.alert, look.play ?? 0)
      sitUp(pose,member,.85*upright,upright,[.13,.15])
    },
    animate(t, look) {
      const { feed, alert, turn, rest, pace } = look
      const play = (look.play ?? 0)*(1-pace)
      const sniff = Math.sin(t*(20 + 8*play))*(.5+.5*Math.sin(t*2.7))*(1-.6*pace)
      noseMesh.position.y = .0016*sniff*(1 + .4*play)
      // Playful rabbit binky: a joyful little vertical hop and happy wiggle in place during a visit.
      const binky = play > .01 ? play * Math.max(0, Math.sin(t*2.9))**6 : 0
      torso.position.y = -hipHeight + .065*binky
      torso.rotation.y = .22*binky*Math.sin(t*8.5)
      const dip = feed*(1-alert)
      head.rotation.y = .22*Math.sin(t*.71)*(1-alert)*(1-pace)*(1-dip) + .82*turn*alert
      head.rotation.x = .18*play*Math.sin(t*2.6)
      head.rotation.z = ((kit ? -.12 : .035) - .28*Math.max(0, Math.sin(t*.59))**8)*(1-alert)*(1-dip)*(1-pace)
        + .032*Math.sin(t*3.7) + .24*alert - (.55 + .06*Math.sin(t*9))*dip - .25*rest - .1*pace
      for (const move of ears) move(t,Math.max(alert,play),pace)
    },
  }
}

function willow(face: Sculpt) {
  face.tube([[.226,-.069,-.27,.002],[.215,-.051,-.12,.005],[.217,-.05,0,.006],
    [.20,-.042,.108,.005],[.23,-.004,.222,.0035],[.261,.016,.285,.001]],0x735030,7)
  for (let i = 0; i < 7; i++) {
    const z = .126 + i*.021
    const x = .203 + .35*(z-.12)
    const y = -.044 + .34*(z-.105)
    const s = i%2 ? 1 : -1
    face.loft([[x,y,z,.001,.001],[x+.02*s,y+.018,z+.014,.002,.009],
      [x+.052*s,y+.038,z+.043,.0003,.0006]],i%2 ? 0x7d9137 : 0x586c2d,{rings:6,steps:2})
  }
}

const beaverFur = (seal: THREE.Color) => (p: THREE.Vector3, h: number) => {
  const highlight = .13 * Math.sin(p.x*87+p.z*163+Math.cos(p.y*56)*1.2)
  return mix(mix(seal,dark,.64*smooth(h,.5,1)),cinnamon,.33*(1-smooth(h,-.75,.09))+highlight)
}

/** The same spine and four webbed limbs in the cove and on the bank.
 * The swimmer carries a sprig and wears darker wet fur. */
export function* beaverBody(ctx: Coat, root: THREE.Group, swimming: boolean):
  Generator<SliceStep, SmallAnimal & Required<Pick<SmallAnimal, 'paddle'>>> {
  const height = .155 + BEAVER_RISE
  const trunk = joint(root,'Beaver trunk',0,height)
  const hips = joint(trunk,'Beaver hips',-.19,.005)
  const chest = joint(hips,'Beaver chest',.32,-.01)
  const head = joint(chest,'Beaver head',.094,.122)
  const tail = joint(hips,'Beaver paddle',-.17,-.035)
  const flex = joint(tail,'Paddle fan',-.125,-.044)
  const back = strand(root, flex, [cut(tail,-.485,.085),cut(hips,-.36,.068),
    cut(chest,-.035,.155),cut(head,.211,.081)])
  const { skin, legs, sockets, joints } = smallLegs(back, BEAVER.legs, chest, hips)
  const body = new Sculpt(ctx,root,'Beaver coat and paddle',false,skin)
  const seal = color(swimming ? 0x493227 : 0x674737), scales = color(0x342822)
  const fur = beaverFur(seal)
  // Keep the nape, rump and flat tail on one surface, with the grain of the
  // paddle fading into the pelt just before the haunches.
  body.loft([[-.692,.022,0,.007,.016],[-.652,.025,0,.018,.064],[-.555,.029,0,.025,.093],
    [-.475,.046,0,.029,.088],[-.416,.079,0,.041,.067],[-.385,.129,0,.078,.097],
    [-.35,.178,0,.132,.148],[-.256,.196,0,.176,.198],[-.18,.195,0,.19,.21],
    [-.105,.208,0,.196,.204],[.02,.208,0,.181,.187],[.115,.214,0,.159,.16],
    [.173,.238,0,.141,.142],[.222,.264,0,.133,.13],[.279,.283,0,.121,.132],
    [.347,.268,0,.091,.116],[.404,.256,0,.065,.09],[.442,.25,0,.033,.054]]
    .map(([x,y,z,h,w])=>[x,y+BEAVER_RISE,z,h,w]), (p,top) => {
      const shade = fur(p,top)
      if (p.x > -.35) return shade
      const grain = Math.sin((p.x+p.z)*145)*Math.sin((p.x-p.z)*145)
      return mix(mix(scales,seal,.18+.17*grain),shade,smooth(p.x,-.43,-.35))
    },{rings:20,nearRings:26,farRings:8,steps:3,grain:1.5,sockets,fixedUp:[0,1,0]})
  yield
  const hand = color(0x382b26)
  for (const leg of legs) {
    foldLeg(body,leg,(_p,_h,_f,t)=>mix(seal,dark,.16+.66*t))
    const { footX:x, footZ:z, fore } = leg.spec
    body.over(fixed(root,leg.limb.foot))
    if (fore) {
      body.loft([[x-.01,.018,z,.016,.018],[x+.015,.012,z,.014,.022],[x+.035,.008,z,.008,.016]],seal,{rings:8})
    } else {
      body.oval([x+.06,.014,z],[.085,.016,.05],0x43332a,0,11)
    }
    for (let k = -2; k <= 2; k++) {
      body.loft(fore ? [[x+.03,.01,z+k*.007,.005],[x+.048,.005,z+k*.008,.004],
        [x+.058-.003*Math.abs(k),.002,z+k*.009,.001]]
        : [[x+.12,.012,z+k*.016,.007],[x+.15,.006,z+k*.02,.005],
          [x+.162-.004*Math.abs(k),.002,z+k*.022,.001]],hand,{rings:5,near:'only'})
    }
  }
  const comb = groom(ctx,{
    hairs: swimming ? [340,80,0,0] : [740,160,0,0], length: swimming ? .005 : .013, root:.94, tip:1.08,
    thick: p => smooth(p.x,-.42,-.36)*(1-smooth(p.x,.27,.4))*smooth(p.y,.03,.11),
    lie(p,n,random,along) {
      along.set(-1,-.22-.5*random(),.15*n.z).normalize()
      return (swimming ? .005 : .013)*(.65+.6*random())*smooth(p.y,.012,.14)
    },
  })
  yield* body.finishSteps(false, (surface,level)=>{ comb(surface,level) })
  const skull = fixed(root,head)
  const face = new Sculpt(ctx,head,'Beaver muzzle',false,skull)
  const wet = new Sculpt(ctx,head,'Beaver eyes and rhinarium',true,skull)
  for (const s of sides) {
    face.oval([-.012,.095,s*.092],[.027,.034,.021],0x573a2b,.2,13)
    face.oval([-.004,.098,s*.103],[.018,.023,.013],0x2e211c,.18,10)
    face.oval([.161,-.031,s*.052],[.062,.052,.049],0x735239,-.24,15)
    wet.oval([.226,.008,.024*s],[.011,.006,.009],0x130f0d,0,8)
    face.tube([[.199,-.062,.055*s,.001],[.207,-.059,.031*s,.004],[.22,-.048,0,.002]],0x281e19)
  }
  eyes(face,wet,.088,.047,.109,.014,0x805431)
  wet.oval([.207,.006,0],[.027,.023,.046],0x28201c,-.19,14)
  face.oval([.161,-.068,0],[.048,.025,.062],0xa67b53,0,12)
  whiskers(face,.196,-.032,.078,.119,true)
  if (swimming) willow(face)
  yield* face.finishSteps()
  yield* wet.finishSteps()

  const at = new THREE.Vector3(), pole = new THREE.Vector3(), step = new THREE.Vector3()
  const pad = new THREE.Quaternion(), turn = new THREE.Quaternion(), swing = new THREE.Euler()
  return {
    rig:{ root,trunk,legs:joints,fold:[.5,.3] },
    // Up on its tail to groom, fore paws working at its face.
    posture(pose, member, look) {
      waddle(pose,.07,look.pace)
      sitUp(pose,member,.95*look.rest,look.rest,[.3,.26+BEAVER_RISE])
    },
    animate(t, look) {
      const { feed, alert, turn, rest, pace } = look
      const dip = feed*(1-alert)
      head.rotation.y = .12*Math.sin(t*.86)*(1-alert)*(1-dip) + .63*turn*alert + .2*rest*Math.sin(t*2.3)
      head.rotation.x = .16*alert*(1-pace)*Math.sin(t*1.9)
      head.rotation.z = -.07 + .045*Math.sin(t*1.72) + .02*Math.sin(t*4) + .26*alert
        - (.42 + .05*Math.sin(t*7))*dip + .18*rest*Math.sin(t*3.1)
      hips.rotation.y = .042*pace*Math.sin(2*Math.PI*look.stride)
      chest.rotation.y = -.7*hips.rotation.y + .06*turn*alert
      chest.rotation.z = -.065*dip + .041*rest
      tail.rotation.y = .1*pace*Math.sin(2*Math.PI*look.stride) + .04*Math.sin(t*.4)
      tail.rotation.z = .15 - .04*pace
      flex.rotation.z = -.11 - .04*rest
      flex.rotation.y = -.03*pace*Math.cos(2*Math.PI*look.stride)
    },
    paddle(t,pace,afloat) {
      if (afloat <= 0) return
      const wave = .3+.7*pace, beat = 4.2*t
      hips.rotation.y += afloat*(.095*wave*Math.sin(beat) - hips.rotation.y)
      chest.rotation.y += afloat*(-.7*hips.rotation.y - chest.rotation.y)
      head.rotation.z += afloat*.16
      tail.rotation.z += afloat*(-.19+.08*wave*Math.sin(beat-.84) - tail.rotation.z)
      flex.rotation.z += afloat*(.09*wave*Math.sin(beat-1.52) - flex.rotation.z)
      flex.rotation.y += afloat*(.084*wave*Math.sin(beat-1.2) - flex.rotation.y)
      // Hands tucked to the breast. The broad hind webs spread on the
      // power stroke and feather on the way forward.
      for (const { limb,spec } of legs) {
        const side = Math.sign(spec.hipZ), push = side*wave*Math.sin(beat), lift = side*wave*Math.cos(beat)
        if (spec.fore) {
          at.set(.17+.018*push,.093+.009*lift,.123*side)
          swing.set(0,.33*side,-.71+.19*push)
        } else {
          at.set(-.314+.056*push,.106+.036*lift,(.179+.032*lift)*side)
          swing.set(.4*side*push,.31*side,-2.28+.41*push)
        }
        turn.setFromEuler(swing)
        if (afloat < 1) {
          placeOf(limb.foot,root,step,pad)
          at.lerp(step,1-afloat)
          turn.slerp(pad,1-afloat)
        }
        pole.set(spec.fore ? -1 : 1,0,.22*side)
        solveLimb(limb,root,spec,{at,turn,pole,walk:1-afloat})
      }
    },
  }
}

/** A chipmunk on four jointed legs: low and level to scurry, upright on its haunches to nibble. */
export function chipmunk(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  const trunk = joint(root,'Chipmunk trunk',0,hipHeight)
  const torso = joint(trunk,'Chipmunk torso',0,-hipHeight)
  const body = new Sculpt(ctx,torso,'Chipmunk')
  // Five dark dorsal stripes frame four pale stripes from rump to shoulder.
  const stripes: Paint = (p,h,f,t) => {
    const pattern = .5+.5*Math.cos(14.5*Math.acos(Math.max(-1,Math.min(1,h))))
    const back = mix(ivory,dark,smooth(pattern,.28,.68))
    const flank = mix(ivory,cinnamon,smooth(h,-.48,.15))
    return mix(flank,back,smooth(h,.53,.72)*smooth(t,.05,.27)*(1-smooth(t,.78,.96)))
  }
  body.loft([[-.075,.042,0,.012,.012],[-.066,.05,0,.03,.029],[-.038,.054,0,.036,.033],
    [-.004,.053,0,.032,.03],[.028,.056,0,.027,.025],[.05,.064,0,.019,.019]],
    stripes,{rings:36,steps:4,coat:.005,grain:3})
  for (const s of sides) body.oval([-.045,.046,.02*s],[.03,.024,.014],cinnamon,.1,11)
  body.finish()
  const tail = joint(torso,'Brush',-.07,.05)
  const brush = new Sculpt(ctx,tail,'Chipmunk tail')
  brush.loft([[0,0,0,.008],[-.03,.008,0,.012],[-.058,.026,0,.017],[-.08,.055,0,.019],
    [-.094,.088,0,.017],[-.098,.11,0,.01],[-.094,.12,0,.001]],
    (p,h,f,t)=>mix(mix(chestnut,straw,.73*Math.abs(f)),ivory,smooth(t,.78,1)),
    {rings:18,steps:4,coat:.012,direction:1,grain:3})
  brush.finish()
  const face = joint(torso,'Chipmunk head',.066,.072)
  const mask = new Sculpt(ctx,face,'Striped cheeks')
  const wet = new Sculpt(ctx,face,'Chipmunk eyes',true)
  // Fade the stripes through the same hairs as the cheek. Vary the width at
  // the ear, eye and nose so the pale stripe breaks around the eye socket.
  const cheek = (p: THREE.Vector3, h: number) => {
    const center = .007-.19*p.x-.002*Math.cos(97*p.x)
    const d = p.y-center+.00085*Math.sin(460*p.x+230*p.z)
    const fade = smooth(p.x,-.028,-.009)*(1-smooth(p.x,.025,.049))*smooth(Math.abs(p.z),.008,.017)
    const brow = mix(cinnamon,ivory,.87*(1-smooth(h,-.9,-.4)))
    const undercoat = mix(brow,dark,.56*smooth(h,.36,1))
    const cream = 1-smooth(Math.abs(Math.abs(d)-.011),.0018,.0065)
    const black = 1-smooth(Math.abs(d),.003,.008)
    return mix(mix(undercoat,ivory,fade*.8*cream),dark,fade*black)
  }
  mask.loft([[-.033,0,0,.014],[-.013,.007,0,.033,.032],[.01,.006,0,.031,.03],
    [.035,-.003,0,.021,.021],[.057,-.009,0,.009,.01]],cheek,
    {rings:42,steps:6,coat:.0035,grain:3})
  for (const s of sides) {
    mask.oval([-.016,.031,.02*s],[.011,.016,.007],chestnut,.12,11)
    mask.oval([-.013,.033,.023*s],[.007,.011,.005],0x4e2d20,.09,8)
  }
  eyes(mask,wet,.013,.009,.0265,.0064,0x63422f)
  wet.oval([.057,-.008,0],[.004,.003,.006],0x3e2a23,0,9)
  whiskers(mask,.044,-.009,.015,.032,false)
  mask.finish()
  wet.finish()
  const leg: Paint = (p,h,f,t) => mix(cinnamon,straw,t*.72)
  // The paws carry a stub up the short cannon, so the cannon needs no part of its own.
  const joints = legs.map(spec => limb(ctx,root,spec.fore ? 'Chipmunk foreleg' : 'Chipmunk hind leg', spec.fore ? {
    lower: [[0,.006,0,.008],[0,-.016,0,.006],[0,-.032,0,.005],[0,-.036,0,.004]],
    paw: paw => paw.loft([[0,.018,0,.004],[0,.006,0,.005],[.008,.003,0,.005,.006],[.014,.002,0,.002,.003]],straw,{rings:7,steps:2}),
    paint: leg,
  } : {
    lower: [[0,.008,0,.012,.01],[0,-.02,0,.008],[0,-.038,0,.005],[0,-.042,0,.004]],
    paw: paw => paw.loft([[0,.023,0,.005],[0,.006,0,.007],[.012,.004,0,.006,.008],[.026,.003,0,.004,.006],[.032,.002,0,.001,.002]],straw,{rings:7,steps:2}),
    paint: leg,
  }))
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [.7,.35] }
  return {
    rig,
    // Bolt upright to nibble or look, paws up at the mouth.
    posture(pose, member, look) {
      const sit = Math.max(look.feed,look.alert,look.play ?? 0)*(1-look.rest)
      sitUp(pose,member,1.2*sit,sit,[.075,.06])
    },
    animate(t, look) {
      const { feed, alert, turn, pace } = look
      const play = (look.play ?? 0)*(1-pace)
      const nibble = feed*(1-alert)*smooth(Math.sin(t*.97),-.3,.5)
      face.rotation.z = -.12*(1-pace) - nibble*(.48 + .053*Math.sin(t*24)) + alert*.24 + .08*play*Math.sin(t*6.5)
      face.rotation.y = .45*Math.sin(t*1.3)*(1-nibble)*(1-alert)*(1-pace) + turn*alert
      face.rotation.x = .2*play*Math.sin(t*3.4)
      // Streamed out behind at a run, flicking at every stop and wagging playfully at a visitor.
      const flick = Math.max(0,Math.sin(t*2.1))**15*(1-pace)
      tail.rotation.z = -.55*pace + .1*pace*Math.sin(2*Math.PI*look.stride)
      tail.rotation.y = .52*play*Math.sin(t*9.2)
      tail.rotation.x = .16*Math.sin(.82*t)*(1-pace) + .53*flick - .62*alert*(1-pace)
    },
  }
}
