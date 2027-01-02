import * as THREE from 'three/webgpu'
import type { LegSpec, CreatureMember } from '../plan'
import type { CreaturePose } from '../pose'
import type { SliceStep } from '../../../core/sliced'
import { placeOf } from '../chain'
import { solveLimb, type CreatureRig } from '../rig'
import { groom } from './groom'
import { fixed, strand } from './skin'
import { cut, foldLeg, smallLegs } from './smallSkeleton'
import { valleyHopper, valleyHopperSteps } from './rabbitChipmunk'
import type { Coat } from './sculpt'
import { Sculpt, color, joint, mix, sides, smooth } from './sculpt'
import { BEAVER, BEAVER_RISE, sitUp, waddle } from './speciesSmall'

const ivory = color(0xede0c7)
const dark = color(0x37251d)
const cinnamon = color(0x90603b)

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
  /** What `animate` and the rig turn as one body, for a fade between two poses. */
  turns?: THREE.Object3D[]
  /** Rear up or carry the fore paws for the moment, before the rig is applied. Display only. */
  posture(pose: CreaturePose, member: CreatureMember, look: SmallLook): void
  animate(t: number, look: SmallLook): void
  /** Rises now and then to look about while it lingers, on the room clock (`lookout`). */
  lookout?: boolean
  /** After terrain IK, take the weight off the paws as the belly floats. */
  paddle?(t: number, pace: number, afloat: number): void
}

export function cottontail(ctx: Coat, root: THREE.Group, kit: boolean, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  return valleyHopper(ctx, root, kit ? 'kit' : 'cottontail', legs, hipHeight)
}

export function cottontailSteps(ctx: Coat, root: THREE.Group, kit: boolean, legs: readonly LegSpec[], hipHeight: number): Generator<SliceStep, SmallAnimal> {
  return valleyHopperSteps(ctx, root, kit ? 'kit' : 'cottontail', legs, hipHeight)
}

export function chipmunk(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number): SmallAnimal {
  return valleyHopper(ctx, root, 'chipmunk', legs, hipHeight)
}

export function chipmunkSteps(ctx: Coat, root: THREE.Group, legs: readonly LegSpec[], hipHeight: number): Generator<SliceStep, SmallAnimal> {
  return valleyHopperSteps(ctx, root, 'chipmunk', legs, hipHeight)
}

function willow(face: Sculpt) {
  // The stem and leaves are each thin enough to be culled, but together span half a metre.
  const sprig = { keepFar:true, farRings:3 }
  face.loft([[.226,-.069,-.27,.002],[.215,-.051,-.12,.005],[.217,-.05,0,.006],
    [.20,-.042,.108,.005],[.23,-.004,.222,.0035],[.261,.016,.285,.001]],0x735030,{...sprig,rings:7})
  for (let i = 0; i < 7; i++) {
    const z = .126 + i*.021
    const x = .203 + .35*(z-.12)
    const y = -.044 + .34*(z-.105)
    const s = i%2 ? 1 : -1
    face.loft([[x,y,z,.001,.001],[x+.02*s,y+.018,z+.014,.002,.009],
      [x+.052*s,y+.038,z+.043,.0003,.0006]],i%2 ? 0x7d9137 : 0x586c2d,{...sprig,rings:6})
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
    yield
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
