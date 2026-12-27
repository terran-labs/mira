import * as T from 'three/webgpu'
import type { Blade } from './paddles'

/** Match the tiny instanced court splash in size and material so the
 * covered draw already has its pipeline. No emitter or particle clock. */
export function edgeSand(top:T.Group,stone:T.Material) {
  const grains=new T.InstancedMesh(new T.SphereGeometry(1,6,4),stone,24)
  grains.name='Sand off the leaf'
  const at=new T.Object3D(), tint=new T.Color()
  for(let i=0;i<24;i++) grains.setColorAt(i,tint.set([0xe1ad69,0xfed999,0xb98854][i%3]))
  grains.visible=grains.frustumCulled=false
  top.add(grains)
  function draw(t:number,board:Blade,turn:number,dx:number,dz:number) {
    const amount=Math.min(1,Math.abs(turn))
    if(amount<.12) return
    const c=Math.cos(board.bearing),s=Math.sin(board.bearing)
    const side=Math.sign(turn)
    for(let i=0;i<24;i++) {
      const f=(t*3.4+i*.61803)%1
      const back=.19+f*(.39+.16*Math.sin(i*13))
      const out=side*(.25+amount*f*(.25+.13*Math.cos(i*5)))
      const y=.046-back*Math.sin(board.pitch)-out*Math.sin(board.roll)
      const r=amount*(.004+.007*(i%5)/4)*Math.sin(Math.PI*f)
      at.position.set(board.x+dx-back*c-out*s,board.y+y+f*(1-f)*amount*(.32+.085*(i%4)),board.z+dz-back*s+out*c)
      at.scale.set(1.3*r,r,1.35*r)
      at.updateMatrix()
      grains.setMatrixAt(i,at.matrix)
    }
    grains.visible=true
    grains.instanceMatrix.needsUpdate=true
  }
  return {grains,draw,dispose(){grains.removeFromParent();grains.geometry.dispose();grains.dispose()}}
}
