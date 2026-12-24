import { Chain, placeOf } from '../../chain'
import { color, joint, mix, sides, smooth, Sculpt } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { coatDetail } from './coat'
import { prints } from './prints'
import { dark, eyes, grain, leg, milk, neckMotion, paw, skeleton, socket, V, whiskers } from './skeleton'
import type { DrylandBuilder, PrairieDogPose } from './types'

export const prairieDog: DrylandBuilder<PrairieDogPose> = (ctx,root) => {
  const tawny = mix(color(0x9b613b),color(0xc78a51),ctx.random())
  const oat = color(0xe7c193), bark = color(0x543635)
  const frame = skeleton(root)
  const pelvis = joint(frame,'pelvis',-8.3,8.42)
  const chest = joint(pelvis,'barrel',11.5)
  const base = joint(chest,'neck',4.1,.63)
  const middle = joint(base,'nape',2.58,1.04)
  const head = joint(middle,'face',3,1.23)
  const nose = joint(head,'nose',7.31,-.24)
  const look = neckMotion(frame,chest,base,middle,head)
  const legs = [false,true].flatMap(front => sides.map(s =>
    leg(frame,front ? chest : pelvis,front,s,V(front ? 4.12 : .6,.3,s*(front ? 4.4 : 4.91)),
      V(front ? 8.76 : -9.3,0,s*(front ? 4.43 : 4.93)),front ? 5.55 : 4.2,front ? 5.43 : 4.74,2.27)))
  const holes = legs.map(l => socket(l,l.fore ? 6.96 : -6.5,l.fore ? 5.17 : 4.15,
    l.fore ? 4.24 : 4.92,l.fore ? 3.21 : 4.33,l.fore ? 2.47 : 3.12))
  const back = strand(frame,pelvis,[
    { bone:chest, at:V(.58,9), way:V(1), soft:8.6 },
    { bone:base, at:V(8.32,10.7), way:V(1,.31), soft:4.15 },
    { bone:head, at:V(11.8,11.92), way:V(1,.37), soft:3.22 },
  ])
  const fur = new Sculpt(ctx,frame,'barrel and cheeks',false,back)
  fur.loft([[-15.12,8.22,0,1.36],[-13.57,8.74,0,5.43,5.42],[-10.84,9.16,0,7.23,7.54],
    [-7.21,9.17,0,7.97,8.2],[-2.17,8.93,0,7.28,7.43],[2.36,8.62,0,6.16,6.32],
    [5.67,8.74,0,5.81,5.7],[8.25,9.52,0,4.71,4.63],[9.94,10.57,0,4.35,4.51],
    [12.56,11.32,0,5.51,5.34],[15.36,11.31,0,5.47,5.83],[17.19,11.23,0,4.58,5.21],
    [18.44,10.86,0,3.34,4.09],[19.26,10.79,0,2.55,3.54],[20.08,10.86,0,1.53,2.03]],
  (p,h,f) => {
    const cheek = smooth(p.x,12.41,18.8)
    const tips = .12+.103*Math.sin(p.x*.92+f*12)*Math.cos(f*24)
    return mix(mix(tawny,bark,tips),mix(oat,milk,cheek),smooth(-h+cheek*.35,.04,.61))
  },{ sockets:holes, fixedUp:[0,1,0], rings:11, nearRings:17, steps:2, grain })
  for (const [i,l] of legs.entries()) {
    const reach = l.fore ? 3.59 : 4.85
    paw(fur,back,l,holes[i],l.fore ? 3.04 : 4.26,reach,tawny,oat,false,1.23)
    if (l.fore) joint(l.paw,'fingertips',reach,.54)
    fur.over(fixed(frame,l.paw))
    const { x,z } = l.foot
    for (const k of [-1,0,1]) {
      const toe = x+reach-.23*Math.abs(k)
      fur.loft([[toe-1.62,.65,z+.54*k,.52],[toe-.41,.55,z+.78*k,.49],
        [toe+.23,.37,z+.91*k,.25],[toe+(l.fore ? 1.12 : .54),.09,z+1.01*k,.07]],
      (_,__,___,u) => mix(oat,bark,smooth(u,.54,.92)),{ rings:5,steps:1,near:'only',grain })
    }
  }
  fur.over(fixed(frame,head))
  for (const s of sides) {
    fur.oval([11.79,12.56,s*4.87],[1.08,1.09,.52],oat,.09,9)
    fur.oval([11.97,12.58,s*5.13],[.71,.69,.31],0x8a503a,.18,7,'only')
    fur.oval([17.28,10.21,s*3.24],[2.36,1.98,2.01],0xf5d4ae,-.09,8,'only')
    fur.loft([[17.31,9.48,s*4.56,.05],[18.89,9.26,s*2.94,.11],
      [19.72,9.58,s*.59,.043]],bark,{ rings:6,steps:2,near:'only',grain })
    fur.loft([[14.88,14.48,s*4.55,.15],[16.09,14.64,s*4.21,.34],
      [17.32,14.51,s*3.43,.22]],oat,{ rings:7,steps:2,near:true,grain })
  }
  whiskers(fur,18.76,10.46,3.55,3.71)
  fur.finish(false,coatDetail(ctx,488,p => p.x>16.85 || p.y<3.74 ? 0 : p.x<7.21 ? .83 : .57))
  const leather = new Sculpt(ctx,head,'soft nose',true,fixed(frame,head))
  leather.loft([[5.73,-.34,0,.87,1.35],[6.54,-.27,0,1.02,1.72],
    [7.08,-.25,0,.78,1.51],[7.31,-.24,0,.38,.84]],bark,{ rings:9, steps:2 })
  leather.finish()
  const blink = eyes(ctx,frame,head,3.22,1.71,5.02,1.25)
  const stump = joint(pelvis,'tail root',-3.4,.64)
  const brush = joint(stump,'black tip',-4.18)
  const end = joint(brush,'tail tip',-4.93)
  const tail = new Chain([stump,brush],end,[1.59,1.1],[.6,.4])
  const tip = new Sculpt(ctx,frame,'black tipped tail',false,strand(frame,pelvis,[
    { bone:stump, at:V(-12), way:V(-1), soft:1.85 },
    { bone:brush, at:V(-16), way:V(-1), soft:2.76 },
  ]))
  tip.loft([[-11.36,9.06,0,1.12],[-13.14,9.06,0,1.26],[-15.62,9.06,0,1.13],
    [-16.81,9.36,0,1.07],[-17.68,9.71,0,.92],[-18.65,10.13,0,.65],[-19.13,10.41,0,.17]],
  p => mix(tawny,dark,smooth(-p.x,15.8,18.46)),{ rings:9, nearRings:12, steps:2, grain })
  tip.finish()

  const stride = prints(), shoulder = V()
  return {
    nose,length:.40,
    pose(p) {
      const stretch = p.yip, up = Math.max(stretch,p.stand)
      const walk = p.walk*(1-up), greet = p.greet*(1-up)
      const step = Math.sin(p.stride)*walk
      pelvis.position.y = 8.42+.41*step*step-.21*up+6.93*stretch
      pelvis.rotation.set(.04*step,0,1.05*up+.09*stretch)
      chest.rotation.set(0,-.1*p.yaw,.19*up-.09*greet)
      chest.position.x = 11.5+2.86*greet
      look(-p.yaw*(1-.65*stretch),p.pitch*(1-stretch)+.54*stretch-.1*greet,-.43*p.yaw*(1-stretch),-.27*up+.06*greet,p.tilt ?? 0)
      blink(p.blink)
      // The tail clears the sand as the spine rolls up over the hips.
      tail.spread(.12*step,.38-1.24*up-.24*stretch)
      for (const l of legs) {
        const ft = stride(l,p,p.stride,15,1.87)
        const walking = p.strides ? 1 : walk
        let x = l.foot.x+walking*(ft.x-l.foot.x), y = walking*ft.y+6.93*stretch
        const z = l.foot.z+walking*(ft.z-l.foot.z)
        if (l.fore) {
          placeOf(l.arm,frame,shoulder)
          const reach = smooth(up,0,.87)
          x += reach*(shoulder.x+5.38-6.04*stretch-x)
          y += reach*(shoulder.y-.8+11.34*stretch-y)
          l.plant(x,y,z+l.side*(1.16*reach+5.5*stretch),-.47*reach+2.34*stretch,ft.yaw,.68*reach,1.26*reach)
        } else l.plant(x,y,z-l.side*2.94*stretch,-.28*stretch,ft.yaw)
      }
    },
  }
}
