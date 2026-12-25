/** Christmas stills only. Local +Z looks out of camp, +X is right from the visitor's side.
 * All the feet, grips and returned landmarks are solved in world metres. */
import * as T from 'three/webgpu'
import { ReyRig } from './vehicles/rey/ReyRig'
import { REY_SCULPT_SOLE_Y as SOLE_Y, REY_SCULPT_SOLE_Z as SOLE_Z } from './vehicles/rey/sculptForms'
import { gestures } from './world/yetiCamp/life/gestures'
import { yetiLockWidth } from '../shared/faunaParams'
import { markStaticCurveTree } from './world/curve'
import { type CreatureMember } from './world/creatures/plan'
import { newCreaturePose, settlePose, standPose, type CreatureGround } from './world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, padTurn, solveLimb, trunkHeight } from './world/creatures/rig'
import { FaunaBatch } from './world/creatures/worldFauna/batch'
import { joint, materials, randomStream } from './world/creatures/worldFauna/sculpt'
import { yeti, yetiLookAtRest, type Yeti } from './world/creatures/glacialFauna/yeti'
import { YETI_FAMILY, YETI_RIDER } from './world/creatures/glacialFauna/yetiSpecies'
import { campHands, foldKnees, hold, palmPad, restHands } from './world/creatures/glacialFauna/yetiHands'
import { newYetiCue, type YetiPoint } from './world/creatures/glacialFauna/yetiLife'
import type { createCampFire } from './world/yetiCamp/fire'

const V = T.Vector3, Q = T.Quaternion
const { sin, cos, PI } = Math
const up = new V(0, 1, 0)
type Arm = Yeti['bones']['arms'][number]
type Player = Yeti & { root: T.Group; member: CreatureMember; index: number }
type Place = { origin: YetiPoint; approach: { x: number; z: number } }
type Fire = ReturnType<typeof createCampFire>
type Landmark = YetiPoint & { name: string }
type StageOptions = {
  scene: T.Object3D; live: T.Group; ground: CreatureGround; camp: Place; fire: Fire; seed: number
}

declare global {
  interface Window { miraStage?: ReturnType<typeof christmasStage> }
}

// The two visitors have their own skeletons, faces, heights and coat streams.
const guests = [
  { ...YETI_FAMILY[6], name: 'Silver visitor', salt: 0xd4825, spec: { ...YETI_FAMILY[6].spec, scale: .81 } },
  { ...YETI_FAMILY[3], name: 'Golden visitor', salt: 0x153af, spec: { ...YETI_FAMILY[3].spec, scale: .53 } },
]
const family = [...YETI_FAMILY, {
  ...YETI_RIDER, age: 'baby' as const,
  spec: { species: YETI_RIDER.species, scale: YETI_RIDER.scale, lag: 0, side: 0 },
}, ...guests]

/** Move the free tips only. Locks are independent triangles grown after the skin.
 * Keep a copy of their rest points so scrubbing backwards never accumulates a bend. */
function comb(mesh: T.SkinnedMesh) {
  const p = mesh.geometry.attributes.position, ix = mesh.geometry.index!.array
  const used = new Uint8Array(p.count)
  for (const v of ix) used[v]++
  const tips: number[] = []
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i+1], c = ix[i+2]
    if (used[a] !== 1 || used[b] !== 1 || used[c] !== 1) continue
    const tip = Math.max(a,b,c)
    if (tip - Math.min(a,b,c) !== 2 || p.getY(tip) < .19 || p.getY(tip) > 2.19) continue
    const x = p.getX(tip), z = p.getZ(tip)
    const l = Math.hypot(x-p.getX(tip-1), p.getY(tip)-p.getY(tip-1), z-p.getZ(tip-1))
    if (l > .035 && l < .29) tips.push(tip,x,z,l)
  }
  return (wind: number) => {
    for (let i = 0; i < tips.length; i += 4) {
      const offset = tips[i+3]*wind
      p.setX(tips[i], tips[i+1] - .53*offset)
      p.setZ(tips[i], tips[i+2] - .29*offset)
    }
    p.needsUpdate = true
  }
}

function shoulder(p: Player, arm: Arm) {
  return arm.upper.getWorldPosition(new V())
}

function reach(p: Player, arm: Arm, goal: T.Vector3, palm: T.Vector3, fingers: T.Vector3, pole: T.Vector3) {
  const inverse = p.root.quaternion.clone().invert()
  const turn = padTurn(fingers.clone().negate(), palm, new Q()).premultiply(inverse)
  return hold(p.bones, arm, p.root.worldToLocal(goal.clone()), turn, pole, 1)
}

