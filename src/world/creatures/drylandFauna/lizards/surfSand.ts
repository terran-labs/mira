import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../../../core/retire'
import { groundColour } from '../../../../vehicles/effects/groundTone'
import { GroundShade } from '../../groundShade'
import type { Ground } from '../../worldFauna/sculpt'
import { loosePiece } from './court'
import type { Blade } from './paddles'

/** Four grains per instance. Every board shares the same draw and the
 * court pieces shader. The hull shades the sand even on a phone. */
export function edgeSand(top:T.Group,stone:T.Material,ground:Ground,mobile:boolean) {
  const hulls=Array.from({length:4},()=>new T.Object3D())
  const shade=new GroundShade(hulls.map(()=>({x:.025,z:0,long:.49,wide:.28,low:0,close:1.35})),ground,mobile)
  shade.mesh.userData.waterSortExempt='Contact on dry sand under the boards'
  top.add(shade.mesh)
  const specks=[[0,0,0,1],[-2.8,1,3,.67],[2,-1.5,-1,.54],[4,2,1,.79]].map(([x,y,z,r])=>
    new T.SphereGeometry(r,5,3).scale(1.45,.61,.96).translate(x,y,z))
  const capacity=mobile ? 60 : 96
  const grains=new T.InstancedMesh(loosePiece(mergeGeometries(specks),capacity),stone,capacity)
  for(const g of specks) g.dispose()
  grains.name='Sand off the leaf'
  const at=new T.Object3D(), tint=new T.Color()
  const [r,g,b]=groundColour(1,'sand')
  for(let i=0;i<capacity;i++) grains.setColorAt(i,tint.setRGB(r,g,b).multiplyScalar(.73+.34*(i%5)))
  grains.visible=grains.frustumCulled=false
  top.add(grains)
  let written=0
  function begin() {
    written=0
    grains.visible=false
    shade.begin()
    for(const hull of hulls) hull.visible=false
  }
  function draw(id:number,t:number,board:Blade,length:number,turn:number,speed:number,dx:number,dz:number) {
    const hull=hulls[id]
    hull.visible=true
    hull.position.set(board.x+dx,board.y,board.z+dz)
    hull.rotation.y=-board.bearing
    hull.scale.setScalar(length)
    const amount=Math.min(1,Math.abs(turn))
    const slip=Math.min(1,speed*.48)
    if(slip<.03) return
    const c=Math.cos(board.bearing),s=Math.sin(board.bearing)
    const side=ground(board.x-.22*s,board.z+.22*c)>ground(board.x+.22*s,board.z-.22*c) ? 1 : -1
    const count=capacity/4
    for(let i=0;i<count;i++) {
      const tail=i%3===0
      const f=(t*(3.6+.29*(i%4))+(i+id*count)*.61803)%1
      const force=tail ? slip*(.6+.4*amount) : amount
      const along=length*(tail ? -.31 : .09-.26*(i%7)/6)-f*(.15+.28*force)
      const reach=.1+.22*(i%5)/4
      const out=length*(tail ? .025+.07*Math.sin(i*4) : .021+.19*side)+side*force*f*reach
      const x=board.x+along*c-out*s,z=board.z+along*s+out*c
      const height=(1-f)*(.018+force*f*(.14+.71*reach))
      const radius=.0072*force*(1-f*f)*Math.min(1,f*12)
      at.position.set(x+dx,ground(x,z)+height,z+dz)
      at.scale.setScalar(radius)
      at.rotation.set(.62*i+f,-board.bearing,i*.9+f)
      at.updateMatrix()
      grains.setMatrixAt(written++,at.matrix)
    }
    grains.visible=true
    grains.count=written
    grains.instanceMatrix.needsUpdate=true
  }
  function finish() {
    for(let i=0;i<hulls.length;i++) shade.lay(i,hulls[i],0,0)
    shade.end()
  }
  function dispose() {
    shade.dispose()
    grains.removeFromParent()
    grains.geometry.dispose()
    retire(grains)
  }
  return {grains,shade:shade.mesh,begin,draw,finish,dispose}
}
