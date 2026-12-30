import { Matrix4, Vector3 } from 'three/webgpu'
import { archHeight, club } from '../caves/tidalClub'
import { v, type Surface } from './tidalShapes'

const { sin,cos,PI }=Math
export const pillars = [
  [-10.84,club.archZ],[10.84,club.archZ],[-13.55,1.1],[-11.34,-7.5],
  [-4.88,-12.66],[1.68,-13.46],[13.54,1.32],[-5.48,-1.46],[5.48,-1.46],
]
const up=v(0,1,0)
type Seat = { frame:Matrix4; scale:number; phase:number; parent:number; climb:boolean }

/** Fixed bases are interleaved by density. A second pass fills the gaps on
 * High. Children share their carrier's motion even during a quality change. */
export function tidalSeats(roof:readonly Surface[], sea:number) {
  const seats:Seat[]=[]
  function add(p:Vector3,front:Vector3,normal:Vector3,scale:number,parent=-1,climb=false) {
    const forward=front.projectOnPlane(normal).normalize() // tangent to this patch
    const frame=new Matrix4().makeBasis(forward,normal,v(0,0,0).crossVectors(forward,normal)).setPosition(p)
    seats.push({frame,scale,phase:seats.length*2.4,parent,climb})
  }
  for (const pass of [0,1]) {
    for (let i=pass;i<20;i+=2) {
      const a=(i-9.5)*.198
      // Face the visitor, leave the stair and chute clear behind the DJs.
      for (const r of [4.23,5.61]) {
        const t=a+(r>5 ? .073 : 0), yaw=t+.41*sin(i*7+r)
        if (r>5 && Math.abs(t)>1.58) continue
        const scale=r>5 ? .76 : .84
        add(v(r*sin(t),sea+(r>5?club.skirt:club.middle),r*cos(t)),v(sin(yaw),0,cos(yaw)),up,scale)
        if (r<5 && i%4===2) {
          const parent=seats.length-1
          add(v(.235,.734,0),v(1,0,.1),up,.61,parent)
        }
      }
    }
    for (let i=pass;i<25;i+=2) {
      const a=.46+5.36*i/24
      const x=12.89*sin(a), z=12.89*cos(a)
      if ((x>3 && z<-1) || pillars.some(([px,pz])=>Math.hypot(px-x,pz-z)<1.24)) continue
      add(v(x,sea+club.ledge,z),v(-sin(a+.26),0,-cos(a+.26)),up,.86)
    }
    for (const [x,z] of pillars) {
      const n=v(-x,0,-z).normalize()
      const p=v(x,sea+1.95+pass*1.26,z).addScaledVector(n,.61)
      add(p,v(0,1,0),n,.73,-1,true)
    }
    for (let i=pass;i<12;i+=2) {
      const x=(i-5.5)*1.46
      add(v(x,sea+archHeight(x),club.archZ),v(i%4<2?1:-1,0,.14),v(-.036*x,-1,0).normalize(),.78)
    }
    for (let i=4+pass*12;i<roof.length;i+=24) {
      const patch=roof[i]
      add(patch.point,v(1,0,.4),patch.normal,.8)
    }
  }
  return seats
}

const motion=new Matrix4(), scale=new Vector3()
export function danceAt(seat:Seat,beat:number,parent?:Matrix4) {
  const {phase,climb,frame}=seat
  const grip=climb || frame.elements[5]<0
  const wave=sin(PI*(beat%2)+phase)
  const step=cos(2*PI*(beat%1)+phase)
  const swing=climb ? .08 : .21
  motion.makeRotationY(swing*wave)
  // Shear above planted toes. A slow hand-over-hand ascent alternates
  // with a slide down the crystal rather than a free flight from the wall.
  motion.elements[6]=wave*.2
  motion.elements[4]=.09*step
  if(grip) {
    // Lean in from the hind pads so the chest follows the hanging feet.
    motion.elements[1]=-.42
    motion.elements[13]=-.065*seat.scale
  }
  motion.scale(scale.set(seat.scale,seat.scale*(1+.14*step),seat.scale))
  motion.elements[12]=climb ? .18*sin(PI*(beat%8)/4+phase) : 0
  motion.premultiply(frame)
  if (parent) motion.premultiply(parent)
  return motion
}
