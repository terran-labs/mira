import * as T from 'three/webgpu'
import { grip, type Hold, type Shares } from '../worldFauna/skin'
import { thinRed } from '../thinParts'

const { Vector3: V } = T
export type Row = [T.Vector3, number, number?]

/** Indexed lofts. The ring at a limb root is the actual boundary of the
 * hole in the flank. No seam copies, including across the fin ridge. */
export class Surface {
  private points: number[] = []
  private shades: number[] = []
  private uv: number[] = []
  private slots: number[] = []
  private weights: number[] = []
  private shares: Shares = new Map()
  private faces: number[] = []
  constructor(readonly bones: T.Object3D[], readonly mobile: boolean, readonly cave: boolean, readonly level: 0 | 1 | 2) {}

  point(p: T.Vector3, shade: T.Color, hold: Hold, skin = 0, top = 0, stroke = 0) {
    this.shares.clear()
    hold.weigh(p, 1, this.shares)
    grip(this.shares, this.bones, this.slots, this.weights)
    this.shades.push(this.mobile && stroke ? thinRed(shade.r, stroke) : shade.r, shade.g, shade.b)
    this.uv.push(skin, top)
    return this.points.push(p.x, p.y, p.z) / 3 - 1
  }

  tri(a: number, b: number, c: number) {
    this.faces.push(a,b,c)
  }

  join(a: number[], b: number[]) {
    let i = 0, j = 0
    while (i < a.length || j < b.length) {
      const u = a[i % a.length], v = b[j % b.length]
      if ((i+1)*b.length <= (j+1)*a.length) this.tri(u, a[++i % a.length], v)
      else this.tri(u, b[++j % b.length], v)
    }
  }

  /** Carry the section frame along the limb, including through the elbow. */
  sweep(rows: Row[], n: number, hold: Hold | ((row: number) => Hold), base: T.Color, tip: T.Color, axis: T.Vector3,
    rim?: number[], stroke = false, mask = 0, collar?: T.Color) {
    const u = axis.clone(), v = new V(), dir = new V()
    let prev = rim
    rows.forEach(([p, r, w = r], i) => {
      const support = typeof hold === 'function' ? hold(i) : hold
      const tint = base.clone().lerp(tip, i / (rows.length - 1))
      if (collar && i<3) tint.lerp(collar,[1,.85,.33][i])
      dir.subVectors(rows[Math.min(i+1,rows.length-1)][0],rows[Math.max(i-1,0)][0]).normalize()
      v.crossVectors(dir,u).normalize()
      u.crossVectors(v,dir)
      const ring: number[] = []
      for (let j=0; j<(r ? n : 1); j++) {
        const a = 2*Math.PI*j/n
        const radial = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v,Math.sin(a))
        const q = p.clone().addScaledVector(radial,w)
        if (w !== r) {
          // The palm spreads sideways regardless of twist in the forearm.
          const vertical = new V(0,1,0).addScaledVector(dir,-dir.y).normalize()
          q.addScaledVector(vertical,(r-w)*radial.dot(vertical))
        }
        ring.push(this.point(q,tint,support,mask,0,stroke ? r : 0))
      }
      if (prev) {
        if (ring.length === 1) prev.forEach((k,j) => this.tri(k,prev![(j+1)%prev!.length],ring[0]))
        else this.join(prev,ring)
      }
      prev = ring
    })
  }

  finish() {
    const g = new T.BufferGeometry()
    g.setIndex(this.faces)
    for (const [name, data, size] of [
      ['position',this.points,3], ['color',this.shades,3], ['uv',this.uv,2], ['skinWeight',this.weights,4],
    ] as const) g.setAttribute(name, new T.Float32BufferAttribute(data,size))
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(this.slots,4))
    g.computeVertexNormals()
    return g
  }
}