function hand(p: Player, side: number) {
  return p.bones.arms.find(arm => arm.s === side)!
}

function pad(p: Player, arm: Arm) {
  return arm.foot.localToWorld(palmPad(p.bones, new V()))
}

// Close the last few millimetres from the palm the first wrist actually achieved.
function clasp(a: Player, left: Arm, b: Player, right: Arm, at: T.Vector3, normal: T.Vector3, fingers: T.Vector3) {
  const pole = (arm: Arm) => new V(-.36,-1,.48*arm.s)
  reach(a, left, at, normal, fingers, pole(left))
  reach(b, right, pad(a,left), normal.clone().negate(), fingers, pole(right))
  left.fingers.rotation.z = .56
  right.fingers.rotation.z = .48
}


// Rey's boots face -Z. Keep the original thigh, shin and sleeve lengths, resolving
// the hinge into the plane of the raised knee or the relaxed, outboard elbow.
function foldRey(upper: T.Group, lower: T.Group, target: T.Vector3, pole: T.Vector3, length: number) {
  const a = lower.position.length(), b = length
  const axis = target.clone().sub(upper.position)
  const d = T.MathUtils.clamp(axis.length(), Math.abs(a-b)+.0001, a+b-.0001)
  axis.normalize()
  const along = (d*d + a*a - b*b)/(2*d)
  pole.addScaledVector(axis, -pole.dot(axis)).normalize()
  const elbow = axis.clone().multiplyScalar(along).addScaledVector(pole, Math.sqrt(Math.max(0,a*a-along*along)))
  const down = new V(0,-1,0)
  upper.quaternion.setFromUnitVectors(down, elbow.clone().normalize())
  const end = axis.multiplyScalar(d).sub(elbow).normalize()
  lower.quaternion.setFromUnitVectors(down,end.applyQuaternion(upper.quaternion.clone().invert()))
}

