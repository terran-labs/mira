import * as T from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import { color, joint, mix, sides, smooth, Sculpt } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { prints } from './prints'
import { dark, eyes, grain, leg, milk, neckMotion, paw, skeleton, socket, V, whiskers } from './skeleton'
import type { DrylandBuilder, FennecPose } from './types'

export const fennecFox: DrylandBuilder<FennecPose> = (ctx,root) => {
  const dune = mix(color(0xc78a51),color(0xe1b57e),ctx.random())
  const russet = color(0x92593a), rose = color(0xd78f76)
  const frame = skeleton(root)
  const pelvis = joint(frame,'pelvis',-9.5,14.4)
  const chest = joint(pelvis,'chest',15.5)
  const base = joint(chest,'neck',2.7,.4)
  const middle = joint(base,'nape',2.9,1.9)
  const head = joint(middle,'face',3.3,2.5)
  const nose = joint(head,'nose',9.85,-1.43)
  const look = neckMotion(frame,chest,base,middle,head)
  const legs = [false,true].flatMap(front => sides.map(s =>
    leg(frame,front ? chest : pelvis,front,s,V(front ? 2.3 : 0,0,s*3),
      V(front ? 8.9 : -10,0,s*3.15),front ? 7.1 : 7.6,front ? 7.8 : 8.1,2.38)))
  const sockets = legs.map(l => socket(l,l.fore ? 7.3 : -8.6,10.7,3.3,l.fore ? 3.25 : 4.25,2.46))
  const back = strand(frame,pelvis,[
    { bone:chest, at:V(-.8,14), way:V(1), soft:7.2 },
    { bone:base, at:V(9.9,15.7), way:V(1,.3), soft:3.6 },
    { bone:head, at:V(13.1,18.7), way:V(1,.2), soft:2.9 },
  ])
  const fur = new Sculpt(ctx,frame,'mantle',false,back)
  // The brisket dips below the belly. Carry the light ruff into the
  // cheeks, with the darker line from the inner eye towards the nose.
  fur.loft([[-15.7,14.6,0,1,1.2],[-14,14.7,0,4.65,4.2],[-10,14.6,0,6.1,5.5],
    [-5,14.9,0,5.44,4.61],[.3,15.4,0,5.02,4.16],[4,15,0,5.98,4.78],
    [7.6,14.8,0,6.72,5.2],[9.9,15.9,0,5.97,4.85],[11.7,18.1,0,5.44,4.98],
    [14.6,19.1,0,5.62,5.76],[17.4,19.2,0,4.92,5.34],[19.1,18.8,0,3.79,4.05],
    [20.3,18.1,0,2.45,3.04],[22.2,17.6,0,1.73,2.29],[23.85,17.65,0,.89,1.18]],
  (p,h,f) => {
    const cheek = smooth(p.x,10,17)
    const cream = smooth(-h+.42*cheek,.04,.65)
    const line = smooth(p.x,18.5,20)*(1-smooth(p.x,21.3,22.7))*smooth(Math.abs(f),.64,.98)
    return mix(mix(mix(dune,russet,.19*smooth(h,.36,.99)),milk,cream),russet,.68*line)
  },{ sockets, fixedUp:[0,1,0], rings:11, nearRings:20, steps:2, grain })
  legs.forEach((l,i) => paw(fur,back,l,sockets[i],l.fore ? 2.7 : 3.48,3.45,dune,milk))
  fur.over(fixed(frame,head))
  for (const s of sides) {
    fur.loft([[17.8,17.1,s*3.33,.46],[16.2,17.6,s*4.84,1.18,.78],
      [14.3,17.8,s*5.4,.93,.76],[12.3,17.3,s*5.99,.08]],milk,
    { rings:7, steps:2, near:'only', grain })
    fur.loft([[18.2,21.4,s*4.18,.16],[19,21.12,s*3.26,.41],
      [19.69,20.67,s*2.29,.07]],milk,{ rings:6, steps:2, near:'only', grain })
  }
  whiskers(fur,21.4,17.43,2,4.9)
  fur.finish()
  const muzzle = new Sculpt(ctx,head,'nose leather',true,fixed(frame,head))
  muzzle.loft([[8.1,-1.36,0,.53,.8],[8.9,-1.21,0,.92,1.37],[9.65,-1.28,0,.61,1.02],
    [9.85,-1.43,0,.17,.54]],dark,{ rings:9, steps:2, near:true })
  muzzle.finish()
  const blink = eyes(ctx,frame,head,4.02,.66,3.64,1.21)
  const ears = sides.map(s => {
    const ear = joint(head,s<0 ? 'left ear' : 'right ear',-1.15,3.05,s*3.1)
    const cup = new Sculpt(ctx,ear,'pinna',false,strand(frame,head,[
      { bone:ear, at:V(13.75,23,s*3.1), way:V(0,1,s*.36), soft:2.9 },
    ]))
    // Leave a raised, pale rim around one concave skin. The rear surface
    // stays convex and the tip stays at full height in the distant mesh.
    cup.loft([[0,-1.4,0,1.16,1.78],[-.3,1.1,0,1.87,3.21],[-.68,4.44,0,1.92,4.07],
      [-.66,7.1,0,1.59,3.75],[-.24,9.86,0,1.13,2.84],[.21,12.1,0,.64,1.48],
      [.48,13.23,0,.12,.28]], (p,h,_,u) => {
      const inside = smooth(h,.05,.93)*smooth(u,.01,.29)*(1-smooth(u,.74,.99))
      p.x -= 1.93*inside*inside
      const edge = mix(dune,russet,.62*smooth(u,.8,1))
      return mix(edge,mix(milk,rose,inside),smooth(h,-.19,.35)*(1-smooth(u,.85,1)))
    },{ rings:10, nearRings:16, steps:2, fixedUp:[1,0,0], grain })
    cup.finish()
    return ear
  })

  const rootBrush = joint(pelvis,'brush 0',-4.1,.55)
  const midBrush = joint(rootBrush,'brush 1',-9.6)
  const tip = joint(midBrush,'brush 2',-9.6)
  const end = joint(tip,'tail tip',-10.4)
  const tail = new Chain([rootBrush,midBrush,tip],end,[1.65,1.91,1.24],tailShares)
  const brush = new Sculpt(ctx,frame,'brush',false,strand(frame,pelvis,
    [rootBrush,midBrush,tip].map((bone,i) => ({ bone,at:V(-13.6-9.6*i,14.95),way:V(-1),soft:i ? 6.6 : 3.1 }))))
  brush.loft([[-12,14.95,0,1],[-15,14.95,0,2.14],[-19,14.95,0,2.9],[-23,14.95,0,3.68],
    [-28,14.95,0,4.07],[-33,14.95,0,4.12],[-37,14.95,0,3.76],[-40.4,14.95,0,2.47],[-43.2,14.95,0,.22]],
  (p,h) => mix(mix(dune,milk,.54*smooth(h,.03,.84)),dark,smooth(-p.x,35.5,40.6)),
  { rings:10, nearRings:14, steps:2, grain, direction:1 })
  brush.finish()

  const stride = prints()
  const muzzleAt = V(), brushAt = V(), parent = new T.Quaternion(), curl = new T.Quaternion(), backwards = V(-1)
  return {
    nose, length:.68,
    pose(p) {
      const c = p.curl, up = 1-c, sit = p.sit*up, dig = p.dig*up, jump = p.spring ?? 0
      const pace = p.trot*up*(1-jump), beat = Math.sin(p.stride)
      const lift = .58*pace*beat*beat
      pelvis.position.set(-9.5-c,14.4+lift-5.65*sit-6.94*c+.54*dig,0)
      pelvis.rotation.set(.025*pace*beat,0,.31*sit-.11*dig)
      chest.rotation.set(0,-.11*p.yaw*up-.13*c,.08*sit-.16*dig+.026*pace*beat)
      look(-p.yaw*up-2.86*c,p.pitch*up-.49*dig+.07*c,-.45*p.yaw*up-1.44*c,
        -.65*dig-.41*sit-.36*c+.03*beat*pace,.045*(p.earRight-p.earLeft)*up)
      blink(p.blink)
      ears.forEach((ear,i) => {
        const s = sides[i], sound = i ? p.earRight : p.earLeft
        ear.rotation.set(s*(.33+.38*c+.085*sound*up),-.76*sound*up-s*.19,
          .11+.56*c+.064*pace*Math.sin(p.stride-.54-i*.23),'YZX')
      })
      for (const l of legs) {
        const ft = stride(l,p,p.stride,27,2.75)
        const walk = p.strides ? 1 : pace
        const stroke = l.fore ? dig : 0
        const scoop = Math.max(0,l.side*Math.cos(p.stride))
        l.plant(l.foot.x+walk*(ft.x-l.foot.x)+stroke*(3.65+4.7*l.side*beat)
          +(l.fore ? 1.8 : 3.8)*sit+(l.fore ? -1.7 : 3.8)*c+(l.fore ? 3 : -3)*jump,
          walk*ft.y+stroke*3.64*scoop+3.6*jump, l.foot.z+walk*(ft.z-l.foot.z),
        -.32*stroke*scoop-.28*jump,ft.yaw)
      }
      // In a curl, the last length turns towards the actual nose, so
      // settling the shoulders cannot leave daylight under the chin.
      tail.trail(p.stride,.63,(t,a) => {
        const i = Math.round((p.stride-t)/.63)
        a.y = (.24+.29*pace*Math.sin(t))*up+c*[1.26,1.64,0][i]/tailShares[i]
        a.z = (.42-.28*sit-.29*jump+.062*pace*Math.cos(t))*up
      })
      if (c) {
        placeOf(nose,frame,muzzleAt)
        placeOf(tip,frame,brushAt)
        placeOf(midBrush,frame,atParent,parent)
        curl.setFromUnitVectors(backwards,muzzleAt.sub(brushAt).normalize()).premultiply(parent.invert())
        tip.quaternion.slerp(curl,c)
      }
    },
  }
}

const tailShares = [.41,.34,.25]
const atParent = V()
