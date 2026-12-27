import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { groundColour } from '../../../../vehicles/effects/groundTone'
import type { Ground } from '../../worldFauna/sculpt'
import type { Blade } from './paddles'

/** Four grains per instance, on the same covered draw as the 24 court
 * rims. A low arc from the cutting edge back to the sand, in room time. */
export function edgeSand(top:T.Group,stone:T.Material,ground:Ground) {
  const specks=[[0,0,0,1],[-2.8,1,3,.67],[2,-1.5,-1,.54],[4,2,1,.79]].map(([x,y,z,r])=>
    new T.SphereGeometry(r,5,3).scale(1.45,.61,.96).translate(x,y,z))
  const grains=new T.InstancedMesh(mergeGeometries(specks),stone,24)
  for(const g of specks) g.dispose()
  grains.name='Sand off the leaf'
  const at=new T.Object3D(), tint=new T.Color()
  const [r,g,b]=groundColour(1,'sand')
  for(let i=0;i<24;i++) grains.setColorAt(i,tint.setRGB(r,g,b).multiplyScalar(.8+.15*(i%5)))
  grains.visible=grains.frustumCulled=false
  top.add(grains)
  let written=0
  function begin() {
    written=0
    grains.visible=false
  }
  function draw(t:number,board:Blade,length:number,turn:number,dx:number,dz:number,riders=1) {
    const amount=Math.min(1,Math.abs(turn))
    if(amount<.07) return
    const c=Math.cos(board.bearing),s=Math.sin(board.bearing)
    const side=Math.sign(turn)
    const count=Math.floor(24/riders)
    for(let i=0;i<count;i++) {
      const f=(t*(4.3+.31*(i%4))+written*.61803)%1
      const along=length*(.07-.16*(i%7)/6)-f*(.08+.17*amount)
      const reach=.04+.24*(i%5)/4
      const out=length*(.021+.19*side)+side*amount*f*reach
      const x=board.x+along*c-out*s,z=board.z+along*s+out*c
      const height=(1-f)*(.012+amount*f*(.09+.18*reach))
      const radius=.0038*amount*(1-f*f)*Math.min(1,f*12)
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
  return {grains,begin,draw,dispose(){grains.removeFromParent();grains.geometry.dispose();grains.dispose()}}
}
