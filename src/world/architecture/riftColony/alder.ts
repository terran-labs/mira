import '../../terrain/conifers/rawGeometry'
import { alderTree } from '../../terrain/conifers/broadleafTree'
import type { BaseDetail } from '../meshBuilder'
import type { Point } from './roads'

/** Reuse the mid distance alder, including its crown normals. Its usual
 * sprays use a cutout atlas. Narrow the ends of each 3 by 3 spray into a
 * leaf so the opaque architecture batch can carry the trees as well. */
export function gardenAlder(m: Parameters<BaseDetail>[0], base: Point, seed: number, height: number) {
  const tree = alderTree(seed,'mid',{height:8.2,radius:0.24,tip:0.04},4.4)
  const { position, normal, leaf } = tree.attributes
  const idx = tree.getIndex()!
  const points: Point[] = [], normals: Point[] = []
  const sy = height/8.2, sx = Math.min(sy,1.32)
  let column = 0
  for (let i=0;i<position.count;i++) {
    const blade = leaf.getX(i)===1
    if (!blade) column=0
    const centre = i+1-column%3
    const taper = blade ? column<3 ? 0.78 : column<6 ? 0.18 : 0.95 : 0
    const read = (k: number) => {
      const v = position.getComponent(i,k)
      return taper ? v+(position.getComponent(centre,k)-v)*taper : v
    }
    points.push([base[0]+sx*read(0),base[1]+sy*read(1),base[2]+sx*read(2)])
    const a=normal.getX(i)/sx,b=normal.getY(i)/sy,c=normal.getZ(i)/sx
    const length=Math.hypot(a,b,c)
    normals.push([a/length,b/length,c/length])
    if (blade) column=(column+1)%9
  }
  for (let k=0;k<idx.count;k+=3) {
    const a=idx.getX(k), b=idx.getX(k+1), c=idx.getX(k+2)
    m.addTri(leaf.getX(a)>0 ? 'foliage' : 'soil',points[a],points[b],points[c],false,[normals[a],normals[b],normals[c]])
  }
  tree.dispose()
}
