import { Matrix4 } from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { GroundShade } from '../groundShade'
import { sealTrailGeometry } from '../iceFauna/sealTrail'
import { smooth, type Ground } from '../worldFauna/sculpt'
import { inlets, point, type Beach } from './beach'

/** Each haul uses the same channels. The damp impressions end at the wash.
 * Keep the vertex layout and draw material of the other contact shades. */
export function sandTracks(ground: Ground, mobile: boolean) {
  // Keep one unbent strip. Each move starts with the original wear, so
  // lowering the waterline can uncover a mark that was washed out.
  const strip = sealTrailGeometry(0x624629)
  const {position, color} = strip.attributes
  const shape = mergeGeometries(inlets.map(() => strip))
  strip.dispose()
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
    lay(b: Beach) {
      const {position:p, color:c} = shape.attributes
      let j = 0
      for (const u of inlets) for (let i=0;i<position.count;i++,j++) {
        const {x,z} = point(b,u-position.getZ(i),position.getX(i)-3.5)
        const y = ground(x,z)
        p.setXYZ(j,x-b.x,y+.014,z-b.z)
        c.setW(j,color.getW(i)*.58*smooth(y-b.sea,0,.26))
      }
      p.needsUpdate = c.needsUpdate = true
    },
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