export function christmasStage({ scene, live, ground, camp, fire, seed }: StageOptions) {
  const top = joint(scene, 'Christmas cast')
  const palette = materials(false), batch = new FaunaBatch()
  const coat = { mobile: false, palette, batch, detail: 2, lockWidth: yetiLockWidth.value }
  const players: Player[] = family.map(({ name, spec, age, salt }, index) => {
    const root = joint(top, name + ' ' + index)
    root.scale.setScalar(spec.scale)
    const member = { spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: salt }
    const variant = [1,0,2,0,1,2,1,0,2,0,0,1,2][index]
    const actor = yeti({ ...coat, random: randomStream(seed ^ salt) }, root, age, variant, spec.species.legs, trunkHeight(member))
    return { ...actor, root, member, index }
  })
  batch.build(top, palette.fur, palette.polished, true, ground)
  const coats = players.map(p => comb(top.getObjectByName(p.root.name + ', near coat') as T.SkinnedMesh))
  const rey = new ReyRig()
  rey.setColors('#1768b4','#49e6ff')
  top.add(rey.object)
  markStaticCurveTree(top)
  fire.warm(top)
  top.visible = false
  let shot = '', seconds = 0, size = 0
  let frame = camp
  let faces: Landmark[] = []
  const point = (x: number, z: number) => {
    const { origin: o, approach: f } = frame
    const px = o.x + x*f.z + z*f.x, pz = o.z - x*f.x + z*f.z
    return new V(px, ground(px,pz), pz)
  }
  const yaw = () => Math.atan2(frame.approach.x, frame.approach.z)
  function pose(index: number, x: number, z: number, heading: number, options: {
    turn?: number; nod?: number; tilt?: number; lean?: number; sway?: number
    sit?: boolean; smile?: number; foot?: number; kick?: number; hop?: number; wave?: number
  } = {}) {
    const p = players[index], { member, bones: b, root } = p, k = root.scale.x
    const t = seconds + index*4.615, { sit, foot = 0, kick = 0 } = options
    const at = point(x,z), theta = heading - yaw()
    const stance = newCreaturePose(2)
    standPose(member, { x: at.x, z: at.z, hx: cos(theta), hz: sin(theta) }, ground, stance)
    settlePose(member, ground, stance)
    const cue = newYetiCue()
    cue.nod = options.nod ?? 0
    cue.lean = options.lean ?? 0
    cue.sway = options.sway ?? 0
    const look = { ...yetiLookAtRest(), cue, sit: sit ? 1 : 0, alert: 1,
      tilt: options.tilt ?? .27*sin(t), turn: options.turn ?? 0, wave: options.wave ?? 0 }
    if (foot) {
      // Move the hips over the planted foot without sliding that foot.
      stance.y -= k*(.12 - .085*kick)
      stance.roll = .065*foot
    }
    p.posture(stance, member, look, ground)
    root.visible = true
    applyCreaturePose(p.rig, member, stance)
    p.animate(t, look)
    if (foot) b.pelvis.position.z = .161*foot
    b.lids.rotation.z = b.lidArc
    b.jaw.rotation.z = -.035 - .18*(options.smile ?? .21)
    applyCreatureLegs(p.rig, member, stance)
    if (foot) {
      const free = foot > 0 ? 1 : 0
      const limb = b.limbs[free]
      solveLimb(limb, root, member.spec.species.legs[free], {
        at: new V(.09+.34*kick, .16+.37*kick, -foot*(.25+.099*kick)),
        pole: new V(.86,.36,-foot*.29),
        turn: new Q().setFromEuler(new T.Euler(0,.24*foot,-.19-.39*kick)),
      })
      limb.toes.rotation.z = .14*kick
      root.position.y += k*(options.hop ?? 0)
    }
    if (sit) {
      foldKnees(b, member.spec.species.legs, 1)
      restHands(b, look, stance, t, ground)
    }
    return p
  }

  function dance() {
    size = 5.55
    // A loose arc at the front leaves a sightline through the two smallest dancers.
    const order = [5,2,7,8,3,0,11,1,12,4,9,6,10]
    const ring = order.map((id,i) => {
      const t = seconds*4.9 + [1.8,.65,1.45,1.29,-.55,.95,1.8,1.42,2.8,1.17,.87,1.95,2.9][i]
      const kick = .55+.45*sin(t)
      const small = players[id].root.scale.x < .6
      const a = .45 + (2*PI-.9)*i/12
      const r = 4.36 + .14*cos(i*2.24) - (small ? .27 : 0)
      const foot = [1,1,-1,1,-1,-1,1,-1,1,1,-1,-1,1][i]
      const neighbour = [1,-1,1,-1,1,-1,1,-1,1,1,-1,1,-1][i]
      const p = pose(id, r*sin(a), r*cos(a), -PI/2-a + .18*neighbour, {
        turn: -.61*neighbour, nod: small ? -.31 : .11*sin(t+i), tilt: .53*cos(t),
        foot, kick, hop: small ? .34*Math.max(0,sin(t-.34))**2 : 0, smile: .83+.14*cos(t),
      })
      for (const arm of p.bones.arms) {
        const s = arm.s, high = s === -foot || small || i === 6
        const lift = high ? 2.2+.42*kick : 1.04+.42*cos(t+.37)
        arm.clavicle.rotation.x = -s*.23*kick
        arm.upper.rotation.set(-s*lift, 0, .19+.18*sin(t+s))
        arm.lower.rotation.set(-s*(high ? .28 : .55), .19*s, .53+.21*cos(t))
        arm.foot.rotation.set(.12*s,-s*.66,.16*sin(t))
        arm.fingers.rotation.z = .11+.09*cos(t)
      }
      coats[id](.56+.35*sin(t-.62))
      return p
    })
    for (const i of [2,6,9]) {
      const a = ring[i], b = ring[i+1], l = hand(a,1), r = hand(b,-1)
      const start = shoulder(a,l), end = shoulder(b,r)
      const target = start.clone().lerp(end,.5)
      target.y += .38+.12*sin(seconds*3+i)
      clasp(a,l,b,r,target,end.sub(start).normalize(),up)
    }
  }

  function guest(x: number, z: number, heading: number, seated: boolean) {
    const body = rey.object
    body.visible = true
    body.rotation.y = yaw()-heading-PI/2
    body.position.copy(point(x,z))
    // Seated, the suit ends 149 mm below the centre of the pelvis.
    body.position.y += seated ? .168 : .889
    rey.pelvis.rotation.set(0,0,0)
    rey.torso.rotation.set(seated ? -.125 : -.035, 0, seated ? -.048 : .025)
    rey.head.rotation.set(seated ? .23+.036*cos(seconds) : .068,
      seated ? .31+.06*sin(seconds*.8) : .05, seated ? -.14 : .074)
    for (const side of [-1,1]) {
      const leg = side < 0 ? rey.leftLeg : rey.rightLeg
      const arm = side < 0 ? rey.leftArm : rey.rightArm
      const boot = body.localToWorld(new V(side*(seated ? .223 : .164),0,seated ? -.595+.042*side : .049*side))
      boot.y = ground(boot.x,boot.z)
      const d = .08, norm = new V(ground(boot.x-d,boot.z)-ground(boot.x+d,boot.z),2*d,
        ground(boot.x,boot.z-d)-ground(boot.x,boot.z+d)).normalize()
      const bootTurn = new Q().setFromUnitVectors(up,norm).multiply(body.quaternion)
      const ankle = boot.sub(new V(0,SOLE_Y,SOLE_Z).applyQuaternion(bootTurn))
      foldRey(leg.hip,leg.knee,rey.pelvis.worldToLocal(ankle),new V(.16*side,1,-1),leg.ankle.position.length())
      leg.ankle.quaternion.copy(leg.knee.getWorldQuaternion(new Q()).invert()).multiply(bootTurn)
      if (seated) {
        const palm = leg.knee.getWorldPosition(new V()).addScaledVector(norm,.077)
        // Palms lie on the knee caps with the three fingertips towards the warmth.
        foldRey(arm.shoulder,arm.elbow,rey.torso.worldToLocal(palm),new V(.56*side,-1,0),.263)
      } else {
        arm.shoulder.rotation.set(.13,.05*side,side*.17)
        arm.elbow.rotation.x = .27
      }
    }
    rey.syncPose(0, seated ? .74 : 0, seated ? -1.48 : 0)
    const eyes = rey.head.localToWorld(new V(0,.226,-.154))
    faces.push({ name:'Rey', x:eyes.x, y:eyes.y, z:eyes.z })
  }

  function fireside() {
    size = 4.3
    const x = -1.92, z = -.97, h = .55
    guest(x,z,h,true)
    // The small one leans its temple on the near shoulder, legs alongside Rey's.
    pose(5, x-.49*sin(h), z+.49*cos(h), h+.04,
      { sit:true, sway:-.23, tilt:-.87, nod:-.16, turn:.25, smile:.39 })
    const teacher = pose(0,2.21,-.84,PI-.62,{ sit:true, nod:.12, turn:-.26, tilt:.43, smile:.51 })
    const cue = newYetiCue()
    // The same visitor sign used by the live lesson, caught on its first stroke.
    gestures(0,seconds,cue,{ gathering:{ ...camp, hearth:camp.origin, seed, phase:0, seats:[], stop:0, parking:camp.origin },
      hour:20, settled:1, speech:{ speaker:0, voiceOpen:.7, meaning:'visitor', untilCall:-.55-.43*sin(seconds),replyDelay:2.3 } },1)
    campHands(teacher.bones,cue)
    pose(2,-1.66,-2.74,1.06,{sit:true,turn:-.3,nod:.24})
    pose(4,.01,-3.27,1.57,{sit:true,turn:.48,nod:.19,tilt:-.25})
    pose(10,.55,-2.14,1.33,{sit:true,turn:.43,nod:-.24,tilt:-.36})
    pose(3,1.43,-2.49,.84,{sit:true,nod:-.21,turn:-.27,smile:.67})
    pose(6,2.66,.83,3.21,{sit:true,nod:.13,turn:.09})
  }

  function at(time: number) {
    if (!Number.isFinite(time)) throw new Error('Stage time must be finite')
    seconds = time
    frame = camp
    faces = []
    for (const p of players) p.root.visible = false
    top.visible = true
    live.visible = false
    rey.object.visible = false
    if (shot === 'ring-dance') dance()
    else {
      for (const groom of coats) groom(0)
      fireside()
    }
    for (const p of players) if (p.root.visible) {
      const pos = p.bones.gaze.getWorldPosition(new V())
      faces.push({ name: p.root.name, x: pos.x, y: pos.y, z: pos.z })
    }
    batch.sync()
    top.updateMatrixWorld(true)
    return { ...frame, shot, seconds, size, faces }
  }

  function show(name: string) {
    if (!['ring-dance','rey-at-the-fire'].includes(name)) throw new Error('Unknown stage shot ' + name)
    shot = name
    return at(0)
  }

  function update(night: number) {
    if (!shot) return
    live.visible = false
    fire.update(seconds, night, 2, shot === 'ring-dance' ? 3 : 2)
    // A camera can be across the horizon at show() and only arrive later.
    if (faces.length && players.every(p => !p.root.visible)) at(seconds)
  }

  return { show, at, update, dispose() {
    top.removeFromParent()
    rey.dispose()
    batch.dispose()
    palette.dispose()
  } }
}
