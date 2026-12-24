import * as THREE from 'three/webgpu'
import { color, joint, mix, sides, type Coat, type Sculpt } from '../../worldFauna/sculpt'
import { part } from './parts'

export interface MothPose {
  spread: number
  beat: number
  feelers: number
  glow: number
}

const { lerp } = THREE.MathUtils
const plum = color(0x332336), smoke = color(0x594152), rust = color(0x954332)
const buff = color(0xb69b83), silk = color(0xe1cdb7)
const amber = color(0xff8a21), wick = color(0xffc04a)

// A closed leaf with two curved faces. Place the cross-section samples in
// pairs along the rays, then fan them out from the thorax. A pale band
// follows the scallops on both wing pairs, inside a dark velvet border.
function wing(s: Sculpt, fore: boolean, side: number, variant: number, d: number) {
  const rings = (fore ? [32,14,8] : [28,12,8])[d]
  const steps = (fore ? [11,6,3] : [10,5,3])[d]
  const length = fore ? .133 : .101
  const rows = Array.from({ length: steps+1 }, (_,i) => [0,0,side*length*i/steps,.001,.02])
  const rays = fore ? 4 : 3
  s.loft(rows, (p,h,f,t) => {
    const sample = Math.round((.5 + Math.asin(THREE.MathUtils.clamp(f*side,-1,1))/Math.PI)*rings/2)
    let u = 2*sample/rings
    let vein = sample === 2 || (d === 1 && sample === 4)
    if (!d && u > 0 && u < 1) {
      const lane = Math.floor((sample-1)/4), index = (sample-1)%4
      const offset = [-.31,-.048,.048,.32][index]
      const centre = (lane+.52+offset)/rays
      u = lane === rays ? .965 : .025 + centre*.94
      vein = lane < rays && (index === 1 || index === 2)
    }
    const z = Math.sin(t*Math.PI*.5)
    const bow = Math.sin(z*Math.PI)
    const tip = Math.sqrt(1-z*z)
    const centre = fore ? .004+.04*z : -.008-.027*z
    const half = (fore ? .012+.044*z+.009*bow : .009+.045*z+.015*bow)*tip + .0015
    const scallop = Math.cos((u*rays+.18)*Math.PI*2)
    p.x = centre + half*(1-2*u) + .006*bow*Math.sin(u*Math.PI)
    p.z = side*(length*z + .0022*z*z*(scallop-1))
    p.y = .005*bow - .003*z*z + (.003*bow + Math.sign(h)*.0011)*Math.sin(u*Math.PI)
    const border = t + .028*scallop
    if (sample === 0 || sample === rings/2) return mix(smoke,buff,.32+.27*z)
    if (border > .93) return plum
    if (vein && (d || t < .76)) return mix(amber,wick,.33+.28*Math.cos(7*z+variant))
    if (border > .79) return mix(rust,plum,.43)
    if (border > .69) return silk
    // A comma of pale scales over a smoky field, larger on the hindwings.
    const crescent = Math.hypot((u-.53)*.85,t-.39+.03*variant)
    if (!d && crescent < (fore ? .115 : .17) && u+t < .99) return buff
    return mix(mix(plum,rust,1-z),smoke,.28+.22*scallop)
  }, { rings, steps:1, axis:[-side,0,0] })
}

export function cinderMoth(ctx: Coat, root: THREE.Group, variant = 0) {
  const thorax = joint(root,'Thorax')
  const body = part(ctx,thorax,'Cinder down',(s,d) => {
    const rows = [[-.061,-.003,0,.003],[-.049,-.002,0,.01],[-.029,0,0,.013],
      [-.014,0,0,.012],[.002,0,0,.019,.018],[.017,.002,0,.018],[.026,.004,0,.009]]
    s.loft(d === 2 ? [rows[0],rows[2],rows[4],rows[6]] : rows,
      (p,h,f,t) => p.x > -.012 ? mix(buff,smoke,.32+.41*h) :
        mix(plum,rust,.42+.38*Math.cos(t*34+variant)),
      { rings:[14,8,5][d], steps:d ? 1 : 2, coat:d ? 0 : .0045, grain:5 })
    if (d) return
    for (const side of sides) for (let i = -1; i <= 1; i++) {
      const x = .004+.012*i
      s.tube([[x,-.009,side*.006,.0026],[x+.006*i,-.016,side*.018,.002],
        [x+.013*i,-.029,side*.02,.0017],[x+.018*i,-.031,side*.025,.001]],smoke,5,1)
    }
  })
  const head = joint(thorax,'Face',.025,.003)
  part(ctx,head,'Soft collar',(s,d) => {
    s.loft([[-.011,0,0,.01],[.001,0,0,.014,.016],[.012,-.001,0,.006,.008]],
      (p,h) => mix(buff,silk,.46-h*.4),{rings:[12,7,4][d],steps:d ? 1 : 3,coat:d ? 0 : .0025})
  })
  const eyes = joint(head,'Eyes',.005,.001)
  part(ctx,eyes,'Dew eyes',(s,d) => {
    for (const side of sides) {
      s.oval([0,0,side*.012],[.008,.0085,.0075],0x211522,0,d ? 6 : 11)
      if (!d) {
        s.oval([.003,.001,side*.015],[.005,.006,.005],0x0c0911,0,8)
        s.oval([.0055,.004,side*.018],[.0016,.0017,.0016],0xfffbf4,0,5)
      }
    }
  },true,1)
  const feelers = sides.map(side => {
    const jointBase = joint(head,'Feeler',.003,.009,side*.006)
    part(ctx,jointBase,'Feather comb',(s,d) => {
      const shaft = (t: number) => [.038*t,.033*t-.023*t*t,side*(.012*t+.019*t*t)]
      s.loft([[...shaft(0),.0013],[...shaft(.45),.0015,d ? .006 : .0015],
        [...shaft(.78),.001,d ? .005 : .001],[...shaft(1),.0013]],
        (p,h,f,t) => mix(smoke,buff,t),{ rings:d ? 5 : 7, steps:d ? 1 : 2 })
      if (!d) for (let i = 1; i <= 9; i++) for (const edge of sides) {
        const t = i/11, [x,y,z] = shaft(t)
        const width = edge*.008*Math.sin(Math.PI*t)
        s.tube([[x,y,z,.00085],[x+.004-width*.56,y+.0009,z+side*(.003+width),.00035]],buff,5,1)
      }
    },false,1)
    return jointBase
  })
  const wings = [true,false].flatMap(fore => sides.map(side => {
    const pivot = joint(thorax,fore ? 'Forewing' : 'Hindwing',fore ? .009 : -.011,fore ? .009 : .005,side*.007)
    part(ctx,pivot,'Lantern veins',(s,d) => wing(s,fore,side,variant,d))
    return pivot
  }))
  return {
    span:.28, eyes, wings,
    pose(p: MothPose) {
      body.userData.volcanicLight = .38 + 1.32*p.glow
      for (let i = 0; i < wings.length; i++) {
        const side = sides[i%2], fore = i < 2
        const lift = fore ? .13 + 1.02*p.beat : .07 + .82*p.beat
        wings[i].rotation.set(side*lerp(.37,-lift,p.spread),
          -side*lerp(fore ? 1.43 : 1.14,0,p.spread),0)
      }
      for (let i = 0; i < feelers.length; i++) {
        feelers[i].rotation.set(0,sides[i]*.24*p.feelers,.28*p.feelers)
      }
    },
  }
}
