import type { TerrainData } from '../terrain/generate'
import { wrapDelta } from '../../../shared/wrap'
import type { Face } from './face'

/** A worn strip, fixed for the life of this terrain. Ground cover can be
 * seated before or after the wildlife, including when joining a room. */
const paths=new WeakMap<TerrainData,ReturnType<typeof corridor>>()
function corridor(f:Face,size:number) {
  return {
    overlaps(x:number,z:number,r:number) {
      // findFace keeps the entire run inside one tile. The caller wraps
      // new plants. Stored positions can have crossed the world seam.
      const a=wrapDelta(f.x,x,size),b=wrapDelta(f.z,z,size)
      if (Math.abs(a)>22 || Math.abs(b)>22) return false
      const u=a*f.dx+b*f.dz,v=b*f.dx-a*f.dz
      const end=Math.max(0,-4.5-u,u-f.foot)
      const width=3.6+.4*Math.sin(u*.58)+r
      return end*end+v*v<width*width
    },
  }
}

export function setDunePath(data:TerrainData,face:Face) {
  const path=corridor(face,data.size)
  paths.set(data,path)
  return ()=>{ if (paths.get(data)===path) paths.delete(data) }
}

export const dunePath=(data:TerrainData)=>paths.get(data)
