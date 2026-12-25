import { Euler, Quaternion, Vector3, type Group } from 'three/webgpu'
import { carryHead, Chain } from '../chain'
import { part, type Plumage } from '../skyFauna/birds/plumage'
import type { BirdPose } from '../skyFauna/birds/types'
import { tail } from '../skyFauna/birds/wings'
import { color, joint, mix, sides, smooth, type Coat, type Paint } from '../worldFauna/sculpt'
import { fixed, strand } from '../worldFauna/skin'
import { answerDelay, boobyFoot, display, strideLength, weightShift } from './boobyFeet'
import { mantle } from './mantle'

const V = (x: number, y: number, z = 0) => new Vector3(x,y,z)
const ivory = color(0xfffaef), pearl = color(0xd6e2ea)
const cocoa = color(0x574137), umber = color(0x342831), biscuit = color(0xcaac80)
const bill = color(0x7295af), dark = color(0x29394e)
const height = .274

// Fine interrupted strokes on the nape, fading out on the white throat.
const streaks: Paint = (p,h,f,t) => {
  const angle = Math.atan2(f,h)
  const pencil = Math.cos(19*angle+1.1*Math.sin(6*angle+12*t)+2*t)
  const mark = smooth(pencil,-.25,.96)*(.68+.31*Math.cos(9*angle-18*t))
  const neck = .15+.85*smooth(t,.17,.74)
  return mix(ivory,cocoa,neck*(.18+.78*mark))
}
const plum: Plumage = {
  name: 'Blue-footed booby', length: .81, span: 1.58,
  bill: .157, tip: .212, hook: 0, iris: 0xf5d86a, cere: 0x6684a4, leg: 0x13c6e7,
  neck: .05, throat: 0, wristLead: .9, wristLag: .28,
  breast(p,h) {
    const keel = smooth(p.x,-.22,-.05)*(1-smooth(p.x,.125,.24))
    p.y -= .049*keel*(1-smooth(h,-1,.12))
    const bib = smooth(h,.04,.68)*(1-smooth(p.x,.058,.153))*smooth(p.x,-.245,-.18)
    return mix(mix(pearl,ivory,.72+.22*h),cocoa,bib)
  },
  nape: streaks, face: streaks,
  tail: (_,h,f) => mix(mix(umber,cocoa,.65+.31*h),ivory,.93*smooth(Math.abs(f),.53,.96)),
  fan: .101, wedge: .098,
  outline: [[.117,-.167],[.196,-.159],[.216,-.058],[-.132,-.153]],
  split: 1, tips: [],
  wing(u,c,h) {
    const under = mix(ivory,umber,smooth(c,.39,.64))
    const back = mix(cocoa,umber,.14+.7*c)
    const bars = (.5+.5*Math.cos(27*c+Math.cos(95*u)))**3
    return mix(under,mix(back,biscuit,.29*bars*(1-smooth(u,.09,.53))),smooth(h,-.58,.09))
  },
  vane: (_,h) => mix(umber,cocoa,.65+.33*h),
}

export interface BoobyPose {
  /** Elapsed seconds on the pair's common clock. Omit between displays. */
  display?: number
  answer?: boolean
  /** Walk strength and phase, in radians for a full left and right step. */
  walk?: number
  stride?: number
  /** Turn toward the other bird. Positive looks toward +Z. */
  look?: number
  /** 0 awake, 1 asleep. */
  sleep?: number
}

function neckAndFace(ctx: Coat, body: Group) {
  const frame = body.parent!
  const chest = joint(body,'Breast',.108,.015)
  const nape = joint(chest,'Neck',.023,.101)
  const atlas = joint(nape,'Nape',-.024,.096)
  const head = joint(atlas,'Head',-.004,.082)
  const neck = new Chain([chest,nape,atlas],head,[.55,.83,1.1],[.26,.38,.36])
  const up = V(0,1)
  const coat = strand(frame,body,[
    { bone: chest, at: V(.108,height+.04), way: up, soft: .065 },
    { bone: nape, at: V(.131,height+.119), way: up, soft: .058 },
    { bone: atlas, at: V(.107,height+.212), way: up, soft: .064 },
    { bone: head, at: V(.103,height+.278), way: up, soft: .036 },
  ])
  part(ctx,body,'White bib and streaked nape',coat,s => {
    s.loft([[.091,-.082,0,.072,.071],[.111,-.049,0,.101,.084],[.119,.006,0,.111,.088],
      [.13,.047,0,.095,.082],[.139,.085,0,.076,.071],[.141,.122,0,.063,.062],
      [.13,.171,0,.056,.057],[.115,.207,0,.054,.055],[.102,.244,0,.059,.056],
      [.097,.277,0,.062,.058],[.103,.304,0,.048,.044]],
    (p,h,f,t) => mix(ivory,plum.nape(p,h,f,t),smooth(t,.23,.68)*(1-smooth(h,-.36,.79))),
    { fixedUp: [1,0,0], rings: 44, steps: 2 })
  },false,1)
  const skull = fixed(frame,head)
  part(ctx,head,'Crown and cheeks',skull,s => {
    s.loft([[-.077,0,0,.016,.013],[-.066,.006,0,.043,.041],[-.04,.008,0,.061,.055],
      [-.003,.009,0,.066,.058],[.026,.007,0,.059,.055],[.049,.002,0,.043,.039],
      [.066,-.005,0,.028,.026]],(p,h,f,t) =>
      mix(plum.face(p,h,f,.64+.36*t),ivory,1-smooth(h,-.85,-.25)),
    { fixedUp: [0,1,0], rings: 44, steps: 2 })
  },false,1)
  const jaw = joint(head,'Lower bill',.035,-.018)
  const lids = joint(head,'Eyelids',.024,.022)
  const beakTip = joint(head,'Bill tip',plum.tip!,-.026)
  part(ctx,head,'Bill and eyes',skull,s => {
    s.loft([[.025,-.003,0,.021,.038],[.05,-.002,0,.032,.039],[.085,-.004,0,.026,.03],
      [.149,-.01,0,.016,.018],[.193,-.016,0,.008,.009],[plum.tip!,-.026,0,.001,.001]],
    (_,h,f,t) => mix(mix(dark,bill,.62+.34*h),pearl,.45*smooth(h,.56,1)+.19*t),
    { rings: 14, steps: 2, fixedUp: [0,1,0] })
    for (const side of sides) {
      s.loft([[.003,.007,side*.054,.005,.003],[.024,.003,side*.052,.021,.008],
        [.048,-.004,side*.039,.021,.01],[.076,-.01,side*.029,.011,.005]],
      (_,h) => mix(dark,bill,.52+.4*h),{ rings: 9, steps: 2 })
      s.oval([.025,.009,side*.057],[.0125,.012,.006],0x202129,0,10)
      s.oval([.026,.009,side*.058],[.0108,.0105,.006],plum.iris,0,9)
      s.oval([.028,.009,side*.061],[.0078,.008,.0045],0x111321,0,8)
      s.oval([.03,.012,side*.065],[.0017,.0017,.0012],0xfffaed,0,5)
    }
  },true,1)
  part(ctx,jaw,'Mandible',fixed(frame,jaw),s => {
    s.loft([[0,0,0,.016,.037],[.051,-.006,0,.011,.028],[.125,-.007,0,.006,.015],
      [.173,-.008,0,.001,.002]],(_,h) => mix(bill,dark,smooth(h,.25,.93)),
    { rings: 10, steps: 1 })
  },true,1)
  part(ctx,lids,'Blink',fixed(frame,lids),s => {
    for (const side of sides) {
      s.loft([[0,0,.055*side,.011,.005],[0,-.011,.064*side,.015,.005],
        [0,-.022,.062*side,.013,.006],[0,-.027,.053*side,.01,.004]],
      bill,{ rings: 8, steps: 1, fixedUp: [1,0,0] })
    }
  },false,1)
  return { neck, head, jaw, lids, beakTip }
}

