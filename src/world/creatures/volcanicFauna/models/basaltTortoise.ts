import * as THREE from 'three/webgpu'
import { drain } from '../../../../core/sliced'
import type { LegSpec } from '../../plan'
import type { CreaturePose } from '../../pose'
import { solveLimb, standLeg, type CreatureRig } from '../../rig'
import { fixed, strand } from '../../worldFauna/skin'
import { color, joint, mix, sides, smooth, Sculpt, type Coat, type Socket } from '../../worldFauna/sculpt'
import { pillowBasalt, shellRest } from './pillowBasalt'

export interface TortoiseLook {
  reach: number
  yaw: number
  pitch: number
  tuck: number
  blink: number
  bask: number
}

const sand = color(0xb59b79), clay = color(0x79604d), umber = color(0x423737)
const shadow = color(0x2a2122), pupil = color(0x120f13)
const point = (x:number,y=0,z=0) => new THREE.Vector3(x,y,z)

export const tortoiseLegs: readonly LegSpec[] = [true,false].flatMap(fore => [1,-1].map(side => ({
  fore, hipX:fore ? .407 : -.415, hipY:.44, hipZ:side*.284,
  upper:.18, lower:.176, cannon:.112, ankle:.07,
  footX:fore ? .476 : -.441, footZ:side*.351,
})))

// The shared coat has long strokes along U. Compress them into small pores
// and cross the folds on a bias. Whole turns in V keep the loft seam closed.
function leather(surface: THREE.BufferGeometry) {
  const uv = surface.attributes.uv
  for (let i=0;i<uv.count;i++) {
    const u = uv.getX(i), v = uv.getY(i)
    uv.setXY(i,12*u+3*v,3*v-u)
  }
}

// Leg openings leave the old interior vertices with no triangles and
// hence no normal. Keep the welded rim and every weight on it intact.
function packHide(surface: THREE.BufferGeometry) {
  const index = surface.index!
  const keep = new Int32Array(surface.attributes.position.count).fill(-1)
  for (const i of index.array) keep[i] = 0
  let count = 0
  for (let i=0;i<keep.length;i++) if (keep[i]===0) keep[i] = count++
  if (count===keep.length) return
  for (const [name,attr] of Object.entries(surface.attributes)) {
    const {array,itemSize:size} = attr
    for (let i=0;i<keep.length;i++) if (keep[i]>=0 && keep[i]!==i) {
      array.copyWithin(keep[i]*size,i*size,(i+1)*size)
    }
    surface.setAttribute(name,new THREE.BufferAttribute(array.subarray(0,count*size),size,attr.normalized))
  }
  for (let i=0;i<index.count;i++) index.setX(i,keep[index.getX(i)])
}

export function basaltTortoise(ctx: Coat, root: THREE.Group, variant = 0) {
  return drain(basaltTortoiseSteps(ctx, root, variant))
}

