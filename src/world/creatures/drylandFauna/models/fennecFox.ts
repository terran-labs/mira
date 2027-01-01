import * as T from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import { color, joint, mix, sides, smooth, Sculpt } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { prints } from './prints'
import { dark, eyes, grain, leg, milk, neckMotion, onSand, paw, skeleton, socket, V, whiskers } from './skeleton'
import { coatDetail } from './coat'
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
      V(front ? 8.9 : -10,0,s*3.15),front ? 6.03 : 6.46,front ? 8.22 : 8.29,2.38)))
  const sockets = legs.map(l => socket(l,l.fore ? 7.3 : -8.6,10.7,3.3,l.fore ? 3.25 : 4.25,2.46))
  const back = strand(frame,pelvis,[
    { bone:chest, at:V(-.8,14), way:V(1), soft:7.2 },
    { bone:base, at:V(9.9,15.7), way:V(1,.3), soft:3.6 },
    { bone:head, at:V(13.1,18.7), way:V(1,.2), soft:2.9 },
  ])
  const rootBrush = joint(pelvis,'brush 0',-4.1,2.96)
  const midBrush = joint(rootBrush,'brush 1',-9.6)
  const tip = joint(midBrush,'brush 2',-9.6)
  const end = joint(tip,'tail tip',-10.4)
  const tail = new Chain([rootBrush,midBrush,tip],end,[1.65,1.91,1.24],tailShares)
  const mantle = strand(frame,back,[rootBrush,midBrush,tip].map((bone,i) => ({
    bone,at:V(-13.6-9.6*i,17.36),way:V(-1),soft:i ? 6.6 : 3.1,
  })))
  const fur = new Sculpt(ctx,frame,'mantle',false,mantle)
  // The brisket dips below the belly. Carry the light ruff into the
  // cheeks, with the darker line from the inner eye towards the nose.
  fur.loft([[-43.2,17.36,0,.22],[-40.4,17.36,0,2.47],[-37,17.36,0,3.76],
    [-33,17.36,0,4.12],[-28,17.36,0,3.89],[-23,17.36,0,2.99],
    [-18.4,17.36,0,1.97],[-16,17.07,0,1.92,2.24],[-14,15.94,0,3.84,4.1],[-10,14.6,0,6.1,5.5],
    [-5,14.9,0,5.44,4.61],[.3,15.4,0,5.02,4.16],[4,15,0,5.98,4.78],
    [7.6,14.8,0,6.72,5.2],[9.9,15.9,0,5.97,4.85],[11.7,18.1,0,5.44,4.98],
    [14.6,19.1,0,5.62,5.76],[17.4,19.2,0,4.92,5.34],[19.1,18.8,0,3.79,4.05],
    [20.3,18.1,0,2.45,3.04],[22.2,17.6,0,1.73,2.29],[23.85,17.65,0,.89,1.18]],
  (p,h,f) => {
    const cheek = smooth(p.x,10,17)
    const cream = smooth(-h+.42*cheek,.04,.65)+.29*(1-cheek)*smooth(-h,-.91,.15)
    const line = smooth(p.x,18.5,20)*(1-smooth(p.x,21.3,22.7))*smooth(Math.abs(f),.64,.98)
    const stripe = .32*smooth(h,.81,.99)*(1-cheek)
    const tuft = mix(mix(dune,russet,stripe),milk,cream)
    const spot = (1-smooth(Math.abs(p.x+18.4),.36,2.82))*smooth(h,.25,.93)
    return mix(mix(tuft,russet,.68*line),dark,smooth(-p.x,35.5,40.6)+.74*spot)
  },{ sockets, fixedUp:[0,1,0], rings:11, nearRings:15, steps:2, grain })
  legs.forEach((l,i) => paw(fur,back,l,sockets[i],l.fore ? 2.49 : 3.19,3.45,dune,milk,true))
  fur.over(fixed(frame,head))
  for (const s of sides) {
    fur.loft([[18.2,20.84,s*4.18,.13],[19,21.29,s*3.26,.32],
      [19.69,21.24,s*2.29,.08]],milk,{ rings:6, steps:2, near:'only', grain })
  }
  whiskers(fur,21.4,17.43,2,4.9,true)
  const restDrop = 7.32
  fur.finish(false,coatDetail(ctx,950,p => {
    if (p.x < -38) return 2.8
    if (p.x < -14) return 1.87
    if (p.y<4 || p.x>17.98 || p.y>20.2) return 0
    if (p.x>11 && Math.abs(p.z)>3.3) return 2.31
    return p.y<7 ? .58 : p.y<16 ? 1.67 : .7
  },(p,d) => {
    // Lay the brisket hairs back along the sand where the chest rests.
    // Keep the long fringe at either side and the same roots for every pose.
    if (p.x>2 && p.x<11 && p.y>restDrop && Math.abs(p.z)<2.8) {
      d.y = Math.max(d.y,restDrop-p.y)
    }
  }))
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

  const stride = prints()
  const target = new T.Quaternion(), angles = new T.Euler()
  const muzzleAt = V(), brushAt = V(), parent = new T.Quaternion(), curl = new T.Quaternion()
  return {
    nose, length:.68,
    pose(p) {
      onSand(frame,p)
      const c = smooth(p.curl,.28,1), rest = Math.max(smooth(p.curl,0,.68),p.recline ?? 0), up = 1-c
      const front = p.frontStretch ?? 0, back = p.backStretch ?? 0
      // As the coat comes to rest on the sand it takes over from the
      // haunches. Do not add the sitting drop to the sleeping one.
      const sit = p.sit*(1-rest), dig = p.dig*up, jump = p.spring ?? 0
      const pace = p.trot*up*(1-jump), beat = Math.sin(p.stride)
      const gather = p.gather ?? 0, push = p.push ?? 0, land = p.land ?? 0
      const tuck = jump*(1-push)*(1-land)
      const lift = .48*pace*beat*beat - 4.04*gather - 1.16*land + 2.45*front - .96*back
      pelvis.position.set(-9.5-rest+2.1*gather,14.4+lift-5.65*sit-restDrop*rest+.54*dig,0)
      pelvis.rotation.set(.025*pace*beat,0,.31*sit-.11*dig+.2*gather+.24*push-.21*land+.12*tuck-.14*front+.09*back)
      chest.rotation.set(0,-.11*p.yaw*up-.13*c,.08*sit-.21*dig+.026*pace*beat-.36*tuck-.21*gather+.14*land)
      look(-p.yaw*up-2.86*c,p.pitch*up-.57*dig+.07*c-.19*front+.11*back,-.45*p.yaw*up-1.44*c,
        -.8*dig-.41*sit-.36*c+.03*beat*pace-.19*front,.045*(p.earRight-p.earLeft)*up)
      blink(p.blink)
      ears.forEach((ear,i) => {
        const s = sides[i], sound = i ? p.earRight : p.earLeft
        ear.rotation.set(s*(.27+.06*c+.055*sound),-.76*sound-s*.19,
          .07+.09*c+.32*gather+.28*push+.064*pace*Math.sin(p.stride-.54-i*.23),'YZX')
      })
      for (const l of legs) {
        const ft = stride(l,p,p.stride,27,2.75)
        const walk = p.strides ? 1 : pace
        const stroke = l.fore ? dig : 0
        const scoop = Math.max(0,l.side*Math.cos(p.stride))
        l.plant(l.foot.x+walk*(ft.x-l.foot.x)+stroke*(4.45+6.24*l.side*beat)
          +(l.fore ? 1.8 : 3.8)*sit+(l.fore ? 2.39 : -2.15)*rest
          +(l.fore ? 8*push-5*tuck+5*land+6.42*front : -8*push+4*tuck+7*land-5.18*back),
          walk*ft.lift+stroke*5.19*scoop+(l.fore ? 6*push+8*tuck : 2*push+5*tuck+5*jump*land),
          l.foot.z+walk*(ft.z-l.foot.z)-l.side*1.46*rest,-.55*stroke*scoop-(l.fore ? .92 : .54)*tuck-.32*push,ft.yaw)
      }
      tail.trail(p.stride,.63,(t,a) => {
        a.y = .24+.29*pace*Math.sin(t)
        a.z = .46-.37*jump-.11*rest+.062*pace*Math.cos(t)
      })
      rootBrush.rotation.z -= pelvis.rotation.z
      const folded = Math.max(c,p.recline ?? 0)
      if (sit || folded) {
        // Each section has a ground-relative direction. Undo the parent
        // turn so the brush can lie flat even as the pelvis tips back.
        parent.copy(pelvis.quaternion)
        const amount = sit+folded, sleep = folded/amount
        for (let i=0;i<3;i++) {
          let yaw = i===0 ? 1.39-.13*sleep : i===1 ? 2.91 : 3.36+.16*(p.flick ?? 0)
          let pitch = (1-sleep)*(i===0 ? .45 : i===1 ? .065 : -.03)
          if (i===2 && c) {
            // In a curl, the last length turns towards the actual nose, so
            // settling the shoulders cannot leave daylight under the chin.
            // It lies almost back to front there. The shortest turn would go
            // over one flank or the other, so go round by the heading.
            placeOf(nose,frame,muzzleAt)
            placeOf(tip,frame,brushAt)
            muzzleAt.sub(brushAt).normalize()
            const round = Math.atan2(muzzleAt.z,-muzzleAt.x)
            yaw += c*((round<0 ? round+2*Math.PI : round)-yaw)
            pitch += c*(-Math.asin(muzzleAt.y)-pitch)
          }
          target.setFromEuler(angles.set(0,yaw,pitch,'YXZ'))
          const relative = curl.copy(parent).invert().multiply(target)
          tail.joints[i].quaternion.slerp(relative,amount)
          parent.copy(target)
        }
      }
    },
  }
}

const tailShares = [.41,.34,.25]
