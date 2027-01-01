import { Euler, Quaternion, Vector3, type Group } from 'three/webgpu'
import { carryHead, Chain } from '../chain'
import { part, type Plumage } from './plumage'
import type { BirdPose } from './types'
import { tail } from './wings'
import { color, joint, mix, sides, smooth, type Coat, type Paint } from '../worldFauna/sculpt'
import { fixed, strand } from '../worldFauna/skin'
import { answerDelay, boobyFoot, display, strideLength, weightShift } from './boobyFeet'
import { mantle } from './mantle'
import { sections } from './sections'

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
    const bib = smooth(h,.04,.68)*(1-smooth(p.x,.036,.086))*smooth(p.x,-.245,-.18)
    return mix(mix(pearl,ivory,.76+.22*h),cocoa,bib)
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
    // The brown shoulder wraps around the leading edge at the socket.
    const lining = smooth(u,.34,.58)*(1-smooth(h,-.58,.09))
    return mix(mix(back,biscuit,.29*bars*(1-smooth(u,.09,.53))),under,lining)
  },
  vane: (_,h) => mix(umber,cocoa,.65+.33*h),
}

export interface BoobyPose {
  /** Elapsed seconds on the pair's common clock. Omit between displays. */
  display?: number
  /** Strength changes the size of the gesture, never its clock. */
  strength?: number
  answer?: boolean
  /** The planted foot travels back in proportion to walk. Advance the root by
   * model.strideLength * walk metres per cycle to keep that foot still.
   * The model already includes body length. Sleep fades the walk to zero. */
  walk?: number
  /** Phase in radians. One turn includes both the left and right steps. */
  stride?: number
  /** Turn toward the other bird. Positive looks toward +Z. */
  look?: number
  /** 0 awake, 1 asleep. */
  sleep?: number
}

type Sex = 'male' | 'female'

