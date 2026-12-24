import { buildDeer } from './deerModel'
import * as THREE from 'three/webgpu'
import type { Coat, Paint } from './sculpt'
import type { Gaze } from '../gaze'
import type { GaitSpec, LegSpec } from '../plan'
import type { CreatureRig, LegJoints } from '../rig'
import { Sculpt, joint, sides, color, mix, smooth } from './sculpt'

const cream = color(0xe7d6b8), black = color(0x2e221d), ivory = color(0xf3e5c9)
const velvet = color(0x664637), brow = color(0x473327)

function forkedAntler(head: Sculpt, side: number, variation: number) {
  // The main beam divides and both branches fork again. Tips are rubbed pale.
  const bone: Paint = (p, h, f, t) => mix(velvet, cream, .13 + .15*h + .56*t*t)
  function branch(rows: number[][]) {
    head.tube(rows.map(([x,y,z,r]) => [x,y*variation,side*z,r]), bone, 9, 3)
  }
  branch([[-.052,.075,.055,.023],[-.06,.127,.075,.025],[-.103,.194,.126,.018],
    [-.138,.24,.196,.016],[-.15,.318,.244,.014],[-.114,.419,.254,.009],[-.08,.50,.24,.0005]])
  branch([[-.115,.219,.162,.016],[-.048,.234,.215,.015],[.039,.276,.245,.012],
    [.122,.346,.237,.008],[.176,.428,.196,.0005]])
  branch([[-.145,.292,.232,.012],[-.193,.335,.22,.011],[-.214,.39,.203,.006],[-.209,.454,.189,.0004]])
  branch([[.032,.274,.244,.011],[.038,.349,.253,.009],[.063,.434,.246,.005],[.091,.479,.212,.0004]])
  branch([[-.074,.154,.096,.011],[-.024,.181,.097,.008],[.02,.227,.08,.0006]])
  head.oval([-.063,.129,side*.078],[.031,.017,.028],0x795b3f,.13,10)
}

function deerHead(ctx: Coat, neck: THREE.Group, coat: THREE.Color, buck: boolean, fawn: boolean) {
  const head = joint(neck, 'Poll', .265,.417)
  if (fawn) head.scale.setScalar(1.17)
  const face = new Sculpt(ctx,head,'Face and crown')
  const wet = new Sculpt(ctx,head,'Nose',true)
  const eyes = joint(head,'Eyelids',.067,-.005,0)
  const glass = new Sculpt(ctx,eyes,'Corneas',true)
  const earPivots = []
  const muzzle = color(0xb69a7d)
  // Crown, brow ridge, facial taper and the darker bridge of the nose.
  face.loft([[-.11,-.005,0,.015,.03],[-.086,.002,0,.076,.078],[-.025,.007,0,.103,.098],
    [.042,-.009,0,.106,.092],[.107,-.044,0,.084,.073],[.163,-.082,0,.061,.052],
    [.21,-.103,0,.053,.05],[.243,-.112,0,.032,.041],[.252,-.115,0,.014,.023]],
    (p,h,f,t) => {
      const mask = mix(coat, brow, .68 * smooth(h,.28,1) + .17*t)
      const jaw = mix(mask, cream, .81*(1-smooth(h,-.88,-.47)))
      const orbit = ((p.x-.065)/.061)**2 + ((p.y+.008)/.04)**2
      const shade = mix(jaw,muzzle,.42*smooth(p.x,.12,.22))
      return mix(shade,black,.84*(1-smooth(orbit,.14,1.8)))
    }, { rings:22, steps:3, coat:.008, grain:2 })
  face.loft([[.025,-.06,0,.03,.055],[.096,-.112,0,.036,.054],[.175,-.149,0,.026,.044],
    [.219,-.154,0,.018,.035],[.235,-.149,0,.004,.013]],0xcab499)
  wet.oval([.239,-.104,0],[.029,.025,.044],0x2a211e,-.32,14)
  for (const s of sides) {
    const z = s*.09
    // Dark tear duct, pale eyebrow and the high white cheek patch.
    face.oval([.066,-.006,z*.925],[.039,.023,.01],0x654431,-.25,14)
    glass.oval([0,0,z],[.03,.0165,.011],0x2a1d17,-.15,14)
    glass.oval([.003,0,s*.096],[.022,.014,.009],0x432b1b,-.14,14)
    glass.oval([.005,0,s*.102],[.018,.007,.005],0x100e0c,-.08,12)
    glass.oval([.011,.004,s*.106],[.0024,.0017,.0011],0xb9c6cb,0,7)
    face.tube([[.034,.001,s*.094,.001],[.055,.012,s*.096,.004],
      [.077,.011,s*.094,.004],[.104,-.014,s*.077,.0005]],0x302219)
    face.tube([[.04,-.011,s*.091,.001],[.058,-.022,s*.094,.003],
      [.078,-.021,s*.09,.002],[.1,-.017,s*.079,.0004]],0x654836)
    face.tube([[.086,-.017,z,.006],[.108,-.035,s*.074,.005],[.124,-.05,s*.066,.001]],0x573522)
    wet.oval([.253,-.104,s*.032],[.011,.005,.005],0x100f0e,.57,8)
    face.tube([[.161,-.125,s*.045,.0007],[.194,-.135,s*.048,.0027],
      [.224,-.137,s*.039,.0025],[.251,-.131,s*.012,.0012]],0x35241a,6)
    const pivot = joint(head,'Listening ear',-.06,.049,s*.053)
    const ear = new Sculpt(ctx,pivot,'Pinna')
    ear.loft([[0,0,0,.012,.011],[-.022,.044,s*.044,.029,.026],
      [-.052,.094,s*.093,.034,.053],[-.064,.147,s*.14,.022,.044],
      [-.066,.186,s*.165,.011,.024],[-.065,.205,s*.174,.001,.002]],
      (p,h,f,t) => {
        const rim = mix(coat,black,.82*smooth(t,.69,1))
        const lining = mix(color(0x9b6652),ivory,.38 + .38*t)
        return mix(rim,lining,smooth(p.x + t*.075,.002,.024) * (1-smooth(t,.72,.94)))
      },{rings:14,steps:3,coat:.008,grain:2,axis:[0,1,0]})
    ear.finish()
    earPivots.push(pivot)
    if (buck) forkedAntler(face,s, .95 + .1*ctx.random())
  }
  face.finish()
  glass.finish()
  wet.finish()
  return {head,earPivots,eyes}
}

