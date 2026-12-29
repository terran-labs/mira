import * as T from 'three/webgpu'
import { placeOf } from '../chain'
import { eyes, leg, paw, socket, V } from '../drylandFauna/models/skeleton'
import { solveLimb } from '../rig'
import { color, joint, mix, Sculpt, sides, smooth, type Coat, type Socket } from '../worldFauna/sculpt'
import { fixed, strand, type Hold } from '../worldFauna/skin'
import { fanShell, shellContact } from './shell'

export const FAN_SCALE = .365
const apricot = color(0xf5994b), clay = color(0xb44f25), sand = color(0xffd08c)
const at = (p: T.Vector3, r: number) => [p.x,p.y,p.z,r]

/** The centre fingertip rides a particular rib through the shell's lift.
 * Solve back from there to the shoulder, leaving the elbow outside the leg. */
function arm(frame: T.Group, chest: T.Group, shell: T.Group, side: number) {
  const upper = joint(chest,'shoulder',.242,.005,side*.184)
  const lower = joint(upper,'elbow'), foot = joint(lower,'palm')
  const palm = { upper, lower, foot }
  const rest = shellContact(side)
  const pad = V(-.092,.145,-side*.091)
  const spec = { upper:.276, lower:.364, fore:true }
  const goal = { at:V(), turn:new T.Quaternion(), pole:V(.83,-.67,side*.98), pad }
  const origin = V()
  function touch() {
    placeOf(shell,frame,origin,goal.turn)
    goal.at.copy(rest).applyQuaternion(goal.turn).add(origin)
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
      { bone:foot, at:wrist.clone().lerp(elbow,.14), way:forearm, soft:.087 },
    ])
    const base = wrist.clone().addScaledVector(pad,.28)
    body.over(skin).limb(hole,[
      at(shoulder.clone().lerp(elbow,.41),.076), at(shoulder.clone().lerp(elbow,.8),.069),
      at(elbow,.065), at(elbow.clone().lerp(wrist,.18),.054),
      at(elbow.clone().lerp(wrist,.68),.043), at(wrist,.058), at(base,.064),
      at(wrist.clone().lerp(base,1.8),.024),
    ],(_,h,s,t) => mix(clay,apricot,smooth(t,.37,.97)),{ rings:9,axis:[1,0,0] })
    body.over(fixed(frame,foot))
    for (const k of [-1,0,1]) {
      const tip = wrist.clone().add(pad)
      tip.x += k*.067
      tip.y += .024*k - .031*k*k
      tip.z += side*(.016 + .026*k*k)
      const knuckle = base.clone().lerp(tip,.46)
      knuckle.z += side*.025
      body.loft([at(base,.028),at(knuckle,.022),at(tip,.021),at(tip.clone().lerp(knuckle,-.24),.008)],
        sand,{rings:6,near:true})
    }
  }
  return { touch, sculpt, hole, palm:foot, rest, pad }
}

export function fanBody(ctx: Coat, root: T.Group, seed: number) {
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
  const legs = sides.flatMap(s => [
    leg(frame,ribs,true,s,V(.021,0,.188*s),V(.414,0,.577*s),.326,.407,.094),
    leg(frame,hips,false,s,V(-.092,0,.19*s),V(-.662,0,.58*s),.338,.412,.094),
  ])
  // Spread the knees out over the sand before binding the skin.
  for (const l of legs) {
    l.plant(l.foot.x,0,l.foot.z,0,0,1/.36,-.24/.36)
    placeOf(l.shin,frame,l.knee)
  }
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
  ],(p,h) => mix(mix(clay,apricot,smooth(p.x,-.25,.84)),sand,smooth(-h,-.08,.54)),
  { rings:14,nearRings:22,farRings:7,fixedUp:[0,1,0],sockets:[...holes,...arms.map(a => a.hole)],grain:.6 })
  for (const [i,l] of legs.entries()) paw(skin,back,l,holes[i],.113,.147,
    p => mix(clay,apricot,smooth(p.y,.14,.44)),sand)
  for (const a of arms) a.sculpt(skin,back)
  const ears = sides.map(s => {
    const ear = joint(head,'ear fan',-.014,.087,s*.144)
    skin.over(strand(frame,head,[{ bone:ear,at:V(.585,.74,s*.17),way:V(-.4,.62,s*.37),soft:.08 }]))
    for (const j of [0,1]) {
      skin.loft([[.652,.735,s*.143,.046,.04],[.543,.801-.041*j,s*.227,.079,.041],
        [.411,.899-.113*j,s*.295,.076,.036],[.314,.966-.158*j,s*.323,.047,.024],
        [.223,1.014-.186*j,s*.319,.004,.003]],
      (_,h,z,t) => mix(mix(clay,apricot,t),color(0x522275),smooth(t,.64,.94)),{rings:9})
    }
    return ear
  })
  skin.over(fixed(frame,head))
  for (const s of sides) {
    skin.oval([.888,.717,.198*s],[.113,.12,.098],0xa54728,0,10)
    skin.oval([1.017,.665,.059*s],[.018,.012,.012],0x522526,0,6,'only')
  }
  skin.loft([[1.01,.602,-.096,.003],[1.024,.591,-.06,.006],[1.035,.584,0,.006],
    [1.024,.591,.06,.006],[1.01,.602,.096,.003]],0x512024,{axis:[0,1,0],near:true,rings:5,steps:1})
  skin.finish()
  const blink = eyes(ctx,frame,head,.305,.079,.216,.108,color(0x572418))
  ctx.batch!.add(shell,true,fanShell(seed,ctx.mobile))
  return { root,frame,hips,ribs,neck,head,shell,arms,legs,blink,ears }
}

export type Fan = ReturnType<typeof fanBody>