function neckAndFace(ctx: Coat, body: Group, sex: Sex) {
  const frame = body.parent!
  const chest = joint(body,'Breast',.108,.015)
  const nape = joint(chest,'Neck',.023,.101)
  const atlas = joint(nape,'Nape',-.024,.096)
  const head = joint(atlas,'Head',-.004,.082)
  const neck = new Chain([chest,nape,atlas],head,[.55,.83,1.1],[.26,.38,.36])
  const up = V(0,1)
  const coat = strand(frame,body,[
    { bone: chest, at: V(.139,height+.057), way: V(.75,1), soft: .052 },
    { bone: nape, at: V(.131,height+.119), way: up, soft: .058 },
    { bone: atlas, at: V(.107,height+.212), way: up, soft: .064 },
    { bone: head, at: V(.103,height+.278), way: up, soft: .036 },
  ])
  const skull = fixed(frame,head)
  part(ctx,head,'Crown and cheeks',skull,(s,tier) => {
    s.loft(sections(tier,[[-.077,0,0,.016,.013],[-.066,.006,0,.043,.041],[-.04,.008,0,.061,.055],
      [-.003,.009,0,.066,.058],[.026,.007,0,.059,.055],[.049,.002,0,.043,.039],
      [.066,-.005,0,.028,.026]],[1,2,3,4,5],[3]),(p,h,f,t) => {
      // Carry the dome past the centre section and out over both eyes.
      if (tier === 2) {
        if (h > 0 && h < .5) p.y += .018
        if (h < 0) p.z *= 1.28
        if (t !== .5) p.y += .015*Math.max(0,h)
      }
      return mix(plum.face(p,h,f,.64+.36*t),ivory,1-smooth(h,-.85,-.25))
    },{ fixedUp: [0,1,0], rings: [ctx.mobile ? 20 : 44,9,5][tier], steps: tier || ctx.mobile ? 1 : 2 })
  })
  const jaw = joint(head,'Lower bill',.035,-.018)
  const lids = joint(head,'Eyelids',.024,.022)
  const beakTip = joint(head,'Bill tip',plum.tip!,-.026)
  part(ctx,head,'Bill and eyes',skull,(s,tier) => {
    s.loft(sections(tier,[[.025,-.003,0,.021,.038],[.05,-.002,0,.032,.039],[.085,-.004,0,.026,.03],
      [.149,-.01,0,.016,.018],[.193,-.016,0,.008,.009],[plum.tip!,-.026,0,.001,.001]],[1,2,3,4],[1,3]),
    (_,h,f,t) => mix(mix(dark,bill,.62+.34*h),pearl,.45*smooth(h,.56,1)+.19*t),
    { rings: [ctx.mobile ? 10 : 14,6][tier], steps: tier || ctx.mobile ? 1 : 2, fixedUp: [0,1,0] })
    for (const side of sides) {
      if (!tier) s.loft(sections(tier,[[.003,.007,side*.054,.005,.003],[.024,.003,side*.052,.021,.008],
        [.048,-.004,side*.039,.021,.01],[.076,-.01,side*.029,.011,.005]],[1,2],[1]),
      (_,h) => mix(dark,bill,.52+.4*h),{ rings: ctx.mobile ? 6 : 9, steps: ctx.mobile ? 1 : 2 })
      // Lay the iris, soft limbus and pupil on one continuous dome.
      // Stacking three small globes made the pupil's rim saw through the iris.
      const pupil = sex === 'male' ? .0043 : .008
      const eye = (r: number, d: number) => [.025+.32*d,.009,side*(.055+d),r]
      s.loft(sections(tier,[eye(.0118,-.004),eye(.0122,.002),eye(.0114,.005),
        eye(.0104,.006),eye(.0096,.0066),eye(pupil+.0004,.0083),
        eye(pupil-.0003,.0086),eye(.0004,.0091)],[3,5,6],[]),
      (_,h,f,u) => {
        const band = Math.round(u*(tier ? 4 : 7))
        if (band <= (tier ? 1 : 2)) return mix(dark,color(0x191c2b),.55)
        if (u > .8 || (tier && band === 3)) return color(0x0c111d)
        return mix(color(0xb79b59),color(plum.iris),.84+.14*h)
      },{ rings: tier ? 6 : ctx.mobile ? 12 : 24, steps: 1, axis: [-side,0,.32] })
      if (!tier) s.oval([.029,.012,side*.064],[.0014,.0014,.0008],0xfffaed,0,7)
    }
  },true,2)
  part(ctx,jaw,'Mandible',fixed(frame,jaw),(s,tier) => {
    if (tier === 2) {
      // One blue wedge reaches the same bill tip when the gape is subpixel.
      s.loft([[0,.015,0,.031,.037],[plum.tip!-.035,-.008,0,.001,.001]],bill,{ rings: 3, steps: 1 })
      return
    }
    s.loft(sections(tier,[[0,0,0,.016,.037],[.051,-.006,0,.011,.028],[.125,-.007,0,.006,.015],
      [.173,-.008,0,.001,.002]],[1,2],[1]),(_,h) => mix(bill,dark,smooth(h,.25,.93)),
    { rings: tier ? 4 : 10, steps: 1 })
  },true)
  part(ctx,lids,'Blink',fixed(frame,lids),(s,tier) => {
    if (tier === 2) {
      s.tube([[0,-.013,-.065,.011],[0,-.013,.065,.011]],dark,3,1)
      return
    }
    for (const side of sides) {
      s.loft(sections(tier,[[0,.005,.055*side,.012,.005],[0,-.006,.064*side,.016,.006],
        [0,-.013,.065*side,.017,.006],[0,-.014,.065*side,.017,.006],
        [0,-.021,.063*side,.015,.006],[0,-.029,.053*side,.01,.004]],[2],[]),
      (_,h,f,t) => t>.39 && t<.61 ? dark : mix(pearl,bill,.68),
      { rings: tier ? 4 : ctx.mobile ? 6 : 10, steps: 1, fixedUp: [1,0,0] })
    }
  })
  return { neck, head, jaw, lids, beakTip, coat }
}

