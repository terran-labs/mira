import * as T from 'three/webgpu'
import { placeOf } from '../chain'
import { leg, limbSkin, socket, V, type Leg } from '../drylandFauna/models/skeleton'
import { solveLimb } from '../rig'
import { color, joint, mix, Sculpt, sides, smooth, type Coat, type Socket } from '../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../worldFauna/skin'
import { fanShell, jewel, plainUV, shellContact } from './shell'

export const FAN_SCALE = .365
const apricot = color(0xf8b37a), clay = color(0xb9624a), sand = color(0xffe8c9)
const throat = color(0xfff5e9), gold = color(0xffbf46)
const at = (p: T.Vector3, r: number) => [p.x,p.y,p.z,r]
const between = (a: T.Vector3, b: T.Vector3, t: number) => V().lerpVectors(a,b,t)

// The Fan's thigh lies almost horizontal in the bind pose. The usual
// height cuts put the top of one ring on the torso and its underside on
// the shin. As the knee rises, carry both sides round with the thigh.
function thighSkin(back: Hold, l: Leg) {
  const { arm, shin, pivot, knee, foot } = l
  const trunk = arm.parent!
  const hip = joint(trunk,arm.name+' skin')
  hip.position.copy(arm.position)
  const fold = joint(shin,shin.name+' fold')
  const upper = arm.quaternion.clone().invert(), lower = shin.quaternion.clone()
  const axis = foot.clone().sub(pivot)
  axis.y += l.ankle
  axis.normalize()
  const skin = limbSkin(back,l,.095)
  const hold: Hold = {
    root:back.root, bones:[...skin.bones,hip,fold],
    weigh(p,amount,shares) {
      skin.weigh(p,amount,shares)
      const top = shares.get(trunk)
      if (top) {
        shares.delete(trunk)
        shares.set(hip,top)
      }
      const bottom = shares.get(shin)
      if (!bottom) return
      // Taper the correction across the knee. Where two spine bones
      // already share the vertex, keep the nearer side in the last slot.
      const t = smooth(knee.dot(axis)-p.dot(axis),-.12,.12)
      const part = shares.size<4 ? t : Math.round(t)
      if (part===1) shares.delete(shin)
      else shares.set(shin,bottom*(1-part))
      if (part>0) shares.set(fold,bottom*part)
    },
  }
  function bend(rest: number) {
    // Both bones share their Z axis. The shin's local turn measures
    // knee flexion even when a sidestep lifts the entire bent leg.
    // Settle both sides of the fold as the belly comes to rest.
    const seated = smooth(rest,.2,1)
    const flex = smooth(Math.abs(shin.quaternion.z),.62,.8)
    const lift = seated + (1-seated)*flex
    hip.quaternion.identity()
    fold.quaternion.identity()
    if (!lift) return
    hip.quaternion.copy(arm.quaternion).multiply(upper).slerp(still,1-.84*lift)
    fold.quaternion.copy(shin.quaternion).invert().multiply(lower).slerp(still,1-lift)
  }
  return { hold, bend, fold }
}
const still = new T.Quaternion()

// Cross sections ease over the knee before the toe pad broadens.
function walkingLeg(body: Sculpt, hold: Hold, l: Leg, hole: Socket) {
  const { pivot, knee, foot, paw } = l
  const ankle = foot.clone()
  ankle.y += l.ankle
  const mid = between(pivot,knee,.5)
  const low = between(knee,ankle,.72)
  const pad = (y: number, x: number, length: number, width: number) =>
    [foot.x+x,y,foot.z,length,width]
  body.over(hold).limb(hole,[
    at(mid,.115),at(between(knee,mid,.34),.108),at(knee,.098),
    at(between(knee,low,.29),.092),at(low,.074),at(ankle,.069),
    pad(.052,.021,.114,.084),pad(.021,.033,.111,.079),pad(.001,.043,.079,.059),
  ],p => mix(clay,apricot,smooth(p.y,.03,.52)),{rings:9,nearRings:12,grain:.57})
  body.over(fixed(hold.root,paw))
  for (const s of sides) {
    body.oval([foot.x+.111,.032,foot.z+.039*s],[.066,.035,.041],apricot,0,6,'only')
  }
}

