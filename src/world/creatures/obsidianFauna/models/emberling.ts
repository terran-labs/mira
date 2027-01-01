import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../../core/sliced'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint, type Socket } from '../../worldFauna/sculpt'
import { solveLimb, standLeg, type CreatureRig } from '../../rig'
import { strand, fixed } from '../../worldFauna/skin'
import { groom } from '../../worldFauna/groom'
import { fan, type Plume } from './emberFans'
import type { EmberlingBuilder } from './types'

const { lerp } = THREE.MathUtils
const charcoal = color(0x28242e), iris = color(0x494553), smoke = color(0x514c50)
const rose = color(0xe0409a), coal = color(0x19171e), flame = color(0xff7a2a), honey = color(0xffb347)
const pearl = color(0x85808a), silver = color(0x6e6b78)
const v = (x: number,y = 0,z = 0) => new THREE.Vector3(x,y,z)

// Slate along the back, smoky pearl below. A faint double scallop on
// the outer vanes picks up the blue of the glass without lighting up.
const plumage: Paint = (p,h,f,t) => {
  const sheen = .5+.5*Math.cos(21*p.x+9*h+3*Math.abs(f)+12*t)
  const mantle = mix(charcoal,iris,.22+.57*sheen+.16*h)
  return mix(mantle,pearl,smooth(-h,.21,.99)*(.33+.49*smooth(p.x,-.14,.16)))
}

// Sculpt's automatic width cutoffs would drop narrow feather fans and retain
// every toe in the middle mesh. Give each bone three deliberate profiles.
// The staging group never enters the scene. Only the batch owns the geometry.
export function sculptPart(ctx: Coat, parent: THREE.Group, name: string,
  sculpt: (s: Sculpt, level: number) => void, gloss = false, last = 2) {
  const batch = ctx.batch
  if (!batch) {
    const s = new Sculpt(ctx, parent, name, gloss)
    sculpt(s, 0)
    return s.finish(true)
  }
  const anchor = joint(parent, name)
  const staging = new THREE.Group()
  const single = { ...ctx, batch: undefined, mobile: false }
  const levels = [0, 1, 2].map(level => {
    if (level > last) return
    const s = new Sculpt(single, staging, name, gloss)
    sculpt(s, level)
    return (s.finish(true) as THREE.Mesh).geometry as THREE.BufferGeometry
  })
  batch.add(anchor, gloss, levels)
  return anchor
}

export const emberling: EmberlingBuilder = (ctx, root, legs, hipHeight, variant) =>
  drain(emberlingSteps(ctx, root, legs, hipHeight, variant))

