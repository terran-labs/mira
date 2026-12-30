import { Matrix4, MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import type { Body } from './geckoPoses'

export type GeckoActor = Body
export interface SocialArgs {
  steps: ReturnType<typeof import('./geckoDance').socialSteps>
  clock: { dj:number; next:number; beat:number; mix:number; elapsed:number; remaining:number }
  count: number
  player: { x:number; z:number; strength:number }
  perches: readonly { point:Vector3; normal:Vector3; project?(p:Vector3,n?:Vector3):boolean }[]
  ground: (x:number,z:number) => number
  /** Consume the scratch matrix here. Return perform's neutral dancer. */
  draw: (i:number,local:Matrix4,airborne:boolean) => GeckoActor | undefined
}

const {sin,cos,PI} = Math
export const tau = 2*PI
export const ease = MathUtils.smoothstep
export const windowAt = (t:number,a:number,b:number,edge:number) => ease(t,a,a+edge)*(1-ease(t,b-edge,b))
export const hit = (beat:number) => .5+.5*cos(tau*beat)
export const frame = new Matrix4()
const scale = new Vector3(), pitch = new Matrix4()

/** The gecko looks down its own +X. Tilt around a planted pad or tail joint. */
export function place(m:Matrix4,x:number,y:number,z:number,size:number,yaw:number,tilt=0,pivot=0) {
  const dx = pivot*size*(1-cos(tilt))
  return m.makeRotationY(yaw).multiply(pitch.makeRotationZ(tilt)).scale(scale.setScalar(size))
    .setPosition(x+dx*cos(yaw),y-pivot*size*sin(tilt),z-dx*sin(yaw))
}

/** Shake the hips against the shoulders. Counter both offsets at the wrists
 * before inclining the chest so that untouched feet stay put. */
export function dance({coats,incline}:SocialArgs['steps'],body:Body,id:number,beat:number,sway:number,rise:number,angle:number,turn:number) {
  const { hips,chest,belly,neck,skull,jaw,sac,tail,root } = body
  root.userData.dye.copy(coats[id%coats.length])
  root.userData.iris = id
  hips.position.set(-.29,.159+rise,.045*sway)
  chest.position.set(.43,.034,-.067*sway)
  belly.position.set(.225,.058,-.027*sway)
  neck.rotation.set(.17*sway,.24*sway,.13*hit(beat)-.53*angle)
  skull.rotation.set(-.08*sway,0,.09*sin(PI*beat))
  sac.scale.setScalar(1+.17*hit(beat))
  jaw.rotation.z = -.08*hit(beat)
  for (let j=0;j<tail.length;j++) {
    tail[j].rotation.set(0,.18*sway+.14*sin(PI*beat-.58*j),-.09-.045*cos(PI*beat-.5*j))
  }
  for (const {side,end,elbow,foot} of body.legs) {
    const offset = (end>0 ? .022 : -.045)*sway
    elbow.position.set(-end*.105,-.023-rise*.4,side*.161+offset*.5)
    foot.position.set(end*.18,-.092-rise*.6,side*.025+offset*.5)
  }
  incline(body,angle,turn)
}

type Leg = Body['legs'][number]
const target = new Vector3(), inverse = new Quaternion()
/** Reach a point in the actor's frame, sharing the motion across the elbow
 * and wrist. The pad faces the floor even when the chest twists. */
export function reach(body:Body,leg:Leg,x:number,y:number,z:number,weight=1) {
  const {end,elbow,shoulder,foot} = leg
  target.set(x,y,z).sub(body.hips.position)
  if (end>0) target.sub(body.chest.position).applyQuaternion(inverse.copy(body.chest.quaternion).invert())
  target.sub(shoulder.position).sub(elbow.position).sub(foot.position)
  elbow.position.addScaledVector(target,.48*weight)
  foot.position.addScaledVector(target,.52*weight)
}

const anchor = new Matrix4(), before = new Matrix4(), after = new Matrix4(), back = new Matrix4()
const a = new Vector3(), b = new Vector3()
export type Path = (matrix:Matrix4,t:number) => Matrix4

/** Evaluate the same fixed footfall at both ends of each diagonal swing.
 * No previous frame is required, even on a late join during a turn. */
export function track(body:Body,path:Path,t:number,floor:SocialArgs['ground'],clearance=.09,weight=1) {
  if (!weight) return
  const k = Math.floor(t*4), u = t*4-k
  path(before,(k-1)/4)
  path(anchor,k/4)
  path(after,(k+1)/4)
  back.copy(frame).invert()
  for (const leg of body.legs) {
    const {side,end,foot} = leg
    const swing = (k%2===0)===(side*end>0)
    a.set(end>0 ? .215 : -.365,.026,side*.336)
    b.copy(a)
    a.applyMatrix4(swing ? before : anchor)
    b.applyMatrix4(swing ? after : anchor)
    a.y = floor(a.x,a.z)+.026*body.root.scale.x
    b.y = floor(b.x,b.z)+.026*body.root.scale.x
    const step = swing ? sin(PI*u)**2 : 0
    a.lerp(b,ease(u,0,1))
    a.y += step*clearance
    a.applyMatrix4(back)
    reach(body,leg,a.x,a.y,a.z,weight)
    foot.rotation.z += .2*step*end*weight
  }
}
