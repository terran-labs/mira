import { Euler, Group, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { defineParam } from '../../../../shared/params'
import { wrapDelta } from '../../../../shared/wrap'
import { RAPIER } from '../../../core/physics'
import type { WorldPerson } from '../../people'
import { localBox } from '../../water/vehicleWaterFx'
import type { Site } from '../../terrain/mireFlora/grove'
import { bladeMatrix } from '../../terrain/mireFlora/lobeContact'
import type { MireCup } from '../../terrain/mireFlora/MireFlora'
import { currentDeclination } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { sunDirection } from '../../sky/skyMath'
import { sunTilt } from '../../sky/skyParams'
import { bankPoint, CALF_ASIDE, CALF_BEHIND, edge, FROG_SCALE, frogSeats, lane, LAWN_WALK, lawnPoint, rippleRest, type Bank, type FrogPlant, type Lawn, type MirePlan } from './bank'
import {
  buildCapybara, buildTreeFrog, greatBlueHeron,
  type CapybaraPose, type HeronPose, type TreeFrogPose,
} from './models'
import { smooth, type Coat, type Ground } from '../worldFauna/sculpt'
import { padTurn } from '../rig'
import { capyPads, loafShift } from './models/capybara'
import { heronPads } from './models/heron'
import { bankNormal, print, step } from './models/limb'
import { wetCoat } from './skin'
import { padHop } from './padHop'

export const interest = defineParam({
  id:'fauna.mireAttention', label:'Mire head turn distance (m)', group:'World: Animals',
  scope:'client', default:12, min:0, max:25, step:.5,
})
const tau = 2*Math.PI
const HOP_HEIGHT = .22
export const ROUND = 120
const mod = (v: number, d: number) => ((v%d)+d)%d
const ease = (v: number) => v<0 ? 0 : v>1 ? 1 : v*v*(3-2*v)
const rise = (t: number, start: number, end: number) => ease((t-start)/(end-start))
const bout = (t: number, start: number, end: number, ramp: number) =>
  rise(t,start,start+ramp)*(1-rise(t,end-ramp,end))
const blink = (t: number) => bout(mod(t,7.5),0,.31,.15)
// The visit straddles the end of the round. Ride from the loaf back to
// the pool and leave before the first wading step of the next round.
const visitAt = (t: number) => bout(mod(t-60,ROUND),0,65,4)
const sun: [number, number, number] = [0,0,0]

/** How far into its night the bank at `x` is, 0 to 1: the frogs sing in their own dark. */
export function chorus(now: number, x: number, size: number) {
  sunDirection(hourWhere(x,size,now),sunTilt.value,0,sun,currentDeclination(now))
  return 1-rise(sun[1],-.08,.16)
}

export interface Moment {
  t: number
  now: number
  night: number
  ground: Ground
  /** Moving water is only sampled in a live pose, never to choose a bank. */
  surface?: Ground
  visitors: readonly WorldPerson[]
  vehicles?: readonly WorldPerson[]
  tiltAt?(x: number, z: number): Quaternion | undefined
  size: number
}

// The sideways component of a visitor's bearing is continuous even as they
// pass behind. There is no persistent gaze state to diverge on a late join.
function glance(root: Group, frame: Moment, phase: number) {
  const range = interest.value
  if (!range) return 0
  let side = 0, weight = 0
  for (const v of frame.visitors) {
    const dx = wrapDelta(root.position.x,v.x,frame.size)
    const dz = wrapDelta(root.position.z,v.z,frame.size)
    const d = Math.sqrt(dx*dx+dz*dz+(root.position.y-v.y)**2)
    if (!(d < range)) continue
    const a = 1-rise(d,range*.25,range)
    side += a*(dx*Math.sin(root.rotation.y)+dz*Math.cos(root.rotation.y))/Math.max(.6,d)
    weight += a
  }
  return side/Math.max(1,weight) * (.15+.53*bout(mod(frame.now+phase,8),0,5,1.4))
}

// A route leg is either a walk or a turn. Solve the two prints on the
// bank, then express each in the moving animal's frame before interpolation.
type Crossing = [start:number,end:number,du:number,dv:number,turn:number]
function footing(root: Group, pads: Vector3[], scale: number, length: number) {
  const prints = pads.map(print)
  const normal = new Vector3(), ahead = new Vector3(), flat = new Quaternion()
  let cos = 1, sin = 0, terrain: Ground
  function ground(x: number, z: number) {
    const y = terrain(root.position.x+scale*(cos*x+sin*z),root.position.z+scale*(cos*z-sin*x))
    return (y-root.position.y)/scale
  }
  function plant(frame: Moment, angle: number, progress: number, cycles: number,
    du: number, dv: number, turn: number, loaf = 0) {
    const c = Math.cos(angle), s = Math.sin(angle)
    const x = (c*du+s*dv)/scale, z = (c*dv-s*du)/scale
    terrain = frame.ground
    cos = Math.cos(root.rotation.y)
    sin = Math.sin(root.rotation.y)
    for (let j=0;j<pads.length;j++) {
      const pad = pads[j], foot = prints[j]
      step(progress,cycles,[0,.5,.75,.25][j],foot,(u,at)=>{
        const a = (progress-u)*turn
        at.x = x*(u-progress) + pad.x*Math.cos(a) + pad.z*Math.sin(a) + loafShift(j<2,loaf)
        at.z = z*(u-progress) + pad.z*Math.cos(a) - pad.x*Math.sin(a)
        at.y = ground(at.x,at.z)
        return a
      },length)
      // Keep the heading of the planted print. Release the toes in mid stride.
      bankNormal(ground,foot.at.x,foot.at.z,.08,normal)
      ahead.set(1,0,0).applyQuaternion(flat.copy(foot.turn))
      padTurn(normal,ahead,foot.turn).slerp(flat,foot.lift)
    }
  }
  return {prints,plant,ground}
}

/** When they walk on the lawn, seconds: from, to, across it (1) or back (-1), and half turns on the spot. */
const strolls = [[28,42,1,0],[84,91,0,1],[92,106,-1,0],[112,119,0,1]] as const

/** Where one of the two on the lawn is at second `t` of its own round. Returns its heading. */
function onLawn(lawn: Lawn, calf: boolean, t: number, out: Site) {
  let along = -LAWN_WALK-(calf ? CALF_BEHIND : 0), yaw = Math.atan2(-lawn.dx,-lawn.dz)
  for (const [start,end,way,half] of strolls) {
    if (t<start) break
    const f = rise(t,start,end)
    along += 2*LAWN_WALK*way*f; yaw += Math.PI*half*f
  }
  lawnPoint(lawn,along,calf ? -CALF_ASIDE : 0,out)
  return yaw
}

/** One capybara's walks at the bank: from, to, inland, along the water, and the turn. */
function crossings(bank: Bank, i: number): Crossing[] {
  const distance = 3.42+(i===0 ? .32 : i===2 ? -.23 : 0)-bank.pools[i], quarter = tau/4
  return [
    [14,31,distance,0,0],[31,36,0,0,quarter],[36,52,0,1.65,0],[52,57,0,0,quarter],
    [77,81,0,0,quarter],[81,89,0,-1.65,0],[89,93,0,0,-quarter],[93,112,-distance,0,0],[112,119,0,0,-2*quarter],
  ]
}

/** Where one of the three is at the bank at second `t` of its own round. Returns how far it has turned from facing inland. */
function atBank(bank: Bank, i: number, route: readonly Crossing[], t: number, out: Site) {
  let u = bank.pools[i], v = lane(i), angle = 0
  for (const [start,end,x,z,a] of route) {
    if (t<start) break
    const f = rise(t,start,end)
    u += f*x; v += f*z; angle += f*a
  }
  bankPoint(bank,u,v,out)
  return angle
}

/** Who has a round on the lawn: the mother and the calf, where there is one. The heron's host never leaves the bank. */
const lawnOf = (plan: MirePlan, i: number) => i===1 ? undefined : plan.lawn
/** The mother, the one with a passenger and the calf, beside the size the model is drawn at. */
export const CAPYBARA_SCALE = [1,1.06,.72] as const

const lawnSecond = (t: number, i: number) => mod(t-(i===2 ? 1.9 : 0),ROUND)
const bankSecond = (t: number, i: number) => mod(t-i*.72,ROUND)

/** Where capybara `i` walks at any second of the round, for a link that opens beside her (meet.ts). Returns the heading it is drawn with. */
export function capybaraPlace(plan: MirePlan, i: number) {
  const lawn = lawnOf(plan,i), {bank} = plan, route = crossings(bank,i), base = Math.atan2(bank.dz,bank.dx)
  return (t: number, out: Site) => lawn ? onLawn(lawn,i===2,lawnSecond(t,i),out) : -base-atBank(bank,i,route,bankSecond(t,i),out)
}

/**
 * The mother's or the calf's round on their lawn in the first view (#863), the same two minutes as at the bank: graze, stroll four
 * metres across the view, graze, lie down, get up and stroll back. The calf does as she does two seconds later. Each paw keeps its
 * print on the turf, as at the bank.
 */
function grazing(root: Group, stand: number, feet: ReturnType<typeof footing>, p: CapybaraPose, scale: number, lawn: Lawn, i: number) {
  const calf = i===2, across = 2*LAWN_WALK
  return (frame: Moment) => {
    const t = lawnSecond(frame.t,i)
    let stride = 0, progress = 0, cycles = 1, walk = 0, turn = 0
    p.gait = 0
    for (const [start,end,way,half] of strolls) {
      if (t<start) break
      const f = rise(t,start,end)
      const count = Math.ceil(Math.max(.36*Math.PI*half,across*Math.abs(way)/scale)/.34)
      stride += f*count
      if (t<end) {
        progress=f; cycles=count; walk=across*way; turn=Math.PI*half
        p.gait = bout(t,start,end,.85)
      }
    }
    const yaw = root.rotation.y = onLawn(lawn,calf,t,root.position)
    root.position.y = frame.ground(root.position.x,root.position.z)+stand*scale
    p.stride = stride*tau
    p.loaf = bout(t,60,82,2.5)
    p.doze = bout(t,62.5,69,2.2)+bout(t,74,79.5,2)
    feet.plant(frame,-yaw,progress,cycles,-lawn.dz*walk,lawn.dx*walk,-turn,p.loaf)
    const graze = bout(t,2,27,3)+bout(t,44,58,2.5)
    p.headPitch = (.27+.105*Math.sin(1.7*t))*graze-.06*p.loaf
    p.headYaw = .11*Math.sin(frame.now*.46+2*i)+.065*graze*Math.sin(t*5)+glance(root,frame,1.7*i)
    p.headYaw *= 1-.86*p.doze
    p.blink = blink(frame.now+i*2)
  }
}

export function capybara(ctx: Coat, plan: MirePlan, i: number) {
  const scale = CAPYBARA_SCALE[i]
  const {root,model} = buildCapybara(ctx,scale)
  const {bank,water} = plan
  if (!i) wetCoat(ctx,water)
  const feet = footing(root,capyPads,scale,.059)
  const {prints,plant,ground:bed} = feet
  const base = Math.atan2(bank.dz,bank.dx)
  const p: CapybaraPose = { stride:0,gait:0,loaf:0,float:0,side:0,blink:0,headYaw:0,headPitch:0 }
  p.prints = prints
  p.ground = bed
  const route = crossings(bank,i)
  root.name = ['Capybara', 'Capybara with a passenger', 'Capybara calf'][i]
  function pose(frame: Moment) {
    const t = bankSecond(frame.t,i)
    const graze = bout(t,32,55,3)
    let stride = 0, progress = 0, cycles = 1, du = 0, dv = 0, turn = 0
    p.gait = 0
    for (const [start,end,x,z,a] of route) {
      if (t<start) break
      const f = rise(t,start,end)
      const count = Math.ceil(Math.max(.36*Math.abs(a),Math.hypot(x,z)/scale)/.34)
      stride += f*count
      if (t<end) {
        progress=f; cycles=count; du=x; dv=z; turn=a
        p.gait = bout(t,start,end,.85)
      }
    }
    const angle = atBank(bank,i,route,t,root.position)
    const ground = frame.ground(root.position.x,root.position.z)
    // Turn in place at either end. In the middle all three face the water.
    root.rotation.y = -base-angle
    p.loaf = bout(t,56,78,2)
    p.doze = bout(t,58,65,2.2) + bout(t,70,76,2)
    p.float = rise((water-ground)/scale,.16,.46)
    p.stride = stride*tau
    p.passenger = i===1 ? rise(visitAt(frame.t),.985,1) : 0
    const onFoot = ground + model.stand*scale
    const afloat = Math.max(ground+.26*scale,water-model.waterline*scale)
    // Keep the entry beat on the still contour. Add the wave after fitting the
    // shallow pool, or the bed would swallow every trough and small crest.
    const level = p.float && frame.surface ? frame.surface(root.position.x,root.position.z) : water
    const wave = Number.isFinite(level) ? level-water : 0
    const riding = Math.max(ground+.22*scale,afloat+wave)
    root.position.y = onFoot+(riding-onFoot)*p.float
    plant(frame,angle,progress,cycles,du,dv,turn,p.loaf*(1-p.float))
    p.headPitch = (.27+.105*Math.sin(1.7*t))*graze-.06*p.loaf
    p.headYaw = .11*Math.sin(frame.now*.46+2*i)+.065*graze*Math.sin(t*5)+glance(root,frame,1.7*i)
    p.headYaw *= 1-.86*p.doze
    p.blink = blink(frame.now+i*2)
    model.pose(p,frame.now)
  }
  const lawn = lawnOf(plan,i), graze = lawn && grazing(root,model.stand,feet,p,scale,lawn,i)
  return {root,model,stance:p,pose:graze ? (frame: Moment) => { graze(frame); model.pose(p,frame.now) } : pose}
}

export function heron(ctx: Coat, plan: MirePlan, i: number, host: ReturnType<typeof capybara>) {
  const root = new Group()
  root.rotation.order = 'YXZ'
  root.name = i ? 'Wading heron' : 'Visiting heron'
  const model = greatBlueHeron(ctx,root)
  // The wading heron may keep ground of its own in the first view of the start (#863).
  const bank = i && plan.rise ? plan.rise : plan.bank
  const base = Math.atan2(bank.dz,bank.dx)
  const p: HeronPose = { spread:0, flex:0, tuck:0, flap:0, dihedral:.1, tail:0, tailTwist:0, tailPitch:0,
    headYaw:0,headPitch:0,legs:1,grip:0,level:0,stride:0,beak:0,stretch:0 }
  const perch = new Vector3(), shift = new Vector3(), ride = new Quaternion()
  const {prints,plant} = footing(root,heronPads,1,.085)
  // Sink each pad into both the fine coat and the flatter phone rings.
  const seated = heronPads.map(pad=>({
    at:pad.clone().setY(pad.y-.0075),
    turn:new Quaternion().setFromEuler(new Euler(.165*Math.sign(pad.z),0,-.077)),
    lift:0,
  }))
  const route: Crossing[] = [[6,19,0,1.4,0],[25,31,0,0,-Math.PI],
    [33,46,0,-1.4,0],[48,54,0,0,Math.PI]]
  function pose(frame: Moment) {
    const t = mod(frame.t+35*i,ROUND)
    const forward = rise(t,6,19), back = rise(t,33,46)
    const v = edge(i)+1.4*(forward-back)-.7
    bankPoint(bank,bank.wades[i],v,root.position)
    root.position.y = frame.ground(root.position.x,root.position.z)
    const visit = i ? 0 : visitAt(t)
    const flight = 4*visit*(1-visit)
    const angle = Math.PI*(.5-rise(t,25,31)+rise(t,48,54))
    root.rotation.set(0,-base-angle,0)
    p.prints = visit===1 ? seated : prints
    if (visit<1) {
      // Take the mud prints at the wading spot, before lifting the bird.
      // Change the grip while the legs are folded, on the same arc both ways.
      root.position.sub(shift.copy(model.perch).applyQuaternion(root.quaternion))
      const crossing = route.find(([a,b])=>t>=a && t<=b)
      if (crossing) {
        const [a,b,x,z,turn] = crossing
        plant(frame,angle,rise(t,a,b),turn?2:4,x,z,turn)
      } else plant(frame,angle,0,1,0,0,0)
      if (visit>0) {
        root.position.add(shift)
        const grip = rise(visit,.16,.84)
        for (let j=0;j<prints.length;j++) {
          prints[j].at.lerp(seated[j].at,grip)
          prints[j].turn.slerp(seated[j].turn,grip)
        }
      }
    }
    // The host is posed first. Landing and takeoff use the very same
    // point on its back, even when the family straddles the map seam.
    if (visit>0) {
      host.model.perch.getWorldPosition(perch)
      root.position.lerp(perch,visit)
      root.position.y += 1.94*flight
      // Match the roll too, so the toes never rake across the coat.
      root.quaternion.slerp(host.model.perch.getWorldQuaternion(ride),visit)
      root.position.sub(shift.copy(model.perch).applyQuaternion(root.quaternion))
    }
    const {stride,gait,float} = host.stance
    const riding = rise(visit,.985,1)
    p.balance = riding*gait*(1-float)*Math.sin(stride-.32)
    p.dip = riding*rise(float,.08,.57)*(1-rise(float,.6,.99))
    p.level = p.spread = rise(flight,0,.72)
    p.legs = 1-p.level
    p.flap = Math.sin(t*tau*1.12)
    p.tail = flight
    p.step = bout(t,6,19,1.3)+bout(t,33,46,1.3)
    p.stride = (forward+back)*tau*4
    p.restLeg = (i ? -1 : 1)*(bout(t,20,25,1)+bout(t,80,118,2))*(1-visit)
    p.ruffle = bout(t,90,93,1)
    p.shake = bout(t,91,92,.46)
    p.stretch = .2+.7*bout(t,49,57,3)+.52*bout(t,65,69,1.5)
    p.headPitch = .08*Math.cos(frame.now*.52+i)+.47*bout(t,49,57,3)
    p.headYaw = .28*Math.sin(frame.now*.31+i)+glance(root,frame,i*3)
    model.pose(p,frame.now)
  }
  // Only the first one ever flies. On its way over and back the wings beat right down and right up at these times.
  // Riding, it holds both wings half out as its host wades in or climbs the bank, one a little ahead of the other (`dip`,
  // models/heron.ts): the shield follows the one that leads.
  return {root,pose,wings:i ? undefined : {beats:[61.83,62.28,71.65,72.1],open:() => Math.max(p.spread,.47*smooth(p.dip ?? 0,0,.86))}}
}

function bankHop(plant: FrogPlant, i: number, world: Vector3) {
  const [from,to] = frogSeats[plant.kind][i]
  const at = ({centre,height}: typeof from) => new Vector3(centre.x,height,centre.z)
    .applyAxisAngle(world,plant.yaw).multiplyScalar(plant.scale).add(plant)
  const start = at(from), end = at(to)
  const faceStart = from.tilt.clone().applyAxisAngle(world,plant.yaw).normalize()
  const faceEnd = to.tilt.clone().applyAxisAngle(world,plant.yaw).normalize()
  // The two lantern ribs meet at almost a right angle. Interpolate the
  // turn itself so it does not accelerate halfway across the bladder.
  const axis = new Vector3().crossVectors(faceStart,faceEnd).normalize()
  const turn = faceStart.angleTo(faceEnd)
  const across = new Vector3().subVectors(end,start).normalize()
  // A lantern's leaf is too steep to sit level on: the frog clings to its face and rests head up
  // it. That way lies on the same side of its hop at both ends.
  const climb = Math.sign(new Vector3().crossVectors(world,across).dot(faceStart)) || 1
  return { start,end,faceStart,faceEnd,axis,turn,across,climb }
}

const FLIGHT = .57
const vertical = new Vector3(), inverse = new Quaternion()
const arc = new Vector3(), face = new Vector3()
const down = new RAPIER.Ray({x:0,y:0,z:0},{x:0,y:-1,z:0})

// Probe the whole flight at launch, or at first sight for a late arrival.
function overCar(frame: Moment, a: Vector3, b: Vector3, from: Vector3, to: Vector3, age: number, back: boolean) {
  let lift = 0
  for (const v of frame.vehicles ?? []) {
    const vx = v.vx ?? 0, vy = v.vy ?? 0, vz = v.vz ?? 0
    const x = wrapDelta(v.x,a.x,frame.size)+age*vx, z = wrapDelta(v.z,a.z,frame.size)+age*vz
    const r = Math.max(v.radius ?? v.hull ?? 0,Math.hypot(v.beam ?? 0,v.long ?? 0))
    if (Math.hypot(x,z)>r+2+FLIGHT*Math.hypot(vx,vz)) continue
    const body = v.chassis, centre = body?.translation()
    const high = v.beam ? Math.max(1.1,v.beam) : r
    let top = body ? -Infinity : high, bottom = body ? Infinity : -high
    for (let i=0;body && i<body.numColliders();i++) {
      const part = body.collider(i), box = !part.isSensor() && localBox(part)
      if (!box) continue
      vertical.set(0,1,0).applyQuaternion(inverse.copy(part.rotation()).conjugate())
      const y = part.translation().y-centre!.y+vertical.dot(box.c)
      const h = Math.abs(vertical.x*box.h.x)+Math.abs(vertical.y*box.h.y)+Math.abs(vertical.z*box.h.z)
      top = Math.max(top,y+h)
      bottom = Math.min(bottom,y-h)
    }
    const y = v.y-age*vy
    if (y+bottom+Math.min(0,vy*FLIGHT)>Math.max(a.y,b.y)+HOP_HEIGHT*FROG_SCALE) continue
    if (y+top+Math.max(0,vy*FLIGHT)+.25<=Math.min(a.y,b.y)) continue
    // A rear corner can cross between two free lips. Test the solid
    // footprint, not a circle that would cover both ends of the jump.
    for (let k=1;k<32;k++) {
      const s = k/32, u = ease(back ? 1-s : s)
      face.lerpVectors(from,to,u).normalize()
      arc.lerpVectors(a,b,u).addScaledVector(face,HOP_HEIGHT*FROG_SCALE*4*u*(1-u))
      const dx = x+(arc.x-a.x)-s*FLIGHT*vx, dz = z+(arc.z-a.z)-s*FLIGHT*vz
      if (body && centre) {
        down.origin.x = centre.x+dx
        down.origin.z = centre.z+dz
        down.origin.y = centre.y+top+.1
        let hit = false
        for (let j=0;j<body.numColliders() && !hit;j++) {
          const part = body.collider(j)
          hit = !part.isSensor() && part.castRay(down,top-bottom+.2,true)>=0
        }
        if (!hit) continue
      } else if (dx*dx+dz*dz>r*r) continue
      lift = Math.max(lift,(y+s*FLIGHT*vy+top+.25-arc.y)/(4*s*(1-s)))
    }
  }
  // Keep both contact points. An impossible climb fades back to the
  // ordinary jump, leaving a covered landing to the soft shield.
  return lift*(1-rise(lift,1.8,2))
}

export function frog(ctx: Coat, plant: FrogPlant | undefined, i: number) {
  const {root,model} = buildTreeFrog(ctx,FROG_SCALE)
  const throat = root.getObjectByName('throat')!
  root.name = 'Tree frog '+(plant?.kind ?? 'ripple')+' '+(i+1)
  // Yaw first, so a frog on a slope still has a heading for its glance and its mark on the map.
  root.rotation.order = 'YXZ'
  const world = new Vector3(0,1,0)
  const bank = plant && bankHop(plant,i,world)
  // Give each neighbour a turn in the room's round, even if the banks
  // meet. An empty pad or a frog mid-hop leaves a pause in the chorus.
  const slot = i+(plant ? plant.kind==='crown' ? 3 : 6 : 0)
  // The planet bends each blade about its instance origin. Bending the
  // frog vertex by vertex instead can bury its feet a centimetre deep.
  const hop = plant ? undefined : padHop(i)
  const pivot = plant ? undefined : new Group()
  if (pivot) pivot.userData.rigidCurveRoot = true
  const up = new Vector3(), ahead = new Vector3(), right = new Vector3(), basis = new Matrix4()
  const touch = new Vector3(), normal = new Vector3(), swing = new Quaternion()
  const from = new Vector3(), to = new Vector3()
  function ride({ p, leaves }: MireCup, u: number) {
    for (let j=0; j<2; j++) {
      const {centre,height,tilt} = frogSeats.ripple[j]
      bladeMatrix(basis,leaves[2+j],p.x,p.y,p.z)
      touch.set(centre.x,height,centre.z).applyMatrix4(basis)
      normal.copy(tilt).transformDirection(basis)
      if (!j) { root.position.copy(touch); up.copy(normal) }
      else { root.position.lerp(touch,u); up.lerp(normal,u).normalize() }
      // Carry the bend between the two moving blades along with the hop.
      if (pivot) {
        touch.setFromMatrixPosition(basis)
        if (!j) pivot.position.copy(touch)
        else pivot.position.lerp(touch,u)
      }
    }
    // Direction from the first lip to the next in the resting plant.
    // Bending the other leaf must not turn a seated frog.
    swing.slerpQuaternions(leaves[2].tilt,leaves[3].tilt,u)
    ahead.set(-.970505,-.047061,.236444).applyAxisAngle(world,p.yaw).applyQuaternion(swing)
  }
  const p: TreeFrogPose = { leap:0,crouch:0,cling:0,call:0,blink:0,headYaw:0,headPitch:0 }
  let lift: number | undefined, lastAge = -1, lastNow = -Infinity
  function forgetLift() { lift = undefined }
  function pose(frame: Moment, pad?: MireCup) {
    const round = mod(frame.t+3*i+(plant?.kind==='crown' ? 1 : 0),20)
    const t = pad && hop ? hop.clock(frame.now,round) : round
    const out = rise(t,3,3+FLIGHT), back = rise(t,13,13+FLIGHT)
    const u = out-back
    const steep = plant?.kind==='lantern'
    // How far round from the way out it faces, in half turns: out, up the leaf, back, up it again.
    const about = steep ? .5*(rise(t,4.6,6.4)+rise(t,9.6,11.4)-rise(t,14.6,16.4))-.5*rise(t,18.2,20)
      : rise(t,9,11)-rise(t,18,20)
    if (pad) {
      ride(pad,u)
      // A leaf lifting over a bonnet carries its passenger. Only a drop
      // deeper than the frog's usual hop calls for the other lip.
      if (hop && (u===0 || u===1)) {
        const leaf = pad.leaves[2+u]
        if (leaf.tilt.w!==1) {
          const drop = rippleRest(pad,u,touch).y-root.position.y
          if (drop>HOP_HEIGHT) hop.dip(frame.now,round,root.position.x,root.position.z,frame.size)
        }
      }
    } else if (bank && plant) {
      root.position.lerpVectors(bank.start,bank.end,u)
      if (steep) up.copy(bank.faceStart).applyAxisAngle(bank.axis,u*bank.turn)
      else up.lerpVectors(bank.faceStart,bank.faceEnd,u).normalize()
      ahead.copy(bank.across)
      // The seats already include yaw and scale. Apply the spring about
      // the stem last, in the same order as composeTiltedMatrix.
      const tilt = frame.tiltAt?.(plant.x,plant.z)
      if (tilt && tilt.w!==1) {
        root.position.sub(plant).applyQuaternion(tilt).add(plant)
        up.applyQuaternion(tilt)
        ahead.applyQuaternion(tilt)
      }
    } else {
      // Fit the shield in local space before the grove is available.
      root.position.set(0,0,0)
      up.copy(world)
      ahead.set(1,0,0)
    }
    ahead.addScaledVector(up,-ahead.dot(up)).normalize().applyAxisAngle(up,-(bank?.climb ?? 1)*Math.PI*about)
    root.quaternion.setFromRotationMatrix(basis.makeBasis(ahead,up,right.crossVectors(ahead,up)))
    // The two contact faces and spring trigger stay fixed on the plant.
    const height = HOP_HEIGHT*4*u*(1-u)
    root.position.addScaledVector(up,(model.stand+height)*FROG_SCALE)
    // A car's physics can stand still for two pictures, or it can fall.
    // Once the toes leave, the arc is fixed until contact or a clock cut.
    const age = t-(back>0 ? 13 : 3)
    if (!(height>0) || age<lastAge || age-lastAge>.5 || frame.now<=lastNow || frame.now-lastNow>.5) forgetLift()
    lastAge = age
    lastNow = frame.now
    if (height>0 && lift===undefined && (bank || pad)) {
      const a = bank?.start ?? rippleRest(pad!,0,touch)
      const b = bank?.end ?? rippleRest(pad!,1,normal)
      if (bank) { from.copy(bank.faceStart); to.copy(bank.faceEnd) }
      else if (pad) {
        from.copy(frogSeats.ripple[0].tilt).applyQuaternion(pad.leaves[2].rest)
        to.copy(frogSeats.ripple[1].tilt).applyQuaternion(pad.leaves[3].rest)
      }
      lift = overCar(frame,a,b,from,to,age,back>0)
    }
    if (lift) {
      const s = age/FLIGHT
      root.position.y += lift*4*s*(1-s)
    }
    root.userData.contact = 1-rise(height,0,.018)
    p.leap = back>0 ? back : out
    p.crouch = bout(t,2.5,4,.42)+bout(t,12.5,14,.42)
    p.cling = steep ? 1 : 0
    const beat = mod(frame.t-slot*4/3,12)
    const night = pad ? chorus(frame.now,pad.p.x,frame.size) : frame.night
    throat.userData.night = night
    p.call = night*rise(beat,0,.34)*(1-rise(beat,.42,1.19))*(1-p.crouch)
    p.headYaw = .2*Math.sin(frame.now*.94+3*i)+glance(root,frame,i)
    p.blink = blink(frame.now+i)
    model.pose(p,frame.now)
  }
  return {root,pose,pivot,throat,forgetLift}
}