export function* basaltTortoiseSteps(ctx: Coat, root: THREE.Group, variant = 0) {
  // Slow, heavy basalt carapace (<= 0.31 m/s) stays well inside Zero-MRT TAAU's variance
  // clamp; dropping 92% of temporal history (#1307, meant for fast thin wings) strips AA
  // off the emissive shell seams on High (#1318).
  root.userData.steadyTemporal = true
  const trunk = joint(root,'Basalt trunk',0,.44)
  const torso = joint(trunk,'Shell bed',0,-.44)
  const shell = pillowBasalt(ctx,torso,variant)
  yield
  const neck = joint(torso,'Neck',.536,.423)
  const throat = joint(neck,'Throat',.144,-.038)
  const nape = joint(throat,'Nape',.154,.011)
  const head = joint(nape,'Brow',.15,.085)
  const lids = joint(head,'Heavy lids')
  const eyes = joint(head,'Eyes',.06,.02)
  const nose = joint(head,'Nose',.193,-.032)

  const legs = tortoiseLegs.map(spec=>{
    const upper = joint(root,'Shoulder'), lower = joint(root,'Shin')
    const cannon = joint(root,'Wrist'), foot = joint(root,'Padded foot')
    const leg = {upper,lower,cannon,foot}
    standLeg(leg,spec)
    const socket: Socket = {at:point(spec.hipX,.345,spec.hipZ),way:point(0,-1,Math.sign(spec.hipZ)*.86),
      along:.145,across:.129}
    return {...leg,spec,socket}
  })
  const rig: CreatureRig = {root,trunk,legs,fold:[.42,.31]}
  // The hide continues under the lip and out along the throat and jaw.
  const along = point(1)
  const hide = new Sculpt(ctx,root,'Folded hide',false,strand(root,torso,[
    {bone:neck,at:point(.545),way:along,soft:.116},
    {bone:throat,at:point(.687),way:along,soft:.122},
    {bone:nape,at:point(.83),way:along,soft:.119},
    {bone:head,at:point(.941),way:along,soft:.079},
  ]))
  hide.loft([
    [-.714,.433,0,.044,.11],[-.571,.416,0,.129,.305],[-.416,.406,0,.148,.397],
    [-.19,.388,0,.155,.435],[.122,.393,0,.153,.441],[.323,.396,0,.165,.408],
    [.451,.404,0,.167,.368],[.548,.417,0,.147,.278],[.626,.413,0,.128,.158],
    [.687,.392,0,.113,.116],[.727,.383,0,.108,.099],[.754,.382,0,.116,.108],
    [.786,.385,0,.102,.094],[.819,.391,0,.112,.101],[.846,.403,0,.097,.089],
    [.873,.424,0,.105,.091],[.901,.448,0,.093,.089],[.937,.468,0,.105,.102],
    [.985,.476,0,.115,.119],[1.041,.478,0,.11,.121],[1.103,.468,0,.089,.103],
    [1.148,.456,0,.066,.075],[1.172,.451,0,.045,.05],[1.18,.448,0,.023,.025],
  ],(p,h,f)=>{
    const head = smooth(p.x,.901,.996), chin = smooth(-h,.21,.88)
    const folds = Math.sin(161*p.x+1.6*h+.6*Math.abs(f))*(1-head)
    const light = .42+.15*folds+.18*h+.075*Math.cos(28*f+19*p.y)
    const tint = mix(mix(umber,clay,light),sand,head*(.25+.45*chin)+.11*(1+folds))
    return mix(tint,umber,.37*smooth(p.x,1.106,1.179)*(1-chin))
  },{rings:13,nearRings:14,farRings:6,steps:2,grain:1.4,fixedUp:[0,1,0],sockets:legs.map(l=>l.socket)})

  const down = point(0,-1)
  yield
  for (const {upper,lower,cannon,foot,spec,socket} of legs) {
    const {fore,footX:x,footZ:z,hipX,hipZ} = spec
    const s = Math.sign(z), knee = .57*lower.position.x+.43*x
    hide.over(strand(root,upper,[
      {bone:lower,at:lower.position,way:down,soft:.085},
      {bone:cannon,at:cannon.position,way:down,soft:.064},
      {bone:foot,at:point(x,.082),way:down,soft:.048},
    ]))
    hide.limb(socket,[
      [hipX,.343,hipZ,.125,.117],[knee,.303,z*.96,.133,.122],
      [knee,.268,z,.118,.114],[.51*knee+.49*x,.24,z,.123,.118],
      [x,.199,z,.112,.106],[x,.143,z,.099,.099],[x,.122,z,.104,.102],
      [x,.092,z,.097,.098],[x+.014,.057,z,.121,.112],[x+.013,.001,z,.124,.11],
    ],(p,h,f,t)=>{
      const facet = Math.cos(19*f+6*t)*Math.sin(31*t+2*h)
      const fold = smooth(t,.13,.21)*(1-smooth(t,.33,.43))
      return mix(mix(umber,clay,.59+.17*h+.18*facet-.31*fold),sand,.24*smooth(h,.22,1))
    },{rings:7,nearRings:10,steps:1,grain:1.5,fixedUp:[1,0,0]})
    hide.over(fixed(root,foot))
    const count = fore ? 5 : 4
    for (let j=0;j<count;j++) {
      const k = (2*j/(count-1)-1), toe = x+.151-.033*k*k
      hide.loft([[toe-.058,.042,z+.061*k,.029,.022],[toe,.025,z+.08*k,.018,.019]],
      (p,h)=>mix(clay,sand,.73+.18*h),{rings:5,steps:1,near:'only',fixedUp:[0,1,0]})
    }
  }
  yield* hide.finishSteps(false, surface => {
    packHide(surface)
    leather(surface)
  })

  const skull = fixed(root,head)
  const face = new Sculpt(ctx,head,'Beak and lids',false,skull)
  const gloss = new Sculpt(ctx,eyes,'Amber eyes',true,fixed(root,eyes))
  for (const s of sides) {
    face.over(skull)
    face.oval([.172,.01,s*.033],[.011,.008,.007],shadow,.13,5,true)
    face.tube([[.073,-.053,s*.108,.002],[.126,-.055,s*.088,.004],
      [.167,-.049,s*.065,.004],[.192,-.05,s*.031,.003],[.195,-.057,0,.004]],shadow,5,1)
    face.over(fixed(root,lids))
    face.loft([[.012,.018,s*.092,.011,.01],[.037,.026,s*.109,.038,.021],
      [.061,.031,s*.113,.043,.022],[.084,.032,s*.105,.037,.022],[.107,.031,s*.092,.014,.013]],
    (_p,h)=>mix(umber,sand,.44+.24*h),{rings:7,steps:2,near:true,fixedUp:[0,1,0]})
    gloss.loft([[-.031,-.003,s*.122,.003],[-.017,-.001,s*.128,.019,.014],
      [0,.002,s*.13,.024,.017],[.017,.005,s*.127,.02,.014],[.03,.006,s*.118,.004]],
    (_p,h)=>mix(pupil,umber,.73*smooth(-h,.2,.97)),{rings:8,steps:2,near:true})
    gloss.oval([.008,.008,s*.146],[.004,.004,.002],0xf4e1bc,0,5,'only')
  }
  yield* face.finishSteps(false,leather)
  yield* gloss.finishSteps()
  const goal = {at:point(0),turn:new THREE.Quaternion(),pole:point(0),walk:1}
  const pad = point(0), fold = new THREE.Quaternion(), up = point(0,1), across = point(0,0,1)
  shell.userData.volcanicLight = .21
  return {rig,nose,eyes,shellLength:1.68,
    pose(p: TortoiseLook, body?: CreaturePose) {
      // At dusk wait for the moths to lift before sinking onto the bank.
      const tuck = smooth(p.tuck,.062,.36), out = 1-tuck
      const settle = smooth(tuck,0,.91), foldIn = smooth(tuck,.13,.97)
      const pace = body?.gait ? Math.min(1,body.speed/body.gait.speed) : 0
      const shift = body ? pace*Math.sin(2*Math.PI*body.stride) : 0
      const sink = shellRest.bodyDrop*settle+.016*shift*shift
      torso.position.set(0,-.44-sink,.032*shift)
      torso.rotation.x = .069*shift
      shell.position.y = -shellRest.shellDrop*settle
      shell.rotation.z = -shellRest.pitch*settle

      // Carry only the swinging foot higher. As the shell beds down the
      // wrists turn in towards one another and the elbows fold outwards.
      for (const [i,leg] of legs.entries()) {
        const {spec,foot,upper} = leg
        if (!body) standLeg(leg,spec)
        const {fore,footZ} = spec, side = Math.sign(footZ)
        const step = body?.feet[i]
        const swing = step ? Math.sin(Math.PI*step.swing) : 0
        // Every hip goes down with the shell, a planted leg's too: one that only followed once its foot was up jumped as it lifted.
        if (!swing && !tuck && !sink) continue
        const lift = step ? Math.min(swing,step.lift/(.06*root.scale.x)) : 0
        upper.position.y -= sink
        goal.at.copy(foot.position)
        goal.at.y += .076*lift
        goal.turn.copy(foot.quaternion).multiply(fold.setFromAxisAngle(across,(fore ? .9 : .55)*swing-.15*lift))
        if (tuck) {
          pad.set(fore ? .716 : -.506,foot.position.y,side*(fore ? .166 : .291))
          goal.at.lerp(pad,foldIn)
          goal.at.y += .042*Math.sin(Math.PI*foldIn)
          // Draw thigh and pad under the low flank plates together so
          // the knee keeps its bend as it clears the shell.
          if (!fore) {
            const inward = side*.08*foldIn
            upper.position.z -= inward
            goal.at.z -= inward
          }
          // Both pairs slide along the plane of the planted sole.
          if (step?.stance) {
            pad.copy(up).applyQuaternion(foot.quaternion)
            goal.at.y -= ((goal.at.x-foot.position.x)*pad.x + (goal.at.z-foot.position.z)*pad.z)/pad.y
          }
          goal.turn.multiply(fold.setFromAxisAngle(up,side*(fore ? 1.26 : -.41)*foldIn))
        }
        goal.pole.set(fore ? -1 : 1,0,side*foldIn)
        goal.walk = 1-foldIn // it takes over from the stride, and its bones would spin as it does
        solveLimb(leg,root,spec,goal)
      }

      // The neck unfolds from the chest first. The nape follows the turn
      // before the chin dips to crop a leaf. At night the folds gather
      // under the lip, leaving the beak just visible between the knees.
      const turn = -p.yaw*out, pitch = p.pitch*out, reach = p.reach*out
      const dip = reach*smooth(pitch,.02,.43)
      neck.position.set(.536-.242*tuck,.423-.034*tuck,0)
      neck.rotation.y = .19*turn
      throat.position.set(.144+.079*reach-.053*tuck,-.038-.045*pitch-.024*dip+.017*tuck,0)
      throat.rotation.y = .33*turn
      nape.position.set(.154+.089*reach-.068*tuck,.011-.138*pitch-.082*dip-.024*tuck,0)
      nape.rotation.y = .31*turn
      head.position.set(.15+.073*reach-.055*tuck,.085-.055*pitch-.071*dip-.096*tuck,0)
      head.rotation.set(0,.17*turn,-pitch-.09*tuck,'YZX')
      const closed = Math.max(tuck,Math.sqrt(p.blink))
      lids.position.y = -.016*closed
      eyes.position.y = .02-.012*closed
      eyes.scale.y = 1-.985*closed
      shell.userData.volcanicLight = .21+1.67*p.bask
    },
  }
}
