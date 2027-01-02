import * as T from 'three/webgpu'
import { placeOf } from '../../chain'
import { V, type Leg } from '../models/skeleton'
import { ease, type Pose } from './motion'
import { bladeSurface, type Blade } from './paddles'
import type { Handling } from './surf'

/** The skeleton works in cm, the blade in metres. Keep the contact
 * points in the skeleton frame, including when the world wraps. */
export function boardPose(root:T.Group,frame:T.Group,head:T.Group) {
  const face=new T.Quaternion(), toBody=new T.Quaternion(), toBlade=new T.Quaternion()
  const hips=new T.Quaternion()
  const turns=new T.Euler(), centre=V(), crown=V(), point=V(), aim=V()
  // High points of the swept casque, then the brow, in the head joint.
  const ridge=[V(-6.7,9),V(-4,8.5),V(-1,6.5),V(2,5.5),V(5,4.2)]
  let length=0, across=0, raised=0

  function fit(p:Pose,h:Handling,b:Blade) {
    const cm=root.scale.x*.01
    length=h.length/cm
    raised=ease(h.hold/.54)
    across=ease((h.hold-.42)/.46)
    toBlade.multiplyQuaternions(root.quaternion,frame.quaternion)
    if (raised) {
      // Peel up one side, then slide the head underneath. The walk's
      // bob moves the leaf by exactly as much as it moves the crest.
      placeOf(head,frame,crown,face)
      const side=(.174*length+8.6)*(1-across)-.022*length*across
      const along=15-8*raised
      let high=-Infinity
      for (const q of ridge) {
        point.copy(q).applyQuaternion(face).add(crown)
        high=Math.max(high,point.y-bladeSurface(point.x-along,point.z-side,length))
      }
      point.set(along,high+.26,side).applyQuaternion(toBlade).multiplyScalar(cm)
      toBody.setFromEuler(turns.set(b.roll,-b.bearing,b.pitch,'YZX')).slerp(toBlade,raised)
      turns.setFromQuaternion(toBody,'YZX')
      b.roll=turns.x
      b.bearing=-turns.y
      b.pitch=turns.z
      b.x+=raised*(p.x+point.x-b.x)
      b.y+=raised*(root.position.y+point.y-b.y)
      b.z+=raised*(p.z+point.z-b.z)
    }
    centre.set(b.x-p.x,b.y-root.position.y,b.z-p.z).multiplyScalar(1/cm)
    toBlade.invert()
    centre.applyQuaternion(toBlade)
    toBody.setFromEuler(turns.set(b.roll,-b.bearing,b.pitch,'YZX')).premultiply(toBlade)
    toBlade.copy(toBody).invert()
  }

  function grasp(l:Leg,x:number,y:number,z:number,wrist:number,turn:number,pole:number,under:number,f:number) {
    placeOf(l.arm,frame,aim)
    const s=l.side
    // Two tips under the near rim. As the leaf comes in, each hand
    // slides towards the rib on its own side of the casque.
    const a=aim.x+(3-1.3*across)*s-centre.x
    const d=Math.max(-.168*length,s*5.6-centre.z)
    point.set(a,bladeSurface(a,d,length),d).applyQuaternion(toBody).add(centre)
    const pitch=.22+raised*(.76+.34*(1-across)), yaw=-1.4*(1-across)
    aim.set(5,.12,0).applyEuler(turns.set(0,yaw,pitch,'YZX'))
    point.sub(aim)
    l.plant(x+(point.x-x)*f,y+(point.y-y)*f,z+(point.z-z)*f,wrist+(pitch-wrist)*f,
      turn+(yaw-turn)*f,pole+(1-pole)*f,under*(1-f))
  }

  function stand(l:Leg,x:number,z:number,f:number,seated:number) {
    const s=l.side
    point.set(-4.7+s*2.4+15*seated,0,s*(13.6-6*seated)).sub(centre).applyQuaternion(toBlade)
    point.y=bladeSurface(point.x,point.z,length)
    point.applyQuaternion(toBody).add(centre)
    l.plant(x+(point.x-x)*f,point.y*f,z+(point.z-z)*f,-.02*f,-s*.18*f,.92)
  }
  function balance(hip:T.Group,tail:T.Group[],ride:number,lean:number) {
    // The torso faces across the slope. Unwind that rotation in the
    // tail so it follows the board uphill and swings out of each carve.
    // The clasp at the stalk curls up at its outer corners. Even the
    // last few centimetres between joints must swing over that lip.
    face.setFromEuler(turns.set(0,-.87+.22*lean,-.4,'YZX')).premultiply(toBody)
    face.premultiply(hips.copy(hip.quaternion).invert())
    tail[0].quaternion.slerp(face,ride)
    for (let i=1;i<tail.length;i++) {
      const yaw=i<4 ? .27+.09*lean : .075+.08*lean
      face.setFromEuler(turns.set(0,yaw,i<4 ? .055 : .02,'YZX'))
      tail[i].quaternion.slerp(face,ride)
    }
  }
  return {fit,grasp,stand,balance}
}