// The rim and the iris share one profile. Separate intersecting ellipsoids
// can put the lid through the middle of the cornea during a sideways look.
function fanEyes(ctx: Coat, frame: T.Group, head: T.Group) {
  const lids = joint(head,'eyes',.264,.071)
  const glass = new Sculpt(ctx,lids,'Fan eyes',true,fixed(frame,lids))
  for (const s of sides) {
    const rings = [[-.108,.043],[-.055,.107],[-.018,.119],[.008,.106],
      [.015,.101],[.022,.096],[.044,.086],[.069,.061],[.083,.034],[.087,.004]]
    glass.loft(rings.map(([d,r]) => [.72*d,0,s*(.201+d*.694),r]),
      (_,h,z,t) => t<.39 ? color(0xa95632) : t<.5 ? gold : color(0x100c21),
      {rings:13,nearRings:18,farRings:7,steps:1,fixedUp:[0,1,0]})
    glass.oval([.071,.042,s*.24],[.011,.012,.011],0xfff3e0,0,6,true)
  }
  glass.finish(false, (geometry,level) => { geometry.attributes.uv.array.fill(level ? plainUV : -3) })
  return (amount: number) => { lids.scale.y = 1-.94*amount }
}

/** The centre fingertip rides a particular rib through the shell's lift.
 * Solve back from there to the shoulder, leaving the elbow outside the leg. */
function arm(frame: T.Group, chest: T.Group, shell: T.Group, side: number) {
  const upper = joint(chest,'shoulder',.242,.005,side*.184)
  const lower = joint(upper,'elbow'), foot = joint(lower,'palm')
  const palm = { upper, lower, foot }
  const rest = shellContact(side)
  const heel = shellContact(side,0,.385)
  heel.z += side*.065
  const pad = rest.clone().sub(heel)
  const spec = { upper:.276, lower:.364, fore:true }
  const goal = { at:V(), turn:new T.Quaternion(), pole:V(.83,-.67,side*.98), pad }
  const origin = V(), folded = new T.Quaternion().setFromAxisAngle(V(0,0,1),-1.91)
  const lap = V()
  function touch(relax = 0) {
    placeOf(shell,frame,origin,goal.turn)
    goal.at.copy(rest).applyQuaternion(goal.turn).add(origin)
    goal.pole.set(.83-1.38*relax,-.67+1.02*relax,side*.98)
    if (relax>0) {
      goal.at.lerp(lap.set(.74,origin.y-.065,side*.37),relax)
      goal.at.z += side*.17*Math.sin(relax*Math.PI)
      goal.turn.slerp(folded,relax)
    }
    return solveLimb(palm,frame,spec,goal)
  }
  touch()
  const shoulder = V(), elbow = V(), wrist = V()
  placeOf(upper,frame,shoulder)
  placeOf(lower,frame,elbow)
  placeOf(foot,frame,wrist)
  const hole: Socket = { at:V(.345,.484,side*.205), way:V(.16,-.08,side), along:.085, across:.085 }
  function sculpt(body: Sculpt, back: Hold) {
    const forearm = wrist.clone().sub(elbow)
    const skin = strand(frame,back,[
      { bone:upper, at:shoulder, way:V(0,0,side), soft:.106 },
      { bone:lower, at:elbow, way:forearm, soft:.105 },
      { bone:foot, at:between(wrist,elbow,.14), way:forearm, soft:.087 },
    ])
    function onRib(offset: number, down: number, radius: number) {
      const p = shellContact(side,offset,down).sub(heel).add(wrist)
      p.z += side*radius
      return p
    }
    const base = onRib(0,.253,.055)
    body.over(skin).limb(hole,[
      at(between(shoulder,elbow,.41),.076), at(between(shoulder,elbow,.78),.074),
      at(elbow,.073), at(between(elbow,wrist,.19),.065),
      at(between(elbow,wrist,.68),.055), at(wrist,.058), at(base,.064),
      at(onRib(0,.19,.04),.031),
    ],(_,h,s,t) => mix(clay,apricot,smooth(t,.37,.97)),{ rings:9,axis:[1,0,0] })
    body.over(fixed(frame,foot))
    for (const k of [-1,0,1]) {
      const tip = .045*k*k
      body.loft([
        at(onRib(.2*k,.28,.05),.026),
        at(onRib(.26*k,.151,.029),.021),
        at(onRib(.27*k,tip,.016),.019),
        at(onRib(.27*k,tip-.032,.014),.008),
      ],sand,{rings:6,near:true})
    }
  }
  return { touch, sculpt, hole, palm:foot, rest, pad }
}

