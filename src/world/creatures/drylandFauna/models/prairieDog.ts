import type { Vector3 } from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import { paintedEyes } from '../../worldFauna/paintedEyes'
import { color, joint, mix, sides, smooth, Sculpt } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { coatDetail } from './coat'
import { prints } from './prints'
import { dark, grain, leg, milk, neckMotion, paw, skeleton, socket, V } from './skeleton'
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
  const nose = joint(head,'nose',7.98,.03)
  const look = neckMotion(frame,chest,base,middle,head)
  const legs = [false,true].flatMap(front => sides.map(s =>
    leg(frame,front ? chest : pelvis,front,s,V(front ? 4.12 : .6,.3,s*(front ? 4.4 : 4.91)),
      V(front ? 8.76 : -9.3,0,s*(front ? 4.43 : 4.93)),front ? 5.55 : 4.2,front ? 5.43 : 4.74,2.27)))
  const holes = legs.map(l => socket(l,l.fore ? 5.78 : -6.5,l.fore ? 5.17 : 4.67,
    l.fore ? 4.35 : 5.42,l.fore ? 3.21 : 4.46,l.fore ? 2.67 : 3.43))
  const back = strand(frame,pelvis,[
    { bone:chest, at:V(.58,9), way:V(1), soft:8.6 },
    { bone:base, at:V(8.32,10.7), way:V(1,.31), soft:4.15 },
    { bone:head, at:V(11.8,11.92), way:V(1,.37), soft:3.22 },
  ])
  // Paint in the resting animal's coordinates. The leg and belly share
  // a colour wherever they meet, even with the hands up at the chest.
  function coatAt(p: Vector3) {
    const cheek = smooth(p.x,12.41,18.8)
    const throat = smooth(p.x,5,11)
    const h = (p.y-9-2.18*throat)/(7.42-2.24*throat)
    const bib = smooth(-h+.24*throat+.13*cheek,-.26,.57)
    const saddle = smooth(h,.04,.75)*(1-throat)
    const fleck = Math.sin(p.x*3.29+p.z*1.83)*Math.cos(p.y*4.19-p.z*2.21)
    const saddleColor = mix(tawny,bark,(.21+.22*fleck)*saddle)
    const coat = mix(saddleColor,oat,Math.max(0,-fleck)*.14*saddle)
    const brow = smooth(p.y,13.2,14.6)*(1-smooth(p.y,14.6,16.9))
      *smooth(p.x,13.1,15.1)*(1-smooth(p.x,16.9,18.3))
    return mix(mix(coat,oat,.42*brow),mix(oat,milk,.54+.44*throat),bib)
  }
  const fur = new Sculpt(ctx,frame,'barrel and cheeks',false,back)
  // On the phone trade a row between sections for more points around
  // each cheek and socket. The lip follows the same rows as the face.
  const steps = ctx.mobile ? 4 : 3
  fur.loft([[-15.12,8.22,0,1.36],[-13.57,8.74,0,5.28,5.42],[-10.84,9.16,0,7.19,7.54],
    [-7.21,9.17,0,7.97,8.2],[-2.17,8.93,0,7.28,7.43],[2.36,8.62,0,6.16,6.32],
    [5.44,9.01,0,6.12,5.94],[8.25,9.52,0,4.43,4.37],[9.94,10.57,0,3.7,3.94],
    [12.56,11.32,0,5.51,5.34],[15.36,11.31,0,5.47,5.83],[16.68,11.16,0,5.03,5.65],
    [17.79,10.91,0,4.18,5.32],[18.73,10.74,0,3.13,4.63],[19.54,10.72,0,2.19,3.47],
    [20.18,10.76,0,1.38,2.12],[20.47,10.87,0,.56,.71]],
  coatAt,{ sockets:holes, fixedUp:[0,1,0], rings:13, nearRings:ctx.mobile ? 29 : 18, steps, grain })
  for (const [i,l] of legs.entries()) {
    const reach = l.fore ? 3.59 : 4.85
    // The elbow and knee sit inside the low barrel. Start on its surface
    // and turn out with the flank before the skin narrows to the wrist.
    const s = l.side
    const upper = l.fore
      ? [[5.46,4.88,s*4.34,2.89,2.08],[4.81,4.26,s*4.67,2.48,1.93],[4.68,3.71,s*4.65,2.14,1.61]]
      : [[-6.57,4.98,s*5.51,3.99,3.06],[-6.35,4.39,s*5.85,3.55,2.46],[-6.47,3.82,s*5.79,2.91,2.1]]
    paw(fur,back,l,holes[i],l.fore ? 3.04 : 4.26,reach,coatAt,oat,false,1.23,upper)
    if (l.fore) joint(l.paw,'fingertips',reach,.54)
    fur.over(fixed(frame,l.paw))
    const { x,z } = l.foot
    const digits = l.fore ? [-1.5,-.5,.5,1.5] : [-1,0,1]
    for (const k of digits) {
      const toe = x+reach-.23*Math.abs(k)
      const digit = l.fore ? [[toe-1.34,.81,z+.55*k,.46],[toe+.21,.58,z+.78*k,.38],
        [toe+.83,.42,z+.91*k,.28],[toe+1.25,.28,z+.98*k,.16],[toe+1.62,.09,z+1.04*k,.05]]
        : [[toe-1.62,.65,z+.54*k,.52],[toe-.41,.55,z+.78*k,.49],
        [toe+.23,.37,z+.91*k,.25],[toe+.54,.09,z+1.01*k,.07]]
      fur.loft(digit,(_,__,___,u) => mix(oat,bark,smooth(u,.54,.92)),
        { rings:5,steps:1,near:'only',grain })
    }
  }
  fur.over(fixed(frame,head))
  for (const s of sides) {
    // Five or more slices allow the distant profile to skip alternate rings.
    fur.oval([11.94,12.62,s*4.7],[1.17,.72,.56],mix(tawny,oat,.32),.14,ctx.mobile ? 11 : 9)
    fur.oval([11.97,12.53,s*5.19],[.64,.135,.11],mix(tawny,bark,.52),.16,7,'only')
    fur.loft([[17.79,9.46,s*4.95,.036],[18.73,8.98,s*3.81,.085],
      [19.54,9.32,s*2.62,.082],[20.18,9.87,s*1.59,.073],[20.38,10.02,0,.062]],
    mix(bark,tawny,.41),{ rings:5,steps,near:'only',grain })
    for (const i of [-1,1]) {
      fur.loft([[19.23,10.48+.31*i,s*3.84,.032],[19.42,10.53+.58*i,s*5.42,.026],
        [19.09+.36*i,10.18+1.17*i,s*(7.86+.34*i),.008]],
      mix(oat,bark,.57),{ rings:5,steps:1,near:'only',grain })
    }
  }
  fur.loft([[20.38,10.02,0,.066],[20.49,10.41,0,.079],[20.51,10.84,0,.083]],
    mix(bark,tawny,.31),{ rings:5,steps:1,near:'only',grain })
  fur.finish(false,coatDetail(ctx,362,p => p.x>16.85 || p.y<3.74 ? 0 : p.x<7.21 ? .83 : .57))
  const leather = new Sculpt(ctx,head,'soft nose',true,fixed(frame,head))
  leather.loft([[6.87,.06,0,.66,1.28],[7.37,.07,0,.89,1.61],
    [7.8,.05,0,.62,1.15],[7.98,.03,0,.16,.4]],bark,{ rings:9, steps:2 })
  leather.finish()
  // Spend the cornea's sections around the visible rim. The catchlight
  // is a small round cap on the same axis, tucked into the upper third.
  const lids = joint(head,'eyes',3.22,1.71)
  const glass = new Sculpt(ctx,lids,'corneas',true,fixed(frame,lids))
  const iris = color(0x653925)
  for (const s of sides) {
    const lens = (depth: number, radius: number, up = 0, across = 0) =>
      [.61*depth+.792*across,up,s*(5.02+.792*depth-.61*across),radius]
    glass.loft([lens(-.8,.59),lens(-.39,1.15),lens(-.09,1.25),lens(.16,1.19),
      lens(.36,1),lens(.5,.65),lens(.57,.11)],
    (_,h,__,u) => mix(dark,iris,smooth(u,.19,.41)*(1-smooth(u,.67,.82))*(.87-.12*h)),
    { rings:10,nearRings:ctx.mobile ? 24 : 22,steps:1,fixedUp:[0,1,0] })
    glass.loft([lens(.45,.137,.36,.2),lens(.57,.163,.36,.2),lens(.63,.07,.36,.2)],
      0xfff7e5,{ rings:12,nearRings:ctx.mobile ? 17 : 12,steps:1,fixedUp:[0,1,0],near:'only' })
  }
  glass.finish(false,paintedEyes(5.02,1.21,.42,.51,mix(dark,iris,.47),tawny))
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
  p => mix(tawny,dark,smooth(-p.x,15.8,18.46)),{ rings:9, steps:2, grain })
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
      lids.scale.y = 1-.958*p.blink
      // The tail clears the sand as the spine rolls up over the hips.
      tail.spread(.12*step,.38-1.24*up-.24*stretch)
      for (const l of legs) {
        const ft = stride(l,p,p.stride,15,1.87)
        const walking = p.strides ? 1 : walk
        let x = l.foot.x+walking*(ft.x-l.foot.x)
        const z = l.foot.z+walking*(ft.z-l.foot.z)
        // Ending a stride takes away the lift. The slope under each pad stays.
        const sx = p.slopeX ?? 0, sz = p.slopeZ ?? 0
        let y = x*sx+z*sz+walking*ft.lift+6.93*stretch
        const pitch = Math.atan(sx*Math.cos(ft.yaw)-sz*Math.sin(ft.yaw))
        if (l.fore) {
          placeOf(l.arm,frame,shoulder)
          const reach = smooth(up,0,.87)
          x += reach*(shoulder.x+5.38-6.04*stretch-x)
          y += reach*(shoulder.y-.8+11.34*stretch-y)
          l.plant(x,y,z+l.side*(1.16*reach+5.5*stretch),pitch*(1-reach)-.47*reach+2.34*stretch,ft.yaw,.68*reach,1.26*reach)
        } else l.plant(x,y,z-l.side*2.94*stretch,pitch*(1-stretch)-.28*stretch,ft.yaw)
      }
    },
  }
}
