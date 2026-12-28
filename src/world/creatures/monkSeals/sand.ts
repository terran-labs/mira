import { Matrix4 } from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { GroundShade } from '../groundShade'
import { sealTrailGeometry } from '../iceFauna/sealTrail'
import { smooth, type Ground } from '../worldFauna/sculpt'
import { inlets, point, type Beach } from './beach'

/** Each haul uses the same channels. The damp impressions end at the wash.
 * Keep the vertex layout and draw material of the other contact shades. */
export function sandTracks(b: Beach, ground: Ground, mobile: boolean) {
  const lanes = inlets.map(u => {
    const g = sealTrailGeometry(0x624629)
    const {position:p,color:c} = g.attributes
    for (let i=0;i<p.count;i++) {
      const {x,z} = point(b,u-p.getZ(i),p.getX(i)-3.5)
      const y = ground(x,z)
      p.setXYZ(i,x-b.x,y+.014,z-b.z)
      c.setW(i,c.getW(i)*.58*smooth(y-b.sea,0,.26))
    }
    return g
  })
  const shape = mergeGeometries(lanes)
  for (const g of lanes) g.dispose()
  // GroundShade uses only position and colour. A normal here would
  // change the vertex layout and ask WebGPU for another pipeline.
  shape.deleteAttribute('normal')
  const shade = new GroundShade([undefined],ground,mobile,false,shape)
  const {mesh} = shade
  mesh.name = 'Belly and flipper marks in damp sand'
  shape.getAttribute('aShade').setX(0,1)
  const matrix = new Matrix4()
  registerAcrossWater(mesh,'above')
  return {
    mesh,
    move(x:number,z:number) {
      if (matrix.elements[12]===x && matrix.elements[14]===z) return
      mesh.setMatrixAt(0,matrix.makeTranslation(x,0,z))
      mesh.instanceMatrix.needsUpdate = true
    },
    dispose() {
      unregisterAcrossWater(mesh)
      shade.dispose()
    },
  }
}