export function blueFootedBooby(ctx: Coat, root: Group, sex: Sex = 'male') {
  const offset = ctx.random()*Math.PI*2
  const frame = joint(root,plum.name)
  frame.scale.setScalar(plum.length)
  const body = joint(frame,'Mantle',0,height)
  const { neck, head, jaw, lids, beakTip, coat } = neckAndFace(ctx,body,sex)
  const wings = mantle(ctx,body,coat,plum,{
    extraReach: 0, brownShoulder: true, rootWeight: .7, foldedShoulder: [.01,-.012,.006],
    breast(s,level,sockets) {
      // Each ring runs from back to belly, then nape to throat. Its two
      // ends follow different curves as the breast rolls up into the neck.
      // Eight sides keep a ring above the socket as well as below it.
      const tier = ctx.mobile && !level ? 1 : level
      const medium = ctx.mobile && level === 1
      const rings = sections(tier,[
        [-.292,.026,-.292,.008,.017],[-.244,.049,-.244,-.021,.042],
        [-.206,.061,-.206,-.037,.056],[-.164,.071,-.164,-.062,.068],
        [-.123,.079,-.123,-.09,.075],[-.087,.082,-.087,-.115,.081],
        [-.043,.085,-.043,-.135,.088],[.005,.089,.005,-.146,.094],
        [.036,.092,.052,-.149,.097],[.052,.098,.098,-.143,.097],
        [.064,.108,.141,-.129,.095],[.071,.123,.174,-.107,.09],
        [.076,.14,.199,-.079,.086],[.076,.158,.217,-.043,.082],
        [.073,.175,.224,-.006,.079],[.065,.194,.224,.029,.073],
        [.056,.214,.215,.066,.068],[.048,.233,.203,.105,.063],
        [.042,.251,.186,.146,.059],[.038,.27,.168,.19,.057],
        [.039,.288,.159,.23,.056],[.051,.304,.158,.271,.052],
        [.081,.315,.145,.307,.038],
      ],medium ? [4,6,7,9,12,15,17,19,21] : [2,4,5,6,7,8,10,12,14,16,18,19,20,21],[4,7,9,14,18])
      const profile = rings.map((r,i) => [i*.74/(rings.length-1),0,0,.01,r[4]])
      s.loft(profile,(p,h,f,t) => {
        const [u,v,x,y] = rings[Math.round(t*(rings.length-1))]
        const k = .5+.5*h
        p.x = x+(u-x)*k
        p.y = y+(v-y)*k
        const bib = plum.breast(p,h,f,t)
        const neck = smooth(p.y,.087,.257)
        return mix(bib,streaks(p,h,f,neck),neck*smooth(h,-.73,.55))
      },{ rings: [44,medium ? 8 : 12,8][tier], steps: 1, fixedUp: [0,1,0], sockets })
    },
    feather: (h,row,t) => mix(mix(umber,cocoa,.25+.69*t),biscuit,
      smooth(t,.55,.94)*(.16+.14*h+.07*row)).multiplyScalar(1-.28*h*h),
  })
  const steer = tail(ctx,body,plum)
  const [left,right] = sides.map(side => boobyFoot(ctx,body,side))
  const wanted = new Quaternion(), inverse = new Quaternion(), angles = new Euler(), origin = V(0,0)
  const danceState = { balance: 0, left: 0, right: 0, parade: 0, point: 0, wings: 0 }
  const pose: BirdPose = {
    spread: 0, flex: 0, tuck: 0, flap: 0, dihedral: .83, tail: 0, tailTwist: 0, tailPitch: 0,
    headYaw: 0, headPitch: 0, legs: 1, grip: 1, level: 0, stride: 0, beak: 0,
  }
  return {
    length: plum.length, span: plum.span, strideLength: strideLength*plum.length, beakTip,
    // Metres before each change moves the outline less than a pixel at
    // 70 degrees vertically, 844 pixels on phones and 1080 on desktop.
    near: ctx.mobile ? 13 : 16, mid: ctx.mobile ? 22 : 28,
    pose(p: BoobyPose, t: number) {
      const sleep = p.sleep ?? 0
      const second = (p.display ?? -1) - (p.answer ? answerDelay : 0)
      const dance = display(second, danceState)
      const strength = (p.strength ?? 1)*(1-sleep)
      dance.left *= strength
      dance.right *= strength
      dance.balance *= strength
      dance.parade *= strength
      dance.point *= strength
      dance.wings *= strength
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
      // Let the shoulder yield as the breast shifts over a planted foot.
      // Keep the tail down until the bill rises.
      pose.spread = .108*dance.parade+.49*dance.wings
      pose.tail = .38+.16*dance.parade+.41*dance.wings
      pose.tailPitch = .32-.67*dance.wings
      wings(pose,.14*breath,0)
      steer(pose,.025*high,0)
      const gaze = (p.look ?? 0)*(1-stretch)*(1-sleep)
      const bow = .22*high+.38*walk
      neck.spread(-.32*gaze-.95*sleep,.16+.27*stretch-bow+1.08*sleep,.16*sleep-.061*shift)
      const pitch = -.12-.31*high-.18*walk+1.53*stretch-.96*sleep
      wanted.setFromEuler(angles.set(.073*gaze,-gaze-2.72*sleep,pitch,'YZX'))
      wanted.premultiply(inverse.copy(body.quaternion).invert())
      carryHead(neck,head,origin,wanted,2.27)
      jaw.rotation.z = -.055*stretch
      const blink = Math.max(sleep,1-smooth(Math.abs(Math.sin(t*.68+offset)),.01,.062))
      lids.scale.set(.37+.63*blink,.1+.9*blink,.58+.42*blink)
    },
  }
}
