import * as T from 'three/webgpu'
import { randomStream, type Coat } from '../../worldFauna/sculpt'
import { growFrom } from '../../worldFauna/skin'
import { trimSockets, V } from './skeleton'

/** Sample the finished skin by area, like the mule deer. The length of
 * hair also determines the density of the fringe. Set it to zero around
 * the soles, eyes and muzzle. Each hair inherits its root's skinning. */
export function coatDetail(ctx: Coat, count: number, length: (p: T.Vector3) => number,
  comb?: (root: T.Vector3, direction: T.Vector3) => void) {
  const seed = Math.floor(ctx.random()*0x100000000)
  return (surface: T.BufferGeometry, level: number) => {
    trimSockets(surface)
    if (level===2) return
    const random = randomStream(seed)
    const hairs = Math.round(count*(level ? .11 : ctx.mobile ? .46 : 1))
    const attrs = surface.attributes as Record<string,T.BufferAttribute>
    const index = surface.index!.array, first = attrs.position.count
    const a = V(), b = V(), c = V(), n = V(), side = V()
    const areas = new Float32Array(index.length/3)
    let total = 0
    for (let i=0;i<index.length;i+=3) {
      a.fromBufferAttribute(attrs.position,index[i])
      b.fromBufferAttribute(attrs.position,index[i+1])
      c.fromBufferAttribute(attrs.position,index[i+2])
      const size = length(a)
      if (size>0) total += b.sub(a).cross(c.sub(a)).length()*size
      areas[i/3] = total
    }
    if (!total) return
    const triangles = new Uint16Array(index.length+3*hairs)
    triangles.set(index)
    for (const [name,attr] of Object.entries(attrs)) {
      const size = (first+3*hairs)*attr.itemSize
      const array = name==='skinIndex' ? new Uint16Array(size) : new Float32Array(size)
      array.set(attr.array)
      surface.setAttribute(name,new T.BufferAttribute(array,attr.itemSize))
    }
    const { position,normal,color,uv,skinIndex,skinWeight } = attrs
    for (let j=0,k=0;j<hairs;j++) {
      const sample = total*(j+random())/hairs
      while (k+1<areas.length && areas[k]<=sample) k++
      const corners = [index[3*k],index[3*k+1],index[3*k+2]]
      const r = Math.sqrt(random()), v = r*random(), by = [1-r,r-v,v]
      const reach = length(a.fromBufferAttribute(position,corners[0]))*(.69+.64*random())
      const start = first+3*j
      growFrom(skinIndex,skinWeight,corners,by,start,3)
      a.setScalar(0); b.setScalar(0); n.setScalar(0)
      for (let i=0;i<3;i++) {
        a.addScaledVector(c.fromBufferAttribute(position,corners[i]),by[i])
        b.addScaledVector(c.fromBufferAttribute(color,corners[i]),by[i])
        n.addScaledVector(c.fromBufferAttribute(normal,corners[i]),by[i])
      }
      n.normalize()
      c.set(-.87,-.41,random()*.44-.22)
      side.crossVectors(n,c).normalize().multiplyScalar(reach*(.066+.059*random()))
      c.addScaledVector(n,.48-c.dot(n)).multiplyScalar(reach)
      a.addScaledVector(n,-.056*reach)
      comb?.(a,c)
      for (let i=0;i<3;i++) {
        const at = start+i, d = i===2 ? c : side, sign = i ? 1 : -1
        position.setXYZ(at,a.x+sign*d.x,a.y+sign*d.y,a.z+sign*d.z)
        normal.setXYZ(at,n.x,n.y,n.z)
        const value = i===2 ? 1.25 : .86
        color.setXYZ(at,b.x*value,b.y*value,b.z*value)
        uv.setXY(at,r+.012*i,v)
        triangles[index.length+j*3+i] = at
      }
    }
    surface.setIndex(new T.BufferAttribute(triangles,1))
  }
}
