import * as T from 'three/webgpu'
import { placeOf } from '../../chain'
import { color, joint, mix, sides, smooth, Sculpt, type Socket } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { dark, eyes, grain, leg, limbSkin, milk, neckMotion, skeleton, socket, trimSockets, V } from './skeleton'
import type { DrylandBuilder, OwlPose } from './types'

export const burrowingOwl: DrylandBuilder<OwlPose> = (ctx,root) => {
  const umber = mix(color(0x674437),color(0x855e43),ctx.random())
  const wheat = color(0xd5aa71), tawny = color(0xbc9065)
  const frame = skeleton(root)
  const pelvis = joint(frame,'pelvis',0,13.7)
  const chest = joint(pelvis,'breast',0,2.46)
  const base = joint(chest,'neck',.32,1.21)
  const middle = joint(base,'upper neck',.35,1.32)
  const head = joint(middle,'crown',.36,1.53)
  const nose = joint(head,'bill',5.39,-1.63)
  const look = neckMotion(frame,chest,base,middle,head)
  const legs = sides.map(s => leg(frame,pelvis,true,s,V(-1.12,-3.26,s*2.07),V(-.93,0,s*2.04),4.45,5.97,1.04))
  const holes = legs.map(l => socket(l,-1.23,8.61,2.16,1.57,1.3))
  const shoulder: Socket[] = sides.map(s => ({ at:V(.38,15.46,s*4.85),way:V(0,0,s),along:4.23,across:2.12 }))
  const back = strand(frame,pelvis,[
    { bone:chest,at:V(0,14.43),way:V(0,1),soft:3.51 },
    { bone:base,at:V(0,17.26),way:V(0,1),soft:2.33 },
    { bone:head,at:V(0,19.34),way:V(0,1),soft:2.26 },
  ])
  const feathers = new Sculpt(ctx,frame,'barred breast',false,back)
  feathers.loft([[-1.79,7.24,0,1.74,1.95],[-1.48,8.5,0,3.14,3.65],[-.93,10.18,0,4.24,4.36],
    [-.44,12.24,0,4.73,4.92],[.1,14.31,0,4.93,5.25],[.25,16.28,0,4.36,4.86],
    [.69,17.66,0,3.81,4.39],[.97,19.24,0,3.91,5.02],[1.12,20.56,0,4.55,5.61],
    [.96,21.86,0,4.43,5.36],[.68,23.05,0,3.56,4.47],[.56,23.93,0,2.43,3.13],
    [.55,24.43,0,1.27,1.64],[.55,24.6,0,.13,.18]],
  (p,h,f) => {
    const z = Math.abs(p.z), side = smooth(z,1.9,4.4)
    const row = (p.y-12.24)*2.04
    const spots = smooth(Math.cos(p.z*2.82+1.53*Math.cos(row*.5)),.03,.9)
    const bars = smooth(Math.cos(row+.08*z*z),-.17,.82)*(spots+(1-spots)*side)
    const bib = mix(milk,umber,(.11+.82*bars)*(1-smooth(p.y,14.9,17.1)))
    const crown = mix(umber,wheat,.54*smooth(Math.sin(p.x*2.89)*Math.cos(15*f),.16,.91))
    const body = mix(crown,bib,smooth(-h,-.34,.34)*(1-smooth(p.y,18.36,20.79)))
    if (p.y<17.32 || h>0) return body
    // The facial feathers are part of the skull. Roll a pale arch
    // into the mantle, then bring the outside of each socket forward
    // to meet the rim of the iris, including on the side of the face.
    const radius = Math.hypot(z-2.18,p.y-20.33)
    const disc = 1-smooth(radius,1.89,3.08)
    const arch = 22.31-.29*Math.max(0,z-2.76)**2-.14*Math.max(0,1.13-z)**2
    const cheek = smooth(z,3.28,5.16)
    const brow = (1-smooth(Math.abs(p.y-arch),.4,1.03+.28*cheek))*smooth(z,.08,.87)*(1-cheek)
    const chin = (1-smooth(Math.abs(p.y-18.19),.2,.91))*disc
    p.x += (5.32-p.x)*disc*.92
    return mix(mix(body,tawny,disc*.86),milk,Math.max(chin,brow))
  },{ sockets:[...holes,...shoulder], rings:11, nearRings:26, steps:2, fixedUp:[-1,0,0], grain })
  for (const [i,l] of legs.entries()) {
    const { knee,foot } = l
    const x = foot.x, z = foot.z
    feathers.over(limbSkin(back,l,1.11)).limb(holes[i],[
      [-2.02,7.83,z,1.27,1.07],[knee.x,6.61,z,.95,.79],[knee.x,knee.y,z,.82,.68],
      [-1.71,3.79,z,.53,.45],[x,1.04,z,.52,.51],[x+.56,.73,z,1.58,.84],
      [x+.82,.46,z,1.84,.91],[x+.99,.17,z,1.63,.78],[x+.92,.03,z,1.11,.46]],
    p => mix(wheat,milk,smooth(p.y,2.36,7.1)),{ rings:8,nearRings:11,steps:2,fixedUp:[1,0,0],grain })
    feathers.over(fixed(frame,l.paw))
    for (const k of [-1,0,1]) {
      feathers.loft([[x+.39,.52,z+.34*k,.37],[x+1.83,.49,z+.69*k,.33],
        [x+2.98-.27*Math.abs(k),.31,z+1.02*k,.24],[x+3.28-.29*Math.abs(k),.08,z+1.14*k,.06]],
      (_,__,___,u) => mix(wheat,dark,smooth(u,.62,.89)),{ rings:6,steps:2,near:true,grain })
    }
  }

  const wings = sides.map((s,i) => {
    const arm = joint(chest,'shoulder',.56,.22,s*4.33)
    const elbow = joint(arm,'elbow',0,0,s*4.04)
    const wrist = joint(elbow,'primaries',0,0,s*5.11)
    // As the vanes overlap, their fan narrows across the chord. Keep
    // that change on the feathers so it cannot shorten the next bone.
    const mantle = joint(arm,'scapulars'), coverts = joint(elbow,'coverts')
    const span = strand(frame,chest,[
      { bone:mantle,at:V(0,0,s*4.88),way:V(0,0,s),soft:1.32 },
      { bone:coverts,at:V(0,0,s*8.37),way:V(0,0,s),soft:3.38 },
      { bone:wrist,at:V(0,0,s*13.48),way:V(0,0,s),soft:3.06 },
    ])
    // A continuous leading edge from shoulder to outer primary. Keep
    // the trailing bars in the wing itself underneath the fine vanes.
    feathers.over(span).limb(shoulder[i],[
      [-.63,16.39,s*5.71,5.33,1.43],[-.84,16.58,s*7.16,5.65,1.47],
      [-1.13,16.69,s*8.37,6.04,1.36],[-1.19,16.72,s*10.86,6.48,1.24],
      [-1.07,16.69,s*13.48,6.89,1.09],[-.83,16.43,s*16.74,6.68,.94],
      [-.58,16.14,s*20.34,5.88,.79],[-.63,15.85,s*23.61,4.36,.43],
      [-1.26,15.46,s*25.74,2.37,.15]],
    (_,h,f,u) => {
      const row = (u*16-1)*Math.PI*2/3
      const across = 6*Math.acos(h)+1.04*(1-Math.cos(row*.5))
      const spot = smooth(Math.cos(row),-.21,.92)*smooth(Math.cos(across),-.29,.95)
      const covert = mix(umber,milk,(.045+.39*spot)*(1-smooth(u,.59,.91)))
      const bar = .19+.43*smooth(Math.cos(u*27+h*2.7),-.1,.9)
      return mix(mix(covert,dark,bar*smooth(u,.38,.96)),milk,.53*smooth(-s*f,.17,.86))
    },{ rings:10,nearRings:17,steps:2,fixedUp:[1,0,0],grain })
    for (let j=0;j<9;j++) {
      const x = 4.73-1.39*j, tip = 27.37-.17*(j-3.4)**2
      const spread = .3*(4-j)
      feathers.loft([[x,16.49,s*13.24,.6,.27],[x-.39,16.33,s*17.44,1.04,.32],
        [x-.84+spread,15.69,s*(tip-1.38),.91,.21],[x-1.31+spread,15.41,s*tip,.42,.088]],
      (_,__,___,u) => mix(mix(umber,dark,.67*smooth(u,.41,.68)),wheat,smooth(u,.88,1)),
      { rings:5,steps:1,fixedUp:[1,0,0],near:'only',grain })
    }
    // The low row of coverts follows the forearm. Their rounded tips
    // overlap the flight feathers when folded and line the trailing
    // edge when the wing opens.
    feathers.over(fixed(frame,coverts))
    for (let j=0;j<4;j++) {
      const z = 8.64+1.31*j, end = -7.8-.72*Math.sin(j*.91)+.28*j
      feathers.loft([[-1.62,17.49,s*z,.49,.22],[-4.31,17.96,s*z,.96,.26],
        [end+1.34,17.67,s*(z-.12),.87,.23],[end+.52,17.23,s*(z-.24),.64,.15],
        [end,16.69,s*(z-.36),.21,.069]],
      (_,h,__,u) => mix(umber,wheat,.065+.24*smooth(u,.7,.98)+.21*smooth(1-Math.abs(h),.5,.94)),
      { rings:5,steps:1,fixedUp:[0,0,1],near:'only',grain })
    }
    // Stagger the shorter row from the shoulder over the gaps below.
    for (let j=0;j<3;j++) {
      const z = 8.18+1.69*j, end = j===1 ? -5.31 : -4.66
      feathers.loft([[2.78,17.12,s*z,.42,.17],[.56,18.11,s*(z+.07),1.08,.31],
        [end+.98,18.21,s*(z-.36),1.17,.22],[end,17.97,s*(z-.71),.32,.084]],
      (_,h,__,u) => mix(umber,wheat,.14+.25*smooth(u,.46,.93)*(1-h*h)),
      { rings:4,steps:1,fixedUp:[0,0,1],near:'only',grain })
    }
    return { arm,elbow,wrist,mantle,coverts,s }
  })

  const tail = joint(pelvis,'tail',-2.63,-2.11)
  feathers.over(strand(frame,pelvis,[{ bone:tail,at:V(-2.63,11.59),way:V(-.54,-1),soft:1.66 }]))
  feathers.loft([[-2.41,11.83,0,.74,1.99],[-3.68,10.42,0,.87,2.31],[-4.57,9.46,0,.75,2.61],
    [-5.49,8.62,0,.53,2.76],[-6.23,7.98,0,.39,2.28],[-6.86,7.52,0,.31,1.42],[-7.02,7.4,0,.14,.34]],
  (p,_,__,u) => mix(umber,milk,.52*smooth(Math.cos(6*Math.PI*u+.21*p.z*p.z),.12,.95)),
  { rings:8,nearRings:10,steps:2,grain })
  feathers.finish(false,trimSockets)

  const face = new Sculpt(ctx,head,'beak',false,fixed(frame,head))
  face.loft([[3.81,.12,0,.68,.89],[4.91,-.36,0,.78,.72],[5.54,-.98,0,.51,.42],[5.39,-1.63,0,.15]],
    wheat,{ rings:8,steps:2,grain })
  face.finish()
  const blink = eyes(ctx,frame,head,4.04,.11,2.18,1.64,color(0xffbe32),true)
  const parent = new T.Quaternion(), absolute = new T.Quaternion(), angles = new T.Euler(), point = V()
  const local = new T.Quaternion()
  return {
    nose,length:.24,
    pose(p) {
      const fly = p.flight, open = Math.max(fly,p.open ?? 0), dip = p.bob*(1-fly)
      pelvis.position.y = 13.7-2.17*dip
      pelvis.rotation.z = -.84*fly-.11*dip
      chest.rotation.z = -.29*fly-.16*dip
      look(-p.yaw,p.pitch-.095*dip,-.47*p.yaw,-.28*dip+.18*fly)
      blink(p.blink)
      tail.rotation.z = -.19*fly+.09*dip
      for (const l of legs) {
        const tuck = smooth(fly,.28,.91)
        l.plant(l.foot.x-8.6*tuck+2.1*(fly-tuck),9.86*tuck+1.54*fly,l.foot.z,-1.21*tuck)
      }
      placeOf(chest,frame,point,parent)
      for (const {arm,elbow,wrist,mantle,coverts,s} of wings) {
        const stretch = (s<0 ? p.stretchLeft : p.stretchRight)*(1-open)
        const fold = 1-open-stretch
        // Fold the elbow towards the breast and the wrist back towards
        // the tail. Each target is absolute, so length stays constant.
        const beat = open*p.flap
        local.copy(parent)
        mantle.scale.x = 1-.56*fold
        coverts.scale.x = 1-.36*fold
        wrist.scale.x = 1-.55*fold
        function bend(bone: T.Group, tuck: number, sweep: number, lift: number, flex: number, camber: number) {
          angles.set(s*(fold*tuck-stretch*lift-beat*flex+open*camber),0,sweep*fold-.24*open,'ZXY')
          absolute.setFromEuler(angles)
          bone.quaternion.copy(local).invert().multiply(absolute)
          local.copy(absolute)
        }
        // On the glide the wrist stays up and the tips hang below it.
        bend(arm,1.43,-1.29,.29,.38,-.23)
        bend(elbow,1.55,1.21,.64,.72,-.11)
        bend(wrist,1.76,-1.03,.45,.94,.16)
      }
    },
  }
}
