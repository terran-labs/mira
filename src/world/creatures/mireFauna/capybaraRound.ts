import type { Vector3 } from 'three/webgpu'
import type { Site } from '../../terrain/mireFlora/sites'
import { CALF_ASIDE, CALF_BEHIND, lane, LAWN_WALK, type MirePlan } from './bank'
import { smooth, type Ground } from '../worldFauna/sculpt'
import type { Print } from './models/limb'

export const ROUND = 120
export const CAPYBARA_SCALE = [1,1.06,.72] as const
const tau = 2*Math.PI
const mod = (v: number, d: number) => ((v%d)+d)%d

// Bow a little inside the cleared strip. Both ends meet the straight path
// with the original heading. A visitor never controls the speed or direction.
const bow = (u: number) => .045*Math.sin(Math.PI*u)**2
const tangent = (u: number) => Math.atan(.045*Math.PI*Math.sin(tau*u))

type Leg = [start:number,end:number,along:number,across:number,turn:number,run?:boolean]

/** One route for the live animal, a late join and the meet camera. Prepare
 * both outings once. The host only runs inland, after the heron flies off. */
export function capybaraRound(plan: MirePlan, i: number) {
  const lawn = i===1 ? undefined : plan.lawn
  const home = lawn ?? plan.bank, scale = CAPYBARA_SCALE[i]
  const dx = lawn ? -lawn.dz : home.dx, dz = lawn ? lawn.dx : home.dz
  const start = lawn ? -LAWN_WALK-(i===2 ? CALF_BEHIND : 0) : plan.bank.pools[i]
  const side = lawn ? (i===2 ? CALF_ASIDE : 0) : lane(i)
  const distance = lawn ? 2*LAWN_WALK : [3.74,3.42,3.19][i]-start
  const delay = lawn ? (i===2 ? 1.9 : 0) : i*.72
  const q = Math.PI/2
  const walk: Leg[] = lawn ? [
    [28,42,distance,0,0],[84,91,0,0,-Math.PI],[92,106,-distance,0,0],[112,119,0,0,-Math.PI],
  ] : [
    [14,31,distance,0,0],[31,36,0,0,q],[36,52,0,1.65,0],[52,57,0,0,q],
    [77,81,0,0,q],[81,89,0,-1.65,0],[89,93,0,0,-q],[93,112,-distance,0,0],[112,119,0,0,-2*q],
  ]
  // Wade out at walking pace before the dash. Keep the calf beside her
  // mother on the lawn and the three separate on a shared bank.
  const dash = Math.min(distance,4)
  const off = lawn ? 34 : 25
  const play: Leg[] = [[walk[0][0],off-.6,distance-dash,0,0],
    [off,off+Math.max(1,dash*.46),dash,0,0,true],...walk.slice(1)]
  const path = {place,t:0,angle:0,stride:0,gait:0,run:0,progress:0,cycles:1,du:0,dv:0,turn:0}
  function place(second: number, out: Site) {
    const local = mod(second-delay,2*ROUND), t = path.t = local%ROUND
    const legs = local>=ROUND ? play : walk
    let u = start, v = side, angle = 0, stride = 0
    path.progress = path.du = path.dv = path.turn = path.gait = path.run = 0
    path.cycles = 1
    for (let k=0;k<legs.length;k++) {
      const [a,b,x,z,turn,run] = legs[k]
      if (t<a) break
      const f = smooth(t,a,b)
      const cycles = run ? Math.ceil(x/(1.1*scale)) :
        Math.ceil(Math.max(.36*Math.abs(turn),Math.hypot(x,z)/scale)/.34)
      u += f*x
      v += f*z
      angle += f*turn
      stride += f*cycles
      if (t<b) {
        if (!cycles) break
        path.progress=f; path.cycles=cycles; path.du=x; path.dv=z; path.turn=turn
        if (run) {
          v += x*bow(f)
          angle = tangent(f)
          path.run = smooth(t,a,a+.25)*(1-smooth(t,b-.25,b))
        }
        path.gait = run ? path.run : smooth(t,a,a+.85)*(1-smooth(t,b-.85,b))
        break
      }
    }
    path.angle = angle
    path.stride = stride*tau
    out.x = home.x+dx*u-dz*v
    out.z = home.z+dz*u+dx*v
    return -Math.atan2(dz,dx)-angle
  }
  return path
}

type Path = ReturnType<typeof capybaraRound>
// Pairs land a fraction of a stride apart. Short contacts leave a flight
// between hind push-off and fore reach. Clamp both ends to standing prints.
const contact = [.58,.68,.08,.18]
export function boundPrint(path: Path, scale: number, j: number, pad: Vector3, foot: Print, ground: Ground) {
  const {progress,cycles,angle} = path
  const distance = path.du/scale
  const time = progress*cycles
  const first = Math.floor(time-contact[j])+contact[j]
  const a = Math.max(0,first)/cycles, b = Math.min(cycles,first+1)/cycles
  const beat = (progress-a)/(b-a)
  const swing = smooth(beat,.09,.91)
  const u = a+(b-a)*swing
  const x = distance*(u-progress), z = distance*(bow(u)-bow(progress))
  const yaw = angle-tangent(u)
  const c = Math.cos(angle), s = Math.sin(angle)
  foot.at.x = c*x+s*z+pad.x*Math.cos(yaw)+pad.z*Math.sin(yaw)
  foot.at.z = c*z-s*x+pad.z*Math.cos(yaw)-pad.x*Math.sin(yaw)
  foot.lift = Math.sin(Math.PI*smooth(beat,.065,.935))
  foot.at.y = ground(foot.at.x,foot.at.z)+.145*foot.lift
  foot.turn.set(0,Math.sin(yaw/2),0,Math.cos(yaw/2))
}