/** Two toes under a fetlock. A goat's are blacker and spread further apart than a deer's. */
export function splitHoof(body: Sculpt, shade = 0x372c23, spread = 1) {
  for (const toe of sides) {
    body.loft([[-.018,.028,toe*.011*spread,.015,.012],[.011,.03,toe*.013*spread,.032,.016],
      [.054,.016,toe*.015*spread,.017,.013],[.065,.009,toe*.017*spread,.007,.004]],shade,{rings:8,steps:2})
  }
}

// One leg as four rigid parts, each hanging down -Y from its upper joint. The parts overlap
// at the joints and inside the trunk, so the coat closes over every angle a stride reaches.
function leg(ctx: Coat, root: THREE.Group, coat: THREE.Color, spec: LegSpec, fawn: boolean): LegJoints {
  const front = spec.fore, bulk = fawn ? .86 : 1
  const hide: Paint = (p,h,f,t) => mix(coat,brow,.16+.3*t)
  const shin: Paint = (p,h,f,t) => mix(mix(coat,brow,.5),black,.18+.3*t)
  const sock: Paint = (p,h,f,t) => mix(mix(coat,brow,.55),black,.45+.25*t)
  const part = (name: string) => joint(root,name)
  const upper = part(front ? 'Shoulder' : 'Haunch'), lower = part(front ? 'Forearm' : 'Gaskin')
  const cannon = part('Cannon'), foot = part('Hoof')
  const u = spec.upper, l = spec.lower, c = spec.cannon
  const muscle = new Sculpt(ctx,upper,front ? 'Shoulder muscle' : 'Haunch muscle')
  muscle.loft(front
    ? [[.01,.10,0,.09*bulk,.06],[.012,.02,0,.125*bulk,.094*bulk],[.006,-u*.5,0,.106*bulk,.084*bulk],[0,-u,0,.074,.06],[0,-u-.03,0,.046,.04]]
    : [[.02,.11,0,.1*bulk,.055],[.02,.02,0,.15*bulk,.09*bulk],[.012,-u*.5,0,.125*bulk,.083*bulk],[0,-u,0,.078,.058],[0,-u-.035,0,.046,.04]],
    hide,{rings:12,steps:2,coat:.009,direction:1})
  muscle.finish(true)
  const shank = new Sculpt(ctx,lower,front ? 'Forearm coat' : 'Gaskin coat')
  shank.loft(front
    ? [[0,.035,0,.06,.05],[0,-.02,0,.076,.06],[0,-l*.45,0,.052,.045],[0,-l*.85,0,.031,.03],[0,-l,0,.034,.032],[0,-l-.02,0,.022,.021]]
    : [[0,.04,0,.058,.046],[0,-.02,0,.08,.058],[-.006,-l*.45,0,.058,.045],[-.004,-l*.85,0,.036,.032],[0,-l,0,.037,.033],[0,-l-.022,0,.024,.022]],
    shin,{rings:12,steps:2,coat:.008,direction:1})
  shank.finish(true)
  const bone = new Sculpt(ctx,cannon,'Cannon coat')
  bone.loft([[0,.02,0,.03,.028],[0,-.03,0,.027,.024],[0,-c*.5,0,.018,.018],[0,-c*.9,0,.021,.02],
    [0,-c,0,.026,.024],[0,-c-.018,0,.018,.018]],sock,{rings:10,steps:2})
  bone.finish(true)
  const toes = new Sculpt(ctx,foot,'Cloven hoof')
  toes.loft([[-.004,spec.ankle+.016,0,.024,.022],[.004,spec.ankle-.02,0,.024,.023],[.012,.03,0,.021,.022]],sock,{rings:8,steps:2})
  splitHoof(toes)
  toes.finish(true)
  return { upper, lower, cannon, foot }
}

