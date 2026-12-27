import * as T from 'three/webgpu'
import type { Face } from '../../../dunes/face'
import type { Song } from '../../../dunes/mode'
import { clamp, ease, sit, TAU, walk, type Pose } from './motion'

/** A short chase round the flat sand, followed by a long bask. All three
 * sample the same oval a third of a lap apart, even on a late join. */
function bask(face:Face,i:number,t:number) {
  const phase=(t+face.seed%17)/18
  const f=clamp((phase-Math.floor(phase)) * 2)
  const a=TAU*(i/3+2*ease(f))
  const m=sit(face.foot+1.25*Math.cos(a),2.25*Math.sin(a),Math.atan2(2.25*Math.cos(a),-1.25*Math.sin(a)))
  m.speed=TAU*2*6*f*(1-f)/9*Math.hypot(1.25*Math.sin(a),2.25*Math.cos(a))
  m.look=.34*Math.sin(1.3*t+i)
  m.tilt=.12*Math.sin(2*t+i)
  m.nod=.33*Math.cos(2.2*t+i)
  m.joy=ease(m.speed/3)
  return m
}

/** A run to the lip and a broad turn, then carve three curves down the face.
 * The arc of the middle rider stays low. The outer two stand on their hind feet. */
export function surf(face:Face,i:number,t:number,song?:Song) {
  const age=song ? t-song.start-i*.24 : -1
  const home=bask(face,i,t)
  if (!song || age<0 || age>=16) return {move:home,board:0,upright:0,bank:0}
  const side=i-1, lane=1.56*side
  const lip=sit(-4.4,lane,0)
  const start=song.start+i*.24
  const length=face.foot-lip.u
  const middle=clamp((age-6.4)/5.35)
  const k=ease(middle), a=TAU*k
  const across=song.across*.52
  const finish=sit(face.foot,lane+across,0)
  let move
  if (age<6.4) {
    move=walk(bask(face,i,start),lip,age,6.4)
    move.tilt+=.22*Math.sin(Math.PI*clamp(age/.6))
  } else if (age<11.75) {
    const sweep=.68*(1-Math.cos(a))*.5
    const dv=across+.68*Math.PI*Math.sin(a)
    move=sit(lip.u+length*k,lane+across*k+sweep,Math.atan2(dv,length))
    move.speed=Math.hypot(length,dv)*6*middle*(1-middle)/5.35
    move.joy=.72
    move.tilt=-.16*Math.sin(a+.2*i)
    move.look=.23*Math.sin(a+.7)
    move.lean=.17*Math.cos(a)
  } else {
    move=walk(finish,bask(face,i,start+16),age-11.75,4.25)
    move.joy=ease((13.6-age)/1.2)
    move.hop=.12*Math.sin(Math.PI*clamp((age-11.75)/.48))
    move.nod+=.8*move.joy*Math.sin(16*age)
  }
  const board=ease((age-5.98)/.46)*ease((12.1-age)/.44)
  const bank=.15*Math.cos(a)*Math.sin(Math.PI*middle)
  const upright=Math.abs(side)*board
  move.hop+=.065*board
  return {move,board,upright,bank}
}
type Ride=ReturnType<typeof surf>

export function balance(p:Pose,r:Ride) {
  p.run*=1-r.board
  p.rise=.78*r.upright
  p.pitch+=(.035+.94*r.upright-p.pitch)*r.board
  p.bob+=(-1.2+.6*r.upright-p.bob)*r.board
  p.lean+=r.bank
}

/** A thin river stone, nearly flat above. Share the court's stone material.
 * Bury it in the moving sand as the rider steps off. */
export function skimmingStones(top:T.Group,material:T.Material,mobile:boolean) {
  const geo=new T.SphereGeometry(1,28,6)
  const pos=geo.getAttribute('position'), normals=geo.getAttribute('normal')
  const normal=new T.Vector3()
  for (let i=0;i<pos.count;i++) {
    const x=pos.getX(i), y=pos.getY(i), z=pos.getZ(i)
    // Round the lip into a broad flat top. Use the same polar normal on
    // both sides of the UV seam so the edge catches a continuous highlight.
    const r=1+.055*Math.sin(3*x+1.4*z)+.033*Math.cos(3*z-2*x)
    const h=y<0 ? -.038+.054*y : -.038*(1-y)**2.3
    pos.setXYZ(i,.365*r*x+.043,h+.013*x*x*x+.005*x*z,.218*r*z*(1-.13*x))
    normal.set(x/.365,y/.055,z/.218).normalize()
    normals.setXYZ(i,normal.x,normal.y,normal.z)
  }
  const mesh=new T.InstancedMesh(geo,material,3)
  mesh.name='Skimming stones'
  mesh.frustumCulled=mesh.visible=false
  mesh.castShadow=mesh.receiveShadow=!mobile
  mesh.setColorAt(0,new T.Color(0x65727b))
  top.add(mesh)
  const m=new T.Object3D()
  const colours=[0xc18963,0xb87a54,0xc8936f].map(c=>new T.Color(c))
  function begin() { mesh.visible=false; mesh.count=0 }
  function draw(i:number,root:T.Group,frame:T.Group,ride:Ride) {
    if (ride.board<=0) return
    m.position.copy(root.position)
    m.position.y-=.078*(1-ride.board)
    m.quaternion.multiplyQuaternions(root.quaternion,frame.quaternion)
    m.scale.copy(root.scale)
    m.updateMatrix()
    mesh.setColorAt(mesh.count,colours[i])
    mesh.setMatrixAt(mesh.count++,m.matrix)
    mesh.instanceMatrix.needsUpdate=mesh.instanceColor!.needsUpdate=mesh.visible=true
  }
  function dispose(){ mesh.removeFromParent(); mesh.dispose(); geo.dispose() }
  return {mesh,begin,draw,dispose}
}