export function blueFootedBooby(ctx: Coat, root: Group) {
  const offset = ctx.random()*Math.PI*2
  const frame = joint(root,plum.name)
  frame.scale.setScalar(plum.length)
  const body = joint(frame,'Mantle',0,height)
  const wings = mantle(ctx,body,fixed(frame,body),plum,{
    extraReach: 0,
    feather: (h,row,t) => mix(mix(umber,cocoa,.25+.69*t),biscuit,
      smooth(t,.55,.94)*(.16+.14*h+.07*row)).multiplyScalar(1-.28*h*h),
  })
  const steer = tail(ctx,body,plum)
  const { neck, head, jaw, lids, beakTip } = neckAndFace(ctx,body)
  const [left,right] = sides.map(side => boobyFoot(ctx,body,side))
  const wanted = new Quaternion(), inverse = new Quaternion(), angles = new Euler(), origin = V(0,0)
  const pose: BirdPose = {
    spread: 0, flex: 0, tuck: 0, flap: 0, dihedral: .83, tail: 0, tailTwist: 0, tailPitch: 0,
    headYaw: 0, headPitch: 0, legs: 1, grip: 1, level: 0, stride: 0, beak: 0,
  }
  return {
    length: plum.length, span: plum.span, strideLength: strideLength*plum.length, beakTip,
    pose(p: BoobyPose, t: number) {
      const sleep = p.sleep ?? 0
      const second = (p.display ?? -1) - (p.answer ? answerDelay : 0)
      const dance = display(second)
      const walk = (p.walk ?? 0)*(1-sleep), stride = p.stride ?? 0
      const high = dance.left+dance.right, stretch = dance.point
      const shift = dance.balance - .63*walk*Math.sin(stride-.31)
      const breath = Math.sin(t*2.14+offset)
      const rise = .004*breath+.01*high+.014*stretch-.04*sleep-.008*walk*Math.cos(2*stride)
      body.position.set(.016*stretch,height+rise,weightShift*shift)
      body.rotation.set(.056*shift,.033*walk*Math.sin(stride),-.086-.12*dance.parade-.14*stretch-.08*walk)
      // The feet have goals in the standing frame. The body moves above
      // them, and the heel of the free foot leads its folded web.
      left(dance.left,stride,walk)
      right(dance.right,stride,walk)
      pose.spread = .108*dance.parade+.49*dance.wings
      pose.tail = .38+.16*dance.parade+.41*dance.wings
      pose.tailPitch = .32-.61*dance.parade-.67*dance.wings
      wings(pose,.14*breath,0)
      steer(pose,.025*high,0)
      const gaze = (p.look ?? 0)*(1-stretch)*(1-sleep)
      const bow = .22*high+.38*walk
      neck.spread(-.32*gaze-.75*sleep,.16+.27*stretch-bow+.55*sleep,.34*sleep-.061*shift)
      const pitch = -.12-.31*high-.18*walk+1.53*stretch-.88*sleep
      wanted.setFromEuler(angles.set(.073*gaze,-gaze-2.91*sleep,pitch,'YZX'))
      wanted.premultiply(inverse.copy(body.quaternion).invert())
      carryHead(neck,head,origin,wanted,2.27)
      jaw.rotation.z = -.055*stretch
      const blink = Math.max(sleep,1-smooth(Math.abs(Math.sin(t*.68+offset)),.01,.062))
      lids.scale.set(.37+.63*blink,.1+.9*blink,.58+.42*blink)
    },
  }
}