export interface DeerLook {
  /** Head down to feed or drink, 0 to 1. */
  feed: number
  /** Head up, ears forward, looking about or at a visitor, 0 to 1. */
  alert: number
  /** Where the alert head turns, radians from straight ahead. */
  turn: number
  /** The same turn as the eyes, head, neck and chest each get to it, eased, with no flip when a visitor passes behind. `turn` is the head's. */
  gaze?: Gaze
  /** Standing easy with the head carried low, 0 to 1. */
  rest: number
  /** How fast it is going against its cruise, 0 to 1, and strides taken. */
  pace: number
  stride: number
  /** Playful curiosity while greeting a patient visitor (head tilt, wag, eager spring), 0 to 1. */
  play?: number
  /** How much of `feed` is drinking, and how high the water stands where it drinks. The rest is grazing. */
  drink?: number
  waterY?: number
  /** The gait it is moving in, when it moves. */
  gait?: GaitSpec
  /**
   * Seconds since it arrived where it stands and until it steps off, by the room clock. Both are 0 while it walks
   * and all through a visit; while it turns round to leave, `until` is 0.
   */
  since?: number
  until?: number
}

/** A deer built to be driven by `creatures/rig.ts`. `root` is posed by the rig, never frozen. */
export function muleDeer(ctx: Coat, root: THREE.Group, kind: string, legs: readonly LegSpec[], hipHeight: number, land: (x: number, z: number) => number) {
  if (kind === 'buck') return buildDeer(ctx, root, kind, legs, hipHeight, land)
  const buck = kind === 'buck', fawn = kind === 'fawn'
  const coat = color(buck ? 0x836950 : fawn ? 0xb37143 : 0x997555)
  const trunk = joint(root,'Deer trunk',0,hipHeight)
  const torso = joint(trunk,'Deer torso',0,-hipHeight)
  const body = new Sculpt(ctx,torso,'Mule deer')
  const tail = joint(torso,'Tail',-.511,.945)
  const flag = new Sculpt(ctx,tail,'Black-tipped flag')
  flag.loft([[0,0,0,.025],[-.055,-.038,0,.038],[-.062,-.127,0,.028],[-.053,-.193,0,.006]],
    (p,h,f,t) => mix(cream,black,smooth(t,.58,.73)),{coat:.024,direction:1})
  flag.finish(true)
  const spots: number[][] = []
  if (fawn) {
    for (const s of sides) {
      for (let row = 0; row < 3; row++) {
        for (let j = 0; j < 8; j++) {
          spots.push([-.447 + j*.1 + ctx.random()*.04, .917 + row*.052 + ctx.random()*.034, s])
        }
      }
    }
  }
  body.loft([[-.552,.86,0,.063,.059],[-.48,.866,0,.184,.154],[-.347,.856,0,.226,.192],
    [-.207,.855,0,.211,.181],[-.036,.835,0,.225,.19],[.159,.826,0,.242,.19],
    [.30,.85,0,.255,.177],[.404,.876,0,.224,.148],[.487,.88,0,.144,.104],[.512,.862,0,.052,.062]],
    (p,h,f) => {
      const spine = mix(coat,brow,.56*smooth(h,.69,1))
      const flank = mix(spine,cream, .52*(1-smooth(h,-.98,-.74)))
      const base = mix(flank,ivory,.85*(1-smooth(p.x,-.54,-.388))*smooth(h,-.84,.05))
      if (fawn && p.y > .88) {
        let d = 1
        for (const [x,y,s] of spots) {
          if (s*p.z > 0) d = Math.min(d,(p.x-x)**2 + (p.y-y)**2)
        }
        return mix(base,ivory, .93*(1-smooth(d,.00006,.00061)))
      }
      return base
    }, {rings:fawn?40:24,steps:fawn?6:3,coat:fawn ? .013 : .02})
  body.finish(true)
  const joints = legs.map(spec => leg(ctx,root,coat,spec,fawn))
  const neck = joint(torso,'Withers',.31,.92)
  const mane = new Sculpt(ctx,neck,'Neck and throat')
  mane.loft([[-.115,-.096,0,.068,.081],[.033,.04,0,.138,.12],[.132,.152,0,.141,.109],
    [.17,.27,0,.112,.09],[.214,.368,0,.085,.074],[.268,.419,0,.072,.065]],
    (p,h,f,t) => {
      const nape = mix(coat,brow,(buck ? .59 : .37)*smooth(h,-.1,1)*smooth(t,.22,.6))
      return mix(nape,cream, smooth(t,.47,.78)*(1-smooth(h,-.78,-.22)))
    },{rings:20,steps:4,coat:buck ? .031 : .015})
  mane.finish(true)
  const {head,earPivots,eyes} = deerHead(ctx, neck, coat, buck, fawn)
  // Reach through the shoulder when grazing. At full extension the skull
  // counter-rotates and the muzzle comes down to the ground it actually stands over.
  const down = -2.16, noseDown = -1.06
  const nose = new THREE.Vector3(), size = new THREE.Vector3()
  function animate(t: number, look: DeerLook) {
    const dip = look.feed*(1-look.alert), alert = look.alert, easy = look.rest*(1-alert)
    const play = (look.play ?? 0)*(1-look.pace)
    const swing = Math.sin(t*.35)
    // The head nods once a step at the walk and the neck carries a little lower at speed.
    const nod = look.pace*(.035*Math.sin(Math.PI*4*look.stride) - .1)
    // A fawn greeting a patient visitor gives a joyful little play-bow spring and head tilt.
    const bounce = fawn && play > .01 ? play * Math.max(0, Math.sin(t*3.8))**4 : 0
    torso.position.y = -hipHeight + .045*bounce
    torso.rotation.z = .055*bounce
    neck.position.set(.31+.112*dip,.92-.56*dip,0)
    neck.rotation.z = (-.08+.032*Math.sin(t*1.65)+alert*.16+.09*play-.34*easy+nod)*(1-dip) + down*dip
    neck.rotation.y = (.1*swing*(1-alert)*(1-look.pace) + look.turn*alert*.39)*(1-dip)
    head.rotation.y = ((-.15 + .24*Math.sin(.54*t))*(1-alert)*(1-look.pace) + look.turn*alert*.61)*(1-dip)
    head.rotation.x = .22*play*Math.sin(t*2.2)*(1-dip)
    head.rotation.z = (-.05-alert*.09+.2*easy-nod*.6+.06*bounce)*(1-dip) + dip*(noseDown-down+.039*Math.sin(t*5))
    if (dip > .001) {
      neck.updateWorldMatrix(true,true)
      head.localToWorld(nose.set(.239,-.133,0))
      root.getWorldScale(size)
      const target = land(nose.x,nose.z) + .018*size.y
      if (Number.isFinite(target)) neck.position.y += Math.max(-.5,Math.min(.5,(target-nose.y)/size.y)) * dip
    }
    eyes.scale.y = 1-.95*smooth(Math.cos(t*1.24+.18*Math.sin(t*.7)),.992,.9999) - .35*easy
    for (let i = 0; i < 2; i++) {
      const flick = Math.max(0, Math.cos(t*1.9 + 2.35*i)) ** 42
      earPivots[i].rotation.x = sides[i] * (.11*Math.sin(t*.8 + i) + .45*flick - .33*alert - .12*play + .25*easy)
    }
    tail.rotation.x = .07*Math.sin(t*1.3) + .38*Math.max(0,Math.sin(t*1.7))**22 + .32*play
    tail.rotation.y = .45*play*Math.sin(t*7.2)
  }
  const rig: CreatureRig = { root, trunk, legs: joints, fold: [.95, .45] }
  return { rig, animate }
}