export function fanBody(ctx: Coat, root: T.Group, seed: number) {
  const tint = jewel(seed)
  const frame = joint(root,'Fan skeleton')
  frame.scale.setScalar(FAN_SCALE)
  root.userData.onLegs = true
  const hips = joint(frame,'haunch',-.244,.464)
  const ribs = joint(hips,'ribs',.341,.018)
  const neck = joint(ribs,'neck',.308,.038)
  const head = joint(neck,'cheeks',.218,.12)
  const shell = joint(hips,'fan hinge',.188,.004)
  const back = strand(frame,hips,[
    { bone:ribs, at:V(-.032,.46), way:V(1), soft:.24 },
    { bone:neck, at:V(.38,.54), way:V(1,.21), soft:.167 },
    { bone:head, at:V(.552,.64), way:V(1,.23), soft:.159 },
  ])
  const legs = sides.flatMap(s => [true,false].map(fore => {
    const spec = { upper:fore ? .326 : .338, lower:fore ? .407 : .412, fore, ankle:.094 }
    const hip = fore ? V(.021,0,.188*s) : V(-.092,0,.19*s)
    const foot = fore ? V(.414,0,.577*s) : V(-.662,0,.58*s)
    const l = leg(frame,fore ? ribs : hips,fore,s,hip,foot,spec.upper,spec.lower,spec.ankle)
    // Spread the knees out over the sand before binding the skin.
    l.plant(l.foot.x,0,l.foot.z,0,0,1/.36,-.24/.36)
    placeOf(l.shin,frame,l.knee)
    return { ...l, ...thighSkin(back,l), hip, spec, plantBeat:NaN, print:{x:0,z:0,angle:0}, joints:{ upper:l.arm, lower:l.shin, foot:l.paw } }
  }))
  const arms = sides.map(s => arm(frame,ribs,shell,s))
  const holes = legs.map(l => socket(l,l.pivot.x,.39,.249,.122,.113))
  const skin = new Sculpt(ctx,frame,'Ochre skin',false,back)
  // One silhouette from the rump to the snout. The limbs share its rim vertices.
  skin.loft([
    [-.626,.441,0,.024],[-.561,.452,0,.131,.16],[-.443,.462,0,.196,.277],
    [-.316,.464,0,.224,.326],[-.16,.466,0,.236,.349],[.018,.469,0,.227,.334],
    [.157,.476,0,.201,.299],[.269,.494,0,.181,.244],[.354,.514,0,.162,.206],
    [.445,.549,0,.143,.182],[.522,.617,0,.145,.202],[.631,.667,0,.181,.254],
    [.742,.684,0,.191,.282],[.842,.678,0,.178,.257],[.939,.659,0,.141,.185],
    [1.013,.639,0,.086,.119],[1.038,.637,0,.027,.04],
  ],(p,h) => {
    const belly = mix(sand,throat,smooth(p.x,.13,.44))
    return mix(mix(clay,apricot,smooth(p.x,-.25,.84)),belly,smooth(-h,-.08,.48))
  },
  { rings:14,nearRings:22,farRings:7,fixedUp:[0,1,0],sockets:[...holes,...arms.map(a => a.hole)],grain:.6 })
  for (const [i,l] of legs.entries()) walkingLeg(skin,l.hold,l,holes[i])
  for (const a of arms) a.sculpt(skin,back)
  const fans = new Sculpt(ctx,frame,'Gilded ears',false,fixed(frame,head))
  const ears = sides.map(s => {
    const ear = joint(head,'ear fan',-.014,.087,s*.144)
    fans.over(strand(frame,head,[{ bone:ear,at:V(.585,.74,s*.17),way:V(-.4,.62,s*.37),soft:.08 }]))
    for (const j of [0,1]) {
      fans.loft([[.652,.735,s*.143,.046,.04],[.543,.801-.041*j,s*.227,.079,.041],
        [.411,.899-.113*j,s*.295,.076,.036],[.314,.966-.158*j,s*.323,.047,.024],
        [.223,1.014-.186*j,s*.319,.004,.003]],
      (_,h,z,t) => mix(mix(clay,gold,smooth(t,0,.45)),tint,smooth(t,.53,.84)),{rings:9})
    }
    return ear
  })
  fans.finish(false,geometry => { geometry.attributes.uv.array.fill(plainUV) })
  skin.over(fixed(frame,head))
  for (const s of sides) {
    skin.oval([1.017,.665,.059*s],[.018,.012,.012],0x522526,0,6,'only')
  }
  skin.loft([[1.01,.602,-.096,.003],[1.024,.591,-.06,.006],[1.035,.584,0,.006],
    [1.024,.591,.06,.006],[1.01,.602,.096,.003]],0x512024,{axis:[0,1,0],near:true,rings:5,steps:1})
  skin.finish()
  const blink = fanEyes(ctx,frame,head)
  ctx.batch!.add(shell,false,fanShell(tint,ctx.mobile))
  return { root,frame,hips,ribs,neck,head,shell,arms,legs,blink,ears,tint }
}

export type Fan = ReturnType<typeof fanBody>