/** `emberling`, a piece at a time so deferred Fire builds stay within a 4 ms slice (#1512). */
export function* emberlingSteps(
  ctx: Parameters<EmberlingBuilder>[0],
  root: Parameters<EmberlingBuilder>[1],
  legs: Parameters<EmberlingBuilder>[2],
  hipHeight: Parameters<EmberlingBuilder>[3],
  variant: Parameters<EmberlingBuilder>[4],
): Generator<SliceStep, ReturnType<EmberlingBuilder>> {
  const trunk = joint(root,'Emberling trunk',0,hipHeight)
  const torso = joint(trunk,'Torso',0,-hipHeight)
  const breast = joint(torso,'Breast',0,.39)
  const tail: THREE.Group[] = []
  for (let i=0;i<4;i++) {
    tail.push(joint(tail[i-1] ?? torso,i===3 ? 'Tail fan' : 'Tail '+(i+1),-.13,i ? 0 : .41))
  }
  const neck = [joint(torso,'Neck 1',.12,.44),joint(torso,'Neck 2',.22,.44)]
  const head = joint(torso,'Skull',.32,.44)
  const eyes = joint(head,'Eyes',.021,.009)
  const lids = joint(head,'Lids',.021,.009)
  const jaw = joint(head,'Chirp',.033,-.023)
  const nose = joint(head,'Snout',.095,-.014)
  const crest = joint(head,'Crest',-.004,.046)
  const arms = sides.map(side=>joint(torso,'Wrist',.09,.39,side*.05))
  const rig: CreatureRig = {root,trunk,fold:[.8,.67],legs:legs.map(spec=>{
    const upper = joint(root,'Haunch'), lower = joint(root,'Shin')
    const cannon = joint(root,'Metatarsus'), foot = joint(root,'Foot')
    const leg = {upper,lower,cannon,foot}
    standLeg(leg,spec)
    return leg
  })}

  // A single set of rings from the brush of the tail to the upper bill.
  // The head can look back over a shoulder while the throat follows.
  const x = v(1)
  const feathers = new Sculpt(ctx,root,'Mantle',false,strand(root,tail[3],[
    {bone:tail[2],at:v(-.52),way:x,soft:.049},
    {bone:tail[1],at:v(-.39),way:x,soft:.064},
    {bone:tail[0],at:v(-.26),way:x,soft:.064},
    {bone:breast,at:v(-.13),way:x,soft:.073},
    {bone:neck[0],at:v(.126),way:x,soft:.064},
    {bone:neck[1],at:v(.215),way:x,soft:.063},
    {bone:head,at:v(.274),way:x,soft:.036},
  ]))
  const hips: Socket[] = legs.map(l=>({at:v(l.hipX,.343,l.hipZ),way:v(.27,-1,Math.sign(l.hipZ)*.83),along:.044,across:.021}))
  const shoulders: Socket[] = sides.map(s=>({at:v(.086,.406,s*.074),way:v(0,.16,s),along:.028,across:.019}))
  feathers.loft([
    [-.552,.41,0,.011,.022],[-.514,.41,0,.017,.024],[-.456,.41,0,.021,.026],
    [-.39,.41,0,.023,.028],[-.33,.41,0,.025,.033],[-.26,.41,0,.03,.038],
    [-.19,.408,0,.038,.043],[-.131,.404,0,.059,.055],[-.077,.397,0,.084,.073],
    [-.017,.39,0,.094,.082],[.053,.39,0,.094,.083],[.097,.399,0,.085,.075],
    [.132,.417,0,.066,.06],[.167,.437,0,.047,.046],[.205,.444,0,.041,.04],
    [.239,.439,0,.041,.04],[.27,.44,0,.048,.048],[.302,.444,0,.061,.063],
    [.329,.443,0,.06,.065],[.353,.437,0,.052,.056],[.377,.431,0,.028,.035],
    [.396,.43,0,.017,.022],[.41,.427,0,.009,.013],[.415,.426,0,.005,.008],
  ],(p,h,f,t)=>{
    if (p.x>.374) return mix(coal,smoke,.5+.39*h)
    const mask = smooth(p.x,.26,.32)*smooth(Math.abs(f),.49,.94)
    return mix(plumage(p,h,f,t),coal,mask*.61)
  },{rings:10,nearRings:15,steps:2,grain:2,fixedUp:[0,1,0],sockets:[...hips,...shoulders]})

  // The ankle follows the long shin. The toes stay on the planted foot
  // while the first few rows of the thigh disappear into the breeches.
  const down = v(0,-1)
  for (const [i,{upper,lower,cannon,foot}] of rig.legs.entries()) {
    const {hipX,hipZ,footX:x,footZ:z} = legs[i]
    const knee = lower.position, heel = cannon.position
    feathers.over(strand(root,upper,[
      {bone:lower,at:knee,way:down,soft:.032},
      {bone:cannon,at:heel,way:down,soft:.029},
      {bone:foot,at:v(x,.033),way:down,soft:.017},
    ]))
    feathers.limb(hips[i],[
      [hipX+.015,.346,hipZ*1.13,.054,.039],[(hipX+knee.x)*.5,.332,z,.055,.043],
      [knee.x,knee.y,z,.032,.029],[.68*knee.x+.32*heel.x,.66*knee.y+.34*heel.y,z,.022],
      [heel.x,heel.y,z,.016],[heel.x*.71,.109,z,.012],[x,.032,z,.016,.019],
      [x+.024,.016,z,.013,.024],[x+.066,.009,z,.008,.016],
    ],(p,h,f,t)=>t<.3 ? plumage(p,h,f,t) : mix(charcoal,silver,.26+.16*h+.13*Math.cos(42*t)),
    {rings:7,nearRings:9,steps:2,grain:2})
    feathers.over(fixed(root,foot))
    for (const j of [-1,0,1]) {
      const end = x+.099-.017*Math.abs(j)
      feathers.loft([[x+.012,.021,z+j*.012,.012],[x+.05,.011,z+j*.023,.01],
        [end-.011,.008,z+j*.036,.007],[end,.006,z+j*.038,.003]],
      (_p,h,_f,t)=>mix(charcoal,silver,.28+.3*h+.31*t),{rings:6,steps:1,near:'only'})
    }
    feathers.loft([[x,.019,z,.011],[x-.023,.009,z,.008],[x-.043,.006,z,.004]],
      smoke,{rings:6,steps:1,near:'only'})
  }
  for (const [i,arm] of arms.entries()) {
    const s = sides[i]
    feathers.over(fixed(root,arm))
    feathers.limb(shoulders[i],[
      [.089,.405,s*.079,.028,.018],[.045,.396,s*.088,.045,.022],
      [-.027,.38,s*.087,.038,.019],[-.084,.364,s*.078,.011,.011],
    ],plumage,{rings:7,nearRings:10,steps:2,fixedUp:[0,1,0]})
  }
  const comb = groom(ctx,{
    hairs:[620,220,36,0],length:.018,root:.97,tip:1.15,
    thick:p=>p.x>.355 || p.y<.28 ? 0 : p.x<-.2 ? .35 : 1,
    lie(p,n,random,along,hair) {
      along.set(-1,-.24+.18*random(),-.09*n.z)
      if (p.y<.35) along.y = -1.1
      along.addScaledVector(n,-along.dot(n)).normalize()
      hair.spread = 2.2
      hair.lift = .57
      return p.x>.25 ? .007 : .014+.009*random()
    },
  })
  yield
  yield* feathers.finishSteps(false,(g,level) => { comb(g,level) })
  yield

  const brush: Plume[] = [], crown: Plume[] = []
  for (let j=-3;j<=3;j++) {
    const z = .019*j
    brush.push({base:[.018,.002,z*.16],end:[-.135+.004*j*j,.014-.002*j*j,z],
      width:.017,tip:variant===1 ? rose : j===0 ? honey : flame})
  }
  for (let j=-2;j<=2;j++) {
    const z = .021*j
    crown.push({base:[.018,0,z*.34],end:[-.099+.009*j*j-.003*variant,.027-.005*Math.abs(j),z],
      width:.017,tip:variant===2 || !j ? honey : flame})
  }
  fan(ctx,root,tail[3],brush)
  fan(ctx,root,crest,crown)
  for (const [i,arm] of arms.entries()) {
    const primaries: Plume[] = [], s = sides[i]
    for (let j=0;j<4;j++) primaries.push({
      base:[-.021,.012-.006*j,s*.044],end:[-.193+.016*j,-.009-.017*j,s*(.038+.004*j)],
      width:.019,tip:flame,
    })
    fan(ctx,root,arm,primaries,s)
  }
  yield

  const skull = fixed(root,head)
  const face = new Sculpt(ctx,head,'Cheeks and lids',false,skull)
  const glass = new Sculpt(ctx,eyes,'Fire agate eyes',true,fixed(root,eyes))
  const agate = color(0x8e635f), ink = color(0x100e14)
  for (const s of sides) {
    face.over(skull)
    face.oval([.073,-.002,s*.019],[.004,.003,.002],coal,.1,5,'only')
    face.loft([[.04,-.021,s*.035,.002],[.063,-.021,s*.026,.002],
      [.087,-.019,s*.014,.001]],coal,{rings:5,steps:1,near:'only'})
    face.over(fixed(root,lids))
    face.loft([[-.009,.011,s*.057,.005,.005],[.006,.018,s*.056,.016,.009],
      [.023,.019,s*.054,.017,.009],[.042,.016,s*.044,.013,.008],[.049,.011,s*.038,.004]],
    (_p,h)=>mix(coal,silver,.33+.24*h),{rings:7,nearRings:8,steps:2,near:true,fixedUp:[0,1,0]})
    glass.loft([[-.026,0,s*.054,.003],[-.016,0,s*.057,.018,.009],
      [0,0,s*.056,.023,.013],[.014,0,s*.053,.02,.012],[.025,0,s*.044,.005]],
    (_p,h)=>mix(ink,agate,.18+.74*smooth(-h,.45,.95)),{rings:11,nearRings:14,steps:2,near:true,fixedUp:[0,1,0]})
    glass.oval([.004,.001,s*.064],[.016,.017,.007],ink,0,10,true)
    glass.oval([.011,.01,s*.069],[.004,.004,.002],0xfffcfa,0,5,'only')
    glass.oval([-.005,-.009,s*.069],[.0016,.0016,.001],0xc4bfc8,0,5,'only')
  }
  face.over(fixed(root,jaw))
  face.loft([[.033,-.023,0,.01,.025],[.066,-.029,0,.011,.025],[.092,-.02,0,.004,.012]],
    (_p,h)=>mix(coal,smoke,.45-.34*h),{rings:8,steps:2,near:true})
  yield* face.finishSteps()
  yield
  yield* glass.finishSteps()
  const a = new THREE.Vector3(.12,.44,0), b = new THREE.Vector3(), delta = new THREE.Vector3()
  const forward = new THREE.Vector3(1,0,0)
  // Turn each tail segment by the difference between these headings.
  // The last fan then lies across the bill in the curled pose.
  const wrapAngles = [.64,2.21,3.13,3.49]

  // A standing bird has the ankle well below the knee. Once the belly
  // comes down the hock goes behind it. Solve that shorter chain from a
  // raised knee to the same sole, without sliding a tucked foot forward.
  const folded = rig.legs.map(({upper,lower,cannon,foot},i)=>{
    const spec = legs[i]
    const shin = {upper:lower, lower:cannon, foot}
    const lengths = {upper:spec.lower,lower:spec.cannon,ankle:spec.ankle,fore:true}
    const goal = {at:v(0),turn:new THREE.Quaternion(),pole:v(-1,1)}
    return () => {
      const fold = smooth(foot.position.y-upper.position.y,-.344,-.173)
      if (!fold) return
      // The walk's own haunch comes up past straight as the belly nears the feet. Its angle runs on there, or the
      // way back to the fold would lead round the other side.
      const walked = upper.rotation.z
      upper.rotation.z = lerp(walked < -Math.PI/2 ? walked+2*Math.PI : walked,1.38,fold)
      lower.position.set(0,-spec.upper,0).applyQuaternion(upper.quaternion).add(upper.position)
      goal.at.copy(foot.position)
      goal.turn.copy(foot.quaternion)
      solveLimb(shin,root,lengths,goal)
    }
  })
  return {
    rig, nose, eyes, length: 1.035,
    pose(p,t) {
      const { curl, dip, fluff } = p
      const puff = 1 + .1*fluff
      breast.scale.set(1,1 + .06*fluff + .009*Math.sin(t*4 + variant),puff)
      breast.rotation.set(.043*p.armFlap*(1-curl),-.085*p.tailYaw*(1-curl),-.12*dip+.034*p.neck*(1-curl))
      for (let i=0;i<rig.legs.length;i++) {
        if (curl || fluff) folded[i]()
        rig.legs[i].upper.scale.set(puff,1,puff)
      }
      for (let i = 0; i < tail.length; i++) {
        const factor = (i ? .6 : 1)*(1-.32*p.pace)
        tail[i].rotation.set(0,lerp(p.tailYaw*factor,wrapAngles[i]-(wrapAngles[i-1] ?? 0),p.tailWrap),
          -lerp(p.tailPitch*factor,i ? 0 : .08,p.tailWrap),'YZX')
      }
      for (let i = 0; i < arms.length; i++) {
        const open = Math.max(0,p.arms + .36*sides[i]*p.armFlap)*(1-curl)
        const dust = smooth(fluff,.5,1)*(1-curl)
        // Lift the lower wrist clear as the breast rolls onto that side.
        arms[i].position.y = .39+.075*dust*Math.max(0,sides[i]*trunk.rotation.x)
        arms[i].rotation.set(sides[i]*open*lerp(.45,-.44,dust),sides[i]*open*1.22,
          .34*open-.16*dust-.2*sides[i]*p.armFlap)
      }
      const pitch = lerp(p.headPitch,1.14,dip)*(1-curl)
      head.rotation.set(p.tilt*(1-curl),-lerp(p.headYaw,2.36,curl),-pitch,'YZX')
      head.position.set(lerp(lerp(.293-.066*p.neck+.029*p.pace,.32,dip)+p.thrust,.116,curl),
        lerp(lerp(.445+.184*p.neck-.023*p.pace,.095,dip),.423,curl),.106*curl)
      // Keep the gaze independent of the two neck chords. A walking
      // thrust advances the eyes without adding pitch or roll.
      b.set(lerp(.165+.043*dip,.132,curl),
        lerp(lerp(.448+.096*p.neck,.258,dip),.431,curl),.048*curl)
      for (let i = 0; i < 2; i++) {
        const link = neck[i]
        link.position.copy(i ? b : a)
        delta.subVectors(i ? head.position : b,link.position)
        link.scale.set(Math.max(.01,delta.length()*10),puff,puff)
        link.quaternion.setFromUnitVectors(forward,delta.normalize())
      }
      crest.rotation.set(variant === 4 ? .29 : 0,0,-(.075 + .99*p.crest)*(1-curl))
      jaw.rotation.z = -.48*p.jaw
      const blink = THREE.MathUtils.smoothstep(Math.sin(2.31*t+variant),.988,1)
      const closed = Math.max(blink,p.sleep)
      lids.position.y = .009-.016*closed
      // The lid rides down the cheek as the eye slips behind it.
      lids.scale.z = 1+.021*closed
      eyes.scale.z = 1-.14*closed
      eyes.position.y = .009-.009*closed
      eyes.scale.y = Math.max(.018,1-closed)
    },
  }
}
