import { Chain, placeOf } from '../../chain'
import { color, joint, mix, sides, smooth, Sculpt } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { prints } from './prints'
import { dark, eyes, grain, leg, milk, neckMotion, paw, skeleton, socket, trimSockets, V, whiskers } from './skeleton'
import type { DrylandBuilder, PrairieDogPose } from './types'

export const prairieDog: DrylandBuilder<PrairieDogPose> = (ctx,root) => {
  const tawny = mix(color(0x9b613b),color(0xc78a51),ctx.random())
  const oat = color(0xe7c193), bark = color(0x543635)
  const frame = skeleton(root)
  const pelvis = joint(frame,'pelvis',-8.3,9.37)
  const chest = joint(pelvis,'barrel',11.5)
  const base = joint(chest,'neck',4.1,.63)
  const middle = joint(base,'nape',2.58,1.04)
  const head = joint(middle,'face',3,1.23)
  const nose = joint(head,'nose',8.87,-.45)
  const look = neckMotion(frame,chest,base,middle,head)
  const legs = [false,true].flatMap(front => sides.map(s =>
    leg(frame,front ? chest : pelvis,front,s,V(front ? 4.12 : .6,.3,s*(front ? 4.11 : 4.47)),
      V(front ? 8.76 : -9.3,0,s*(front ? 4.12 : 4.6)),front ? 6.07 : 4.65,front ? 5.85 : 5.16,2.18)))
  const holes = legs.map(l => socket(l,l.fore ? 6.96 : -6.5,l.fore ? 5.17 : 4.15,
    l.fore ? 4.06 : 4.61,l.fore ? 2.8 : 4.03,l.fore ? 2.26 : 2.66))
  const back = strand(frame,pelvis,[
    { bone:chest, at:V(.58,9), way:V(1), soft:8.6 },
    { bone:base, at:V(8.32,10.7), way:V(1,.31), soft:4.15 },
    { bone:head, at:V(11.8,11.92), way:V(1,.37), soft:3.22 },
  ])
  const fur = new Sculpt(ctx,frame,'barrel and cheeks',false,back)
  fur.loft([[-13.9,9.31,0,1.12],[-12.69,9.51,0,4.67,4.79],[-10.32,9.61,0,6.58,6.85],
    [-6.25,9.74,0,7.41,7.52],[-1.12,9.33,0,7.16,6.75],[2.72,9.3,0,6.51,6.14],
    [5.94,9.62,0,6.19,5.64],[8.36,10.44,0,5.48,5.19],[10.73,11.58,0,5.16,5.03],
    [13.4,12.18,0,5.31,5.44],[15.92,12.18,0,4.92,4.93],[17.76,11.88,0,3.91,4.32],
    [19.55,11.42,0,2.66,3.38],[20.62,11.36,0,2.19,2.53],[21.46,11.53,0,1.24,1.61]],
  (p,h,f) => {
    const cheek = smooth(p.x,12.41,18.8)
    const tips = .12+.103*Math.sin(p.x*.92+f*12)*Math.cos(f*24)
    return mix(mix(tawny,bark,tips),mix(oat,milk,cheek),smooth(-h+cheek*.35,.04,.61))
  },{ sockets:holes, fixedUp:[0,1,0], rings:11, nearRings:21, steps:2, grain })
  for (const [i,l] of legs.entries()) {
    const reach = l.fore ? 3.59 : 4.85
    paw(fur,back,l,holes[i],l.fore ? 2.29 : 3.54,reach,tawny,oat)
    if (l.fore) joint(l.paw,'fingertips',reach,.54)
    fur.over(fixed(frame,l.paw))
    const { x,z } = l.foot
    for (const k of [-1,0,1]) {
      const toe = x+reach-.23*Math.abs(k)
      fur.loft([[toe-1.62,.65,z+.54*k,.43],[toe-.41,.55,z+.78*k,.45],
        [toe+.21,.37,z+.91*k,.22]],oat,{ rings:5,steps:2,near:'only',grain })
    }
  }
  fur.over(fixed(frame,head))
  for (const s of sides) {
    fur.oval([11.68,13.64,s*4.86],[1.22,1.51,.84],oat,.09,9)
    fur.oval([11.94,13.51,s*5.33],[.92,.93,.44],0x8a503a,.18,7,'only')
    fur.oval([19.09,10.91,s*1.84],[2.03,1.5,1.64],0xf5d4ae,-.09,8,'only')
    fur.loft([[17.68,10.18,s*3.14,.05],[19.36,9.89,s*2.43,.11],
      [20.71,10.43,s*.59,.043]],bark,{ rings:6,steps:2,near:'only',grain })
    fur.loft([[15.23,14.4,s*4.29,.15],[16.5,14.58,s*3.84,.49],
      [17.78,14.37,s*3.01,.22]],oat,{ rings:7,steps:2,near:true,grain })
  }
  whiskers(fur,19.48,11.02,2.84,3.71)
  fur.finish(false,trimSockets)
  const leather = new Sculpt(ctx,head,'soft nose',true,fixed(frame,head))
  leather.loft([[7.14,-.56,0,.77,1.24],[7.99,-.48,0,.94,1.65],
    [8.61,-.42,0,.77,1.38],[8.87,-.45,0,.37,.7]],bark,{ rings:9, steps:2 })
  leather.finish()
  const blink = eyes(ctx,frame,head,3.39,1.12,4.61,1.08)
  const stump = joint(pelvis,'tail root',-3.4,.64)
  const brush = joint(stump,'black tip',-4.18)
  const end = joint(brush,'tail tip',-4.93)
  const tail = new Chain([stump,brush],end,[1.59,1.1],[.6,.4])
  const tip = new Sculpt(ctx,frame,'black tipped tail',false,strand(frame,pelvis,[
    { bone:stump, at:V(-12), way:V(-1), soft:1.85 },
    { bone:brush, at:V(-16), way:V(-1), soft:2.76 },
  ]))
  tip.loft([[-11.36,10.01,0,1.12],[-13.14,10.01,0,1.6],[-15.62,10.01,0,1.69],
    [-17.42,10.31,0,1.59],[-18.65,10.72,0,1.41],[-20,11.1,0,1.09],[-20.81,11.4,0,.23]],
  p => mix(tawny,dark,smooth(-p.x,15.8,18.46)),{ rings:9, nearRings:12, steps:2, grain })
  tip.finish()

  const stride = prints(), shoulder = V()
  return {
    nose,length:.43,
    pose(p) {
      const stretch = p.yip, up = Math.max(stretch,p.stand)
      const walk = p.walk*(1-up), greet = p.greet*(1-up)
      const step = Math.sin(p.stride)*walk
      pelvis.position.y = 9.37+.41*step*step-.82*up+6.93*stretch
      pelvis.rotation.set(.04*step,0,1.05*up+.09*stretch)
      chest.rotation.set(0,-.1*p.yaw,.19*up-.09*greet)
      chest.position.x = 11.5+1.83*greet
      look(-p.yaw,p.pitch+.55*stretch-.12*greet,-.43*p.yaw,-.27*up+.06*greet)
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
          x += reach*(shoulder.x+5.38-6.52*stretch-x)
          y += reach*(shoulder.y-.8+12.21*stretch-y)
          l.plant(x,y,z+l.side*(1.16*reach+3.15*stretch),-.47*reach+2.34*stretch,ft.yaw,.68*reach,1.26*reach)
        } else l.plant(x,y,z,-.28*stretch,ft.yaw)
      }
    },
  }
}
