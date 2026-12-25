import * as T from 'three/webgpu'
import { coatDetail } from './coat'
import { Chain, placeOf } from '../../chain'
import { color, joint, mix, sides, smooth, Sculpt } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { dark, eyes, grain, leg, limbSkin, milk, neckMotion, onSand, skeleton, socket, V, whiskers } from './skeleton'
import type { DrylandBuilder, JerboaPose } from './types'

export const jerboa: DrylandBuilder<JerboaPose> = (ctx,root) => {
  const buff = mix(color(0xae7544),color(0xd6a567),ctx.random())
  const pink = color(0xe2a17e)
  const frame = skeleton(root)
  const pelvis = joint(frame,'rump',0,6.1)
  const chest = joint(pelvis,'ribs',1.5,1.65)
  const base = joint(chest,'neck',.25,.28)
  const middle = joint(base,'nape',.45,.51)
  const head = joint(middle,'cheeks',.8,.71)
  const nose = joint(head,'nose',3.92,-.51)
  const look = neckMotion(frame,chest,base,middle,head)
  const heels = sides.map(s => leg(frame,pelvis,false,s,V(-.86,-.39,s*1.74),V(-2.66,0,s*1.84),3.66,5.4,1.04))
  const hands = sides.map(s => leg(frame,chest,true,s,V(.83,-.33,s*1.61),V(4.24,5.1,s*1.36),2,2.29,.52))
  const sockets = [...heels.map(l => ({ at:V(-.51,4.61,l.side*2.42),way:V(.1,-.69,l.side*.76),along:2.28,across:1.25 })),
    ...hands.map(l => socket(l,2.19,5.66,1.73,.81,.65))]
  const back = strand(frame,pelvis,[
    { bone:chest, at:V(.32,6.54), way:V(1,1), soft:2.4 },
    { bone:base, at:V(1.83,8.1), way:V(1,.8), soft:1.44 },
    { bone:head, at:V(2.52,8.8), way:V(1,.6), soft:1.23 },
  ])
  const coat = new Sculpt(ctx,frame,'sand and ivory',false,back)
  // Carry the flank colour over the top of the bent thigh. The cream
  // underside turns under the hip before it meets the shin.
  const flank = (p: T.Vector3) => smooth(Math.abs(p.z),1.26,2.86)
    *smooth(p.x,-3.53,-1.72)*(1-smooth(p.x,1.52,3.24))*smooth(p.y,2.64,4.87)
  coat.loft([[-4,4.43,0,.39],[-3.52,4.66,0,1.87,2.03],[-2.62,5.07,0,2.72,2.77],
    [-1.2,5.67,0,3.31,3.06],[.18,6.37,0,3.37,2.98],[1.19,7.14,0,3.08,2.58],
    [1.98,8.06,0,2.98,2.46],[2.61,8.98,0,2.58,2.65],[3.52,9.22,0,2.48,2.73],
    [4.45,9.16,0,2.15,2.32],[5.32,8.91,0,1.61,1.91],[6.09,8.73,0,1.07,1.29],[6.72,8.76,0,.34,.49]],
  (p,h) => mix(buff,milk,smooth(-h+.14*smooth(p.x,1,4),-.13,.36)*(1-.88*flank(p))),
  { sockets,rings:11,nearRings:17,steps:2,fixedUp:[0,1,0],grain:.053 })
  for (const [i,l] of heels.entries()) {
    const { knee:k,foot,side:s } = l
    const x = foot.x, z = foot.z
    // Bury the first ring in the flank. Follow the round front of the
    // knee through the fold, keeping the arc even on alternate rings.
    coat.over(limbSkin(back,l,1.68)).limb(sockets[i],[
      [-.42,4.86,z,1.98,1.07],[.34,4.58,z+.1*s,2.01,1.24],
      [k.x-1.03,k.y+.71,z+.17*s,1.74,1.18],[k.x-.58,k.y+.35,z+.13*s,1.53,1.06],
      [k.x-.39,k.y,z+.09*s,1.39,.93],[k.x-.43,k.y-.36,z+.05*s,1.26,.81],
      [k.x-.64,k.y-.67,z,1.12,.63],
      [k.x*.37+x*.63,k.y*.37+.67,z,.48,.4],[x,1.08,z,.38,.33],
      [x+1.34,.66,z,1.84,.32],[x+3.27,.49,z,3.73,.51],[x+4.1,.21,z,3.17,.58],
      [x+5.09,.03,z,2.01,.49]],
    (p,_,f) => mix(buff,milk,smooth(4-p.y,.26,2.1)+.38*smooth(-s*f,.3,.98)
      +smooth(p.y,3.36,4.88)*(.9-.81*flank(p))),
    { rings:9,nearRings:10,steps:2,grain:.053,fixedUp:[1,0,0] })
    coat.over(fixed(frame,l.paw))
    for (const j of [-1,0,1]) coat.loft([[x+5.43,.35,z+.24*j,.22],[x+6.63,.26,z+.46*j,.21],
      [x+7.35-.28*Math.abs(j),.19,z+.56*j,.1]],pink,{ rings:6,steps:1,near:'only',grain })
    // The stiff pale fringe spreads the landing over loose sand.
    for (let j=-3;j<=3;j++) coat.loft([[x+5.86,.21,z+.13*j,.116],
      [x+7.12-.043*j*j,.025,z+.23*j,.051]],milk,{ rings:4,steps:1,near:'only',grain })
  }
  for (const [i,l] of hands.entries()) {
    const { knee:k,foot,side:s } = l
    const arm = strand(frame,chest,[
      { bone:l.arm,at:l.pivot,way:V(0,-1),soft:.84 },
      { bone:l.shin,at:k,way:V(.74,-1),soft:.81 },
      { bone:l.paw,at:V(foot.x-.52,foot.y+.12),way:V(1),soft:.43 },
    ])
    coat.over(arm).limb(sockets[i+2],[[2.04,6.02,s*1.85,.54],[k.x,k.y,k.z,.49],
      [k.x+.45,k.y-.09,k.z,.38],[3.24,5.37,s*1.53,.29],[3.88,5.31,s*1.39,.45],
      [4.25,5.31,s*1.37,.39],[4.59,5.34,s*1.39,.19]],milk,
    { rings:8,nearRings:10,steps:2,grain:.053 })
    coat.over(fixed(frame,l.paw))
    for (const j of [-1,0,1]) coat.loft([[4.26,5.34,s*1.39+.16*j,.14],[4.74,5.42,s*1.39+.23*j,.08]],
      pink,{ rings:5,steps:2,near:'only',grain })
  }
  coat.over(fixed(frame,head))
  whiskers(coat,5.71,8.83,1.54,4.97)
  for (const s of sides) {
    coat.oval([5.1,8.46,s*1.12],[1.26,.73,1.02],milk,-.08,9,'only')
    coat.loft([[3.69,10.49,s*2.03,.12],[4.29,10.82,s*1.77,.29],
      [5.02,10.45,s*1.27,.1]],milk,{ rings:7,steps:2,near:'only',grain })
  }
  coat.oval([6.57,8.78,0],[.39,.32,.47],0x79443c,0,8,true)
  coat.finish(false,coatDetail(ctx,408,p => p.y<3.3 || p.x>3.63 ? 0 : p.x < -.6 ? .61 : .36))
  const blink = eyes(ctx,frame,head,1.37,.43,1.94,.97,color(0x503434))
  const ears = sides.map(s => {
    const ear = joint(head,'ear',-.9,1.36,s*1.21)
    const pinna = new Sculpt(ctx,ear,'ear',false,strand(frame,head,[
      { bone:ear,at:V(2.1,10.91,s*1.21),way:V(0,1),soft:.94 },
    ]))
    pinna.loft([[0,-.56,0,.38,.48],[-.18,.73,0,.61,.89],[-.31,1.82,0,.63,1.16],
      [-.29,2.72,0,.58,1.21],[-.11,3.53,0,.46,1.12],[.07,4.18,0,.29,.77],[.16,4.45,0,.1,.26]],
    (p,h,_,u) => {
      const cup = smooth(h,.02,.94)*smooth(u,0,.45)*(1-smooth(u,.78,.97))
      p.x -= .61*cup
      return mix(mix(buff,pink,cup),dark,.64*smooth(u,.77,1))
    },{ rings:9,nearRings:12,steps:2,fixedUp:[1,0,0],grain:.05 })
    pinna.finish()
    return ear
  })
  const stem = joint(pelvis,'balance',-2.86,-1.68)
  const shaft = joint(stem,'shaft',-6.55)
  const flag = joint(shaft,'pennant',-6.42)
  const end = joint(flag,'white tip',-6.33)
  const tail = new Chain([stem,shaft,flag],end,[.94,.77,.96],[.4,.33,.27])
  const brush = new Sculpt(ctx,frame,'black and white flag',false,strand(frame,pelvis,
    [stem,shaft,flag].map((bone,i) => ({ bone,at:V(-2.86-6.5*i),way:V(-1),soft:i ? 3.6 : 1.19 }))))
  // Even-numbered sections survive at the far level. Keep a black
  // section between the pale root and the full-length white tip there.
  brush.loft([[-2.46,4.42,0,.43],[-4.48,4.42,0,.32],[-8.7,4.42,0,.26],[-12.5,4.42,0,.24],
    [-15.9,4.42,0,.25],[-17.4,4.42,0,.43],[-18.8,4.42,0,.78,.61],
    [-19.95,4.5,0,.76,.69],[-20.64,4.61,0,.65,.57],[-21.46,4.81,0,.4,.46],[-22.16,5,0,.08]],
  p => mix(mix(buff,milk,smooth(-p.x,5,15)),dark,smooth(-p.x,16.58,17.76)*(1-smooth(-p.x,19.65,20.48))),
  { rings:9,nearRings:12,steps:2,grain:.053,direction:1 })
  brush.finish()
  const cheek = V(), rub = V(), shaftAt = V(), face = new T.Quaternion()
  return {
    nose,length:.29,
    pose(p) {
      onSand(frame,p)
      const arc = .5-.5*Math.cos(p.phase), swing = Math.sin(p.phase)
      const air = p.hop*arc, kick = p.hop*swing
      // Fold over the heels at contact. Either side of it the feet
      // sweep through with zero speed at the print and at the apex.
      const load = p.hop*(1-smooth(arc,0,.14))
      const drive = p.hop*swing*swing*(1-arc)
      const push = swing>0 ? drive : 0, reach = drive-push
      const wash = p.groom, high = p.upright
      pelvis.position.y = 6.1+8.3*air+1.14*high-.38*wash+6.2*drive-1.46*load
      pelvis.rotation.z = .21*high-.28*air-.09*wash+.17*push-.095*reach-.09*load
      chest.rotation.z = .17*high-.21*air-.09*wash+.073*kick+.18*push-.12*reach-.09*load
      look(-p.yaw,.12*kick+p.pitch-.18*wash,-.42*p.yaw,-.22*wash+.1*kick)
      blink(p.blink)
      ears.forEach((ear,i) => {
        const s = sides[i]
        const lag = .15*p.hop*Math.sin(p.phase-.51-i*.16)-(.16-.025*i)*(p.earSettle ?? 0)
        ear.rotation.set(s*(.31+.06*wash),-s*.29,.33+.34*air-.22*high+lag,'YZX')
      })
      for (const l of heels) {
        // Roll over the bristles, gather the feet, then offer the heels.
        l.plant(l.foot.x+2.6*air-6.9*push+5.06*reach,9.1*air+3*push+.35*reach,
          l.foot.z,-.29*air-.97*push+.61*reach)
      }
      placeOf(head,frame,cheek,face)
      for (const l of hands) {
        const phase = p.phase+l.side*.76
        // Trace an oval from under the chin to the outside of the
        // whisker pad. The paws follow the turned face, one after the other.
        rub.set(1.91+.75*Math.cos(phase),-1.89+1.3*Math.sin(phase),
          l.side*(1.64+.43*Math.sin(phase))).applyQuaternion(face)
        const x = 1.24-.72*air, y = -4.15+.82*air
        l.plant(cheek.x+x+(rub.x-x)*wash,cheek.y+y+(rub.y-y)*wash,
          cheek.z+l.side*1.36+(rub.z-l.side*1.36)*wash,.57*wash+.4*wash*Math.sin(phase),0,.36*wash,.86*wash)
      }
      // Counter the rotation of the pelvis. The flag arrives after the
      // feet have changed course, even on a pose sampled out of order.
      tail.trail(p.phase,.6,(phase,a) => {
        a.y = -.63*(p.steer ?? 0)*Math.cos(phase-p.phase)-.19*p.hop*Math.sin(phase)
        // Keep the flag low through the push and lift it as the heels reach.
        a.z = .164-.34*high-.15*air-.11*p.hop*Math.sin(phase)+.13*push-.11*reach
      })
      const rest = 1-Math.max(p.hop,p.tuftLift ?? 0)
      if (rest>0) {
        // Reach down to the sand in the tilted stance frame. The tuft
        // lies almost level, with its thick black band taking the weight.
        placeOf(shaft,frame,shaftAt)
        const angle = Math.asin(T.MathUtils.clamp((shaftAt.y-1.02)/-flag.position.x,-1,1))
        const rootPitch = pelvis.rotation.z+stem.rotation.z
        shaft.rotation.z = T.MathUtils.lerp(shaft.rotation.z,angle-rootPitch,rest)
        flag.rotation.z = T.MathUtils.lerp(flag.rotation.z,.08-angle,rest)
      }
    },
  }
}
